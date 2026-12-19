//! Language server results as the UI's types.

use std::ops::Range;

use ropey::Rope;
use serde_json::Value;
use vstui_core::diagnostic::{Diagnostic, Severity};
use vstui_protocol::{CompletionEntry, HoverResult, Problem, ProblemSeverity, SymbolItem};

use super::position::{Encoding, line_col, range_from_lsp};
use super::snippet;

/// A hover's contents: `MarkupContent`, a `MarkedString` or a list of
/// them. Marked strings are Markdown, `{language, value}` a code block.
pub fn hover(result: &Value) -> HoverResult {
    let empty = HoverResult { text: String::new(), markdown: false };
    let Some(contents) = result.get("contents") else { return empty };
    let parts: Vec<(String, bool)> = match contents {
        Value::Array(items) => items.iter().filter_map(marked).collect(),
        other => marked(other).into_iter().collect(),
    };
    let parts: Vec<(String, bool)> = parts.into_iter().filter(|(text, _)| !text.trim().is_empty()).collect();
    match parts.as_slice() {
        [] => empty,
        [(text, markdown)] => HoverResult { text: text.clone(), markdown: *markdown },
        _ => HoverResult { text: parts.iter().map(|(t, _)| t.as_str()).collect::<Vec<_>>().join("\n\n---\n\n"), markdown: true },
    }
}

/// One part of a hover: its text and whether it is Markdown.
fn marked(value: &Value) -> Option<(String, bool)> {
    match value {
        Value::String(text) => Some((text.clone(), true)),
        Value::Object(object) => {
            let text = object.get("value")?.as_str()?.to_string();
            if let Some(kind) = object.get("kind").and_then(Value::as_str) {
                return Some((text, kind == "markdown"));
            }
            let language = object.get("language").and_then(Value::as_str).unwrap_or("");
            Some((format!("```{language}\n{text}\n```"), true))
        }
        _ => None,
    }
}

/// A documentation string or `MarkupContent`'s text.
pub fn documentation(value: Option<&Value>) -> Option<String> {
    let text = match value? {
        Value::String(text) => text.clone(),
        other => other.get("value")?.as_str()?.to_string(),
    };
    (!text.is_empty()).then_some(text)
}

/// The targets of a definition or references answer: a `Location`, a list
/// of them, or `LocationLink`s. Each is a URI and an LSP range.
pub fn locations(result: &Value) -> Vec<(String, Value)> {
    let one = |v: &Value| -> Option<(String, Value)> {
        if let Some(uri) = v.get("targetUri").and_then(Value::as_str) {
            let range = v.get("targetSelectionRange").or_else(|| v.get("targetRange"))?;
            return Some((uri.to_string(), range.clone()));
        }
        Some((v.get("uri")?.as_str()?.to_string(), v.get("range")?.clone()))
    };
    match result {
        Value::Array(items) => items.iter().filter_map(one).collect(),
        Value::Object(_) => one(result).into_iter().collect(),
        _ => Vec::new(),
    }
}

/// The items of a completion answer, and whether the list is incomplete.
pub fn completion_items(result: &Value) -> (Vec<Value>, bool) {
    match result {
        Value::Array(items) => (items.clone(), false),
        Value::Object(list) => {
            let items = list.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
            (items, list.get("isIncomplete").and_then(Value::as_bool).unwrap_or(false))
        }
        _ => (Vec::new(), false),
    }
}

/// Whether an item's text is a snippet.
pub fn is_snippet(item: &Value) -> bool {
    item.get("insertTextFormat").and_then(Value::as_u64) == Some(2)
}

/// The text an item inserts, as the server wrote it.
pub fn raw_insert_text(item: &Value) -> String {
    let edit = item.pointer("/textEdit/newText").and_then(Value::as_str);
    let insert = item.get("insertText").and_then(Value::as_str);
    let label = item.get("label").and_then(Value::as_str).unwrap_or("");
    edit.or(insert).unwrap_or(label).to_string()
}

