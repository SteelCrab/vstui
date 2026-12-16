//! JSON with comments and trailing commas, as VS Code's `settings.json`.
//! Edits change one member and keep every other byte.

use std::ops::Range;

use serde_json::Value;

/// Where and why text is not JSON with comments. Line and column are 1-based.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JsoncError {
    pub line: usize,
    pub column: usize,
    pub message: String,
}

/// A member of the top-level object. Ranges are bytes of the text.
#[derive(Debug)]
pub struct Member {
    pub key: String,
    pub value: Value,
    /// From the key's opening quote to the end of the value.
    pub range: Range<usize>,
    pub value_range: Range<usize>,
}

/// The top-level object of a text.
#[derive(Debug)]
pub struct Object {
    pub members: Vec<Member>,
    /// Bytes of `{` and `}`; `None` for blank text.
    braces: Option<(usize, usize)>,
}

/// Parses a text whose top level is an object. Blank text, or text with
/// only comments, is an empty object.
pub fn parse(text: &str) -> Result<Object, JsoncError> {
    let blank = blank(text)?;
    if blank.trim().is_empty() {
        return Ok(Object { members: Vec::new(), braces: None });
    }
    let value: Value = serde_json::from_str(&blank).map_err(|e| from_serde(&e))?;
    if !value.is_object() {
        return Err(error_at(text, skip_blank(text.as_bytes(), 0), "expected an object"));
    }
    let (members, braces) = scan(&blank);
    Ok(Object { members, braces: Some(braces) })
}

/// Sets `key` to `value`: replaces the value of the last member with that
/// key, or adds a member at the end with the first member's indent.
pub fn set(text: &str, key: &str, value: &Value) -> Result<String, JsoncError> {
    let obj = parse(text)?;
    let member = format!("{}: {}", Value::from(key), format_value(value));
    let Some((open, close)) = obj.braces else {
        let mut out = text.to_string();
        if !out.is_empty() && !out.ends_with('\n') {
            out.push('\n');
        }
        out.push_str(&format!("{{\n  {member}\n}}\n"));
        return Ok(out);
    };
    if let Some(m) = obj.members.iter().rev().find(|m| m.key == key) {
        return Ok(splice(text, m.value_range.clone(), &format_value(value)));
    }
    let t = text.as_bytes();
    let Some(last) = obj.members.last() else {
        let insert = match line_break_after(t, open + 1, close) {
            Some(_) => format!("\n  {member}"),
            None => format!("\n  {member}\n"),
        };
        return Ok(splice(text, open + 1..open + 1, &insert));
    };
    let after = last.value_range.end;
    let comma = skip_blank(t, after);
    let has_comma = t[comma] == b',';
    // The new member goes after the last value's comma, which may be on a
    // line of its own.
    let anchor = if has_comma { comma + 1 } else { after };
    let out = match line_break_after(t, anchor, close) {
        Some(line_end) => {
            let indent = indent_of(text, obj.members[0].range.start);
            let out = splice(text, line_end..line_end, &format!("\n{indent}{member}"));
            if has_comma { out } else { splice(&out, after..after, ",") }
        }
        None if has_comma => splice(text, anchor..anchor, &format!(" {member}")),
        None => splice(text, after..after, &format!(", {member}")),
    };
    // Never hand back text that does not parse.
    parse(&out).map(|_| out)
}

/// An item of the top-level array, and the 1-based line it starts on.
#[derive(Debug)]
pub struct Item {
    pub value: Value,
    pub line: usize,
    /// Bytes of the value in the text.
    range: Range<usize>,
}

/// The top-level array of a text, such as `keybindings.json`.
#[derive(Debug)]
pub struct Array {
    pub items: Vec<Item>,
    /// Bytes of `[` and `]`; `None` for blank text.
    brackets: Option<(usize, usize)>,
}

