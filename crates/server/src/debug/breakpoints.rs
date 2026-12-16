//! Breakpoints: kept per file by the server, moved with edits, and saved
//! per workspace in `debug-state.json` of the user config folder (with the
//! watch expressions), so they survive sessions and restarts.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use ropey::Rope;
use serde_json::{Value, json};
use vstui_core::document::Document;
use vstui_protocol::{DebugBreakpoint, DebugSetBreakpointParams};

/// The file in the user config folder.
pub const STATE_FILE: &str = "debug-state.json";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Breakpoint {
    pub id: u32,
    pub path: PathBuf,
    /// The user's line, from 1. The adapter's answers never change it.
    pub line: u32,
    /// The line the adapter set it on, while a session runs: shown in
    /// place of `line`, as VS Code does.
    pub shown_line: Option<u32>,
    pub enabled: bool,
    pub condition: Option<String>,
    pub hit_condition: Option<String>,
    pub log_message: Option<String>,
    pub verified: bool,
    pub message: Option<String>,
    /// The adapter's id, for its `breakpoint` events.
    pub adapter_id: Option<i64>,
}

/// A buffer's text when its breakpoints were last placed.
struct Snapshot {
    text: Rope,
    revision: u64,
}

#[derive(Default)]
pub struct Breakpoints {
    list: Vec<Breakpoint>,
    next_id: u32,
    snapshots: HashMap<u32, Snapshot>,
}

impl Breakpoints {
    #[cfg(test)]
    pub fn all(&self) -> &[Breakpoint] {
        &self.list
    }

    /// The breakpoints of a file, by line.
    pub fn in_file(&self, path: &Path) -> Vec<&Breakpoint> {
        let mut list: Vec<&Breakpoint> = self.list.iter().filter(|b| b.path == path).collect();
        list.sort_by_key(|b| b.line);
        list
    }

    /// The files with breakpoints, in the order of their first one.
    pub fn files(&self) -> Vec<PathBuf> {
        let mut files: Vec<PathBuf> = Vec::new();
        for b in &self.list {
            if !files.contains(&b.path) {
                files.push(b.path.clone());
            }
        }
        files
    }

    /// The breakpoint shown on a line: the adapter's line first, else the user's.
    fn at(&self, path: &Path, line: u32) -> Option<usize> {
        let shown = self.list.iter().position(|b| b.path == path && b.shown_line == Some(line));
        shown.or_else(|| self.list.iter().position(|b| b.path == path && b.shown_line.is_none() && b.line == line))
    }

    /// Adds a breakpoint on the line, or removes the one shown there.
    pub fn toggle(&mut self, path: &Path, line: u32) {
        match self.at(path, line) {
            Some(i) => {
                self.list.remove(i);
            }
            None => self.add(path, line, None, None, None),
        }
    }

    /// Puts a breakpoint with these fields on the line, in place of the
    /// one shown there (which keeps its own line).
    pub fn set(&mut self, params: &DebugSetBreakpointParams) {
        let path = Path::new(&params.path);
        let line = match self.at(path, params.line) {
            Some(i) => self.list.remove(i).line,
            None => params.line,
        };
        self.list.retain(|b| !(b.path == path && b.line == line));
        let some = |s: &Option<String>| s.clone().filter(|s| !s.is_empty());
        self.add(path, line, some(&params.condition), some(&params.hit_condition), some(&params.log_message));
    }

    fn add(&mut self, path: &Path, line: u32, condition: Option<String>, hit_condition: Option<String>, log_message: Option<String>) {
        self.next_id += 1;
        self.list.push(Breakpoint {
            id: self.next_id,
            path: path.to_path_buf(),
            line: line.max(1),
            shown_line: None,
            enabled: true,
            condition,
            hit_condition,
            log_message,
            verified: false,
            message: None,
            adapter_id: None,
        });
    }

