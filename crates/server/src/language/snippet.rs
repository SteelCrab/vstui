//! The plain text of an LSP snippet (`${1:name}`), as the completion list
//! shows it. Inserting one starts snippet mode (`Document::insert_snippet`).

use vstui_core::snippet::{Layout, Resolver, expand_limited, parse};

/// The most chars of a snippet's plain text: the completion list shows no
/// more, and a hostile snippet costs no more.
pub const PREVIEW_CHARS: usize = 10_000;

/// No variable has a value: a variable shows its default text.
struct NoValues;

impl Resolver for NoValues {
    fn variable(&self, _name: &str) -> Option<Option<String>> {
        Some(None)
    }
}

/// The text a snippet inserts with its tab stops and placeholders left as
/// their default text, choices as their first option and variables empty.
pub fn plain(snippet: &str) -> String {
    expand_limited(&parse(snippet), &NoValues, &Layout::default(), PREVIEW_CHARS).text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tab_stops_and_placeholders() {
        assert_eq!(plain("foo($1)$0"), "foo()");
        assert_eq!(plain("fn ${1:name}(${2:arg: ${3:T}}) {\n\t$0\n}"), "fn name(arg: T) {\n\t\n}");
        assert_eq!(plain("${1|one,two|}"), "one");
        assert_eq!(plain("$TM_FILENAME${VAR:x}"), "x");
    }

    #[test]
    fn escapes_and_lone_dollars() {
        assert_eq!(plain(r"a\$b \} \\ $"), r"a$b } \ $");
        assert_eq!(plain("${1:a\\}b}"), "a}b");
        assert_eq!(plain("cost: 5$"), "cost: 5$");
    }
}
