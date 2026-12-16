//! Problems a language server reports in a document: char ranges that
//! follow edits until the server reports again.

use std::ops::Range;

use crate::buffer::AppliedEdit;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Severity {
    Error,
    Warning,
    Info,
    Hint,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Diagnostic {
    /// Chars of the whole text.
    pub range: Range<usize>,
    pub severity: Severity,
    pub message: String,
}

/// Moves the ranges through edits, in the order they were applied. A range
/// end inside a replaced part moves to the end of the new text, a start to
/// its start.
pub fn shift(diagnostics: &mut [Diagnostic], edits: &[AppliedEdit]) {
    for edit in edits {
        for d in diagnostics.iter_mut() {
            let start = move_pos(d.range.start, edit, false);
            let end = move_pos(d.range.end, edit, true).max(start);
            d.range = start..end;
        }
    }
}

fn move_pos(pos: usize, edit: &AppliedEdit, is_end: bool) -> usize {
    if pos < edit.start_char || (pos == edit.start_char && !is_end && edit.old_end_char > edit.start_char) {
        pos
    } else if pos >= edit.old_end_char {
        pos - edit.old_end_char + edit.new_end_char
    } else if is_end {
        edit.new_end_char
    } else {
        edit.start_char
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::buffer::tests::buf;

    fn diag(range: Range<usize>) -> Diagnostic {
        Diagnostic { range, severity: Severity::Error, message: "x".into() }
    }

    fn after(marked: &str, range: Range<usize>, f: impl FnOnce(&mut crate::buffer::Buffer)) -> Range<usize> {
        let mut b = buf(marked);
        let mut d = [diag(range)];
        f(&mut b);
        shift(&mut d, &b.take_edits());
        d[0].range.clone()
    }

    #[test]
    fn insert_before_moves_the_range() {
        assert_eq!(after("|let bad = 1", 4..7, |b| b.insert("xx")), 6..9);
    }

    #[test]
    fn insert_after_leaves_it() {
        assert_eq!(after("let bad = 1|", 4..7, |b| b.insert("xx")), 4..7);
    }

    #[test]
    fn typing_at_the_end_grows_it_and_deleting_inside_shrinks_it() {
        assert_eq!(after("let bad| = 1", 4..7, |b| b.insert("x")), 4..8);
        assert_eq!(after("let ba|d = 1", 4..7, |b| b.backspace()), 4..6);
    }

    #[test]
    fn deleting_the_whole_range_leaves_an_empty_one() {
        assert_eq!(after("let {bad| = 1", 4..7, |b| b.backspace()), 4..4);
    }
}
