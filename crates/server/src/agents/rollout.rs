//! Codex exec can report only the sum across tool calls. Its own session log
//! also records the last model request, which is the context occupancy.
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;

use super::{Parsed, usage};
use crate::calendar::utc_date;

const MAX_TAIL: u64 = 256 * 1024;
const MAX_ENTRIES: usize = 4096;

pub(super) struct SessionLog {
    home: PathBuf,
    started: SystemTime,
}

impl SessionLog {
    pub fn new(account: Option<&Path>) -> Option<Self> {
        let home = account
            .map(Path::to_path_buf)
            .or_else(|| {
                std::env::var_os("CODEX_HOME")
                    .filter(|v| !v.is_empty())
                    .map(PathBuf::from)
            })
            .or_else(|| {
                let home = std::env::var_os("HOME").filter(|v| !v.is_empty());
                #[cfg(windows)]
                let home = home.or_else(|| std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()));
                home.map(|v| PathBuf::from(v).join(".codex"))
            })?;
        home.is_absolute().then(|| Self {
            home,
            started: SystemTime::now(),
        })
    }

    pub fn context(&self, thread: &str) -> Option<Parsed> {
        let path = self.path(thread)?;
        let mut options = OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        let mut file = options.open(path).ok()?;
        let metadata = file.metadata().ok()?;
        if !metadata.is_file() || metadata.modified().ok()? < self.started {
            return None;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            // SAFETY: getuid takes no arguments and returns the real user ID.
            if metadata.nlink() != 1 || metadata.uid() != unsafe { libc::getuid() } {
                return None;
            }
        }
        latest_context(&mut file, metadata.len(), self.started)
    }

    fn path(&self, thread: &str) -> Option<PathBuf> {
        let created = thread_time(thread)?;
        let sessions = self.home.join("sessions");
        if !self.home.symlink_metadata().ok()?.is_dir()
            || !sessions.symlink_metadata().ok()?.is_dir()
        {
            return None;
        }
        let suffix = format!("-{thread}.jsonl");
        let mut found = None;
        let mut remaining = MAX_ENTRIES;
        // The UUID uses UTC milliseconds; the CLI's directories use local dates.
        'day: for offset in [0, -86_400, 86_400] {
            let (year, month, day) = utc_date(created + offset);
            let mut dir = sessions.clone();
            for component in [
                format!("{year:04}"),
                format!("{month:02}"),
                format!("{day:02}"),
            ] {
                dir.push(component);
                if !dir.symlink_metadata().is_ok_and(|m| m.is_dir()) {
                    continue 'day;
                }
            }
            for entry in fs::read_dir(dir).ok()? {
                remaining = remaining.checked_sub(1)?;
                let entry = entry.ok()?;
                let name = entry.file_name();
                if name
                    .to_str()
                    .is_some_and(|s| s.starts_with("rollout-") && s.ends_with(&suffix))
                {
                    if found.is_some() || !entry.file_type().ok()?.is_file() {
                        return None;
                    }
                    found = Some(entry.path());
                }
            }
        }
        found
    }
}

fn thread_time(id: &str) -> Option<i64> {
    if id.len() != 36
        || !id.bytes().enumerate().all(|(i, byte)| match i {
            8 | 13 | 18 | 23 => byte == b'-',
            14 => byte == b'7',
            19 => matches!(byte, b'8' | b'9' | b'a' | b'b'),
            _ => matches!(byte, b'0'..=b'9' | b'a'..=b'f'),
        })
    {
        return None;
    }
    Some(i64::from_str_radix(&id[..13].replace('-', ""), 16).ok()? / 1000)
}

