use std::collections::BTreeMap;
use std::fs;

use serde_json::json;
use vstui_protocol::{InputKind, TaskGroup};

use super::config::PLATFORM;
use super::*;

fn write(root: &Path, name: &str, text: &str) {
    let path = root.join(name);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn ctx(root: &Path) -> VarContext {
    VarContext { workspace_folder: root.to_path_buf(), file: Some(root.join("src/a.ts")), line: Some(3), ..VarContext::default() }
}

#[test]
fn tasks_json_fields_globals_and_platform_sections() {
    let dir = tempfile::tempdir().unwrap();
    let text = format!(
        r#"{{
        // comments are fine
        "version": "2.0.0",
        "options": {{ "cwd": "sub", "env": {{ "A": "1" }} }},
        "presentation": {{ "reveal": "silent" }},
        "tasks": [
            {{
                "label": "build",
                "type": "shell",
                "command": "make",
                "group": {{ "kind": "build", "isDefault": true }},
                "problemMatcher": "$gcc",
                "detail": "Builds it",
                "options": {{ "env": {{ "B": "2" }} }},
                "{PLATFORM}": {{ "command": "gmake", "options": {{ "env": {{ "C": "3" }} }} }},
            }},
            {{ "label": "watch", "type": "shell", "command": "tsc -w", "isBackground": true,
               "problemMatcher": ["$tsc-watch", {{ "owner": "x", "pattern": {{ "regexp": "^(.*)$", "message": 1 }} }}],
               "presentation": {{ "panel": "dedicated" }}, "hide": true }},
            {{ "label": "all", "dependsOn": ["build", "watch"], "dependsOrder": "sequence", "group": "test" }},
            {{ "type": "shell", "command": "echo hi" }},
            3
        ]
    }}"#
    );
    write(dir.path(), ".vscode/tasks.json", &text);
    let result = list(dir.path());
    assert_eq!(result.errors, ["tasks.json: task 5 is not an object."]);
    let labels: Vec<&str> = result.tasks.iter().map(|t| t.label.as_str()).collect();
    assert_eq!(labels, ["build", "watch", "all", "echo hi"]);
    let build = &result.tasks[0];
    assert_eq!(build.task_type, "shell");
    assert_eq!(build.source, "Workspace");
    assert_eq!(build.group, Some(TaskGroup { kind: "build".into(), is_default: true }));
    assert_eq!(build.problem_matchers, [json!("$gcc")]);
    assert_eq!(build.detail.as_deref(), Some("Builds it"));
    assert_eq!(build.presentation.get("reveal"), Some(&json!("silent")));
    assert!(build.configured);
    let watch = &result.tasks[1];
    assert!(watch.is_background && watch.hide);
    assert_eq!(watch.problem_matchers.len(), 2);
    assert_eq!(watch.presentation.get("panel"), Some(&json!("dedicated")));
    assert_eq!(watch.presentation.get("reveal"), Some(&json!("silent")), "global presentation");
    let all = &result.tasks[2];
    assert_eq!(all.depends_on, ["build", "watch"]);
    assert!(all.depends_in_sequence);
    assert_eq!(all.task_type, "");
    assert_eq!(all.group, Some(TaskGroup { kind: "test".into(), is_default: false }));

    let resolved = resolve(dir.path(), "build", &ctx(dir.path()), "/bin/sh").unwrap();
    let command = resolved.command.unwrap();
    assert_eq!(command.argv, ["/bin/sh", "-c", "gmake"]);
    assert_eq!(command.cwd, dir.path().join("sub").display().to_string());
    let env: Vec<(&str, &str)> = command.env.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    assert_eq!(env, [("A", "1"), ("B", "2"), ("C", "3")]);
    assert_eq!(resolve(dir.path(), "all", &ctx(dir.path()), "/bin/sh").unwrap().command, None);
    assert_eq!(resolve(dir.path(), "nope", &ctx(dir.path()), "/bin/sh").unwrap_err(), "There is no task \"nope\".");
}

#[test]
fn a_broken_tasks_json_is_an_error() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), ".vscode/tasks.json", "{ \"tasks\": [ ");
    let result = list(dir.path());
    assert!(result.tasks.is_empty());
    assert!(result.errors[0].starts_with("tasks.json:1:"), "{:?}", result.errors);
}

