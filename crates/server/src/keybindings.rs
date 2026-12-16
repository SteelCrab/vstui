//! The user's `keybindings.json`: VS Code's format, an array of
//! `{ "key", "command", "when"?, "args"? }`. The UI parses the keys and
//! `when` clauses; the server reads, checks the shape and appends entries.

use std::path::Path;

use serde_json::Value;
use vstui_protocol::{KeybindingEntry, KeybindingsState};

use crate::jsonc;

/// What a new `keybindings.json` holds.
pub const TEMPLATE: &str = "// Place your key bindings in this file to override the defaults\n[\n]\n";

/// Reads `path`. A missing file has no entries; a file that does not parse
/// has none and one error with its line and column. Each item that is not
/// an entry is an error with its line; the others count.
pub fn read(path: &Path) -> KeybindingsState {
    let mut state = KeybindingsState { path: path.display().to_string(), ..KeybindingsState::default() };
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return state,
        Err(e) => {
            state.errors.push(format!("{}: {e}", state.path));
            return state;
        }
    };
    let array = match jsonc::parse_array(&text) {
        Ok(array) => array,
        Err(e) => {
            state.errors.push(format!("{}: line {}, column {}: {}", state.path, e.line, e.column, e.message));
            return state;
        }
    };
    for item in array.items {
        match entry(&item.value) {
            Ok(entry) => state.entries.push(entry),
            Err(message) => state.errors.push(format!("{}: line {}: {message}", state.path, item.line)),
        }
    }
    state
}

/// An item as an entry, or why it is not one.
fn entry(value: &Value) -> Result<KeybindingEntry, String> {
    let object = value.as_object().ok_or("expected an object with \"key\" and \"command\"")?;
    let text =
        |name: &str| object.get(name).map(|v| v.as_str().map(String::from).ok_or(format!("\"{name}\" must be a string"))).transpose();
    let key = text("key")?.filter(|k| !k.trim().is_empty()).ok_or("\"key\" is missing")?;
    let command = text("command")?.filter(|c| !c.trim().is_empty()).ok_or("\"command\" is missing")?;
    let when = text("when")?;
    Ok(KeybindingEntry { key, command, when, args: object.get("args").cloned() })
}

/// `text` with `entries` added at its end. Text that does not parse is
/// refused, so a broken file is never overwritten.
pub fn add(text: &str, entries: &[KeybindingEntry]) -> Result<String, jsonc::JsoncError> {
    let text = if text.trim().is_empty() { TEMPLATE.to_string() } else { text.to_string() };
    entries.iter().try_fold(text, |text, e| jsonc::push(&text, &format_entry(e)))
}

/// An entry as VS Code writes it: one member a line, in the order key,
/// command, when, args.
fn format_entry(entry: &KeybindingEntry) -> String {
    let mut members =
        vec![format!("\"key\": {}", Value::from(entry.key.as_str())), format!("\"command\": {}", Value::from(entry.command.as_str()))];
    if let Some(when) = &entry.when {
        members.push(format!("\"when\": {}", Value::from(when.as_str())));
    }
    if let Some(args) = &entry.args {
        members.push(format!("\"args\": {args}"));
    }
    format!("{{\n    {}\n}}", members.join(",\n    "))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn file(dir: &tempfile::TempDir, text: &str) -> std::path::PathBuf {
        let path = dir.path().join("keybindings.json");
        std::fs::write(&path, text).unwrap();
        path
    }

    fn bind(key: &str, command: &str) -> KeybindingEntry {
        KeybindingEntry { key: key.into(), command: command.into(), when: None, args: None }
    }

    #[test]
    fn a_missing_file_has_no_entries() {
        let dir = tempfile::tempdir().unwrap();
        let state = read(&dir.path().join("keybindings.json"));
        assert!(state.entries.is_empty() && state.errors.is_empty());
        assert!(state.path.ends_with("keybindings.json"));
    }

    #[test]
    fn entries_are_read_in_order_with_when_and_args() {
        let dir = tempfile::tempdir().unwrap();
        let text = r#"// mine
[
  { "key": "ctrl+e", "command": "workbench.action.quickOpen" },
  { "key": "ctrl+k ctrl+x", "command": "-workbench.action.files.save", "when": "editorTextFocus" },
  { "key": "alt+x", "command": "type", "args": { "text": "x" } },
]"#;
        let state = read(&file(&dir, text));
        assert_eq!(state.errors, Vec::<String>::new());
        assert_eq!(
            state.entries,
            [
                bind("ctrl+e", "workbench.action.quickOpen"),
                KeybindingEntry { when: Some("editorTextFocus".into()), ..bind("ctrl+k ctrl+x", "-workbench.action.files.save") },
                KeybindingEntry { args: Some(json!({"text": "x"})), ..bind("alt+x", "type") },
            ]
        );
    }

    #[test]
    fn items_that_are_not_entries_are_errors_with_their_line() {
        let dir = tempfile::tempdir().unwrap();
        let text = "[\n  1,\n  {\"command\": \"x\"},\n  {\"key\": \"a\", \"command\": 2},\n  {\"key\": \"b\", \"command\": \"y\", \"when\": true},\n  {\"key\": \"c\", \"command\": \"z\"}\n]";
        let path = file(&dir, text);
        let state = read(&path);
        assert_eq!(state.entries, [bind("c", "z")]);
        let p = path.display();
        assert_eq!(
            state.errors,
            [
                format!("{p}: line 2: expected an object with \"key\" and \"command\""),
                format!("{p}: line 3: \"key\" is missing"),
                format!("{p}: line 4: \"command\" must be a string"),
                format!("{p}: line 5: \"when\" must be a string"),
            ]
        );
    }

    #[test]
    fn a_broken_file_has_one_error_and_no_entries() {
        let dir = tempfile::tempdir().unwrap();
        let path = file(&dir, "[\n  {\"key\": \"a\", \"command\": \"b\"}\n  {\n]");
        let state = read(&path);
        assert!(state.entries.is_empty());
        assert_eq!(state.errors.len(), 1);
        assert!(state.errors[0].starts_with(&format!("{}: line 3, column ", path.display())), "{}", state.errors[0]);
        assert!(read(&file(&dir, "{}")).errors[0].ends_with("line 1, column 1: expected an array"));
    }

    #[test]
    fn add_appends_entries_like_vs_code_and_keeps_comments() {
        let mut when = bind("ctrl+e", "workbench.action.quickOpen");
        when.when = Some("editorTextFocus".into());
        let out = add(TEMPLATE, &[when, bind("ctrl+p", "-workbench.action.quickOpen")]).unwrap();
        assert_eq!(
            out,
            "// Place your key bindings in this file to override the defaults\n[\n    {\n        \"key\": \"ctrl+e\",\n        \"command\": \"workbench.action.quickOpen\",\n        \"when\": \"editorTextFocus\"\n    },\n    {\n        \"key\": \"ctrl+p\",\n        \"command\": \"-workbench.action.quickOpen\"\n    }\n]\n"
        );
        let args = KeybindingEntry { args: Some(json!({"a": [1]})), ..bind("f5", "x") };
        assert!(add("", &[args]).unwrap().contains("\"args\": {\"a\":[1]}"));
    }

    #[test]
    fn add_refuses_a_broken_file() {
        assert!(add("[ {\"key\": ", &[bind("a", "b")]).is_err());
    }
}