/// Parses a text whose top level is an array. Blank text, or text with
/// only comments, is an empty array.
pub fn parse_array(text: &str) -> Result<Array, JsoncError> {
    let blank = blank(text)?;
    if blank.trim().is_empty() {
        return Ok(Array { items: Vec::new(), brackets: None });
    }
    let value: Value = serde_json::from_str(&blank).map_err(|e| from_serde(&e))?;
    if !value.is_array() {
        return Err(error_at(text, skip_blank(text.as_bytes(), 0), "expected an array"));
    }
    let t = blank.as_bytes();
    let open = skip_blank(t, 0);
    let mut i = skip_blank(t, open + 1);
    let mut items = Vec::new();
    while t[i] != b']' {
        let end = value_end(t, i);
        let value = serde_json::from_str(&blank[i..end]).expect("a valid item");
        items.push(Item { value, line: error_at(text, i, "").line, range: i..end });
        i = skip_blank(t, end);
        if t[i] == b',' {
            i = skip_blank(t, i + 1);
        }
    }
    Ok(Array { items, brackets: Some((open, i)) })
}

/// Adds `item`, JSON text that may span lines, at the end of the top-level
/// array, indented like the first item (or by four spaces). Comments stay.
pub fn push(text: &str, item: &str) -> Result<String, JsoncError> {
    let array = parse_array(text)?;
    let indent = array.items.first().map_or("    ", |i| indent_of(text, i.range.start)).to_string();
    let item = item.replace('\n', &format!("\n{indent}"));
    let Some((open, close)) = array.brackets else {
        let mut out = text.to_string();
        if !out.is_empty() && !out.ends_with('\n') {
            out.push('\n');
        }
        out.push_str(&format!("[\n{indent}{item}\n]\n"));
        return Ok(out);
    };
    let t = text.as_bytes();
    let out = match array.items.last() {
        None => {
            let after = if line_break_after(t, open + 1, close).is_some() { "" } else { "\n" };
            splice(text, open + 1..open + 1, &format!("\n{indent}{item}{after}"))
        }
        Some(last) => {
            let after = last.range.end;
            let comma = skip_blank(t, after);
            let has_comma = t[comma] == b',';
            let anchor = if has_comma { comma + 1 } else { after };
            let line_end = line_break_after(t, anchor, close).unwrap_or(close);
            let out = splice(text, line_end..line_end, &format!("\n{indent}{item}{}", if line_end == close { "\n" } else { "" }));
            if has_comma { out } else { splice(&out, after..after, ",") }
        }
    };
    // Never hand back text that does not parse.
    parse_array(&out).map(|_| out)
}

/// Removes every member with `key`, with its comma, and its line when the
/// member is alone on it. Text without the key comes back unchanged.
pub fn remove(text: &str, key: &str) -> Result<String, JsoncError> {
    let mut out = text.to_string();
    loop {
        let obj = parse(&out)?;
        let Some(index) = obj.members.iter().rposition(|m| m.key == key) else {
            return Ok(out);
        };
        out = remove_member(&out, &obj, index);
    }
}

fn remove_member(text: &str, obj: &Object, index: usize) -> String {
    let t = text.as_bytes();
    let m = &obj.members[index];
    let last = index + 1 == obj.members.len();
    let mut after = skip_spaces(t, m.value_range.end);
    let has_comma = t.get(after) == Some(&b',');
    if has_comma {
        after = skip_spaces(t, after + 1);
    }
    let mut line_end = after;
    if t[line_end..].starts_with(b"//") {
        line_end = t[line_end..].iter().position(|&c| c == b'\n').map_or(t.len(), |n| line_end + n);
    }
    let line_start = text[..m.range.start].rfind('\n').map_or(0, |i| i + 1);
    let alone = text[line_start..m.range.start].bytes().all(|c| c == b' ' || c == b'\t');
    let range = if alone && (line_end == t.len() || t[line_end] == b'\n') {
        line_start..(line_end + 1).min(t.len())
    } else if !last {
        m.range.start..after
    } else {
        let start = text[..m.range.start].trim_end_matches([' ', '\t']).len();
        let end = if has_comma { skip_spaces(t, m.value_range.end) + 1 } else { m.value_range.end };
        start..end
    };
    let out = splice(text, range, "");
    if !last || index == 0 {
        return out;
    }
    let prev = obj.members[index - 1].value_range.end;
    let comma = skip_blank(t, prev);
    if t[comma] == b',' { splice(&out, comma..comma + 1, "") } else { out }
}

