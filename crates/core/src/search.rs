//! Find in a buffer: literal or regex queries over the whole text.

use std::ops::Range;

use regex::{Regex, RegexBuilder};
use ropey::Rope;

/// Matches beyond this count are not found, so a query such as `e` stays
/// fast in a large file.
pub const MAX_MATCHES: usize = 10_000;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Query {
    pub text: String,
    pub regex: bool,
    pub case_sensitive: bool,
    pub whole_word: bool,
}

/// Chars of the line a preview keeps before a match far into its line.
pub const PREVIEW_BEFORE: usize = 24;
/// The longest preview, in chars.
pub const PREVIEW_MAX: usize = 200;

/// A match placed by line, for a list of results.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LineHit {
    /// 0-based line where the match starts.
    pub line: usize,
    /// Char columns of the match in its line. A match that goes on past
    /// the line ends at the line's end.
    pub start: usize,
    pub end: usize,
    /// The line around the match: without its line break and leading
    /// blanks, from [`PREVIEW_BEFORE`] chars before the match on, at most
    /// [`PREVIEW_MAX`] chars.
    pub preview: String,
    /// Char column of the line where `preview` starts.
    pub preview_start: usize,
}

/// What a find bar shows.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FindStatus {
    pub count: usize,
    /// 1-based index of the match that is the primary selection.
    pub current: Option<usize>,
    /// Why the query does not compile.
    pub error: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Matcher {
    regex: Regex,
    /// Replacements expand `$1` and `${name}` (regex queries only).
    expand: bool,
}

impl Matcher {
    /// Compiles a query. The error is one line, fit for a status display.
    pub fn new(query: &Query) -> Result<Self, String> {
        let pattern = if query.regex { query.text.clone() } else { regex::escape(&query.text) };
        let pattern = if query.whole_word { format!(r"\b(?:{pattern})\b") } else { pattern };
        let regex = RegexBuilder::new(&pattern)
            .multi_line(true)
            .case_insensitive(!query.case_sensitive)
            .build()
            .map_err(|e| short_error(&e.to_string()))?;
        Ok(Self { regex, expand: query.regex })
    }

    /// Char ranges of the non-empty matches, in order.
    pub fn find_all(&self, text: &Rope) -> Vec<Range<usize>> {
        let haystack = text.to_string();
        self.regex
            .find_iter(&haystack)
            .filter(|m| !m.is_empty())
            .take(MAX_MATCHES)
            .map(|m| text.byte_to_char(m.start())..text.byte_to_char(m.end()))
            .collect()
    }

    /// Every match with the text that replaces it.
    pub fn replacements(&self, text: &Rope, replacement: &str) -> Vec<(Range<usize>, String)> {
        let haystack = text.to_string();
        self.regex
            .captures_iter(&haystack)
            .filter_map(|caps| {
                let m = caps.get(0).filter(|m| !m.is_empty())?;
                let mut with = String::new();
                if self.expand {
                    caps.expand(replacement, &mut with);
                } else {
                    with.push_str(replacement);
                }
                Some((text.byte_to_char(m.start())..text.byte_to_char(m.end()), with))
            })
            .take(MAX_MATCHES)
            .collect()
    }

    /// The non-empty matches in `text`, at most `limit`, placed by line.
    pub fn line_hits(&self, text: &str, limit: usize) -> Vec<LineHit> {
        let mut lines = Lines::new(text);
        self.regex.find_iter(text).filter(|m| !m.is_empty()).take(limit).map(|m| lines.hit(m.start(), m.end())).collect()
    }

    /// `text` with every non-empty match replaced, and how many there were.
    /// The text between matches stays as it is.
    pub fn replace_str(&self, text: &str, replacement: &str) -> (String, usize) {
        let mut out = String::with_capacity(text.len());
        let mut last = 0;
        let mut count = 0;
        for caps in self.regex.captures_iter(text) {
            let Some(m) = caps.get(0).filter(|m| !m.is_empty()) else { continue };
            out.push_str(&text[last..m.start()]);
            if self.expand {
                caps.expand(replacement, &mut out);
            } else {
                out.push_str(replacement);
            }
            last = m.end();
            count += 1;
        }
        out.push_str(&text[last..]);
        (out, count)
    }
}