pub fn completion_entry(item: &Value) -> CompletionEntry {
    let text = |key: &str| item.get(key).and_then(Value::as_str).map(String::from);
    let label = text("label").unwrap_or_default();
    let raw = raw_insert_text(item);
    let snippet = is_snippet(item);
    CompletionEntry {
        kind: item.get("kind").and_then(Value::as_u64).unwrap_or(0) as u32,
        detail: text("detail").filter(|d| !d.is_empty()),
        documentation: documentation(item.get("documentation")),
        filter_text: text("filterText").unwrap_or_else(|| label.clone()),
        sort_text: text("sortText").unwrap_or_else(|| label.clone()),
        insert_text: if snippet { snippet::plain(&raw) } else { raw.clone() },
        snippet: snippet.then_some(raw),
        preselect: item.get("preselect").and_then(Value::as_bool).unwrap_or(false),
        label,
    }
}

/// The most symbols kept of a document.
pub const MAX_SYMBOLS: usize = 10_000;
/// The deepest symbol kept; deeper ones are left out.
pub const MAX_SYMBOL_DEPTH: u32 = 64;

/// Document symbols in document order with their depth: nested
/// `DocumentSymbol`s, or flat `SymbolInformation`s. They are the server's
/// data: lines are clamped to the text, names lose control characters,
/// and there are at most [`MAX_SYMBOLS`].
pub fn symbols(result: &Value, text: &Rope, encoding: Encoding) -> Vec<SymbolItem> {
    let mut out = Vec::new();
    if let Some(items) = result.as_array() {
        for item in items {
            symbol(item, 0, text, encoding, &mut out);
        }
    }
    // A container's name comes before its children's, so it stays first.
    out.sort_by_key(|s| (s.line, s.start));
    out
}

fn symbol(item: &Value, depth: u32, text: &Rope, encoding: Encoding, out: &mut Vec<SymbolItem>) {
    if out.len() >= MAX_SYMBOLS || depth > MAX_SYMBOL_DEPTH {
        return;
    }
    let whole = item.get("range").or_else(|| item.pointer("/location/range")).and_then(|r| range_from_lsp(text, r, encoding));
    let range = item.get("selectionRange").or_else(|| item.pointer("/location/range")).and_then(|r| range_from_lsp(text, r, encoding));
    let (Some(name), Some(range)) = (item.get("name").and_then(Value::as_str), range) else { return };
    let (line, start, end) = on_one_line(text, range.clone());
    let whole = whole.unwrap_or(range);
    let (start_line, end_line) = (text.char_to_line(whole.start) as u32, text.char_to_line(whole.end) as u32);
    let depth = match item.get("containerName").and_then(Value::as_str) {
        Some(container) if !container.is_empty() => 1,
        _ => depth,
    };
    out.push(SymbolItem {
        name: plain_text(name),
        detail: item.get("detail").and_then(Value::as_str).map(plain_text).filter(|d| !d.is_empty()),
        kind: item.get("kind").and_then(Value::as_u64).unwrap_or(0) as u32,
        depth,
        line,
        start,
        end,
        // The name's line is inside the whole symbol, as LSP requires.
        start_line: start_line.min(line),
        end_line: end_line.max(line),
    });
    for child in item.get("children").and_then(Value::as_array).into_iter().flatten() {
        symbol(child, depth + 1, text, encoding, out);
    }
}

/// Text from a server for one row: control characters (escape sequences
/// among them) become spaces, and it is at most 500 chars.
pub fn plain_text(text: &str) -> String {
    plain_text_of(text, 500)
}

/// Text for one line, at most `max` chars, with control characters (such
/// as terminal escapes and line breaks) as spaces.
pub fn plain_text_of(text: &str, max: usize) -> String {
    text.chars().take(max).map(|c| if c.is_control() { ' ' } else { c }).collect()
}

/// The most folding ranges taken from a server.
pub const MAX_FOLDING_RANGES: usize = 100_000;

