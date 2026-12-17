//! launch.json: the launch configurations of `.vstui/launch.json` and of
//! `.vscode/launch.json` (VS Code's file, JSON with comments).

use std::path::{Path, PathBuf};

use serde_json::Value;
use vstui_protocol::{DebugConfiguration, VariableInput};

use crate::jsonc;
use crate::variables;

/// The files read, in the order their configurations are listed.
pub const FILES: [&str; 2] = [".vstui/launch.json", ".vscode/launch.json"];

/// A configuration: what the view lists, and the whole object, which goes
/// to the adapter as the launch or attach arguments.
#[derive(Debug, Clone, PartialEq)]
pub struct LaunchConfig {
    pub info: DebugConfiguration,
    pub value: Value,
    /// The `inputs` of its file.
    pub inputs: Vec<VariableInput>,
}

/// The configurations of both files, and what is wrong in them. A missing
/// file has none; a configuration without `type`, `request` or `name` is
/// left out with an error.
pub fn read(root: &Path) -> (Vec<LaunchConfig>, Vec<String>) {
    let mut configs = Vec::new();
    let mut errors = Vec::new();
    for source in FILES {
        let text = match std::fs::read_to_string(root.join(source)) {
            Ok(text) => text,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => {
                errors.push(format!("{source}: {e}"));
                continue;
            }
        };
        read_file(source, &text, &mut configs, &mut errors);
    }
    (configs, errors)
}

/// Reads one file's configurations into `configs`.
fn read_file(source: &str, text: &str, configs: &mut Vec<LaunchConfig>, errors: &mut Vec<String>) {
    let object = match jsonc::parse(text) {
        Ok(object) => object,
        Err(e) => return errors.push(format!("{source}: line {}, column {}: {}", e.line, e.column, e.message)),
    };
    let member = |key: &str| object.members.iter().rev().find(|m| m.key == key).map(|m| &m.value);
    let inputs = match variables::parse_inputs(member("inputs")) {
        Ok(inputs) => inputs,
        Err(e) => {
            errors.push(format!("{source}: {e}"));
            Vec::new()
        }
    };
    let Some(list) = member("configurations") else { return };
    let Some(list) = list.as_array() else { return errors.push(format!("{source}: \"configurations\" must be a list.")) };
    for (i, value) in list.iter().enumerate() {
        match configuration(source, value) {
            Ok(info) => configs.push(LaunchConfig { info, value: value.clone(), inputs: inputs.clone() }),
            Err(e) => errors.push(format!("{source}: configuration {}: {e}", i + 1)),
        }
    }
}

fn configuration(source: &str, value: &Value) -> Result<DebugConfiguration, String> {
    if !value.is_object() {
        return Err("expected an object.".into());
    }
    let text = |key: &str| value.get(key).and_then(Value::as_str).map(String::from);
    let required = |key: &str| text(key).ok_or_else(|| format!("\"{key}\" is missing."));
    let debug_type = required("type")?;
    let request = required("request")?;
    if request != "launch" && request != "attach" {
        return Err("\"request\" must be \"launch\" or \"attach\".".into());
    }
    Ok(DebugConfiguration {
        name: required("name")?,
        debug_type,
        request,
        source: source.into(),
        pre_launch_task: text("preLaunchTask"),
        post_debug_task: text("postDebugTask"),
    })
}

/// The launch.json Debug: Open launch.json opens: the first that exists,
/// else `.vscode/launch.json`, which is made from [`STARTER`]. Returns the
/// path and whether it was made.
pub fn open_or_create(root: &Path) -> Result<(PathBuf, bool), String> {
    if let Some(path) = FILES.iter().map(|f| root.join(f)).find(|p| p.exists()) {
        return Ok((path, false));
    }
    let path = root.join(FILES[1]);
    crate::write_file(&path, STARTER)?;
    Ok((path, true))
}