/// Walks a text forward and keeps the line and char column of the last
/// byte offset it reached, so placing every match costs one pass.
struct Lines<'a> {
    text: &'a str,
    line: usize,
    /// Byte range of the current line without its line break.
    start: usize,
    end: usize,
    /// Byte offset where the next line starts, if there is one.
    next: Option<usize>,
    /// Byte offset reached in the current line, and its char column.
    pos: usize,
    col: usize,
}

impl<'a> Lines<'a> {
    fn new(text: &'a str) -> Self {
        let (end, next) = line_bounds(text, 0);
        Self { text, line: 0, start: 0, end, next, pos: 0, col: 0 }
    }

    /// Moves forward to byte offset `at`, which is not before the last one.
    fn seek(&mut self, at: usize) {
        while let Some(next) = self.next.filter(|&n| at >= n) {
            (self.end, self.next) = line_bounds(self.text, next);
            self.line += 1;
            self.start = next;
            self.pos = next;
            self.col = 0;
        }
        self.col += self.text[self.pos..at].chars().count();
        self.pos = at;
    }

    /// Places the match at bytes `from..to`.
    fn hit(&mut self, from: usize, to: usize) -> LineHit {
        self.seek(from);
        let start = self.col;
        let end = start + self.text[from..to.min(self.end).max(from)].chars().count();
        let line = &self.text[self.start..self.end];
        let blanks = line.chars().take_while(|c| *c == ' ' || *c == '\t').count();
        let preview_start = start.saturating_sub(PREVIEW_BEFORE).max(blanks.min(start));
        let back = start - preview_start;
        let begin = match back {
            0 => from,
            _ => self.text[self.start..from].char_indices().rev().nth(back - 1).map_or(self.start, |(i, _)| self.start + i),
        };
        let preview = self.text[begin.min(self.end)..self.end].chars().take(PREVIEW_MAX).collect();
        LineHit { line: self.line, start, end, preview, preview_start }
    }
}

/// For the line starting at byte `start`: where it ends without its line
/// break (`\n`, or `\r\n`), and where the next line starts.
fn line_bounds(text: &str, start: usize) -> (usize, Option<usize>) {
    let (nl, next) = match text[start..].find('\n') {
        Some(i) => (start + i, Some(start + i + 1)),
        None => (text.len(), None),
    };
    let end = if nl > start && text.as_bytes()[nl - 1] == b'\r' { nl - 1 } else { nl };
    (end, next)
}

/// The last line of a regex error, such as `error: unclosed group`, without
/// the `error: ` prefix.
fn short_error(message: &str) -> String {
    let line = message.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or(message);
    line.trim().trim_start_matches("error: ").to_string()
}

#[cfg(test)]
// A list with one range is what these tests mean, not `0..3` as a list of numbers.
#[allow(clippy::single_range_in_vec_init)]
mod tests {
    use super::*;
    use ropey::Rope;

    fn query(text: &str) -> Query {
        Query { text: text.into(), ..Query::default() }
    }

    fn find(q: Query, text: &str) -> Vec<std::ops::Range<usize>> {
        Matcher::new(&q).unwrap().find_all(&Rope::from_str(text))
    }

    #[test]
    fn literal_ignores_case_by_default() {
        assert_eq!(find(query("abc"), "ABC abc"), [0..3, 4..7]);
    }

    #[test]
    fn literal_escapes_regex_chars() {
        assert_eq!(find(query("a.b"), "a.b axb"), [0..3]);
    }

    #[test]
    fn case_sensitive_flag() {
        assert_eq!(find(Query { case_sensitive: true, ..query("abc") }, "ABC abc"), [4..7]);
    }

    #[test]
    fn whole_word() {
        assert_eq!(find(Query { whole_word: true, ..query("is") }, "this is"), [5..7]);
    }

    #[test]
    fn regex_caret_is_per_line() {
        assert_eq!(find(Query { regex: true, ..query("^b") }, "a\nb"), [2..3]);
    }

    #[test]
    fn zero_length_matches_are_skipped() {
        assert!(find(Query { regex: true, ..query("^") }, "a\nb").is_empty());
        assert_eq!(find(Query { regex: true, ..query("a*") }, "baa"), [1..3]);
    }

    #[test]
    fn empty_query_matches_nothing() {
        assert!(find(query(""), "abc").is_empty());
    }

    #[test]
    fn invalid_regex_is_an_error() {
        let err = Matcher::new(&Query { regex: true, ..query("(") }).unwrap_err();
        assert!(err.contains("unclosed group"), "{err}");
        assert!(!err.contains('\n'), "{err}");
    }

