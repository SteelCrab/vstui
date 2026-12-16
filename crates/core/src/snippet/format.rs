//! Transforms: a regex replaced by a format string, as in VS Code.

use regex::Regex;

use super::parse::{FormatItem, GroupFormat, Transform};

/// The regex of a transform, with its JavaScript flags.
pub fn compile(transform: &Transform) -> Result<Regex, regex::Error> {
    let flags: String = transform.options.chars().filter(|c| matches!(c, 'i' | 'm' | 's')).collect();
    let pattern = if flags.is_empty() { transform.regex.clone() } else { format!("(?{flags}){}", transform.regex) };
    Regex::new(&pattern)
}

/// `value` with the first match of the regex (every match with `g`)
/// replaced by the format. A regex that does not compile changes nothing.
pub fn apply(transform: &Transform, value: &str) -> String {
    let Ok(regex) = compile(transform) else { return value.to_string() };
    let limit = if transform.options.contains('g') { 0 } else { 1 };
    regex.replacen(value, limit, |caps: &regex::Captures| expand(&transform.format, caps)).into_owned()
}

/// The format string for one match.
fn expand(format: &[FormatItem], caps: &regex::Captures) -> String {
    let mut out = String::new();
    for item in format {
        match item {
            FormatItem::Text(text) => out.push_str(text),
            FormatItem::Group { index, format } => {
                let group = caps.get(*index).map_or("", |m| m.as_str());
                out.push_str(&group_text(group, format));
            }
        }
    }
    out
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
        apply(&transform(snippet), value)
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