#[test]
fn variables_and_inputs() {
    let dir = tempfile::tempdir().unwrap();
    write(
        dir.path(),
        ".vscode/tasks.json",
        r#"{ "version": "2.0.0",
            "tasks": [
                { "label": "lint", "type": "process", "command": "eslint", "args": ["${relativeFile}", "--max=${input:max}", "${input:mode}"],
                  "problemMatcher": "$eslint-stylish", "detail": "${input:not-substituted}" },
                { "label": "bad", "type": "shell", "command": "${nope}" },
                { "label": "undeclared", "type": "shell", "command": "${input:other}" }
            ],
            "inputs": [
                { "id": "max", "type": "promptString", "description": "Most warnings", "default": "0" },
                { "id": "mode", "type": "pickString", "description": "Mode", "options": ["fix", { "label": "Check", "value": "--check" }] }
            ]
        }"#,
    );
    let mut ctx = ctx(dir.path());
    let first = resolve(dir.path(), "lint", &ctx, "/bin/sh").unwrap();
    assert_eq!(first.command, None);
    let ids: Vec<&str> = first.inputs.iter().map(|i| i.id.as_str()).collect();
    assert_eq!(ids, ["max", "mode"]);
    assert_eq!(first.inputs[1].kind, InputKind::PickString);
    ctx.inputs = BTreeMap::from([("max".into(), "5".into()), ("mode".into(), "--check".into())]);
    let command = resolve(dir.path(), "lint", &ctx, "/bin/sh").unwrap().command.unwrap();
    assert_eq!(command.argv, ["eslint", "src/a.ts", "--max=5", "--check"]);
    assert_eq!(resolve(dir.path(), "bad", &ctx, "/bin/sh").unwrap_err(), "Unknown variable ${nope}.");
    assert!(resolve(dir.path(), "undeclared", &ctx, "/bin/sh").unwrap_err().contains("not in the inputs"));
}

#[test]
fn detected_npm_and_cargo_tasks_and_their_customization() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), "package.json", r#"{ "scripts": { "build": "tsc -p .", "test": "bun test", "lint": "eslint ." } }"#);
    write(dir.path(), "Cargo.toml", "[package]\nname = \"x\"\n");
    write(dir.path(), "pnpm-lock.yaml", "");
    let result = list(dir.path());
    let labels: Vec<&str> = result.tasks.iter().map(|t| t.label.as_str()).collect();
    assert_eq!(
        labels,
        ["npm: build", "npm: lint", "npm: test", "rust: cargo build", "rust: cargo check", "rust: cargo test", "rust: cargo clean", "rust: cargo run"]
    );
    let build = &result.tasks[0];
    assert_eq!((build.task_type.as_str(), build.source.as_str()), ("npm", "npm"));
    assert_eq!(build.detail.as_deref(), Some("tsc -p ."));
    assert_eq!(build.group.as_ref().map(|g| g.kind.as_str()), Some("build"));
    assert!(!build.configured);
    assert_eq!(result.tasks[3].problem_matchers, [json!("$rustc")]);
    let command = resolve(dir.path(), "npm: build", &ctx(dir.path()), "/bin/sh").unwrap().command.unwrap();
    assert_eq!(command.argv, ["/bin/sh", "-c", "pnpm run build"]);

    // tasks.json customizes the detected build: its label and matcher win,
    // and the detected task is listed once.
    write(
        dir.path(),
        ".vscode/tasks.json",
        r#"{ "version": "2.0.0", "tasks": [ { "type": "npm", "script": "build", "label": "Build web", "problemMatcher": "$tsc" } ] }"#,
    );
    let result = list(dir.path());
    let labels: Vec<&str> = result.tasks.iter().map(|t| t.label.as_str()).collect();
    assert_eq!(labels[..3], ["Build web", "npm: lint", "npm: test"]);
    let custom = &result.tasks[0];
    assert!(custom.configured);
    assert_eq!(custom.source, "npm");
    assert_eq!(custom.problem_matchers, [json!("$tsc")]);
    assert_eq!(custom.detail.as_deref(), Some("tsc -p ."));
}

#[test]
fn configure_creates_tasks_json_from_the_template() {
    let dir = tempfile::tempdir().unwrap();
    let result = configure(dir.path(), &TasksConfigureParams { label: None, default_group: None }).unwrap();
    assert_eq!(result.line, 0);

    let text = fs::read_to_string(&result.path).unwrap();
    assert!(text.contains("\"label\": \"echo\""));
    assert_eq!(list(dir.path()).tasks[0].label, "echo");
    fs::write(&result.path, "{}").unwrap();
    configure(dir.path(), &TasksConfigureParams { label: None, default_group: None }).unwrap();
    assert_eq!(fs::read_to_string(&result.path).unwrap(), "{}", "an existing file is kept");
}