/// A new launch.json: one example per debug adapter vstui knows.
pub const STARTER: &str = r#"{
  // Launch configurations for Run and Debug (F5).
  // vstui reads .vstui/launch.json and .vscode/launch.json (this format is VS Code's).
  // "type" chooses the debug adapter: see the vstui.debugAdapters setting.
  // Every other field goes to the adapter as it is. Variables such as
  // ${workspaceFolder}, ${file} and ${env:NAME} are replaced first.
  // Node.js needs the js-debug adapter: add it to vstui.debugAdapters as "node".
  "version": "0.2.0",
  "configurations": [
    {
      // C, C++ and Rust with lldb-dap.
      "type": "lldb",
      "request": "launch",
      "name": "Launch program (lldb-dap)",
      "program": "${workspaceFolder}/target/debug/${workspaceFolderBasename}",
      "args": [],
      "cwd": "${workspaceFolder}"
    },
    {
      // Python with debugpy (pip install debugpy).
      "type": "debugpy",
      "request": "launch",
      "name": "Python: Current File",
      "program": "${file}",
      "console": "integratedTerminal"
    },
    {
      // Go with Delve (dlv).
      "type": "go",
      "request": "launch",
      "name": "Go: Launch Package",
      "mode": "auto",
      "program": "${fileDirname}"
    }
  ]
}
"#;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn write(root: &Path, rel: &str, text: &str) {
        let path = root.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    #[test]
    fn configurations_of_both_files_vstui_first_with_comments_and_trailing_commas() {
        let dir = tempfile::tempdir().unwrap();
        write(
            dir.path(),
            ".vscode/launch.json",
            r#"{
              // VS Code's
              "version": "0.2.0",
              "configurations": [
                {"type": "lldb", "request": "launch", "name": "Code", "program": "a", "preLaunchTask": "build",},
              ],
              "compounds": [],
            }"#,
        );
        write(
            dir.path(),
            ".vstui/launch.json",
            r#"{"configurations": [{"type": "debugpy", "request": "attach", "name": "Mine", "port": 5678}]}"#,
        );
        let (configs, errors) = read(dir.path());
        assert_eq!(errors, Vec::<String>::new());
        let names: Vec<(&str, &str, &str, &str)> = configs
            .iter()
            .map(|c| (c.info.name.as_str(), c.info.debug_type.as_str(), c.info.request.as_str(), c.info.source.as_str()))
            .collect();
        assert_eq!(names, [("Mine", "debugpy", "attach", ".vstui/launch.json"), ("Code", "lldb", "launch", ".vscode/launch.json")]);
        assert_eq!(configs[1].info.pre_launch_task.as_deref(), Some("build"));
        assert_eq!(configs[1].value["program"], json!("a"));
        assert_eq!(configs[0].value["port"], json!(5678));
    }

    #[test]
    fn no_files_no_configurations() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read(dir.path()), (Vec::new(), Vec::new()));
    }

    #[test]
    fn errors_name_the_file_and_what_is_wrong() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), ".vstui/launch.json", "{\n  \"configurations\": [\n");
        write(
            dir.path(),
            ".vscode/launch.json",
            r#"{"configurations": [{"request": "launch", "name": "No type"}, {"type": "x", "request": "run", "name": "Bad"}, 3, {"type": "x", "request": "launch", "name": "Good"}]}"#,
        );
        let (configs, errors) = read(dir.path());
        assert_eq!(configs.iter().map(|c| c.info.name.as_str()).collect::<Vec<_>>(), ["Good"]);
        assert_eq!(errors.len(), 4, "{errors:?}");
        assert!(errors[0].starts_with(".vstui/launch.json: line "), "{}", errors[0]);
        assert_eq!(errors[1], ".vscode/launch.json: configuration 1: \"type\" is missing.");
        assert_eq!(errors[2], ".vscode/launch.json: configuration 2: \"request\" must be \"launch\" or \"attach\".");
        assert_eq!(errors[3], ".vscode/launch.json: configuration 3: expected an object.");
    }

    #[test]
    fn inputs_belong_to_their_file() {
        let dir = tempfile::tempdir().unwrap();
        write(
            dir.path(),
            ".vscode/launch.json",
            r#"{"configurations": [{"type": "x", "request": "launch", "name": "A", "args": ["${input:args}"]}],
                "inputs": [{"id": "args", "type": "promptString", "description": "Args"}]}"#,
        );
        let (configs, errors) = read(dir.path());
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(configs[0].inputs.len(), 1);
        assert_eq!(configs[0].inputs[0].id, "args");
    }

    #[test]
    fn open_or_create_makes_the_starter_in_vscode_once() {
        let dir = tempfile::tempdir().unwrap();
        let (path, created) = open_or_create(dir.path()).unwrap();
        assert!(created);
        assert_eq!(path, dir.path().join(".vscode/launch.json"));
        let (configs, errors) = read(dir.path());
        assert!(errors.is_empty(), "{errors:?}");
        let types: Vec<&str> = configs.iter().map(|c| c.info.debug_type.as_str()).collect();
        assert_eq!(types, ["lldb", "debugpy", "go"]);
        assert_eq!(open_or_create(dir.path()).unwrap(), (path, false));
        write(dir.path(), ".vstui/launch.json", "{}");
        assert_eq!(open_or_create(dir.path()).unwrap(), (dir.path().join(".vstui/launch.json"), false));
    }
}
