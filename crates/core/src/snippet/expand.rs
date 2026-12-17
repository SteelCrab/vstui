//! Turns a parsed snippet into the text to insert and where its tab stops
//! are in it.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;

use super::format;
use super::parse::push_text;
use super::parse::{Node, Transform};

/// The most chars a snippet expands to; text past it is left out.
pub const MAX_TEXT: usize = 1_000_000;

/// The values of snippet variables.
pub trait Resolver {
    /// `None` for a name that is no variable; `Some(None)` for a variable
    /// without a value here (no selection, say).
    fn variable(&self, name: &str) -> Option<Option<String>>;
}

/// Where the snippet goes: the indent of its line, and the text a tab at
/// the start of a line becomes (`None` keeps tabs).
#[derive(Debug, Clone, Default)]
pub struct Layout {
    pub indent: String,
    pub tab: Option<String>,
    /// The text before the snippet on its line is blank.
    pub line_start: bool,
}

/// The text of a snippet and its tab stops, in chars of the text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Expanded {
    pub text: String,
    /// In the order Tab visits them: 1, 2, …, then 0.
    pub stops: Vec<Stop>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stop {
    pub index: u32,
    pub occurrences: Vec<Occurrence>,
    pub choices: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Occurrence {
    pub range: Range<usize>,
    /// A transformed mirror: its text follows the stop's text when the
    /// stop is left; it gets no cursor.
    pub transform: Option<Transform>,
}

/// Expands a snippet: variables take their values, mirrors the text of
/// their placeholder, every line the indent; a final stop is added at the
/// end when there is none.
pub fn expand(nodes: &[Node], vars: &dyn Resolver, layout: &Layout) -> Expanded {
    expand_limited(nodes, vars, layout, MAX_TEXT)
}

/// `expand` with at most `limit` chars of text.
pub fn expand_limited(nodes: &[Node], vars: &dyn Resolver, layout: &Layout, limit: usize) -> Expanded {
    let limit = limit.min(MAX_TEXT);
    let mut next = max_index(nodes).checked_add(1);
    let nodes = resolve(nodes, vars, &mut next);
    let mut defs = HashMap::new();
    definitions(&nodes, &mut defs);
    let texts = Texts::new(&defs, limit);
    let mut r = Render { out: String::new(), len: 0, limit, line_start: layout.line_start, layout, stops: BTreeMap::new(), texts, defined: HashSet::new() };
    r.nodes(&nodes, true);
    let end = r.len;
    let mut stops = r.stops;
    stops.entry(0).or_insert_with(|| Stop { index: 0, occurrences: vec![Occurrence { range: end..end, transform: None }], choices: None });
    let fin = stops.remove(&0);
    let stops = stops.into_values().chain(fin).collect();
    Expanded { text: r.out, stops }
}

fn max_index(nodes: &[Node]) -> u32 {
    nodes
        .iter()
        .map(|n| match n {
            Node::Tabstop { index, .. } | Node::Choice { index, .. } => *index,
            Node::Placeholder { index, children } => (*index).max(max_index(children)),
            Node::Variable { children: Some(children), .. } => max_index(children),
            _ => 0,
        })
        .max()
        .unwrap_or(0)
}

/// The nodes with variables replaced by their text, their default, or (for
/// unknown names) a placeholder of the name.
/// `next` is the free stop index; none when the snippet used the last one,
/// and then an unknown name stays text.
fn resolve(nodes: &[Node], vars: &dyn Resolver, next: &mut Option<u32>) -> Vec<Node> {
    let mut out = Vec::new();
    for node in nodes {
        match node {
            Node::Variable { name, children, transform } => match vars.variable(name) {
                None => match *next {
                    Some(index) => {
                        out.push(Node::Placeholder { index, children: vec![Node::Text(name.clone())] });
                        *next = index.checked_add(1);
                    }
                    None => push_text(&mut out, name),
                },
                Some(value) => {
                    let value = value.filter(|v| !v.is_empty());
                    match (value, transform, children) {
                        (value, Some(t), _) => out.push(Node::Text(format::apply(t, &value.unwrap_or_default(), MAX_TEXT))),
                        (Some(value), None, _) => out.push(Node::Text(value)),
                        (None, None, Some(children)) => out.extend(resolve(children, vars, next)),
                        (None, None, None) => {}
                    }
                }
            },
            Node::Placeholder { index, children } => out.push(Node::Placeholder { index: *index, children: resolve(children, vars, next) }),
            other => out.push(other.clone()),
        }
    }
    out
}

/// What gives a tab stop its text: its first placeholder or choice.
enum Def<'a> {
    Children(&'a [Node]),
    Choice(&'a [String]),
}

fn definitions<'a>(nodes: &'a [Node], defs: &mut HashMap<u32, Def<'a>>) {
    for node in nodes {
        match node {
            Node::Placeholder { index, children } => {
                defs.entry(*index).or_insert(Def::Children(children));
                definitions(children, defs);
            }
            Node::Choice { index, options } => {
                defs.entry(*index).or_insert(Def::Choice(options));
            }
            _ => {}
        }
    }
}

struct Render<'a> {
    out: String,
    /// Chars in `out`, at most `limit`.
    len: usize,
    limit: usize,
    /// Only blanks since the last line break.
    line_start: bool,
    layout: &'a Layout,
    stops: BTreeMap<u32, Stop>,
    texts: Texts<'a>,
    /// Stops whose placeholder was drawn with its own tab stops.
    defined: HashSet<u32>,
}