#[test]
fn configure_adds_a_detected_task_and_sets_the_default_group() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), "package.json", r#"{ "scripts": { "build": "tsc", "compile": "tsc -b" } }"#);
    write(
        dir.path(),
        ".vscode/tasks.json",
        "{\n\t// keep me\n\t\"version\": \"2.0.0\",\n\t\"tasks\": [\n\t\t{ \"label\": \"old\", \"type\": \"shell\", \"command\": \"make\", \"group\": { \"kind\": \"build\", \"isDefault\": true } }\n\t]\n}\n",
    );
    let params = TasksConfigureParams { label: Some("npm: compile".into()), default_group: Some("build".into()) };
    let result = configure(dir.path(), &params).unwrap();
    let text = fs::read_to_string(&result.path).unwrap();
    assert!(text.contains("// keep me"));
    assert!(text.contains("\n\t\t\t\"label\": \"npm: compile\","), "the file's tab indent:\n{text}");
    assert_eq!(text.lines().nth(result.line as usize).map(str::trim), Some("\"label\": \"npm: compile\","));
    let tasks = list(dir.path()).tasks;
    let default: Vec<&str> = tasks.iter().filter(|t| t.group.as_ref().is_some_and(|g| g.kind == "build" && g.is_default)).map(|t| t.label.as_str()).collect();
    assert_eq!(default, ["npm: compile"]);
    let old = tasks.iter().find(|t| t.label == "old").unwrap();
    assert_eq!(old.group, Some(TaskGroup { kind: "build".into(), is_default: false }));
    // Configuring a task tasks.json has only finds it.
    let again = configure(dir.path(), &TasksConfigureParams { label: Some("old".into()), default_group: None }).unwrap();
    assert_eq!(fs::read_to_string(&again.path).unwrap(), text);
    assert!(text.lines().nth(again.line as usize).unwrap().contains("\"label\": \"old\""));
}

#[test]
fn configure_keeps_the_file_s_indent() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), "package.json", r#"{ "scripts": { "x": "echo" } }"#);
    write(dir.path(), ".vscode/tasks.json", "{\n  \"version\": \"2.0.0\",\n  \"tasks\": []\n}\n");
    let result = configure(dir.path(), &TasksConfigureParams { label: Some("npm: x".into()), default_group: None }).unwrap();
    let text = fs::read_to_string(&result.path).unwrap();
    assert!(text.contains("\n      \"label\": \"npm: x\",\n"), "{text}");
    assert!(text.ends_with("  ]\n}\n"), "{text}");
}

#[test]
fn resolve_keeps_variable_values_from_the_shell() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), ".vscode/tasks.json", r#"{ "tasks": [ { "label": "show", "type": "shell", "command": "cat ${file} && echo ${selectedText}" } ] }"#);
    let ctx = VarContext {
        workspace_folder: dir.path().into(),
        file: Some(dir.path().join("$(touch${IFS}pwned).js")),
        selected_text: Some("x;rm${IFS}-rf${IFS}~".into()),
        ..VarContext::default()
    };
    let command = resolve(dir.path(), "show", &ctx, "/bin/sh").unwrap().command.unwrap();
    let file = dir.path().join("$(touch${IFS}pwned).js").display().to_string();
    // The values come from the task's environment, not the command text.
    assert_eq!(command.argv[2], r#"cat "$VSTUI_TASK_VALUE_1" && echo "$VSTUI_TASK_VALUE_2""#);
    assert_eq!((command.env["VSTUI_TASK_VALUE_1"].as_str(), command.env["VSTUI_TASK_VALUE_2"].as_str()), (file.as_str(), "x;rm${IFS}-rf${IFS}~"));
}


#[test]
fn vstui_tasks_json_is_read_and_wins_for_the_same_label() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), ".vscode/tasks.json", r#"{ "tasks": [ { "label": "a", "type": "shell", "command": "vscode-a" }, { "label": "b", "type": "shell", "command": "vscode-b" } ] }"#);
    write(dir.path(), ".vstui/tasks.json", r#"{ "tasks": [ { "label": "b", "type": "shell", "command": "vstui-b" }, { "label": "c", "type": "shell", "command": "vstui-c" } ] }"#);
    let labels: Vec<String> = list(dir.path()).tasks.into_iter().map(|t| t.label).collect();
    assert_eq!(labels, ["a", "b", "c"]);
    let command = |label: &str| resolve(dir.path(), label, &ctx(dir.path()), "/bin/sh").unwrap().command.unwrap().argv[2].clone();
    assert_eq!([command("a"), command("b"), command("c")], ["vscode-a", "vstui-b", "vstui-c"]);
    // Configure opens the file that has the task.
    let found = configure(dir.path(), &TasksConfigureParams { label: Some("c".into()), default_group: None }).unwrap();
    assert!(found.path.ends_with(".vstui/tasks.json"), "{}", found.path);
}

#[test]
fn configure_writes_to_vstui_only_when_only_it_exists() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), "package.json", r#"{ "scripts": { "x": "echo" } }"#);
    write(dir.path(), ".vstui/tasks.json", "{\n\t\"tasks\": []\n}\n");
    let result = configure(dir.path(), &TasksConfigureParams { label: Some("npm: x".into()), default_group: None }).unwrap();
    assert!(result.path.ends_with(".vstui/tasks.json"), "{}", result.path);
    assert!(!dir.path().join(".vscode/tasks.json").exists());
    write(dir.path(), ".vscode/tasks.json", "{\n\t\"tasks\": []\n}\n");
    write(dir.path(), "package.json", r#"{ "scripts": { "x": "echo", "y": "echo" } }"#);
    let result = configure(dir.path(), &TasksConfigureParams { label: Some("npm: y".into()), default_group: None }).unwrap();
    assert!(result.path.ends_with(".vscode/tasks.json"), "{}", result.path);
}
