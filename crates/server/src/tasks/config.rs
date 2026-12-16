//! `.vscode/tasks.json` (version 2.0.0): its tasks with the global options
//! and this platform's section (`osx`, `linux`, `windows`) applied.

use serde_json::{Map, Value, json};
use vstui_protocol::{TaskGroup, TaskInfo, VariableInput};

use crate::jsonc;
use crate::variables;

/// A task as a JSON object with every override applied.
#[derive(Debug, Clone, PartialEq)]
pub struct Task {
    pub label: String,
    pub def: Map<String, Value>,
    /// `Workspace`, or what detected it.
    pub source: String,
    /// tasks.json has it.
    pub configured: bool,
}

/// What tasks.json says.
#[derive(Debug, Default)]
pub struct Config {
    pub tasks: Vec<Task>,
    pub inputs: Vec<VariableInput>,
    pub errors: Vec<String>,
}

/// This platform's key in tasks.json.
pub const PLATFORM: &str = if cfg!(target_os = "macos") {
    "osx"
} else if cfg!(windows) {
    "windows"
} else {
    "linux"
};

/// Reads the text of tasks.json. Entries that are not objects are errors;
/// the rest still load.
pub fn parse(text: &str) -> Config {
    let mut config = Config::default();
    let object = match jsonc::parse(text) {
        Ok(object) => object,
        Err(e) => {
            config.errors.push(format!("tasks.json:{}:{}: {}", e.line, e.column, e.message));
            return config;
        }
    };
    let mut globals = Map::new();
    let mut tasks = Vec::new();
    for member in object.members {
        match member.key.as_str() {
            "tasks" => match member.value {
                Value::Array(items) => tasks = items,
                _ => config.errors.push("tasks.json: \"tasks\" must be a list.".into()),
            },
            "inputs" => match variables::parse_inputs(Some(&member.value)) {
                Ok(inputs) => config.inputs = inputs,
                Err(e) => config.errors.push(format!("tasks.json: {e}")),
            },
            "version" => {}
            key => {
                globals.insert(key.to_string(), member.value);
            }
        }
    }
    let globals = for_platform(globals);
    for (i, item) in tasks.into_iter().enumerate() {
        let Value::Object(task) = item else {
            config.errors.push(format!("tasks.json: task {} is not an object.", i + 1));
            continue;
        };
        let def = with_globals(for_platform(task), &globals);
        let label = label_of(&def);
        if label.is_empty() {
            config.errors.push(format!("tasks.json: task {} has no label and no command.", i + 1));
            continue;
        }
        config.tasks.push(Task { label, def, source: "Workspace".into(), configured: true });
    }
    config
}

/// An object with its platform section merged in; `options` merge a level
/// deeper, and `options.env` one more, as VS Code merges them.
pub fn for_platform(mut def: Map<String, Value>) -> Map<String, Value> {
    let platform = def.remove(PLATFORM);
    for key in ["osx", "linux", "windows"] {
        def.remove(key);
    }
    if let Some(Value::Object(section)) = platform {
        for (key, value) in section {
            merge_member(&mut def, key, value);
        }
    }
    def
}

/// Sets `key`; an `options` or `presentation` object merges with the one
/// there.
fn merge_member(def: &mut Map<String, Value>, key: String, value: Value) {
    match (def.get_mut(&key), value) {
        (Some(Value::Object(old)), Value::Object(new)) if key == "options" || key == "presentation" => {
            for (k, v) in new {
                match (old.get_mut(&k), v) {
                    (Some(Value::Object(old_env)), Value::Object(new_env)) if k == "env" => old_env.extend(new_env),
                    (_, v) => {
                        old.insert(k, v);
                    }
                }
            }
        }
        (_, value) => {
            def.insert(key, value);
        }
    }
}

/// A task with the top-level `options` and `presentation` under its own.
fn with_globals(task: Map<String, Value>, globals: &Map<String, Value>) -> Map<String, Value> {
    let mut def = Map::new();
    for key in ["options", "presentation"] {
        if let Some(value) = globals.get(key) {
            def.insert(key.to_string(), value.clone());
        }
    }
    for (key, value) in task {
        merge_member(&mut def, key, value);
    }
    def
}

