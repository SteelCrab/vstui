//! Language server edits: `TextEdit` lists and `WorkspaceEdit`s.

use std::ops::Range;
use std::path::{Component, Path, PathBuf};

use ropey::Rope;
use serde_json::Value;

use super::position::{Encoding, range_from_lsp};

/// `TextEdit`s as ascending char ranges and their new text. Edits that
/// overlap are refused, as LSP does not allow them.
pub fn ranges(text: &Rope, edits: &[Value], encoding: Encoding) -> Result<Vec<(Range<usize>, String)>, String> {
    let mut out = Vec::with_capacity(edits.len());
    for edit in edits {
        let range = edit.get("range").and_then(|r| range_from_lsp(text, r, encoding)).ok_or("An edit has no valid range.")?;
        let new_text = edit.get("newText").and_then(Value::as_str).ok_or("An edit has no text.")?;
        out.push((range, new_text.to_string()));
    }
    // Stable: inserts at one place keep their order.
    out.sort_by_key(|(range, _)| range.start);
    if out.windows(2).any(|w| w[1].0.start < w[0].0.end) {
        return Err("The language server sent overlapping edits.".into());
    }
    Ok(out)
}

/// The most files one `WorkspaceEdit` may change, create, rename or delete.
pub const MAX_FILES: usize = 1000;

/// One step of a `WorkspaceEdit`, in the order the server gave them.
#[derive(Debug, Clone, PartialEq)]
pub enum Change {
    /// `TextEdit`s of a document; edits of one document between file
    /// operations are joined, as they all count from its text before them.
    Text {
        uri: String,
        edits: Vec<Value>,
    },
    Create {
        uri: String,
        overwrite: bool,
        ignore_if_exists: bool,
    },
    Rename {
        from: String,
        to: String,
        overwrite: bool,
        ignore_if_exists: bool,
    },
    Delete {
        uri: String,
        recursive: bool,
        ignore_if_not_exists: bool,
    },
}

impl Change {
    /// Every file affected by this step, including unsaved text changes.
    pub fn targets(&self) -> Vec<&str> {
        match self {
            Change::Text { uri, .. } => vec![uri],
            Change::Create { uri, .. } | Change::Delete { uri, .. } => vec![uri],
            Change::Rename { from, to, .. } => vec![from, to],
        }
    }
}

/// The steps of a `WorkspaceEdit`: its `documentChanges`, with file
/// operations, or else its `changes`.
pub fn changes(edit: &Value) -> Result<Vec<Change>, String> {
    let mut out: Vec<Change> = Vec::new();
    let add = |out: &mut Vec<Change>, uri: &str, edits: &[Value]| {
        // Joined with the edits of the same document since the last file operation.
        let since = out.iter().rposition(|c| !matches!(c, Change::Text { .. })).map_or(0, |i| i + 1);
        match out[since..].iter_mut().find(|c| matches!(c, Change::Text { uri: u, .. } if u == uri)) {
            Some(Change::Text { edits: list, .. }) => list.extend_from_slice(edits),
            _ => out.push(Change::Text { uri: uri.to_string(), edits: edits.to_vec() }),
        }
    };
    let flag = |change: &Value, key: &str| change.pointer(&format!("/options/{key}")).and_then(Value::as_bool).unwrap_or(false);
    let uri_at =
        |change: &Value, key: &str| change.get(key).and_then(Value::as_str).map(String::from).ok_or("A file operation has no URI.");
    if let Some(list) = edit.get("documentChanges").and_then(Value::as_array) {
        for change in list {
            if out.len() > MAX_FILES {
                return Err(format!("The edit changes more than {MAX_FILES} files; nothing was changed."));
            }
            match change.get("kind").and_then(Value::as_str) {
                None => {
                    let uri = change.pointer("/textDocument/uri").and_then(Value::as_str).ok_or("A document edit has no URI.")?;
                    add(&mut out, uri, change.get("edits").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]));
                }
                Some("create") => out.push(Change::Create {
                    uri: uri_at(change, "uri")?,
                    overwrite: flag(change, "overwrite"),
                    ignore_if_exists: flag(change, "ignoreIfExists"),
                }),
                Some("rename") => out.push(Change::Rename {
                    from: uri_at(change, "oldUri")?,
                    to: uri_at(change, "newUri")?,
                    overwrite: flag(change, "overwrite"),
                    ignore_if_exists: flag(change, "ignoreIfExists"),
                }),
                Some("delete") => out.push(Change::Delete {
                    uri: uri_at(change, "uri")?,
                    recursive: flag(change, "recursive"),
                    ignore_if_not_exists: flag(change, "ignoreIfNotExists"),
                }),
                Some(other) => return Err(format!("Unknown file operation {other}.")),
            }
        }
    } else if let Some(map) = edit.get("changes").and_then(Value::as_object) {
        if map.len() > MAX_FILES {
            return Err(format!("The edit changes more than {MAX_FILES} files; nothing was changed."));
        }
        for (uri, edits) in map {
            add(&mut out, uri, edits.as_array().map(Vec::as_slice).unwrap_or(&[]));
        }
    }
    if out.len() > MAX_FILES {
        return Err(format!("The edit changes more than {MAX_FILES} files; nothing was changed."));
    }
    Ok(out)
}