    /// Changes a breakpoint; returns its file.
    pub fn enable(&mut self, id: u32, enabled: bool) -> Option<PathBuf> {
        let b = self.list.iter_mut().find(|b| b.id == id)?;
        b.enabled = enabled;
        if !enabled {
            b.verified = false;
        }
        Some(b.path.clone())
    }

    /// Removes a breakpoint; returns its file.
    pub fn remove(&mut self, id: u32) -> Option<PathBuf> {
        let i = self.list.iter().position(|b| b.id == id)?;
        Some(self.list.remove(i).path)
    }

    /// Removes every breakpoint; returns their files.
    pub fn clear(&mut self) -> Vec<PathBuf> {
        let files = self.files();
        self.list.clear();
        files
    }

    /// Moves breakpoints with the edits of open buffers since the last
    /// call. Returns the files whose breakpoints moved.
    pub fn track(&mut self, docs: &HashMap<u32, Document>) -> Vec<PathBuf> {
        self.snapshots.retain(|id, _| docs.contains_key(id));
        let mut moved = Vec::new();
        let mut ids: Vec<u32> = docs.keys().copied().collect();
        ids.sort_unstable();
        for id in ids {
            let doc = &docs[&id];
            let path = doc.path();
            if !self.list.iter().any(|b| b.path == path) {
                self.snapshots.remove(&id);
                continue;
            }
            let text = doc.buffer().text();
            let snapshot = Snapshot { text: text.clone(), revision: doc.revision() };
            let Some(old) = self.snapshots.insert(id, snapshot) else { continue };
            if old.revision == doc.revision() {
                continue;
            }
            if self.move_lines(path, &old.text, text) {
                moved.push(path.to_path_buf());
            }
        }
        moved
    }

    /// Moves the breakpoints of a file from `old` to `new`; two that land
    /// on one line become one. Returns whether any moved.
    fn move_lines(&mut self, path: &Path, old: &Rope, new: &Rope) -> bool {
        let mut moved = false;
        for b in self.list.iter_mut().filter(|b| b.path == path) {
            let line = moved_line(old, new, b.line as usize - 1) as u32 + 1;
            moved |= line != b.line;
            b.line = line;
            b.shown_line = b.shown_line.map(|l| moved_line(old, new, l as usize - 1) as u32 + 1);
        }
        let mut seen = Vec::new();
        self.list.retain(|b| {
            if b.path != path {
                return true;
            }
            let fresh = !seen.contains(&b.line);
            seen.push(b.line);
            fresh
        });
        moved
    }

    /// The `setBreakpoints` arguments of a file: its enabled breakpoints,
    /// at the user's lines; and their ids, in the order the answer has them.
    pub fn arguments(&self, path: &Path) -> (Value, Vec<u32>) {
        let enabled: Vec<&Breakpoint> = self.in_file(path).into_iter().filter(|b| b.enabled).collect();
        let breakpoints: Vec<Value> = enabled
            .iter()
            .map(|b| {
                let mut item = json!({"line": b.line});
                for (key, value) in [("condition", &b.condition), ("hitCondition", &b.hit_condition), ("logMessage", &b.log_message)] {
                    if let Some(value) = value {
                        item[key] = json!(value);
                    }
                }
                item
            })
            .collect();
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let arguments = json!({
            "source": {"path": path.display().to_string(), "name": name},
            "breakpoints": breakpoints,
            "lines": enabled.iter().map(|b| b.line).collect::<Vec<_>>(),
            "sourceModified": false,
        });
        (arguments, enabled.iter().map(|b| b.id).collect())
    }

    /// Takes the adapter's answer to `setBreakpoints`: one entry per
    /// breakpoint `ids` of the request, in order. Breakpoints removed or
    /// disabled since are skipped.
    pub fn verified(&mut self, ids: &[u32], answers: &[Value]) {
        for (id, answer) in ids.iter().zip(answers) {
            let Some(b) = self.list.iter_mut().find(|b| b.id == *id && b.enabled) else { continue };
            b.adapter_id = answer.get("id").and_then(Value::as_i64);
            apply(b, answer);
        }
    }