/// LSP `FoldingRange`s as 0-based line ranges, clamped to the text. A
/// range of one line or upside down is left out; nesting is sorted out
/// where they are taken.
pub fn folding_ranges(result: &Value, text: &Rope) -> Vec<vstui_protocol::FoldingRangeItem> {
    let last = text.len_lines().saturating_sub(1) as u64;
    let Some(items) = result.as_array() else { return Vec::new() };
    items
        .iter()
        .take(MAX_FOLDING_RANGES)
        .filter_map(|item| {
            let start = item.get("startLine")?.as_u64()?.min(last);
            let end = item.get("endLine")?.as_u64()?.min(last);
            let kind = item.get("kind").and_then(Value::as_str).filter(|k| matches!(*k, "comment" | "imports" | "region"));
            (end > start).then(|| vstui_protocol::FoldingRangeItem {
                start_line: start as u32,
                end_line: end as u32,
                kind: kind.map(String::from),
            })
        })
        .collect()
}

/// A char range as a line and chars of it; a range that goes on past the
/// line ends at the line's end.
pub fn on_one_line(text: &Rope, range: Range<usize>) -> (u32, u32, u32) {
    let (line, start) = line_col(text, range.start);
    let (end_line, end) = line_col(text, range.end);
    let end = if end_line == line { end } else { vstui_core::columns::line_len(text.line(line)) };
    (line as u32, start as u32, end as u32)
}

fn severity(diagnostic: &Value) -> ProblemSeverity {
    match diagnostic.get("severity").and_then(Value::as_u64) {
        Some(2) => ProblemSeverity::Warning,
        Some(3) => ProblemSeverity::Info,
        Some(4) => ProblemSeverity::Hint,
        _ => ProblemSeverity::Error,
    }
}

/// A diagnostic as a Problems row. Without the file's text, positions
/// stay as the server counted them.
pub fn problem(diagnostic: &Value, text: Option<&Rope>, encoding: Encoding) -> Option<Problem> {
    let range = diagnostic.get("range")?;
    let raw = |key: &str, field: &str| range.get(key)?.get(field)?.as_u64().map(|n| n as u32);
    let (line, column, end_line, end_column) = match text.and_then(|t| Some((t, range_from_lsp(t, range, encoding)?))) {
        Some((text, chars)) => {
            let (line, column) = line_col(text, chars.start);
            let (end_line, end_column) = line_col(text, chars.end);
            (line as u32, column as u32, end_line as u32, end_column as u32)
        }
        None => (raw("start", "line")?, raw("start", "character")?, raw("end", "line")?, raw("end", "character")?),
    };
    let code = match diagnostic.get("code") {
        Some(Value::String(code)) => Some(code.clone()),
        Some(Value::Number(code)) => Some(code.to_string()),
        _ => None,
    };
    Some(Problem {
        line,
        column,
        end_line,
        end_column,
        severity: severity(diagnostic),
        message: diagnostic.get("message")?.as_str()?.to_string(),
        source: diagnostic.get("source").and_then(Value::as_str).map(String::from),
        code,
    })
}

/// A diagnostic as the editor draws it.
pub fn diagnostic(diagnostic: &Value, text: &Rope, encoding: Encoding) -> Option<Diagnostic> {
    let range = range_from_lsp(text, diagnostic.get("range")?, encoding)?;
    let severity = match severity(diagnostic) {
        ProblemSeverity::Error => Severity::Error,
        ProblemSeverity::Warning => Severity::Warning,
        ProblemSeverity::Info => Severity::Info,
        ProblemSeverity::Hint => Severity::Hint,
    };
    Some(Diagnostic { range, severity, message: diagnostic.get("message")?.as_str()?.to_string() })
}

/// The start of a word that ends at `pos`: letters, digits and `_`.
pub fn word_start(text: &Rope, pos: usize) -> usize {
    let mut start = pos;
    while start > 0 && is_word(text.char(start - 1)) {
        start -= 1;
    }
    start
}

/// The word at or just before `pos`, if any.
pub fn word_at(text: &Rope, pos: usize) -> Option<String> {
    let start = word_start(text, pos);
    let mut end = pos;
    while end < text.len_chars() && is_word(text.char(end)) {
        end += 1;
    }
    (start < end).then(|| text.slice(start..end).to_string())
}

