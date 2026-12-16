//! Transforms: a regex replaced by a format string, as in VS Code.

use regex::{Regex, RegexBuilder};

use super::parse::{FormatItem, GroupFormat, Transform};

/// A transform's regex, compiled once, when the snippet is read.
#[derive(Debug, Clone)]
pub struct Pattern(pub Regex);

impl PartialEq for Pattern {
    fn eq(&self, other: &Self) -> bool {
        self.0.as_str() == other.0.as_str()
    }
}

impl Eq for Pattern {}

/// The most memory a transform's regex may take, compiled and matching: a
/// short pattern can grow huge (`\w{200}` is thousands of states).
const REGEX_LIMIT: usize = 1 << 18;

/// The regex of a transform, with its JavaScript flags. One that is not
/// valid, or too big, is an error: its transform stays text, as VS Code
/// drops a transform whose regex is not valid.
/// Patterns are kept by their source, compiled or refused: a snippet file
/// may repeat one many times.
pub fn compile(regex: &str, options: &str) -> Option<Pattern> {
    let flags: String = options.chars().filter(|c| matches!(c, 'i' | 'm' | 's')).collect();
    let pattern = if flags.is_empty() { regex.to_string() } else { format!("(?{flags}){regex}") };
    COMPILED.with(|cache| {
        let mut cache = cache.borrow_mut();
        if let Some(known) = cache.get(&pattern) {
            return known.clone();
        }
        let compiled = RegexBuilder::new(&pattern).size_limit(REGEX_LIMIT).dfa_size_limit(REGEX_LIMIT).build().ok().map(Pattern);
        if cache.len() >= CACHED_PATTERNS {
            cache.clear();
        }
        cache.insert(pattern, compiled.clone());
        compiled
    })
}

/// How many patterns `compile` keeps.
const CACHED_PATTERNS: usize = 256;

thread_local! {
    static COMPILED: std::cell::RefCell<std::collections::HashMap<String, Option<Pattern>>> = Default::default();
}

/// `value` with the first match of the regex (every match with `g`)
/// replaced by the format, at most `limit` chars of it.
pub fn apply(transform: &Transform, value: &str, limit: usize) -> String {
    let mut out = Bounded { text: String::new(), len: 0, limit };
    let mut last = 0;
    for caps in transform.pattern.0.captures_iter(value) {
        let Some(found) = caps.get(0) else { continue };
        out.push(&value[last..found.start()]);
        expand(&transform.format, &caps, &mut out);
        last = found.end();
        if !transform.options.contains('g') || out.full() {
            break;
        }
    }
    out.push(&value[last..]);
    out.text
}

/// Text that stops growing at `limit` chars.
struct Bounded {
    text: String,
    len: usize,
    limit: usize,
}

impl Bounded {
    fn push(&mut self, text: &str) {
        let room = self.limit.saturating_sub(self.len);
        match text.char_indices().nth(room) {
            // All of it fits.
            None => {
                self.len += text.chars().count();
                self.text.push_str(text);
            }
            Some((cut, _)) => {
                self.text.push_str(&text[..cut]);
                self.len = self.limit;
            }
        }
    }

    fn full(&self) -> bool {
        self.len >= self.limit
    }
}

/// The format string for one match.
fn expand(format: &[FormatItem], caps: &regex::Captures, out: &mut Bounded) {
    for item in format {
        if out.full() {
            return;
        }
        match item {
            FormatItem::Text(text) => out.push(text),
            FormatItem::Group { index, format } => {
                let group = caps.get(*index).map_or("", |m| m.as_str());
                out.push(&group_text(group, format));
            }
        }
    }
}

fn group_text(group: &str, format: &GroupFormat) -> String {
    match format {
        GroupFormat::Plain => group.to_string(),
        GroupFormat::Upcase => group.to_uppercase(),
        GroupFormat::Downcase => group.to_lowercase(),
        GroupFormat::Capitalize => upper_first(group),
        GroupFormat::Camelcase => words(group).enumerate().map(|(i, w)| if i == 0 { lower_first(w) } else { upper_first(w) }).collect(),
        GroupFormat::Pascalcase => words(group).map(upper_first).collect(),
        GroupFormat::If(then) => if group.is_empty() { String::new() } else { then.clone() },
        GroupFormat::Else(other) => if group.is_empty() { other.clone() } else { group.to_string() },
        GroupFormat::IfElse(then, other) => if group.is_empty() { other.clone() } else { then.clone() },
    }
}

/// The runs of letters and digits, as VS Code's `/[a-z0-9]+/gi`.
fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty())
}

fn upper_first(word: &str) -> String {
    let mut chars = word.chars();
    chars.next().map_or_else(String::new, |c| c.to_uppercase().chain(chars).collect())
}

fn lower_first(word: &str) -> String {
    let mut chars = word.chars();
    chars.next().map_or_else(String::new, |c| c.to_lowercase().chain(chars).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::snippet::parse::{Node, parse};

    /// The transform of `${1/.../}` in `snippet`.
    fn transform(snippet: &str) -> Transform {
        match parse(snippet).into_iter().next() {
            Some(Node::Tabstop { transform: Some(t), .. }) => t,
            other => panic!("not a transform: {other:?}"),
        }
    }

    fn run(snippet: &str, value: &str) -> String {
        apply(&transform(snippet), value, usize::MAX)
    }

    #[test]
    fn groups_and_case_changes() {
        assert_eq!(run("${1/(.*)/${1:/upcase}/}", "foo bar"), "FOO BAR");
        assert_eq!(run("${1/(.*)/${1:/downcase}/}", "FOO"), "foo");
        assert_eq!(run("${1/(.*)/${1:/capitalize}/}", "foo bar"), "Foo bar");
        assert_eq!(run("${1/(.*)/${1:/camelcase}/}", "foo-bar_baz qux"), "fooBarBazQux");
        assert_eq!(run("${1/(.*)/${1:/pascalcase}/}", "foo-bar baz"), "FooBarBaz");
        assert_eq!(run("${1/(\\w+) (\\w+)/$2 $1/}", "hello world"), "world hello");
    }

    #[test]
    fn conditions() {
        assert_eq!(run("${1/(a)?(b)?/${1:+A}${2:-none}/}", "a"), "Anone");
        assert_eq!(run("${1/(a)?(b)?/${1:?yes:no}${2:other}/}", "b"), "nob");
    }

    #[test]
    fn only_the_first_match_without_g_and_the_rest_stays() {
        assert_eq!(run("${1/o/0/}", "foo boo"), "f0o boo");
        assert_eq!(run("${1/o/0/g}", "foo boo"), "f00 b00");
        assert_eq!(run("${1/O/0/gi}", "foo"), "f00");
        assert_eq!(run("${1/x/y/}", "abc"), "abc");
    }
}