/// `label`, the old `taskName`, or for a detected type its usual label.
pub fn label_of(def: &Map<String, Value>) -> String {
    let text = |key: &str| def.get(key).and_then(Value::as_str).map(String::from);
    if let Some(label) = text("label").or_else(|| text("taskName")) {
        return label;
    }
    match text("type").as_deref() {
        Some("npm") => npm_label(&text("script").unwrap_or_default(), text("path").as_deref()),
        Some("cargo") => format!("rust: cargo {}", text("command").unwrap_or_default()),
        _ => match def.get("command") {
            Some(Value::String(command)) => command.clone(),
            Some(Value::Object(command)) => command.get("value").and_then(Value::as_str).unwrap_or_default().to_string(),
            _ => String::new(),
        },
    }
}

/// VS Code's label for an npm script: `npm: build`, `npm: build - web`.
pub fn npm_label(script: &str, path: Option<&str>) -> String {
    match path.map(|p| p.trim_end_matches('/')).filter(|p| !p.is_empty()) {
        Some(path) => format!("npm: {script} - {path}"),
        None => format!("npm: {script}"),
    }
}

/// What the UI needs to know about a task.
pub fn info(task: &Task) -> TaskInfo {
    let def = &task.def;
    let text = |key: &str| def.get(key).and_then(Value::as_str).map(String::from);
    let task_type = match text("type") {
        Some(t) => t,
        None if def.contains_key("command") => "process".into(),
        None => String::new(),
    };
    let group = match def.get("group") {
        Some(Value::String(kind)) => Some(TaskGroup { kind: kind.clone(), is_default: false }),
        Some(Value::Object(g)) => g.get("kind").and_then(Value::as_str).map(|kind| TaskGroup {
            kind: kind.to_string(),
            // A glob string makes it the default for matching files; here,
            // the default.
            is_default: matches!(g.get("isDefault"), Some(Value::Bool(true) | Value::String(_))),
        }),
        _ => None,
    };
    let depends_on = match def.get("dependsOn") {
        Some(Value::Array(items)) => items.iter().filter_map(dependency_label).collect(),
        Some(item) => dependency_label(item).into_iter().collect(),
        None => Vec::new(),
    };
    let problem_matchers = match def.get("problemMatcher") {
        Some(Value::Array(items)) => items.clone(),
        Some(Value::Null) | None => Vec::new(),
        Some(item) => vec![item.clone()],
    };
    TaskInfo {
        label: task.label.clone(),
        task_type,
        source: task.source.clone(),
        group,
        detail: text("detail"),
        depends_on,
        depends_in_sequence: text("dependsOrder").as_deref() == Some("sequence"),
        is_background: def.get("isBackground").and_then(Value::as_bool).unwrap_or(false),
        problem_matchers,
        presentation: def.get("presentation").and_then(Value::as_object).cloned().unwrap_or_default(),
        hide: def.get("hide").and_then(Value::as_bool).unwrap_or(false),
        configured: task.configured,
    }
}

/// A `dependsOn` entry: a label, or a detected task named by its type.
fn dependency_label(item: &Value) -> Option<String> {
    match item {
        Value::String(label) => Some(label.clone()),
        Value::Object(def) => Some(label_of(def)).filter(|l| !l.is_empty()),
        _ => None,
    }
}

/// Whether a tasks.json task customizes a detected one: same type and the
/// same script (npm) or command (cargo).
pub fn customizes(configured: &Map<String, Value>, detected: &Map<String, Value>) -> bool {
    let same = |key: &str| configured.get(key) == detected.get(key);
    match detected.get("type").and_then(Value::as_str) {
        Some("npm") => same("type") && same("script") && configured.get("path").and_then(Value::as_str).unwrap_or("").trim_end_matches('/')
            == detected.get("path").and_then(Value::as_str).unwrap_or("").trim_end_matches('/'),
        Some("cargo") => same("type") && same("command"),
        _ => false,
    }
}

/// The tasks.json entry that customizes a detected task: what names it,
/// its label, and its problem matchers.
pub fn customization(task: &Task) -> Value {
    let mut entry = Map::new();
    for key in ["type", "script", "path", "command", "args", "problemMatcher", "group"] {
        if let Some(value) = task.def.get(key) {
            entry.insert(key.into(), value.clone());
        }
    }
    entry.insert("label".into(), json!(task.label));
    if !entry.contains_key("problemMatcher") {
        entry.insert("problemMatcher".into(), json!([]));
    }
    Value::Object(entry)
}
