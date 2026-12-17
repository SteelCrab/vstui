//! Tasks found without tasks.json: the scripts of `package.json` (VS
//! Code's npm extension) and cargo's commands (rust-analyzer's tasks).

use std::path::Path;

use serde_json::{Map, Value, json};

use super::config::{Task, npm_label};

/// The detected tasks of a folder, and problems reading its files.
pub fn detect(root: &Path) -> (Vec<Task>, Vec<String>) {
    let mut tasks = Vec::new();
    let mut errors = Vec::new();
    match npm(root) {
        Ok(found) => tasks.extend(found),
        Err(e) => errors.push(e),
    }
    if root.join("Cargo.toml").is_file() {
        tasks.extend(cargo());
    }
    (tasks, errors)
}

/// A task for each script of `package.json`. `build` and `test` scripts go
/// in the build and test groups, as the npm extension puts them.
fn npm(root: &Path) -> Result<Vec<Task>, String> {
    let path = root.join("package.json");
    let Ok(text) = std::fs::read_to_string(&path) else { return Ok(Vec::new()) };
    let value: Value = serde_json::from_str(&text).map_err(|e| format!("package.json: {e}"))?;
    let Some(scripts) = value.get("scripts").and_then(Value::as_object) else { return Ok(Vec::new()) };
    Ok(scripts
        .iter()
        .map(|(script, command)| {
            let mut def = object(json!({"type": "npm", "script": script, "detail": command.as_str().unwrap_or_default()}));
            match script.as_str() {
                "build" => def.insert("group".into(), json!("build")),
                "test" => def.insert("group".into(), json!("test")),
                _ => None,
            };
            Task { label: npm_label(script, None), def, source: "npm".into(), configured: false }
        })
        .collect())
}

/// rust-analyzer's cargo tasks.
fn cargo() -> Vec<Task> {
    [("build", Some("build")), ("check", Some("build")), ("test", Some("test")), ("clean", None), ("run", None)]
        .into_iter()
        .map(|(command, group)| {
            let mut def = object(json!({"type": "cargo", "command": command, "problemMatcher": ["$rustc"]}));
            if let Some(group) = group {
                def.insert("group".into(), json!(group));
            }
            Task { label: format!("rust: cargo {command}"), def, source: "rust".into(), configured: false }
        })
        .collect()
}

fn object(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        _ => Map::new(),
    }
}

/// The package manager of a folder, from its lock file.
pub fn package_manager(dir: &Path) -> &'static str {
    let has = |name: &str| dir.join(name).is_file();
    if has("pnpm-lock.yaml") {
        "pnpm"
    } else if has("yarn.lock") {
        "yarn"
    } else if has("bun.lockb") || has("bun.lock") {
        "bun"
    } else {
        "npm"
    }
}
