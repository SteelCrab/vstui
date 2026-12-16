//! Display columns: tabs expand to the next tab stop and wide characters
//! (CJK, most emoji) take two cells.

use ropey::RopeSlice;
use unicode_width::UnicodeWidthChar;

/// Cells that `c` takes when it starts at display column `col`.
pub fn char_width(c: char, col: usize, tab_width: usize) -> usize {
    if c == '\t' {
        return tab_width - col % tab_width;
    }
    // Control characters are drawn as one replacement cell.
    c.width().unwrap_or(1)
}

/// Chars in the line, without its line break.
pub fn line_len(line: RopeSlice) -> usize {
    let n = line.len_chars();
    if n > 0 && line.char(n - 1) == '\n' { n - 1 } else { n }
}

/// Display column of the char at `char_in_line`.
pub fn col_of(line: RopeSlice, char_in_line: usize, tab_width: usize) -> usize {
    let mut col = 0;
    for c in line.chars().take(char_in_line) {
        col += char_width(c, col, tab_width);
    }
    col
}

/// Char index in the line whose cell range contains `target`. Past the end
/// of the line it returns the line length.
pub fn char_at_col(line: RopeSlice, target: usize, tab_width: usize) -> usize {
    let mut col = 0;
    for (i, c) in line.chars().take(line_len(line)).enumerate() {
        let w = char_width(c, col, tab_width);
        if target < col + w.max(1) {
            return i;
        }
        col += w;
    }
    line_len(line)
}
