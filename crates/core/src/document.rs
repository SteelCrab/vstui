//! An open file: its buffer, syntax tree and view.

use std::hash::{DefaultHasher, Hasher};
use std::io;
use std::ops::Range;
use std::path::{Path, PathBuf};

use ropey::Rope;

use crate::buffer::Buffer;
use crate::diagnostic::{self, Diagnostic};
use crate::diff::{LineChange, line_changes};
use crate::search::{FindStatus, Matcher, Query};
use crate::snippet::{DocumentVariables, Layout, Session, SnippetEnv, SnippetState};
use crate::syntax::{Lang, Syntax};
use crate::view::{Frame, View};

/// What [`Document::check_disk`] found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiskChange {
    /// The file holds what the document last read or wrote, or cannot be read.
    None,
    /// The buffer had no unsaved changes and took the new content.
    Reloaded,
    /// The file changed, but the buffer has unsaved changes. They are kept.
    Conflict,
}

/// Identifies file content without keeping a copy of it.
fn fingerprint(bytes: &[u8]) -> u64 {
    let mut hasher = DefaultHasher::new();
    hasher.write(bytes);
    hasher.finish()
}

/// Index of the first match, if any.
fn first(matches: &[Range<usize>]) -> Option<usize> {
    (!matches.is_empty()).then_some(0)
}

pub struct Document {
    path: PathBuf,
    buffer: Buffer,
    lang: Option<Lang>,
    syntax: Option<Syntax>,
    find: Option<Find>,
    /// Fingerprint of the bytes this document last read from or wrote to
    /// its file; `None` when the file did not exist.
    disk: Option<u64>,
    /// The text the gutter compares with (the staged file), LF line
    /// breaks; `None` gives no marks.
    diff_base: Option<String>,
    /// The gutter mark of each line, from `diff_base`.
    changes: Vec<Option<LineChange>>,
    /// VS Code's language id, such as `rust`; `None` is plain text.
    language_id: Option<String>,
    diagnostics: Vec<Diagnostic>,
    /// Grows with every change of the text.
    version: u32,
    /// Made by [`Document::from_text`]: `path` is only a name.
    is_virtual: bool,
    /// Edits are refused by the server, such as in an extension's output.
    pub read_only: bool,
    pub view: View,
    /// Snippet mode: the tab stops of the snippet inserted last.
    snippet: Option<Session>,
}

/// An active find query and its matches in the current text.
struct Find {
    matcher: Result<Matcher, String>,
    matches: Vec<Range<usize>>,
}

impl Find {
    fn new(query: &Query, text: &Rope) -> Self {
        let mut find = Self { matcher: Matcher::new(query), matches: Vec::new() };
        find.refresh(text);
        find
    }

    fn refresh(&mut self, text: &Rope) {
        if let Ok(matcher) = &self.matcher {
            self.matches = matcher.find_all(text);
        }
    }
}

