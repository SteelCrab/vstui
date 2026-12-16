//! Settings: the schema, the user and workspace `settings.json` files, and
//! the values that apply (default < user < workspace).

use std::collections::BTreeMap;
use std::path::Path;

use serde_json::Value;
use vstui_protocol::{SettingKind, SettingSchema, SettingValue, SettingsLayer, SettingsState};

use crate::globs::PathFilter;
use crate::jsonc;

/// Every setting, in the order the settings view shows them.
pub fn schema() -> Vec<SettingSchema> {
    let int = |min, max| SettingKind::Integer { min, max };
    let def = |key: &str, title: &str, group: &str, description: &str, kind, default| SettingSchema {
        key: key.into(),
        title: title.into(),
        group: group.into(),
        description: description.into(),
        kind,
        default,
    };
    vec![
        def(
            "editor.tabSize",
            "Tab Size",
            "Editor",
            "The columns a tab character takes, and the spaces Tab inserts.",
            int(1, 16),
            SettingValue::Int(4),
        ),
        def(
            "editor.insertSpaces",
            "Insert Spaces",
            "Editor",
            "Tab inserts spaces. When off, Tab inserts a tab character.",
            SettingKind::Boolean,
            SettingValue::Bool(true),
        ),
        def(
            "editor.lineNumbers",
            "Line Numbers",
            "Editor",
            "Show line numbers in the gutter. Change marks stay when they are off.",
            SettingKind::Enum { options: vec!["on".into(), "off".into()] },
            SettingValue::Text("on".into()),
        ),
        def(
            "files.trimTrailingWhitespace",
            "Trim Trailing Whitespace",
            "Files",
            "Saving removes spaces and tabs at the end of each line.",
            SettingKind::Boolean,
            SettingValue::Bool(false),
        ),
        def(
            "files.insertFinalNewline",
            "Insert Final Newline",
            "Files",
            "Saving adds a line break at the end of the file when it has none.",
            SettingKind::Boolean,
            SettingValue::Bool(false),
        ),
        def(
            "files.exclude",
            "Exclude",
            "Files",
            "Glob patterns of files and folders to hide from the explorer, Go to File and search. A pattern without / matches a name at any depth.",
            SettingKind::Globs,
            SettingValue::List(["**/.git", "**/.svn", "**/.hg", "**/CVS", "**/.DS_Store", "**/Thumbs.db"].map(String::from).to_vec()),
        ),
        def(
            "scm.diffDecorations",
            "Diff Decorations",
            "Source Control",
            "Show change marks in the editor gutter.",
            SettingKind::Boolean,
            SettingValue::Bool(true),
        ),
        def(
            "workbench.sideBar.width",
            "Side Bar Width",
            "Workbench",
            "The width of the sidebar in columns.",
            int(20, 80),
            SettingValue::Int(28),
        ),
    ]
}

/// The setting with `key`, if there is one.
pub fn find(key: &str) -> Option<SettingSchema> {
    schema().into_iter().find(|s| s.key == key)
}

/// The value a JSON value gives a setting, or the error line
/// `<key>: expected <what>`. Globs take a list of patterns, or VS Code's
/// object whose keys set to `true` are the patterns.
pub fn validate(setting: &SettingSchema, value: &Value) -> Result<SettingValue, String> {
    let key = &setting.key;
    match &setting.kind {
        SettingKind::Boolean => value.as_bool().map(SettingValue::Bool).ok_or_else(|| format!("{key}: expected true or false")),
        SettingKind::Integer { min, max } => value
            .as_i64()
            .filter(|n| (min..=max).contains(&n))
            .map(SettingValue::Int)
            .ok_or_else(|| format!("{key}: expected an integer from {min} to {max}")),
        SettingKind::Enum { options } => value
            .as_str()
            .filter(|s| options.iter().any(|o| o == s))
            .map(|s| SettingValue::Text(s.into()))
            .ok_or_else(|| format!("{key}: expected {}", one_of(options))),
        SettingKind::Globs => {
            let patterns: Option<Vec<String>> = match value {
                Value::Array(items) => items.iter().map(|i| i.as_str().map(String::from)).collect(),
                Value::Object(map) => Some(map.iter().filter(|(_, on)| on.as_bool() == Some(true)).map(|(k, _)| k.clone()).collect()),
                _ => None,
            };
            let patterns = patterns.ok_or_else(|| format!("{key}: expected a list of glob patterns"))?;
            PathFilter::excluding(&patterns).map_err(|e| format!("{key}: {e}"))?;
            Ok(SettingValue::List(patterns))
        }
    }
}

