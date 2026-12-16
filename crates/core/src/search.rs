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
}
