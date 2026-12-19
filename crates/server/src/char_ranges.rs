//! Ranges by chars of lines (the protocol's `CharRange`), and the buffer
//! requests that use them: the symbol highlights to draw, the word
//! highlights that stand in for a language's, and Expand Selection's
//! ranges without a language's.

use std::ops::Range;

use ropey::Rope;
use vstui_core::view::{Highlight, HighlightKind as CoreKind};
use vstui_protocol::{
    BufferRef, BufferState, CharRange, HighlightItem, HighlightKind, HighlightsResult, RpcError, SelectionRangesResult, SetHighlightsParams,
};

use crate::{Server, state};

/// The most highlights drawn in a buffer.
pub const MAX_HIGHLIGHTS: usize = 10_000;
/// The most selections a request sets or asks about.
pub const MAX_RANGES: usize = 10_000;

/// The char index of a line and a char of it, clamped to the text.
pub fn char_at(text: &Rope, line: u32, char: u32) -> usize {
    let line = line as usize;
    if line >= text.len_lines() {
        return text.len_chars();
    }
    let start = text.line_to_char(line);
    start + (char as usize).min(vstui_core::columns::line_len(text.line(line)))
}

/// A range as char indexes, clamped to the text; an upside-down one is
/// turned around.
pub fn to_chars(text: &Rope, r: &CharRange) -> Range<usize> {
    let (a, b) = (char_at(text, r.start_line, r.start), char_at(text, r.end_line, r.end));
    a.min(b)..a.max(b)
}

/// Char indexes as a range of lines and chars.
pub fn of_chars(text: &Rope, r: Range<usize>) -> CharRange {
    let at = |pos: usize| {
        let pos = pos.min(text.len_chars());
        let line = text.char_to_line(pos);
        (line as u32, (pos - text.line_to_char(line)) as u32)
    };
    let ((start_line, start), (end_line, end)) = (at(r.start), at(r.end));
    CharRange { start_line, start, end_line, end }
}

fn core_kind(kind: HighlightKind) -> CoreKind {
    match kind {
        HighlightKind::Text => CoreKind::Text,
        HighlightKind::Read => CoreKind::Read,
        HighlightKind::Write => CoreKind::Write,
    }
}

pub fn kind_of(kind: CoreKind) -> HighlightKind {
    match kind {
        CoreKind::Text => HighlightKind::Text,
        CoreKind::Read => HighlightKind::Read,
        CoreKind::Write => HighlightKind::Write,
    }
}

fn is_word(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

/// The whole-word occurrences of the word at `pos`; none when no word is
/// there or `selection` is more than that word.
pub fn word_occurrences(text: &Rope, pos: usize, selection: Range<usize>) -> Vec<Range<usize>> {
    let mut start = pos.min(text.len_chars());
    while start > 0 && is_word(text.char(start - 1)) {
        start -= 1;
    }
    let mut end = pos.min(text.len_chars());
    while end < text.len_chars() && is_word(text.char(end)) {
        end += 1;
    }
    if start == end || (!selection.is_empty() && selection != (start..end)) {
        return Vec::new();
    }
    let word: Vec<char> = text.slice(start..end).chars().collect();
    let mut out = Vec::new();
    let mut run: Vec<char> = Vec::new();
    let mut run_start = 0;
    // Words of the text, one at a time; a word equal to the one at the cursor is an occurrence.
    for (i, c) in text.chars().chain(std::iter::once(' ')).enumerate() {
        if is_word(c) {
            if run.is_empty() {
                run_start = i;
            }
            run.push(c);
            continue;
        }
        if run == word {
            out.push(run_start..i);
            if out.len() >= MAX_HIGHLIGHTS {
                break;
            }
        }
        run.clear();
    }
    out
}

impl Server {
    /// Takes the highlights the UI gathered from providers for a version of
    /// a buffer; those for another version are dropped. They are data from
    /// servers and extensions: ranges are clamped and counted.
    pub(crate) fn buffer_set_highlights(&mut self, p: SetHighlightsParams) -> Result<BufferState, RpcError> {
        let (id, doc) = self.doc(p.buffer_id)?;
        if doc.version() == p.version {
            let text = doc.buffer().text().clone();
            let list =
                p.highlights.iter().take(MAX_HIGHLIGHTS).map(|h| Highlight { range: to_chars(&text, &h.range), kind: core_kind(h.kind) });
            doc.set_highlights(list.collect());
        }
        Ok(state(id, doc))
    }

    /// VS Code's word highlights, for a buffer whose language gives none:
    /// the word at the primary cursor wherever it is in the text.
    pub(crate) fn buffer_word_highlights(&mut self, p: BufferRef) -> Result<HighlightsResult, RpcError> {
        let (_, doc) = self.doc(p.buffer_id)?;
        let text = doc.buffer().text();
        let primary = doc.buffer().primary();
        let found = word_occurrences(text, primary.head, primary.start()..primary.end());
        let highlights = found.into_iter().map(|r| HighlightItem { range: of_chars(text, r), kind: HighlightKind::Text }).collect();
        Ok(HighlightsResult { highlights: Some(highlights) })
    }

    /// Expand Selection's ranges without a language's, for every selection.
    pub(crate) fn buffer_selection_ranges(&mut self, p: BufferRef) -> Result<SelectionRangesResult, RpcError> {
        let (_, doc) = self.doc(p.buffer_id)?;
        let text = doc.buffer().text();
        let selections = doc.ordered_selections().into_iter().take(MAX_RANGES).map(|r| of_chars(text, r)).collect();
        let ranges = doc.fallback_selection_ranges().into_iter().take(MAX_RANGES);
        let ranges = ranges.map(|chain| chain.into_iter().map(|r| of_chars(text, r)).collect()).collect();
        Ok(SelectionRangesResult { selections, ranges: Some(ranges) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges_clamp_and_turn_around() {
        let text = Rope::from_str("ab\ncdé\n");
        let r = CharRange { start_line: 1, start: 9, end_line: 0, end: 1 };
        assert_eq!(to_chars(&text, &r), 1..6);
        assert_eq!(of_chars(&text, 4..6), CharRange { start_line: 1, start: 1, end_line: 1, end: 3 });
        assert_eq!(char_at(&text, 99, 0), text.len_chars());
    }

    #[test]
    fn word_occurrences_are_whole_words() {
        let text = Rope::from_str("let a = ab + a;\na_b(a)\n");
        assert_eq!(word_occurrences(&text, 4, 4..4), [4..5, 13..14, 20..21]);
        assert_eq!(
            word_occurrences(&text, 3, 3..3).as_slice(),
            std::slice::from_ref(&(0..3)),
            "a cursor just after a word is on it, as in VS Code"
        );
        assert!(word_occurrences(&text, 7, 7..7).is_empty(), "between spaces");
        assert!(word_occurrences(&text, 4, 0..5).is_empty(), "a selection of more than the word");
    }
}
