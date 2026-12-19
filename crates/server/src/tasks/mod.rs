//! Tasks: tasks.json and detected tasks, resolved into commands for the
//! UI's task runner, and edits of tasks.json (Configure Task).

mod command;
mod config;
mod detect;

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{Map, Value, json};
use vstui_protocol::{TasksConfigureParams, TasksConfigureResult, TasksListResult, TasksResolveResult, VariableInput};

use crate::jsonc;
use crate::variables::{self, VarContext};
use config::Task;

/// Why a task cannot run in Restricted Mode.
pub const RESTRICTED: &str = "Tasks are disabled in Restricted Mode. Trust this folder to run them (Workspaces: Manage Workspace Trust).";

/// The tasks of a folder: tasks.json's first, then the detected ones that
/// it does not customize.
struct Loaded {
    tasks: Vec<Task>,
    inputs: Vec<VariableInput>,
    errors: Vec<String>,
}

/// VS Code's tasks file, and vstui's own.
fn vscode_file(root: &Path) -> PathBuf {
    root.join(".vscode").join("tasks.json")
}

fn vstui_file(root: &Path) -> PathBuf {
    root.join(".vstui").join("tasks.json")
}

/// The file new tasks go in: `.vstui/tasks.json` when only it exists, as
/// vstui's own settings folder; else VS Code's.
fn tasks_file(root: &Path) -> PathBuf {
    let vstui = vstui_file(root);
    if vstui.exists() && !vscode_file(root).exists() { vstui } else { vscode_file(root) }
}

fn read_config(path: &Path) -> Option<config::Config> {
    std::fs::read_to_string(path).ok().map(|text| config::parse(&text))
}

/// Both tasks files: `.vscode/tasks.json`, then `.vstui/tasks.json`, whose
/// task (or input) wins over one of the same label (or id); its other
/// tasks come after.
fn read_both(root: &Path) -> config::Config {
    let mut config = read_config(&vscode_file(root)).unwrap_or_default();
    let Some(own) = read_config(&vstui_file(root)) else { return config };
    config.errors.extend(own.errors.into_iter().map(|e| format!(".vstui/{e}")));
    for task in own.tasks {
        match config.tasks.iter_mut().find(|t| t.label == task.label) {
            Some(old) => *old = task,
            None => config.tasks.push(task),
        }
    }
    for input in own.inputs {
        match config.inputs.iter_mut().find(|i| i.id == input.id) {
            Some(old) => *old = input,
            None => config.inputs.push(input),
        }
    }
    config
}

fn load(root: &Path) -> Loaded {
    let mut config = read_both(root);
    let (detected, detect_errors) = detect::detect(root);
    config.errors.extend(detect_errors);
    let mut tasks = Vec::new();
    for mut task in std::mem::take(&mut config.tasks) {
        if let Some(found) = detected.iter().find(|d| config::customizes(&task.def, &d.def)) {
            // The detected task fills in what tasks.json leaves out.
            let mut def = found.def.clone();
            def.extend(std::mem::take(&mut task.def));
            task.def = def;
            task.source = found.source.clone();
        }
        tasks.push(task);
    }
    let customized = |d: &Task| tasks.iter().any(|t| config::customizes(&t.def, &d.def));
    let rest: Vec<Task> = detected.into_iter().filter(|d| !customized(d)).collect();
    tasks.extend(rest);
    Loaded { tasks, inputs: config.inputs, errors: config.errors }
}

pub fn list(root: &Path) -> TasksListResult {
    let loaded = load(root);
    TasksListResult { tasks: loaded.tasks.iter().map(config::info).collect(), errors: loaded.errors }
}

/// The command of a task, or the `${input:…}` values to ask for first.
/// `shell` is the terminal's shell.
pub fn resolve(root: &Path, label: &str, ctx: &VarContext, shell: &str) -> Result<TasksResolveResult, String> {
    let loaded = load(root);
    let task = loaded.tasks.iter().find(|t| t.label == label).ok_or_else(|| format!("There is no task \"{label}\"."))?;
    // Only what runs is substituted: the label and matchers stay.
    let keys = ["command", "args", "options", "script", "path"];
    let subject: Map<String, Value> = keys.iter().filter_map(|k| task.def.get(*k).map(|v| (k.to_string(), v.clone()))).collect();
    let subject = Value::Object(subject);
    let needed = variables::inputs_needed(&subject, &loaded.inputs, &ctx.inputs).map_err(|e| e.to_string())?;
    if !needed.is_empty() {
        return Ok(TasksResolveResult { inputs: needed, command: None });
    }
    // `options` and `path` take their values here; the command and its
    // arguments in `command::build`, which keeps values from the shell.
    let mut def = task.def.clone();
    for key in ["options", "path"] {
        if let Some(value) = task.def.get(key) {
            def.insert(key.into(), variables::substitute_json(value, ctx).map_err(|e| e.to_string())?);
        }
    }
    let command = command::build(&def, root, shell, ctx)?;
    Ok(TasksResolveResult { inputs: Vec::new(), command })
}

/// Use the same shell for interactive terminals and shell tasks.
pub fn shell(setting: &str) -> String {
    let (variable, fallback) = if cfg!(windows) { ("COMSPEC", "cmd.exe") } else { ("SHELL", "/bin/sh") };
    let env = std::env::var(variable).unwrap_or_default();
    [setting.trim(), env.trim()].into_iter().find(|s| !s.is_empty()).unwrap_or(fallback).to_string()
}

