//! Text buffer with multiple selections and undo history.
//!
//! Positions are char indices into the rope. Lines end with `\n` inside the
//! buffer; the original line ending is restored on save.

use std::ops::Range;

use ropey::Rope;

use crate::columns::{char_at_col, col_of, line_len};
use crate::history::{ChangeRecord, EditKind, History, Transaction};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Selection {
    pub anchor: usize,
    pub head: usize,
}

impl Selection {
    pub fn cursor(pos: usize) -> Self {
        Self { anchor: pos, head: pos }
    }

    pub fn start(&self) -> usize {
        self.anchor.min(self.head)
    }

    pub fn end(&self) -> usize {
        self.anchor.max(self.head)
    }

    pub fn is_empty(&self) -> bool {
        self.anchor == self.head
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineEnding {
    Lf,
    Crlf,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Motion {
    Left,
    Right,
    Up,
    Down,
    WordLeft,
    WordRight,
    LineStart,
    LineEnd,
    DocStart,
    DocEnd,
    PageUp(usize),
    PageDown(usize),
}

/// One replacement that was applied to the text, in the coordinates of the
/// text at the moment it was applied. The syntax layer consumes these.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppliedEdit {
    pub start_byte: usize,
    pub old_end_byte: usize,
    pub new_end_byte: usize,
    pub start_point: (usize, usize),
    pub old_end_point: (usize, usize),
    pub new_end_point: (usize, usize),
    /// The same edit in chars.
    pub start_char: usize,
    pub old_end_char: usize,
    pub new_end_char: usize,
}

pub struct Buffer {
    text: Rope,
    selections: Vec<Selection>,
    primary: usize,
    /// Display column that vertical moves try to keep, one per selection.
    goals: Vec<Option<usize>>,
    line_ending: LineEnding,
    tab_width: usize,
    /// Whether Tab inserts spaces; otherwise it inserts a tab character.
    insert_spaces: bool,
    history: History,
    edits: Vec<AppliedEdit>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum CharClass {
    Space,
    Newline,
    Word,
    Punct,
}

fn char_class(c: char) -> CharClass {
    match c {
        '\n' => CharClass::Newline,
        c if c.is_whitespace() => CharClass::Space,
        c if c.is_alphanumeric() || c == '_' => CharClass::Word,
        _ => CharClass::Punct,
    }
}

/// A replacement of `start..end` (char indices) with `text`.
#[derive(Clone, Debug)]
struct Change {
    start: usize,
    end: usize,
    text: String,
}

/// Where `pos` lands after ascending `changes`: a position inside a
/// replaced range moves to its start.
fn map_through(changes: &[Change], pos: usize) -> usize {
    let mut shift: isize = 0;
    for c in changes {
        if pos <= c.start {
            break;
        }
        if pos < c.end {
            return c.start.checked_add_signed(shift).expect("position inside text");
        }
        shift += c.text.chars().count() as isize - (c.end - c.start) as isize;
    }
    pos.checked_add_signed(shift).expect("position inside text")
}

impl Buffer {
    pub fn new(content: &str) -> Self {
        let line_ending = if content.contains("\r\n") { LineEnding::Crlf } else { LineEnding::Lf };
        let text = match line_ending {
            LineEnding::Crlf => Rope::from_str(&content.replace("\r\n", "\n")),
            LineEnding::Lf => Rope::from_str(content),
        };
        Self {
            text,
            selections: vec![Selection::cursor(0)],
            primary: 0,
            goals: vec![None],
            line_ending,
            tab_width: 4,
            insert_spaces: true,
            history: History::default(),
            edits: Vec::new(),
        }
    }

    pub fn text(&self) -> &Rope {
        &self.text
    }

    pub fn selections(&self) -> &[Selection] {
        &self.selections
    }

    pub fn primary(&self) -> Selection {
        self.selections[self.primary]
    }

    pub fn primary_index(&self) -> usize {
        self.primary
    }

    pub fn line_ending(&self) -> LineEnding {
        self.line_ending
    }

    /// Whether Tab inserts spaces.
    pub fn insert_spaces(&self) -> bool {
        self.insert_spaces
    }

    pub fn tab_width(&self) -> usize {
        self.tab_width
    }

    /// Sets the columns of a tab character (clamped to 1..=16) and whether
    /// Tab inserts spaces. Returns whether either changed.
    pub fn set_indent(&mut self, tab_width: usize, insert_spaces: bool) -> bool {
        let tab_width = tab_width.clamp(1, 16);
        let changed = tab_width != self.tab_width || insert_spaces != self.insert_spaces;
        self.tab_width = tab_width;
        self.insert_spaces = insert_spaces;
        changed
    }

    /// Replaces all selections. They are clamped, sorted and merged where they
    /// overlap. `primary` indexes into the given list. This ends the current
    /// typing group for undo.
    pub fn set_selections(&mut self, selections: Vec<Selection>, primary: usize) {
        self.history.close_group();
        self.normalize_selections(selections, primary);
    }

    fn normalize_selections(&mut self, selections: Vec<Selection>, primary: usize) {
        let max = self.text.len_chars();
        let mut items: Vec<(Selection, bool)> = selections
            .into_iter()
            .enumerate()
            .map(|(i, s)| (Selection { anchor: s.anchor.min(max), head: s.head.min(max) }, i == primary))
            .collect();
        if items.is_empty() {
            items.push((Selection::cursor(0), true));
        }
        items.sort_by_key(|(s, _)| (s.start(), s.end()));

        let mut merged: Vec<(Selection, bool)> = Vec::with_capacity(items.len());
        for (sel, is_primary) in items {
            let Some((last, last_primary)) = merged.last_mut() else {
                merged.push((sel, is_primary));
                continue;
            };
            let touches = sel.start() == last.end() && (sel.is_empty() || last.is_empty());
            if sel.start() < last.end() || touches {
                let (start, end) = (last.start(), last.end().max(sel.end()));
                *last = if last.anchor <= last.head {
                    Selection { anchor: start, head: end }
                } else {
                    Selection { anchor: end, head: start }
                };
                *last_primary |= is_primary;
                continue;
            }
            merged.push((sel, is_primary));
        }

        self.primary = merged.iter().position(|(_, p)| *p).unwrap_or(0);
        self.selections = merged.into_iter().map(|(s, _)| s).collect();
        self.goals = vec![None; self.selections.len()];
    }

    pub fn insert(&mut self, text: &str) {
        let kind = if text.chars().count() == 1 && text != "\n" { EditKind::Typing } else { EditKind::Other };
        let changes = self
            .selections
            .iter()
            .map(|s| Change { start: s.start(), end: s.end(), text: text.to_string() })
            .collect();
        self.edit(changes, kind);
    }

    pub fn backspace(&mut self) {
        let changes = self
            .selections
            .iter()
            .map(|s| match (s.is_empty(), s.head) {
                (false, _) => Change { start: s.start(), end: s.end(), text: String::new() },
                (true, 0) => Change { start: 0, end: 0, text: String::new() },
                (true, h) => Change { start: h - 1, end: h, text: String::new() },
            })
            .collect();
        self.edit(changes, EditKind::Other);
    }

    pub fn delete_forward(&mut self) {
        let len = self.text.len_chars();
        let changes = self
            .selections
            .iter()
            .map(|s| {
                let end = if s.is_empty() { (s.head + 1).min(len) } else { s.end() };
                Change { start: s.start(), end, text: String::new() }
            })
            .collect();
        self.edit(changes, EditKind::Other);
    }

    /// Deletes each selection, or from each cursor to the start of its word
    /// (VS Code's `deleteWordLeft`).
    pub fn delete_word_left(&mut self) {
        let changes = self
            .selections
            .iter()
            .map(|s| match s.is_empty() {
                true => Change { start: self.spaces_left(s.head).unwrap_or_else(|| self.word_left(s.head)), end: s.head, text: String::new() },
                false => Change { start: s.start(), end: s.end(), text: String::new() },
            })
            .collect();
        self.edit(merged(changes), EditKind::Other);
    }

    /// Deletes each selection, or from each cursor to the end of its word
    /// (VS Code's `deleteWordRight`).
    pub fn delete_word_right(&mut self) {
        let changes = self
            .selections
            .iter()
            .map(|s| match s.is_empty() {
                true => Change { start: s.head, end: self.spaces_right(s.head).unwrap_or_else(|| self.word_right(s.head)), text: String::new() },
                false => Change { start: s.start(), end: s.end(), text: String::new() },
            })
            .collect();
        self.edit(merged(changes), EditKind::Other);
    }

    /// Opens an empty line under each cursor's line, with that line's
    /// indentation, and puts the cursor on it (VS Code's Ctrl+Enter).
    pub fn insert_line_after(&mut self) {
        let changes = self
            .cursor_lines()
            .into_iter()
            .map(|line| {
                let end = match line + 1 < self.text.len_lines() {
                    true => self.text.line_to_char(line + 1) - 1,
                    false => self.text.len_chars(),
                };
                Change { start: end, end, text: format!("\n{}", self.indent_of(line)) }
            })
            .collect();
        self.edit(changes, EditKind::Other);
    }

    /// Opens an empty line above each cursor's line, with that line's
    /// indentation, and puts the cursor on it (VS Code's Ctrl+Shift+Enter).
    pub fn insert_line_before(&mut self) {
        let changes = self
            .cursor_lines()
            .into_iter()
            .map(|line| {
                let start = self.text.line_to_char(line);
                Change { start, end: start, text: format!("{}\n", self.indent_of(line)) }
            })
            .collect();
        // Each cursor goes before the "\n" it inserted.
        self.edit_placing(changes, EditKind::Other, |_, ends| ends.into_iter().map(|end| Selection::cursor(end - 1)).collect());
    }

    /// The start of two or more spaces or tabs just before `pos`, which a
    /// word delete removes alone.
    fn spaces_left(&self, pos: usize) -> Option<usize> {
        let mut start = pos;
        while start > 0 && matches!(self.text.char(start - 1), ' ' | '\t') {
            start -= 1;
        }
        (pos - start >= 2).then_some(start)
    }

    /// The end of two or more spaces or tabs just after `pos`.
    fn spaces_right(&self, pos: usize) -> Option<usize> {
        let len = self.text.len_chars();
        let mut end = pos;
        while end < len && matches!(self.text.char(end), ' ' | '\t') {
            end += 1;
        }
        (end - pos >= 2).then_some(end)
    }

    /// The leading spaces and tabs of a line.
    fn indent_of(&self, line: usize) -> String {
        self.text.line(line).chars().take_while(|c| *c == ' ' || *c == '\t').collect()
    }

    /// Breaks the line and repeats the leading whitespace before the cursor.
    pub fn newline(&mut self) {
        let changes = self
            .selections
            .iter()
            .map(|s| {
                let line = self.text.char_to_line(s.start());
                let line_start = self.text.line_to_char(line);
                let indent: String = self
                    .text
                    .slice(line_start..s.start())
                    .chars()
                    .take_while(|c| *c == ' ' || *c == '\t')
                    .collect();
                Change { start: s.start(), end: s.end(), text: format!("\n{indent}") }
            })
            .collect();
        self.edit(changes, EditKind::Other);
    }

    pub fn insert_tab(&mut self) {
        let changes = self
            .selections
            .iter()
            .map(|s| {
                let text = if self.insert_spaces {
                    let col = self.col_at(s.start());
                    " ".repeat(self.tab_width - col % self.tab_width)
                } else {
                    "\t".to_string()
                };
                Change { start: s.start(), end: s.end(), text }
            })
            .collect();
        self.edit(changes, EditKind::Other);
    }

    /// Text for the clipboard and whether it is whole lines. With no
    /// selection, each line that holds a cursor is copied once, with its
    /// line break. Otherwise the selected texts are joined with `\n`.
    pub fn copy_text(&self) -> (String, bool) {
        self.copy_text_over(&|line| line)
    }

    /// [`Buffer::copy_text`] where the line of a cursor is a block of
    /// lines through `last_of(line)`, as a folded range shows as one line.
    pub fn copy_text_over(&self, last_of: &dyn Fn(usize) -> usize) -> (String, bool) {
        if !self.selections.iter().all(Selection::is_empty) {
            let parts: Vec<String> =
                self.selections.iter().filter(|s| !s.is_empty()).map(|s| self.text.slice(s.start()..s.end()).into()).collect();
            return (parts.join("\n"), false);
        }
        let text = self
            .cursor_runs(last_of)
            .into_iter()
            .flat_map(|(first, end)| first..=end)
            .map(|line| {
                let mut s: String = self.text.line(line).into();
                if !s.ends_with('\n') {
                    s.push('\n');
                }
                s
            })
            .collect();
        (text, true)
    }

    /// Removes what [`Buffer::copy_text`] copies.
    pub fn cut(&mut self) {
        self.cut_over(&|line| line);
    }

    /// Removes what [`Buffer::copy_text_over`] copies.
    pub fn cut_over(&mut self, last_of: &dyn Fn(usize) -> usize) {
        if !self.selections.iter().all(Selection::is_empty) {
            let changes = self.selections.iter().map(|s| Change { start: s.start(), end: s.end(), text: String::new() }).collect();
            return self.edit(changes, EditKind::Other);
        }
        let last = self.text.len_lines() - 1;
        let runs = self.cursor_runs(last_of);
        // Each run's cursor keeps the column of the first cursor in it.
        let columns: Vec<usize> = runs
            .iter()
            .map(|&(first, _)| {
                let head = self.selections.iter().find(|s| self.text.char_to_line(s.head) == first).map_or(0, |s| s.head);
                head - self.text.line_to_char(first)
            })
            .collect();
        let changes = runs
            .into_iter()
            .map(|(first, end)| {
                let mut start = self.text.line_to_char(first);
                let stop = if end < last { self.text.line_to_char(end + 1) } else { self.text.len_chars() };
                // The last line has no line break of its own: take the one before it.
                if end == last && first > 0 {
                    start -= 1;
                }
                Change { start, end: stop, text: String::new() }
            })
            .collect();
        self.edit_placing(changes, EditKind::Other, |b, ends| {
            ends.iter()
                .zip(&columns)
                .map(|(&end, &column)| {
                    let line = b.text.char_to_line(end);
                    Selection::cursor(b.text.line_to_char(line) + column.min(b.line_len(line)))
                })
                .collect()
        });
    }

    /// Pastes clipboard text. When there are several cursors and as many
    /// pieces (lines) of text, each cursor gets one piece. Whole lines go
    /// above the line of an empty selection; the cursor keeps its column.
    pub fn paste(&mut self, text: &str, linewise: bool) {
        let pieces: Vec<&str> = if linewise { text.split_inclusive('\n').collect() } else { text.split('\n').collect() };
        let spread = self.selections.len() > 1 && pieces.len() == self.selections.len();
        let mut offsets = Vec::with_capacity(self.selections.len());
        // The line above which change `i` puts whole lines, if it does.
        let mut lines: Vec<Option<usize>> = Vec::with_capacity(self.selections.len());
        let mut changes: Vec<Change> = Vec::with_capacity(self.selections.len());
        for (i, s) in self.selections.iter().enumerate() {
            let piece = if spread { pieces[i] } else { text }.to_string();
            if linewise && s.is_empty() {
                let line = self.text.char_to_line(s.head);
                let line_start = self.text.line_to_char(line);
                // Without spreading, a line gets the text once, however many cursors it has.
                let piece = if !spread && lines.last() == Some(&Some(line)) { String::new() } else { piece };
                offsets.push(s.head - line_start);
                lines.push(Some(line));
                changes.push(Change { start: line_start, end: line_start, text: piece });
            } else {
                offsets.push(0);
                lines.push(None);
                changes.push(Change { start: s.start(), end: s.end(), text: piece });
            }
        }
        // A cursor skips the text that later changes put above the same line,
        // so it stays on its own line.
        let mut later = 0;
        for i in (0..changes.len()).rev() {
            if lines[i].is_some() && lines.get(i + 1) == Some(&lines[i]) {
                offsets[i] += later;
            } else {
                later = 0;
            }
            if lines[i].is_some() {
                later += changes[i].text.chars().count();
            }
        }
        self.edit_with_offsets(changes, EditKind::Other, &offsets);
    }

    /// Selects each range, with the cursor at its end.
    pub fn select_ranges(&mut self, ranges: &[Range<usize>], primary: usize) {
        self.set_selections(ranges.iter().map(|r| Selection { anchor: r.start, head: r.end }).collect(), primary);
    }

    /// Replaces ascending, non-overlapping char ranges as one undo step.
    /// A cursor lands after each new text.
    pub fn replace_ranges(&mut self, replacements: Vec<(Range<usize>, String)>) {
        let changes = replacements.into_iter().map(|(r, text)| Change { start: r.start, end: r.end, text }).collect();
        self.edit(changes, EditKind::Other);
    }

    /// Applies ascending, non-overlapping replacements, such as a language
    /// server's edits, as one undo step. With `cursor`, one cursor lands
    /// after the text of that replacement; else every selection keeps its
    /// place in the text around the changes.
    pub fn apply_edits(&mut self, replacements: Vec<(Range<usize>, String)>, cursor: Option<usize>) {
        let changes: Vec<Change> = replacements.into_iter().map(|(r, text)| Change { start: r.start, end: r.end, text }).collect();
        let map = |pos: usize| map_through(&changes, pos);
        let kept: Vec<Selection> = self.selections.iter().map(|s| Selection { anchor: map(s.anchor), head: map(s.head) }).collect();
        self.history.close_group();
        self.edit_placing(changes, EditKind::Other, |_, ends| match cursor.and_then(|i| ends.get(i)) {
            Some(&end) => vec![Selection::cursor(end)],
            None => kept,
        });
        self.history.close_group();
    }

    /// Replaces the text with `content` read from disk: only the part that
    /// differs changes, as one undo step. Cursors keep their place in the
    /// unchanged text. The result counts as saved.
    pub fn reload(&mut self, content: &str) {
        self.line_ending = if content.contains("\r\n") { LineEnding::Crlf } else { LineEnding::Lf };
        let old: Vec<char> = self.text.chars().collect();
        let new: Vec<char> = content.replace("\r\n", "\n").chars().collect();
        let prefix = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
        let room = old.len().min(new.len()) - prefix;
        let suffix = old.iter().rev().zip(new.iter().rev()).take(room).take_while(|(a, b)| a == b).count();
        let (start, old_end, new_end) = (prefix, old.len() - suffix, new.len() - suffix);
        let inserted = new_end - start;
        let map = |pos: usize| {
            if pos < start {
                pos
            } else if pos >= old_end {
                pos - old_end + new_end
            } else {
                start + (pos - start).min(inserted)
            }
        };
        let selections: Vec<Selection> =
            self.selections.iter().map(|s| Selection { anchor: map(s.anchor), head: map(s.head) }).collect();
        let text = new[start..new_end].iter().collect();
        self.edit_placing(vec![Change { start, end: old_end, text }], EditKind::Other, |_, _| selections);
        self.mark_saved();
    }

    /// Removes spaces and tabs at line ends and adds a final line break to
    /// text that is not empty, as asked, in one undo step. Selections keep
    /// their characters; one in removed blanks moves to where they were.
    /// Returns whether the text changed.
    pub fn clean_up(&mut self, trim_trailing_whitespace: bool, insert_final_newline: bool) -> bool {
        let mut changes = Vec::new();
        let last = self.text.len_lines() - 1;
        let mut last_len = self.line_len(last);
        if trim_trailing_whitespace {
            for line in 0..=last {
                let start = self.text.line_to_char(line);
                let len = self.line_len(line);
                let text = self.text.line(line);
                let blanks = (0..len).rev().take_while(|&i| matches!(text.char(i), ' ' | '\t')).count();
                if blanks > 0 {
                    changes.push(Change { start: start + len - blanks, end: start + len, text: String::new() });
                }
                if line == last {
                    last_len = len - blanks;
                }
            }
        }
        if insert_final_newline && last_len > 0 {
            let end = self.text.len_chars();
            changes.push(Change { start: end, end, text: "\n".to_string() });
        }
        if changes.is_empty() {
            return false;
        }
        let map = |pos: usize| map_through(&changes, pos);
        let selections: Vec<Selection> = self.selections.iter().map(|s| Selection { anchor: map(s.anchor), head: map(s.head) }).collect();
        self.history.close_group();
        self.edit_placing(changes, EditKind::Other, |_, _| selections);
        true
    }

    /// Lines that hold a cursor head, ascending, each once.
    fn cursor_lines(&self) -> Vec<usize> {
        let mut lines: Vec<usize> = self.selections.iter().map(|s| self.text.char_to_line(s.head)).collect();
        lines.dedup();
        lines
    }

    /// The blocks of lines that hold a cursor head, each through
    /// `last_of` its first line, joined where they touch.
    fn cursor_runs(&self, last_of: &dyn Fn(usize) -> usize) -> Vec<(usize, usize)> {
        let last = self.text.len_lines() - 1;
        let mut runs: Vec<(usize, usize)> = Vec::new();
        for line in self.cursor_lines() {
            let end = last_of(line).clamp(line, last);
            match runs.last_mut() {
                Some((_, run_end)) if line <= *run_end + 1 => *run_end = (*run_end).max(end),
                _ => runs.push((line, end)),
            }
        }
        runs
    }

    /// Edits applied since the last call, in the order they were applied.
    pub fn take_edits(&mut self) -> Vec<AppliedEdit> {
        std::mem::take(&mut self.edits)
    }

    pub fn undo(&mut self) {
        let Some(txs) = self.history.undo_group() else {
            return;
        };
        for tx in txs.iter().rev() {
            let mut delta: isize = 0;
            let inverse: Vec<Change> = tx
                .changes
                .iter()
                .map(|r| {
                    let start = r.start.checked_add_signed(delta).expect("change start inside text");
                    let inserted = r.inserted.chars().count();
                    delta += inserted as isize - r.removed.chars().count() as isize;
                    Change { start, end: start + inserted, text: r.removed.clone() }
                })
                .collect();
            self.apply_raw(&inverse);
            self.restore_selections(&tx.before);
        }
    }

    pub fn redo(&mut self) {
        let Some(txs) = self.history.redo_group() else {
            return;
        };
        for tx in &txs {
            let forward: Vec<Change> = tx
                .changes
                .iter()
                .map(|r| Change { start: r.start, end: r.start + r.removed.chars().count(), text: r.inserted.clone() })
                .collect();
            self.apply_raw(&forward);
            self.restore_selections(&tx.after);
        }
    }

    pub fn move_cursors(&mut self, motion: Motion, extend: bool) {
        let last = self.text.len_lines() - 1;
        self.move_cursors_over(motion, extend, &|line, delta| {
            let target = line.saturating_add_signed(delta).min(last);
            (target != line).then_some(target)
        });
    }

    /// [`Buffer::move_cursors`] where `lines(line, delta)` is the line
    /// `delta` lines from `line` as the screen shows them, skipping folded
    /// lines; `None` when there is none in that direction.
    pub fn move_cursors_over(&mut self, motion: Motion, extend: bool, lines: &dyn Fn(usize, isize) -> Option<usize>) {
        let targets: Vec<(Selection, Option<usize>)> = self
            .selections
            .iter()
            .zip(&self.goals)
            .map(|(s, goal)| {
                let (head, goal) = self.motion_target(s, *goal, motion, extend, lines);
                (Selection { anchor: if extend { s.anchor } else { head }, head }, goal)
            })
            .collect();
        let primary = self.primary;
        let goals: Vec<Option<usize>> = targets.iter().map(|(_, g)| *g).collect();
        self.set_selections(targets.into_iter().map(|(s, _)| s).collect(), primary);
        if self.selections.len() == goals.len() {
            self.goals = goals;
        }
    }

    /// New head position and goal column for one selection.
    fn motion_target(
        &self,
        s: &Selection,
        goal: Option<usize>,
        motion: Motion,
        extend: bool,
        lines: &dyn Fn(usize, isize) -> Option<usize>,
    ) -> (usize, Option<usize>) {
        let len = self.text.len_chars();
        let head = s.head;
        let pos = match motion {
            Motion::Left if !extend && !s.is_empty() => s.start(),
            Motion::Right if !extend && !s.is_empty() => s.end(),
            Motion::Left => head.saturating_sub(1),
            Motion::Right => (head + 1).min(len),
            Motion::Up => return self.vertical_target(head, goal, -1, lines),
            Motion::Down => return self.vertical_target(head, goal, 1, lines),
            Motion::PageUp(n) => return self.vertical_target(head, goal, -(n.max(1) as isize), lines),
            Motion::PageDown(n) => return self.vertical_target(head, goal, n.max(1) as isize, lines),
            Motion::WordLeft => self.word_left(head),
            Motion::WordRight => self.word_right(head),
            Motion::LineStart => {
                let line = self.text.char_to_line(head);
                let start = self.text.line_to_char(line);
                let indent = self.text.line(line).chars().take(self.line_len(line)).take_while(|c| c.is_whitespace()).count();
                if head == start + indent { start } else { start + indent }
            }
            Motion::LineEnd => {
                let line = self.text.char_to_line(head);
                self.text.line_to_char(line) + self.line_len(line)
            }
            Motion::DocStart => 0,
            Motion::DocEnd => len,
        };
        (pos, None)
    }

    /// Up from the first line goes to the start of the text; down from the
    /// last shown line, to its end.
    fn vertical_target(
        &self,
        head: usize,
        goal: Option<usize>,
        delta: isize,
        lines: &dyn Fn(usize, isize) -> Option<usize>,
    ) -> (usize, Option<usize>) {
        let line = self.text.char_to_line(head);
        match lines(line, delta) {
            Some(target) => {
                let goal = goal.unwrap_or_else(|| self.col_at(head));
                (self.pos_at(target, goal), Some(goal))
            }
            None if delta < 0 => (0, None),
            None => (self.text.line_to_char(line) + self.line_len(line), None),
        }
    }

    fn word_right(&self, mut pos: usize) -> usize {
        let len = self.text.len_chars();
        if pos < len && self.text.char(pos) == '\n' {
            return pos + 1;
        }
        while pos < len && char_class(self.text.char(pos)) == CharClass::Space {
            pos += 1;
        }
        let Some(class) = (pos < len).then(|| char_class(self.text.char(pos))) else {
            return pos;
        };
        if class == CharClass::Newline {
            return pos;
        }
        while pos < len && char_class(self.text.char(pos)) == class {
            pos += 1;
        }
        pos
    }

    fn word_left(&self, mut pos: usize) -> usize {
        if pos > 0 && self.text.char(pos - 1) == '\n' {
            return pos - 1;
        }
        while pos > 0 && char_class(self.text.char(pos - 1)) == CharClass::Space {
            pos -= 1;
        }
        let Some(class) = (pos > 0).then(|| char_class(self.text.char(pos - 1))) else {
            return pos;
        };
        if class == CharClass::Newline {
            return pos;
        }
        while pos > 0 && char_class(self.text.char(pos - 1)) == class {
            pos -= 1;
        }
        pos
    }

    pub fn select_all(&mut self) {
        self.set_selections(vec![Selection { anchor: 0, head: self.text.len_chars() }], 0);
    }

    /// Adds a cursor one line below the last selection or above the first.
    pub fn add_cursor(&mut self, direction: Motion) {
        let last = self.text.len_lines() - 1;
        self.add_cursor_over(direction, &|line, delta| {
            let target = line.saturating_add_signed(delta).min(last);
            (target != line).then_some(target)
        });
    }

    /// [`Buffer::add_cursor`] on the next line `lines` gives; see
    /// [`Buffer::move_cursors_over`].
    pub fn add_cursor_over(&mut self, direction: Motion, lines: &dyn Fn(usize, isize) -> Option<usize>) {
        let down = matches!(direction, Motion::Down);
        let base = if down { self.selections[self.selections.len() - 1] } else { self.selections[0] };
        let line = self.text.char_to_line(base.head);
        let Some(target) = lines(line, if down { 1 } else { -1 }) else { return };
        let pos = self.pos_at(target, self.col_at(base.head));
        let mut selections = self.selections.clone();
        selections.push(Selection::cursor(pos));
        let primary = selections.len() - 1;
        self.set_selections(selections, primary);
    }

    pub fn collapse_to_primary(&mut self) {
        let primary = self.primary();
        self.set_selections(vec![primary], 0);
    }

    /// Moves the primary cursor to a line and display column. With `extend`
    /// the primary selection keeps its anchor.
    pub fn click(&mut self, line: usize, col: usize, extend: bool) {
        let pos = if line >= self.text.len_lines() { self.text.len_chars() } else { self.pos_at(line, col) };
        let anchor = if extend { self.primary().anchor } else { pos };
        self.set_selections(vec![Selection { anchor, head: pos }], 0);
    }

    pub fn is_dirty(&self) -> bool {
        self.history.is_dirty()
    }

    pub fn mark_saved(&mut self) {
        self.history.mark_saved();
    }

    /// Display column of a char index.
    pub fn col_at(&self, pos: usize) -> usize {
        let line = self.text.char_to_line(pos);
        let line_start = self.text.line_to_char(line);
        col_of(self.text.line(line), pos - line_start, self.tab_width)
    }

    /// Char index at a line and display column, clamped to the line.
    pub fn pos_at(&self, line: usize, col: usize) -> usize {
        let line = line.min(self.text.len_lines() - 1);
        self.text.line_to_char(line) + char_at_col(self.text.line(line), col, self.tab_width)
    }

    /// Chars in a line, without the line break.
    pub fn line_len(&self, line: usize) -> usize {
        line_len(self.text.line(line))
    }

    /// Applies one change per selection and records it for undo.
    fn edit(&mut self, changes: Vec<Change>, kind: EditKind) {
        let offsets = vec![0; changes.len()];
        self.edit_with_offsets(changes, kind, &offsets);
    }

    /// Like [`Buffer::edit`], but cursor `i` lands `offsets[i]` chars after
    /// the end of the text that change `i` inserted.
    fn edit_with_offsets(&mut self, changes: Vec<Change>, kind: EditKind, offsets: &[usize]) {
        self.edit_placing(changes, kind, |_, ends| {
            ends.into_iter().zip(offsets).map(|(end, offset)| Selection::cursor(end + offset)).collect()
        });
    }

    /// Applies changes, then sets the selections that `place` returns. It
    /// gets the new text and the end of each inserted text. Undo and redo
    /// restore the selections from before and after.
    fn edit_placing(&mut self, changes: Vec<Change>, kind: EditKind, place: impl FnOnce(&Self, Vec<usize>) -> Vec<Selection>) {
        if changes.iter().all(|c| c.start == c.end && c.text.is_empty()) {
            return;
        }
        let before = (self.selections.clone(), self.primary);
        let (records, ends) = self.apply_raw(&changes);
        let selections = place(self, ends);
        let primary = self.primary.min(selections.len() - 1);
        self.normalize_selections(selections, primary);
        let after = (self.selections.clone(), self.primary);
        self.history.record(kind, Transaction { changes: records, before, after });
    }

    /// Applies ascending, non-overlapping changes. Returns their records and
    /// the position just after each inserted text in the new text.
    fn apply_raw(&mut self, changes: &[Change]) -> (Vec<ChangeRecord>, Vec<usize>) {
        let mut records = Vec::with_capacity(changes.len());
        for c in changes.iter().rev() {
            let removed: String = self.text.slice(c.start..c.end).into();
            if c.start != c.end || !c.text.is_empty() {
                let edit = self.replace(c.start, c.end, &c.text);
                self.edits.push(edit);
            }
            records.push(ChangeRecord { start: c.start, removed, inserted: c.text.clone() });
        }
        records.reverse();

        let mut delta: isize = 0;
        let ends = records
            .iter()
            .map(|r| {
                let inserted = r.inserted.chars().count();
                let start = r.start.checked_add_signed(delta).expect("change start inside text");
                delta += inserted as isize - r.removed.chars().count() as isize;
                start + inserted
            })
            .collect();
        (records, ends)
    }

    fn replace(&mut self, start: usize, end: usize, text: &str) -> AppliedEdit {
        let start_byte = self.text.char_to_byte(start);
        let old_end_byte = self.text.char_to_byte(end);
        let start_point = self.point_of_byte(start_byte);
        let old_end_point = self.point_of_byte(old_end_byte);
        self.text.remove(start..end);
        self.text.insert(start, text);
        let new_end_byte = start_byte + text.len();
        AppliedEdit {
            start_byte,
            old_end_byte,
            new_end_byte,
            start_point,
            old_end_point,
            new_end_point: self.point_of_byte(new_end_byte),
            start_char: start,
            old_end_char: end,
            new_end_char: start + text.chars().count(),
        }
    }

    fn point_of_byte(&self, byte: usize) -> (usize, usize) {
        let line = self.text.byte_to_line(byte);
        (line, byte - self.text.line_to_byte(line))
    }

    fn restore_selections(&mut self, (selections, primary): &(Vec<Selection>, usize)) {
        self.set_selections(selections.clone(), *primary);
    }

    pub fn content_for_save(&self) -> String {
        let text = self.text.to_string();
        match self.line_ending {
            LineEnding::Lf => text,
            LineEnding::Crlf => text.replace('\n', "\r\n"),
        }
    }
}

/// Ascending changes with overlapping ones joined, as deletes of two
/// cursors in one word give them.
fn merged(changes: Vec<Change>) -> Vec<Change> {
    let mut out: Vec<Change> = Vec::with_capacity(changes.len());
    for c in changes {
        match out.last_mut() {
            Some(last) if c.start <= last.end => last.end = last.end.max(c.end),
            _ => out.push(c),
        }
    }
    out
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Builds a buffer from marked text. `|` is a cursor head. `{` is the
    /// anchor of the selection whose head is the next `|`.
    pub fn buf(marked: &str) -> Buffer {
        let mut text = String::new();
        let mut selections = Vec::new();
        let mut anchor = None;
        let mut pos = 0;
        for ch in marked.chars() {
            match ch {
                '{' => anchor = Some(pos),
                '|' => {
                    selections.push(Selection { anchor: anchor.take().unwrap_or(pos), head: pos });
                }
                _ => {
                    text.push(ch);
                    pos += 1;
                }
            }
        }
        let mut b = Buffer::new(&text);
        b.set_selections(selections, 0);
        b
    }

    /// Inverse of [`buf`].
    pub fn show(b: &Buffer) -> String {
        let mut marks: Vec<(usize, char)> = Vec::new();
        for s in b.selections() {
            if !s.is_empty() {
                marks.push((s.anchor, '{'));
            }
            marks.push((s.head, '|'));
        }
        // Anchor before head when both sit at the same index.
        marks.sort_by_key(|&(p, c)| (p, c != '{'));
        let mut out = String::new();
        let mut next = marks.iter().peekable();
        for (i, ch) in b.text().chars().chain(std::iter::once('\0')).enumerate() {
            while let Some(&&(p, m)) = next.peek() {
                if p != i {
                    break;
                }
                out.push(m);
                next.next();
            }
            if ch != '\0' {
                out.push(ch);
            }
        }
        out
    }

    #[test]
    fn marker_helpers_round_trip() {
        for s in ["ab|c", "a|b|c", "a{bc|d", "|", "x\ny|"] {
            assert_eq!(show(&buf(s)), s);
        }
    }

    #[test]
    fn crlf_is_normalized_and_restored_on_save() {
        let b = Buffer::new("a\r\nb\r\n");
        assert_eq!(b.text().to_string(), "a\nb\n");
        assert_eq!(b.line_ending(), LineEnding::Crlf);
        assert_eq!(b.content_for_save(), "a\r\nb\r\n");
    }

    #[test]
    fn lf_file_saves_unchanged() {
        let b = Buffer::new("a\nb");
        assert_eq!(b.line_ending(), LineEnding::Lf);
        assert_eq!(b.content_for_save(), "a\nb");
    }

    #[test]
    fn new_buffer_has_one_cursor_at_start() {
        assert_eq!(show(&Buffer::new("abc")), "|abc");
    }

    fn after(marked: &str, f: impl FnOnce(&mut Buffer)) -> String {
        let mut b = buf(marked);
        f(&mut b);
        show(&b)
    }

    #[test]
    fn insert_at_cursor() {
        assert_eq!(after("ab|c", |b| b.insert("X")), "abX|c");
    }

    #[test]
    fn insert_at_every_cursor() {
        assert_eq!(after("a|b|c", |b| b.insert("XY")), "aXY|bXY|c");
    }

    #[test]
    fn insert_replaces_selection() {
        assert_eq!(after("a{bc|d", |b| b.insert("X")), "aX|d");
    }

    #[test]
    fn backspace_deletes_previous_char() {
        assert_eq!(after("ab|c", |b| b.backspace()), "a|c");
    }

    #[test]
    fn backspace_at_start_does_nothing() {
        assert_eq!(after("|ab", |b| b.backspace()), "|ab");
    }

    #[test]
    fn backspace_deletes_selection_only() {
        assert_eq!(after("a{bc|d", |b| b.backspace()), "a|d");
    }

    #[test]
    fn backspace_with_adjacent_cursors_merges_them() {
        assert_eq!(after("a|b|c", |b| b.backspace()), "|c");
    }

    #[test]
    fn backspace_joins_lines() {
        assert_eq!(after("ab\n|cd", |b| b.backspace()), "ab|cd");
    }

    #[test]
    fn delete_forward_removes_next_char() {
        assert_eq!(after("a|bc", |b| b.delete_forward()), "a|c");
        assert_eq!(after("ab|", |b| b.delete_forward()), "ab|");
    }

    #[test]
    fn delete_word_left_removes_to_the_word_start() {
        assert_eq!(after("foo bar|", |b| b.delete_word_left()), "foo |");
        assert_eq!(after("foo |bar", |b| b.delete_word_left()), "|bar");
        assert_eq!(after("a.b|c", |b| b.delete_word_left()), "a.|c");
        assert_eq!(after("ab\n|cd", |b| b.delete_word_left()), "ab|cd");
        assert_eq!(after("a{bc|d", |b| b.delete_word_left()), "a|d");
        assert_eq!(after("|ab", |b| b.delete_word_left()), "|ab");
        assert_eq!(after("x ab| y cd|", |b| b.delete_word_left()), "x | y |");
        // Two or more spaces go alone, as in VS Code.
        assert_eq!(after("foo  |bar", |b| b.delete_word_left()), "foo|bar");
        assert_eq!(after("foo\t |", |b| b.delete_word_left()), "foo|");
    }

    #[test]
    fn delete_word_right_removes_to_the_word_end() {
        assert_eq!(after("|foo bar", |b| b.delete_word_right()), "| bar");
        assert_eq!(after("foo| bar", |b| b.delete_word_right()), "foo|");
        assert_eq!(after("ab|\ncd", |b| b.delete_word_right()), "ab|cd");
        assert_eq!(after("a{bc|d", |b| b.delete_word_right()), "a|d");
        assert_eq!(after("ab|", |b| b.delete_word_right()), "ab|");
        assert_eq!(after("|  foo", |b| b.delete_word_right()), "|foo");
    }

    #[test]
    fn insert_line_after_and_before_keep_the_indentation() {
        assert_eq!(after("    fo|o\nbar", |b| b.insert_line_after()), "    foo\n    |\nbar");
        assert_eq!(after("a\n  b|c", |b| b.insert_line_before()), "a\n  |\n  bc");
        assert_eq!(after("|x", |b| b.insert_line_before()), "|\nx");
        // Two cursors on one line get one new line.
        assert_eq!(after("a|b|c\nd|", |b| b.insert_line_after()), "abc\n|\nd\n|");
    }

    #[test]
    fn newline_copies_indentation() {
        assert_eq!(after("    foo|", |b| b.newline()), "    foo\n    |");
        assert_eq!(after("\tfoo|bar", |b| b.newline()), "\tfoo\n\t|bar");
    }

    #[test]
    fn tab_inserts_spaces_to_next_stop() {
        assert_eq!(after("ab|", |b| b.insert_tab()), "ab  |");
        assert_eq!(after("|x", |b| b.insert_tab()), "    |x");
    }

    #[test]
    fn tab_inserts_spaces_to_the_next_stop_of_the_set_width() {
        let mut b = buf("a|");
        assert!(b.set_indent(2, true));
        b.insert_tab();
        assert_eq!(show(&b), "a |");
    }

    #[test]
    fn tab_inserts_a_tab_character_without_insert_spaces() {
        let mut b = buf("a|b");
        b.set_indent(4, false);
        b.insert_tab();
        assert_eq!(show(&b), "a\t|b");
    }

    #[test]
    fn set_indent_reports_change() {
        let mut b = buf("|");
        assert!(!b.set_indent(4, true));
        assert!(b.set_indent(4, false));
        assert!(b.set_indent(8, false));
        assert!(!b.set_indent(8, false));
        assert!(b.set_indent(99, false));
        assert_eq!(b.tab_width(), 16);
        b.set_indent(0, true);
        assert_eq!(b.tab_width(), 1);
    }

    #[test]
    fn set_indent_changes_columns() {
        let mut b = buf("\tx|");
        b.set_indent(8, true);
        assert_eq!(b.col_at(1), 8);
        b.set_indent(2, true);
        assert_eq!(b.col_at(1), 2);
    }

    #[test]
    fn edits_are_reported_in_bytes_and_points() {
        let mut b = buf("한\n|x");
        b.insert("가");
        assert_eq!(
            b.take_edits(),
            vec![AppliedEdit {
                start_byte: 4,
                old_end_byte: 4,
                new_end_byte: 7,
                start_point: (1, 0),
                old_end_point: (1, 0),
                new_end_point: (1, 3),
                start_char: 2,
                old_end_char: 2,
                new_end_char: 3,
            }]
        );
        assert!(b.take_edits().is_empty());
    }

    #[test]
    fn apply_edits_keeps_selections_in_their_text() {
        let mut b = buf("ab|c d");
        b.apply_edits(vec![(0..1, "XX".into()), (4..5, "e".into())], None);
        assert_eq!(show(&b), "XXb|c e");
        b.undo();
        assert_eq!(show(&b), "ab|c d");
    }

    #[test]
    fn apply_edits_can_put_the_cursor_after_one_change() {
        let mut b = buf("use a;\nfo| x");
        b.apply_edits(vec![(0..0, "use b;\n".into()), (7..9, "foo".into())], Some(1));
        assert_eq!(show(&b), "use b;\nuse a;\nfoo| x");
        b.undo();
        assert_eq!(show(&b), "use a;\nfo| x");
    }

    #[test]
    fn multi_cursor_edits_are_reported_last_first() {
        let mut b = buf("a|b|c");
        b.insert("X");
        let starts: Vec<usize> = b.take_edits().iter().map(|e| e.start_byte).collect();
        assert_eq!(starts, vec![2, 1]);
    }

    #[test]
    fn undo_restores_text_and_cursor() {
        assert_eq!(after("a{bc|d", |b| { b.insert("X"); b.undo(); }), "a{bc|d");
    }

    #[test]
    fn redo_reapplies_change() {
        assert_eq!(after("ab|", |b| { b.newline(); b.undo(); b.redo(); }), "ab\n|");
    }

    #[test]
    fn undo_reverts_every_cursor() {
        assert_eq!(after("a|b|c", |b| { b.insert("X"); b.undo(); }), "a|b|c");
    }

    #[test]
    fn typing_is_undone_as_one_step() {
        assert_eq!(after("|", |b| { b.insert("a"); b.insert("b"); b.insert("c"); b.undo(); }), "|");
    }

    #[test]
    fn moving_breaks_typing_group() {
        let out = after("|", |b| {
            b.insert("a");
            b.insert("b");
            b.move_cursors(Motion::Left, false);
            b.move_cursors(Motion::Right, false);
            b.insert("c");
            b.undo();
        });
        assert_eq!(out, "ab|");
    }

    #[test]
    fn new_edit_clears_redo() {
        assert_eq!(after("|", |b| { b.insert("a"); b.undo(); b.insert("b"); b.redo(); }), "b|");
    }

    #[test]
    fn undo_with_empty_history_does_nothing() {
        assert_eq!(after("a|b", |b| b.undo()), "a|b");
    }

    #[test]
    fn dirty_follows_saved_point() {
        let mut b = buf("|");
        assert!(!b.is_dirty());
        b.insert("a");
        assert!(b.is_dirty());
        b.mark_saved();
        assert!(!b.is_dirty());
        b.insert("b");
        assert!(b.is_dirty());
        b.undo();
        assert!(!b.is_dirty());
        b.undo();
        assert!(b.is_dirty());
        b.redo();
        assert!(!b.is_dirty());
    }

    fn moved(marked: &str, motion: Motion, extend: bool) -> String {
        after(marked, |b| b.move_cursors(motion, extend))
    }

    #[test]
    fn left_and_right_move_one_char() {
        assert_eq!(moved("ab|c", Motion::Left, false), "a|bc");
        assert_eq!(moved("|ab", Motion::Left, false), "|ab");
        assert_eq!(moved("a|b", Motion::Right, false), "ab|");
        assert_eq!(moved("ab|", Motion::Right, false), "ab|");
    }

    #[test]
    fn left_right_collapse_selection_to_its_side() {
        assert_eq!(moved("a{bc|d", Motion::Left, false), "a|bcd");
        assert_eq!(moved("a{bc|d", Motion::Right, false), "abc|d");
    }

    #[test]
    fn shift_motion_extends_selection() {
        assert_eq!(moved("ab|c", Motion::Left, true), "a|b{c");
        assert_eq!(moved("a{b|c", Motion::Right, true), "a{bc|");
    }

    #[test]
    fn down_keeps_goal_column_across_short_line() {
        let mut b = buf("abcdef|\nab\nabcdefgh");
        b.move_cursors(Motion::Down, false);
        assert_eq!(show(&b), "abcdef\nab|\nabcdefgh");
        b.move_cursors(Motion::Down, false);
        assert_eq!(show(&b), "abcdef\nab\nabcdef|gh");
    }

    #[test]
    fn up_on_first_line_goes_to_start_and_down_on_last_goes_to_end() {
        assert_eq!(moved("ab|c\nx", Motion::Up, false), "|abc\nx");
        assert_eq!(moved("abc\nx|yz", Motion::Down, false), "abc\nxyz|");
    }

    #[test]
    fn vertical_move_uses_display_columns() {
        // The tab spans columns 0..4, so column 4 on the next line is 'e'.
        assert_eq!(moved("\t|x\nabcdef", Motion::Down, false), "\tx\nabcd|ef");
        // '한' is two cells wide.
        assert_eq!(moved("ab|cd\n한글", Motion::Down, false), "abcd\n한|글");
    }

    #[test]
    fn line_start_toggles_between_indent_and_column_zero() {
        assert_eq!(moved("    fo|o", Motion::LineStart, false), "    |foo");
        assert_eq!(moved("    |foo", Motion::LineStart, false), "|    foo");
        assert_eq!(moved("|    foo", Motion::LineStart, false), "    |foo");
    }

    #[test]
    fn line_end_stops_before_line_break() {
        assert_eq!(moved("a|bc\nd", Motion::LineEnd, false), "abc|\nd");
    }

    #[test]
    fn word_motions_skip_whitespace_then_one_word() {
        assert_eq!(moved("foo bar|", Motion::WordLeft, false), "foo |bar");
        assert_eq!(moved("foo |bar", Motion::WordLeft, false), "|foo bar");
        assert_eq!(moved("|foo bar", Motion::WordRight, false), "foo| bar");
        assert_eq!(moved("foo| bar", Motion::WordRight, false), "foo bar|");
        assert_eq!(moved("a.b|c", Motion::WordLeft, false), "a.|bc");
        assert_eq!(moved("ab|\ncd", Motion::WordRight, false), "ab\n|cd");
    }

    #[test]
    fn doc_and_page_motions() {
        assert_eq!(moved("a\nb|\nc", Motion::DocStart, false), "|a\nb\nc");
        assert_eq!(moved("a\nb|\nc", Motion::DocEnd, false), "a\nb\nc|");
        assert_eq!(moved("a|\nb\nc\nd", Motion::PageDown(2), false), "a\nb\nc|\nd");
        assert_eq!(moved("a\nb\nc\nd|", Motion::PageUp(2), false), "a\nb|\nc\nd");
    }

    #[test]
    fn select_all_covers_text() {
        assert_eq!(after("a|b\nc", |b| b.select_all()), "{ab\nc|");
    }

    #[test]
    fn add_cursor_below_uses_same_column() {
        assert_eq!(after("ab|c\nxyz\n12", |b| b.add_cursor(Motion::Down)), "ab|c\nxy|z\n12");
        assert_eq!(after("ab|c\nxyz\n12", |b| { b.add_cursor(Motion::Down); b.add_cursor(Motion::Down) }), "ab|c\nxy|z\n12|");
        assert_eq!(after("abc\nxy|z", |b| b.add_cursor(Motion::Up)), "ab|c\nxy|z");
    }

    #[test]
    fn typing_after_add_cursor_edits_both_lines() {
        assert_eq!(after("|ab\ncd", |b| { b.add_cursor(Motion::Down); b.insert("-") }), "-|ab\n-|cd");
    }

    #[test]
    fn collapse_keeps_only_primary() {
        let mut b = buf("|ab\ncd");
        b.add_cursor(Motion::Down);
        b.collapse_to_primary();
        assert_eq!(show(&b), "ab\n|cd");
    }

    #[test]
    fn click_places_cursor_by_display_column() {
        assert_eq!(after("|\tab", |b| b.click(0, 5, false)), "\ta|b");
        assert_eq!(after("|ab\ncd", |b| b.click(1, 99, false)), "ab\ncd|");
        assert_eq!(after("a|bc", |b| b.click(0, 3, true)), "a{bc|");
    }

    #[test]
    fn overlapping_selections_are_merged() {
        let mut b = Buffer::new("abcdef");
        b.set_selections(
            vec![Selection { anchor: 0, head: 3 }, Selection { anchor: 2, head: 5 }, Selection::cursor(5)],
            1,
        );
        assert_eq!(show(&b), "{abcde|f");
    }

    #[test]
    fn copy_joins_selections() {
        assert_eq!(buf("{ab| {cd|").copy_text(), ("ab\ncd".to_string(), false));
    }

    #[test]
    fn copy_without_selection_takes_line() {
        assert_eq!(buf("ab|c\ndef").copy_text(), ("abc\n".to_string(), true));
    }

    #[test]
    fn copy_last_line_gets_newline() {
        assert_eq!(buf("abc\nd|ef").copy_text(), ("def\n".to_string(), true));
    }

    #[test]
    fn copy_two_cursors_one_line_once() {
        assert_eq!(buf("a|b|c\ndef").copy_text(), ("abc\n".to_string(), true));
    }

    #[test]
    fn copy_korean_selection() {
        assert_eq!(buf("{한글|abc").copy_text(), ("한글".to_string(), false));
    }

    #[test]
    fn cut_line_keeps_next() {
        assert_eq!(after("abc\nd|ef\nghi", Buffer::cut), "abc\ng|hi");
    }

    #[test]
    fn cut_last_line_eats_newline_before() {
        assert_eq!(after("abc\nd|ef", Buffer::cut), "a|bc");
    }

    #[test]
    fn cut_adjacent_lines_with_last_line() {
        assert_eq!(after("abc\nd|ef\ng|hi", Buffer::cut), "a|bc");
    }

    #[test]
    fn cut_only_line_empties_buffer() {
        assert_eq!(after("ab|c", Buffer::cut), "|");
    }

    #[test]
    fn cut_selection() {
        assert_eq!(after("a{bc|d", Buffer::cut), "a|d");
    }

    #[test]
    fn cut_is_one_undo_step() {
        assert_eq!(
            after("abc\nd|ef\ng|hi", |b| {
                b.cut();
                b.undo();
            }),
            "abc\nd|ef\ng|hi"
        );
    }

    #[test]
    fn paste_inserts_text() {
        assert_eq!(after("a|b", |b| b.paste("XY", false)), "aXY|b");
    }

    #[test]
    fn paste_spreads_lines() {
        assert_eq!(after("|x\n|y", |b| b.paste("1\n2", false)), "1|x\n2|y");
    }

    #[test]
    fn paste_whole_text_when_counts_differ() {
        assert_eq!(after("|x\n|y", |b| b.paste("1\n2\n3", false)), "1\n2\n3|x\n1\n2\n3|y");
    }

    #[test]
    fn linewise_paste_goes_above_and_keeps_column() {
        assert_eq!(after("ab|c", |b| b.paste("xy\n", true)), "xy\nab|c");
    }

    #[test]
    fn linewise_paste_spreads_lines_over_cursors() {
        assert_eq!(after("a|1\nb|2", |b| b.paste("x\ny\n", true)), "x\na|1\ny\nb|2");
    }

    #[test]
    fn linewise_paste_replaces_selection() {
        assert_eq!(after("a{bc|d", |b| b.paste("xy\n", true)), "axy\n|d");
    }

    #[test]
    fn paste_is_one_undo_step() {
        assert_eq!(
            after("|x\n|y", |b| {
                b.paste("1\n2", false);
                b.undo();
            }),
            "|x\n|y"
        );
    }

    #[test]
    fn reload_keeps_cursor_before_change() {
        assert_eq!(after("a|bc\ndef", |b| b.reload("abc\nXYZ")), "a|bc\nXYZ");
    }

    #[test]
    fn reload_shifts_cursor_after_change() {
        assert_eq!(after("abc d|ef", |b| b.reload("XXabc def")), "XXabc d|ef");
    }

    #[test]
    fn reload_clamps_cursor_inside_change() {
        assert_eq!(after("abcde|fgh", |b| b.reload("abXh")), "abX|h");
    }

    #[test]
    fn reload_marks_clean_and_undo_restores() {
        let mut b = buf("|abc");
        b.reload("abcd");
        assert!(!b.is_dirty());
        assert_eq!(b.text().to_string(), "abcd");
        b.undo();
        assert_eq!(b.text().to_string(), "abc");
        assert!(b.is_dirty());
    }

    #[test]
    fn reload_takes_line_ending_from_new_content() {
        let mut b = buf("|a\nb");
        b.reload("a\r\nb\r\nc");
        assert_eq!(b.text().to_string(), "a\nb\nc");
        assert_eq!(b.line_ending(), LineEnding::Crlf);
    }

    #[test]
    fn reload_with_same_text_adds_no_undo_step() {
        let mut b = buf("|abc");
        b.reload("abc");
        b.undo();
        assert_eq!(b.text().to_string(), "abc");
        assert!(!b.is_dirty());
    }
}

