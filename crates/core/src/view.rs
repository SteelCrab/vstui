//! The visible part of a buffer: which lines and columns are on screen, and
//! what the UI must draw there.

use std::ops::Range;

use crate::buffer::Buffer;
use crate::columns::{char_width, line_len};
use crate::diagnostic::{Diagnostic, Severity};
use crate::diff::LineChange;

/// A styled char range inside one line. `start` and `end` are char indices
/// in the line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StyleRange {
    pub start: usize,
    pub end: usize,
    pub style: &'static str,
}

/// Columns in a [`RenderLine`] are screen cells relative to the view's left edge.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StyleSpan {
    pub start: usize,
    pub end: usize,
    pub style: &'static str,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RenderLine {
    /// 1-based line number.
    pub number: usize,
    pub text: String,
    pub spans: Vec<StyleSpan>,
    /// Selected cell ranges `(start, end)`.
    pub selections: Vec<(usize, usize)>,
    /// Cell ranges of find matches.
    pub matches: Vec<(usize, usize)>,
    /// How the line differs from the diff base, for the gutter.
    pub change: Option<LineChange>,
    /// Cell ranges of diagnostics. An empty diagnostic covers one cell.
    pub marks: Vec<(usize, usize, Severity)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CursorCell {
    pub row: usize,
    pub col: usize,
    pub primary: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Frame {
    pub top: usize,
    pub left: usize,
    pub line_count: usize,
    pub lines: Vec<RenderLine>,
    pub cursors: Vec<CursorCell>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct View {
    pub top: usize,
    pub left: usize,
    pub width: usize,
    pub height: usize,
}

impl View {
    pub fn new(width: usize, height: usize) -> Self {
        Self { top: 0, left: 0, width, height }
    }

    /// Scrolls so that the primary cursor is on screen.
    pub fn scroll_to_cursor(&mut self, buffer: &Buffer) {
        let head = buffer.primary().head;
        let line = buffer.text().char_to_line(head);
        let col = buffer.col_at(head);
        let (height, width) = (self.height.max(1), self.width.max(1));
        if line < self.top {
            self.top = line;
        } else if line >= self.top + height {
            self.top = line + 1 - height;
        }
        if col < self.left {
            self.left = col;
        } else if col >= self.left + width {
            self.left = col + 1 - width;
        }
    }

    /// Scrolls a line that is off screen to a third of the way down.
    pub fn reveal_line(&mut self, line: usize) {
        let height = self.height.max(1);
        if line < self.top || line >= self.top + height {
            self.top = line.saturating_sub(height / 3);
        }
    }

    /// Scrolls by whole lines, as a mouse wheel does.
    pub fn scroll_by(&mut self, buffer: &Buffer, lines: isize) {
        let last = buffer.text().len_lines() - 1;
        self.top = self.top.saturating_add_signed(lines).min(last);
    }

    /// Lines `top..top + height` that exist in the buffer.
    pub fn visible_lines(&self, buffer: &Buffer) -> std::ops::Range<usize> {
        let end = (self.top + self.height).min(buffer.text().len_lines());
        self.top.min(end)..end
    }

    /// `styles[i]` holds the style ranges of visible line `i`. `matches` are
    /// ascending char ranges of find matches in the whole text. `changes[i]`
    /// is the gutter mark of buffer line `i`; missing entries have none.
    pub fn render(&self, buffer: &Buffer, styles: &[Vec<StyleRange>], matches: &[Range<usize>], changes: &[Option<LineChange>]) -> Frame {
        self.render_marked(buffer, styles, matches, changes, &[])
    }

    /// [`View::render`] with diagnostics, whose ranges are chars of the
    /// whole text.
    pub fn render_marked(
        &self,
        buffer: &Buffer,
        styles: &[Vec<StyleRange>],
        matches: &[Range<usize>],
        changes: &[Option<LineChange>],
        marks: &[Diagnostic],
    ) -> Frame {
        let range = self.visible_lines(buffer);
        let lines = range
            .clone()
            .enumerate()
            .map(|(row, line)| {
                let styles = styles.get(row).map(Vec::as_slice).unwrap_or(&[]);
                self.render_line(buffer, line, styles, matches, changes.get(line).copied().flatten(), marks)
            })
            .collect();
        let right = self.left + self.width;
        let cursors = buffer
            .selections()
            .iter()
            .enumerate()
            .filter_map(|(i, s)| {
                let line = buffer.text().char_to_line(s.head);
                let col = buffer.col_at(s.head);
                let visible = range.contains(&line) && (self.left..right).contains(&col);
                visible.then(|| CursorCell { row: line - self.top, col: col - self.left, primary: i == buffer.primary_index() })
            })
            .collect();
        Frame { top: self.top, left: self.left, line_count: buffer.text().len_lines(), lines, cursors }
    }

    fn render_line(
        &self,
        buffer: &Buffer,
        line: usize,
        styles: &[StyleRange],
        matches: &[Range<usize>],
        change: Option<LineChange>,
        marks: &[Diagnostic],
    ) -> RenderLine {
        let slice = buffer.text().line(line);
        let len = line_len(slice);
        let right = self.left + self.width;

        // Cell where each char starts, plus the cell after the last char.
        let mut starts = Vec::with_capacity(len + 1);
        let mut text = String::new();
        let mut col = 0;
        for c in slice.chars().take(len) {
            let w = char_width(c, col, buffer.tab_width());
            starts.push(col);
            if col >= self.left && col + w <= right {
                match c {
                    '\t' => text.extend(std::iter::repeat_n(' ', w)),
                    c if c.is_control() => text.push('?'),
                    c => text.push(c),
                }
            } else if col + w > self.left && col < right {
                let cells = (col + w).min(right) - col.max(self.left);
                text.extend(std::iter::repeat_n(' ', cells));
            }
            col += w;
        }
        starts.push(col);

        let cell = |c: usize| starts[c.min(len)];
        let clip = |a: usize, b: usize| {
            let (a, b) = (a.max(self.left), b.min(right));
            (a < b).then(|| (a - self.left, b - self.left))
        };

        let spans = styles
            .iter()
            .filter_map(|r| clip(cell(r.start), cell(r.end)).map(|(start, end)| StyleSpan { start, end, style: r.style }))
            .collect();

        let line_start = buffer.text().line_to_char(line);
        let line_end = line_start + len;
        let touches = |start: usize, end: usize| start <= line_end && end > line_start;
        // Cells of a char range on this line. A range that runs past the line
        // end covers one cell for the line break.
        let cells = |start: usize, end: usize| {
            let a = cell(start.max(line_start) - line_start);
            let b = if end > line_end { col + 1 } else { cell(end - line_start) };
            clip(a, b)
        };
        let selections = buffer
            .selections()
            .iter()
            .filter(|s| !s.is_empty() && touches(s.start(), s.end()))
            .filter_map(|s| cells(s.start(), s.end()))
            .collect();
        let first = matches.partition_point(|m| m.end <= line_start);
        let matches = matches[first..]
            .iter()
            .take_while(|m| m.start <= line_end)
            .filter(|m| touches(m.start, m.end))
            .filter_map(|m| cells(m.start, m.end))
            .collect();

        let marks = marks
            .iter()
            .filter(|d| d.range.start <= line_end && (d.range.end > line_start || d.range.start >= line_start))
            .filter_map(|d| {
                let end = if d.range.is_empty() { d.range.start + 1 } else { d.range.end };
                cells(d.range.start, end).map(|(a, b)| (a, b, d.severity))
            })
            .collect();

        RenderLine { number: line + 1, text, spans, selections, matches, change, marks }
    }
}

#[cfg(test)]
// A list with one range is what these tests mean, not `0..3` as a list of numbers.
#[allow(clippy::single_range_in_vec_init)]
mod tests {
    use super::*;
    use crate::buffer::tests::buf;

    fn lines(n: usize) -> String {
        (0..n).map(|i| format!("line{i}")).collect::<Vec<_>>().join("\n")
    }

    fn texts(f: &Frame) -> Vec<&str> {
        f.lines.iter().map(|l| l.text.as_str()).collect()
    }

    #[test]
    fn scrolls_down_to_cursor() {
        let mut b = buf(&lines(10));
        b.click(5, 0, false);
        let mut v = View::new(20, 3);
        v.scroll_to_cursor(&b);
        assert_eq!(v.top, 3);
    }

    #[test]
    fn scrolls_up_to_cursor() {
        let mut b = buf(&lines(10));
        b.click(1, 0, false);
        let mut v = View { top: 4, left: 0, width: 20, height: 3 };
        v.scroll_to_cursor(&b);
        assert_eq!(v.top, 1);
    }

    #[test]
    fn scrolls_right_to_cursor() {
        let b = buf("abcdef|");
        let mut v = View::new(4, 1);
        v.scroll_to_cursor(&b);
        assert_eq!(v.left, 3);
    }

    #[test]
    fn wheel_scroll_stops_at_last_line() {
        let b = buf(&lines(5));
        let mut v = View::new(20, 2);
        v.scroll_by(&b, 10);
        assert_eq!(v.top, 4);
        v.scroll_by(&b, -10);
        assert_eq!(v.top, 0);
    }

    #[test]
    fn renders_visible_lines_with_numbers_and_expanded_tabs() {
        let b = buf("a\tb\nxy\nz");
        let v = View { top: 0, left: 0, width: 10, height: 2 };
        let f = v.render(&b, &[], &[], &[]);
        assert_eq!(texts(&f), vec!["a   b", "xy"]);
        assert_eq!(f.lines[1].number, 2);
        assert_eq!(f.line_count, 3);
    }

    #[test]
    fn cursor_cell_uses_display_columns() {
        let b = buf("x\na\t|b");
        let f = View::new(10, 5).render(&b, &[], &[], &[]);
        assert_eq!(f.cursors, vec![CursorCell { row: 1, col: 4, primary: true }]);
    }

    #[test]
    fn cursors_outside_view_are_left_out() {
        let b = buf(&format!("|{}", lines(5)));
        let v = View { top: 2, left: 0, width: 10, height: 2 };
        assert!(v.render(&b, &[], &[], &[]).cursors.is_empty());
    }

    #[test]
    fn selection_marks_cells_per_line_including_line_break() {
        let b = buf("a{b\ncd|e");
        let f = View::new(10, 5).render(&b, &[], &[], &[]);
        assert_eq!(f.lines[0].selections, vec![(1, 3)]);
        assert_eq!(f.lines[1].selections, vec![(0, 2)]);
    }

    #[test]
    fn horizontal_offset_clips_text() {
        let b = buf("abcdef");
        let v = View { top: 0, left: 2, width: 3, height: 1 };
        assert_eq!(texts(&v.render(&b, &[], &[], &[])), vec!["cde"]);
    }

    #[test]
    fn wide_char_cut_by_left_edge_becomes_space() {
        let b = buf("한글");
        let v = View { top: 0, left: 1, width: 10, height: 1 };
        assert_eq!(texts(&v.render(&b, &[], &[], &[])), vec![" 글"]);
    }

    #[test]
    fn style_ranges_become_cell_spans() {
        let b = buf("\tfn x");
        let styles = vec![vec![StyleRange { start: 1, end: 3, style: "keyword" }]];
        let f = View::new(10, 1).render(&b, &styles, &[], &[]);
        assert_eq!(f.lines[0].spans, vec![StyleSpan { start: 4, end: 6, style: "keyword" }]);
    }

    #[test]
    fn control_chars_render_as_one_visible_cell() {
        let b = buf("a\u{1}b");
        assert_eq!(texts(&View::new(10, 1).render(&b, &[], &[], &[])), vec!["a?b"]);
    }

    #[test]
    fn match_cells_on_visible_lines() {
        let b = buf("|x ab\nab\nab");
        let v = View { top: 0, left: 1, width: 10, height: 2 };
        let f = v.render(&b, &[], &[2..4, 5..7, 8..10], &[]);
        assert_eq!(f.lines.len(), 2);
        assert_eq!(f.lines[0].matches, vec![(1, 3)]);
        assert_eq!(f.lines[1].matches, vec![(0, 1)]);
    }

    #[test]
    fn match_across_lines_covers_the_line_break() {
        let b = buf("|ab\ncd");
        let f = View::new(10, 2).render(&b, &[], &[1..4], &[]);
        assert_eq!(f.lines[0].matches, vec![(1, 3)]);
        assert_eq!(f.lines[1].matches, vec![(0, 1)]);
    }

    #[test]
    fn diagnostic_marks_become_cells_with_their_severity() {
        use crate::diagnostic::{Diagnostic, Severity};
        let b = buf("|\tlet bad\nx");
        let d = |range, severity| Diagnostic { range, severity, message: String::new() };
        let marks = [d(5..8, Severity::Error), d(9..9, Severity::Warning), d(7..10, Severity::Hint)];
        let f = View::new(20, 2).render_marked(&b, &[], &[], &[], &marks);
        assert_eq!(f.lines[0].marks, vec![(8, 11, Severity::Error), (10, 12, Severity::Hint)]);
        assert_eq!(f.lines[1].marks, vec![(0, 1, Severity::Warning), (0, 1, Severity::Hint)]);
    }
}