const TEMPLATE: &str = r#"{
	// See https://go.microsoft.com/fwlink/?LinkId=733558
	// for the documentation about the tasks.json format
	"version": "2.0.0",
	"tasks": [
		{
			"label": "echo",
			"type": "shell",
			"command": "echo Hello"
		}
	]
}
"#;

/// Configure Task: creates tasks.json, adds a detected task to it, or
/// makes a task the default of its group. Answers where the task is.
pub fn configure(root: &Path, p: &TasksConfigureParams) -> Result<TasksConfigureResult, String> {
    // The file that has the task (vstui's wins), else the one for new tasks.
    let has = |path: &Path, label: &str| read_config(path).is_some_and(|c| c.tasks.iter().any(|t| t.label == label));
    let path = match &p.label {
        Some(label) if has(&vstui_file(root), label) => vstui_file(root),
        Some(label) if has(&vscode_file(root), label) => vscode_file(root),
        _ => tasks_file(root),
    };
    let existing = std::fs::read_to_string(&path).ok();
    let Some(label) = &p.label else {
        if existing.is_none() {
            crate::write_file(&path, TEMPLATE)?;
        }
        return Ok(TasksConfigureResult { path: path.display().to_string(), line: 0 });
    };
    let loaded = load(root);
    let task = loaded.tasks.iter().find(|t| &t.label == label).ok_or_else(|| format!("There is no task \"{label}\"."))?;
    let text = existing.unwrap_or_else(|| "{\n\t\"version\": \"2.0.0\",\n\t\"tasks\": []\n}\n".into());
    let object = jsonc::parse(&text).map_err(|e| format!("{}:{}:{}: {}", path.display(), e.line, e.column, e.message))?;
    let mut entries = match object.members.iter().rev().find(|m| m.key == "tasks").map(|m| &m.value) {
        Some(Value::Array(items)) => items.clone(),
        Some(_) => return Err(format!("{}: \"tasks\" must be a list.", path.display())),
        None => Vec::new(),
    };
    let entry_label = |entry: &Value| entry.as_object().map(|o| config::label_of(&config::for_platform(o.clone())));
    let mut changed = false;
    if !entries.iter().any(|e| entry_label(e).as_deref() == Some(label)) {
        entries.push(config::customization(task));
        changed = true;
    }
    if let Some(group) = &p.default_group {
        for entry in entries.iter_mut() {
            let this = entry_label(entry).as_deref() == Some(label);
            let Some(object) = entry.as_object_mut() else { continue };
            let kind = match object.get("group") {
                Some(Value::String(kind)) => Some(kind.clone()),
                Some(Value::Object(g)) => g.get("kind").and_then(Value::as_str).map(String::from),
                _ => None,
            };
            if this {
                object.insert("group".into(), json!({"kind": group, "isDefault": true}));
                changed = true;
            } else if kind.as_deref() == Some(group.as_str()) && object.get("group").is_some_and(Value::is_object) {
                object.insert("group".into(), json!(group));
                changed = true;
            }
        }
    }
    let text = if changed { set_tasks(&text, &entries).map_err(|e| format!("{}: {e}", path.display()))? } else { text };
    if changed {
        crate::write_file(&path, &text)?;
    }
    let needle = format!("\"label\": {}", Value::from(label.as_str()));
    let line = text.lines().position(|l| l.contains(&needle)).unwrap_or(0) as u32;
    Ok(TasksConfigureResult { path: path.display().to_string(), line })
}

/// The text with its `tasks` list replaced, written out one member per
/// line with the file's indent; the rest of the file keeps every byte.
fn set_tasks(text: &str, entries: &[Value]) -> Result<String, String> {
    let error = |e: jsonc::JsoncError| format!("{}:{}: {}", e.line, e.column, e.message);
    let mut text = text.to_string();
    if !jsonc::parse(&text).map_err(error)?.members.iter().any(|m| m.key == "tasks") {
        text = jsonc::set(&text, "tasks", &json!([])).map_err(error)?;
    }
    let object = jsonc::parse(&text).map_err(error)?;
    let Some(member) = object.members.iter().rev().find(|m| m.key == "tasks") else { return Err("no tasks list".into()) };
    let range = member.value_range.clone();
    let line_start = text[..member.range.start].rfind('\n').map_or(0, |i| i + 1);
    let indent: String = text[line_start..member.range.start].chars().take_while(|c| c.is_whitespace()).collect();
    let mut out = Vec::new();
    // One level of the file's own indent; a tab when it has none.
    let unit = if indent.is_empty() { "\t" } else { indent.as_str() };
    let formatter = serde_json::ser::PrettyFormatter::with_indent(unit.as_bytes());
    let mut ser = serde_json::Serializer::with_formatter(&mut out, formatter);
    Value::Array(entries.to_vec()).serialize(&mut ser).map_err(|e| e.to_string())?;
    let pretty = String::from_utf8(out).map_err(|e| e.to_string())?.replace('\n', &format!("\n{indent}"));
    Ok(format!("{}{}{}", &text[..range.start], pretty, &text[range.end..]))
}

#[cfg(test)]
mod tests;
