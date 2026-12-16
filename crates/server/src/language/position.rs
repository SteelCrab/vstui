//! LSP positions (line and offset in UTF-16 code units, UTF-8 bytes or
//! chars) and the editor's char indices.

use std::ops::Range;

use ropey::Rope;
use serde_json::{Value, json};

/// How a position counts within a line; LSP's `PositionEncodingKind`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Encoding {
    Utf8,
    Utf16,
    Utf32,
}

impl Encoding {
    /// The encoding a server chose in its capabilities; UTF-16 when it
    /// chose none.
    pub fn chosen(name: Option<&str>) -> Self {
        match name {
            Some("utf-8") => Self::Utf8,
            Some("utf-32") => Self::Utf32,
            _ => Self::Utf16,
        }
    }
}

/// The LSP position of char `pos` of `text`.
pub fn to_lsp(text: &Rope, pos: usize, encoding: Encoding) -> Value {
    let (line, col) = line_col(text, pos);
    let slice = text.line(line);
    let character = match encoding {
        Encoding::Utf8 => slice.char_to_byte(col),
        Encoding::Utf16 => slice.char_to_utf16_cu(col),
        Encoding::Utf32 => col,
    };
    json!({"line": line, "character": character})
}

/// The char index of an LSP position, clamped to its line and the text.
pub fn from_lsp(text: &Rope, position: &Value, encoding: Encoding) -> Option<usize> {
    let line = position.get("line")?.as_u64()? as usize;
    let character = position.get("character")?.as_u64()? as usize;
    if line >= text.len_lines() {
        return Some(text.len_chars());
    }
    let slice = text.line(line);
    let len = vstui_core::columns::line_len(slice);
    let col = match encoding {
        Encoding::Utf8 => slice.byte_to_char(character.min(slice.char_to_byte(len))),
        Encoding::Utf16 => slice.utf16_cu_to_char(character.min(slice.char_to_utf16_cu(len))),
        Encoding::Utf32 => character.min(len),
    };
    Some(text.line_to_char(line) + col)
}

/// The char range of an LSP range; a reversed range is made empty.
pub fn range_from_lsp(text: &Rope, range: &Value, encoding: Encoding) -> Option<Range<usize>> {
    let start = from_lsp(text, range.get("start")?, encoding)?;
    let end = from_lsp(text, range.get("end")?, encoding)?;
    Some(start..end.max(start))
}

pub fn range_to_lsp(text: &Rope, range: Range<usize>, encoding: Encoding) -> Value {
    json!({"start": to_lsp(text, range.start, encoding), "end": to_lsp(text, range.end, encoding)})
}

/// The line of char `pos` and its char column.
pub fn line_col(text: &Rope, pos: usize) -> (usize, usize) {
    let pos = pos.min(text.len_chars());
    let line = text.char_to_line(pos);
    (line, pos - text.line_to_char(line))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pos(line: u64, character: u64) -> Value {
        json!({"line": line, "character": character})
    }

    #[test]
    fn utf16_counts_code_units() {
        // "a한😀b": 😀 is two UTF-16 units and one char.
        let text = Rope::from_str("x\na한😀b\n");
        let b = text.line_to_char(1) + 3;
        assert_eq!(to_lsp(&text, b, Encoding::Utf16), pos(1, 4));
        assert_eq!(from_lsp(&text, &pos(1, 4), Encoding::Utf16), Some(b));
        assert_eq!(to_lsp(&text, b, Encoding::Utf8), pos(1, 8));
        assert_eq!(from_lsp(&text, &pos(1, 8), Encoding::Utf8), Some(b));
        assert_eq!(to_lsp(&text, b, Encoding::Utf32), pos(1, 3));
        assert_eq!(from_lsp(&text, &pos(1, 3), Encoding::Utf32), Some(b));
    }

    #[test]
    fn positions_past_the_line_or_text_are_clamped() {
        let text = Rope::from_str("ab\ncd");
        assert_eq!(from_lsp(&text, &pos(0, 9), Encoding::Utf16), Some(2));
        assert_eq!(from_lsp(&text, &pos(7, 0), Encoding::Utf16), Some(5));
        assert_eq!(from_lsp(&text, &json!({"line": 0}), Encoding::Utf16), None);
    }

    #[test]
    fn the_end_of_the_text_is_a_position() {
        let text = Rope::from_str("ab\n");
        assert_eq!(to_lsp(&text, 3, Encoding::Utf16), pos(1, 0));
        assert_eq!(from_lsp(&text, &pos(1, 0), Encoding::Utf16), Some(3));
    }

    #[test]
    fn ranges_convert_both_ways() {
        let text = Rope::from_str("é = 1");
        let range = json!({"start": pos(0, 0), "end": pos(0, 1)});
        assert_eq!(range_from_lsp(&text, &range, Encoding::Utf16), Some(0..1));
        assert_eq!(range_to_lsp(&text, 0..1, Encoding::Utf8), json!({"start": pos(0, 0), "end": pos(0, 2)}));
    }

    #[test]
    fn encoding_names() {
        assert_eq!(Encoding::chosen(Some("utf-8")), Encoding::Utf8);
        assert_eq!(Encoding::chosen(Some("utf-32")), Encoding::Utf32);
        assert_eq!(Encoding::chosen(Some("utf-16")), Encoding::Utf16);
        assert_eq!(Encoding::chosen(None), Encoding::Utf16);
    }
}