    /// Takes a `breakpoint` event's breakpoint; returns whether it was one
    /// of these.
    pub fn changed(&mut self, breakpoint: &Value) -> bool {
        let Some(id) = breakpoint.get("id").and_then(Value::as_i64) else { return false };
        let Some(b) = self.list.iter_mut().find(|b| b.adapter_id == Some(id)) else { return false };
        apply(b, breakpoint);
        true
    }

    /// A session ended: no breakpoint is set any more.
    pub fn unverify(&mut self) {
        for b in &mut self.list {
            b.verified = false;
            b.message = None;
            b.adapter_id = None;
            b.shown_line = None;
        }
    }

    pub fn to_protocol(&self) -> Vec<DebugBreakpoint> {
        self.list
            .iter()
            .map(|b| DebugBreakpoint {
                id: b.id,
                path: b.path.display().to_string(),
                line: b.shown_line.unwrap_or(b.line),
                enabled: b.enabled,
                verified: b.verified,
                condition: b.condition.clone(),
                hit_condition: b.hit_condition.clone(),
                log_message: b.log_message.clone(),
                message: b.message.clone(),
            })
            .collect()
    }

    /// Takes saved breakpoints (see [`Breakpoints::saved`]).
    pub fn restore(&mut self, saved: &Value) {
        for item in saved.as_array().into_iter().flatten() {
            let text = |key: &str| item.get(key).and_then(Value::as_str).map(String::from);
            let (Some(path), Some(line)) = (text("path"), item.get("line").and_then(Value::as_u64)) else { continue };
            self.add(Path::new(&path), line as u32, text("condition"), text("hitCondition"), text("logMessage"));
            if let Some(b) = self.list.last_mut() {
                b.enabled = item.get("enabled").and_then(Value::as_bool).unwrap_or(true);
            }
        }
    }

    /// What [`Breakpoints::restore`] takes.
    pub fn saved(&self) -> Value {
        let items: Vec<Value> = self
            .list
            .iter()
            .map(|b| {
                let mut item = json!({"path": b.path.display().to_string(), "line": b.line, "enabled": b.enabled});
                for (key, value) in [("condition", &b.condition), ("hitCondition", &b.hit_condition), ("logMessage", &b.log_message)] {
                    if let Some(value) = value {
                        item[key] = json!(value);
                    }
                }
                item
            })
            .collect();
        Value::Array(items)
    }
}

/// Takes what an adapter says of a breakpoint: verified, the line it
/// is on for this session, message.
fn apply(b: &mut Breakpoint, answer: &Value) {
    b.verified = answer.get("verified").and_then(Value::as_bool).unwrap_or(false);
    if let Some(line) = answer.get("line").and_then(Value::as_u64).filter(|l| *l > 0) {
        b.shown_line = (line as u32 != b.line).then_some(line as u32);
    }
    b.message = answer.get("message").and_then(Value::as_str).map(String::from);
}

/// The line `line` (from 0) of `old` is on after the change to `new`.
pub fn moved_line(old: &Rope, new: &Rope, line: usize) -> usize {
    let (start, old_end, new_end) = crate::language::changed_range(old, new);
    if line >= old.len_lines() {
        return line;
    }
    let at = old.line_to_char(line);
    match at {
        _ if at < start => line,
        _ if at >= old_end => new.char_to_line(at - old_end + new_end),
        // The start of the line was replaced: what took its place.
        _ => new.char_to_line(start.min(new.len_chars())),
    }
}

/// The saved state of the workspace `root` in `file`: `{"breakpoints": [...], "watch": [...]}`.
pub fn load(file: &Path, root: &Path) -> Value {
    let all: Value = std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
    all.get(root.display().to_string()).cloned().unwrap_or(Value::Null)
}

