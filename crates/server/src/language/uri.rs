//! `file://` URIs of paths, as language servers name documents.

use std::path::{Path, PathBuf};

/// The `file://` URI of an absolute path, with bytes other than letters,
/// digits and `-._~/` percent-encoded.
pub fn from_path(path: &Path) -> String {
    let mut uri = String::from("file://");
    for &byte in path.to_string_lossy().as_bytes() {
        match byte {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' => uri.push(byte as char),
            _ => uri.push_str(&format!("%{byte:02X}")),
        }
    }
    uri
}

/// The path of a `file://` URI; `None` for other schemes.
pub fn to_path(uri: &str) -> Option<PathBuf> {
    let rest = uri.strip_prefix("file://")?;
    let rest = rest.strip_prefix("localhost").unwrap_or(rest);
    let bytes = rest.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = bytes.get(i + 1..i + 3).and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok());
        match (bytes[i], hex) {
            (b'%', Some(byte)) => {
                out.push(byte);
                i += 3;
            }
            (byte, _) => {
                out.push(byte);
                i += 1;
            }
        }
    }
    Some(PathBuf::from(String::from_utf8_lossy(&out).into_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_and_uris_round_trip() {
        let path = Path::new("/tmp/a b/한#%.rs");
        let uri = from_path(path);
        assert_eq!(uri, "file:///tmp/a%20b/%ED%95%9C%23%25.rs");
        assert_eq!(to_path(&uri), Some(path.to_path_buf()));
    }

    #[test]
    fn decoding_takes_any_case_and_unencoded_chars() {
        assert_eq!(to_path("file:///c%3a/x%2fy"), Some(PathBuf::from("/c:/x/y")));
        assert_eq!(to_path("file:///a:b"), Some(PathBuf::from("/a:b")));
        assert_eq!(to_path("file://localhost/a"), Some(PathBuf::from("/a")));
        assert_eq!(to_path("untitled:1"), None);
    }
}