impl Render<'_> {
    /// Adds text, up to `limit` chars in all.
    fn text(&mut self, text: &str) {
        for c in text.chars() {
            if self.len >= self.limit {
                return;
            }
            match c {
                '\n' => {
                    self.out.push('\n');
                    self.out.push_str(&self.layout.indent);
                    self.len += 1 + self.layout.indent.chars().count();
                    self.line_start = true;
                }
                '\t' if self.line_start && self.layout.tab.is_some() => {
                    let tab = self.layout.tab.as_deref().unwrap_or("\t");
                    self.out.push_str(tab);
                    self.len += tab.chars().count();
                }
                c => {
                    self.line_start &= c == ' ' || c == '\t';
                    self.out.push(c);
                    self.len += 1;
                }
            }
        }
    }

    /// Draws `nodes`; with `record`, their tab stops count.
    fn nodes(&mut self, nodes: &[Node], record: bool) {
        for node in nodes {
            let start = self.len;
            let (index, transform, choices) = match node {
                Node::Text(text) => {
                    self.text(text);
                    continue;
                }
                Node::Variable { .. } => continue,
                Node::Tabstop { index, transform: None } => {
                    self.definition(*index);
                    (*index, None, None)
                }
                Node::Tabstop { index, transform: Some(t) } => {
                    // Past the limit nothing more is drawn: nothing is worked out.
                    if self.len < self.limit {
                        let value = self.texts.stop(*index, 0);
                        self.text(&format::apply(t, &value, self.limit - self.len));
                    }
                    (*index, Some(t.clone()), None)
                }
                // A placeholder on a cycle of mirrors is empty, as in VS Code.
                Node::Placeholder { index, .. } if self.texts.cyclic.contains(index) => (*index, None, None),
                Node::Placeholder { index, children } => {
                    if record && self.defined.insert(*index) {
                        self.nodes(children, true);
                    } else {
                        self.definition(*index);
                    }
                    (*index, None, None)
                }
                Node::Choice { index, options } => {
                    self.definition(*index);
                    (*index, None, Some(options.clone()))
                }
            };
            if record {
                let stop = self.stops.entry(index).or_insert_with(|| Stop { index, occurrences: Vec::new(), choices: None });
                stop.occurrences.push(Occurrence { range: start..self.len, transform });
                if stop.choices.is_none() {
                    stop.choices = choices;
                }
            }
        }
    }

    /// The text of stop `index`, drawn as a mirror.
    fn definition(&mut self, index: u32) {
        if self.len >= self.limit {
            return;
        }
        let text = self.texts.stop(index, 0);
        self.text(&text);
    }
}

