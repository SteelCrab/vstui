//! Expand Selection without a language's selection ranges: VS Code's word,
//! quote and bracket ranges, the syntax tree's nodes where the language has
//! a grammar, then the line, the indented block and the whole text.

use std::ops::Range;

use ropey::Rope;

/// How far brackets are looked for around a selection, in chars each way.
const BRACKET_REACH: usize = 100_000;

fn is_word(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

/// The ranges around `selection`, from the smallest out, each holding the
/// one before; `nodes` are the syntax tree's ranges around it, if any.
pub fn ranges(text: &Rope, selection: Range<usize>, nodes: &[Range<usize>]) -> Vec<Range<usize>> {
    let len = text.len_chars();
    let selection = selection.start.min(len)..selection.end.min(len);
    let mut candidates: Vec<Range<usize>> = Vec::new();
    candidates.extend(word(text, &selection));
    candidates.extend(quotes(text, &selection));
    candidates.extend(brackets(text, &selection));
    candidates.extend(nodes.iter().cloned());
    candidates.extend(lines(text, &selection));
    candidates.push(0..len);
    chain(selection, candidates)
}

/// A language's ranges around `selection` with the word, quote and
/// bracket ranges VS Code adds to every language's, and the whole text.
pub fn with_ranges(text: &Rope, selection: Range<usize>, provided: &[Range<usize>]) -> Vec<Range<usize>> {
    let len = text.len_chars();
    let selection = selection.start.min(len)..selection.end.min(len);
    let mut candidates: Vec<Range<usize>> = provided.iter().map(|r| r.start.min(len)..r.end.min(len)).collect();
    candidates.extend(word(text, &selection));
    candidates.extend(quotes(text, &selection));
    candidates.extend(brackets(text, &selection));
    candidates.push(0..len);
    chain(selection, candidates)
}

/// The candidates that hold `selection`, smallest first, each holding the
/// one before.
fn chain(selection: Range<usize>, mut candidates: Vec<Range<usize>>) -> Vec<Range<usize>> {
    candidates.sort_by_key(|r| (r.len(), r.start));
    let mut out: Vec<Range<usize>> = Vec::new();
    let mut last = selection;
    for r in candidates {
        if r.start <= last.start && last.end <= r.end && r != last {
            out.push(r.clone());
            last = r;
        }
    }
    out
}

/// The word the selection is in.
fn word(text: &Rope, selection: &Range<usize>) -> Option<Range<usize>> {
    let mut start = selection.start;
    while start > 0 && is_word(text.char(start - 1)) {
        start -= 1;
    }
    let mut end = selection.end;
    while end < text.len_chars() && is_word(text.char(end)) {
        end += 1;
    }
    let inside = (start..end).all(|i| is_word(text.char(i)));
    (start < end && inside).then_some(start..end)
}

/// The text between quotes on the selection's line around it, and the
/// quotes with it.
fn quotes(text: &Rope, selection: &Range<usize>) -> Vec<Range<usize>> {
    let line = text.char_to_line(selection.start);
    if text.char_to_line(selection.end) != line {
        return Vec::new();
    }
    let first = text.line_to_char(line);
    let chars: Vec<char> = text.line(line).chars().collect();
    let (a, b) = (selection.start - first, selection.end - first);
    let mut out = Vec::new();
    for quote in ['"', '\'', '`'] {
        let positions: Vec<usize> =
            chars.iter().enumerate().filter(|(i, c)| **c == quote && !escaped(&chars, *i)).map(|(i, _)| i).collect();
        // Quotes pair up from the start of the line.
        for pair in positions.as_chunks::<2>().0 {
            let (open, close) = (pair[0], pair[1]);
            if open < a && b <= close {
                out.push(first + open + 1..first + close);
                out.push(first + open..first + close + 1);
            }
        }
    }
    out
}

fn escaped(chars: &[char], i: usize) -> bool {
    chars[..i].iter().rev().take_while(|c| **c == '\\').count() % 2 == 1
}

/// The brackets around the selection, nested: each pair's contents, then
/// the pair.
fn brackets(text: &Rope, selection: &Range<usize>) -> Vec<Range<usize>> {
    let mut out = Vec::new();
    let lowest = selection.start.saturating_sub(BRACKET_REACH);
    let highest = (selection.end + BRACKET_REACH).min(text.len_chars());
    // Openers before the selection that nothing after them closes before it.
    let mut open: Vec<(char, usize)> = Vec::new();
    let mut pending: Vec<(char, usize)> = Vec::new();
    for i in (lowest..selection.start).rev() {
        match text.char(i) {
            c @ (')' | ']' | '}') => pending.push((c, i)),
            c @ ('(' | '[' | '{') => match pending.last() {
                Some((close, _)) if *close == closer(c) => {
                    pending.pop();
                }
                Some(_) => {}
                None => open.push((c, i)),
            },
            _ => {}
        }
    }
    if !balanced(text.slice(selection.clone()).chars()) {
        return out;
    }
    // Each opener's closer after the selection, from the nearest out.
    let mut at = selection.end;
    for (c, start) in open {
        let mut depth = 0usize;
        let mut end = None;
        while at < highest {
            let ch = text.char(at);
            at += 1;
            if ch == c {
                depth += 1;
            } else if ch == closer(c) {
                if depth == 0 {
                    end = Some(at - 1);
                    break;
                }
                depth -= 1;
            }
        }
        let Some(end) = end else { break };
        out.push(start + 1..end);
        out.push(start..end + 1);
    }
    out
}

fn closer(open: char) -> char {
    match open {
        '(' => ')',
        '[' => ']',
        _ => '}',
    }
}

/// Every bracket the text opens it closes.
fn balanced(chars: impl Iterator<Item = char>) -> bool {
    let mut stack = Vec::new();
    for c in chars {
        match c {
            '(' | '[' | '{' => stack.push(closer(c)),
            ')' | ']' | '}' if stack.pop() != Some(c) => return false,
            _ => {}
        }
    }
    stack.is_empty()
}

/// The selection's lines: their text without the indent, the whole
/// lines, and the block of lines around indented as deep or deeper.
fn lines(text: &Rope, selection: &Range<usize>) -> Vec<Range<usize>> {
    let (first, last) = (text.char_to_line(selection.start), text.char_to_line(selection.end));
    let line_end = |line: usize| text.line_to_char(line) + crate::columns::line_len(text.line(line));
    let indent = |line: usize| text.line(line).chars().take_while(|c| *c == ' ' || *c == '\t').count();
    let blank = |line: usize| text.line(line).chars().all(char::is_whitespace);
    let start = text.line_to_char(first);
    let mut out = vec![start + indent(first)..line_end(last), start..line_end(last)];
    let depth = indent(first);
    let count = text.len_lines();
    let deep = |line: usize| blank(line) || indent(line) >= depth;
    let mut top = first;
    while top > 0 && deep(top - 1) {
        top -= 1;
    }
    let mut bottom = last;
    while bottom + 1 < count && deep(bottom + 1) {
        bottom += 1;
    }
    while top < first && blank(top) {
        top += 1;
    }
    while bottom > last && blank(bottom) {
        bottom -= 1;
    }
    out.push(text.line_to_char(top)..line_end(bottom));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(text: &str, at: usize) -> Vec<String> {
        let rope = Rope::from_str(text);
        ranges(&rope, at..at, &[]).into_iter().map(|r| rope.slice(r).to_string()).collect()
    }

    #[test]
    fn word_then_brackets_then_line_and_block() {
        let text = "fn main() {\n    call(first, \"a b\");\n}\n";
        let at = text.find("irst").expect("first argument in the example");
        assert_eq!(
            texts(text, at),
            [
                "first",
                "first, \"a b\"",
                "(first, \"a b\")",
                "call(first, \"a b\");",
                "    call(first, \"a b\");",
                "\n    call(first, \"a b\");\n",
                "{\n    call(first, \"a b\");\n}",
                text
            ]
        );
    }

    #[test]
    fn quotes_hold_their_text() {
        let text = "x = \"one two\";\n";
        let at = text.find("two").expect("word in the quoted string");
        assert_eq!(texts(text, at)[..3], ["two", "one two", "\"one two\""]);
    }

    #[test]
    fn nodes_join_the_chain_by_size() {
        let rope = Rope::from_str("a + bc(d)\n");
        let got = ranges(&rope, 4..4, &[4..9, 0..9]);
        let shown: Vec<String> = got.into_iter().map(|r| rope.slice(r).to_string()).collect();
        assert_eq!(shown[..3], ["bc", "bc(d)", "a + bc(d)"]);
    }

    #[test]
    fn a_selection_across_unbalanced_brackets_gets_no_brackets() {
        let rope = Rope::from_str("(a) (b)");
        // From inside the first pair to inside the second: no pair holds both.
        let got = ranges(&rope, 1..5, &[]);
        assert!(got.iter().all(|r| r.start == 0 && r.end >= 7), "{got:?}");
    }
}
