//! Language server edits: `TextEdit` lists and `WorkspaceEdit`s.

use std::ops::Range;
use std::path::Path;

use ropey::Rope;
use serde_json::Value;
use vstui_core::buffer::Buffer;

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

/// The text edits of a `WorkspaceEdit` by document URI, in order.
/// Creating, renaming and deleting files is not supported.
pub fn by_document(edit: &Value) -> Result<Vec<(String, Vec<Value>)>, String> {
    let mut out: Vec<(String, Vec<Value>)> = Vec::new();
    let mut add = |uri: &str, edits: &[Value]| match out.iter_mut().find(|(u, _)| u == uri) {
        Some((_, list)) => list.extend_from_slice(edits),
        None => out.push((uri.to_string(), edits.to_vec())),
    };
    if let Some(changes) = edit.get("documentChanges").and_then(Value::as_array) {
        for change in changes {
            if change.get("kind").is_some() {
                return Err("The language server wants to create, rename or delete files, which vstui cannot do yet.".into());
            }
            let uri = change.pointer("/textDocument/uri").and_then(Value::as_str).ok_or("A document edit has no URI.")?;
            add(uri, change.get("edits").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]));
        }
    } else if let Some(changes) = edit.get("changes").and_then(Value::as_object) {
        for (uri, edits) in changes {
            add(uri, edits.as_array().map(Vec::as_slice).unwrap_or(&[]));
        }
    }
    Ok(out)
}

/// Edits a file that is not open, keeping its line endings.
pub fn edit_file(path: &Path, edits: &[Value], encoding: Encoding) -> Result<(), String> {
    let fail = |e: String| format!("{}: {e}", path.display());
    let content = std::fs::read_to_string(path).map_err(|e| fail(e.to_string()))?;
    let mut buffer = Buffer::new(&content);
    let changes = ranges(buffer.text(), edits, encoding).map_err(fail)?;
    buffer.apply_edits(changes, None);
    std::fs::write(path, buffer.content_for_save()).map_err(|e| fail(e.to_string()))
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
    fn workspace_edits_in_both_forms() {
        let changes = json!({"changes": {"file:///a": [edit(0, 0, 1, "x")]}});
        assert_eq!(by_document(&changes).unwrap()[0].0, "file:///a");
        let documents = json!({"documentChanges": [
            {"textDocument": {"uri": "file:///a", "version": 1}, "edits": [edit(0, 0, 1, "x")]},
            {"textDocument": {"uri": "file:///a", "version": 1}, "edits": [edit(1, 0, 1, "y")]}]});
        let got = by_document(&documents).unwrap();
        assert_eq!((got.len(), got[0].1.len()), (1, 2));
        assert!(by_document(&json!({"documentChanges": [{"kind": "create", "uri": "file:///b"}]})).is_err());
    }

    #[test]
    fn a_closed_file_keeps_its_crlf() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.txt");
        std::fs::write(&path, "one\r\ntwo\r\n").unwrap();
        edit_file(&path, &[edit(1, 0, 3, "2")], Encoding::Utf16).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "one\r\n2\r\n");
    }
}