/// Mirrors more stops deep than this show nothing: a chain of stops that
/// mirror the next cannot run out of stack.
const MAX_MIRROR_DEPTH: usize = 64;

/// The text each tab stop shows, worked out once.
struct Texts<'a> {
    defs: &'a HashMap<u32, Def<'a>>,
    /// The most chars of a stop's text.
    limit: usize,
    done: HashMap<u32, String>,
    /// The stops being worked out, in order.
    busy: Vec<u32>,
    /// Stops whose placeholder mirrors itself, maybe through others: they
    /// are empty, as in VS Code.
    cyclic: HashSet<u32>,
}

impl<'a> Texts<'a> {
    /// Finds the cycles first, then works out the texts with the stops on
    /// them empty.
    fn new(defs: &'a HashMap<u32, Def<'a>>, limit: usize) -> Self {
        let mut texts = Texts { defs, limit, done: HashMap::new(), busy: Vec::new(), cyclic: HashSet::new() };
        let mut indexes: Vec<u32> = defs.keys().copied().collect();
        indexes.sort_unstable();
        for &index in &indexes {
            texts.stop(index, 0);
        }
        texts.done = texts.cyclic.iter().map(|&i| (i, String::new())).collect();
        for &index in &indexes {
            texts.stop(index, 0);
        }
        texts
    }

    fn stop(&mut self, index: u32, depth: usize) -> String {
        if let Some(text) = self.done.get(&index) {
            return text.clone();
        }
        if let Some(at) = self.busy.iter().position(|&i| i == index) {
            self.cyclic.extend(self.busy[at..].iter().copied());
            return String::new();
        }
        if depth > MAX_MIRROR_DEPTH {
            return String::new();
        }
        self.busy.push(index);
        let text = match self.defs.get(&index) {
            None => String::new(),
            Some(Def::Choice(options)) => options.first().cloned().unwrap_or_default(),
            Some(Def::Children(children)) => self.children(children, depth),
        };
        self.busy.pop();
        self.done.insert(index, text.clone());
        text
    }

    /// The text of a placeholder's children, at most `limit` chars.
    fn children(&mut self, children: &[Node], depth: usize) -> String {
        let mut out = String::new();
        let mut len = 0;
        for node in children {
            if len >= self.limit {
                break;
            }
            let part = match node {
                Node::Text(t) => t.clone(),
                Node::Placeholder { index, .. } if self.cyclic.contains(index) => String::new(),
                Node::Placeholder { index, children } => {
                    // A nested placeholder is part of the cycle of its own index too.
                    if let Some(at) = self.busy.iter().position(|i| i == index) {
                        self.cyclic.extend(self.busy[at..].iter().copied());
                        String::new()
                    } else {
                        self.children(children, depth + 1)
                    }
                }
                Node::Tabstop { index, transform } => {
                    let value = self.stop(*index, depth + 1);
                    transform.as_ref().map_or(value.clone(), |t| format::apply(t, &value, self.limit - len))
                }
                Node::Choice { options, .. } => options.first().cloned().unwrap_or_default(),
                Node::Variable { .. } => String::new(),
            };
            let n = part.chars().count();
            if len + n > self.limit {
                out.extend(part.chars().take(self.limit - len));
                break;
            }
            len += n;
            out.push_str(&part);
        }
        out
    }
}

