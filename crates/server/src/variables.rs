//! Variables in launch configurations and tasks, as VS Code substitutes
//! them: `${workspaceFolder}`, `${file}`, `${env:NAME}`, `${config:key}`,
//! `${input:id}` and the rest. Shared by debugging and tasks.
//!
//! `${input:…}` values are asked by the UI before the request: the server
//! answers with [`inputs_needed`], and the UI sends the values back in
//! [`VarContext::inputs`].

use std::collections::BTreeMap;
use std::fmt;
use std::path::{Path, PathBuf};

use serde_json::Value;
use vstui_protocol::{InputKind, InputOption, VariableInput};

/// What variables are made of.
#[derive(Debug, Clone, Default)]
pub struct VarContext {
    pub workspace_folder: PathBuf,
    /// The active editor's file.
    pub file: Option<PathBuf>,
    /// The cursor's line in the active editor, from 1.
    pub line: Option<u32>,
    /// The selected text of the active editor.
    pub selected_text: Option<String>,
    /// The environment of the server.
    pub env: BTreeMap<String, String>,
    /// The server's working folder.
    pub cwd: PathBuf,
    pub home: Option<PathBuf>,
    /// The settings that apply, by key.
    pub settings: BTreeMap<String, Value>,
    /// The values of `${input:id}`, by id.
    pub inputs: BTreeMap<String, String>,
    /// The values of `${command:id}` the caller knows, by id.
    pub commands: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VarError {
    /// Not a variable vstui knows.
    Unknown(String),
    /// `${command:…}` vstui does not run.
    Unsupported(String),
    /// `${file}` and the like without an active editor.
    NoEditor(String),
    UnknownSetting(String),
    /// `${input:id}` without a value.
    MissingInput(String),
    /// `${input:id}` that `inputs` does not declare, or declares wrongly.
    BadInput(String),
}

impl fmt::Display for VarError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            VarError::Unknown(name) => write!(f, "Unknown variable ${{{name}}}."),
            VarError::Unsupported(name) => write!(f, "${{{name}}} is not supported in vstui."),
            VarError::NoEditor(name) => write!(f, "${{{name}}} needs an open file in the editor."),
            VarError::UnknownSetting(key) => write!(f, "${{config:{key}}}: there is no setting {key}."),
            VarError::MissingInput(id) => write!(f, "${{input:{id}}} has no value."),
            VarError::BadInput(message) => f.write_str(message),
        }
    }
}

/// `value` with every `${…}` replaced. Text without a closing `}` stays.
pub fn substitute(value: &str, ctx: &VarContext) -> Result<String, VarError> {
    let mut out = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(start) = rest.find("${") {
        let Some(len) = rest[start + 2..].find('}') else { break };
        out.push_str(&rest[..start]);
        out.push_str(&resolve(&rest[start + 2..start + 2 + len], ctx)?);
        rest = &rest[start + 3 + len..];
    }
    out.push_str(rest);
    Ok(out)
}

/// The value of one variable, the text between `${` and `}`.
fn resolve(name: &str, ctx: &VarContext) -> Result<String, VarError> {
    if let Some((kind, arg)) = name.split_once(':') {
        return match kind {
            "env" => Ok(ctx.env.get(arg).cloned().unwrap_or_default()),
            "config" => ctx.settings.get(arg).map(setting_text).ok_or_else(|| VarError::UnknownSetting(arg.into())),
            "input" => ctx.inputs.get(arg).cloned().ok_or_else(|| VarError::MissingInput(arg.into())),
            "command" => ctx.commands.get(arg).cloned().ok_or_else(|| VarError::Unsupported(name.into())),
            _ => Err(VarError::Unknown(name.into())),
        };
    }
    let root = &ctx.workspace_folder;
    let file = || ctx.file.as_deref().ok_or_else(|| VarError::NoEditor(name.into()));
    let text = |p: &Path| p.display().to_string();
    let relative = |p: &Path| p.strip_prefix(root).unwrap_or(p).to_path_buf();
    Ok(match name {
        "workspaceFolder" | "workspaceRoot" | "fileWorkspaceFolder" => text(root),
        "workspaceFolderBasename" => file_name(root),
        "file" => text(file()?),
        "relativeFile" => text(&relative(file()?)),
        "relativeFileDirname" => text(&relative(file()?.parent().unwrap_or(root))),
        "fileBasename" => file_name(file()?),
        "fileBasenameNoExtension" => file()?.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
        "fileDirname" => text(file()?.parent().unwrap_or(Path::new("/"))),
        "fileExtname" => file()?.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default(),
        "lineNumber" => ctx.line.filter(|_| ctx.file.is_some()).ok_or_else(|| VarError::NoEditor(name.into()))?.to_string(),
        "selectedText" => {
            file()?;
            ctx.selected_text.clone().unwrap_or_default()
        }
        "cwd" => text(&ctx.cwd),
        "userHome" => ctx.home.as_deref().map(text).unwrap_or_default(),
        "pathSeparator" | "/" => std::path::MAIN_SEPARATOR.to_string(),
        _ => return Err(VarError::Unknown(name.into())),
    })
}

