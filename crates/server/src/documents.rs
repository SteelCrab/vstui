//! Buffers for the extension API: text and selections with VS Code's
//! positions (UTF-16 code units), edits by range, and buffers without a
//! file (untitled documents and output channels).

use vstui_core::buffer::{Buffer, LineEnding, Selection};
use vstui_core::document::Document;
use vstui_core::folding::{self, FoldKind, FoldRange};
use vstui_core::syntax::Lang;
use vstui_protocol::{
    BufferEditParams, BufferRevealParams, BufferSelectParams, BufferState, BufferTextParams, BufferTextResult, EditorCommand, FindAction,
    OpenVirtualParams, RpcError, SetFoldingRangesParams, SetTextParams, TextPosition, TextSelection,
};

use crate::{Server, state};

/// The char index of a position, clamped to the text: a line past the end
/// is the end of the text, a character past the line is the line's end, and
/// a character inside a surrogate pair counts as the char it is part of.
pub fn char_index(buffer: &Buffer, pos: TextPosition) -> usize {
    let text = buffer.text();
    let line = pos.line as usize;
    if line >= text.len_lines() {
        return text.len_chars();
    }
    let start = text.line_to_char(line);
    let mut units = 0;
    let mut chars = 0;
    for ch in text.line(line).chars().take(buffer.line_len(line)) {
        units += ch.len_utf16();
        if units > pos.character as usize {
            break;
        }
        chars += 1;
    }
    start + chars
}

/// The position of a char index.
pub fn position(buffer: &Buffer, index: usize) -> TextPosition {
    let text = buffer.text();
    let index = index.min(text.len_chars());
    let line = text.char_to_line(index);
    let start = text.line_to_char(line);
    let character: usize = text.slice(start..index).chars().map(char::len_utf16).sum();
    TextPosition { line: line as u32, character: character as u32 }
}

fn selection(buffer: &Buffer, s: Selection) -> TextSelection {
    TextSelection { anchor: position(buffer, s.anchor), active: position(buffer, s.head) }
}

/// The selections, the primary one first.
fn selections(buffer: &Buffer) -> Vec<TextSelection> {
    let primary = buffer.primary_index();
    let all = buffer.selections();
    std::iter::once(all[primary])
        .chain(all.iter().enumerate().filter(|(i, _)| *i != primary).map(|(_, s)| *s))
        .map(|s| selection(buffer, s))
        .collect()
}

pub fn text_of(doc: &Document, include_text: bool) -> BufferTextResult {
    let buffer = doc.buffer();
    BufferTextResult {
        text: include_text.then(|| buffer.text().to_string()),
        version: doc.version(),
        dirty: buffer.is_dirty(),
        path: doc.path().display().to_string(),
        language: doc.lang().map(|l| l.name().to_string()),
        language_id: doc.language_id().map(String::from),
        eol: match buffer.line_ending() {
            LineEnding::Crlf => "\r\n".into(),
            LineEnding::Lf => "\n".into(),
        },
        selections: selections(buffer),
    }
}

/// Where a char index lands after the changes: changes before it move it,
/// a change around it puts it after the new text.
fn moved(pos: usize, changes: &[(std::ops::Range<usize>, String)]) -> usize {
    let mut shift: isize = 0;
    for (range, text) in changes {
        let len = text.chars().count() as isize;
        if range.end <= pos {
            shift += len - range.len() as isize;
        } else if range.start < pos {
            return (range.start as isize + shift + len) as usize;
        }
    }
    (pos as isize + shift) as usize
}

/// Replaces ranges as one undo step. The selections stay on the same
/// text, as in VS Code. Overlapping ranges are refused.
pub fn edit(doc: &mut Document, params: &BufferEditParams) -> Result<(), String> {
    let buffer = doc.buffer();
    let mut changes: Vec<(std::ops::Range<usize>, String)> = params
        .edits
        .iter()
        .map(|e| {
            let (a, b) = (char_index(buffer, e.range.start), char_index(buffer, e.range.end));
            (a.min(b)..a.max(b), e.text.replace("\r\n", "\n").replace('\r', "\n"))
        })
        .collect();
    changes.sort_by_key(|(r, _)| (r.start, r.end));
    if changes.windows(2).any(|w| w[1].0.start < w[0].0.end) {
        return Err("The edits overlap.".into());
    }
    let primary = buffer.primary_index();
    let kept: Vec<Selection> =
        buffer.selections().iter().map(|s| Selection { anchor: moved(s.anchor, &changes), head: moved(s.head, &changes) }).collect();
    doc.edit(|b| {
        b.replace_ranges(changes);
        b.set_selections(kept, primary);
    });
    Ok(())
}