#[cfg(test)]
#[allow(clippy::single_range_in_vec_init)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use crate::snippet::parse::{MAX_DEPTH, parse};

    struct Vars(HashMap<&'static str, Option<&'static str>>);

    impl Resolver for Vars {
        fn variable(&self, name: &str) -> Option<Option<String>> {
            self.0.get(name).map(|v| v.map(String::from))
        }
    }

    fn vars() -> Vars {
        Vars(HashMap::from([("TM_FILENAME", Some("main.rs")), ("TM_SELECTED_TEXT", None), ("CLIPBOARD", Some("a\nb"))]))
    }

    fn flat() -> Layout {
        Layout { indent: String::new(), tab: None, line_start: false }
    }

    fn run(snippet: &str, layout: &Layout) -> Expanded {
        expand(&parse(snippet), &vars(), layout)
    }

    /// Each stop as (index, its ranges).
    fn stops(e: &Expanded) -> Vec<(u32, Vec<Range<usize>>)> {
        e.stops.iter().map(|s| (s.index, s.occurrences.iter().map(|o| o.range.clone()).collect())).collect()
    }

    #[test]
    fn stops_in_order_with_the_final_one_last() {
        let e = run("for ${2:i} in ${1:xs} {$0}", &flat());
        assert_eq!(e.text, "for i in xs {}");
        assert_eq!(stops(&e), [(1, vec![9..11]), (2, vec![4..5]), (0, vec![13..13])]);
    }

    #[test]
    fn a_final_stop_is_added_at_the_end() {
        let e = run("a$1b", &flat());
        assert_eq!(stops(&e), [(1, vec![1..1]), (0, vec![2..2])]);
    }

    #[test]
    fn mirrors_take_the_first_placeholders_text() {
        let e = run("$1 ${1:foo} ${1:bar}", &flat());
        assert_eq!(e.text, "foo foo foo");
        assert_eq!(stops(&e)[0], (1, vec![0..3, 4..7, 8..11]));
    }

    #[test]
    fn nested_placeholders_have_their_own_ranges() {
        let e = run("${1:a ${2:b}}", &flat());
        assert_eq!(e.text, "a b");
        assert_eq!(stops(&e), [(1, vec![0..3]), (2, vec![2..3]), (0, vec![3..3])]);
    }

    #[test]
    fn choices_insert_their_first_option() {
        let e = run("${1|one,two|}", &flat());
        assert_eq!(e.text, "one");
        assert_eq!(e.stops[0].choices.as_deref(), Some(&["one".to_string(), "two".to_string()][..]));
    }

    #[test]
    fn transformed_mirrors_show_the_transformed_text() {
        let e = run("${1:foo} ${1/(.*)/${1:/upcase}/}", &flat());
        assert_eq!(e.text, "foo FOO");
        assert!(e.stops[0].occurrences[1].transform.is_some());
        assert!(e.stops[0].occurrences[0].transform.is_none());
    }

    #[test]
    fn variables_defaults_and_unknown_names() {
        assert_eq!(run("$TM_FILENAME ${TM_FILENAME/(.*)\\..*/$1/}", &flat()).text, "main.rs main");
        assert_eq!(run("[${TM_SELECTED_TEXT:none}][$TM_SELECTED_TEXT]", &flat()).text, "[none][]");
        // An unknown variable becomes a placeholder with its name, after the other stops.
        let e = run("${1:a} $FOO", &flat());
        assert_eq!(e.text, "a FOO");
        assert_eq!(stops(&e), [(1, vec![0..1]), (2, vec![2..5]), (0, vec![5..5])]);
        assert_eq!(run("${1:a$1}", &flat()).text, "", "a placeholder that mirrors itself is empty");
        let e = run("${TM_SELECTED_TEXT:${1:x}}", &flat());
        assert_eq!((e.text.as_str(), stops(&e)[0].clone()), ("x", (1, vec![0..1])));
    }

    #[test]
    fn lines_get_the_indent_and_leading_tabs_become_spaces() {
        let layout = Layout { indent: "    ".into(), tab: Some("  ".into()), line_start: false };
        let e = run("if {\n\t${1:x}\n}", &layout);
        assert_eq!(e.text, "if {\n      x\n    }");
        assert_eq!(stops(&e)[0], (1, vec![11..12]));
        // A multi-line value is indented as well; tabs after text stay.
        assert_eq!(run("$CLIPBOARD\ta", &layout).text, "a\n    b\ta");
        let keep = Layout { indent: "\t".into(), tab: None, line_start: false };
        assert_eq!(run("a\n\tb", &keep).text, "a\n\t\tb");
    }

    /// The time a hostile body may take. These bodies take up to 50 ms in a
    /// debug build here and 150 ms on CI; the bugs they guard against took
    /// 4.7 s to 93 s, or crashed. A slower or loaded machine stays well
    /// under the limit, a quadratic algorithm far over it.
    const QUICK: std::time::Duration = std::time::Duration::from_secs(1);

    /// Expands a hostile body and fails when it takes `QUICK` or more. The
    /// best of three runs counts: other tests running at the same time
    /// slow one run, a slow algorithm every run.
    fn quick(snippet: &str) -> Expanded {
        let mut best = std::time::Duration::MAX;
        let mut e = None;
        for _ in 0..3 {
            let start = std::time::Instant::now();
            e = Some(expand(&parse(snippet), &vars(), &flat()));
            best = best.min(start.elapsed());
            if best < QUICK {
                break;
            }
        }
        assert!(best < QUICK, "{best:?} for a body of {} chars", snippet.len());
        e.unwrap()
    }

    #[test]
    fn deep_nesting_does_not_overflow_the_stack() {
        let open = "${1:".repeat(100_000);
        let e = quick(&open);
        assert_eq!(e.text, open, "unclosed placeholders are text");
        let opens: String = (1..=20_000).map(|i| format!("${{{i}:")).collect();
        let closed = format!("{opens}x{}", "}".repeat(20_000));
        let e = quick(&closed);
        assert!(e.text.contains('x') && e.text.len() < closed.len(), "past the nesting limit the rest is text");
        assert_eq!(e.stops.len(), MAX_DEPTH + 1, "{MAX_DEPTH} stops and the final one");
    }

    #[test]
    fn self_mirrors_and_mirror_chains_are_cheap() {
        assert_eq!(quick("${1:$1$1$1$1$1$1}").text, "");
        assert_eq!(quick("${1:${2:$1$1$1}$2$2$2}$2").text, "");
        let chain: String = (1..3000).map(|i| format!("${{{i}:${}}}", i + 1)).collect::<String>() + "${3000:x}";
        assert!(quick(&chain).text.ends_with('x'));
        let big = format!("${{1:{}}}{}", "x".repeat(100_000), "$1".repeat(10_000));
        let e = quick(&big);
        assert!(e.text.chars().count() <= MAX_TEXT, "the text has a size limit");
    }

    #[test]
    fn huge_indexes_do_not_overflow() {
        let e = quick("$4294967295 ${4294967295:x} $FOO");
        assert_eq!(e.text, "x x FOO", "no index is left for FOO: it stays text");
        assert_eq!(quick("$99999999999abc").text, "$99999999999abc", "digits past the limit are no variable name");
    }

    #[test]
    fn unclosed_choices_and_transforms_are_linear() {
        assert_eq!(quick(&"${1|a".repeat(50_000)).text, "${1|a".repeat(50_000));
        assert_eq!(quick(&"${1/a".repeat(50_000)).text, "${1/a".repeat(50_000));
        assert_eq!(quick(&"${A/a/b".repeat(50_000)).text, "${A/a/b".repeat(50_000));
    }

    #[test]
    fn transforms_with_huge_regexes_or_outputs_are_cheap() {
        // A regex too big to compile is no transform: it stays text.
        let big_regex = format!("${{1:abc}}{}", r"${1/\w{200}\w{200}/x/}".repeat(20));
        let e = quick(&big_regex);
        assert!(e.text.starts_with("abc${1/"), "{}", &e.text[..20]);
        // A format that repeats a long group stops at the limit.
        let wide = format!("${{1:{}}}${{1/(.*)/{}/}}", "x".repeat(20_000), "$1".repeat(20_000));
        let e = quick(&wide);
        assert!(e.text.chars().count() <= MAX_TEXT, "{}", e.text.len());
        // Many mirrors of a transform share one limit.
        let many = format!("${{1:{}}}{}", "x".repeat(1_000), "${1/(.*)/$1$1$1$1$1$1$1$1$1$1/}".repeat(1_000));
        assert!(quick(&many).text.chars().count() <= MAX_TEXT);
    }
}
