//! The visible part of a buffer: which lines and columns are on screen, and
//! what the UI must draw there.

use std::ops::Range;

use crate::buffer::Buffer;
use crate::columns::{char_width, line_len};
use crate::diagnostic::{Diagnostic, Severity};
use crate::diff::LineChange;
use crate::folding::{self, FoldMark, Folding};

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
    /// The line starts a range that can fold: whether it is folded.
    pub fold: Option<FoldMark>,
    /// Cell ranges of the symbol highlights (Document Highlights).
    pub highlights: Vec<(usize, usize, HighlightKind)>,
}

/// How an occurrence of the symbol at the cursor uses it: VS Code's
/// textual, read and write highlights.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HighlightKind {
    Text,
    Read,
    Write,
}

/// An occurrence of the symbol at the cursor, by chars of the whole text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Highlight {
    pub range: Range<usize>,
    pub kind: HighlightKind,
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
    /// The first line on screen; never a hidden one.
    pub top: usize,
    pub left: usize,
    pub width: usize,
    pub height: usize,
}

/// What is drawn over the text besides its syntax colors.
pub struct Decorations<'a> {
    /// Ascending char ranges of find matches in the whole text.
    pub matches: &'a [Range<usize>],
    /// The gutter mark of each buffer line; missing entries have none.
    pub changes: &'a [Option<LineChange>],
    /// Problems, by chars of the whole text.
    pub marks: &'a [Diagnostic],
    pub folding: &'a Folding,
    /// Symbol highlights, by chars of the whole text.
    pub highlights: &'a [Highlight],
}

/// Shown lines in `from..to`: those no folded range hides.
fn shown_between(hidden: &[Range<usize>], from: usize, to: usize) -> usize {
    if to <= from {
        return 0;
    }
    let first = hidden.partition_point(|h| h.end <= from);
    let covered: usize = hidden[first..].iter().take_while(|h| h.start < to).map(|h| h.end.min(to) - h.start.max(from)).sum();
    to - from - covered
}

impl View {
    pub fn new(width: usize, height: usize) -> Self {
        Self { top: 0, left: 0, width, height }
    }

    /// Scrolls so that the primary cursor is on screen. `hidden` are the
    /// lines folded ranges hide: a cursor there counts as on its header.
    pub fn scroll_to_cursor(&mut self, buffer: &Buffer, hidden: &[Range<usize>]) {
        let head = buffer.primary().head;
        let line = folding::shown(hidden, buffer.text().char_to_line(head));
        let col = buffer.col_at(head);
        let (height, width) = (self.height.max(1), self.width.max(1));
        self.top = folding::shown(hidden, self.top);
        if line < self.top {
            self.top = line;
        } else if shown_between(hidden, self.top, line) >= height {
            self.top = folding::step(hidden, line, 1 - height as isize, buffer.text().len_lines()).unwrap_or(line);
        }
        if col < self.left {
            self.left = col;
        } else if col >= self.left + width {
            self.left = col + 1 - width;
        }
    }

    /// Scrolls a line that is off screen to a third of the way down.
    pub fn reveal_line(&mut self, line: usize, hidden: &[Range<usize>], line_count: usize) {
        let height = self.height.max(1);
        let line = folding::shown(hidden, line);
        self.top = folding::shown(hidden, self.top);
        if line < self.top || shown_between(hidden, self.top, line) >= height {
            self.top = folding::step(hidden, line, -((height / 3) as isize), line_count).unwrap_or(line);
        }
    }

    /// Scrolls by whole shown lines, as a mouse wheel does.
    pub fn scroll_by(&mut self, buffer: &Buffer, lines: isize, hidden: &[Range<usize>]) {
        let count = buffer.text().len_lines();
        let top = folding::shown(hidden, self.top.min(count - 1));
        self.top = folding::step(hidden, top, lines, count).unwrap_or(top);
    }

    /// The buffer lines on screen, from `top`, skipping hidden ones.
    pub fn visible_lines(&self, buffer: &Buffer, hidden: &[Range<usize>]) -> Vec<usize> {
        let count = buffer.text().len_lines();
        let mut lines = Vec::with_capacity(self.height);
        let mut line = folding::shown(hidden, self.top);
        while line < count && lines.len() < self.height {
            lines.push(line);
            match folding::step(hidden, line, 1, count) {
                Some(next) => line = next,
                None => break,
            }
        }
        lines
    }

    /// The buffer line at a row of the screen; past the text, the line count.
    pub fn line_at_row(&self, buffer: &Buffer, row: usize, hidden: &[Range<usize>]) -> usize {
        let view = View { height: row + 1, ..*self };
        let lines = view.visible_lines(buffer, hidden);
        lines.get(row).copied().unwrap_or(buffer.text().len_lines())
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
        let folding = Folding::default();
        let lines = self.visible_lines(buffer, folding.hidden());
        self.render_lines(buffer, &lines, styles, &Decorations { matches, changes, marks, folding: &folding, highlights: &[] })
    }