impl Document {
    /// Opens a file. A missing file opens as an empty document that is
    /// created on save. Files that are not UTF-8 are refused.
    pub fn open(path: &Path) -> io::Result<Self> {
        let (content, disk) = match std::fs::read(path) {
            Ok(bytes) => {
                let disk = Some(fingerprint(&bytes));
                let content = String::from_utf8(bytes)
                    .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, format!("{} is not UTF-8 text", path.display())))?;
                (content, disk)
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => (String::new(), None),
            Err(e) => return Err(e),
        };
        let buffer = Buffer::new(&content);
        let lang = Lang::from_path(path);
        let syntax = lang.map(|l| Syntax::new(l, buffer.text()));
        Ok(Self {
            path: path.to_path_buf(),
            buffer,
            lang,
            syntax,
            find: None,
            disk,
            diff_base: None,
            changes: Vec::new(),
            language_id: None,
            diagnostics: Vec::new(),
            version: 1,
            is_virtual: false,
            read_only: false,
            view: View::new(80, 24),
            snippet: None,
        })
    }

    /// A document that holds `text` and has no file: `name` stands in
    /// for its path. It is never read from or written to disk by itself.
    pub fn from_text(name: &str, text: &str, lang: Option<Lang>) -> Self {
        let buffer = Buffer::new(text);
        let syntax = lang.map(|l| Syntax::new(l, buffer.text()));
        Self {
            path: PathBuf::from(name),
            buffer,
            lang,
            syntax,
            find: None,
            disk: None,
            diff_base: None,
            changes: Vec::new(),
            language_id: None,
            diagnostics: Vec::new(),
            version: 1,
            is_virtual: true,
            read_only: false,
            view: View::new(80, 24),
            snippet: None,
        }
    }

    /// Whether the document has no file; see [`Document::from_text`].
    pub fn is_virtual(&self) -> bool {
        self.is_virtual
    }

    /// Grows with every change of the text, as VS Code's document version.
    pub fn version(&self) -> u32 {
        self.version
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn lang(&self) -> Option<Lang> {
        self.lang
    }

    pub fn buffer(&self) -> &Buffer {
        &self.buffer
    }

    pub fn language_id(&self) -> Option<&str> {
        self.language_id.as_deref()
    }

    pub fn set_language_id(&mut self, id: Option<String>) {
        self.language_id = id;
    }

    /// Grows with every change of the text, so a reader can tell whether
    /// the text changed since it last looked.
    pub fn revision(&self) -> u64 {
        u64::from(self.version)
    }

    pub fn diagnostics(&self) -> &[Diagnostic] {
        &self.diagnostics
    }

    /// Sets the problems to draw; their ranges then follow edits.
    pub fn set_diagnostics(&mut self, diagnostics: Vec<Diagnostic>) {
        self.diagnostics = diagnostics;
    }

    /// The message of the most severe problem at the primary cursor.
    pub fn problem_at_cursor(&self) -> Option<&str> {
        let head = self.buffer.primary().head;
        let at = self.diagnostics.iter().filter(|d| d.range.start <= head && head <= d.range.end);
        at.min_by_key(|d| d.severity).map(|d| d.message.as_str())
    }

    /// Runs an edit or cursor change, then updates the syntax tree and
    /// scrolls the view to the primary cursor.
    pub fn edit(&mut self, f: impl FnOnce(&mut Buffer)) {
        self.apply(f);
        self.view.scroll_to_cursor(&self.buffer);
    }

    /// Runs an edit and updates the syntax tree and matches. The view does
    /// not follow the cursor.
    fn apply(&mut self, f: impl FnOnce(&mut Buffer)) {
        f(&mut self.buffer);
        let edits = self.buffer.take_edits();
        if let Some(syntax) = &mut self.syntax {
            syntax.apply(&edits, self.buffer.text());
        }
        if let Some(find) = self.find.as_mut().filter(|_| !edits.is_empty()) {
            find.refresh(self.buffer.text());
        }
        if !edits.is_empty() {
            self.version += 1;
            diagnostic::shift(&mut self.diagnostics, &edits);
            self.refresh_changes();
        }
        if let Some(session) = &mut self.snippet {
            session.shift(&edits);
            // A cursor outside the snippet ends snippet mode.
            if !session.covers(self.buffer.selections()) {
                self.snippet = None;
            }
        }
    }

    /// Replaces `range` with a snippet: its lines get the indent of the
    /// line, its tabs follow the indent settings, and its first tab stop is
    /// selected (snippet mode). Without tab stops the cursor goes to its
    /// final stop. One undo step.
    pub fn insert_snippet(&mut self, range: Range<usize>, snippet: &str, env: &SnippetEnv) {
        let text = self.buffer.text();
        let range = range.start.min(text.len_chars())..range.end.min(text.len_chars());
        let line = text.char_to_line(range.start);
        let line_start = text.line_to_char(line);
        let line_text = text.line(line).to_string();
        let line_text = line_text.trim_end_matches('\n');
        let indent: String = line_text.chars().take_while(|c| *c == ' ' || *c == '\t').collect();
        let tab = self.buffer.insert_spaces().then(|| " ".repeat(self.buffer.tab_width()));
        let before = text.slice(line_start..range.start).to_string();
        let layout = Layout { indent, tab, line_start: before.trim().is_empty() };
        let selection = self.buffer.primary();
        let vars = DocumentVariables {
            selected_text: text.slice(selection.start()..selection.end()).to_string(),
            current_line: line_text.to_string(),
            current_word: word_at(text, selection.head),
            line_index: text.char_to_line(selection.head),
            path: &self.path,
            env,
        };
        let expanded = crate::snippet::expand(&crate::snippet::parse(snippet), &vars, &layout);
        let at = range.start;
        let end = expanded.stops.last().and_then(|s| s.occurrences.first()).map_or(0..0, |o| o.range.clone());
        let session = Session::new(expanded.clone(), at);
        self.snippet = None;
        self.apply(|b| b.apply_edits(vec![(range, expanded.text)], Some(0)));
        match session {
            Some(session) => {
                let ranges = session.editable();
                self.snippet = Some(session);
                self.apply(|b| b.select_ranges(&ranges, 0));
            }
            None => {
                let end = end.start + at..end.end + at;
                self.apply(|b| b.select_ranges(std::slice::from_ref(&end), 0));
            }
        }
        self.view.scroll_to_cursor(&self.buffer);
    }

    /// Snippet mode, if on.
    pub fn snippet_state(&self) -> Option<SnippetState> {
        self.snippet.as_ref().map(Session::state)
    }

    /// Tab in snippet mode: the next tab stop, or the final one, which ends
    /// snippet mode. Transformed mirrors of the stop left are updated.
    pub fn next_tabstop(&mut self) {
        self.jump(1);
    }

    /// Shift+Tab in snippet mode: the tab stop before.
    pub fn prev_tabstop(&mut self) {
        self.jump(-1);
    }

    /// Ends snippet mode; the selections stay.
    pub fn leave_snippet(&mut self) {
        self.snippet = None;
    }

    fn jump(&mut self, delta: isize) {
        let Some(session) = &self.snippet else { return };
        for (i, range, text) in session.transforms(self.buffer.text()) {
            let len = text.chars().count();
            self.apply(|b| b.apply_edits(vec![(range.clone(), text)], None));
            if let Some(session) = &mut self.snippet {
                session.set_range(i, range.start..range.start + len);
            }
        }
        let Some(session) = &mut self.snippet else { return };
        let ranges = if session.go(delta) {
            session.editable()
        } else {
            let end = session.final_range();
            self.snippet = None;
            vec![end]
        };
        self.edit(|b| b.select_ranges(&ranges, 0));
    }

    /// Sets the text the gutter compares with; CRLF counts as LF, as in the
    /// buffer. Returns whether it differs from the previous base.
    pub fn set_diff_base(&mut self, base: Option<&str>) -> bool {
        let base = base.map(|b| b.replace("\r\n", "\n"));
        if base == self.diff_base {
            return false;
        }
        self.diff_base = base;
        self.refresh_changes();
        true
    }

    fn refresh_changes(&mut self) {
        self.changes = match &self.diff_base {
            Some(base) => line_changes(base, &self.buffer.text().to_string()),
            None => Vec::new(),
        };
    }

    /// Starts or changes the find query and selects the first match that
    /// starts at or after the primary selection, wrapping around.
    pub fn find_search(&mut self, query: Query) {
        let find = Find::new(&query, self.buffer.text());
        let from = self.buffer.primary().start();
        let target = find.matches.iter().position(|m| m.start >= from).or_else(|| first(&find.matches));
        self.find = Some(find);
        self.select_match(target);
    }

    pub fn find_next(&mut self) {
        let Some(find) = &self.find else { return };
        let from = self.buffer.primary().end();
        let target = find.matches.iter().position(|m| m.start >= from).or_else(|| first(&find.matches));
        self.select_match(target);
    }

    pub fn find_previous(&mut self) {
        let Some(find) = &self.find else { return };
        let from = self.buffer.primary().start();
        let target = find.matches.iter().rposition(|m| m.end <= from).or_else(|| find.matches.len().checked_sub(1));
        self.select_match(target);
    }

    /// Replaces the primary selection if it is a match, then selects the
    /// next match.
    pub fn find_replace(&mut self, replacement: &str) {
        let Some(Find { matcher: Ok(matcher), .. }) = &self.find else { return };
        let selected = self.buffer.primary();
        let hit = matcher
            .replacements(self.buffer.text(), replacement)
            .into_iter()
            .find(|(r, _)| r.start == selected.start() && r.end == selected.end());
        if let Some(hit) = hit {
            self.edit(|b| b.replace_ranges(vec![hit]));
        }
        self.find_next();
    }

    /// Replaces every match as one undo step. Returns how many.
    pub fn find_replace_all(&mut self, replacement: &str) -> usize {
        let Some(Find { matcher: Ok(matcher), .. }) = &self.find else { return 0 };
        let all = matcher.replacements(self.buffer.text(), replacement);
        let count = all.len();
        if count > 0 {
            self.edit(|b| {
                b.replace_ranges(all);
                b.collapse_to_primary();
            });
        }
        count
    }

    /// Selects every match, one cursor each.
    pub fn find_select_all(&mut self) {
        let Some(find) = &self.find else { return };
        if find.matches.is_empty() {
            return;
        }
        let from = self.buffer.primary().start();
        let primary = find.matches.iter().position(|m| m.start >= from).unwrap_or(0);
        let ranges = find.matches.clone();
        self.edit(|b| b.select_ranges(&ranges, primary));
    }

    pub fn find_close(&mut self) {
        self.find = None;
    }

    pub fn find_status(&self) -> Option<FindStatus> {
        let find = self.find.as_ref()?;
        let s = self.buffer.primary();
        let current = find.matches.iter().position(|m| m.start == s.start() && m.end == s.end()).map(|i| i + 1);
        Some(FindStatus { count: find.matches.len(), current, error: find.matcher.as_ref().err().cloned() })
    }

    fn select_match(&mut self, index: Option<usize>) {
        let Some(range) = index.and_then(|i| self.find.as_ref()?.matches.get(i).cloned()) else { return };
        self.edit(|b| b.select_ranges(&[range], 0));
    }

    /// Takes new content from disk; see [`Buffer::reload`].
    /// The view stays where it is, so a file that grows outside (a log)
    /// does not pull the view to the cursor.
    pub fn reload(&mut self, content: &str) {
        self.apply(|b| b.reload(content));
        self.view.scroll_by(&self.buffer, 0);
        self.disk = Some(fingerprint(content.as_bytes()));
    }

    /// Reads the file after an outside change. Content this document read
    /// or wrote last is no change, so its own save never counts, and each
    /// outside change is reported once. A deleted, unreadable or non-UTF-8
    /// file leaves the buffer as it is.
    pub fn check_disk(&mut self) -> DiskChange {
        let Ok(bytes) = std::fs::read(&self.path) else { return DiskChange::None };
        let disk = Some(fingerprint(&bytes));
        if disk == self.disk {
            return DiskChange::None;
        }
        self.disk = disk;
        let Ok(content) = String::from_utf8(bytes) else { return DiskChange::None };
        if self.buffer.is_dirty() {
            return DiskChange::Conflict;
        }
        if content == self.buffer.content_for_save() {
            return DiskChange::None;
        }
        self.reload(&content);
        DiskChange::Reloaded
    }

    /// Selects chars `start..end` of `line`, clamped to the text, with the
    /// cursor at `end`. A line off screen is scrolled to a third of the way
    /// down; a line on screen keeps the scroll.
    pub fn select_in_line(&mut self, line: usize, start: usize, end: usize) {
        let text = self.buffer.text();
        let line = line.min(text.len_lines() - 1);
        let first = text.line_to_char(line);
        let len = self.buffer.line_len(line);
        let range = first + start.min(len)..first + end.min(len);
        self.apply(|b| b.select_ranges(&[range], 0));
        self.view.reveal_line(line);
        self.view.scroll_to_cursor(&self.buffer);
    }

    /// Sets the size of the text area in cells.
    pub fn resize(&mut self, width: usize, height: usize) {
        self.view.width = width;
        self.view.height = height;
        self.view.scroll_to_cursor(&self.buffer);
    }

    /// Scrolls without moving the cursor, as a mouse wheel does.
    pub fn scroll(&mut self, lines: isize) {
        self.view.scroll_by(&self.buffer, lines);
    }

    /// See [`Buffer::set_indent`].
    pub fn set_indent(&mut self, tab_width: usize, insert_spaces: bool) -> bool {
        self.buffer.set_indent(tab_width, insert_spaces)
    }

    /// Cleans the text up before a save; see [`Buffer::clean_up`]. The view
    /// does not move.
    pub fn clean_up_for_save(&mut self, trim_trailing_whitespace: bool, insert_final_newline: bool) -> bool {
        let mut changed = false;
        self.apply(|b| changed = b.clean_up(trim_trailing_whitespace, insert_final_newline));
        changed
    }

    pub fn save(&mut self) -> io::Result<()> {
        let content = self.buffer.content_for_save();
        std::fs::write(&self.path, &content)?;
        self.disk = Some(fingerprint(content.as_bytes()));
        self.buffer.mark_saved();
        Ok(())
    }

    pub fn frame(&self) -> Frame {
        let lines = self.view.visible_lines(&self.buffer);
        let styles = match &self.syntax {
            Some(syntax) => syntax.highlight(self.buffer.text(), lines),
            None => Vec::new(),
        };
        let matches = self.find.as_ref().map(|f| f.matches.as_slice()).unwrap_or(&[]);
        self.view.render_marked(&self.buffer, &styles, matches, &self.changes, &self.diagnostics)
    }
}

