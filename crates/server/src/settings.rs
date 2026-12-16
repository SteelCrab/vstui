//! Settings: the schema, the user and workspace `settings.json` files, and
//! the values that apply (default < user < workspace).

use std::collections::BTreeMap;
use std::path::Path;

use serde_json::Value;
use vstui_protocol::{SettingKind, SettingSchema, SettingValue, SettingsLayer, SettingsScope, SettingsState};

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
        user_only: false,
    };
    let user_only = |s: SettingSchema| SettingSchema { user_only: true, ..s };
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
            "editor.formatOnSave",
            "Format On Save",
            "Editor",
            "Format a file with its language server before saving it.",
            SettingKind::Boolean,
            SettingValue::Bool(false),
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
            "files.associations",
            "Associations",
            "Files",
            "Language ids of files by glob pattern, such as {\"*.inc\": \"cpp\"}. A pattern without / matches the file name.",
            SettingKind::Object,
            SettingValue::Object(serde_json::Map::new()),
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
        user_only(def(
            "agents.provider",
            "Provider",
            "Agents",
            "The agent the AGENTS view runs: Claude Code, Codex, or the command in agents.customCommand.",
            options(&["claude", "codex", "custom"]),
            SettingValue::Text("claude".into()),
        )),
        user_only(def(
            "agents.claude.path",
            "Claude Path",
            "Agents",
            "The Claude Code program: a name on PATH or a full path.",
            SettingKind::String,
            SettingValue::Text("claude".into()),
        )),
        user_only(def(
            "agents.claude.permissionMode",
            "Claude Permission Mode",
            "Agents",
            "What Claude Code may do without asking. acceptEdits lets it edit files; default and plan refuse what needs a permission, as nobody can answer here.",
            options(&["default", "acceptEdits", "plan", "bypassPermissions"]),
            SettingValue::Text("acceptEdits".into()),
        )),
        user_only(def(
            "agents.codex.path",
            "Codex Path",
            "Agents",
            "The Codex program: a name on PATH or a full path.",
            SettingKind::String,
            SettingValue::Text("codex".into()),
        )),
        user_only(def(
            "agents.codex.sandbox",
            "Codex Sandbox",
            "Agents",
            "What commands Codex runs may change: read-only, workspace-write (files in the workspace), or danger-full-access (anything).",
            options(&["read-only", "workspace-write", "danger-full-access"]),
            SettingValue::Text("workspace-write".into()),
        )),
        user_only(def(
            "agents.customCommand",
            "Custom Command",
            "Agents",
            "The program and its arguments for the custom provider. It gets the prompt on stdin; its output shows as it arrives.",
            SettingKind::StringList,
            SettingValue::List(Vec::new()),
        )),
        def(
            "agents.includeActiveFile",
            "Include Active File",
            "Agents",
            "Tell the agent which file is open, the cursor line, and the selected text.",
            SettingKind::Boolean,
            SettingValue::Bool(true),
        ),
        user_only(def(
            "vstui.languageServers",
            "Language Servers",
            "Languages",
            "Language servers by language id: {\"rust\": {\"command\": [\"rust-analyzer\"], \"initializationOptions\": {}, \"rootMarkers\": []}}. Entries add to or replace the defaults; null turns one off.",
            SettingKind::Object,
            SettingValue::Object(serde_json::Map::new()),
        )),
        user_only(def(
            "terminal.integrated.shell",
            "Shell",
            "Terminal",
            "The program a new terminal runs: a name on PATH or a full path. Empty: $SHELL, else /bin/sh.",
            SettingKind::String,
            SettingValue::Text(String::new()),
        )),
        user_only(def(
            "terminal.integrated.shellArgs",
            "Shell Args",
            "Terminal",
            "The arguments of the shell, such as [\"-l\"] for a login shell.",
            SettingKind::StringList,
            SettingValue::List(Vec::new()),
        )),
        def(
            "terminal.integrated.cwd",
            "Cwd",
            "Terminal",
            "The folder a new terminal starts in: absolute, or relative to the workspace. Empty: the workspace folder.",
            SettingKind::String,
            SettingValue::Text(String::new()),
        ),
        user_only(def(
            "terminal.integrated.env",
            "Env",
            "Terminal",
            "Environment variables for terminals, such as {\"EDITOR\": \"vim\"}. null removes a variable.",
            SettingKind::Object,
            SettingValue::Object(serde_json::Map::new()),
        )),
        def(
            "terminal.integrated.scrollback",
            "Scrollback",
            "Terminal",
            "The lines a terminal keeps above its screen.",
            int(0, 100_000),
            SettingValue::Int(1000),
        ),
    ]
}

