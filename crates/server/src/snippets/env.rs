//! What snippet variables take from outside the document: the local time,
//! random values and the language's comment tokens.

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use vstui_core::snippet::{Clock, SnippetEnv};

/// The values for one snippet insertion.
pub fn env(root: Option<&Path>, clipboard: Option<String>, language: Option<&str>) -> SnippetEnv {
    let (line_comment, block_comment) = comments(language.unwrap_or_default());
    let bytes = random_bytes();
    SnippetEnv {
        workspace_folder: root.map(Path::to_path_buf),
        clipboard,
        clock: local_clock(),
        random: format!("{:06}", u64::from_le_bytes(bytes[..8].try_into().unwrap_or_default()) % 1_000_000),
        random_hex: hex(&bytes[8..11]),
        uuid: uuid(&bytes),
        line_comment: line_comment.map(String::from),
        block_comment: block_comment.map(|(a, b)| (a.to_string(), b.to_string())),
    }
}

/// The comment tokens of the languages VS Code ships, by language id.
pub fn comments(language: &str) -> (Option<&'static str>, Option<(&'static str, &'static str)>) {
    const C: Option<(&str, &str)> = Some(("/*", "*/"));
    const XML: Option<(&str, &str)> = Some(("<!--", "-->"));
    match language {
        "c" | "cpp" | "csharp" | "java" | "javascript" | "javascriptreact" | "typescript" | "typescriptreact" | "go" | "rust"
        | "swift" | "kotlin" | "scala" | "dart" | "php" | "jsonc" | "json" | "objective-c" | "groovy" | "less" | "scss" => (Some("//"), C),
        "css" => (None, C),
        "python" | "shellscript" | "ruby" | "perl" | "r" | "yaml" | "toml" | "dockerfile" | "makefile" | "powershell"
        | "coffeescript" | "julia" | "elixir" | "properties" | "ignore" => (Some("#"), None),
        "lua" | "sql" | "haskell" => (Some("--"), None),
        "html" | "xml" | "markdown" | "vue" | "svelte" => (None, XML),
        "bat" => (Some("REM"), None),
        "ini" => (Some(";"), None),
        "clojure" | "lisp" | "scheme" => (Some(";;"), None),
        "fsharp" | "ocaml" => (Some("//"), Some(("(*", "*)"))),
        "tex" | "latex" | "erlang" | "matlab" => (Some("%"), None),
        "vb" => (Some("'"), None),
        _ => (None, None),
    }
}

/// The local time, from the C library (which reads `TZ`).
fn local_clock() -> Clock {
    let unix = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64);
    local_time(unix).unwrap_or(Clock { unix, ..utc(unix) })
}

#[cfg(unix)]
fn local_time(unix: i64) -> Option<Clock> {
    let t = unix as libc::time_t;
    // SAFETY: `tm` is plain data; `localtime_r` fills it and keeps no pointer.
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    let filled = unsafe { libc::localtime_r(&t, &mut tm) };
    if filled.is_null() {
        return None;
    }
    Some(Clock {
        year: tm.tm_year + 1900,
        month: (tm.tm_mon + 1) as u32,
        day: tm.tm_mday as u32,
        hour: tm.tm_hour as u32,
        minute: tm.tm_min as u32,
        second: tm.tm_sec as u32,
        weekday: tm.tm_wday as u32,
        unix,
        utc_offset_minutes: (tm.tm_gmtoff / 60) as i32,
    })
}

#[cfg(not(unix))]
fn local_time(_unix: i64) -> Option<Clock> {
    None
}

/// UTC, for where the local time is unknown.
fn utc(unix: i64) -> Clock {
    let days = unix.div_euclid(86_400);
    let secs = unix.rem_euclid(86_400);
    // Howard Hinnant's days-to-civil algorithm.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let year = (yoe + era * 400 + i64::from(month <= 2)) as i32;
    Clock {
        year,
        month,
        day,
        hour: (secs / 3600) as u32,
        minute: (secs / 60 % 60) as u32,
        second: (secs % 60) as u32,
        weekday: (days + 4).rem_euclid(7) as u32,
        unix,
        utc_offset_minutes: 0,
    }
}

/// 16 random bytes. `RandomState` is seeded from the system's random
/// source; snippet values need no more than that.
fn random_bytes() -> [u8; 16] {
    let mut out = [0u8; 16];
    for (i, chunk) in out.chunks_mut(8).enumerate() {
        let mut hasher = RandomState::new().build_hasher();
        hasher.write_usize(i);
        chunk.copy_from_slice(&hasher.finish().to_le_bytes());
    }
    out
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A version 4 UUID.
fn uuid(bytes: &[u8; 16]) -> String {
    let mut b = *bytes;
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    format!("{}-{}-{}-{}-{}", hex(&b[..4]), hex(&b[4..6]), hex(&b[6..8]), hex(&b[8..10]), hex(&b[10..]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utc_dates() {
        let c = utc(0);
        assert_eq!((c.year, c.month, c.day, c.hour, c.weekday), (1970, 1, 1, 0, 4));
        let c = utc(1_772_874_302);
        assert_eq!((c.year, c.month, c.day, c.hour, c.minute, c.second, c.weekday), (2026, 3, 7, 9, 5, 2, 6));
        let c = utc(951_782_400);
        assert_eq!((c.year, c.month, c.day), (2000, 2, 29));
    }

    #[test]
    fn random_values_have_their_forms() {
        let e = env(None, None, Some("rust"));
        assert_eq!(e.random.len(), 6);
        assert!(e.random.chars().all(|c| c.is_ascii_digit()));
        assert_eq!(e.random_hex.len(), 6);
        assert_eq!(e.uuid.len(), 36);
        assert_eq!(&e.uuid[14..15], "4");
        assert!(matches!(&e.uuid[19..20], "8" | "9" | "a" | "b"));
        assert_ne!(env(None, None, None).uuid, e.uuid);
        assert_eq!(e.line_comment.as_deref(), Some("//"));
        assert_eq!(e.block_comment, Some(("/*".into(), "*/".into())));
    }

    #[test]
    fn comment_tokens() {
        assert_eq!(comments("python"), (Some("#"), None));
        assert_eq!(comments("html"), (None, Some(("<!--", "-->"))));
        assert_eq!(comments("plaintext"), (None, None));
    }
}