/// A path with `.` and `..` taken out, and its folders that exist read
/// through their links: where the path really is.
pub fn resolved(path: &Path) -> PathBuf {
    let mut plain = PathBuf::new();
    for part in path.components() {
        match part {
            Component::ParentDir => {
                plain.pop();
            }
            Component::CurDir => {}
            other => plain.push(other),
        }
    }
    let mut existing = plain.as_path();
    let mut rest = Vec::new();
    while !existing.exists() {
        let (Some(parent), Some(name)) = (existing.parent(), existing.file_name()) else { return plain };
        rest.push(name.to_os_string());
        existing = parent;
    }
    let mut out = existing.canonicalize().unwrap_or_else(|_| existing.to_path_buf());
    out.extend(rest.iter().rev());
    out
}

/// File operations act on the directory entry. Resolving the last
/// component would rename or delete the target of a symbolic link.
pub fn target(uri: &str, text: bool) -> Result<PathBuf, String> {
    let path = super::uri::to_path(uri).filter(|p| p.is_absolute()).ok_or_else(|| format!("{uri}: not a file"))?;
    let Some((parent, name)) = path.parent().zip(path.file_name()) else {
        return Err(format!("{uri}: missing file name"));
    };
    let path = resolved(parent).join(name);
    if text && path.is_symlink() {
        return path.canonicalize().map_err(|e| format!("{}: {e}", path.display()));
    }
    Ok(path)
}

/// Creates a file as LSP's `CreateFile`: an existing one is an error,
/// unless `overwrite` (it is emptied) or `ignore_if_exists` (left alone).
pub fn create(path: &Path, overwrite: bool, ignore_if_exists: bool) -> Result<bool, String> {
    let fail = |e: std::io::Error| format!("{}: {e}", path.display());
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder).map_err(fail)?;
    }
    match std::fs::File::create_new(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => Err(fail(e)),
        Err(_) if overwrite => {
            if !path.symlink_metadata().map_err(fail)?.is_file() {
                return Err(format!("{}: not a regular file.", path.display()));
            }
            std::fs::OpenOptions::new().write(true).truncate(true).open(path).map_err(fail)?;
            Ok(true)
        }
        Err(_) if ignore_if_exists => Ok(false),
        Err(_) => Err(format!("{}: the file exists already.", path.display())),
    }
}

/// Renames a file or folder as LSP's `RenameFile`; `false` when it was
/// left alone because the target exists and `ignore_if_exists`.
pub fn rename(from: &Path, to: &Path, overwrite: bool, ignore_if_exists: bool) -> Result<bool, String> {
    if std::fs::symlink_metadata(from).is_err() {
        return Err(format!("{}: the file does not exist.", from.display()));
    }
    if std::fs::symlink_metadata(to).is_ok() && !overwrite {
        if ignore_if_exists {
            return Ok(false);
        }
        return Err(format!("{}: the file exists already.", to.display()));
    }
    if let Some(folder) = to.parent() {
        std::fs::create_dir_all(folder).map_err(|e| format!("{}: {e}", folder.display()))?;
    }
    std::fs::rename(from, to).map_err(|e| format!("{}: {e}", from.display()))?;
    Ok(true)
}