/// A language server's settings: `vstui.languageServers` entries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerConfig {
    /// The program and its arguments.
    pub command: Vec<String>,
    pub initialization_options: Option<Value>,
    /// File names that mark a project's top folder, looked for from the
    /// file's folder up; the workspace folder when empty or none is found.
    pub root_markers: Vec<String>,
}

/// The language servers vstui knows without settings; none when
/// `VSTUI_NO_DEFAULT_LANGUAGE_SERVERS` is set, as tests of the real binary
/// do, so they never start a real server.
fn default_servers() -> BTreeMap<String, ServerConfig> {
    if std::env::var_os("VSTUI_NO_DEFAULT_LANGUAGE_SERVERS").is_some() {
        return BTreeMap::new();
    }
    let server = |command: &[&str]| ServerConfig {
        command: command.iter().map(|c| c.to_string()).collect(),
        initialization_options: None,
        root_markers: Vec::new(),
    };
    let ts = server(&["typescript-language-server", "--stdio"]);
    let json = server(&["vscode-json-language-server", "--stdio"]);
    [
        ("rust", server(&["rust-analyzer"])),
        ("typescript", ts.clone()),
        ("typescriptreact", ts.clone()),
        ("javascript", ts.clone()),
        ("javascriptreact", ts),
        ("python", server(&["pyright-langserver", "--stdio"])),
        ("go", server(&["gopls"])),
        ("c", server(&["clangd"])),
        ("cpp", server(&["clangd"])),
        ("json", json.clone()),
        ("jsonc", json),
    ]
    .into_iter()
    .map(|(id, config)| (id.to_string(), config))
    .collect()
}

/// One `vstui.languageServers` entry; `None` for `null`.
fn server_config(value: &Value) -> Option<Option<ServerConfig>> {
    if value.is_null() {
        return Some(None);
    }
    let object = value.as_object()?;
    let strings = |v: Option<&Value>| -> Option<Vec<String>> {
        match v {
            None => Some(Vec::new()),
            Some(v) => v.as_array()?.iter().map(|i| i.as_str().map(String::from)).collect(),
        }
    };
    let command = strings(object.get("command")).filter(|c| !c.is_empty())?;
    let root_markers = strings(object.get("rootMarkers"))?;
    let initialization_options = object.get("initializationOptions").cloned();
    Some(Some(ServerConfig { command, initialization_options, root_markers }))
}

/// Checks the members of an object setting.
fn validate_object(key: &str, map: &serde_json::Map<String, Value>) -> Result<(), String> {
    match key {
        "files.associations" => match map.values().all(Value::is_string) {
            true => Ok(()),
            false => Err(format!("{key}: expected an object of glob patterns and language ids")),
        },
        "vstui.languageServers" => match map.iter().find(|(_, v)| server_config(v).is_none()) {
            Some((id, _)) => Err(format!("{key}.{id}: expected null or {{\"command\": [program, args…]}}")),
            None => Ok(()),
        },
        "terminal.integrated.env" => match map.values().all(|v| v.is_string() || v.is_null()) {
            true => Ok(()),
            false => Err(format!("{key}: expected an object of variable names and strings or null")),
        },
        _ => Ok(()),
    }
}

