//! VS Code snippet files: `<languageId>.json` and `*.code-snippets`, JSON
//! with comments whose members are snippets.

use serde_json::Value;

use crate::jsonc;

/// A snippet of a file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Definition {
    pub name: String,
    /// None: only Insert Snippet offers it.
    pub prefixes: Vec<String>,
    /// The lines joined with `\n`.
    pub body: String,
    pub description: String,
    /// The language ids it is for; none for every language.
    pub languages: Option<Vec<String>>,
    pub source: String,
    /// The text the completion list shows, worked out once, when the file
    /// is read; empty for a snippet with no prefix.
    pub preview: String,
}

impl Definition {
    pub fn applies_to(&self, language: Option<&str>) -> bool {
        match (&self.languages, language) {
            (None, _) => true,
            (Some(ids), Some(language)) => ids.iter().any(|id| id == language),
            (Some(_), None) => false,
        }
    }
}

/// The snippets of a file's text. `language` is the language of a
/// `<languageId>.json` file; a `.code-snippets` file has none, and its
/// snippets name theirs in `scope`. Members that are not snippets are
/// skipped, as VS Code does.
pub fn parse(text: &str, language: Option<&str>, source: &str) -> Result<Vec<Definition>, String> {
    let object = jsonc::parse(text).map_err(|e| format!("{}:{}: {}", e.line, e.column, e.message))?;
    let mut out = Vec::new();
    for member in object.members {
        let Some(body) = lines(member.value.get("body")) else { continue };
        let prefixes = match member.value.get("prefix") {
            Some(Value::String(p)) => vec![p.clone()],
            Some(Value::Array(items)) => items.iter().filter_map(Value::as_str).map(String::from).collect(),
            _ => Vec::new(),
        };
        let languages = match language {
            Some(language) => Some(vec![language.to_string()]),
            None => member.value.get("scope").and_then(Value::as_str).and_then(scope),
        };
        let prefixes: Vec<String> = prefixes.into_iter().filter(|p| !p.is_empty()).collect();
        let preview = if prefixes.is_empty() { String::new() } else { crate::language::plain_snippet(&body) };
        out.push(Definition {
            name: member.key,
            prefixes,
            preview,
            body,
            description: lines(member.value.get("description")).unwrap_or_default(),
            languages,
            source: source.to_string(),
        });
    }
    Ok(out)
}

/// A string, or an array of lines.
fn lines(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(s) => Some(s.clone()),
        Value::Array(items) => Some(items.iter().map(|v| v.as_str().unwrap_or_default()).collect::<Vec<_>>().join("\n")),
        _ => None,
    }
}

/// `"javascript, typescript"`: none when it names no language.
fn scope(text: &str) -> Option<Vec<String>> {
    let ids: Vec<String> = text.split(',').map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect();
    (!ids.is_empty()).then_some(ids)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn language_file_snippets() {
        let text = r#"{
            // a comment
            "For Loop": {
                "prefix": ["for", "fori"],
                "body": ["for (let ${1:i} = 0; $1 < ${2:n}; $1++) {", "\t$0", "}"],
                "description": "A for loop",
            },
            "No prefix": { "body": "x" },
            "Not a snippet": 3,
        }"#;
        let defs = parse(text, Some("javascript"), "User").unwrap();
        assert_eq!(defs.len(), 2);
        assert_eq!(defs[0].name, "For Loop");
        assert_eq!(defs[0].prefixes, ["for", "fori"]);
        assert_eq!(defs[0].body, "for (let ${1:i} = 0; $1 < ${2:n}; $1++) {\n\t$0\n}");
        assert_eq!(defs[0].description, "A for loop");
        assert_eq!(defs[0].languages, Some(vec!["javascript".to_string()]));
        assert!(defs[1].prefixes.is_empty());
        assert!(defs[0].applies_to(Some("javascript")));
        assert!(!defs[0].applies_to(Some("rust")));
    }

    #[test]
    fn code_snippets_scope() {
        let text = r#"{
            "a": { "prefix": "a", "body": "A", "scope": "javascript, typescript" },
            "b": { "prefix": "b", "body": "B" },
            "c": { "prefix": "c", "body": "C", "scope": "" }
        }"#;
        let defs = parse(text, None, "Workspace").unwrap();
        assert_eq!(defs[0].languages, Some(vec!["javascript".to_string(), "typescript".to_string()]));
        assert!(defs[0].applies_to(Some("typescript")));
        assert!(!defs[0].applies_to(None));
        assert!(defs[1].applies_to(Some("rust")) && defs[1].applies_to(None));
        assert_eq!(defs[2].languages, None);
    }

    #[test]
    fn broken_file_is_an_error() {
        let error = parse("{ \"a\": ", None, "User").unwrap_err();
        assert!(error.starts_with("1:"), "{error}");
        assert_eq!(parse("", None, "User").unwrap(), Vec::new());
    }
}