/// One line: arrays with a space after each comma, the rest compact.
fn format_value(value: &Value) -> String {
    match value {
        Value::Array(items) => format!("[{}]", items.iter().map(format_value).collect::<Vec<_>>().join(", ")),
        _ => value.to_string(),
    }
}

fn splice(text: &str, range: Range<usize>, with: &str) -> String {
    let mut out = String::with_capacity(text.len() + with.len());
    out.push_str(&text[..range.start]);
    out.push_str(with);
    out.push_str(&text[range.end..]);
    out
}

/// The blanks before `pos` on its line, or two spaces when something else
/// is there.
fn indent_of(text: &str, pos: usize) -> &str {
    let line_start = text[..pos].rfind('\n').map_or(0, |i| i + 1);
    let prefix = &text[line_start..pos];
    if !prefix.is_empty() && prefix.bytes().all(|c| c == b' ' || c == b'\t') { prefix } else { "  " }
}

/// A copy of `text` with comments and trailing commas turned into spaces.
/// Line breaks stay, so byte offsets, lines and columns do not move.
fn blank(text: &str) -> Result<String, JsoncError> {
    let t = text.as_bytes();
    let mut out = t.to_vec();
    let mut i = 0;
    while i < t.len() {
        match t[i] {
            b'"' => i = string_end(t, i),
            b'/' if t.get(i + 1) == Some(&b'/') => {
                let end = t[i..].iter().position(|&c| c == b'\n').map_or(t.len(), |n| i + n);
                blank_out(&mut out, i..end);
                i = end;
            }
            b'/' if t.get(i + 1) == Some(&b'*') => {
                let end = find(t, i + 2, b"*/").ok_or_else(|| error_at(text, i, "unterminated comment"))? + 2;
                blank_out(&mut out, i..end);
                i = end;
            }
            b',' => {
                if matches!(t.get(skip_blank(t, i + 1)), Some(b'}' | b']')) {
                    out[i] = b' ';
                }
                i += 1;
            }
            _ => i += 1,
        }
    }
    // Comments end at ASCII bytes, so every char in one is blanked whole.
    Ok(String::from_utf8(out).expect("blanking whole chars keeps UTF-8"))
}

fn blank_out(out: &mut [u8], range: Range<usize>) {
    for c in &mut out[range] {
        if *c != b'\n' && *c != b'\r' {
            *c = b' ';
        }
    }
}

/// The byte after the string that opens at `start`; the end of the text
/// when it does not close.
fn string_end(t: &[u8], start: usize) -> usize {
    let mut i = start + 1;
    while i < t.len() {
        match t[i] {
            b'\\' => i += 2,
            b'"' => return i + 1,
            _ => i += 1,
        }
    }
    t.len()
}

fn find(t: &[u8], from: usize, needle: &[u8]) -> Option<usize> {
    t.get(from..)?.windows(needle.len()).position(|w| w == needle).map(|n| from + n)
}

/// The first byte at or after `i` that is not whitespace or in a comment.
fn skip_blank(t: &[u8], mut i: usize) -> usize {
    loop {
        while i < t.len() && t[i].is_ascii_whitespace() {
            i += 1;
        }
        if t[i..].starts_with(b"//") {
            i = t[i..].iter().position(|&c| c == b'\n').map_or(t.len(), |n| i + n);
        } else if t[i..].starts_with(b"/*") {
            i = find(t, i + 2, b"*/").map_or(t.len(), |n| n + 2);
        } else {
            return i;
        }
    }
}