/// Saves the state of `root`; other workspaces' stay.
pub fn save(file: &Path, root: &Path, state: Value) -> Result<(), String> {
    let text = std::fs::read_to_string(file).unwrap_or_default();
    let mut all: Value = serde_json::from_str(&text).ok().filter(Value::is_object).unwrap_or_else(|| json!({}));
    all[root.display().to_string()] = state;
    let text = serde_json::to_string_pretty(&all).map_err(|e| e.to_string())?;
    crate::write_file(file, &(text + "\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(old: &str, new: &str, line: usize) -> usize {
        moved_line(&Rope::from_str(old), &Rope::from_str(new), line)
    }

    #[test]
    fn lines_move_with_lines_inserted_or_deleted_above() {
        let text = "a\nb\nc\nd\n";
        assert_eq!(line(text, "a\nX\nb\nc\nd\n", 2), 3, "a line inserted above");
        assert_eq!(line(text, "a\nb\nX\nc\nd\n", 2), 3, "a line inserted right above");
        assert_eq!(line(text, "a\nb\nc\nX\nd\n", 2), 2, "a line inserted below");
        assert_eq!(line(text, "b\nc\nd\n", 2), 1, "a line deleted above");
        assert_eq!(line(text, "a\nb\ncc\nd\n", 2), 2, "the line itself edited");
        assert_eq!(line(text, "a\nb\nd\n", 2), 2, "the line deleted: the next line takes it");
        assert_eq!(line(text, "a\nb\nc\nd\n", 3), 3, "nothing changed");
        assert_eq!(line(text, "a\nb\nc\n\n\nd\n", 3), 5, "two lines inserted above");
    }

    fn params(path: &str, line: u32) -> DebugSetBreakpointParams {
        DebugSetBreakpointParams { path: path.into(), line, condition: None, hit_condition: None, log_message: None }
    }

    #[test]
    fn toggle_adds_and_removes_and_set_replaces() {
        let mut bps = Breakpoints::default();
        bps.toggle(Path::new("/w/a.rs"), 3);
        bps.toggle(Path::new("/w/b.rs"), 1);
        bps.toggle(Path::new("/w/a.rs"), 1);
        assert_eq!(bps.in_file(Path::new("/w/a.rs")).iter().map(|b| b.line).collect::<Vec<_>>(), [1, 3]);
        assert_eq!(bps.files(), [PathBuf::from("/w/a.rs"), PathBuf::from("/w/b.rs")]);
        bps.toggle(Path::new("/w/a.rs"), 3);
        assert_eq!(bps.in_file(Path::new("/w/a.rs")).len(), 1);
        bps.set(&DebugSetBreakpointParams { condition: Some("x > 1".into()), ..params("/w/a.rs", 1) });
        let all = bps.in_file(Path::new("/w/a.rs"));
        assert_eq!((all.len(), all[0].condition.as_deref()), (1, Some("x > 1")));
        let id = all[0].id;
        assert_eq!(bps.enable(id, false), Some(PathBuf::from("/w/a.rs")));
        assert!(!bps.in_file(Path::new("/w/a.rs"))[0].enabled);
        assert_eq!(bps.remove(id), Some(PathBuf::from("/w/a.rs")));
        assert_eq!(bps.clear(), [PathBuf::from("/w/b.rs")]);
        assert!(bps.all().is_empty());
    }

    #[test]
    fn set_breakpoints_arguments_carry_conditions_and_log_messages() {
        let mut bps = Breakpoints::default();
        bps.set(&DebugSetBreakpointParams { condition: Some("i == 3".into()), hit_condition: Some("2".into()), ..params("/w/a.rs", 4) });
        bps.set(&DebugSetBreakpointParams { log_message: Some("i is {i}".into()), ..params("/w/a.rs", 2) });
        bps.toggle(Path::new("/w/a.rs"), 9);
        let off = bps.in_file(Path::new("/w/a.rs"))[2].id;
        bps.enable(off, false);
        let (arguments, ids) = bps.arguments(Path::new("/w/a.rs"));
        let enabled: Vec<u32> = bps.in_file(Path::new("/w/a.rs"))[..2].iter().map(|b| b.id).collect();
        assert_eq!(ids, enabled);
        assert_eq!(
            arguments,
            json!({
                "source": {"path": "/w/a.rs", "name": "a.rs"},
                "breakpoints": [{"line": 2, "logMessage": "i is {i}"}, {"line": 4, "condition": "i == 3", "hitCondition": "2"}],
                "lines": [2, 4],
                "sourceModified": false,
            })
        );
    }

    #[test]
    fn answers_and_events_verify_and_move_breakpoints() {
        let mut bps = Breakpoints::default();
        bps.toggle(Path::new("/w/a.rs"), 2);
        bps.toggle(Path::new("/w/a.rs"), 5);
        let (_, ids) = bps.arguments(Path::new("/w/a.rs"));
        bps.verified(&ids, &[json!({"id": 7, "verified": true, "line": 3}), json!({"id": 8, "verified": false, "message": "no code"})]);
        let list = bps.to_protocol();
        assert_eq!((list[0].line, list[0].verified), (3, true));
        assert_eq!((list[1].line, list[1].verified, list[1].message.as_deref()), (5, false, Some("no code")));
        assert!(bps.changed(&json!({"id": 8, "verified": true, "line": 6})));
        assert!(!bps.changed(&json!({"id": 99, "verified": true})));
        assert_eq!((bps.to_protocol()[1].line, bps.to_protocol()[1].verified), (6, true));
        // The user's lines stay: what is saved and sent.
        assert_eq!(bps.all().iter().map(|b| b.line).collect::<Vec<_>>(), [2, 5]);
        assert_eq!(bps.arguments(Path::new("/w/a.rs")).0["lines"], json!([2, 5]));
        bps.unverify();
        assert!(bps.to_protocol().iter().all(|b| !b.verified));
        assert_eq!(bps.to_protocol().iter().map(|b| b.line).collect::<Vec<_>>(), [2, 5]);
    }

    #[test]
    fn breakpoints_follow_edits_of_open_buffers() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.txt");
        std::fs::write(&path, "one\ntwo\nthree\n").unwrap();
        let mut doc = Document::open(&path).unwrap();
        let mut bps = Breakpoints::default();
        bps.toggle(&path, 3);
        let mut docs = HashMap::from([(1, doc)]);
        assert!(bps.track(&docs).is_empty(), "the first look only remembers the text");
        doc = docs.remove(&1).unwrap();
        doc.edit(|b| b.insert("zero\n"));
        let docs = HashMap::from([(1, doc)]);
        assert_eq!(bps.track(&docs), std::slice::from_ref(&path));
        assert_eq!(bps.in_file(&path)[0].line, 4);
        assert!(bps.track(&docs).is_empty());
    }

    #[test]
    fn saved_breakpoints_come_back_per_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(STATE_FILE);
        let mut bps = Breakpoints::default();
        bps.set(&DebugSetBreakpointParams { log_message: Some("hi".into()), ..params("/w/a.rs", 4) });
        bps.toggle(Path::new("/w/b.rs"), 1);
        save(&file, Path::new("/w"), json!({"breakpoints": bps.saved(), "watch": ["x"]})).unwrap();
        save(&file, Path::new("/other"), json!({"breakpoints": [], "watch": ["y"]})).unwrap();
        let state = load(&file, Path::new("/w"));
        assert_eq!(state["watch"], json!(["x"]));
        let mut back = Breakpoints::default();
        back.restore(&state["breakpoints"]);
        let list = back.to_protocol();
        assert_eq!(list.iter().map(|b| (b.path.as_str(), b.line)).collect::<Vec<_>>(), [("/w/a.rs", 4), ("/w/b.rs", 1)]);
        assert_eq!(list[0].log_message.as_deref(), Some("hi"));
        assert_eq!(load(&file, Path::new("/other"))["watch"], json!(["y"]));
        assert_eq!(load(&dir.path().join("none.json"), Path::new("/w")), Value::Null);
    }
}
