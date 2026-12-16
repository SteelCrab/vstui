//! Which lines of a text differ from a base text: the gutter marks.

use std::time::{Duration, Instant};

use similar::{Algorithm, DiffOp, capture_diff_slices_deadline};

/// How a line differs from the base text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LineChange {
    /// A new line.
    Added,
    /// A line that replaces base lines.
    Modified,
    /// Base lines after this line were removed.
    RemovedBelow,
    /// Base lines before the first line were removed.
    RemovedAbove,
}

/// A side with more lines than this gets no marks.
pub const MAX_DIFF_LINES: usize = 100_000;
/// A diff that takes longer stops early with a coarser result.
const DEADLINE: Duration = Duration::from_millis(50);

/// The mark of each line of `text`: one entry per `\n`-separated line, as
/// a rope counts lines. Both texts have LF line breaks. Added and modified
/// win over removed.
pub fn line_changes(base: &str, text: &str) -> Vec<Option<LineChange>> {
    let old: Vec<&str> = base.split('\n').collect();
    let new: Vec<&str> = text.split('\n').collect();
    let mut marks = vec![None; new.len()];
    if old.len() > MAX_DIFF_LINES || new.len() > MAX_DIFF_LINES {
        return marks;
    }
    for op in capture_diff_slices_deadline(Algorithm::Myers, &old, &new, Some(Instant::now() + DEADLINE)) {
        match op {
            DiffOp::Equal { .. } => {}
            DiffOp::Insert { new_index, new_len, .. } => marks[new_index..new_index + new_len].fill(Some(LineChange::Added)),
            DiffOp::Replace { new_index, new_len, .. } => {
                marks[new_index..new_index + new_len].fill(Some(LineChange::Modified))
            }
            DiffOp::Delete { new_index, .. } => {
                let (line, mark) = match new_index.checked_sub(1) {
                    Some(above) => (above, LineChange::RemovedBelow),
                    None => (0, LineChange::RemovedAbove),
                };
                marks[line].get_or_insert(mark);
            }
        }
    }
    marks
}

#[cfg(test)]
mod tests {
    use super::*;
    use LineChange::*;

    #[test]
    fn same_text_has_no_changes() {
        assert_eq!(line_changes("a\nb\n", "a\nb\n"), vec![None, None, None]);
    }

    #[test]
    fn inserted_line_is_added() {
        assert_eq!(line_changes("a\nb\n", "a\nx\nb\n"), vec![None, Some(Added), None, None]);
    }

    #[test]
    fn changed_line_is_modified() {
        assert_eq!(line_changes("a\nb\n", "a\nB\n"), vec![None, Some(Modified), None]);
    }

    #[test]
    fn removed_lines_mark_the_line_above() {
        assert_eq!(line_changes("a\nb\nc\n", "a\nc\n"), vec![Some(RemovedBelow), None, None]);
    }

    #[test]
    fn removed_first_lines_mark_line_one_above() {
        assert_eq!(line_changes("a\nb\n", "b\n"), vec![Some(RemovedAbove), None]);
    }

    #[test]
    fn removed_last_line_marks_the_new_last_line() {
        assert_eq!(line_changes("a\nb", "a"), vec![Some(RemovedBelow)]);
    }

    #[test]
    fn one_entry_per_line() {
        assert_eq!(line_changes("", "a\nb\n").len(), 3);
    }

    #[test]
    fn huge_sides_have_no_marks() {
        let huge = "x\n".repeat(MAX_DIFF_LINES + 1);
        assert!(line_changes(&huge, "y\n").iter().all(Option::is_none));
        assert!(line_changes("y\n", &huge).iter().all(Option::is_none));
    }
}