fn options(names: &[&str]) -> SettingKind {
    SettingKind::Enum { options: names.iter().map(|n| n.to_string()).collect() }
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
        SettingKind::String => value.as_str().map(|s| SettingValue::Text(s.into())).ok_or_else(|| format!("{key}: expected a string")),
        SettingKind::StringList => value
            .as_array()
            .and_then(|items| items.iter().map(|i| i.as_str().map(String::from)).collect::<Option<Vec<_>>>())
            .map(SettingValue::List)
            .ok_or_else(|| format!("{key}: expected a list of strings")),
        SettingKind::Object => {
            let map = value.as_object().ok_or_else(|| format!("{key}: expected an object"))?;
            validate_object(key, map)?;
            Ok(SettingValue::Object(map.clone()))
        }
    }
}

/// Whether settings files of `scope` may set the setting.
pub fn allowed_in(setting: &SettingSchema, scope: SettingsScope) -> Result<(), String> {
    match (setting.user_only, scope) {
        (true, SettingsScope::Workspace) => Err(format!("{}: can only be set in user settings", setting.key)),
        _ => Ok(()),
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
/// column. Unknown keys are ignored; the last of a repeated key counts. A
/// user-only setting in workspace settings is an error and does not count.
pub fn read_layer(scope: SettingsScope, path: &Path) -> SettingsLayer {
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
        if let Err(error) = allowed_in(setting, scope) {
            layer.errors.push(error);
            continue;
        }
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
    pub agents: AgentSettings,
    pub format_on_save: bool,
    /// `files.associations`: glob pattern and language id.
    pub associations: Vec<(String, String)>,
    /// The defaults with the user's entries over them.
    pub language_servers: BTreeMap<String, ServerConfig>,
    pub terminal: TerminalSettings,
}

/// The `terminal.integrated.*` settings.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TerminalSettings {
    /// Empty: `$SHELL`, else `/bin/sh`.
    pub shell: String,
    pub shell_args: Vec<String>,
    /// Empty: the workspace folder.
    pub cwd: String,
    /// Variables to set, or to remove (`None`).
    pub env: Vec<(String, Option<String>)>,
    pub scrollback: usize,
}

/// The `agents.*` settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentSettings {
    /// `claude`, `codex` or `custom`.
    pub provider: String,
    pub claude_path: String,
    pub permission_mode: String,
    pub codex_path: String,
    /// `--sandbox` of `codex exec`.
    pub codex_sandbox: String,
    pub custom_command: Vec<String>,
    pub include_active_file: bool,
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
        let text = |k: &str| match values.get(k) {
            Some(SettingValue::Text(s)) => s.clone(),
            _ => unreachable!("{k} is a text setting"),
        };
        let list = |k: &str| match values.get(k) {
            Some(SettingValue::List(items)) => items.clone(),
            _ => unreachable!("{k} is a list setting"),
        };
        let agents = AgentSettings {
            provider: text("agents.provider"),
            claude_path: text("agents.claude.path"),
            permission_mode: text("agents.claude.permissionMode"),
            codex_path: text("agents.codex.path"),
            codex_sandbox: text("agents.codex.sandbox"),
            custom_command: list("agents.customCommand"),
            include_active_file: flag("agents.includeActiveFile"),
        };
        let object = |k: &str| match values.get(k) {
            Some(SettingValue::Object(map)) => map.clone(),
            _ => unreachable!("{k} is an object setting"),
        };
        let associations =
            object("files.associations").into_iter().filter_map(|(glob, id)| Some((glob, id.as_str()?.to_string()))).collect();
        let mut language_servers = default_servers();
        for (id, value) in object("vstui.languageServers") {
            match server_config(&value) {
                Some(Some(config)) => {
                    language_servers.insert(id, config);
                }
                Some(None) => {
                    language_servers.remove(&id);
                }
                None => {}
            }
        }
        let terminal = TerminalSettings {
            shell: text("terminal.integrated.shell"),
            shell_args: list("terminal.integrated.shellArgs"),
            cwd: text("terminal.integrated.cwd"),
            env: object("terminal.integrated.env").into_iter().map(|(k, v)| (k, v.as_str().map(String::from))).collect(),
            scrollback: int("terminal.integrated.scrollback"),
        };
        Effective {
            terminal,
            format_on_save: flag("editor.formatOnSave"),
            associations,
            language_servers,
            tab_size: int("editor.tabSize"),
            insert_spaces: flag("editor.insertSpaces"),
            trim_trailing_whitespace: flag("files.trimTrailingWhitespace"),
            insert_final_newline: flag("files.insertFinalNewline"),
            exclude: list("files.exclude"),
            agents,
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
        let layer = read_layer(SettingsScope::User, &dir.path().join("nope/settings.json"));
        assert!(layer.values.is_empty());
        assert!(layer.errors.is_empty());
        assert!(layer.path.ends_with("settings.json"));
    }

    #[test]
    fn layer_reads_known_values() {
        let dir = tempfile::tempdir().unwrap();
        let layer =
            read_layer(SettingsScope::User, &file(&dir, "{\n  // mine\n  \"editor.tabSize\": 2,\n  \"editor.lineNumbers\": \"off\",\n}"));
        assert_eq!(layer.errors, Vec::<String>::new());
        assert_eq!(layer.values.get("editor.tabSize"), Some(&SettingValue::Int(2)));
        assert_eq!(layer.values.get("editor.lineNumbers"), Some(&SettingValue::Text("off".into())));
    }

    #[test]
    fn layer_reports_wrong_types() {
        let dir = tempfile::tempdir().unwrap();
        let layer = read_layer(
            SettingsScope::User,
            &file(
                &dir,
                r#"{"editor.tabSize": "x", "editor.insertSpaces": 1, "editor.lineNumbers": "relative", "workbench.sideBar.width": 5, "files.exclude": [1]}"#,
            ),
        );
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
        let layer = read_layer(SettingsScope::User, &path);
        assert!(layer.values.is_empty());
        assert_eq!(layer.errors.len(), 1);
        assert!(layer.errors[0].starts_with(&format!("{}: line 3, column 1: ", path.display())), "{}", layer.errors[0]);
    }

    #[test]
    fn files_exclude_takes_a_list_or_vs_code_object() {
        let dir = tempfile::tempdir().unwrap();
        let layer = read_layer(SettingsScope::User, &file(&dir, r#"{"files.exclude": {"**/target": true, "**/off": false}}"#));
        assert_eq!(layer.values.get("files.exclude"), Some(&SettingValue::List(vec!["**/target".into()])));
        let layer = read_layer(SettingsScope::User, &file(&dir, r#"{"files.exclude": ["a", "b/**"]}"#));
        assert_eq!(layer.values.get("files.exclude"), Some(&SettingValue::List(vec!["a".into(), "b/**".into()])));
        let layer = read_layer(SettingsScope::User, &file(&dir, r#"{"files.exclude": ["a["]}"#));
        assert_eq!(layer.errors.len(), 1);
        assert!(layer.errors[0].starts_with("files.exclude: "), "{}", layer.errors[0]);
    }

    #[test]
    fn workspace_wins_over_user_wins_over_default() {
        let user = tempfile::tempdir().unwrap();
        let work = tempfile::tempdir().unwrap();
        let settings = Settings {
            user: Some(read_layer(SettingsScope::User, &file(&user, r#"{"editor.tabSize": 2, "editor.insertSpaces": false}"#))),
            workspace: read_layer(SettingsScope::Workspace, &file(&work, r#"{"editor.tabSize": 8}"#)),
        };
        let e = settings.effective();
        assert_eq!((e.tab_size, e.insert_spaces, e.trim_trailing_whitespace), (8, false, false));
        assert_eq!(e.exclude, ["**/.git", "**/.svn", "**/.hg", "**/CVS", "**/.DS_Store", "**/Thumbs.db"]);
        let state = settings.state();
        assert_eq!(state.effective.get("editor.tabSize"), Some(&SettingValue::Int(8)));
        assert_eq!(state.effective.get("editor.insertSpaces"), Some(&SettingValue::Bool(false)));
        assert_eq!(state.effective.get("workbench.sideBar.width"), Some(&SettingValue::Int(28)));
        assert_eq!(state.schema.len(), 23);
        let no_user = Settings { user: None, workspace: settings.workspace.clone() };
        assert!(no_user.effective().insert_spaces);
    }

    #[test]
    fn unknown_keys_are_ignored() {
        let dir = tempfile::tempdir().unwrap();
        let layer = read_layer(SettingsScope::User, &file(&dir, r#"{"editor.fontSize": 14, "editor.tabSize": 3}"#));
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
                "editor.formatOnSave",
                "files.trimTrailingWhitespace",
                "files.insertFinalNewline",
                "files.exclude",
                "files.associations",
                "scm.diffDecorations",
                "workbench.sideBar.width",
                "agents.provider",
                "agents.claude.path",
                "agents.claude.permissionMode",
                "agents.codex.path",
                "agents.codex.sandbox",
                "agents.customCommand",
                "agents.includeActiveFile",
                "vstui.languageServers",
                "terminal.integrated.shell",
                "terminal.integrated.shellArgs",
                "terminal.integrated.cwd",
                "terminal.integrated.env",
                "terminal.integrated.scrollback",
            ]
        );
    }

    #[test]
    fn user_only_settings_are_ignored_in_workspace_settings() {
        let dir = tempfile::tempdir().unwrap();
        let text = r#"{"agents.customCommand": ["sh"], "agents.provider": "custom", "agents.claude.path": "/x", "agents.codex.path": "/y",
            "agents.claude.permissionMode": "plan", "agents.codex.sandbox": "read-only", "agents.includeActiveFile": false}"#;
        let layer = read_layer(SettingsScope::Workspace, &file(&dir, text));
        assert_eq!(layer.values.keys().collect::<Vec<_>>(), ["agents.includeActiveFile"]);
        let keys = ["customCommand", "provider", "claude.path", "codex.path", "claude.permissionMode", "codex.sandbox"];
        let errors: Vec<String> = keys.iter().map(|k| format!("agents.{k}: can only be set in user settings")).collect();
        assert_eq!(layer.errors, errors);
        let layer = read_layer(SettingsScope::User, &file(&dir, text));
        assert_eq!((layer.values.len(), layer.errors.len()), (7, 0));
        let user_only: Vec<String> = schema().into_iter().filter(|s| s.user_only).map(|s| s.key).collect();
        let expected = [
            "agents.provider",
            "agents.claude.path",
            "agents.claude.permissionMode",
            "agents.codex.path",
            "agents.codex.sandbox",
            "agents.customCommand",
            "vstui.languageServers",
            "terminal.integrated.shell",
            "terminal.integrated.shellArgs",
            "terminal.integrated.env",
        ];
        assert_eq!(user_only, expected);
    }

    #[test]
    fn string_and_string_list_settings() {
        let dir = tempfile::tempdir().unwrap();
        let layer = read_layer(
            SettingsScope::User,
            &file(&dir, r#"{"agents.claude.path": "/opt/claude", "agents.customCommand": ["sh", "-c", "echo, hi"]}"#),
        );
        assert_eq!(layer.errors, Vec::<String>::new());
        assert_eq!(layer.values.get("agents.claude.path"), Some(&SettingValue::Text("/opt/claude".into())));
        assert_eq!(layer.values.get("agents.customCommand"), Some(&SettingValue::List(vec!["sh".into(), "-c".into(), "echo, hi".into()])));
        let layer = read_layer(
            SettingsScope::User,
            &file(&dir, r#"{"agents.claude.path": 1, "agents.customCommand": "sh", "agents.codex.path": ["x"]}"#),
        );
        assert!(layer.values.is_empty());
        assert_eq!(
            layer.errors,
            [
                "agents.claude.path: expected a string",
                "agents.customCommand: expected a list of strings",
                "agents.codex.path: expected a string",
            ]
        );
        let layer = read_layer(SettingsScope::User, &file(&dir, r#"{"agents.customCommand": ["sh", 2]}"#));
        assert_eq!(layer.errors, ["agents.customCommand: expected a list of strings"]);
    }

    #[test]
    fn agents_settings_apply() {
        let user = tempfile::tempdir().unwrap();
        let work = tempfile::tempdir().unwrap();
        let settings = Settings { user: None, workspace: read_layer(SettingsScope::Workspace, &work.path().join("none.json")) };
        let a = settings.effective().agents;
        assert_eq!(a.provider, "claude");
        assert_eq!(a.claude_path, "claude");
        assert_eq!(a.permission_mode, "acceptEdits");
        assert_eq!(a.codex_path, "codex");
        assert!(a.custom_command.is_empty());
        assert!(a.include_active_file);
        assert_eq!(a.codex_sandbox, "workspace-write");
        let settings = Settings {
            user: Some(read_layer(
                SettingsScope::User,
                &file(
                    &user,
                    r#"{"agents.provider": "custom", "agents.customCommand": ["cat"], "agents.claude.path": "/bin/fake", "agents.claude.permissionMode": "plan", "agents.codex.sandbox": "read-only"}"#,
                ),
            )),
            workspace: read_layer(SettingsScope::Workspace, &file(&work, r#"{"agents.includeActiveFile": false}"#)),
        };
        let a = settings.effective().agents;
        assert_eq!((a.provider.as_str(), a.claude_path.as_str(), a.permission_mode.as_str()), ("custom", "/bin/fake", "plan"));
        assert_eq!(a.codex_sandbox, "read-only");
        assert_eq!(a.custom_command, ["cat"]);
        assert!(!a.include_active_file);
        let layer =
            read_layer(SettingsScope::User, &file(&work, r#"{"agents.provider": "copilot", "agents.claude.permissionMode": "yolo"}"#));
        assert_eq!(
            layer.errors,
            [
                "agents.provider: expected \"claude\", \"codex\" or \"custom\"",
                "agents.claude.permissionMode: expected \"default\", \"acceptEdits\", \"plan\" or \"bypassPermissions\"",
            ]
        );
    }

    #[test]
    fn language_settings_apply() {
        let user = tempfile::tempdir().unwrap();
        let work = tempfile::tempdir().unwrap();
        let none = Settings { user: None, workspace: read_layer(SettingsScope::Workspace, &work.path().join("none.json")) };
        let e = none.effective();
        assert!(!e.format_on_save);
        assert!(e.associations.is_empty());
        let rust = &e.language_servers["rust"];
        assert_eq!(rust.command, ["rust-analyzer"]);
        assert_eq!(e.language_servers["typescriptreact"].command, ["typescript-language-server", "--stdio"]);
        assert_eq!(e.language_servers["cpp"].command, ["clangd"]);
        let text = r#"{"editor.formatOnSave": true, "files.associations": {"*.inc": "cpp"},
            "vstui.languageServers": {"rust": {"command": ["ra", "--x"], "initializationOptions": {"a": 1}, "rootMarkers": ["Cargo.toml"]},
                "python": null, "lua": {"command": ["lua-ls"]}}}"#;
        let settings = Settings { user: Some(read_layer(SettingsScope::User, &file(&user, text))), workspace: none.workspace.clone() };
        assert_eq!(settings.user.as_ref().unwrap().errors, Vec::<String>::new());
        let e = settings.effective();
        assert!(e.format_on_save);
        assert_eq!(e.associations, [("*.inc".to_string(), "cpp".to_string())]);
        let rust = &e.language_servers["rust"];
        assert_eq!(rust.command, ["ra", "--x"]);
        assert_eq!(rust.initialization_options, Some(serde_json::json!({"a": 1})));
        assert_eq!(rust.root_markers, ["Cargo.toml"]);
        assert!(!e.language_servers.contains_key("python"), "null turns a default off");
        assert_eq!(e.language_servers["lua"].command, ["lua-ls"]);
        assert_eq!(e.language_servers["go"].command, ["gopls"]);
    }

    #[test]
    fn language_settings_are_checked() {
        let dir = tempfile::tempdir().unwrap();
        let text = r#"{"files.associations": {"*.x": 1}, "vstui.languageServers": {"rust": {"command": []}}}"#;
        let layer = read_layer(SettingsScope::User, &file(&dir, text));
        assert!(layer.values.is_empty());
        assert_eq!(
            layer.errors,
            [
                "files.associations: expected an object of glob patterns and language ids",
                "vstui.languageServers.rust: expected null or {\"command\": [program, args…]}",
            ]
        );
        let layer = read_layer(SettingsScope::Workspace, &file(&dir, r#"{"vstui.languageServers": {}, "files.associations": {}}"#));
        assert_eq!(layer.errors, ["vstui.languageServers: can only be set in user settings"]);
        assert_eq!(layer.values.keys().collect::<Vec<_>>(), ["files.associations"]);
    }

    #[test]
    fn terminal_settings_apply() {
        let user = tempfile::tempdir().unwrap();
        let work = tempfile::tempdir().unwrap();
        let none = Settings { user: None, workspace: read_layer(SettingsScope::Workspace, &work.path().join("none.json")) };
        let t = none.effective().terminal;
        assert_eq!((t.shell.as_str(), t.shell_args.len(), t.cwd.as_str(), t.env.len(), t.scrollback), ("", 0, "", 0, 1000));
        let text = r#"{"terminal.integrated.shell": "/bin/sh", "terminal.integrated.shellArgs": ["-i"],
            "terminal.integrated.env": {"A": "1", "B": null}, "terminal.integrated.cwd": "sub", "terminal.integrated.scrollback": 50}"#;
        let settings = Settings { user: Some(read_layer(SettingsScope::User, &file(&user, text))), workspace: none.workspace.clone() };
        assert_eq!(settings.user.as_ref().unwrap().errors, Vec::<String>::new());
        let t = settings.effective().terminal;
        assert_eq!(
            (t.shell.as_str(), t.shell_args.as_slice(), t.cwd.as_str(), t.scrollback),
            ("/bin/sh", &["-i".to_string()][..], "sub", 50)
        );
        assert_eq!(t.env, [("A".to_string(), Some("1".to_string())), ("B".to_string(), None)]);
    }

    #[test]
    fn terminal_settings_are_checked() {
        let dir = tempfile::tempdir().unwrap();
        let text = r#"{"terminal.integrated.env": {"A": 1}, "terminal.integrated.scrollback": -1}"#;
        let layer = read_layer(SettingsScope::User, &file(&dir, text));
        assert!(layer.values.is_empty());
        assert_eq!(
            layer.errors,
            [
                "terminal.integrated.env: expected an object of variable names and strings or null",
                "terminal.integrated.scrollback: expected an integer from 0 to 100000",
            ]
        );
        let text = r#"{"terminal.integrated.shell": "/x", "terminal.integrated.shellArgs": [], "terminal.integrated.env": {},
            "terminal.integrated.cwd": "a", "terminal.integrated.scrollback": 10}"#;
        let layer = read_layer(SettingsScope::Workspace, &file(&dir, text));
        assert_eq!(layer.values.keys().collect::<Vec<_>>(), ["terminal.integrated.cwd", "terminal.integrated.scrollback"]);
        assert_eq!(
            layer.errors,
            ["shell", "shellArgs", "env"].map(|k| format!("terminal.integrated.{k}: can only be set in user settings"))
        );
    }
}