/// The first byte at or after `i` that is not a space, tab or `\r`.
fn skip_spaces(t: &[u8], mut i: usize) -> usize {
    while i < t.len() && matches!(t[i], b' ' | b'\t' | b'\r') {
        i += 1;
    }
    i
}

/// The first line break in `i..end` that is not inside a block comment.
fn line_break_after(t: &[u8], mut i: usize, end: usize) -> Option<usize> {
    while i < end {
        if t[i] == b'\n' {
            return Some(i);
        }
        if t[i..].starts_with(b"/*") {
            i = find(t, i + 2, b"*/").map_or(end, |n| n + 2);
        } else if t[i..].starts_with(b"//") {
            i = t[i..end].iter().position(|&c| c == b'\n').map_or(end, |n| i + n);
        } else {
            i += 1;
        }
    }
    None
}

/// The members and braces of the object in valid blanked text.
fn scan(blank: &str) -> (Vec<Member>, (usize, usize)) {
    let t = blank.as_bytes();
    let open = skip_blank(t, 0);
    let mut i = skip_blank(t, open + 1);
    let mut members = Vec::new();
    while t[i] != b'}' {
        let key_end = string_end(t, i);
        let key = serde_json::from_str(&blank[i..key_end]).expect("a valid key");
        let start = skip_blank(t, skip_blank(t, key_end) + 1);
        let end = value_end(t, start);
        let value = serde_json::from_str(&blank[start..end]).expect("a valid value");
        members.push(Member { key, value, range: i..end, value_range: start..end });
        i = skip_blank(t, end);
        if t[i] == b',' {
            i = skip_blank(t, i + 1);
        }
    }
    (members, (open, i))
}

/// The end of the value that starts at `start`, before any blanks.
fn value_end(t: &[u8], start: usize) -> usize {
    let mut depth = 0usize;
    let mut i = start;
    while i < t.len() {
        match t[i] {
            b'"' => {
                i = string_end(t, i);
                continue;
            }
            b'{' | b'[' => depth += 1,
            b'}' | b']' | b',' if depth == 0 => break,
            b'}' | b']' => depth -= 1,
            _ => {}
        }
        i += 1;
    }
    while i > start && t[i - 1].is_ascii_whitespace() {
        i -= 1;
    }
    i
}

fn error_at(text: &str, at: usize, message: &str) -> JsoncError {
    let before = &text[..at.min(text.len())];
    let line_start = before.rfind('\n').map_or(0, |i| i + 1);
    JsoncError { line: before.matches('\n').count() + 1, column: before[line_start..].chars().count() + 1, message: message.into() }
}