    #[test]
    fn ranges_are_chars_not_bytes() {
        assert_eq!(find(query("abc"), "한글 abc"), [3..6]);
    }

    #[test]
    fn regex_replacement_expands_groups() {
        let m = Matcher::new(&Query { regex: true, ..query(r"(\w+)@") }).unwrap();
        let got = m.replacements(&Rope::from_str("me@x you@y"), "$1#");
        assert_eq!(got, [(0..3, "me#".to_string()), (5..9, "you#".to_string())]);
    }

    #[test]
    fn literal_replacement_is_not_expanded() {
        let m = Matcher::new(&query("a")).unwrap();
        assert_eq!(m.replacements(&Rope::from_str("a"), "$1"), [(0..1, "$1".to_string())]);
    }

    fn hits(q: Query, text: &str) -> Vec<LineHit> {
        Matcher::new(&q).unwrap().line_hits(text, usize::MAX)
    }

    #[test]
    fn line_hits_report_line_and_columns() {
        let got = hits(query("x"), "ab\nlet x = 1;");
        assert_eq!(got, [LineHit { line: 1, start: 4, end: 5, preview: "let x = 1;".into(), preview_start: 0 }]);
    }

    #[test]
    fn line_hits_one_per_match() {
        let got = hits(query("a"), "a a");
        assert_eq!(got.iter().map(|h| (h.line, h.start)).collect::<Vec<_>>(), [(0, 0), (0, 2)]);
    }

    #[test]
    fn line_hits_count_chars() {
        let got = hits(query("abc"), "한글 abc");
        assert_eq!((got[0].start, got[0].end), (3, 6));
        assert_eq!(got[0].preview, "한글 abc");
    }

    #[test]
    fn line_hits_trim_leading_blanks() {
        let got = hits(query("x"), "    let x");
        assert_eq!((got[0].preview.as_str(), got[0].preview_start), ("let x", 4));
        assert_eq!((got[0].start, got[0].end), (8, 9));
    }

    #[test]
    fn line_hits_start_before_long_prefix() {
        let line = format!("{}xyz", "a".repeat(100));
        let got = hits(query("xyz"), &line);
        assert_eq!(got[0].preview_start, 100 - PREVIEW_BEFORE);
        assert_eq!(got[0].preview, format!("{}xyz", "a".repeat(PREVIEW_BEFORE)));
    }

    #[test]
    fn line_hits_cap_preview() {
        let line = format!("x{}", "b".repeat(499));
        let got = hits(query("x"), &line);
        assert_eq!(got[0].preview.chars().count(), PREVIEW_MAX);
    }

    #[test]
    fn line_hits_drop_carriage_return() {
        let text = "a\r\nb\r\n";
        let a = hits(query("a"), text);
        assert_eq!((a[0].line, a[0].preview.as_str()), (0, "a"));
        let b = hits(query("b"), text);
        assert_eq!((b[0].line, b[0].preview.as_str()), (1, "b"));
    }

    #[test]
    fn line_hits_multiline_match_ends_at_line_end() {
        let got = hits(Query { regex: true, ..query("a\\nb") }, "xa\nb");
        assert_eq!(got.iter().map(|h| (h.line, h.start, h.end)).collect::<Vec<_>>(), [(0, 1, 2)]);
    }

    #[test]
    fn line_hits_respect_limit() {
        let m = Matcher::new(&query("a")).unwrap();
        assert_eq!(m.line_hits("a\na\na", 2).len(), 2);
    }

    #[test]
    fn replace_str_counts_and_expands() {
        let m = Matcher::new(&Query { regex: true, ..query(r"(\w)=") }).unwrap();
        assert_eq!(m.replace_str("a=1 b=2", "$1:"), ("a:1 b:2".to_string(), 2));
    }

    #[test]
    fn replace_str_literal_does_not_expand() {
        let m = Matcher::new(&query("a")).unwrap();
        assert_eq!(m.replace_str("xa\r\n", "$1"), ("x$1\r\n".to_string(), 1));
    }

    #[test]
    fn replace_str_skips_empty_matches() {
        let m = Matcher::new(&Query { regex: true, ..query("a*") }).unwrap();
        assert_eq!(m.replace_str("baa", "-"), ("b-".to_string(), 1));
    }
}
