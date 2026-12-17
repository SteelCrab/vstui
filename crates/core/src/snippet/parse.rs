//! The snippet grammar of VS Code (a TextMate grammar):
//!
//! ```text
//! any         ::= tabstop | placeholder | choice | variable | text
//! tabstop     ::= '$' int | '${' int '}' | '${' int transform '}'
//! placeholder ::= '${' int ':' any '}'
//! choice      ::= '${' int '|' text (',' text)* '|}'
//! variable    ::= '$' var | '${' var '}' | '${' var ':' any '}' | '${' var transform '}'
//! transform   ::= '/' regex '/' (format | text)+ '/' options
//! ```
//!
//! What does not parse is text, as in VS Code.

/// A part of a snippet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Node {
    Text(String),
    /// `$1`, `${1}`, or `${1/regex/format/options}` (a mirror of tab stop 1
    /// that shows its text transformed).
    Tabstop { index: u32, transform: Option<Transform> },
    /// `${1:default}`; the default may hold more tab stops.
    Placeholder { index: u32, children: Vec<Node> },
    /// `${1|one,two|}`.
    Choice { index: u32, options: Vec<String> },
    /// `$NAME`, `${NAME}`, `${NAME:default}` or `${NAME/regex/format/options}`.
    Variable { name: String, children: Option<Vec<Node>>, transform: Option<Transform> },
}

