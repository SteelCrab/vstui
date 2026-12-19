//! An open file: its buffer, syntax tree and view.

use std::hash::{DefaultHasher, Hasher};
use std::io;
use std::ops::Range;
use std::path::{Path, PathBuf};

use ropey::Rope;

use crate::buffer::{Buffer, Motion, Selection};
use crate::diagnostic::{self, Diagnostic};
use crate::diff::{LineChange, line_changes};
use crate::folding::{self, FoldAction, FoldRange, Folding, Rules};
use crate::search::{FindStatus, Matcher, Query};
use crate::snippet::{DocumentVariables, Layout, Session, SnippetEnv, SnippetState};
use crate::smart_select;
use crate::syntax::{Lang, Syntax};
use crate::view::{Decorations, Frame, Highlight, View};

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
    folding: Folding,
    /// How the language folds by indentation.
    fold_rules: Rules,
    /// Occurrences of the symbol at the cursor; an edit takes them away.
    highlights: Vec<Highlight>,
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
            folding: Folding::default(),
            fold_rules: Rules::default(),
            highlights: Vec::new(),
        }
        .with_folds())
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
            folding: Folding::default(),
            fold_rules: Rules::default(),
            highlights: Vec::new(),
        }
        .with_folds()
    }

    fn with_folds(mut self) -> Self {
        self.refresh_folding();
        self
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

    /// The file was renamed (a language server's workspace edit moved it):
    /// the document is now that file's, its grammar the new name's.
    pub fn set_path(&mut self, path: &Path) {
        self.path = path.to_path_buf();
        let lang = Lang::from_path(path);
        if lang != self.lang {
            self.lang = lang;
            self.syntax = lang.map(|l| Syntax::new(l, self.buffer.text()));
        }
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

    /// Sets VS Code's language id, which also says how the text folds.
    pub fn set_language_id(&mut self, id: Option<String>) {
        self.fold_rules = folding::rules(id.as_deref());
        self.language_id = id;
        self.refresh_folding();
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
        self.view.scroll_to_cursor(&self.buffer, self.folding.hidden());
    }

    /// Runs an edit and updates the syntax tree, matches and folds. A
    /// selection that starts in folded lines unfolds them, as VS Code. The
    /// view does not follow the cursor.
    fn apply(&mut self, f: impl FnOnce(&mut Buffer)) {
        // A cheap copy: a rope shares its unchanged parts.
        let before = self.buffer.text().clone();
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
            self.highlights.clear();
            diagnostic::shift(&mut self.diagnostics, &edits);
            self.refresh_changes();
            let unfolded = self.folding.edited(&edits);
            let (text, tab_width) = (self.buffer.text(), self.buffer.tab_width());
            if unfolded || !self.folding.still_right(&before, text, &edits, tab_width, &self.fold_rules) {
                self.refresh_folding();
            }
        }
        self.reveal_selections();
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
        self.view.scroll_to_cursor(&self.buffer, self.folding.hidden());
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
        self.view.scroll_by(&self.buffer, 0, self.folding.hidden());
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
        self.view.reveal_line(line, self.folding.hidden(), self.buffer.text().len_lines());
        self.view.scroll_to_cursor(&self.buffer, self.folding.hidden());
    }

    /// Selects char ranges, from their start to their end; `ranges[0]` is
    /// the primary selection. The view follows it.
    pub fn select_char_ranges(&mut self, ranges: &[Range<usize>]) {
        if ranges.is_empty() {
            return;
        }
        let len = self.buffer.text().len_chars();
        let ranges: Vec<Range<usize>> = ranges.iter().map(|r| r.start.min(len)..r.end.min(len)).collect();
        self.apply(|b| b.select_ranges(&ranges, 0));
        self.view.scroll_to_cursor(&self.buffer, self.folding.hidden());
    }

    /// The selections as char ranges, the primary one first.
    pub fn ordered_selections(&self) -> Vec<Range<usize>> {
        let primary = self.buffer.primary_index();
        let all = self.buffer.selections();
        let order = std::iter::once(primary).chain((0..all.len()).filter(|&i| i != primary));
        order.map(|i| all[i].start()..all[i].end()).collect()
    }

    /// For each selection (the primary one first), the ranges around it
    /// for Expand Selection without a language's: see [`smart_select`].
    pub fn fallback_selection_ranges(&self) -> Vec<Vec<Range<usize>>> {
        let text = self.buffer.text();
        self.ordered_selections()
            .into_iter()
            .map(|s| {
                let nodes = self.syntax.as_ref().map(|syntax| syntax.nodes_around(text, s.clone())).unwrap_or_default();
                smart_select::ranges(text, s, &nodes)
            })
            .collect()
    }

    /// The symbol highlights to draw until the text changes.
    pub fn set_highlights(&mut self, mut highlights: Vec<Highlight>) {
        let len = self.buffer.text().len_chars();
        for h in &mut highlights {
            h.range = h.range.start.min(len)..h.range.end.min(len);
        }
        highlights.sort_by_key(|h| (h.range.start, h.range.end));
        // Navigation and visible-line lookup both need disjoint, ordered occurrences.
        let mut previous_end = 0;
        highlights.retain(|h| {
            if h.range.is_empty() || h.range.start < previous_end {
                return false;
            }
            previous_end = h.range.end;
            true
        });
        self.highlights = highlights;
    }

    pub fn highlights(&self) -> &[Highlight] {
        &self.highlights
    }

    /// Selects the highlight after the one at the primary cursor (before
    /// it, going back), wrapping around; from a cursor in none, the first
    /// one after it (before it). Other cursors go.
    pub fn move_to_highlight(&mut self, forward: bool) {
        let count = self.highlights.len();
        if count == 0 {
            return;
        }
        let head = self.buffer.primary().head;
        let at = self.highlights.iter().position(|h| h.range.start <= head && head <= h.range.end);
        let next = match (at, forward) {
            (Some(i), true) => (i + 1) % count,
            (Some(i), false) => (i + count - 1) % count,
            (None, true) => self.highlights.iter().position(|h| h.range.start > head).unwrap_or(0),
            (None, false) => self.highlights.iter().rposition(|h| h.range.end < head).unwrap_or(count - 1),
        };
        let range = self.highlights[next].range.clone();
        self.select_char_ranges(&[range]);
    }

    /// Scrolls a line that is off screen to a third of the way down; a
    /// folded line counts as its header.
    pub fn reveal_line(&mut self, line: usize) {
        let count = self.buffer.text().len_lines();
        self.view.reveal_line(line.min(count - 1), self.folding.hidden(), count);
    }

    /// Sets the size of the text area in cells.
    pub fn resize(&mut self, width: usize, height: usize) {
        self.view.width = width;
        self.view.height = height;
        self.view.scroll_to_cursor(&self.buffer, self.folding.hidden());
    }

    /// Scrolls without moving the cursor, as a mouse wheel does.
    pub fn scroll(&mut self, lines: isize) {
        self.view.scroll_by(&self.buffer, lines, self.folding.hidden());
    }

    /// Scrolls so that a buffer line is at the top, as a Markdown preview's
    /// place asks; a folded line counts as its header. The cursor stays.
    pub fn scroll_to(&mut self, line: usize) {
        let count = self.buffer.text().len_lines();
        self.view.top = folding::shown(self.folding.hidden(), line.min(count - 1));
    }

    /// The buffer line shown at a row of the text area; past the text, the
    /// line count.
    pub fn line_at_row(&self, row: usize) -> usize {
        self.view.line_at_row(&self.buffer, row, self.folding.hidden())
    }

    /// A click at a cell of the text area. Below the text it goes to the
    /// end of the last shown line.
    pub fn click(&mut self, row: usize, col: usize, extend: bool) {
        let count = self.buffer.text().len_lines();
        let line = self.line_at_row(row);
        let (line, col) =
            if line >= count { (folding::shown(self.folding.hidden(), count - 1), usize::MAX) } else { (line, self.view.left + col) };
        self.edit(|b| b.click(line, col, extend));
    }

    /// Moves the cursors over shown lines: up and down skip folded lines,
    /// and a move across a folded range lands after it, or at the end of
    /// its header, as VS Code moves on the lines it shows.
    pub fn move_cursors(&mut self, motion: Motion, extend: bool) {
        let hidden = self.folding.hidden().to_vec();
        let count = self.buffer.text().len_lines();
        let forward = matches!(motion, Motion::Right | Motion::WordRight);
        let across = forward || matches!(motion, Motion::Left | Motion::WordLeft | Motion::DocEnd);
        self.edit(|b| {
            b.move_cursors_over(motion, extend, &|line, delta| folding::step(&hidden, line, delta, count));
            if across && !hidden.is_empty() {
                out_of_folds(b, &hidden, forward);
            }
        });
    }

    /// Adds a cursor on the shown line above the first selection or below the last.
    pub fn add_cursor(&mut self, direction: Motion) {
        let hidden = self.folding.hidden().to_vec();
        let count = self.buffer.text().len_lines();
        self.edit(|b| b.add_cursor_over(direction, &|line, delta| folding::step(&hidden, line, delta, count)));
    }

    /// The text to copy; see [`Buffer::copy_text`]. The line of a cursor on
    /// a folded header is the whole folded range, as VS Code copies it.
    pub fn copy_text(&self) -> (String, bool) {
        let hidden = self.folding.hidden();
        self.buffer.copy_text_over(&|line| folded_end(hidden, line))
    }

    /// Removes what [`Document::copy_text`] copies.
    pub fn cut(&mut self) {
        let hidden = self.folding.hidden().to_vec();
        self.edit(|b| b.cut_over(&|line| folded_end(&hidden, line)));
    }

    /// See [`Buffer::set_indent`]. Indentation folds follow the tab width.
    pub fn set_indent(&mut self, tab_width: usize, insert_spaces: bool) -> bool {
        let changed = self.buffer.set_indent(tab_width, insert_spaces);
        if changed {
            self.refresh_folding();
        }
        changed
    }

    /// Applies `editor.folding`, `editor.foldingStrategy` ("indentation"
    /// leaves providers out) and `editor.foldingMaximumRegions`. Returns
    /// whether anything changed.
    pub fn configure_folding(&mut self, enabled: bool, indentation_only: bool, limit: usize) -> bool {
        if !self.folding.configure(enabled, indentation_only, limit) {
            return false;
        }
        self.refresh_folding();
        self.after_folding(false);
        true
    }

    /// Takes the ranges providers (a language server, extensions) gave for
    /// text version `version`; `None`: no provider has any, and indentation
    /// gives them. Ranges for an older version are dropped: the providers
    /// are asked again. Returns whether they were taken.
    pub fn provide_folds(&mut self, version: u32, ranges: Option<Vec<FoldRange>>) -> bool {
        if version != self.version {
            return false;
        }
        self.folding.provide(self.buffer.text(), self.buffer.tab_width(), &self.fold_rules, ranges);
        self.after_folding(false);
        true
    }

    /// Whether ranges come from providers rather than indentation.
    pub fn folds_provided(&self) -> bool {
        self.folding.uses_provider()
    }

    /// Runs a folding command at the selections' first lines (VS Code's
    /// fold actions). A selection end that becomes hidden goes to the end
    /// of its header line. Returns whether a range changed.
    pub fn fold(&mut self, action: FoldAction) -> bool {
        let text = self.buffer.text();
        let lines: Vec<usize> = self.buffer.selections().iter().map(|s| text.char_to_line(s.start())).collect();
        let header = |r: &FoldRange| text.line(r.start).to_string();
        let changed = match action {
            FoldAction::Fold => self.folding.fold(&lines),
            FoldAction::Unfold => self.folding.unfold(&lines),
            FoldAction::Toggle => self.folding.toggle(&lines),
            FoldAction::FoldRecursively => self.folding.set_recursively(&lines, true),
            FoldAction::UnfoldRecursively => self.folding.set_recursively(&lines, false),
            FoldAction::FoldAll => self.folding.set_all(true),
            FoldAction::UnfoldAll => self.folding.set_all(false),
            FoldAction::FoldLevel(level) => self.folding.fold_level(level, &lines),
            FoldAction::FoldBlockComments => {
                let start = self.fold_rules.block_comment;
                self.folding.set_matching(true, |r| {
                    r.kind == Some(folding::FoldKind::Comment)
                        || (r.kind.is_none() && start.is_some_and(|c| header(r).trim_start().starts_with(c)))
                })
            }
            FoldAction::FoldMarkerRegions | FoldAction::UnfoldMarkerRegions => {
                let markers = self.fold_rules.markers.as_ref().map(|(start, _)| start);
                self.folding.set_matching(action == FoldAction::FoldMarkerRegions, |r| {
                    r.kind == Some(folding::FoldKind::Region) || (r.kind.is_none() && markers.is_some_and(|m| m.is_match(&header(r))))
                })
            }
            FoldAction::ToggleLine(line) => match self.folding.mark(line) {
                Some(mark) => {
                    let collapsed = mark == folding::FoldMark::Expanded;
                    self.folding.set_matching(collapsed, |r| r.start == line)
                }
                None => false,
            },
        };
        if changed {
            self.after_folding(true);
        }
        changed
    }

    /// After folds changed: selection ends in hidden lines go to the end
    /// of their header (VS Code's `adjustSelections`). After a fold
    /// command the view keeps the cursor on screen (`follow`); new ranges
    /// or settings leave it where it is, as a scrolled view may be.
    fn after_folding(&mut self, follow: bool) {
        let hidden = self.folding.hidden();
        let text = self.buffer.text();
        let place = |pos: usize| match folding::hidden_at(hidden, text.char_to_line(pos)) {
            Some(h) => text.line_to_char(h.start - 1) + self.buffer.line_len(h.start - 1),
            None => pos,
        };
        let selections: Vec<Selection> =
            self.buffer.selections().iter().map(|s| Selection { anchor: place(s.anchor), head: place(s.head) }).collect();
        if selections != self.buffer.selections() {
            let primary = self.buffer.primary_index();
            self.buffer.set_selections(selections, primary);
        }
        if follow {
            self.view.scroll_to_cursor(&self.buffer, self.folding.hidden());
        } else {
            self.view.scroll_by(&self.buffer, 0, self.folding.hidden());
        }
    }

    /// Unfolds what hides the start of a selection (VS Code's `revealCursor`).
    fn reveal_selections(&mut self) {
        if self.folding.hidden().is_empty() {
            return;
        }
        let text = self.buffer.text();
        let lines: Vec<usize> = self.buffer.selections().iter().map(|s| text.char_to_line(s.anchor)).collect();
        for line in lines {
            self.folding.reveal(line);
        }
    }

    fn refresh_folding(&mut self) {
        self.folding.refresh(self.buffer.text(), self.buffer.tab_width(), &self.fold_rules);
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
        let lines = self.view.visible_lines(&self.buffer, self.folding.hidden());
        // Highlighted a run of lines in a row at a time: the folded lines between are left out.
        let styles = match &self.syntax {
            Some(syntax) => runs(&lines).into_iter().flat_map(|run| syntax.highlight(self.buffer.text(), run)).collect(),
            None => Vec::new(),
        };
        let matches = self.find.as_ref().map(|f| f.matches.as_slice()).unwrap_or(&[]);
        let deco = Decorations {
            matches,
            changes: &self.changes,
            marks: &self.diagnostics,
            folding: &self.folding,
            highlights: &self.highlights,
        };
        self.view.render_lines(&self.buffer, &lines, &styles, &deco)
    }

    /// The folding ranges, sorted by header line, and whether each is folded.
    pub fn folds(&self) -> impl Iterator<Item = (&FoldRange, bool)> {
        self.folding.ranges()
    }
}