/// `"a"`, `"a" or "b"`, `"a", "b" or "c"`.
fn one_of(options: &[String]) -> String {
    let quoted: Vec<String> = options.iter().map(|o| format!("\"{o}\"")).collect();
    match quoted.split_last() {
        Some((last, rest)) if !rest.is_empty() => format!("{} or {last}", rest.join(", ")),
        _ => quoted.concat(),
    }
}

/// Reads one `settings.json`. A missing file is an empty layer; a file
/// that does not parse has no values and one error with its path, line and
/// column. Unknown keys are ignored; the last of a repeated key counts.
pub fn read_layer(path: &Path) -> SettingsLayer {
    let mut layer = SettingsLayer { path: path.display().to_string(), ..SettingsLayer::default() };
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return layer,
        Err(e) => {
            layer.errors.push(format!("{}: {e}", layer.path));
            return layer;
        }
    };
    let object = match jsonc::parse(&text) {
        Ok(object) => object,
        Err(e) => {
            layer.errors.push(format!("{}: line {}, column {}: {}", layer.path, e.line, e.column, e.message));
            return layer;
        }
    };
    let schema = schema();
    for member in object.members {
        let Some(setting) = schema.iter().find(|s| s.key == member.key) else {
            continue;
        };
        match validate(setting, &member.value) {
            Ok(value) => {
                layer.values.insert(member.key, value);
            }
            Err(error) => layer.errors.push(error),
        }
    }
    layer
}

/// What the server itself applies.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Effective {
    pub tab_size: usize,
    pub insert_spaces: bool,
    pub trim_trailing_whitespace: bool,
    pub insert_final_newline: bool,
    pub exclude: Vec<String>,
}

/// The two layers: user settings, when the server has a folder for them,
/// and workspace settings.
#[derive(Debug, Clone, Default)]
pub struct Settings {
    pub user: Option<SettingsLayer>,
    pub workspace: SettingsLayer,
}

impl Settings {
    /// The workspace value, else the user value, else the default.
    fn effective_values(&self) -> BTreeMap<String, SettingValue> {
        schema()
            .into_iter()
            .map(|s| {
                let set = self.workspace.values.get(&s.key).or_else(|| self.user.as_ref().and_then(|u| u.values.get(&s.key)));
                let value = set.cloned().unwrap_or(s.default);
                (s.key, value)
            })
            .collect()
    }

    pub fn state(&self) -> SettingsState {
        SettingsState { schema: schema(), user: self.user.clone(), workspace: self.workspace.clone(), effective: self.effective_values() }
    }