fn file_name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// A setting as text: a string as it is, anything else as JSON.
fn setting_text(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

/// Substitutes every string in `value`, at any depth. Object keys stay.
pub fn substitute_json(value: &Value, ctx: &VarContext) -> Result<Value, VarError> {
    Ok(match value {
        Value::String(s) => Value::String(substitute(s, ctx)?),
        Value::Array(items) => Value::Array(items.iter().map(|i| substitute_json(i, ctx)).collect::<Result<_, _>>()?),
        Value::Object(map) => {
            Value::Object(map.iter().map(|(k, v)| Ok((k.clone(), substitute_json(v, ctx)?))).collect::<Result<_, VarError>>()?)
        }
        other => other.clone(),
    })
}

/// The `inputs` of a launch.json or tasks.json. An entry of another type
/// than promptString or pickString is an error.
pub fn parse_inputs(value: Option<&Value>) -> Result<Vec<VariableInput>, String> {
    let Some(value) = value else { return Ok(Vec::new()) };
    let items = value.as_array().ok_or("inputs: expected a list")?;
    items.iter().map(parse_input).collect()
}

fn parse_input(item: &Value) -> Result<VariableInput, String> {
    let text = |key: &str| item.get(key).and_then(Value::as_str).map(String::from);
    let id = text("id").ok_or("inputs: an entry without an id")?;
    let kind = match text("type").as_deref() {
        Some("promptString") => InputKind::PromptString,
        Some("pickString") => InputKind::PickString,
        Some(other) => return Err(format!("Input {id}: type {other} is not supported in vstui.")),
        None => return Err(format!("Input {id}: it has no type.")),
    };
    let option = |o: &Value| match o {
        Value::String(s) => Some(InputOption { label: s.clone(), value: s.clone() }),
        Value::Object(_) => {
            let value = o.get("value")?.as_str()?.to_string();
            let label = o.get("label").and_then(Value::as_str).map_or_else(|| value.clone(), String::from);
            Some(InputOption { label, value })
        }
        _ => None,
    };
    let options = match item.get("options") {
        None => Vec::new(),
        Some(list) => list
            .as_array()
            .and_then(|l| l.iter().map(option).collect::<Option<Vec<_>>>())
            .ok_or_else(|| format!("Input {id}: options must be strings or {{\"label\", \"value\"}}."))?,
    };
    Ok(VariableInput {
        id,
        kind,
        description: text("description").unwrap_or_default(),
        default: text("default"),
        options,
        password: item.get("password").and_then(Value::as_bool).unwrap_or(false),
    })
}

/// The inputs `value` uses that have no value in `resolved`, in the order
/// they first appear. An id `declared` does not have is an error.
pub fn inputs_needed(
    value: &Value,
    declared: &[VariableInput],
    resolved: &BTreeMap<String, String>,
) -> Result<Vec<VariableInput>, VarError> {
    let mut ids = Vec::new();
    input_ids(value, &mut ids);
    let mut needed: Vec<VariableInput> = Vec::new();
    for id in ids {
        if resolved.contains_key(&id) || needed.iter().any(|i| i.id == id) {
            continue;
        }
        let input = declared.iter().find(|i| i.id == id);
        needed.push(input.cloned().ok_or_else(|| VarError::BadInput(format!("${{input:{id}}} is not in the inputs of the file.")))?);
    }
    Ok(needed)
}

/// The ids of `${input:…}` in every string of `value`.
fn input_ids(value: &Value, ids: &mut Vec<String>) {
    match value {
        Value::String(s) => {
            let mut rest = s.as_str();
            while let Some(start) = rest.find("${input:") {
                let Some(len) = rest[start..].find('}') else { break };
                ids.push(rest[start + 8..start + len].to_string());
                rest = &rest[start + len..];
            }
        }
        Value::Array(items) => items.iter().for_each(|i| input_ids(i, ids)),
        Value::Object(map) => map.values().for_each(|v| input_ids(v, ids)),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ctx() -> VarContext {
        VarContext {
            workspace_folder: PathBuf::from("/work/proj"),
            file: Some(PathBuf::from("/work/proj/src/main.rs")),
            line: Some(12),
            selected_text: Some("count".into()),
            env: BTreeMap::from([("HOME".into(), "/home/me".into()), ("RUST_LOG".into(), "debug".into())]),
            cwd: PathBuf::from("/work/proj"),
            home: Some(PathBuf::from("/home/me")),
            settings: BTreeMap::from([("editor.tabSize".into(), json!(4)), ("terminal.integrated.cwd".into(), json!("sub"))]),
            inputs: BTreeMap::from([("args".into(), "--fast".into())]),
            commands: BTreeMap::new(),
        }
    }

    fn sub(text: &str) -> Result<String, VarError> {
        substitute(text, &ctx())
    }

    #[test]
    fn every_variable_of_the_workspace_and_the_active_editor() {
        let cases = [
            ("${workspaceFolder}", "/work/proj"),
            ("${workspaceRoot}", "/work/proj"),
            ("${workspaceFolderBasename}", "proj"),
            ("${file}", "/work/proj/src/main.rs"),
            ("${relativeFile}", "src/main.rs"),
            ("${relativeFileDirname}", "src"),
            ("${fileBasename}", "main.rs"),
            ("${fileBasenameNoExtension}", "main"),
            ("${fileDirname}", "/work/proj/src"),
            ("${fileExtname}", ".rs"),
            ("${fileWorkspaceFolder}", "/work/proj"),
            ("${lineNumber}", "12"),
            ("${selectedText}", "count"),
            ("${cwd}", "/work/proj"),
            ("${userHome}", "/home/me"),
            ("${pathSeparator}", "/"),
            ("${/}", "/"),
            ("${env:RUST_LOG}", "debug"),
            ("${env:NOT_SET}", ""),
            ("${config:editor.tabSize}", "4"),
            ("${config:terminal.integrated.cwd}", "sub"),
            ("${input:args}", "--fast"),
        ];
        for (text, want) in cases {
            assert_eq!(sub(text).as_deref(), Ok(want), "{text}");
        }
    }

    #[test]
    fn variables_inside_text_and_text_without_a_closing_brace() {
        assert_eq!(sub("${workspaceFolder}/target/debug/${fileBasenameNoExtension}").unwrap(), "/work/proj/target/debug/main");
        assert_eq!(sub("cost: $5 and ${").unwrap(), "cost: $5 and ${");
        assert_eq!(sub("plain").unwrap(), "plain");
    }

    #[test]
    fn unknown_and_unsupported_variables_are_errors_naming_them() {
        assert_eq!(sub("${nope}"), Err(VarError::Unknown("nope".into())));
        assert_eq!(sub("${nope}").unwrap_err().to_string(), "Unknown variable ${nope}.");
        assert_eq!(sub("${command:pickProcess}"), Err(VarError::Unsupported("command:pickProcess".into())));
        assert_eq!(sub("${command:pickProcess}").unwrap_err().to_string(), "${command:pickProcess} is not supported in vstui.");
        assert_eq!(sub("${config:no.such}"), Err(VarError::UnknownSetting("no.such".into())));
        assert_eq!(sub("${input:other}"), Err(VarError::MissingInput("other".into())));
    }

    #[test]
    fn a_known_command_gives_its_value() {
        let mut ctx = ctx();
        ctx.commands.insert("pickProcess".into(), "4242".into());
        assert_eq!(substitute("${command:pickProcess}", &ctx).unwrap(), "4242");
    }

    #[test]
    fn editor_variables_without_an_editor_are_errors() {
        let ctx = VarContext { file: None, line: None, selected_text: None, ..ctx() };
        for name in ["file", "relativeFile", "fileBasename", "fileDirname", "lineNumber", "selectedText"] {
            assert_eq!(substitute(&format!("${{{name}}}"), &ctx), Err(VarError::NoEditor(name.into())), "{name}");
        }
        assert_eq!(substitute("${file}", &ctx).unwrap_err().to_string(), "${file} needs an open file in the editor.");
    }

    #[test]
    fn a_file_outside_the_workspace_is_relative_to_nothing() {
        let ctx = VarContext { file: Some(PathBuf::from("/elsewhere/x.py")), ..ctx() };
        assert_eq!(substitute("${relativeFile}", &ctx).unwrap(), "/elsewhere/x.py");
    }

    #[test]
    fn json_strings_are_substituted_at_any_depth() {
        let value = json!({"program": "${workspaceFolder}/a", "args": ["${input:args}", 3], "env": {"${file}": "${lineNumber}"}});
        let done = substitute_json(&value, &ctx()).unwrap();
        assert_eq!(done, json!({"program": "/work/proj/a", "args": ["--fast", 3], "env": {"${file}": "12"}}));
        assert_eq!(substitute_json(&json!(["${bad}"]), &ctx()), Err(VarError::Unknown("bad".into())));
    }

    #[test]
    fn inputs_are_parsed_with_their_kinds() {
        let inputs = json!([
            {"id": "args", "type": "promptString", "description": "Arguments", "default": "-v", "password": false},
            {"id": "mode", "type": "pickString", "description": "Mode", "options": ["fast", {"label": "Slow", "value": "slow"}], "default": "fast"},
        ]);
        let parsed = parse_inputs(Some(&inputs)).unwrap();
        assert_eq!(parsed[0].kind, InputKind::PromptString);
        assert_eq!(parsed[0].default.as_deref(), Some("-v"));
        assert_eq!(parsed[1].kind, InputKind::PickString);
        assert_eq!(
            parsed[1].options,
            [InputOption { label: "fast".into(), value: "fast".into() }, InputOption { label: "Slow".into(), value: "slow".into() }]
        );
        assert_eq!(parse_inputs(None).unwrap(), []);
        let err = parse_inputs(Some(&json!([{"id": "c", "type": "command", "command": "x"}]))).unwrap_err();
        assert_eq!(err, "Input c: type command is not supported in vstui.");
        assert!(parse_inputs(Some(&json!([{"type": "promptString"}]))).is_err());
    }

    #[test]
    fn inputs_needed_are_the_unresolved_ones_in_order() {
        let declared = parse_inputs(Some(&json!([
            {"id": "a", "type": "promptString", "description": "A"},
            {"id": "b", "type": "promptString", "description": "B"},
        ])))
        .unwrap();
        let value = json!({"x": "${input:b} ${input:a}", "y": ["${input:b}"]});
        let ids = |v: Vec<VariableInput>| v.into_iter().map(|i| i.id).collect::<Vec<_>>();
        assert_eq!(ids(inputs_needed(&value, &declared, &BTreeMap::new()).unwrap()), ["b", "a"]);
        let resolved = BTreeMap::from([("b".to_string(), "1".to_string())]);
        assert_eq!(ids(inputs_needed(&value, &declared, &resolved).unwrap()), ["a"]);
        let err = inputs_needed(&json!("${input:zzz}"), &declared, &BTreeMap::new()).unwrap_err();
        assert_eq!(err.to_string(), "${input:zzz} is not in the inputs of the file.");
    }
}