fn from_serde(e: &serde_json::Error) -> JsoncError {
    let text = e.to_string();
    let message = text.rsplit_once(" at line ").map_or(text.as_str(), |(m, _)| m).to_string();
    JsoncError { line: e.line(), column: e.column(), message }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn jsonc_parses_comments_and_trailing_commas() {
        let text = "// head\n{\n  /* a */ \"a\": 1, // one\n  \"b\": [\"x\", \"y\",],\n  \"c\": \"a//b\",\n}\n";
        let obj = parse(text).unwrap();
        let keys: Vec<&str> = obj.members.iter().map(|m| m.key.as_str()).collect();
        assert_eq!(keys, ["a", "b", "c"]);
        assert_eq!(obj.members[0].value, json!(1));
        assert_eq!(obj.members[1].value, json!(["x", "y"]));
        assert_eq!(obj.members[2].value, json!("a//b"));
        assert_eq!(&text[obj.members[1].value_range.clone()], "[\"x\", \"y\",]");
    }

    #[test]
    fn jsonc_blank_text_is_an_empty_object() {
        assert!(parse("").unwrap().members.is_empty());
        assert!(parse("  \n // only a comment\n").unwrap().members.is_empty());
    }

    #[test]
    fn jsonc_reports_line_and_column() {
        let err = parse("{\n  \"a\": 1,\n  \"b\": \n}").unwrap_err();
        assert_eq!((err.line, err.column), (4, 1));
        assert!(!err.message.contains(" at line "), "{}", err.message);
        let err = parse("[1]").unwrap_err();
        assert_eq!(err.message, "expected an object");
        let err = parse("{ /* open").unwrap_err();
        assert_eq!((err.line, err.column, err.message.as_str()), (1, 3, "unterminated comment"));
    }

    #[test]
    fn jsonc_set_replaces_a_value() {
        let text = "{\n  \"a\": 1,\n  \"b\": true\n}\n";
        assert_eq!(set(text, "a", &json!(8)).unwrap(), "{\n  \"a\": 8,\n  \"b\": true\n}\n");
        assert_eq!(set(text, "b", &json!(["x", "y"])).unwrap(), "{\n  \"a\": 1,\n  \"b\": [\"x\", \"y\"]\n}\n");
    }

    #[test]
    fn jsonc_set_keeps_comments() {
        let text = "// mine\n{\n  // tabs\n  \"a\": 1, // keep\n  /* b */\n  \"b\": 2\n}\n";
        assert_eq!(set(text, "a", &json!(2)).unwrap(), "// mine\n{\n  // tabs\n  \"a\": 2, // keep\n  /* b */\n  \"b\": 2\n}\n");
        assert_eq!(
            set(text, "c", &json!(false)).unwrap(),
            "// mine\n{\n  // tabs\n  \"a\": 1, // keep\n  /* b */\n  \"b\": 2,\n  \"c\": false\n}\n"
        );
    }

    #[test]
    fn jsonc_set_adds_a_member_with_the_first_members_indent() {
        let text = "{\n\t\"a\": 1 // note\n}";
        assert_eq!(set(text, "b", &json!("x")).unwrap(), "{\n\t\"a\": 1, // note\n\t\"b\": \"x\"\n}");
        let text = "{\n    \"a\": 1,\n}";
        assert_eq!(set(text, "b", &json!(2)).unwrap(), "{\n    \"a\": 1,\n    \"b\": 2\n}");
        assert_eq!(set("{ \"a\": 1 }", "b", &json!(2)).unwrap(), "{ \"a\": 1, \"b\": 2 }");
    }

    #[test]
    fn jsonc_set_after_a_comma_on_its_own_line() {
        let text = "{\n  \"a\": 1\n  ,\n}\n";
        let out = set(text, "c", &json!(3)).unwrap();
        assert_eq!(out, "{\n  \"a\": 1\n  ,\n  \"c\": 3\n}\n");
        let keys: Vec<String> = parse(&out).unwrap().members.into_iter().map(|m| m.key).collect();
        assert_eq!(keys, ["a", "c"]);
    }

    #[test]
    fn jsonc_add_to_empty_object() {
        assert_eq!(set("", "k", &json!(1)).unwrap(), "{\n  \"k\": 1\n}\n");
        assert_eq!(set("{}", "k", &json!(1)).unwrap(), "{\n  \"k\": 1\n}");
        assert_eq!(set("{\n}\n", "k", &json!(1)).unwrap(), "{\n  \"k\": 1\n}\n");
        assert_eq!(set("// c\n", "k", &json!(1)).unwrap(), "// c\n{\n  \"k\": 1\n}\n");
    }

    #[test]
    fn jsonc_remove_middle_member() {
        let text = "{\n  \"a\": 1,\n  \"b\": 2, // two\n  // c next\n  \"c\": 3\n}\n";
        assert_eq!(remove(text, "b").unwrap(), "{\n  \"a\": 1,\n  // c next\n  \"c\": 3\n}\n");
        assert_eq!(remove("{ \"a\": 1, \"b\": 2 }", "a").unwrap(), "{ \"b\": 2 }");
    }

    #[test]
    fn jsonc_remove_last_member() {
        let text = "{\n  \"a\": 1, // one\n  \"b\": 2\n}\n";
        assert_eq!(remove(text, "b").unwrap(), "{\n  \"a\": 1 // one\n}\n");
        assert_eq!(remove("{ \"a\": 1, \"b\": 2 }", "b").unwrap(), "{ \"a\": 1 }");
        assert_eq!(remove("{\n  \"a\": 1,\n  \"b\": 2,\n}", "b").unwrap(), "{\n  \"a\": 1\n}");
    }

    #[test]
    fn jsonc_remove_only_member() {
        assert_eq!(remove("{\n  \"a\": 1\n}\n", "a").unwrap(), "{\n}\n");
        assert_eq!(remove("{\n  \"a\": 1\n}\n", "zz").unwrap(), "{\n  \"a\": 1\n}\n");
    }

    #[test]
    fn jsonc_remove_every_duplicate() {
        assert_eq!(remove("{\n  \"a\": 1,\n  \"b\": 2,\n  \"a\": 3\n}", "a").unwrap(), "{\n  \"b\": 2\n}");
    }

    #[test]
    fn jsonc_strings_with_slashes_are_not_comments() {
        let text = "{\n  \"a//b\": \"/* x */\",\n  \"c\": \"\\\"//\"\n}";
        let obj = parse(text).unwrap();
        assert_eq!(obj.members[0].key, "a//b");
        assert_eq!(obj.members[0].value, json!("/* x */"));
        assert_eq!(obj.members[1].value, json!("\"//"));
        assert_eq!(set(text, "c", &json!(1)).unwrap(), "{\n  \"a//b\": \"/* x */\",\n  \"c\": 1\n}");
    }

    #[test]
    fn jsonc_edits_refuse_broken_text() {
        assert!(set("{ \"a\": }", "a", &json!(1)).is_err());
        assert!(remove("{ \"a\": }", "a").is_err());
    }
    #[test]
    fn jsonc_array_items_with_their_lines() {
        let text = "// mine\n[\n  {\"key\": \"a\"},\n  // two\n  {\"key\": \"b\",},\n]\n";
        let array = parse_array(text).unwrap();
        let values: Vec<&Value> = array.items.iter().map(|i| &i.value).collect();
        assert_eq!(values, [&json!({"key": "a"}), &json!({"key": "b"})]);
        assert_eq!(array.items.iter().map(|i| i.line).collect::<Vec<_>>(), [3, 5]);
        assert!(parse_array("  // only a comment\n").unwrap().items.is_empty());
        let e = parse_array("{}").unwrap_err();
        assert_eq!((e.line, e.column, e.message.as_str()), (1, 1, "expected an array"));
        assert_eq!(parse_array("[\n  {\"a\": }\n]").unwrap_err().line, 2);
    }

    #[test]
    fn jsonc_push_adds_an_item_after_the_last_one() {
        let text = "// mine\n[\n    {\n        \"key\": \"a\"\n    } // first\n]\n";
        let out = push(text, "{\n  \"key\": \"b\"\n}").unwrap();
        assert_eq!(out, "// mine\n[\n    {\n        \"key\": \"a\"\n    }, // first\n    {\n      \"key\": \"b\"\n    }\n]\n");
        let out = push("[\n  1,\n]", "2").unwrap();
        assert_eq!(out, "[\n  1,\n  2\n]");
    }

    #[test]
    fn jsonc_push_to_empty_and_blank_text() {
        assert_eq!(push("// c\n[\n]\n", "1").unwrap(), "// c\n[\n    1\n]\n");
        assert_eq!(push("[]", "1").unwrap(), "[\n    1\n]");
        assert_eq!(push("", "1").unwrap(), "[\n    1\n]\n");
        assert!(push("[1,", "2").is_err());
    }
}
