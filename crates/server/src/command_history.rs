//! The Command Palette's "recently used" commands, VS Code's command history:
//! command ids, most recent first, in the user settings folder. Never in
//! the workspace; a remote window keeps its list on the local machine.

use std::path::Path;

/// The command history file, in the user settings folder.
const HISTORY_FILE: &str = "command-history.json";
/// The longest command id kept; a longer one is no command.
const MAX_ID: usize = 256;

/// The command history, at most `limit` commands. A missing or malformed
/// file has none.
fn read(dir: &Path, limit: usize) -> Vec<String> {
    let Ok(text) = std::fs::read_to_string(dir.join(HISTORY_FILE)) else { return Vec::new() };
    let Ok(list) = serde_json::from_str::<Vec<String>>(&text) else { return Vec::new() };
    let mut kept: Vec<String> = Vec::new();
    for id in list {
        if is_command_id(&id) && !kept.contains(&id) {
            kept.push(id);
        }
    }
    kept.truncate(limit);
    kept
}

/// Whether `id` can be a command id: not empty, not too long, no control characters.
fn is_command_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= MAX_ID && !id.chars().any(char::is_control)
}

fn write(dir: &Path, list: &[String]) -> Result<(), String> {
    let text = serde_json::to_string_pretty(list).map_err(|e| e.to_string())? + "\n";
    crate::write_file_atomic(&dir.join(HISTORY_FILE), &text)
}

/// The command history, cut to `limit` commands in the file too (0 empties it).
pub fn get(config_dir: Option<&Path>, limit: u32) -> Result<Vec<String>, String> {
    let Some(dir) = config_dir else { return Ok(Vec::new()) };
    let all = read(dir, usize::MAX);
    let kept = read(dir, limit as usize);
    if kept.len() < all.len() {
        write(dir, &kept)?;
    }
    Ok(kept)
}

/// Puts `command` first in the command history, keeping at most `limit`
/// commands, and returns them. With a limit of 0 the history is off: it
/// stays empty.
pub fn add(config_dir: Option<&Path>, command: &str, limit: u32) -> Result<Vec<String>, String> {
    let dir = config_dir.ok_or("There is no user settings folder.")?;
    if !is_command_id(command) {
        return Err(format!("not a command id: {command:?}"));
    }
    if limit == 0 {
        return get(Some(dir), 0);
    }
    let old = read(dir, usize::MAX);
    let mut list = old.clone();
    list.retain(|id| id != command);
    list.insert(0, command.to_string());
    list.truncate(limit as usize);
    if list != old {
        write(dir, &list)?;
    }
    Ok(list)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn recently_used_commands_are_most_recent_first_without_repeats() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(get(Some(dir.path()), 50).unwrap(), Vec::<String>::new());
        add(Some(dir.path()), "a", 50).unwrap();
        add(Some(dir.path()), "b", 50).unwrap();
        assert_eq!(add(Some(dir.path()), "a", 50).unwrap(), ids(&["a", "b"]));
        assert_eq!(get(Some(dir.path()), 50).unwrap(), ids(&["a", "b"]));
    }

    #[test]
    fn the_limit_keeps_the_most_recent_and_zero_clears_the_file() {
        let dir = tempfile::tempdir().unwrap();
        for id in ["a", "b", "c"] {
            add(Some(dir.path()), id, 50).unwrap();
        }
        assert_eq!(add(Some(dir.path()), "d", 2).unwrap(), ids(&["d", "c"]));
        add(Some(dir.path()), "e", 50).unwrap();
        assert_eq!(get(Some(dir.path()), 1).unwrap(), ids(&["e"]));
        assert_eq!(get(Some(dir.path()), 50).unwrap(), ids(&["e"]));
        // History off: nothing is added, and the list is gone from the file.
        assert_eq!(add(Some(dir.path()), "f", 0).unwrap(), Vec::<String>::new());
        assert_eq!(get(Some(dir.path()), 50).unwrap(), Vec::<String>::new());
        assert_eq!(std::fs::read_to_string(dir.path().join(HISTORY_FILE)).unwrap().trim(), "[]");
    }

    #[test]
    fn a_malformed_file_is_an_empty_history_and_is_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(HISTORY_FILE);
        for text in ["not json", "{\"a\": 1}", "[1, 2]", "[\"a\", null]"] {
            std::fs::write(&file, text).unwrap();
            assert_eq!(get(Some(dir.path()), 50).unwrap(), Vec::<String>::new(), "{text}");
        }
        assert_eq!(add(Some(dir.path()), "a", 50).unwrap(), ids(&["a"]));
        // Entries that are no command ids are left out.
        let long = "x".repeat(MAX_ID + 1);
        std::fs::write(&file, serde_json::to_string(&["b", "", "c\u{1b}[2J", long.as_str(), "b", "d"]).unwrap()).unwrap();
        assert_eq!(get(Some(dir.path()), 50).unwrap(), ids(&["b", "d"]));
        assert!(add(Some(dir.path()), "bad\nid", 50).is_err());
    }

    #[test]
    fn a_reader_never_sees_a_partly_written_file() {
        // Two vstui processes share the user settings folder: a reader
        // that saw half a file would take it for none and wipe the history.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().to_path_buf();
        add(Some(&path), "first", 50).unwrap();
        add(Some(&path), "second", 50).unwrap();
        let writers: Vec<_> = (0..4)
            .map(|t| {
                let path = path.clone();
                std::thread::spawn(move || {
                    for i in 0..200 {
                        add(Some(&path), &format!("w{t}.{i}"), 50).unwrap();
                    }
                })
            })
            .collect();
        let file = path.join(HISTORY_FILE);
        let mut reads = 0;
        while writers.iter().any(|w| !w.is_finished()) {
            let text = std::fs::read_to_string(&file).unwrap();
            let list: Result<Vec<String>, _> = serde_json::from_str(&text);
            assert!(list.is_ok_and(|l| l.len() > 1), "read {reads}: {text:?}");
            reads += 1;
        }
        for writer in writers {
            writer.join().unwrap();
        }
        assert!(read(&path, usize::MAX).len() > 1);
        let names: Vec<_> = std::fs::read_dir(&path).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names, [HISTORY_FILE], "no temporary file is left");
    }

    #[test]
    fn no_config_folder_means_no_history() {
        assert_eq!(get(None, 50).unwrap(), Vec::<String>::new());
        assert!(add(None, "a", 50).is_err());
    }
}