/// Sets the selections, the first one primary, and scrolls to its cursor.
pub fn select(doc: &mut Document, selections: &[TextSelection]) {
    let buffer = doc.buffer();
    let all = selections.iter().map(|s| Selection { anchor: char_index(buffer, s.anchor), head: char_index(buffer, s.active) }).collect();
    doc.edit(|b| b.set_selections(all, 0));
}

/// Whether a command changes the text.
pub fn edits_text(command: &EditorCommand) -> bool {
    matches!(
        command,
        EditorCommand::Insert { .. }
            | EditorCommand::Paste { .. }
            | EditorCommand::Backspace
            | EditorCommand::DeleteForward
            | EditorCommand::DeleteWordLeft
            | EditorCommand::DeleteWordRight
            | EditorCommand::Newline
            | EditorCommand::InsertLineAfter
            | EditorCommand::InsertLineBefore
            | EditorCommand::Tab
            | EditorCommand::Undo
            | EditorCommand::Redo
    )
}

/// Whether a find action changes the text.
pub fn find_edits_text(action: &FindAction) -> bool {
    matches!(action, FindAction::Replace { .. } | FindAction::ReplaceAll { .. })
}

pub fn read_only_error() -> RpcError {
    RpcError { code: RpcError::SERVER, message: "This editor is read-only.".into() }
}

fn bad(message: String) -> RpcError {
    RpcError { code: RpcError::SERVER, message }
}

impl Server {
    pub(crate) fn buffer_text(&mut self, params: BufferTextParams) -> Result<BufferTextResult, RpcError> {
        let (_, doc) = self.doc(params.buffer_id)?;
        Ok(text_of(doc, params.include_text))
    }

    pub(crate) fn buffer_edit(&mut self, params: BufferEditParams) -> Result<BufferState, RpcError> {
        let (id, doc) = self.doc(params.buffer_id)?;
        if doc.read_only {
            return Err(read_only_error());
        }
        edit(doc, &params).map_err(bad)?;
        Ok(state(id, doc))
    }

    pub(crate) fn buffer_select(&mut self, params: BufferSelectParams) -> Result<BufferState, RpcError> {
        let (id, doc) = self.doc(params.buffer_id)?;
        select(doc, &params.selections);
        Ok(state(id, doc))
    }

    pub(crate) fn buffer_reveal(&mut self, params: BufferRevealParams) -> Result<BufferState, RpcError> {
        let (id, doc) = self.doc(params.buffer_id)?;
        doc.reveal_line(params.line as usize);
        Ok(state(id, doc))
    }

    /// Opens a buffer without a file. A read-only one starts with the
    /// cursor at its end, as an output channel shows its latest lines.
    pub(crate) fn buffer_open_virtual(&mut self, params: OpenVirtualParams) -> BufferState {
        let lang = params.language.as_deref().and_then(Lang::from_name);
        let mut doc = Document::from_text(&params.name, &params.text.replace("\r\n", "\n"), lang);
        doc.read_only = params.read_only;
        // No language server serves it: it has no file.
        doc.set_language_id(params.language.clone());
        if let Some(e) = &self.applied {
            doc.set_indent(e.tab_size, e.insert_spaces);
            crate::configure_folding(&mut doc, e.folding);
        }
        doc.resize(params.width as usize, params.height as usize);
        if doc.read_only {
            doc.edit(|b| b.move_cursors(vstui_core::buffer::Motion::DocEnd, false));
        }
        let id = self.next_id;
        self.next_id += 1;
        let result = state(id, &doc);
        self.docs.insert(id, doc);
        result
    }

    /// Replaces the text of a buffer without a file. A cursor at the end
    /// stays at the end.
    pub(crate) fn buffer_set_text(&mut self, params: SetTextParams) -> Result<BufferState, RpcError> {
        let (id, doc) = self.doc(params.buffer_id)?;
        if !doc.is_virtual() {
            return Err(bad(format!("{} is a file; edit it instead.", doc.path().display())));
        }
        let at_end = doc.buffer().primary().head == doc.buffer().text().len_chars();
        doc.reload(&params.text.replace("\r\n", "\n"));
        if at_end {
            doc.edit(|b| b.move_cursors(vstui_core::buffer::Motion::DocEnd, false));
        }
        Ok(state(id, doc))
    }