    pub fn effective(&self) -> Effective {
        let values = self.effective_values();
        let int = |k: &str| match values.get(k) {
            Some(SettingValue::Int(n)) => *n as usize,
            _ => unreachable!("{k} is an integer setting"),
        };
        let flag = |k: &str| matches!(values.get(k), Some(SettingValue::Bool(true)));
        let exclude = match values.get("files.exclude") {
            Some(SettingValue::List(patterns)) => patterns.clone(),
            _ => unreachable!("files.exclude is a globs setting"),
        };
        Effective {
            tab_size: int("editor.tabSize"),
            insert_spaces: flag("editor.insertSpaces"),
            trim_trailing_whitespace: flag("files.trimTrailingWhitespace"),
            insert_final_newline: flag("files.insertFinalNewline"),
            exclude,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    fn file(dir: &tempfile::TempDir, text: &str) -> PathBuf {
        let path = dir.path().join("settings.json");
        std::fs::write(&path, text).unwrap();
        path
    }

    #[test]
    fn missing_file_is_an_empty_layer() {
        let dir = tempfile::tempdir().unwrap();
        let layer = read_layer(&dir.path().join("nope/settings.json"));
        assert!(layer.values.is_empty());
        assert!(layer.errors.is_empty());
        assert!(layer.path.ends_with("settings.json"));
    }

    #[test]
    fn layer_reads_known_values() {
        let dir = tempfile::tempdir().unwrap();
        let layer = read_layer(&file(&dir, "{\n  // mine\n  \"editor.tabSize\": 2,\n  \"editor.lineNumbers\": \"off\",\n}"));
        assert_eq!(layer.errors, Vec::<String>::new());
        assert_eq!(layer.values.get("editor.tabSize"), Some(&SettingValue::Int(2)));
        assert_eq!(layer.values.get("editor.lineNumbers"), Some(&SettingValue::Text("off".into())));
    }

    #[test]
    fn layer_reports_wrong_types() {
        let dir = tempfile::tempdir().unwrap();
        let layer = read_layer(&file(
            &dir,
            r#"{"editor.tabSize": "x", "editor.insertSpaces": 1, "editor.lineNumbers": "relative", "workbench.sideBar.width": 5, "files.exclude": [1]}"#,
        ));
        assert!(layer.values.is_empty());
        assert_eq!(
            layer.errors,
            [
                "editor.tabSize: expected an integer from 1 to 16",
                "editor.insertSpaces: expected true or false",
                "editor.lineNumbers: expected \"on\" or \"off\"",
                "workbench.sideBar.width: expected an integer from 20 to 80",
                "files.exclude: expected a list of glob patterns",
            ]
        );
    }

    #[test]
    fn layer_reports_parse_errors_with_path_line_and_column() {
        let dir = tempfile::tempdir().unwrap();
        let path = file(&dir, "{\n  \"editor.tabSize\": \n}");
        let layer = read_layer(&path);
        assert!(layer.values.is_empty());
        assert_eq!(layer.errors.len(), 1);
        assert!(layer.errors[0].starts_with(&format!("{}: line 3, column 1: ", path.display())), "{}", layer.errors[0]);
    }

    #[test]
    fn files_exclude_takes_a_list_or_vs_code_object() {
        let dir = tempfile::tempdir().unwrap();
        let layer = read_layer(&file(&dir, r#"{"files.exclude": {"**/target": true, "**/off": false}}"#));
        assert_eq!(layer.values.get("files.exclude"), Some(&SettingValue::List(vec!["**/target".into()])));
        let layer = read_layer(&file(&dir, r#"{"files.exclude": ["a", "b/**"]}"#));
        assert_eq!(layer.values.get("files.exclude"), Some(&SettingValue::List(vec!["a".into(), "b/**".into()])));
        let layer = read_layer(&file(&dir, r#"{"files.exclude": ["a["]}"#));
        assert_eq!(layer.errors.len(), 1);
        assert!(layer.errors[0].starts_with("files.exclude: "), "{}", layer.errors[0]);
    }

    #[test]
    fn workspace_wins_over_user_wins_over_default() {
        let user = tempfile::tempdir().unwrap();
        let work = tempfile::tempdir().unwrap();
        let settings = Settings {
            user: Some(read_layer(&file(&user, r#"{"editor.tabSize": 2, "editor.insertSpaces": false}"#))),
            workspace: read_layer(&file(&work, r#"{"editor.tabSize": 8}"#)),
        };
        let e = settings.effective();
        assert_eq!((e.tab_size, e.insert_spaces, e.trim_trailing_whitespace), (8, false, false));
        assert_eq!(e.exclude, ["**/.git", "**/.svn", "**/.hg", "**/CVS", "**/.DS_Store", "**/Thumbs.db"]);
        let state = settings.state();
        assert_eq!(state.effective.get("editor.tabSize"), Some(&SettingValue::Int(8)));
        assert_eq!(state.effective.get("editor.insertSpaces"), Some(&SettingValue::Bool(false)));
        assert_eq!(state.effective.get("workbench.sideBar.width"), Some(&SettingValue::Int(28)));
        assert_eq!(state.schema.len(), 8);
        let no_user = Settings { user: None, workspace: settings.workspace.clone() };
        assert!(no_user.effective().insert_spaces);
    }

    #[test]
    fn unknown_keys_are_ignored() {
        let dir = tempfile::tempdir().unwrap();
        let layer = read_layer(&file(&dir, r#"{"editor.fontSize": 14, "editor.tabSize": 3}"#));
        assert_eq!(layer.errors, Vec::<String>::new());
        assert_eq!(layer.values.keys().collect::<Vec<_>>(), ["editor.tabSize"]);
    }

    #[test]
    fn schema_is_in_the_designed_order() {
        let keys: Vec<String> = schema().into_iter().map(|s| s.key).collect();
        assert_eq!(
            keys,
            [
                "editor.tabSize",
                "editor.insertSpaces",
                "editor.lineNumbers",
                "files.trimTrailingWhitespace",
                "files.insertFinalNewline",
                "files.exclude",
                "scm.diffDecorations",
                "workbench.sideBar.width",
            ]
        );
    }
}
