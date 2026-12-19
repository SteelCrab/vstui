//! Line changes for the editor gutter and file comparisons.

use std::ops::Range;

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

/// The replaced ranges on the original and modified sides, in line order.
/// An empty range means insertion or deletion. Keep line terminators in
/// the keys so adding a final newline is a visible change.
pub fn compare(original: &str, modified: &str, trim: bool) -> Option<Vec<(Range<usize>, Range<usize>)>> {
    fn lines(text: &str, trim: bool) -> Option<Vec<(&str, bool)>> {
        let keys: Vec<_> = text
            .split_inclusive('\n')
            .take(MAX_DIFF_LINES + 1)
            .map(|line| {
                let body = line.strip_suffix('\n').unwrap_or(line);
                (if trim { body.trim() } else { body }, line.ends_with('\n'))
            })
            .collect();
        (keys.len() <= MAX_DIFF_LINES).then_some(keys)
    }
    let old = lines(original, trim)?;
    let new = lines(modified, trim)?;
    let ops = capture_diff_slices_deadline(Algorithm::Myers, &old, &new, Some(Instant::now() + DEADLINE));
    Some(ops.iter().filter(|op| !matches!(op, DiffOp::Equal { .. })).map(|op| (op.old_range(), op.new_range())).collect())
}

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
            DiffOp::Replace { new_index, new_len, .. } => marks[new_index..new_index + new_len].fill(Some(LineChange::Modified)),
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
    fn comparison_keeps_changes_separate_and_counts_real_lines() {
        let hunks = compare("a\nb\nc\n", "A\nb\nc\nd\n", false);
        assert_eq!(hunks, Some(vec![(0..1, 0..1), (3..3, 3..4)]));
        assert_eq!(compare("", "x\n", false), Some(vec![(0..0, 0..1)]));
        assert_eq!(compare("x\n", "", false), Some(vec![(0..1, 0..0)]));
        assert_eq!(compare("x\n", "x", true), Some(vec![(0..1, 0..1)]));
    }

    #[test]
    fn comparison_can_ignore_outer_whitespace_only() {
        assert_eq!(compare("\tx  y \n", " x  y\n", true), Some(vec![]));
        assert_eq!(compare("x  y", "x y", true), Some(vec![(0..1, 0..1)]));
        assert_eq!(compare("a\n", " a \n", false), Some(vec![(0..1, 0..1)]));
        assert_eq!(compare("", &"\n".repeat(MAX_DIFF_LINES + 1), true), None);
    }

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
