use std::fs;

use vstui_core::buffer::Selection;

use super::*;

/// A document in `language` with the cursor at `|`.
fn doc(text: &str, language: &str) -> Document {
    let at = text.find('|').unwrap();
    let mut doc = Document::from_text("/w/a.js", &text.replace('|', ""), None);
    doc.set_language_id(Some(language.into()));
    doc.edit(|b| b.set_selections(vec![Selection::cursor(text[..at].chars().count())], 0));
    doc
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

#[test]
fn user_workspace_and_extension_snippets_in_order() {
    let config = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    write(&config.path().join("snippets/javascript.json"), r#"{ "Log": { "prefix": "log", "body": "console.log($1)" } }"#);
    write(&config.path().join("snippets/rust.json"), r#"{ "Fn": { "prefix": "fn", "body": "fn $1() {}" } }"#);
    write(&config.path().join("snippets/all.code-snippets"), r#"{ "Date": { "prefix": "date", "body": "$CURRENT_YEAR" } }"#);
    write(&root.path().join(".vscode/team.code-snippets"), r#"{ "Hdr": { "prefix": "hdr", "body": "// hdr", "scope": "javascript" } }"#);
    let mut snippets = Snippets::default();
    snippets.contribute(vec![ContributedSnippets {
        extension: "JS Kit".into(),
        language: Some("javascript".into()),
        text: r#"{ "Arrow": { "prefix": ["af", "arrow"], "body": "() => $0", "description": "Arrow function" } }"#.into(),
    }]);
    let d = doc("lo|", "javascript");
    let list = snippets.list(Some(config.path()), root.path(), &d);
    let names: Vec<(&str, &str)> = list.snippets.iter().map(|s| (s.name.as_str(), s.source.as_str())).collect();
    assert_eq!(names, [("Log", "User"), ("Date", "User"), ("Hdr", "Workspace"), ("Arrow", "JS Kit")]);
    assert!(list.errors.is_empty());

    let completion = snippets.completion(Some(config.path()), root.path(), &d);
    assert_eq!(completion.prefix, "lo");
    let labels: Vec<&str> = completion.items.iter().map(|i| i.label.as_str()).collect();
    assert_eq!(labels, ["log", "date", "hdr", "af", "arrow"]);
    let log = &completion.items[0];
    assert_eq!(log.kind, SNIPPET_KIND);
    assert_eq!(log.insert_text, "console.log()");
    assert_eq!(log.snippet.as_deref(), Some("console.log($1)"));
    assert_eq!(completion.items[3].detail.as_deref(), Some("Arrow function"));

    let rust = snippets.list(Some(config.path()), root.path(), &doc("|", "rust"));
    let names: Vec<&str> = rust.snippets.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, ["Fn", "Date"]);
}

#[test]
fn broken_files_are_reported() {
    let config = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    write(&config.path().join("snippets/javascript.json"), "{ \"Log\": ");
    let list = Snippets::default().list(Some(config.path()), root.path(), &doc("|", "javascript"));
    assert!(list.snippets.is_empty());
    assert_eq!(list.errors.len(), 1);
    assert!(list.errors[0].contains("javascript.json:1:"), "{:?}", list.errors);
}

#[test]
fn insert_replaces_the_typed_prefix_and_starts_snippet_mode() {
    let mut d = doc("  lo|", "javascript");
    let params = SnippetsInsertParams { buffer_id: 1, snippet: "console.log(${1:x}, $CLIPBOARD)$0".into(), replace_word: true, clipboard: Some("clip".into()) };
    insert(&mut d, &params, Path::new("/w"));
    assert_eq!(d.buffer().text().to_string(), "  console.log(x, clip)");
    let selection = d.buffer().primary();
    assert_eq!((selection.start(), selection.end()), (14, 15));
    assert_eq!(d.snippet_state().map(|s| s.stop), Some(0));
    d.next_tabstop();
    assert_eq!(d.snippet_state(), None);
    assert_eq!(d.buffer().primary().head, 22);
}

#[test]
fn insert_over_the_selection_uses_it() {
    let mut d = doc("a |b", "javascript");
    d.edit(|b| b.set_selections(vec![Selection { anchor: 2, head: 3 }], 0));
    let params = SnippetsInsertParams { buffer_id: 1, snippet: "[$TM_SELECTED_TEXT]".into(), replace_word: false, clipboard: None };
    insert(&mut d, &params, Path::new("/w"));
    assert_eq!(d.buffer().text().to_string(), "a [b]");
}

#[test]
fn configure_user_snippets_creates_files() {
    let config = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    let target = SnippetFileTarget::Language { language_id: "rust".into() };
    let path = file(Some(config.path()), root.path(), &target).unwrap();
    assert_eq!(path, config.path().join("snippets/rust.json"));
    let text = fs::read_to_string(&path).unwrap();
    assert!(text.contains("snippets for rust"));
    assert_eq!(load::parse(&text, Some("rust"), "User").unwrap(), Vec::new(), "the example is in comments");
    fs::write(&path, "{}").unwrap();
    file(Some(config.path()), root.path(), &target).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "{}", "an existing file is kept");

    let ws = file(Some(config.path()), root.path(), &SnippetFileTarget::Workspace { name: "team".into() }).unwrap();
    assert_eq!(ws, root.path().join(".vscode/team.code-snippets"));
    assert!(fs::read_to_string(ws).unwrap().contains("\"scope\""));
    let global = file(Some(config.path()), root.path(), &SnippetFileTarget::Global { name: "mine".into() }).unwrap();
    assert_eq!(global, config.path().join("snippets/mine.code-snippets"));

    assert!(file(Some(config.path()), root.path(), &SnippetFileTarget::Global { name: "../x".into() }).is_err());
    assert!(file(None, root.path(), &target).is_err());
}