fn is_word(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn hover_contents_of_every_shape() {
        assert_eq!(hover(&json!({"contents": {"kind": "plaintext", "value": "x"}})), HoverResult { text: "x".into(), markdown: false });
        assert_eq!(hover(&json!({"contents": "**b**"})), HoverResult { text: "**b**".into(), markdown: true });
        let both = hover(&json!({"contents": [{"language": "rust", "value": "fn f()"}, "doc"]}));
        assert_eq!(both, HoverResult { text: "```rust\nfn f()\n```\n\n---\n\ndoc".into(), markdown: true });
        assert_eq!(hover(&Value::Null).text, "");
        assert_eq!(hover(&json!({"contents": []})).text, "");
    }

    #[test]
    fn locations_and_links() {
        let range = json!({"start": {"line": 1, "character": 0}, "end": {"line": 1, "character": 2}});
        let one = json!({"uri": "file:///a", "range": range});
        assert_eq!(locations(&one), [("file:///a".to_string(), range.clone())]);
        let link = json!([{"targetUri": "file:///b", "targetRange": {}, "targetSelectionRange": range}]);
        assert_eq!(locations(&link), [("file:///b".to_string(), range)]);
        assert!(locations(&Value::Null).is_empty());
    }

    #[test]
    fn completion_entries_with_snippets() {
        let item = json!({"label": "foo", "kind": 3, "insertTextFormat": 2, "textEdit": {"newText": "foo(${1:x})$0", "range": {}},
            "documentation": {"kind": "markdown", "value": "Does foo."}});
        let entry = completion_entry(&item);
        assert_eq!(entry.insert_text, "foo(x)");
        assert_eq!(entry.snippet.as_deref(), Some("foo(${1:x})$0"));
        assert_eq!((entry.filter_text.as_str(), entry.sort_text.as_str(), entry.kind), ("foo", "foo", 3));
        assert_eq!(entry.documentation.as_deref(), Some("Does foo."));
        let (items, incomplete) = completion_items(&json!({"isIncomplete": true, "items": [item]}));
        assert_eq!((items.len(), incomplete), (1, true));
    }

    #[test]
    fn nested_and_flat_symbols() {
        let text = Rope::from_str("struct A {\n    fn b() {}\n}\n");
        let r = |line: u32, a: u32, b: u32| json!({"start": {"line": line, "character": a}, "end": {"line": line, "character": b}});
        let nested = json!([{"name": "A", "kind": 23, "range": r(0, 0, 1), "selectionRange": r(0, 7, 8),
            "children": [{"name": "b", "kind": 6, "detail": "fn()", "range": r(1, 0, 1), "selectionRange": r(1, 7, 8)}]}]);
        let got = symbols(&nested, &text, Encoding::Utf16);
        assert_eq!(got.iter().map(|s| (s.name.as_str(), s.depth, s.line, s.start)).collect::<Vec<_>>(), [("A", 0, 0, 7), ("b", 1, 1, 7)]);
        assert_eq!(got[1].detail.as_deref(), Some("fn()"));
        let flat = json!([{"name": "b", "kind": 6, "containerName": "A", "location": {"uri": "file:///x", "range": r(1, 7, 8)}}]);
        assert_eq!(symbols(&flat, &text, Encoding::Utf16)[0].depth, 1);
    }

    #[test]
    fn problems_count_chars_when_the_text_is_known() {
        let text = Rope::from_str("😀x = 1\n");
        let d = json!({"range": {"start": {"line": 0, "character": 2}, "end": {"line": 0, "character": 3}}, "severity": 2,
            "message": "m", "source": "s", "code": 7});
        let p = problem(&d, Some(&text), Encoding::Utf16).unwrap();
        assert_eq!((p.line, p.column, p.end_column, p.severity), (0, 1, 2, ProblemSeverity::Warning));
        assert_eq!((p.source.as_deref(), p.code.as_deref()), (Some("s"), Some("7")));
        assert_eq!(problem(&d, None, Encoding::Utf16).unwrap().column, 2);
        assert_eq!(diagnostic(&d, &text, Encoding::Utf16).unwrap().range, 1..2);
    }

    #[test]
    fn words_around_the_cursor() {
        let text = Rope::from_str("let foo_1 = x");
        assert_eq!(word_start(&text, 7), 4);
        assert_eq!(word_at(&text, 6).as_deref(), Some("foo_1"));
        assert_eq!(word_at(&text, 9).as_deref(), Some("foo_1"));
        assert_eq!(word_at(&text, 10), None);
    }
}
