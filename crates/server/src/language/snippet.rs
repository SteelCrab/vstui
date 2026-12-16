//! LSP snippets (`${1:name}`) as plain text, until snippets get tab stops.

/// The text a snippet inserts with its tab stops and placeholders left as
/// their default text, choices as their first option and variables empty.
pub fn plain(snippet: &str) -> String {
    let chars: Vec<char> = snippet.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        i = element(&chars, i, &mut out, false);
    }
    out
}

/// Reads one element at `i` into `out`; returns where the next starts.
/// Inside a placeholder (`nested`), `}` ends it and is left for the caller.
fn element(chars: &[char], i: usize, out: &mut String, nested: bool) -> usize {
    match chars[i] {
        '\\' if i + 1 < chars.len() && matches!(chars[i + 1], '$' | '}' | '\\' | ',' | '|') => {
            out.push(chars[i + 1]);
            i + 2
        }
        '$' => dollar(chars, i, out),
        '}' if nested => i,
        c => {
            out.push(c);
            i + 1
        }
    }
}

/// `$1`, `$name`, `${1:default}`, `${1|a,b|}`, `${name:default}`; a `$`
/// that starts none of them is text.
fn dollar(chars: &[char], i: usize, out: &mut String) -> usize {
    let word = |from: usize| (from..chars.len()).take_while(|&j| chars[j].is_alphanumeric() || chars[j] == '_').count();
    match chars.get(i + 1) {
        Some(c) if c.is_alphanumeric() || *c == '_' => i + 1 + word(i + 1),
        Some('{') => {
            let name_end = i + 2 + word(i + 2);
            match chars.get(name_end) {
                Some('}') => name_end + 1,
                Some(':') => {
                    let mut j = name_end + 1;
                    while j < chars.len() && chars[j] != '}' {
                        j = element(chars, j, out, true);
                    }
                    j + 1
                }
                Some('|') => {
                    let mut j = name_end + 1;
                    let mut first = true;
                    while j < chars.len() && chars[j] != '|' {
                        if chars[j] == ',' {
                            first = false;
                            j += 1;
                            continue;
                        }
                        let mut option = String::new();
                        let next = element(chars, j, &mut option, true);
                        j = if next == j { j + 1 } else { next };
                        if first {
                            out.push_str(&option);
                        }
                    }
                    (j + 1..chars.len()).find(|&k| chars[k] == '}').map_or(chars.len(), |k| k + 1)
                }
                _ => {
                    out.push('$');
                    i + 1
                }
            }
        }
        _ => {
            out.push('$');
            i + 1
        }
    }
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