    /// Draws `lines`, the result of [`View::visible_lines`]; `styles[i]`
    /// holds the style ranges of `lines[i]`.
    pub fn render_lines(&self, buffer: &Buffer, lines: &[usize], styles: &[Vec<StyleRange>], deco: &Decorations) -> Frame {
        let rendered = lines
            .iter()
            .enumerate()
            .map(|(row, &line)| {
                let styles = styles.get(row).map(Vec::as_slice).unwrap_or(&[]);
                self.render_line(buffer, line, styles, deco)
            })
            .collect();
        let right = self.left + self.width;
        let hidden = deco.folding.hidden();
        let cursors = buffer
            .selections()
            .iter()
            .enumerate()
            .filter_map(|(i, s)| {
                let line = buffer.text().char_to_line(s.head);
                // A cursor in hidden lines shows at the end of their header.
                let (line, col) = match folding::hidden_at(hidden, line) {
                    Some(h) => (h.start - 1, buffer.col_at(buffer.text().line_to_char(h.start - 1) + buffer.line_len(h.start - 1))),
                    None => (line, buffer.col_at(s.head)),
                };
                let row = lines.binary_search(&line).ok()?;
                (self.left..right).contains(&col).then(|| CursorCell { row, col: col - self.left, primary: i == buffer.primary_index() })
            })
            .collect();
        let top = lines.first().copied().unwrap_or(self.top);
        Frame { top, left: self.left, line_count: buffer.text().len_lines(), lines: rendered, cursors }
    }

    fn render_line(&self, buffer: &Buffer, line: usize, styles: &[StyleRange], deco: &Decorations<'_>) -> RenderLine {
        let change = deco.changes.get(line).copied().flatten();
        let matches = deco.matches;
        let marks = deco.marks;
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

        let first = deco.highlights.partition_point(|h| h.range.end <= line_start);
        let highlights = deco.highlights[first..]
            .iter()
            .take_while(|h| h.range.start < line_end)
            .filter_map(|h| cells(h.range.start, h.range.end.min(line_end)).map(|(a, b)| (a, b, h.kind)))
            .collect();
        let fold = deco.folding.mark(line);
        RenderLine { number: line + 1, text, spans, selections, matches, change, marks, fold, highlights }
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
        v.scroll_to_cursor(&b, &[]);
        assert_eq!(v.top, 3);
    }

    #[test]
    fn scrolls_up_to_cursor() {
        let mut b = buf(&lines(10));
        b.click(1, 0, false);
        let mut v = View { top: 4, left: 0, width: 20, height: 3 };
        v.scroll_to_cursor(&b, &[]);
        assert_eq!(v.top, 1);
    }

    #[test]
    fn scrolls_right_to_cursor() {
        let b = buf("abcdef|");
        let mut v = View::new(4, 1);
        v.scroll_to_cursor(&b, &[]);
        assert_eq!(v.left, 3);
    }

    #[test]
    fn wheel_scroll_stops_at_last_line() {
        let b = buf(&lines(5));
        let mut v = View::new(20, 2);
        v.scroll_by(&b, 10, &[]);
        assert_eq!(v.top, 4);
        v.scroll_by(&b, -10, &[]);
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

    /// Lines `line0`… with ranges 1..=3 and 6..=7 folded.
    fn folded() -> (Buffer, Folding) {
        let b = buf(&format!("|{}", lines(10)));
        let mut f = Folding::default();
        let r = |start, end| crate::folding::FoldRange { start, end, kind: None };
        f.provide(b.text(), 4, &crate::folding::Rules::default(), Some(vec![r(1, 3), r(6, 7)]));
        f.fold(&[1, 6]);
        (b, f)
    }

    fn render_folded(v: &View, b: &Buffer, f: &Folding) -> Frame {
        let lines = v.visible_lines(b, f.hidden());
        v.render_lines(b, &lines, &[], &Decorations { matches: &[], changes: &[], marks: &[], folding: f, highlights: &[] })
    }

    #[test]
    fn folded_lines_are_left_out_and_headers_marked() {
        let (b, f) = folded();
        let frame = render_folded(&View::new(20, 6), &b, &f);
        assert_eq!(texts(&frame), vec!["line0", "line1", "line4", "line5", "line6", "line8"]);
        let marks: Vec<_> = frame.lines.iter().map(|l| l.fold).collect();
        assert_eq!(marks, vec![None, Some(FoldMark::Collapsed), None, None, Some(FoldMark::Collapsed), None]);
        assert_eq!(View::new(20, 6).line_at_row(&b, 2, f.hidden()), 4);
        assert_eq!(View::new(20, 6).line_at_row(&b, 9, f.hidden()), 10, "past the text");
    }

    #[test]
    fn scrolling_counts_shown_lines() {
        let (mut b, f) = folded();
        b.click(9, 0, false);
        let mut v = View::new(20, 3);
        v.scroll_to_cursor(&b, f.hidden());
        // Shown: 0 1 4 5 6 8 9; the last three on screen.
        assert_eq!(v.top, 6);
        v.scroll_by(&b, -2, f.hidden());
        assert_eq!(v.top, 4);
        v.scroll_by(&b, -1, f.hidden());
        assert_eq!(v.top, 1);
        v.reveal_line(9, f.hidden(), 10);
        assert_eq!(v.top, 8);
        v.top = 2;
        v.scroll_by(&b, 0, f.hidden());
        assert_eq!(v.top, 1, "a hidden top goes to its header");
    }

    #[test]
    fn a_cursor_in_hidden_lines_shows_at_the_end_of_the_header() {
        let (mut b, f) = folded();
        b.click(2, 1, false);
        let frame = render_folded(&View::new(20, 6), &b, &f);
        assert_eq!(frame.cursors, vec![CursorCell { row: 1, col: 5, primary: true }]);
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