    /// Takes folding ranges the UI gathered from providers for a version
    /// of a buffer. They are data from servers and extensions: lines are
    /// clamped, and nesting and counts are sorted out in the document.
    pub(crate) fn buffer_set_folding_ranges(&mut self, params: SetFoldingRangesParams) -> Result<BufferState, RpcError> {
        let (id, doc) = self.doc(params.buffer_id)?;
        let ranges = params.ranges.map(|list| {
            list.into_iter()
                .take(folding::MAX_PROVIDED)
                .map(|r| FoldRange { start: r.start_line as usize, end: r.end_line as usize, kind: fold_kind(r.kind.as_deref()) })
                .collect()
        });
        doc.provide_folds(params.version, ranges);
        Ok(state(id, doc))
    }
}

/// LSP's `FoldingRangeKind`.
fn fold_kind(kind: Option<&str>) -> Option<FoldKind> {
    match kind? {
        "comment" => Some(FoldKind::Comment),
        "imports" => Some(FoldKind::Imports),
        "region" => Some(FoldKind::Region),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use serde_json::Value;
    use vstui_protocol::*;

    use super::*;

    fn ok(server: &mut Server, request: Request) -> Value {
        server.handle(request).0.expect("request succeeds")
    }

    fn err(server: &mut Server, request: Request) -> String {
        server.handle(request).0.expect_err("request fails").message
    }

    fn open(server: &mut Server, path: &Path) -> BufferState {
        serde_json::from_value(ok(server, Request::BufferOpen(OpenParams { path: path.display().to_string(), width: 40, height: 10 })))
            .unwrap()
    }

    fn text(server: &mut Server, id: u32) -> BufferTextResult {
        serde_json::from_value(ok(server, Request::BufferText(BufferTextParams { buffer_id: id, include_text: true }))).unwrap()
    }

    fn at(line: u32, character: u32) -> TextPosition {
        TextPosition { line, character }
    }

    fn change(start: TextPosition, end: TextPosition, text: &str) -> TextChange {
        TextChange { range: TextRange { start, end }, text: text.into() }
    }

    fn setup(content: &str) -> (tempfile::TempDir, Server, u32) {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), content).unwrap();
        let mut server = Server::new(dir.path().to_path_buf());
        let id = open(&mut server, &dir.path().join("a.txt")).buffer_id;
        (dir, server, id)
    }

    #[test]
    fn positions_count_utf16_code_units() {
        let b = Buffer::new("a😀b\n한글\n");
        assert_eq!(char_index(&b, at(0, 3)), 2);
        assert_eq!(char_index(&b, at(0, 2)), 1, "inside a surrogate pair");
        assert_eq!(char_index(&b, at(1, 1)), 5);
        assert_eq!(char_index(&b, at(1, 99)), 6, "past the line end");
        assert_eq!(char_index(&b, at(9, 0)), 7, "past the last line");
        assert_eq!(position(&b, 2), at(0, 3));
        assert_eq!(position(&b, 6), at(1, 2));
    }

    #[test]
    fn text_reports_version_selections_and_eol() {
        let (_dir, mut server, id) = setup("one\r\ntwo\r\n");
        let t = text(&mut server, id);
        assert_eq!(t.text.as_deref(), Some("one\ntwo\n"));
        assert_eq!(t.eol, "\r\n");
        assert_eq!(t.selections, [TextSelection { anchor: at(0, 0), active: at(0, 0) }]);
        let short: BufferTextResult =
            serde_json::from_value(ok(&mut server, Request::BufferText(BufferTextParams { buffer_id: id, include_text: false }))).unwrap();
        assert_eq!((short.text, short.version), (None, t.version));
    }

    #[test]
    fn edits_apply_as_one_undo_step_and_keep_the_selection() {
        let (_dir, mut server, id) = setup("hello world\nbye\n");
        ok(
            &mut server,
            Request::BufferSelect(BufferSelectParams {
                buffer_id: id,
                selections: vec![TextSelection { anchor: at(0, 6), active: at(0, 11) }],
            }),
        );
        let before = text(&mut server, id).version;
        let edits = vec![change(at(1, 0), at(1, 3), "ciao"), change(at(0, 0), at(0, 5), "hi")];
        let state: BufferState =
            serde_json::from_value(ok(&mut server, Request::BufferEdit(BufferEditParams { buffer_id: id, edits }))).unwrap();
        assert!(state.dirty);
        assert!(state.version > before);
        let t = text(&mut server, id);
        assert_eq!(t.text.as_deref(), Some("hi world\nciao\n"));
        assert_eq!(t.selections, [TextSelection { anchor: at(0, 3), active: at(0, 8) }]);
        ok(&mut server, Request::BufferCommand(CommandParams { buffer_id: id, command: EditorCommand::Undo }));
        assert_eq!(text(&mut server, id).text.as_deref(), Some("hello world\nbye\n"));
    }

    #[test]
    fn overlapping_edits_are_refused() {
        let (_dir, mut server, id) = setup("abcdef\n");
        let edits = vec![change(at(0, 0), at(0, 3), "x"), change(at(0, 2), at(0, 4), "y")];
        assert_eq!(err(&mut server, Request::BufferEdit(BufferEditParams { buffer_id: id, edits })), "The edits overlap.");
        assert_eq!(text(&mut server, id).text.as_deref(), Some("abcdef\n"));
    }

    #[test]
    fn select_sets_every_selection_primary_first() {
        let (_dir, mut server, id) = setup("abc\ndef\n");
        let sels = vec![TextSelection { anchor: at(1, 0), active: at(1, 2) }, TextSelection { anchor: at(0, 1), active: at(0, 1) }];
        let state: BufferState =
            serde_json::from_value(ok(&mut server, Request::BufferSelect(BufferSelectParams { buffer_id: id, selections: sels.clone() })))
                .unwrap();
        assert_eq!((state.cursor_line, state.cursor_count), (2, 2));
        assert_eq!(text(&mut server, id).selections, sels);
    }

    #[test]
    fn word_deletes_and_new_lines_edit_the_text() {
        let (_dir, mut server, id) = setup("  foo bar\n");
        let run = |server: &mut Server, command: EditorCommand| {
            ok(server, Request::BufferCommand(CommandParams { buffer_id: id, command }));
        };
        run(&mut server, EditorCommand::Move { motion: MotionKind::LineEnd, extend: false });
        run(&mut server, EditorCommand::DeleteWordLeft);
        assert_eq!(text(&mut server, id).text.as_deref(), Some("  foo \n"));
        run(&mut server, EditorCommand::InsertLineAfter);
        run(&mut server, EditorCommand::Insert { text: "x".into() });
        assert_eq!(text(&mut server, id).text.as_deref(), Some("  foo \n  x\n"));
        run(&mut server, EditorCommand::InsertLineBefore);
        run(&mut server, EditorCommand::Insert { text: "y".into() });
        assert_eq!(text(&mut server, id).text.as_deref(), Some("  foo \n  y\n  x\n"));
        run(&mut server, EditorCommand::Move { motion: MotionKind::DocStart, extend: false });
        run(&mut server, EditorCommand::DeleteWordRight);
        assert_eq!(text(&mut server, id).text.as_deref(), Some("foo \n  y\n  x\n"));
    }

    #[test]
    fn states_name_vs_codes_language_ids() {
        let (dir, mut server, id) = setup("plain\n");
        let value: SettingValue = serde_json::from_value(serde_json::json!({"*.mine": "rust"})).unwrap();
        let update = SettingsUpdateParams { scope: SettingsScope::Workspace, key: "files.associations".into(), value: Some(value) };
        assert_eq!(ok(&mut server, Request::SettingsUpdate(update))["error"], Value::Null);
        let cases = [("a.tsx", Some("typescriptreact")), ("a.md", Some("markdown")), ("a.py", Some("python")), ("b.mine", Some("rust"))];
        for (name, want) in cases {
            std::fs::write(dir.path().join(name), "x\n").unwrap();
            assert_eq!(open(&mut server, &dir.path().join(name)).language.as_deref(), want, "{name}");
        }
        // Plain text has none: the UI calls it plaintext.
        let state: BufferState = serde_json::from_value(ok(&mut server, Request::BufferCommand(CommandParams { buffer_id: id, command: EditorCommand::SelectAll }))).unwrap();
        assert_eq!(state.language, None);
    }

    #[test]
    fn text_gives_the_language_id_of_files_associations() {
        let (dir, mut server, id) = setup("plain\n");
        assert_eq!(text(&mut server, id).language_id, None);
        std::fs::write(dir.path().join("b.mine"), "x\n").unwrap();
        let value: SettingValue = serde_json::from_value(serde_json::json!({"*.mine": "rust"})).unwrap();
        let update = SettingsUpdateParams { scope: SettingsScope::Workspace, key: "files.associations".into(), value: Some(value) };
        assert_eq!(ok(&mut server, Request::SettingsUpdate(update))["error"], Value::Null);
        let mine = open(&mut server, &dir.path().join("b.mine")).buffer_id;
        assert_eq!(text(&mut server, mine).language_id.as_deref(), Some("rust"));
    }

    #[test]
    fn untitled_buffers_hold_text_and_are_not_saved() {
        let (dir, mut server, _) = setup("");
        let params = OpenVirtualParams {
            name: "Untitled-1".into(),
            text: "fn a() {}\n".into(),
            language: Some("rust".into()),
            read_only: false,
            width: 40,
            height: 10,
        };
        let state: BufferState = serde_json::from_value(ok(&mut server, Request::BufferOpenVirtual(params))).unwrap();
        assert_eq!(
            (state.path.as_str(), state.language.as_deref(), state.is_virtual, state.read_only),
            ("Untitled-1", Some("rust"), true, false)
        );
        let id = state.buffer_id;
        ok(&mut server, Request::BufferCommand(CommandParams { buffer_id: id, command: EditorCommand::Insert { text: "x".into() } }));
        assert_eq!(
            err(&mut server, Request::BufferSave(BufferRef { buffer_id: id })),
            "Untitled-1 has no file. Copy its text into a file to keep it."
        );
        assert!(!dir.path().join("Untitled-1").exists());
        assert!(!Path::new("Untitled-1").exists());
    }

    #[test]
    fn read_only_buffers_refuse_edits_and_follow_their_end() {
        let (_dir, mut server, _) = setup("");
        let params = OpenVirtualParams {
            name: "Output - Ext".into(),
            text: "a\nb\n".into(),
            language: None,
            read_only: true,
            width: 40,
            height: 10,
        };
        let state: BufferState = serde_json::from_value(ok(&mut server, Request::BufferOpenVirtual(params))).unwrap();
        let id = state.buffer_id;
        assert_eq!((state.read_only, state.cursor_line), (true, 3));
        let refused = "This editor is read-only.";
        let insert = EditorCommand::Insert { text: "x".into() };
        assert_eq!(err(&mut server, Request::BufferCommand(CommandParams { buffer_id: id, command: insert })), refused);
        let word_and_line = [EditorCommand::DeleteWordLeft, EditorCommand::DeleteWordRight, EditorCommand::InsertLineAfter, EditorCommand::InsertLineBefore];
        for command in word_and_line {
            assert_eq!(err(&mut server, Request::BufferCommand(CommandParams { buffer_id: id, command })), refused);
        }
        assert_eq!(err(&mut server, Request::BufferCopy(CopyParams { buffer_id: id, cut: true })), refused);
        let replace = FindAction::ReplaceAll { replacement: "z".into() };
        assert_eq!(err(&mut server, Request::BufferFind(FindParams { buffer_id: id, action: replace })), refused);
        let edits = vec![change(at(0, 0), at(0, 0), "x")];
        assert_eq!(err(&mut server, Request::BufferEdit(BufferEditParams { buffer_id: id, edits })), refused);
        ok(&mut server, Request::BufferCommand(CommandParams { buffer_id: id, command: EditorCommand::SelectAll }));
        ok(&mut server, Request::BufferCommand(CommandParams { buffer_id: id, command: EditorCommand::CollapseCursors }));
        ok(
            &mut server,
            Request::BufferCommand(CommandParams {
                buffer_id: id,
                command: EditorCommand::Move { motion: MotionKind::DocEnd, extend: false },
            }),
        );
        let state: BufferState =
            serde_json::from_value(ok(&mut server, Request::BufferSetText(SetTextParams { buffer_id: id, text: "a\nb\nc\n".into() })))
                .unwrap();
        assert_eq!(state.cursor_line, 4);
        assert_eq!(text(&mut server, id).text.as_deref(), Some("a\nb\nc\n"));
    }

    #[test]
    fn set_text_refuses_a_file_buffer() {
        let (_dir, mut server, id) = setup("x\n");
        let message = err(&mut server, Request::BufferSetText(SetTextParams { buffer_id: id, text: "y".into() }));
        assert!(message.ends_with("is a file; edit it instead."), "{message}");
    }
}