/// Ascending `lines` as runs of lines in a row.
fn runs(lines: &[usize]) -> Vec<Range<usize>> {
    let mut out: Vec<Range<usize>> = Vec::new();
    for &line in lines {
        match out.last_mut() {
            Some(run) if run.end == line => run.end = line + 1,
            _ => out.push(line..line + 1),
        }
    }
    out
}

/// The last line of the block a line shows: the end of the folded range
/// whose header it is, else the line itself.
fn folded_end(hidden: &[Range<usize>], line: usize) -> usize {
    match folding::hidden_at(hidden, line + 1) {
        Some(h) if h.start == line + 1 => h.end - 1,
        _ => line,
    }
}

/// Moves selection ends that a move left in folded lines out of them:
/// forward to the start of the line after, else back to the end of the
/// header line.
fn out_of_folds(b: &mut Buffer, hidden: &[Range<usize>], forward: bool) {
    let text = b.text();
    let count = text.len_lines();
    let place = |pos: usize| match folding::hidden_at(hidden, text.char_to_line(pos)) {
        Some(h) if forward && h.end < count => text.line_to_char(h.end),
        Some(h) => text.line_to_char(h.start - 1) + b.line_len(h.start - 1),
        None => pos,
    };
    let selections: Vec<Selection> = b.selections().iter().map(|s| Selection { anchor: place(s.anchor), head: place(s.head) }).collect();
    if selections != b.selections() {
        let primary = b.primary_index();
        b.set_selections(selections, primary);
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
    use crate::view::HighlightKind;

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
    fn highlights_show_in_the_frame_until_an_edit() {
        let (_dir, mut doc) = doc("let a = a + 1;\n");
        doc.set_highlights(vec![
            Highlight { range: 8..9, kind: HighlightKind::Read },
            Highlight { range: 4..5, kind: HighlightKind::Write },
            Highlight { range: 90..99, kind: HighlightKind::Text },
        ]);
        assert_eq!(doc.frame().lines[0].highlights, vec![(4, 5, HighlightKind::Write), (8, 9, HighlightKind::Read)]);
        doc.edit(|b| b.insert("x"));
        assert!(doc.frame().lines[0].highlights.is_empty());
    }

    #[test]
    fn f7_moves_among_the_highlights_and_wraps() {
        let (_dir, mut doc) = doc("a b a c a\n");
        let at = |r: std::ops::Range<usize>| Highlight { range: r, kind: HighlightKind::Text };
        doc.set_highlights(vec![at(0..1), at(4..5), at(8..9)]);
        doc.select_char_ranges(std::slice::from_ref(&(2..2)));
        doc.move_to_highlight(true);
        assert_eq!(doc.buffer().primary(), Selection { anchor: 4, head: 5 }, "the first after the cursor");
        doc.move_to_highlight(true);
        doc.move_to_highlight(true);
        assert_eq!(doc.buffer().primary(), Selection { anchor: 0, head: 1 }, "around to the first");
        doc.move_to_highlight(false);
        assert_eq!(doc.buffer().primary(), Selection { anchor: 8, head: 9 }, "back to the last");
        doc.select_char_ranges(std::slice::from_ref(&(6..6)));
        doc.move_to_highlight(false);
        assert_eq!(doc.buffer().primary(), Selection { anchor: 4, head: 5 }, "the first before the cursor");
    }

    #[test]
    fn char_ranges_select_with_the_first_as_primary() {
        let (_dir, mut doc) = doc("one two\nthree\n");
        doc.select_char_ranges(&[8..13, 0..3]);
        assert_eq!(doc.buffer().primary(), Selection { anchor: 8, head: 13 });
        assert_eq!(doc.ordered_selections(), vec![8..13, 0..3]);
        let ranges = doc.fallback_selection_ranges();
        assert_eq!(ranges[0][0], 0..13, "the block of lines");
        assert_eq!(ranges[1][0], 0..7, "the line around the word");
    }

    #[test]
    fn a_renamed_file_gets_its_new_grammar() {
        let (dir, mut doc) = doc("fn a() {}\n");
        doc.set_path(&dir.path().join("b.rs"));
        assert!(doc.path().ends_with("b.rs"));
        assert!(doc.lang().is_some());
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

    const CODE: &str = "fn a() {\n    let x = 1;\n    if x {\n        y();\n    }\n}\nfn b() {}\n";

    fn code() -> (tempfile::TempDir, Document) {
        let (dir, mut doc) = open_with(CODE);
        doc.resize(40, 10);
        (dir, doc)
    }

    fn numbers(doc: &Document) -> Vec<usize> {
        doc.frame().lines.iter().map(|l| l.number).collect()
    }

    fn cursor(doc: &Document) -> (usize, usize) {
        let head = doc.buffer().primary().head;
        let line = doc.buffer().text().char_to_line(head);
        (line, head - doc.buffer().text().line_to_char(line))
    }

    #[test]
    fn folding_hides_lines_and_marks_the_header() {
        let (_dir, mut doc) = code();
        let pairs: Vec<(usize, usize)> = doc.folds().map(|(r, _)| (r.start, r.end)).collect();
        assert_eq!(pairs, [(0, 4), (2, 3)]);
        assert_eq!(doc.frame().lines[0].fold, Some(folding::FoldMark::Expanded));
        assert!(doc.fold(FoldAction::Fold));
        assert_eq!(numbers(&doc), [1, 6, 7, 8]);
        assert_eq!(doc.frame().lines[0].fold, Some(folding::FoldMark::Collapsed));
        assert!(doc.fold(FoldAction::Unfold));
        assert_eq!(numbers(&doc).len(), 8);
    }

    #[test]
    fn up_and_down_skip_folded_lines() {
        let (_dir, mut doc) = code();
        doc.fold(FoldAction::Fold);
        doc.move_cursors(Motion::Down, false);
        assert_eq!(cursor(&doc).0, 5);
        doc.move_cursors(Motion::Up, false);
        assert_eq!(cursor(&doc).0, 0);
        assert!(doc.folds().any(|(_, folded)| folded), "moving over it keeps it folded");
    }

    #[test]
    fn folding_moves_a_hidden_cursor_to_the_end_of_the_header() {
        let (_dir, mut doc) = code();
        doc.edit(|b| b.click(3, 4, false));
        doc.fold(FoldAction::FoldAll);
        assert_eq!(cursor(&doc), (0, 8));
        assert_eq!(numbers(&doc), [1, 6, 7, 8]);
    }

    #[test]
    fn left_and_right_go_around_a_folded_range() {
        let (_dir, mut doc) = code();
        doc.fold(FoldAction::Fold);
        doc.edit(|b| b.click(0, 99, false));
        doc.move_cursors(Motion::Right, false);
        assert_eq!(cursor(&doc), (5, 0));
        doc.move_cursors(Motion::Left, false);
        assert_eq!(cursor(&doc), (0, 8));
        assert!(doc.folds().any(|(_, folded)| folded));
    }

    #[test]
    fn a_cursor_put_inside_a_folded_range_unfolds_it() {
        let (_dir, mut doc) = code();
        doc.fold(FoldAction::FoldAll);
        doc.find_search(Query { text: "y()".into(), ..Query::default() });
        assert_eq!(cursor(&doc).0, 3);
        assert!(doc.folds().all(|(_, folded)| !folded));
        doc.fold(FoldAction::FoldAll);
        doc.select_in_line(1, 0, 3);
        assert_eq!(numbers(&doc)[..3], [1, 2, 3], "the inner range stays folded");
    }

    #[test]
    fn copying_on_a_folded_header_copies_the_range() {
        let (_dir, mut doc) = code();
        doc.edit(|b| b.click(2, 0, false));
        doc.fold(FoldAction::Fold);
        assert_eq!(doc.copy_text(), ("    if x {\n        y();\n".to_string(), true));
        doc.cut();
        assert_eq!(doc.buffer().text().to_string(), "fn a() {\n    let x = 1;\n    }\n}\nfn b() {}\n");
    }

    #[test]
    fn typing_at_the_end_of_a_folded_header_unfolds_it() {
        let (_dir, mut doc) = code();
        doc.fold(FoldAction::Fold);
        doc.edit(|b| b.insert("x"));
        assert!(doc.folds().any(|(_, folded)| folded), "typing at the start keeps it");
        doc.edit(|b| b.move_cursors(Motion::LineEnd, false));
        doc.edit(|b| b.insert(" "));
        assert!(doc.folds().all(|(_, folded)| !folded));
    }

    #[test]
    fn typing_inside_lines_keeps_the_ranges_without_reading_every_line() {
        let text = "fn a() {\n    let x = 1;\n    if x {\n        y();\n    }\n}\n\n// #region r\nfn b() {}\n// #endregio\n";
        let (_dir, mut doc) = open_with(text);
        doc.set_language_id(Some("rust".into()));
        doc.resize(40, 20);
        doc.edit(|b| b.click(2, 0, false));
        doc.fold(FoldAction::Fold);
        let pairs = |doc: &Document| doc.folds().map(|(r, folded)| (r.start, r.end, folded)).collect::<Vec<_>>();
        assert_eq!(pairs(&doc), [(0, 4, false), (2, 3, true)]);
        // `scanned`: whether the edit made the ranges be worked out from every line.
        let step = |doc: &mut Document, edit: &dyn Fn(&mut Buffer), scanned: bool, what: &str| {
            let before = doc.folding.scans();
            doc.edit(|b| edit(b));
            assert_eq!(doc.folding.scans() > before, scanned, "{what}");
            assert!(doc.folding.as_refreshed(doc.buffer.text(), doc.buffer.tab_width(), &doc.fold_rules), "{what}");
        };
        step(&mut doc, &|b| b.click(1, 9, false), false, "a click");
        step(&mut doc, &|b| b.insert("z"), false, "a char inside a line");
        step(&mut doc, &|b| b.click(2, 6, false), false, "a click on a folded header");
        step(&mut doc, &|b| b.insert("y"), false, "a char inside a folded header");
        assert_eq!(pairs(&doc), [(0, 4, false), (2, 3, true)], "it stays folded");
        step(&mut doc, &|b| b.click(0, 5, false), false, "a click");
        step(&mut doc, &|b| b.add_cursor(Motion::Down), false, "a second cursor");
        step(&mut doc, &|b| b.insert("q"), false, "a char on two lines");
        step(&mut doc, &|b| b.backspace(), false, "a char gone on two lines");
        step(&mut doc, &|b| b.click(0, 0, false), false, "a click at a header's start");
        step(&mut doc, &|b| b.insert("w"), false, "a char at a header's start");
        step(&mut doc, &|b| b.click(1, 0, false), false, "a click");
        step(&mut doc, &|b| b.insert(" "), true, "a deeper indentation");
        step(&mut doc, &|b| b.click(6, 0, false), false, "a click on a blank line");
        step(&mut doc, &|b| b.insert("x"), true, "a blank line with text");
        step(&mut doc, &|b| b.click(9, 99, false), false, "a click");
        step(&mut doc, &|b| b.insert("n"), true, "an end marker");
        assert!(pairs(&doc).contains(&(7, 9, false)), "{:?}", pairs(&doc));
        step(&mut doc, &|b| b.insert("\n"), true, "a new line");
        step(&mut doc, &|b| b.click(2, 99, false), false, "a click at a folded header's end");
        step(&mut doc, &|b| b.insert("v"), true, "a char where the ellipsis is unfolds the range");
        assert_eq!(pairs(&doc)[..2], [(0, 4, false), (2, 3, false)]);
        // A provider's ranges stay on their lines too.
        assert!(doc.provide_folds(doc.version(), Some(vec![FoldRange { start: 0, end: 4, kind: None }])));
        step(&mut doc, &|b| b.click(0, 3, false), false, "a click");
        step(&mut doc, &|b| b.insert("p"), false, "a char in a provided header");
        assert_eq!(pairs(&doc), [(0, 4, false)]);
    }

    #[test]
    fn edits_above_a_fold_move_it() {
        let (_dir, mut doc) = code();
        doc.edit(|b| b.click(2, 0, false));
        doc.fold(FoldAction::Fold);
        doc.edit(|b| b.click(0, 0, false));
        doc.edit(|b| b.insert("// top\n"));
        assert_eq!(numbers(&doc), [1, 2, 3, 4, 6, 7, 8, 9]);
    }

    #[test]
    fn levels_comments_markers_and_clicks() {
        let text = "/*\n * doc\n */\n// #region r\nfn a() {\n    x\n}\n// #endregion\n";
        let (_dir, mut doc) = open_with(text);
        doc.set_language_id(Some("rust".into()));
        doc.fold(FoldAction::FoldBlockComments);
        assert_eq!(doc.folds().filter(|(_, f)| *f).map(|(r, _)| r.start).collect::<Vec<_>>(), [0]);
        doc.fold(FoldAction::FoldMarkerRegions);
        assert_eq!(doc.folds().filter(|(_, f)| *f).map(|(r, _)| r.start).collect::<Vec<_>>(), [0, 3]);
        doc.fold(FoldAction::UnfoldMarkerRegions);
        doc.fold(FoldAction::UnfoldAll);
        doc.fold(FoldAction::FoldLevel(2));
        assert_eq!(doc.folds().filter(|(_, f)| *f).map(|(r, _)| r.start).collect::<Vec<_>>(), [4]);
        doc.fold(FoldAction::ToggleLine(4));
        doc.fold(FoldAction::ToggleLine(3));
        assert_eq!(doc.folds().filter(|(_, f)| *f).map(|(r, _)| r.start).collect::<Vec<_>>(), [3]);
    }

    #[test]
    fn provided_ranges_need_the_current_version() {
        let (_dir, mut doc) = code();
        let range = FoldRange { start: 1, end: 3, kind: None };
        assert!(!doc.provide_folds(doc.version() + 1, Some(vec![range.clone()])));
        assert!(doc.provide_folds(doc.version(), Some(vec![range])));
        assert!(doc.folds_provided());
        assert_eq!(doc.folds().map(|(r, _)| (r.start, r.end)).collect::<Vec<_>>(), [(1, 3)]);
        doc.configure_folding(true, true, 5000);
        assert!(!doc.folds_provided(), "the indentation strategy leaves providers out");
        doc.configure_folding(false, false, 5000);
        assert_eq!(doc.folds().count(), 0);
    }

    #[test]
    fn new_ranges_and_settings_leave_a_scrolled_view_where_it_is() {
        let text: String = (0..40).map(|i| if i % 4 == 0 { format!("block {i}\n") } else { format!("    line {i}\n") }).collect();
        let (_dir, mut doc) = open_with(&text);
        doc.resize(40, 10);
        doc.scroll(20);
        assert_eq!(numbers(&doc)[0], 21);
        assert!(doc.provide_folds(doc.version(), Some(vec![FoldRange { start: 0, end: 3, kind: None }])));
        assert_eq!(numbers(&doc)[0], 21, "the cursor on line 1 does not pull the view back");
        doc.configure_folding(true, true, 5000);
        assert_eq!(numbers(&doc)[0], 21);
        // A fold command keeps the cursor on screen.
        doc.fold(FoldAction::Fold);
        assert_eq!(numbers(&doc)[0], 1);
    }

    #[test]
    fn enter_at_the_end_of_an_open_header_keeps_a_provided_range_on_its_header() {
        let (_dir, mut doc) = open_with("fn a() {\n    x\n}\n");
        assert!(doc.provide_folds(doc.version(), Some(vec![FoldRange { start: 0, end: 1, kind: None }])));
        doc.move_cursors(Motion::LineEnd, false);
        doc.edit(|b| b.insert("\n"));
        assert_eq!(doc.folds().map(|(r, _)| (r.start, r.end)).collect::<Vec<_>>(), [(0, 2)]);
        doc.move_cursors(Motion::Up, false);
        doc.fold(FoldAction::Fold);
        assert_eq!(numbers(&doc), [1, 4, 5], "the header folds its range");
    }

    #[test]
    fn scroll_to_puts_a_buffer_line_at_the_top_past_folded_lines() {
        let (_dir, mut doc) = open_with("a\n  b\n  c\n  d\ne\nf\ng\nh\n");
        doc.resize(40, 3);
        doc.fold(FoldAction::FoldAll);
        assert_eq!(numbers(&doc), [1, 5, 6]);
        doc.scroll_to(5);
        assert_eq!(numbers(&doc), [6, 7, 8], "buffer line 5 at the top, not 5 shown lines down");
        doc.scroll_to(2);
        assert_eq!(numbers(&doc)[0], 1, "a folded line counts as its header");
        doc.scroll_to(99);
        assert_eq!(numbers(&doc)[0], 9);
    }

    #[test]
    fn a_click_below_the_text_goes_to_the_last_shown_line() {
        let (_dir, mut doc) = open_with("a\n  b\n  c");
        doc.fold(FoldAction::FoldAll);
        doc.click(5, 0, false);
        assert_eq!(cursor(&doc), (0, 1));
        doc.move_cursors(Motion::DocEnd, false);
        assert_eq!(cursor(&doc), (0, 1), "the end of the text is folded");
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