/// Deletes a file or folder as LSP's `DeleteFile`: a folder with files in
/// it only with `recursive`.
pub fn delete(path: &Path, recursive: bool, ignore_if_not_exists: bool) -> Result<bool, String> {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        if ignore_if_not_exists {
            return Ok(false);
        }
        return Err(format!("{}: the file does not exist.", path.display()));
    };
    let result = match (meta.is_dir(), recursive) {
        (true, true) => std::fs::remove_dir_all(path),
        (true, false) => std::fs::remove_dir(path),
        (false, _) => std::fs::remove_file(path),
    };
    result.map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn edit(line: u32, a: u32, b: u32, text: &str) -> Value {
        json!({"range": {"start": {"line": line, "character": a}, "end": {"line": line, "character": b}}, "newText": text})
    }

    #[test]
    fn edits_are_sorted_and_overlaps_refused() {
        let text = Rope::from_str("abc\ndef\n");
        let got = ranges(&text, &[edit(1, 0, 1, "D"), edit(0, 0, 0, "1"), edit(0, 0, 0, "2")], Encoding::Utf16).unwrap();
        assert_eq!(got, [(0..0, "1".to_string()), (0..0, "2".to_string()), (4..5, "D".to_string())]);
        assert!(ranges(&text, &[edit(0, 0, 2, "x"), edit(0, 1, 3, "y")], Encoding::Utf16).is_err());
    }

    #[test]
    fn workspace_edits_in_both_forms() -> Result<(), String> {
        let plain = json!({"changes": {"file:///a": [edit(0, 0, 1, "x")]}});
        assert!(matches!(&changes(&plain)?[0], Change::Text { uri, .. } if uri == "file:///a"));
        let documents = json!({"documentChanges": [
            {"textDocument": {"uri": "file:///a", "version": 1}, "edits": [edit(0, 0, 1, "x")]},
            {"textDocument": {"uri": "file:///a", "version": 1}, "edits": [edit(1, 0, 1, "y")]},
            {"kind": "create", "uri": "file:///b", "options": {"ignoreIfExists": true}},
            {"textDocument": {"uri": "file:///a", "version": 2}, "edits": [edit(2, 0, 1, "z")]},
            {"kind": "rename", "oldUri": "file:///b", "newUri": "file:///c", "options": {"overwrite": true}},
            {"kind": "delete", "uri": "file:///d", "options": {"recursive": true}}]});
        let got = changes(&documents)?;
        assert_eq!(got.len(), 5, "edits of a document join up to a file operation: {got:?}");
        assert!(matches!(&got[0], Change::Text { edits, .. } if edits.len() == 2));
        assert_eq!(got[1], Change::Create { uri: "file:///b".into(), overwrite: false, ignore_if_exists: true });
        assert_eq!(got[3], Change::Rename { from: "file:///b".into(), to: "file:///c".into(), overwrite: true, ignore_if_exists: false });
        assert_eq!(got[4], Change::Delete { uri: "file:///d".into(), recursive: true, ignore_if_not_exists: false });
        assert!(changes(&json!({"documentChanges": [{"kind": "move", "uri": "file:///b"}]})).is_err());
        Ok(())
    }

    #[test]
    fn file_operations_keep_what_exists_unless_told() -> std::io::Result<()> {
        let dir = tempfile::tempdir()?;
        let a = dir.path().join("a.txt");
        std::fs::write(&a, "keep")?;
        assert!(create(&a, false, false).is_err());
        assert_eq!(create(&a, false, true), Ok(false));
        assert_eq!(std::fs::read_to_string(&a)?, "keep");
        let b = dir.path().join("sub/b.txt");
        assert_eq!(create(&b, false, false), Ok(true));
        assert!(rename(&b, &a, false, false).is_err(), "no overwrite");
        assert_eq!(rename(&b, &a, false, true), Ok(false));
        assert_eq!(std::fs::read_to_string(&a)?, "keep");
        assert_eq!(rename(&b, &a, true, false), Ok(true));
        assert_eq!(std::fs::read_to_string(&a)?, "");
        assert!(delete(&dir.path().join("none"), false, false).is_err());
        assert_eq!(delete(&dir.path().join("none"), false, true), Ok(false));
        std::fs::write(dir.path().join("sub/c.txt"), "")?;
        assert!(delete(&dir.path().join("sub"), false, false).is_err(), "a folder with files needs recursive");
        assert_eq!(delete(&dir.path().join("sub"), true, false), Ok(true));
        Ok(())
    }

    #[test]
    fn resolved_paths_lose_dots_and_links() -> std::io::Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().canonicalize()?;
        assert_eq!(resolved(&root.join("x/../y/./z.txt")), root.join("y/z.txt"));
        assert_eq!(resolved(&root.join("../outside.txt")), root.parent().expect("temp folder has a parent").join("outside.txt"));
        Ok(())
    }
}
