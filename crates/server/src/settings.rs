//! Settings: the schema, the user and workspace `settings.json` files, and
//! the values that apply (default < user < workspace).

use std::collections::BTreeMap;
use std::path::Path;

use serde_json::Value;
use vstui_protocol::{RemoteSshSettings, SettingKind, SettingSchema, SettingValue, SettingsLayer, SettingsScope, SettingsState};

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
            "editor.formatOnType",
            "Format On Type",
            "Editor",
            "Controls whether the editor should automatically format the line after typing.",
            SettingKind::Boolean,
            SettingValue::Bool(false),
        ),
        def(
            "editor.formatOnPaste",
            "Format On Paste",
            "Editor",
            "Controls whether the editor should automatically format the pasted content. A formatter must be available and the formatter should be able to format a range in a document.",
            SettingKind::Boolean,
            SettingValue::Bool(false),
        ),
        def(
            "editor.codeActionsOnSave",
            "Code Actions On Save",
            "Editor",
            "Code action kinds to run when a file is saved, before format on save, such as {\"source.organizeImports\": \"explicit\"}. \"explicit\" and \"always\" run them on every save (vstui has no auto save); \"never\" does not.",
            SettingKind::Object,
            SettingValue::Object(serde_json::Map::new()),
        ),
        def(
            "editor.tabCompletion",
            "Tab Completion",
            "Editor",
            "Tab inserts the snippet whose prefix is the word before the cursor. \"on\" also accepts the selected suggestion; \"onlySnippets\" only inserts snippets.",
            SettingKind::Enum { options: vec!["off".into(), "on".into(), "onlySnippets".into()] },
            SettingValue::Text("off".into()),
        ),
        def(
            "editor.folding",
            "Folding",
            "Editor",
            "Controls whether the editor has code folding enabled.",
            SettingKind::Boolean,
            SettingValue::Bool(true),
        ),
        def(
            "editor.foldingStrategy",
            "Folding Strategy",
            "Editor",
            "Controls the strategy for computing folding ranges. \"auto\" uses the ranges of a language server or an extension when there are some, else indentation; \"indentation\" always uses indentation.",
            SettingKind::Enum { options: vec!["auto".into(), "indentation".into()] },
            SettingValue::Text("auto".into()),
        ),
        def(
            "editor.showFoldingControls",
            "Show Folding Controls",
            "Editor",
            "Controls when the folding controls on the gutter are shown. \"mouseover\" shows the controls of folded ranges always and the others while the mouse is over the gutter.",
            SettingKind::Enum { options: vec!["always".into(), "never".into(), "mouseover".into()] },
            SettingValue::Text("mouseover".into()),
        ),
        def(
            "editor.foldingMaximumRegions",
            "Folding Maximum Regions",
            "Editor",
            "The maximum number of foldable regions. Increasing this value may result in the editor becoming less responsive when the current source has a large number of foldable regions.",
            int(10, 65000),
            SettingValue::Int(5000),
        ),
        def(
            "editor.lightbulb.enabled",
            "Lightbulb: Enabled",
            "Editor",
            "Enables the Code Action lightbulb in the editor. \"onCode\" shows it when the cursor is on a line with code; \"on\" also on empty lines.",
            options(&["off", "onCode", "on"]),
            SettingValue::Text("onCode".into()),
        ),
        def(
            "editor.parameterHints.enabled",
            "Parameter Hints: Enabled",
            "Editor",
            "Enables a pop-up that shows parameter documentation and type information as you type.",
            SettingKind::Boolean,
            SettingValue::Bool(true),
        ),
        def(
            "editor.parameterHints.cycle",
            "Parameter Hints: Cycle",
            "Editor",
            "Controls whether the parameter hints menu cycles or closes when reaching the end of the list.",
            SettingKind::Boolean,
            SettingValue::Bool(true),
        ),
        def(
            "editor.occurrencesHighlight",
            "Occurrences Highlight",
            "Editor",
            "Controls whether the editor should highlight semantic symbol occurrences. \"multiFile\" highlights in the current file only, as \"singleFile\".",
            options(&["off", "singleFile", "multiFile"]),
            SettingValue::Text("singleFile".into()),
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
            "diffEditor.renderSideBySide",
            "Render Side By Side",
            "Diff Editor",
            "Show the original and modified files side by side.",
            SettingKind::Boolean,
            SettingValue::Bool(true),
        ),
        def(
            "diffEditor.useInlineViewWhenSpaceIsLimited",
            "Use Inline View When Space Is Limited",
            "Diff Editor",
            "Switch to an inline comparison in narrow editors.",
            SettingKind::Boolean,
            SettingValue::Bool(true),
        ),
        def(
            "diffEditor.ignoreTrimWhitespace",
            "Ignore Trim Whitespace",
            "Diff Editor",
            "Ignore leading and trailing whitespace when comparing lines.",
            SettingKind::Boolean,
            SettingValue::Bool(true),
        ),
        def(
            "git.openDiffOnClick",
            "Open Diff On Click",
            "Git",
            "Show a comparison when opening a file from Source Control.",
            SettingKind::Boolean,
            SettingValue::Bool(true),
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
        def(
            "workbench.colorTheme",
            "Color Theme",
            "Workbench",
            "The color theme: Dark Modern, Light Modern, Dark+, Light+, High Contrast Dark, or a theme of an extension. Preferences: Color Theme (Ctrl+K Ctrl+T) previews them.",
            SettingKind::String,
            SettingValue::Text("Dark Modern".into()),
        ),
        user_only(def(
            "workbench.chatAppearance",
            "Chat",
            "Workbench",
            "Icon size, toolbar position, accent color and chat width.",
            SettingKind::Object,
            SettingValue::Object(serde_json::Map::new()),
        )),
        // User-only: the history is the user's own, in the user settings
        // folder, and a cloned repository must not erase it with a 0.
        user_only(def(
            "workbench.commandPalette.history",
            "Command Palette: History",
            "Workbench",
            "Controls the number of recently used commands to keep in history for the command palette. Set to 0 to disable command history.",
            int(0, 1000),
            SettingValue::Int(50),
        )),
        def(
            "workbench.commandPalette.preserveInput",
            "Command Palette: Preserve Input",
            "Workbench",
            "Controls whether the last typed input to the command palette should be restored when opening it the next time.",
            SettingKind::Boolean,
            SettingValue::Bool(false),
        ),
        user_only(def(
            "update.auto",
            "Automatic Updates",
            "Workbench",
            "Automatically install new vstui releases. Restart vstui to use the new version.",
            SettingKind::Boolean,
            SettingValue::Bool(true),
        )),
        def(
            "breadcrumbs.enabled",
            "Enabled",
            "Breadcrumbs",
            "Enable/disable navigation breadcrumbs.",
            SettingKind::Boolean,
            SettingValue::Bool(true),
        ),
        def(
            "breadcrumbs.filePath",
            "File Path",
            "Breadcrumbs",
            "Controls whether and how file paths are shown in the breadcrumbs view. \"last\" shows only the file.",
            SettingKind::Enum { options: vec!["on".into(), "off".into(), "last".into()] },
            SettingValue::Text("on".into()),
        ),
        def(
            "breadcrumbs.symbolPath",
            "Symbol Path",
            "Breadcrumbs",
            "Controls whether and how symbols are shown in the breadcrumbs view. \"last\" shows only the innermost symbol.",
            SettingKind::Enum { options: vec!["on".into(), "off".into(), "last".into()] },
            SettingValue::Text("on".into()),
        ),
        user_only(def(
            "agents.provider",
            "Provider",
            "Agents",
            "Choose Claude Code, Codex, Antigravity, OpenCode, or the command in agents.customCommand.",
            options(&["claude", "codex", "antigravity", "opencode", "custom"]),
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
            "agents.antigravity.path",
            "Antigravity Path",
            "Agents",
            "The Antigravity CLI program (agy) on PATH or its full path.",
            SettingKind::String,
            SettingValue::Text("agy".into()),
        )),
        user_only(def(
            "agents.opencode.path",
            "OpenCode Path",
            "Agents",
            "The OpenCode CLI program on PATH or its full path.",
            SettingKind::String,
            SettingValue::Text("opencode".into()),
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
            "vstui.debugAdapters",
            "Debug Adapters",
            "Debug",
            "Debug adapters by launch.json type: {\"lldb\": {\"command\": [\"lldb-dap\"]}} for stdio, {\"port\": 4711} to connect, or both \
             (with port 0 the adapter picks its port and prints \"listening at host:port\", as dlv does; ${port} in the command is the port). Entries add to or replace the defaults (lldb, debugpy, go); null turns one off.",
            SettingKind::Object,
            SettingValue::Object(serde_json::Map::new()),
        )),
        def(
            "debug.onTaskErrors",
            "On Task Errors",
            "Debug",
            "What to do when the preLaunchTask fails or finds errors: \"prompt\" asks, \"debugAnyway\" ignores them, \"showErrors\" shows PROBLEMS and does not debug, \"abort\" does not debug.",
            SettingKind::Enum { options: vec!["debugAnyway".into(), "showErrors".into(), "prompt".into(), "abort".into()] },
            SettingValue::Text("prompt".into()),
        ),
        def(
            "markdown.preview.breaks",
            "Breaks",
            "Markdown",
            "A line break in a paragraph breaks the line in the Markdown preview.",
            SettingKind::Boolean,
            SettingValue::Bool(false),
        ),
        def(
            "markdown.preview.linkify",
            "Linkify",
            "Markdown",
            "Text that looks like a URL becomes a link in the Markdown preview.",
            SettingKind::Boolean,
            SettingValue::Bool(true),
        ),
        def(
            "markdown.preview.typographer",
            "Typographer",
            "Markdown",
            "Smart quotes and dashes in the Markdown preview.",
            SettingKind::Boolean,
            SettingValue::Bool(false),
        ),
        def(
            "markdown.preview.scrollPreviewWithEditor",
            "Scroll Preview With Editor",
            "Markdown",
            "Scrolling the Markdown editor scrolls the preview to the same place.",
            SettingKind::Boolean,
            SettingValue::Bool(true),
        ),
        def(
            "markdown.preview.scrollEditorWithPreview",
            "Scroll Editor With Preview",
            "Markdown",
            "Scrolling the Markdown preview scrolls the editor to the same place.",
            SettingKind::Boolean,
            SettingValue::Bool(true),
        ),
        def(
            "markdown.preview.markEditorSelection",
            "Mark Editor Selection",
            "Markdown",
            "Mark the block of the editor's cursor line in the Markdown preview.",
            SettingKind::Boolean,
            SettingValue::Bool(true),
        ),
        def(
            "markdown.preview.doubleClickToSwitchToEditor",
            "Double Click To Switch To Editor",
            "Markdown",
            "A double click in the Markdown preview opens the editor at that line.",
            SettingKind::Boolean,
            SettingValue::Bool(true),
        ),
        def(
            "markdown.preview.openMarkdownLinks",
            "Open Markdown Links",
            "Markdown",
            "Where a link to another Markdown file opens from the preview: \"inPreview\" shows it in the preview, \"inEditor\" opens it in an editor.",
            SettingKind::Enum { options: vec!["inPreview".into(), "inEditor".into()] },
            SettingValue::Text("inPreview".into()),
        ),
        def(
            "markdown.previewFrontMatter",
            "Preview Front Matter",
            "Markdown",
            "How the Markdown preview shows YAML front matter: \"hide\" leaves it out, \"show\" shows it as a code block.",
            SettingKind::Enum { options: vec!["hide".into(), "show".into()] },
            SettingValue::Text("hide".into()),
        ),
        def(
            "markdown.math.enabled",
            "Math",
            "Markdown",
            "Show $…$ and $$…$$ math in the Markdown preview in a style of its own (as TeX source).",
            SettingKind::Boolean,
            SettingValue::Bool(true),
        ),
        user_only(def(
            "security.workspace.trust.enabled",
            "Workspace Trust",
            "Security",
            "Ask before running code from a folder: language servers start only in trusted folders. When off, every folder is trusted. \
             In a remote window, the trusted folders are kept on the remote host.",
            SettingKind::Boolean,
            SettingValue::Bool(true),
        )),
        user_only(def(
            "remote.SSH.path",
            "Path",
            "Remote",
            "The ssh program for Remote-SSH: a name on PATH or a full path. Only the user settings on this machine count.",
            SettingKind::String,
            SettingValue::Text("ssh".into()),
        )),
        user_only(def(
            "remote.SSH.configFile",
            "Config File",
            "Remote",
            "The SSH config file with the hosts to list and connect to. Empty means ~/.ssh/config; a relative path is under the home folder.",
            SettingKind::String,
            SettingValue::Text(String::new()),
        )),
        user_only(def(
            "remote.SSH.serverPath",
            "Server Path",
            "Remote",
            "Where vstui-server is on the remote host. The remote shell expands ~.",
            SettingKind::String,
            SettingValue::Text("~/.vstui/bin/vstui-server".into()),
        )),
        user_only(def(
            "remote.SSH.installServer",
            "Install Server",
            "Remote",
            "Check for the latest stable vstui-server on each SSH connection and install it if needed.",
            SettingKind::Boolean,
            SettingValue::Bool(true),
        )),
        user_only(def(
            "extensions.gallery.serviceUrl",
            "Gallery Service URL",
            "Extensions",
            "The Open VSX API that the EXTENSIONS view searches and installs from.",
            SettingKind::String,
            SettingValue::Text("https://open-vsx.org/api".into()),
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

/// The largest integer a JavaScript number holds exactly: the bound of an
/// extension's integer setting without one.
pub const MAX_SAFE_INTEGER: i64 = (1 << 53) - 1;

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

/// The language servers vstui knows without settings.
fn default_servers() -> BTreeMap<String, ServerConfig> {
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

const CHAT_ACTIONS: [&str; 6] = ["new", "chats", "chat", "git", "host", "menu"];

/// Checks one optional field. Omitted fields are inherited from the selected theme.
fn validate_chat_option(field: &str, value: &Value) -> Result<(), String> {
    let integer = |min: u64, max: u64| match value.as_u64() {
        Some(n) if (min..=max).contains(&n) => Ok(()),
        _ => Err(format!("expected an integer from {min} to {max}")),
    };
    let choice = |options: &[&str]| match value.as_str() {
        Some(name) if options.contains(&name) => Ok(()),
        _ => Err(format!("expected {}", one_of(options))),
    };
    match field {
        "fontFamily" => match value.as_str() {
            Some(name) if name == name.trim()
                && name.chars().count() <= 96
                && name.starts_with(char::is_alphanumeric)
                && name.chars().all(|c| c.is_alphanumeric() || " ._-".contains(c)) => Ok(()),
            _ => Err("expected a font family name".into()),
        },
        "fontScale" => integer(85, 120),
        "iconSize" | "dockSize" => integer(2, 4),
        "sidebarWidth" => integer(5, 32),
        "iconGap" | "dockGap" => integer(0, 5),
        "headerHeight" => integer(1, 5),
        "chatWidth" => integer(40, 160),
        "chatPadding" => integer(0, 12),
        "messagePadding" | "composerPadding" => integer(0, 8),
        "composerMargin" => integer(0, 6),
        "iconStyle" => choice(&["line", "solid", "duo", "puppy", "cat", "folded", "penguin", "crab", "monkey", "snowman"]),
        "toolbar" => choice(&["top", "center", "bottom", "dock"]),
        "sidebarPosition" => choice(&["top", "center", "bottom"]),
        "chatAlign" | "dockAlign" => choice(&["left", "center", "right"]),
        "userAlign" => choice(&["left", "right"]),
        "welcomePosition" => choice(&["center", "bottom"]),
        "showBadge" | "showBranch" | "showProject" | "showMascot" | "animateMascot" | "showGames" | "showQuickActions" | "showAgentName"
        | "showPlaceholder" | "showProvider" | "showContext" | "showSendButton" | "userBubble" | "groupChatsByProject" | "showMachines"
        | "showSnow" | "showWinterScene" => match value {
            Value::Bool(_) => Ok(()),
            _ => Err("expected true or false".into()),
        },
        "accent" => match value.as_str() {
            Some("coral" | "blue" | "green" | "violet" | "gold") => Ok(()),
            Some(color) if color.len() == 7 && color.starts_with('#') && color[1..].bytes().all(|b| b.is_ascii_hexdigit()) => Ok(()),
            _ => Err("expected coral, blue, green, violet, gold or #RRGGBB".into()),
        },
        "iconOrder" => {
            let complete = value.as_array().is_some_and(|items| {
                // The UI inserts Host before the pinned action in older settings.
                let legacy = items.len() + 1 == CHAT_ACTIONS.len();
                (legacy || items.len() == CHAT_ACTIONS.len())
                    && CHAT_ACTIONS.into_iter().all(|action| (legacy && action == "host") || items.iter().any(|item| item == action))
            });
            if complete { Ok(()) } else { Err("expected new, chats, chat, git, host and menu exactly once each".into()) }
        }
        _ => Err("unknown chat appearance option".into()),
    }
}

/// Checks the members of an object setting.
fn validate_object(key: &str, map: &serde_json::Map<String, Value>) -> Result<(), String> {
    match key {
        "workbench.chatAppearance" => {
            for (field, value) in map {
                if field == "iconStyles" {
                    let icons = value.as_object().ok_or_else(|| format!("{key}.{field}: expected an object"))?;
                    for (icon, style) in icons {
                        if icon != "mark" && !CHAT_ACTIONS.contains(&icon.as_str()) {
                            return Err(format!("{key}.{field}.{icon}: unknown icon"));
                        }
                        validate_chat_option("iconStyle", style).map_err(|reason| format!("{key}.{field}.{icon}: {reason}"))?;
                    }
                } else {
                    validate_chat_option(field, value).map_err(|reason| format!("{key}.{field}: {reason}"))?;
                }
            }
            Ok(())
        }
        "files.associations" => match map.values().all(Value::is_string) {
            true => Ok(()),
            false => Err(format!("{key}: expected an object of glob patterns and language ids")),
        },
        "vstui.languageServers" => match map.iter().find(|(_, v)| server_config(v).is_none()) {
            Some((id, _)) => Err(format!("{key}.{id}: expected null or {{\"command\": [program, args…]}}")),
            None => Ok(()),
        },
        "vstui.debugAdapters" => match map.iter().find(|(_, v)| crate::debug::adapters::parse(v).is_none()) {
            Some((id, _)) => Err(format!("{key}.{id}: expected null or {{\"command\": [program, args…]}}, {{\"port\": n}} or both")),
            None => Ok(()),
        },
        "editor.codeActionsOnSave" => {
            let valid = |v: &Value| v.is_boolean() || matches!(v.as_str(), Some("explicit" | "always" | "never"));
            match map.iter().find(|(_, v)| !valid(v)) {
                Some((kind, _)) => Err(format!("{key}.{kind}: expected \"explicit\", \"always\", \"never\" or a boolean")),
                None => Ok(()),
            }
        }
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

/// The built-in setting with `key`, if there is one.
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
        SettingKind::Integer { min, max } => value.as_i64().filter(|n| (min..=max).contains(&n)).map(SettingValue::Int).ok_or_else(|| {
            let min = Some(*min).filter(|m| *m > -MAX_SAFE_INTEGER);
            let max = Some(*max).filter(|m| *m < MAX_SAFE_INTEGER);
            format!("{key}: expected an integer{}", bounds(min, max))
        }),
        SettingKind::Number { min, max } => value
            .as_f64()
            .filter(|n| min.is_none_or(|m| *n >= m) && max.is_none_or(|m| *n <= m))
            .map(SettingValue::Number)
            .ok_or_else(|| format!("{key}: expected a number{}", bounds(*min, *max))),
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

/// ` from 1 to 9`, ` of at least 1`, ` of at most 9`, or nothing.
fn bounds<T: std::fmt::Display>(min: Option<T>, max: Option<T>) -> String {
    match (min, max) {
        (Some(min), Some(max)) => format!(" from {min} to {max}"),
        (Some(min), None) => format!(" of at least {min}"),
        (None, Some(max)) => format!(" of at most {max}"),
        (None, None) => String::new(),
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
fn one_of(options: &[impl std::fmt::Display]) -> String {
    let quoted: Vec<String> = options.iter().map(|o| format!("\"{o}\"")).collect();
    match quoted.split_last() {
        Some((last, rest)) if !rest.is_empty() => format!("{} or {last}", rest.join(", ")),
        _ => quoted.concat(),
    }
}

/// [`read_layer_of`] with the built-in settings.
pub fn read_layer(scope: SettingsScope, path: &Path) -> SettingsLayer {
    read_layer_of(&schema(), scope, path)
}

/// Reads one `settings.json` with the settings of `schema`. A missing file
/// is an empty layer; a file that does not parse has no values and one
/// error with its path, line and column. Unknown keys are ignored; the
/// last of a repeated key counts. A user-only setting in workspace
/// settings is an error and does not count. A value of `.vscode/settings.json`
/// that VS Code takes but vstui does not, such as `"relative"` line numbers,
/// is ignored without an error: the file is VS Code's.
fn read_layer_of(schema: &[SettingSchema], scope: SettingsScope, path: &Path) -> SettingsLayer {
    let vscode = path.parent().and_then(Path::file_name).is_some_and(|name| name == ".vscode");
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
            Err(_) if vscode => {}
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
    /// `security.workspace.trust.enabled`.
    pub trust_enabled: bool,
    pub terminal: TerminalSettings,
    /// `vstui.debugAdapters` as the user wrote it; see `debug::adapters`.
    pub debug_adapters: serde_json::Map<String, Value>,
    pub folding: FoldingSettings,
}

/// `editor.folding`, `editor.foldingStrategy` and `editor.foldingMaximumRegions`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FoldingSettings {
    pub enabled: bool,
    /// `editor.foldingStrategy` is "indentation": providers are left out.
    pub indentation_only: bool,
    pub max_regions: usize,
}

impl Default for FoldingSettings {
    fn default() -> Self {
        Self { enabled: true, indentation_only: false, max_regions: 5000 }
    }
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
    /// The provider selected in user settings.
    pub provider: String,
    pub claude_path: String,
    pub permission_mode: String,
    pub codex_path: String,
    /// `--sandbox` of `codex exec`.
    pub codex_sandbox: String,
    pub antigravity_path: String,
    pub opencode_path: String,
    pub custom_command: Vec<String>,
    pub include_active_file: bool,
}

/// The `remote.SSH.*` settings of a user layer, else their defaults. They
/// belong to the machine the UI runs on, so only the user layer counts.
pub fn remote(user: Option<&SettingsLayer>) -> RemoteSshSettings {
    let value = |key: &str| {
        let set = user.and_then(|u| u.values.get(key)).cloned();
        set.or_else(|| find(key).map(|s| s.default))
    };
    let text = |key: &str| match value(key) {
        Some(SettingValue::Text(s)) => s,
        _ => unreachable!("{key} is a text setting"),
    };
    RemoteSshSettings {
        path: text("remote.SSH.path"),
        config_file: text("remote.SSH.configFile"),
        server_path: text("remote.SSH.serverPath"),
        install_server: matches!(value("remote.SSH.installServer"), Some(SettingValue::Bool(true))),
    }
}

/// `workbench.commandPalette.history` of the user settings: how many
/// commands the command history keeps (0: none).
pub fn command_history_limit(user: Option<&SettingsLayer>) -> u32 {
    const KEY: &str = "workbench.commandPalette.history";
    let value = user.and_then(|u| u.values.get(KEY)).cloned().or_else(|| find(KEY).map(|s| s.default));
    match value {
        Some(SettingValue::Int(n)) => n.clamp(0, u32::MAX.into()) as u32,
        _ => unreachable!("{KEY} is a number setting"),
    }
}

/// The layers: user settings, when the server has a folder for them, and
/// workspace settings, with `.vscode/settings.json` under them when both
/// workspace files exist; and the settings extensions contribute.
#[derive(Debug, Clone, Default)]
pub struct Settings {
    pub user: Option<SettingsLayer>,
    pub workspace: SettingsLayer,
    pub workspace_base: Option<SettingsLayer>,
    /// `vstui.languageServers` starts from vstui's defaults. The binary
    /// turns them on (see main.rs); tests leave them off, so no test
    /// starts a real server.
    pub default_language_servers: bool,
    contributed: Vec<SettingSchema>,
}

impl Settings {
    /// Every setting: the built-in ones, then the contributed ones.
    pub fn schema(&self) -> Vec<SettingSchema> {
        schema().into_iter().chain(self.contributed.iter().cloned()).collect()
    }

    /// The setting with `key`, if there is one.
    pub fn find(&self, key: &str) -> Option<SettingSchema> {
        self.schema().into_iter().find(|s| s.key == key)
    }

    /// Sets the settings extensions contribute, in place of the earlier
    /// ones. A key that is already a setting is left out. The layers are
    /// not read again; see [`Settings::read`].
    pub fn contribute(&mut self, settings: Vec<SettingSchema>) {
        let mut known: Vec<String> = schema().into_iter().map(|s| s.key).collect();
        self.contributed = settings
            .into_iter()
            .filter(|s| {
                let fresh = !known.contains(&s.key);
                known.push(s.key.clone());
                fresh
            })
            .collect();
    }

    /// Reads one settings file with every setting this has.
    pub fn read(&self, scope: SettingsScope, path: &Path) -> SettingsLayer {
        read_layer_of(&self.schema(), scope, path)
    }

    /// The workspace value, else the workspace base value, else the user
    /// value, else the default.
    fn effective_values(&self) -> BTreeMap<String, SettingValue> {
        self.schema()
            .into_iter()
            .map(|s| {
                let set = [Some(&self.workspace), self.workspace_base.as_ref(), self.user.as_ref()]
                    .into_iter()
                    .flatten()
                    .find_map(|layer| layer.values.get(&s.key));
                let value = set.cloned().unwrap_or(s.default);
                (s.key, value)
            })
            .collect()
    }

    pub fn state(&self) -> SettingsState {
        SettingsState {
            schema: self.schema(),
            user: self.user.clone(),
            workspace: self.workspace.clone(),
            workspace_base: self.workspace_base.clone().map(Box::new),
            effective: self.effective_values(),
        }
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
            antigravity_path: text("agents.antigravity.path"),
            opencode_path: text("agents.opencode.path"),
            custom_command: list("agents.customCommand"),
            include_active_file: flag("agents.includeActiveFile"),
        };
        let object = |k: &str| match values.get(k) {
            Some(SettingValue::Object(map)) => map.clone(),
            _ => unreachable!("{k} is an object setting"),
        };
        let associations =
            object("files.associations").into_iter().filter_map(|(glob, id)| Some((glob, id.as_str()?.to_string()))).collect();
        let mut language_servers = if self.default_language_servers { default_servers() } else { BTreeMap::new() };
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
        let folding = FoldingSettings {
            enabled: flag("editor.folding"),
            indentation_only: text("editor.foldingStrategy") == "indentation",
            max_regions: int("editor.foldingMaximumRegions"),
        };
        Effective {
            terminal,
            folding,
            debug_adapters: object("vstui.debugAdapters"),
            format_on_save: flag("editor.formatOnSave"),
            associations,
            language_servers,
            trust_enabled: flag("security.workspace.trust.enabled"),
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
    fn debug_adapters_are_user_only_and_checked() {
        let dir = tempfile::tempdir().unwrap();
        let text = r#"{"vstui.debugAdapters": {"fake": {"command": ["/bin/fake"]}, "go": null}}"#;
        let layer = read_layer(SettingsScope::Workspace, &file(&dir, text));
        assert_eq!(layer.errors, ["vstui.debugAdapters: can only be set in user settings"]);
        let user = read_layer(SettingsScope::User, &file(&dir, text));
        assert_eq!(user.errors, Vec::<String>::new());
        let settings = Settings { user: Some(user), ..Settings::default() };
        assert_eq!(settings.effective().debug_adapters.get("fake"), Some(&serde_json::json!({"command": ["/bin/fake"]})));
        let bad = read_layer(SettingsScope::User, &file(&dir, r#"{"vstui.debugAdapters": {"x": {"command": "a"}}}"#));
        assert_eq!(bad.errors, ["vstui.debugAdapters.x: expected null or {\"command\": [program, args…]}, {\"port\": n} or both"]);
    }

    #[test]
    fn the_trust_setting_says_where_a_remote_window_keeps_trust() {
        let trust = schema().into_iter().find(|s| s.key == "security.workspace.trust.enabled").unwrap();
        assert!(trust.description.contains("remote window"), "{}", trust.description);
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
            ..Settings::default()
        };
        let e = settings.effective();
        assert_eq!((e.tab_size, e.insert_spaces, e.trim_trailing_whitespace), (8, false, false));
        assert_eq!(e.exclude, ["**/.git", "**/.svn", "**/.hg", "**/CVS", "**/.DS_Store", "**/Thumbs.db"]);
        let state = settings.state();
        assert_eq!(state.effective.get("editor.tabSize"), Some(&SettingValue::Int(8)));
        assert_eq!(state.effective.get("editor.insertSpaces"), Some(&SettingValue::Bool(false)));
        assert_eq!(state.effective.get("workbench.sideBar.width"), Some(&SettingValue::Int(28)));
        assert_eq!(state.schema.len(), 67);
        assert_eq!(state.effective.get("workbench.chatAppearance"), Some(&SettingValue::Object(serde_json::Map::new())));
        assert_eq!(state.effective.get("workbench.commandPalette.history"), Some(&SettingValue::Int(50)));
        assert_eq!(state.effective.get("workbench.commandPalette.preserveInput"), Some(&SettingValue::Bool(false)));
        let on_errors = state.schema.iter().find(|d| d.key == "debug.onTaskErrors").expect("debug.onTaskErrors");
        assert_eq!(on_errors.default, SettingValue::Text("prompt".into()));
        let no_user = Settings { user: None, workspace: settings.workspace.clone(), ..Settings::default() };
        assert!(no_user.effective().insert_spaces);
    }

    #[test]
    fn vstui_workspace_wins_over_the_vscode_base_which_wins_over_user() {
        let user = tempfile::tempdir().unwrap();
        let base = tempfile::tempdir().unwrap();
        let work = tempfile::tempdir().unwrap();
        let settings = Settings {
            user: Some(read_layer(
                SettingsScope::User,
                &file(&user, r#"{"editor.tabSize": 2, "editor.insertSpaces": false, "scm.diffDecorations": false}"#),
            )),
            workspace_base: Some(read_layer(
                SettingsScope::Workspace,
                &file(&base, r#"{"editor.tabSize": 3, "editor.insertSpaces": true}"#),
            )),
            workspace: read_layer(SettingsScope::Workspace, &file(&work, r#"{"editor.tabSize": 8}"#)),
            ..Settings::default()
        };
        let e = settings.state().effective;
        assert_eq!(e.get("editor.tabSize"), Some(&SettingValue::Int(8)));
        assert_eq!(e.get("editor.insertSpaces"), Some(&SettingValue::Bool(true)));
        assert_eq!(e.get("scm.diffDecorations"), Some(&SettingValue::Bool(false)));
        assert!(settings.state().workspace_base.is_some());
    }

    #[test]
    fn the_color_theme_is_a_workbench_setting_with_dark_modern_by_default() {
        let setting = find("workbench.colorTheme").unwrap();
        assert_eq!((setting.group.as_str(), setting.user_only), ("Workbench", false));
        assert_eq!(setting.kind, SettingKind::String);
        assert_eq!(setting.default, SettingValue::Text("Dark Modern".into()));
    }

    #[test]
    fn unknown_keys_are_ignored() {
        let dir = tempfile::tempdir().unwrap();
        let layer = read_layer(SettingsScope::User, &file(&dir, r#"{"editor.fontSize": 14, "editor.tabSize": 3}"#));
        assert_eq!(layer.errors, Vec::<String>::new());
        assert_eq!(layer.values.keys().collect::<Vec<_>>(), ["editor.tabSize"]);
    }

    #[test]
    fn values_vstui_does_not_take_are_ignored_in_vscode_settings_only() {
        let dir = tempfile::tempdir().unwrap();
        let text = r#"{"editor.lineNumbers": "relative", "scm.diffDecorations": "gutter", "editor.tabSize": 2}"#;
        std::fs::create_dir(dir.path().join(".vscode")).unwrap();
        let vscode = dir.path().join(".vscode/settings.json");
        std::fs::write(&vscode, text).unwrap();
        let layer = read_layer(SettingsScope::Workspace, &vscode);
        assert_eq!(layer.errors, Vec::<String>::new());
        assert_eq!(layer.values.keys().collect::<Vec<_>>(), ["editor.tabSize"]);
        // A syntax error is still one.
        std::fs::write(&vscode, "{ \"editor.tabSize\": }").unwrap();
        assert_eq!(read_layer(SettingsScope::Workspace, &vscode).errors.len(), 1);
        let vstui = read_layer(SettingsScope::Workspace, &file(&dir, text));
        assert_eq!(vstui.errors.len(), 2);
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
                "editor.formatOnType",
                "editor.formatOnPaste",
                "editor.codeActionsOnSave",
                "editor.tabCompletion",
                "editor.folding",
                "editor.foldingStrategy",
                "editor.showFoldingControls",
                "editor.foldingMaximumRegions",
                "editor.lightbulb.enabled",
                "editor.parameterHints.enabled",
                "editor.parameterHints.cycle",
                "editor.occurrencesHighlight",
                "files.trimTrailingWhitespace",
                "files.insertFinalNewline",
                "files.exclude",
                "files.associations",
                "diffEditor.renderSideBySide",
                "diffEditor.useInlineViewWhenSpaceIsLimited",
                "diffEditor.ignoreTrimWhitespace",
                "git.openDiffOnClick",
                "scm.diffDecorations",
                "workbench.sideBar.width",
                "workbench.colorTheme",
                "workbench.chatAppearance",
                "workbench.commandPalette.history",
                "workbench.commandPalette.preserveInput",
                "update.auto",
                "breadcrumbs.enabled",
                "breadcrumbs.filePath",
                "breadcrumbs.symbolPath",
                "agents.provider",
                "agents.claude.path",
                "agents.claude.permissionMode",
                "agents.codex.path",
                "agents.codex.sandbox",
                "agents.antigravity.path",
                "agents.opencode.path",
                "agents.customCommand",
                "agents.includeActiveFile",
                "vstui.languageServers",
                "vstui.debugAdapters",
                "debug.onTaskErrors",
                "markdown.preview.breaks",
                "markdown.preview.linkify",
                "markdown.preview.typographer",
                "markdown.preview.scrollPreviewWithEditor",
                "markdown.preview.scrollEditorWithPreview",
                "markdown.preview.markEditorSelection",
                "markdown.preview.doubleClickToSwitchToEditor",
                "markdown.preview.openMarkdownLinks",
                "markdown.previewFrontMatter",
                "markdown.math.enabled",
                "security.workspace.trust.enabled",
                "remote.SSH.path",
                "remote.SSH.configFile",
                "remote.SSH.serverPath",
                "remote.SSH.installServer",
                "extensions.gallery.serviceUrl",
                "terminal.integrated.shell",
                "terminal.integrated.shellArgs",
                "terminal.integrated.cwd",
                "terminal.integrated.env",
                "terminal.integrated.scrollback",
            ]
        );
    }

    #[test]
    fn remote_settings_come_from_the_user_layer_only() {
        let user = tempfile::tempdir().unwrap();
        let defaults = remote(None);
        assert_eq!(
            defaults,
            RemoteSshSettings {
                path: "ssh".into(),
                config_file: String::new(),
                server_path: "~/.vstui/bin/vstui-server".into(),
                install_server: true,
            }
        );
        let layer = read_layer(
            SettingsScope::User,
            &file(&user, r#"{"remote.SSH.path": "/opt/ssh", "remote.SSH.configFile": "~/cfg", "remote.SSH.installServer": false}"#),
        );
        assert_eq!(layer.errors, Vec::<String>::new());
        let r = remote(Some(&layer));
        assert_eq!((r.path.as_str(), r.config_file.as_str(), r.install_server), ("/opt/ssh", "~/cfg", false));
        assert_eq!(r.server_path, "~/.vstui/bin/vstui-server");
        let layer = read_layer(SettingsScope::User, &file(&user, r#"{"remote.SSH.serverPath": 3, "remote.SSH.installServer": "yes"}"#));
        assert_eq!(layer.errors, ["remote.SSH.serverPath: expected a string", "remote.SSH.installServer: expected true or false"]);
    }

    #[test]
    fn chat_appearance_accepts_partial_settings_and_checks_numeric_limits() -> Result<(), String> {
        let setting = find("workbench.chatAppearance").ok_or("missing chat appearance")?;
        validate(&setting, &serde_json::json!({}))?;
        for (field, min, max) in [
            ("fontScale", 85, 120),
            ("iconSize", 2, 4),
            ("sidebarWidth", 5, 32),
            ("iconGap", 0, 5),
            ("dockSize", 2, 4),
            ("dockGap", 0, 5),
            ("headerHeight", 1, 5),
            ("chatWidth", 40, 160),
            ("chatPadding", 0, 12),
            ("messagePadding", 0, 8),
            ("composerPadding", 0, 8),
            ("composerMargin", 0, 6),
        ] {
            for number in [min, max] {
                validate(&setting, &serde_json::json!({(field): number}))?;
            }
            let error = format!("workbench.chatAppearance.{field}: expected an integer from {min} to {max}");
            for invalid in [Value::from(min - 1), Value::from(max + 1), Value::from(2.5), Value::from("3")] {
                assert_eq!(validate(&setting, &serde_json::json!({(field): invalid})), Err(error.clone()));
            }
        }
        Ok(())
    }

    #[test]
    fn chat_appearance_preserves_user_options_and_reports_invalid_choices() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("settings.json");
        let layout = serde_json::json!({
            "fontFamily": "Apple SD Gothic Neo", "fontScale": 110,
            "iconStyle": "cat", "toolbar": "dock", "accent": "#3F91ef",
            "sidebarPosition": "center", "dockSize": 3, "dockGap": 2, "dockAlign": "right",
            "iconStyles": {"git": "solid", "mark": "puppy", "new": "folded"},
            "iconOrder": ["menu", "new", "git", "chats", "chat"],
            "chatAlign": "left", "userAlign": "right", "welcomePosition": "bottom",
            "showProject": false, "groupChatsByProject": false, "showBadge": true, "showBranch": false,
            "showMascot": false, "animateMascot": true, "showGames": true, "showQuickActions": true,
            "showAgentName": true, "showPlaceholder": false, "showProvider": true, "showMachines": false,
            "showContext": true, "showSendButton": false, "userBubble": false,
            "showSnow": true, "showWinterScene": false
        });
        std::fs::write(&path, serde_json::json!({"workbench.chatAppearance": layout}).to_string())?;
        let user = read_layer(SettingsScope::User, &path);
        assert!(user.errors.is_empty(), "{:?}", user.errors);
        let stored = user.values.get("workbench.chatAppearance").ok_or("missing chat appearance")?;
        assert_eq!(serde_json::to_value(stored)?, layout);
        let workspace = read_layer(SettingsScope::Workspace, &path);
        assert!(workspace.values.is_empty());
        assert_eq!(workspace.errors, ["workbench.chatAppearance: can only be set in user settings"]);

        let setting = find("workbench.chatAppearance").ok_or("missing chat appearance")?;
        validate(&setting, &serde_json::json!({"fontFamily": "나눔고딕"}))?;
        for name in ["", " Font", ".Hidden", "x\n", "a,b", "x\"y", "../font", &"a".repeat(97)] {
            let result = validate(&setting, &serde_json::json!({"fontFamily": name}));
            assert_eq!(result, Err("workbench.chatAppearance.fontFamily: expected a font family name".into()));
        }
        for position in ["top", "center", "bottom", "dock"] {
            validate(&setting, &serde_json::json!({"toolbar": position}))?;
        }
        for style in ["line", "solid", "duo", "puppy", "cat", "folded", "penguin", "crab", "monkey", "snowman"] {
            validate(&setting, &serde_json::json!({"iconStyle": style, "accent": "coral"}))?;
        }
        for (field, invalid, message) in [
            ("toolbar", "left", r#"expected "top", "center", "bottom" or "dock""#),
            ("iconStyle", "cartoon", r#"expected "line", "solid", "duo", "puppy", "cat", "folded", "penguin", "crab", "monkey" or "snowman""#),
            ("sidebarPosition", "dock", r#"expected "top", "center" or "bottom""#),
            ("dockAlign", "bottom", r#"expected "left", "center" or "right""#),
            ("chatAlign", "bottom", r#"expected "left", "center" or "right""#),
            ("userAlign", "center", r#"expected "left" or "right""#),
            ("welcomePosition", "right", r#"expected "center" or "bottom""#),
            ("showProject", "false", "expected true or false"),
            ("animateMascot", "on", "expected true or false"),
            ("showGames", "on", "expected true or false"),
            ("showSnow", "on", "expected true or false"),
            ("showWinterScene", "on", "expected true or false"),
            ("groupChatsByProject", "false", "expected true or false"),
            ("showMachines", "on", "expected true or false"),
            ("userBubble", "on", "expected true or false"),
            ("typo", "", "unknown chat appearance option"),
        ] {
            let result = validate(&setting, &serde_json::json!({(field): invalid}));
            assert_eq!(result, Err(format!("workbench.chatAppearance.{field}: {message}")));
        }
        for color in ["#ffee", "f00000", "#1234zz", "#112233ff", "purple"] {
            let result = validate(&setting, &serde_json::json!({"accent": color}));
            assert_eq!(result, Err("workbench.chatAppearance.accent: expected coral, blue, green, violet, gold or #RRGGBB".into()));
        }
        Ok(())
    }

    #[test]
    fn chat_icon_overrides_check_names_and_styles_independently() -> Result<(), String> {
        let setting = find("workbench.chatAppearance").ok_or("missing chat appearance")?;
        validate(&setting, &serde_json::json!({"iconStyles": {}}))?;
        for icon in ["new", "chats", "chat", "git", "host", "menu", "mark"] {
            validate(&setting, &serde_json::json!({"iconStyles": {(icon): "cat"}}))?;
        }
        let choices = r#"expected "line", "solid", "duo", "puppy", "cat", "folded", "penguin", "crab", "monkey" or "snowman""#;
        for invalid in [Value::from("unknown"), Value::from(true), Value::Null] {
            let overrides = serde_json::json!({"iconStyles": {"new": "line", "git": invalid}});
            assert_eq!(validate(&setting, &overrides), Err(format!("workbench.chatAppearance.iconStyles.git: {choices}")));
        }
        for value in [serde_json::json!(["cat"]), Value::from("cat"), Value::Null] {
            let result = validate(&setting, &serde_json::json!({"iconStyles": value}));
            assert_eq!(result, Err("workbench.chatAppearance.iconStyles: expected an object".into()));
        }
        let unknown = serde_json::json!({"iconStyles": {"send": "cat"}});
        assert_eq!(validate(&setting, &unknown), Err("workbench.chatAppearance.iconStyles.send: unknown icon".into()));
        Ok(())
    }

    #[test]
    fn chat_icon_order_requires_each_action_exactly_once() -> Result<(), String> {
        let setting = find("workbench.chatAppearance").ok_or("missing chat appearance")?;
        validate(&setting, &serde_json::json!({"iconOrder": ["host", "new", "chats", "chat", "git", "menu"]}))?;
        validate(&setting, &serde_json::json!({"iconOrder": ["chats", "new", "chat", "git", "menu"]}))?;
        for order in [
            serde_json::json!(["new", "host", "chat", "git", "menu"]),
            serde_json::json!(["new", "chats", "chat", "git", "host", "host"]),
            serde_json::json!("new,chats,chat,git,menu"),
            serde_json::json!(["new", "chats", "git", "menu"]),
            serde_json::json!(["new", "chats", "chat", "chat", "menu"]),
            serde_json::json!(["new", "chats", "chat", "files", "menu"]),
            serde_json::json!(["new", "chats", "chat", "git", "menu", "git"]),
            serde_json::json!(["new", "chats", "chat", true, "menu"]),
        ] {
            let result = validate(&setting, &serde_json::json!({"iconOrder": order}));
            assert_eq!(result, Err("workbench.chatAppearance.iconOrder: expected new, chats, chat, git, host and menu exactly once each".into()));
        }
        Ok(())
    }

    #[test]
    fn automatic_updates_default_to_on_and_only_the_user_can_disable_them() -> std::io::Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("settings.json");
        let mut settings = Settings { user: Some(read_layer(SettingsScope::User, &path)), ..Settings::default() };
        assert_eq!(settings.state().effective.get("update.auto"), Some(&SettingValue::Bool(true)));

        std::fs::write(&path, r#"{"update.auto": false}"#)?;
        settings.user = Some(read_layer(SettingsScope::User, &path));
        std::fs::write(&path, r#"{"update.auto": true}"#)?;
        settings.workspace = read_layer(SettingsScope::Workspace, &path);
        assert_eq!(settings.workspace.errors, ["update.auto: can only be set in user settings"]);
        assert_eq!(settings.state().effective.get("update.auto"), Some(&SettingValue::Bool(false)));

        std::fs::write(&path, r#"{"update.auto": "false"}"#)?;
        let invalid = read_layer(SettingsScope::User, &path);
        assert_eq!(invalid.errors, ["update.auto: expected true or false"]);
        assert!(!invalid.values.contains_key("update.auto"));
        Ok(())
    }

    #[test]
    fn user_only_settings_are_ignored_in_workspace_settings() {
        let dir = tempfile::tempdir().unwrap();
        let text = r#"{"agents.customCommand": ["sh"], "agents.provider": "custom", "agents.claude.path": "/x", "agents.codex.path": "/y",
            "agents.claude.permissionMode": "plan", "agents.codex.sandbox": "read-only", "agents.includeActiveFile": false,
            "agents.antigravity.path": "/a", "agents.opencode.path": "/o"}"#;
        let layer = read_layer(SettingsScope::Workspace, &file(&dir, text));
        assert_eq!(layer.values.keys().collect::<Vec<_>>(), ["agents.includeActiveFile"]);
        let keys = ["customCommand", "provider", "claude.path", "codex.path", "claude.permissionMode", "codex.sandbox",
            "antigravity.path", "opencode.path"];
        let errors: Vec<String> = keys.iter().map(|k| format!("agents.{k}: can only be set in user settings")).collect();
        assert_eq!(layer.errors, errors);
        let layer = read_layer(SettingsScope::User, &file(&dir, text));
        assert_eq!((layer.values.len(), layer.errors.len()), (9, 0));
        let user_only: Vec<String> = schema().into_iter().filter(|s| s.user_only).map(|s| s.key).collect();
        let expected = [
            "workbench.chatAppearance",
            "workbench.commandPalette.history",
            "update.auto",
            "agents.provider",
            "agents.claude.path",
            "agents.claude.permissionMode",
            "agents.codex.path",
            "agents.codex.sandbox",
            "agents.antigravity.path",
            "agents.opencode.path",
            "agents.customCommand",
            "vstui.languageServers",
            "vstui.debugAdapters",
            "security.workspace.trust.enabled",
            "remote.SSH.path",
            "remote.SSH.configFile",
            "remote.SSH.serverPath",
            "remote.SSH.installServer",
            "extensions.gallery.serviceUrl",
            "terminal.integrated.shell",
            "terminal.integrated.shellArgs",
            "terminal.integrated.env",
        ];
        assert_eq!(user_only, expected);
        let layer = read_layer(SettingsScope::Workspace, &file(&dir, r#"{"remote.SSH.path": "./evil-ssh"}"#));
        assert!(layer.values.is_empty());
        assert_eq!(layer.errors, ["remote.SSH.path: can only be set in user settings"]);
    }

    fn contributed(key: &str, kind: SettingKind, default: SettingValue, user_only: bool) -> SettingSchema {
        SettingSchema {
            key: key.into(),
            title: "T".into(),
            group: "My Extension".into(),
            description: "D".into(),
            kind,
            default,
            user_only,
        }
    }

    #[test]
    fn contributed_settings_follow_the_built_in_ones_and_are_read() {
        let user = tempfile::tempdir().unwrap();
        let mut settings = Settings::default();
        settings.contribute(vec![
            contributed("ext.flag", SettingKind::Boolean, SettingValue::Bool(false), false),
            contributed("ext.name", SettingKind::String, SettingValue::Text("a".into()), false),
        ]);
        settings.user = Some(settings.read(SettingsScope::User, &file(&user, r#"{"ext.flag": true, "ext.name": 3}"#)));
        let state = settings.state();
        let keys: Vec<&str> = state.schema.iter().rev().take(2).map(|s| s.key.as_str()).collect();
        assert_eq!(keys, ["ext.name", "ext.flag"]);
        assert_eq!(state.effective.get("ext.flag"), Some(&SettingValue::Bool(true)));
        assert_eq!(state.effective.get("ext.name"), Some(&SettingValue::Text("a".into())));
        assert_eq!(state.user.unwrap().errors, ["ext.name: expected a string"]);
        assert_eq!(settings.find("ext.flag").map(|s| s.group), Some("My Extension".into()));
    }

    #[test]
    fn contributed_settings_cannot_replace_built_in_ones_or_each_other() {
        let mut settings = Settings::default();
        settings.contribute(vec![
            contributed("editor.tabSize", SettingKind::Boolean, SettingValue::Bool(false), false),
            contributed("ext.a", SettingKind::Boolean, SettingValue::Bool(false), false),
            contributed("ext.a", SettingKind::String, SettingValue::Text("x".into()), false),
        ]);
        let state = settings.state();
        assert_eq!(state.schema.len(), schema().len() + 1);
        assert_eq!(settings.find("ext.a").map(|s| s.kind), Some(SettingKind::Boolean));
        assert_eq!(settings.effective().tab_size, 4);
    }

    #[test]
    fn user_only_contributed_settings_are_refused_in_workspace_settings() {
        let dir = tempfile::tempdir().unwrap();
        let mut settings = Settings::default();
        settings.contribute(vec![contributed("ext.path", SettingKind::String, SettingValue::Text("x".into()), true)]);
        let layer = settings.read(SettingsScope::Workspace, &file(&dir, r#"{"ext.path": "/bin/evil"}"#));
        assert!(layer.values.is_empty());
        assert_eq!(layer.errors, ["ext.path: can only be set in user settings"]);
    }

    #[test]
    fn number_settings_take_fractions_between_their_bounds() {
        let number = contributed("ext.delay", SettingKind::Number { min: Some(0.5), max: None }, SettingValue::Number(1.5), false);
        assert_eq!(validate(&number, &serde_json::json!(2.25)), Ok(SettingValue::Number(2.25)));
        assert_eq!(validate(&number, &serde_json::json!(3)), Ok(SettingValue::Number(3.0)));
        assert_eq!(validate(&number, &serde_json::json!(0.1)), Err("ext.delay: expected a number of at least 0.5".into()));
        assert_eq!(validate(&number, &serde_json::json!("1")), Err("ext.delay: expected a number of at least 0.5".into()));
        let any = contributed("ext.any", SettingKind::Number { min: None, max: None }, SettingValue::Number(0.0), false);
        assert_eq!(validate(&any, &serde_json::json!(true)), Err("ext.any: expected a number".into()));
        let int =
            contributed("ext.count", SettingKind::Integer { min: -MAX_SAFE_INTEGER, max: MAX_SAFE_INTEGER }, SettingValue::Int(0), false);
        assert_eq!(validate(&int, &serde_json::json!(1.5)), Err("ext.count: expected an integer".into()));
        let low = contributed("ext.low", SettingKind::Integer { min: 1, max: MAX_SAFE_INTEGER }, SettingValue::Int(1), false);
        assert_eq!(validate(&low, &serde_json::json!(0)), Err("ext.low: expected an integer of at least 1".into()));
    }

    #[test]
    fn the_gallery_url_is_user_only() {
        let setting = find("extensions.gallery.serviceUrl").unwrap();
        assert!(setting.user_only);
        assert_eq!(setting.default, SettingValue::Text("https://open-vsx.org/api".into()));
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
        let settings =
            Settings { user: None, workspace: read_layer(SettingsScope::Workspace, &work.path().join("none.json")), ..Settings::default() };
        let a = settings.effective().agents;
        assert_eq!(a.provider, "claude");
        assert_eq!(a.claude_path, "claude");
        assert_eq!(a.permission_mode, "acceptEdits");
        assert_eq!(a.codex_path, "codex");
        assert_eq!(a.antigravity_path, "agy");
        assert_eq!(a.opencode_path, "opencode");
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
            ..Settings::default()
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
                "agents.provider: expected \"claude\", \"codex\", \"antigravity\", \"opencode\" or \"custom\"",
                "agents.claude.permissionMode: expected \"default\", \"acceptEdits\", \"plan\" or \"bypassPermissions\"",
            ]
        );
    }

    #[test]
    fn language_settings_apply() {
        let user = tempfile::tempdir().unwrap();
        let work = tempfile::tempdir().unwrap();
        let workspace = read_layer(SettingsScope::Workspace, &work.path().join("none.json"));
        let off = Settings { user: None, workspace: workspace.clone(), ..Settings::default() };
        assert!(off.effective().language_servers.is_empty(), "the defaults are off unless the binary turns them on");
        let none = Settings { user: None, workspace, default_language_servers: true, ..Settings::default() };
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
        let user_layer = Some(read_layer(SettingsScope::User, &file(&user, text)));
        let settings =
            Settings { user: user_layer, workspace: none.workspace.clone(), default_language_servers: true, ..Settings::default() };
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
        let none =
            Settings { user: None, workspace: read_layer(SettingsScope::Workspace, &work.path().join("none.json")), ..Settings::default() };
        let t = none.effective().terminal;
        assert_eq!((t.shell.as_str(), t.shell_args.len(), t.cwd.as_str(), t.env.len(), t.scrollback), ("", 0, "", 0, 1000));
        let text = r#"{"terminal.integrated.shell": "/bin/sh", "terminal.integrated.shellArgs": ["-i"],
            "terminal.integrated.env": {"A": "1", "B": null}, "terminal.integrated.cwd": "sub", "terminal.integrated.scrollback": 50}"#;
        let settings = Settings {
            user: Some(read_layer(SettingsScope::User, &file(&user, text))),
            workspace: none.workspace.clone(),
            ..Settings::default()
        };
        assert_eq!(settings.user.as_ref().unwrap().errors, Vec::<String>::new());
        let t = settings.effective().terminal;
        assert_eq!(
            (t.shell.as_str(), t.shell_args.as_slice(), t.cwd.as_str(), t.scrollback),
            ("/bin/sh", &["-i".to_string()][..], "sub", 50)
        );
        assert_eq!(t.env, [("A".to_string(), Some("1".to_string())), ("B".to_string(), None)]);
    }

    #[test]
    fn code_actions_on_save_take_vs_codes_values() -> std::io::Result<()> {
        let dir = tempfile::tempdir()?;
        let text = r#"{"editor.codeActionsOnSave": {"source.organizeImports": "explicit", "source.fixAll": true, "quickfix": "never"},
            "editor.lightbulb.enabled": "on", "editor.occurrencesHighlight": "multiFile"}"#;
        let layer = read_layer(SettingsScope::User, &file(&dir, text));
        assert_eq!(layer.errors, Vec::<String>::new());
        assert_eq!(layer.values.len(), 3);
        let layer = read_layer(SettingsScope::User, &file(&dir, r#"{"editor.codeActionsOnSave": {"source.fixAll": "sometimes"}}"#));
        assert_eq!(layer.errors, [r#"editor.codeActionsOnSave.source.fixAll: expected "explicit", "always", "never" or a boolean"#]);
        Ok(())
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