/// `/regex/format/options`: replaces what `regex` matches in a value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Transform {
    pub regex: String,
    /// `regex` compiled, with the flags of `options`.
    pub pattern: super::format::Pattern,
    pub format: Vec<FormatItem>,
    /// JavaScript flags: `g` replaces every match, `i`, `m` and `s` as usual.
    pub options: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FormatItem {
    Text(String),
    /// A capture group of the match, maybe changed.
    Group { index: usize, format: GroupFormat },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GroupFormat {
    Plain,
    Upcase,
    Downcase,
    Capitalize,
    Camelcase,
    Pascalcase,
    /// `${1:+text}`: the text when the group matched.
    If(String),
    /// `${1:-text}` or `${1:text}`: the group, else the text.
    Else(String),
    /// `${1:?if:else}`.
    IfElse(String, String),
}

/// Placeholders nested deeper than this are text: no input can make the
/// parser, or what walks its tree, run out of stack.
pub const MAX_DEPTH: usize = 100;

/// Parses a snippet. It never fails: what is not snippet syntax is text.
pub fn parse(snippet: &str) -> Vec<Node> {
    let mut p = Parser { chars: snippet.chars().collect(), pos: 0, depth: 0, choice_fails_from: usize::MAX, transform_fails_from: usize::MAX };
    let mut out = Vec::new();
    while !p.eof() {
        p.any(&mut out);
    }
    out
}

struct Parser {
    chars: Vec<char>,
    pos: usize,
    /// Placeholders open around `pos`.
    depth: usize,
    /// A choice, or a transform, that starts here or later has no end: one
    /// that ran to the end of the text tells it, so the next one does not
    /// read to the end again (which would make the parse quadratic).
    choice_fails_from: usize,
    transform_fails_from: usize,
}

/// Adds text to `out`, joined to text before it.
pub(crate) fn push_text(out: &mut Vec<Node>, text: &str) {
    match out.last_mut() {
        Some(Node::Text(last)) => last.push_str(text),
        _ => out.push(Node::Text(text.into())),
    }
}

impl Parser {
    fn eof(&self) -> bool {
        self.pos >= self.chars.len()
    }

    fn peek(&self) -> Option<char> {
        self.chars.get(self.pos).copied()
    }

    fn accept(&mut self, c: char) -> bool {
        let ok = self.peek() == Some(c);
        if ok {
            self.pos += 1;
        }
        ok
    }

    /// Reads one element into `out`. A `}` is text here; inside a
    /// placeholder the caller looks for it first.
    fn any(&mut self, out: &mut Vec<Node>) {
        let c = self.chars[self.pos];
        if c == '\\' && matches!(self.chars.get(self.pos + 1), Some('$' | '}' | '\\')) {
            push_text(out, &self.chars[self.pos + 1].to_string());
            self.pos += 2;
            return;
        }
        if c == '$' && self.dollar(out) {
            return;
        }
        push_text(out, &c.to_string());
        self.pos += 1;
    }

    /// A tab stop number; none (and nothing read) without digits, or when
    /// they do not fit, so `$99999999999abc` stays text.
    fn int(&mut self) -> Option<u32> {
        let start = self.pos;
        while self.peek().is_some_and(|c| c.is_ascii_digit()) {
            self.pos += 1;
        }
        let digits: String = self.chars[start..self.pos].iter().collect();
        let n = digits.parse().ok();
        if n.is_none() {
            self.pos = start;
        }
        n
    }

    fn name(&mut self) -> Option<String> {
        if !self.peek().is_some_and(|c| c == '_' || c.is_ascii_alphabetic()) {
            return None;
        }
        let start = self.pos;
        while self.peek().is_some_and(|c| c == '_' || c.is_ascii_alphanumeric()) {
            self.pos += 1;
        }
        Some(self.chars[start..self.pos].iter().collect())
    }

    /// A tab stop, placeholder, choice or variable at a `$`; false (and
    /// nothing read) when there is none.
    fn dollar(&mut self, out: &mut Vec<Node>) -> bool {
        let start = self.pos;
        self.pos += 1;
        if let Some(index) = self.int() {
            out.push(Node::Tabstop { index, transform: None });
            return true;
        }
        if let Some(name) = self.name() {
            out.push(Node::Variable { name, children: None, transform: None });
            return true;
        }
        let parsed = self.accept('{') && self.braced(out, start);
        if !parsed {
            self.pos = start;
        }
        parsed
    }

    /// What follows `${`.
    fn braced(&mut self, out: &mut Vec<Node>, start: usize) -> bool {
        if let Some(index) = self.int() {
            if self.accept('}') {
                out.push(Node::Tabstop { index, transform: None });
                return true;
            }
            if self.accept(':') {
                if self.depth >= MAX_DEPTH {
                    return false;
                }
                let children = self.children(out, start);
                if let Some(children) = children {
                    out.push(Node::Placeholder { index, children });
                }
                return true;
            }
            if self.accept('|') {
                return match self.choice() {
                    Some(options) => {
                        out.push(Node::Choice { index, options });
                        true
                    }
                    None => false,
                };
            }
            if self.accept('/') {
                return match self.transform() {
                    Some(transform) => {
                        out.push(Node::Tabstop { index, transform: Some(transform) });
                        true
                    }
                    None => false,
                };
            }
            return false;
        }
        let Some(name) = self.name() else { return false };
        if self.accept('}') {
            out.push(Node::Variable { name, children: None, transform: None });
            return true;
        }
        if self.accept(':') {
            if self.depth >= MAX_DEPTH {
                return false;
            }
            if let Some(children) = self.children(out, start) {
                out.push(Node::Variable { name, children: Some(children), transform: None });
            }
            return true;
        }
        if self.accept('/') {
            return match self.transform() {
                Some(transform) => {
                    out.push(Node::Variable { name, children: None, transform: Some(transform) });
                    true
                }
                None => false,
            };
        }
        false
    }

    /// A default up to its `}`. Without one, its opening (`${1:`) becomes
    /// text and its children go to `out`, as VS Code does; then `None`.
    fn children(&mut self, out: &mut Vec<Node>, start: usize) -> Option<Vec<Node>> {
        let opening: String = self.chars[start..self.pos].iter().collect();
        let mut children = Vec::new();
        self.depth += 1;
        while !self.eof() {
            if self.accept('}') {
                self.depth -= 1;
                return Some(children);
            }
            self.any(&mut children);
        }
        self.depth -= 1;
        out.push(Node::Text(opening));
        out.extend(children);
        None
    }

    /// The options of a choice, after `${1|`, through `|}`.
    fn choice(&mut self) -> Option<Vec<String>> {
        let start = self.pos;
        if start >= self.choice_fails_from {
            return None;
        }
        let options = self.choice_options();
        if options.is_none() {
            self.choice_fails_from = start;
        }
        options
    }

    fn choice_options(&mut self) -> Option<Vec<String>> {
        let mut options = Vec::new();
        let mut option = String::new();
        loop {
            match self.peek()? {
                '\\' if matches!(self.chars.get(self.pos + 1), Some(',' | '|' | '\\')) => {
                    option.push(self.chars[self.pos + 1]);
                    self.pos += 2;
                }
                ',' => {
                    options.push(std::mem::take(&mut option));
                    self.pos += 1;
                }
                '|' if self.chars.get(self.pos + 1) == Some(&'}') => {
                    options.push(option);
                    self.pos += 2;
                    return Some(options);
                }
                c => {
                    option.push(c);
                    self.pos += 1;
                }
            }
        }
    }

    /// A transform after its first `/`, through the closing `}`; its regex
    /// must compile.
    fn transform(&mut self) -> Option<Transform> {
        let start = self.pos;
        if start >= self.transform_fails_from {
            return None;
        }
        let transform = self.transform_parts();
        if transform.is_none() && self.eof() {
            self.transform_fails_from = start;
        }
        transform
    }

    fn transform_parts(&mut self) -> Option<Transform> {
        let mut regex = String::new();
        loop {
            match self.peek()? {
                '/' => break,
                '\\' if self.chars.get(self.pos + 1) == Some(&'/') => {
                    regex.push('/');
                    self.pos += 2;
                }
                '\\' if self.pos + 1 < self.chars.len() => {
                    regex.push('\\');
                    regex.push(self.chars[self.pos + 1]);
                    self.pos += 2;
                }
                c => {
                    regex.push(c);
                    self.pos += 1;
                }
            }
        }
        self.pos += 1;
        let mut format = Vec::new();
        loop {
            match self.peek()? {
                '/' => break,
                '\\' => {
                    let escaped = matches!(self.chars.get(self.pos + 1), Some('/'));
                    push_format_text(&mut format, if escaped { "/" } else { "\\" });
                    self.pos += if escaped { 2 } else { 1 };
                }
                '$' => match self.format_group() {
                    Some(item) => format.push(item),
                    None => {
                        push_format_text(&mut format, "$");
                        self.pos += 1;
                    }
                },
                c => {
                    push_format_text(&mut format, &c.to_string());
                    self.pos += 1;
                }
            }
        }
        self.pos += 1;
        let mut options = String::new();
        loop {
            match self.peek()? {
                '}' => break,
                c => {
                    options.push(c);
                    self.pos += 1;
                }
            }
        }
        self.pos += 1;
        let pattern = crate::snippet::format::compile(&regex, &options)?;
        Some(Transform { regex, pattern, format, options })
    }

    /// `$1`, `${1}`, `${1:/upcase}`, `${1:+if}`, `${1:?if:else}`,
    /// `${1:-else}` or `${1:else}` at a `$`; nothing read when none.
    fn format_group(&mut self) -> Option<FormatItem> {
        let start = self.pos;
        self.pos += 1;
        let item = self.format_group_after_dollar();
        if item.is_none() {
            self.pos = start;
        }
        item
    }

    fn format_group_after_dollar(&mut self) -> Option<FormatItem> {
        if let Some(index) = self.int() {
            return Some(FormatItem::Group { index: index as usize, format: GroupFormat::Plain });
        }
        if !self.accept('{') {
            return None;
        }
        let index = self.int()? as usize;
        let group = |format| Some(FormatItem::Group { index, format });
        if self.accept('}') {
            return group(GroupFormat::Plain);
        }
        if !self.accept(':') {
            return None;
        }
        if self.accept('/') {
            let word = self.name()?;
            if !self.accept('}') {
                return None;
            }
            let format = match word.as_str() {
                "upcase" => GroupFormat::Upcase,
                "downcase" => GroupFormat::Downcase,
                "capitalize" => GroupFormat::Capitalize,
                "camelcase" => GroupFormat::Camelcase,
                "pascalcase" => GroupFormat::Pascalcase,
                _ => return None,
            };
            return group(format);
        }
        if self.accept('+') {
            return group(GroupFormat::If(self.until('}')?));
        }
        if self.accept('?') {
            let then = self.until(':')?;
            return group(GroupFormat::IfElse(then, self.until('}')?));
        }
        self.accept('-');
        group(GroupFormat::Else(self.until('}')?))
    }

    /// Text up to `end` (read past it); `\$`, `\}` and `\\` are escapes.
    fn until(&mut self, end: char) -> Option<String> {
        let mut text = String::new();
        loop {
            match self.peek()? {
                c if c == end => {
                    self.pos += 1;
                    return Some(text);
                }
                '\\' if matches!(self.chars.get(self.pos + 1), Some('$' | '}' | '\\')) => {
                    text.push(self.chars[self.pos + 1]);
                    self.pos += 2;
                }
                c => {
                    text.push(c);
                    self.pos += 1;
                }
            }
        }
    }
}

fn push_format_text(format: &mut Vec<FormatItem>, text: &str) {
    match format.last_mut() {
        Some(FormatItem::Text(last)) => last.push_str(text),
        _ => format.push(FormatItem::Text(text.into())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(s: &str) -> Node {
        Node::Text(s.into())
    }

    fn stop(index: u32) -> Node {
        Node::Tabstop { index, transform: None }
    }

    fn placeholder(index: u32, children: Vec<Node>) -> Node {
        Node::Placeholder { index, children }
    }

    fn variable(name: &str, children: Option<Vec<Node>>) -> Node {
        Node::Variable { name: name.into(), children, transform: None }
    }

    #[test]
    fn plain_text_and_lone_dollars() {
        assert_eq!(parse("farboo"), [text("farboo")]);
        assert_eq!(parse("$"), [text("$")]);
        assert_eq!(parse("cost: 5$"), [text("cost: 5$")]);
        assert_eq!(parse("{{dd}}"), [text("{{dd}}")]);
        assert_eq!(parse(""), []);
    }

    #[test]
    fn escapes() {
        assert_eq!(parse(r"\$1"), [text("$1")]);
        assert_eq!(parse(r"a\}b"), [text("a}b")]);
        assert_eq!(parse(r"\\"), [text(r"\")]);
        // A backslash before anything else is itself.
        assert_eq!(parse(r"\abc \{"), [text(r"\abc \{")]);
        assert_eq!(parse(r"I need \\\$"), [text(r"I need \$")]);
    }

    #[test]
    fn tab_stops() {
        assert_eq!(parse("foo($1)$0"), [text("foo("), stop(1), text(")"), stop(0)]);
        assert_eq!(parse("${12}x"), [stop(12), text("x")]);
    }

    #[test]
    fn placeholders_nest() {
        assert_eq!(
            parse("fn ${1:name}(${2:arg: ${3:T}})"),
            [
                text("fn "),
                placeholder(1, vec![text("name")]),
                text("("),
                placeholder(2, vec![text("arg: "), placeholder(3, vec![text("T")])]),
                text(")"),
            ]
        );
        assert_eq!(parse(r"${1:a\}b}"), [placeholder(1, vec![text("a}b")])]);
        assert_eq!(parse("${1:}"), [placeholder(1, vec![])]);
    }

    #[test]
    fn a_closing_brace_outside_a_placeholder_is_text() {
        assert_eq!(parse("foo${1:bar}}"), [text("foo"), placeholder(1, vec![text("bar")]), text("}")]);
    }

    #[test]
    fn choices() {
        let one_two = Node::Choice { index: 1, options: vec!["one".into(), "two, too".into(), "|".into()] };
        assert_eq!(parse(r"${1|one,two\, too,\||}"), [one_two]);
        // Not closed with `|}`: text.
        assert_eq!(parse("${1|one,two}"), [text("${1|one,two}")]);
    }

    #[test]
    fn variables() {
        assert_eq!(parse("$TM_FILENAME"), [variable("TM_FILENAME", None)]);
        assert_eq!(parse("${foo}x"), [variable("foo", None), text("x")]);
        assert_eq!(parse("${foo:bar $1}"), [variable("foo", Some(vec![text("bar "), stop(1)]))]);
        assert_eq!(parse("$1a"), [stop(1), text("a")]);
        assert_eq!(parse("$_x9-"), [variable("_x9", None), text("-")]);
    }

    #[test]
    fn transforms() {
        let parsed = parse(r"${TM_FILENAME/(.*)\.(.+)$/${1:/upcase}-$2${3:+yes}${4:-no}${5:?a:b}${6:else}\//gi}");
        let Node::Variable { name, children: None, transform: Some(t) } = &parsed[0] else { panic!("{parsed:?}") };
        assert_eq!(name, "TM_FILENAME");
        assert_eq!(t.regex, r"(.*)\.(.+)$");
        assert_eq!(t.options, "gi");
        assert_eq!(
            t.format,
            [
                FormatItem::Group { index: 1, format: GroupFormat::Upcase },
                FormatItem::Text("-".into()),
                FormatItem::Group { index: 2, format: GroupFormat::Plain },
                FormatItem::Group { index: 3, format: GroupFormat::If("yes".into()) },
                FormatItem::Group { index: 4, format: GroupFormat::Else("no".into()) },
                FormatItem::Group { index: 5, format: GroupFormat::IfElse("a".into(), "b".into()) },
                FormatItem::Group { index: 6, format: GroupFormat::Else("else".into()) },
                FormatItem::Text("/".into()),
            ]
        );
        let parsed = parse("${1/a/b/}");
        assert!(matches!(&parsed[0], Node::Tabstop { index: 1, transform: Some(t) } if t.regex == "a" && t.options.is_empty()));
    }

    #[test]
    fn a_bad_regex_or_an_open_transform_is_text() {
        assert_eq!(parse("${1/(/x/}"), [text("${1/(/x/}")]);
        assert_eq!(parse("${foo/a/b}"), [text("${foo/a/b}")]);
    }

    #[test]
    fn an_open_placeholder_keeps_its_children_as_vs_code_does() {
        assert_eq!(parse("${1:foo"), [text("${1:"), text("foo")]);
        assert_eq!(parse("${1:a ${2:b}"), [text("${1:"), text("a "), placeholder(2, vec![text("b")])]);
        assert_eq!(parse("${"), [text("${")]);
        assert_eq!(parse("${1"), [text("${1")]);
    }
}