/// The word (letters, digits, `_`) around char `pos`.
fn word_at(text: &Rope, pos: usize) -> Option<String> {
    let is_word = |c: char| c.is_alphanumeric() || c == '_';
    let line = text.char_to_line(pos);
    let start = text.line_to_char(line);
    let chars: Vec<char> = text.line(line).chars().collect();
    let at = pos - start;
    let from = (0..at).rev().take_while(|&i| is_word(chars[i])).last().unwrap_or(at);
    let to = (at..chars.len()).take_while(|&i| is_word(chars[i])).last().map_or(at, |i| i + 1);
    (from < to).then(|| chars[from..to].iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::buffer::{Motion, Selection};

    fn marks(doc: &Document) -> Vec<Option<LineChange>> {
        doc.frame().lines.iter().map(|l| l.change).collect()
    }

    fn open_with(content: &str) -> (tempfile::TempDir, Document) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.txt");
        std::fs::write(&path, content).unwrap();
        let doc = Document::open(&path).unwrap();
        (dir, doc)
    }

    #[test]
    fn version_grows_with_text_changes_only() {
        let (_dir, mut doc) = open_with("a\n");
        let first = doc.version();
        doc.edit(|b| b.move_cursors(Motion::Right, false));
        assert_eq!(doc.version(), first);
        doc.edit(|b| b.insert("x"));
        assert_eq!(doc.version(), first + 1);
        doc.edit(Buffer::undo);
        assert_eq!(doc.version(), first + 2);
        doc.reload("new\n");
        assert_eq!(doc.version(), first + 3);
    }

    #[test]
    fn a_document_from_text_has_no_file() {
        let doc = Document::from_text("Untitled-1", "fn a() {}\n", Lang::from_name("rust"));
        assert_eq!(doc.path(), Path::new("Untitled-1"));
        assert_eq!(doc.lang(), Some(Lang::Rust));
        assert_eq!(doc.buffer().text().to_string(), "fn a() {}\n");
        assert!(!doc.buffer().is_dirty());
        assert!(doc.is_virtual());
        assert_eq!(Lang::from_name("typescriptreact"), Some(Lang::Tsx));
        assert_eq!(Lang::from_name("plaintext"), None);
    }

    #[test]
    fn diff_base_marks_lines_and_follows_edits() {
        let (_dir, mut doc) = open_with("a\nb\n");
        doc.set_diff_base(Some("a\nb\n"));
        assert_eq!(marks(&doc), vec![None, None, None]);
        doc.edit(|b| b.click(1, 0, false));
        doc.edit(|b| b.insert("X"));
        assert_eq!(marks(&doc), vec![None, Some(LineChange::Modified), None]);
        doc.edit(Buffer::undo);
        assert_eq!(marks(&doc), vec![None, None, None]);
    }

    #[test]
    fn diff_base_none_clears_marks() {
        let (_dir, mut doc) = open_with("a\n");
        doc.set_diff_base(Some("x\n"));
        assert_eq!(marks(&doc)[0], Some(LineChange::Modified));
        doc.set_diff_base(None);
        assert_eq!(marks(&doc), vec![None, None]);
    }

    #[test]
    fn crlf_base_matches_crlf_file() {
        let (_dir, mut doc) = open_with("a\r\nb\r\n");
        doc.set_diff_base(Some("a\r\nb\r\n"));
        assert_eq!(marks(&doc), vec![None, None, None]);
    }

    #[test]
    fn set_diff_base_reports_change() {
        let (_dir, mut doc) = open_with("a");
        assert!(doc.set_diff_base(Some("a")));
        assert!(!doc.set_diff_base(Some("a")));
        assert!(doc.set_diff_base(None));
    }

    #[test]
    fn edit_and_save_keeps_crlf() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.txt");
        std::fs::write(&path, "one\r\ntwo\r\n").unwrap();
        let mut doc = Document::open(&path).unwrap();
        doc.edit(|b| b.insert("X"));
        assert!(doc.buffer().is_dirty());
        doc.save().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "Xone\r\ntwo\r\n");
        assert!(!doc.buffer().is_dirty());
    }

    #[test]
    fn missing_file_opens_empty_and_is_created_on_save() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("new.rs");
        let mut doc = Document::open(&path).unwrap();
        assert_eq!(doc.buffer().text().len_chars(), 0);
        doc.edit(|b| b.insert("fn x() {}"));
        doc.save().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "fn x() {}");
    }

    #[test]
    fn non_utf8_file_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bin.dat");
        std::fs::write(&path, [0xff, 0xfe, 0x00]).unwrap();
        let err = Document::open(&path).err().unwrap();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);
    }

    #[test]
    fn frame_carries_highlights_for_known_languages() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("m.rs");
        std::fs::write(&path, "fn main() {}\n").unwrap();
        let doc = Document::open(&path).unwrap();
        assert_eq!(doc.lang(), Some(Lang::Rust));
        let line = &doc.frame().lines[0];
        assert!(line.spans.iter().any(|s| s.style == "keyword" && (s.start, s.end) == (0, 2)), "{:?}", line.spans);
    }

    #[test]
    fn highlights_follow_edits() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("m.rs");
        std::fs::write(&path, "main() {}\n").unwrap();
        let mut doc = Document::open(&path).unwrap();
        doc.edit(|b| b.insert("fn "));
        let spans = &doc.frame().lines[0].spans;
        assert!(spans.iter().any(|s| s.style == "keyword" && (s.start, s.end) == (0, 2)), "{spans:?}");
    }

    #[test]
    fn edit_scrolls_view_to_cursor() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("long.txt");
        std::fs::write(&path, "x\n".repeat(50)).unwrap();
        let mut doc = Document::open(&path).unwrap();
        doc.view.height = 10;
        doc.edit(|b| b.move_cursors(Motion::DocEnd, false));
        assert_eq!(doc.frame().top, 41);
    }

    fn doc(text: &str) -> (tempfile::TempDir, Document) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("f.txt");
        std::fs::write(&path, text).unwrap();
        let doc = Document::open(&path).unwrap();
        (dir, doc)
    }

    fn q(text: &str) -> Query {
        Query { text: text.into(), ..Query::default() }
    }

    fn primary(doc: &Document) -> Range<usize> {
        let s = doc.buffer().primary();
        s.start()..s.end()
    }

    fn text(doc: &Document) -> String {
        doc.buffer().text().to_string()
    }

    #[test]
    fn search_selects_first_match_after_cursor() {
        let (_dir, mut doc) = doc("ab ab ab");
        doc.edit(|b| b.click(0, 4, false));
        doc.find_search(q("ab"));
        assert_eq!(primary(&doc), 6..8);
        assert_eq!(doc.find_status(), Some(FindStatus { count: 3, current: Some(3), error: None }));
    }

    #[test]
    fn search_wraps_to_first_match() {
        let (_dir, mut doc) = doc("ab ab ab");
        doc.edit(|b| b.click(0, 7, false));
        doc.find_search(q("ab"));
        assert_eq!(primary(&doc), 0..2);
    }

    #[test]
    fn search_keeps_a_selected_match() {
        let (_dir, mut doc) = doc("ab ab ab");
        doc.edit(|b| b.click(0, 4, false));
        doc.find_search(q("a"));
        assert_eq!(primary(&doc), 6..7);
        doc.find_search(q("ab"));
        assert_eq!(primary(&doc), 6..8);
    }

    #[test]
    fn next_and_previous_wrap() {
        let (_dir, mut doc) = doc("ab ab");
        doc.find_search(q("ab"));
        assert_eq!(primary(&doc), 0..2);
        doc.find_next();
        assert_eq!(primary(&doc), 3..5);
        doc.find_next();
        assert_eq!(primary(&doc), 0..2);
        doc.find_previous();
        assert_eq!(primary(&doc), 3..5);
    }

    #[test]
    fn replace_one_moves_to_next() {
        let (_dir, mut doc) = doc("ab ab");
        doc.find_search(q("ab"));
        doc.find_replace("X");
        assert_eq!(text(&doc), "X ab");
        assert_eq!(primary(&doc), 2..4);
    }

    #[test]
    fn replace_without_a_selected_match_only_finds() {
        let (_dir, mut doc) = doc("ab ab");
        doc.find_search(q("ab"));
        doc.edit(|b| b.click(0, 2, false));
        doc.find_replace("X");
        assert_eq!(text(&doc), "ab ab");
        assert_eq!(primary(&doc), 3..5);
    }

    #[test]
    fn replace_all_is_one_undo_step() {
        let (_dir, mut doc) = doc("ab ab");
        doc.find_search(q("ab"));
        assert_eq!(doc.find_replace_all("X"), 2);
        assert_eq!(text(&doc), "X X");
        doc.edit(Buffer::undo);
        assert_eq!(text(&doc), "ab ab");
    }

    #[test]
    fn matches_follow_edits() {
        let (_dir, mut doc) = doc("ab");
        doc.find_search(q("ab"));
        assert_eq!(doc.find_status().unwrap().count, 1);
        doc.edit(|b| {
            b.move_cursors(Motion::DocEnd, false);
            b.insert(" ab");
        });
        assert_eq!(doc.find_status().unwrap().count, 2);
    }

    #[test]
    fn select_all_matches_adds_cursors() {
        let (_dir, mut doc) = doc("ab ab ab");
        doc.find_search(q("ab"));
        doc.find_select_all();
        assert_eq!(doc.buffer().selections().len(), 3);
    }

    #[test]
    fn invalid_query_reports_error_and_no_matches() {
        let (_dir, mut doc) = doc("(ab");
        doc.find_search(Query { regex: true, ..q("(") });
        let status = doc.find_status().unwrap();
        assert_eq!((status.count, status.current), (0, None));
        assert!(status.error.is_some());
        assert!(doc.frame().lines[0].matches.is_empty());
    }

    #[test]
    fn frame_marks_matches() {
        let (_dir, mut doc) = doc("x ab");
        doc.find_search(q("ab"));
        assert_eq!(doc.frame().lines[0].matches, vec![(2, 4)]);
    }

    #[test]
    fn close_clears_find() {
        let (_dir, mut doc) = doc("x ab");
        doc.find_search(q("ab"));
        doc.find_close();
        assert_eq!(doc.find_status(), None);
        assert!(doc.frame().lines[0].matches.is_empty());
    }

    #[test]
    fn reload_updates_highlighting() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("m.rs");
        std::fs::write(&path, "main() {}\n").unwrap();
        let mut doc = Document::open(&path).unwrap();
        doc.reload("fn main() {}\n");
        let spans = &doc.frame().lines[0].spans;
        assert!(spans.iter().any(|s| s.style == "keyword" && (s.start, s.end) == (0, 2)), "{spans:?}");
        assert!(!doc.buffer().is_dirty());
    }

    fn numbered(lines: usize) -> String {
        (0..lines).map(|i| format!("line {i}\n")).collect()
    }

    #[test]
    fn select_in_line_selects_and_reveals() {
        let (_dir, mut doc) = doc(&numbered(200));
        doc.resize(80, 10);
        doc.select_in_line(100, 2, 4);
        let line_start = doc.buffer().text().line_to_char(100);
        assert_eq!(doc.buffer().primary(), Selection { anchor: line_start + 2, head: line_start + 4 });
        assert_eq!(doc.view.top, 97);
    }

    #[test]
    fn select_in_line_keeps_scroll_when_visible() {
        let (_dir, mut doc) = doc(&numbered(200));
        doc.resize(80, 10);
        doc.select_in_line(5, 0, 4);
        assert_eq!(doc.view.top, 0);
    }

    #[test]
    fn select_in_line_clamps() {
        let (_dir, mut doc) = doc("ab\ncd");
        doc.select_in_line(999, 999, 999);
        let end = doc.buffer().text().len_chars();
        assert_eq!(doc.buffer().primary(), Selection { anchor: end, head: end });
    }

    #[test]
    fn clean_up_trims_trailing_whitespace() {
        let (_dir, mut doc) = doc("a  \nb\t\n  \nc ");
        assert!(doc.clean_up_for_save(true, false));
        assert_eq!(doc.buffer().text().to_string(), "a\nb\n\nc");
    }

    #[test]
    fn clean_up_adds_final_newline() {
        let (_dir, mut doc) = doc("a\nb");
        assert!(doc.clean_up_for_save(false, true));
        assert_eq!(doc.buffer().text().to_string(), "a\nb\n");
    }

    #[test]
    fn clean_up_leaves_empty_text_alone() {
        let (_dir, mut doc) = doc("");
        assert!(!doc.clean_up_for_save(true, true));
        assert_eq!(doc.buffer().text().to_string(), "");
    }

    #[test]
    fn clean_up_is_one_undo_step() {
        let (_dir, mut doc) = doc("a \nb ");
        doc.edit(|b| b.move_cursors(Motion::DocEnd, false));
        assert!(doc.clean_up_for_save(true, true));
        assert_eq!(doc.buffer().text().to_string(), "a\nb\n");
        let end = doc.buffer().text().len_chars();
        assert!(doc.buffer().selections().iter().all(|s| s.head <= end));
        doc.edit(|b| b.undo());
        assert_eq!(doc.buffer().text().to_string(), "a \nb ");
    }

    #[test]
    fn clean_up_reports_no_change() {
        let (_dir, mut doc) = doc("a\nb\n");
        assert!(!doc.clean_up_for_save(true, true));
        assert!(!doc.clean_up_for_save(false, false));
        assert!(!doc.buffer().is_dirty());
    }

    #[test]
    fn clean_up_keeps_crlf_files_crlf() {
        let (dir, mut doc) = doc("a \r\nb");
        assert!(doc.clean_up_for_save(true, true));
        doc.save().unwrap();
        assert_eq!(std::fs::read_to_string(dir.path().join("f.txt")).unwrap(), "a\r\nb\r\n");
    }

    #[test]
    fn revision_grows_with_text_changes_only() {
        let (_dir, mut doc) = open_with("ab");
        let start = doc.revision();
        doc.edit(|b| b.click(0, 1, false));
        assert_eq!(doc.revision(), start);
        doc.edit(|b| b.insert("x"));
        assert!(doc.revision() > start);
    }

    #[test]
    fn language_id_is_kept() {
        let (_dir, mut doc) = open_with("");
        assert_eq!(doc.language_id(), None);
        doc.set_language_id(Some("rust".into()));
        assert_eq!(doc.language_id(), Some("rust"));
    }

    #[test]
    fn diagnostics_follow_edits_and_show_in_the_frame() {
        use crate::diagnostic::{Diagnostic, Severity};
        let (_dir, mut doc) = open_with("let bad = 1;\nok\n");
        let error = Diagnostic { range: 4..7, severity: Severity::Error, message: "bad name".into() };
        let warning = Diagnostic { range: 4..5, severity: Severity::Warning, message: "style".into() };
        doc.set_diagnostics(vec![warning, error]);
        assert_eq!(doc.frame().lines[0].marks, vec![(4, 5, Severity::Warning), (4, 7, Severity::Error)]);
        doc.edit(|b| b.insert("  "));
        assert_eq!(doc.diagnostics()[1].range, 6..9);
        assert_eq!(doc.problem_at_cursor(), None);
        doc.edit(|b| b.click(0, 8, false));
        assert_eq!(doc.problem_at_cursor(), Some("bad name"));
        doc.edit(|b| b.click(0, 6, false));
        assert_eq!(doc.problem_at_cursor(), Some("bad name"), "the most severe first");
    }
}