fn latest_context(file: &mut File, length: u64, started: SystemTime) -> Option<Parsed> {
    let offset = length.saturating_sub(MAX_TAIL);
    file.seek(SeekFrom::Start(offset)).ok()?;
    let mut bytes = vec![0; (length - offset) as usize];
    file.read_exact(&mut bytes).ok()?;
    let mut lines = bytes.split(|&b| b == b'\n');
    if offset > 0 {
        lines.next(); // A partial line must never be parsed as its own event.
    }
    for line in lines.rev() {
        let Ok(line) = std::str::from_utf8(line) else {
            continue;
        };
        if !line.contains("token_count")
            && !line.contains("turn_context")
            && !line.contains("task_started")
        {
            continue;
        }
        let Ok(row) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let payload = &row["payload"];
        if row["type"] == "turn_context"
            || (row["type"] == "event_msg" && payload["type"] == "task_started")
        {
            return None;
        }
        if row["type"] != "event_msg"
            || payload["type"] != "token_count"
            || payload["info"].is_null()
        {
            continue;
        }
        if let Some(stamp) = row.get("timestamp") {
            let secs = started.duration_since(UNIX_EPOCH).ok()?.as_secs() as i64;
            let (year, month, day) = utc_date(secs);
            let time = format!(
                "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}",
                secs / 3600 % 24,
                secs / 60 % 60,
                secs % 60
            );
            if stamp.as_str()?.get(..19)? < time.as_str() {
                return None;
            }
        }
        return usage::codex_context(&payload["info"]);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::error::Error;
    use vstui_protocol::AgentEvent;

    const ID: &str = "0199a213-81c0-7800-8aa1-bbab2a035a53";
    const ROW: &str = r#"{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":970},"last_token_usage":{"total_tokens":17},"model_context_window":128}}}"#;

    fn write(home: &Path, date: &str, id: &str, content: &str) -> std::io::Result<PathBuf> {
        let dir = home.join("sessions").join(date);
        fs::create_dir_all(&dir)?;
        let path = dir.join(format!("rollout-2025-10-01T23-20-11-{id}.jsonl"));
        fs::write(&path, content)?;
        Ok(path)
    }

    fn context() -> Parsed {
        Parsed::Event(AgentEvent::Usage {
            used: 17,
            limit: Some(128),
            turn_only: false,
        })
    }

    #[test]
    fn only_the_matching_uuid_v7_and_its_adjacent_local_dates_are_eligible()
    -> Result<(), Box<dyn Error>> {
        let dir = tempfile::tempdir()?;
        let log = SessionLog {
            home: dir.path().to_owned(),
            started: UNIX_EPOCH,
        };
        assert_eq!(thread_time(ID), Some(1_759_360_811));
        for invalid in [
            "",
            "../../bad",
            "0199a213-81c0-4800-8aa1-bbab2a035a53",
            "0199a213-81c0-7800-1aa1-bbab2a035a53",
        ] {
            assert!(thread_time(invalid).is_none());
        }
        write(dir.path(), "2025/10/03", ID, ROW)?;
        write(
            dir.path(),
            "2025/10/01",
            "0199a213-81c0-7800-8aa1-bbab2a035a54",
            ROW,
        )?;
        assert!(log.context(ID).is_none());
        let previous = write(dir.path(), "2025/09/30", ID, ROW)?;
        assert_eq!(log.context(ID), Some(context()));
        write(dir.path(), "2025/10/02", ID, ROW)?;
        assert!(
            log.context(ID).is_none(),
            "ambiguous session files must not be guessed"
        );
        fs::remove_file(previous)?;
        assert_eq!(log.context(ID), Some(context()));
        Ok(())
    }

    #[test]
    fn use_only_the_newest_current_turn_token_count_in_the_bounded_tail()
    -> Result<(), Box<dyn Error>> {
        let dir = tempfile::tempdir()?;
        let log = SessionLog {
            home: dir.path().to_owned(),
            started: UNIX_EPOCH + std::time::Duration::from_secs(1_759_360_811),
        };
        let first = ROW.replace("17", "99");
        let current = ROW.replacen('{', r#"{"timestamp":"2025-10-01T23:20:11.456Z","#, 1);
        let old = current.replace("2025-10-01", "2025-09-30");
        let path = write(
            dir.path(),
            "2025/10/01",
            ID,
            &format!("{first}\n{current}\n"),
        )?;
        assert_eq!(log.context(ID), Some(context()));
        let filler = "x".repeat(MAX_TAIL as usize);
        for invalid in [
            old,
            format!("{first}\n{filler}"),
            format!("{first}\n{{\"type\":\"turn_context\"}}"),
            format!(
                "{first}\n{{\"type\":\"event_msg\",\"payload\":{{\"type\":\"task_started\"}}}}"
            ),
            ROW.replace("event_msg", "response_item"),
            ROW.replace("last_token_usage", "wrong_field"),
        ] {
            fs::write(&path, invalid)?;
            assert!(log.context(ID).is_none());
        }
        fs::write(&path, format!("{filler}\n{ROW}\n"))?;
        assert_eq!(log.context(ID), Some(context()));
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn links_to_another_account_are_not_session_logs() -> Result<(), Box<dyn Error>> {
        let other = tempfile::tempdir()?;
        let actual = write(other.path(), "2025/10/01", ID, ROW)?;
        let dir = tempfile::tempdir()?;
        let log = SessionLog {
            home: dir.path().to_owned(),
            started: UNIX_EPOCH,
        };
        let path = write(dir.path(), "2025/10/01", ID, "")?;
        fs::remove_file(&path)?;
        std::os::unix::fs::symlink(&actual, &path)?;
        assert!(log.context(ID).is_none());
        fs::remove_file(&path)?;
        fs::hard_link(&actual, &path)?;
        assert!(log.context(ID).is_none());
        fs::remove_dir_all(dir.path().join("sessions"))?;
        std::os::unix::fs::symlink(other.path().join("sessions"), dir.path().join("sessions"))?;
        assert!(log.context(ID).is_none());
        Ok(())
    }
}
