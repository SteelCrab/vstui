//! A resolved task's command: the argv the terminal runs, with shell
//! quoting as VS Code applies it.

use std::collections::BTreeMap;
use std::path::Path;

use serde_json::{Map, Value};
use vstui_protocol::TaskCommand;

use super::detect::package_manager;

/// Shells quote differently.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Family {
    Posix,
    PowerShell,
    Cmd,
}

fn family(shell: &str) -> Family {
    let name = Path::new(shell).file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
    match name.as_str() {
        "pwsh" | "powershell" => Family::PowerShell,
        "cmd" => Family::Cmd,
        _ => Family::Posix,
    }
}

/// VS Code's `ShellQuoting`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Quoting {
    Escape,
    Strong,
    Weak,
}

/// An argument quoted for a shell. A plain string is quoted (strongly)
/// only when it has white space, so `$HOME` and globs still expand.
fn quote(value: &str, quoting: Option<Quoting>, family: Family) -> String {
    let quoting = match quoting {
        Some(q) => q,
        None if value.chars().any(char::is_whitespace) && !quoted(value) => Quoting::Strong,
        None => return value.to_string(),
    };
    match (family, quoting) {
        (Family::Posix, Quoting::Strong) => format!("'{}'", value.replace('\'', r"'\''")),
        (Family::Posix, Quoting::Weak) => format!("\"{}\"", escape_with(value, "\"\\", '\\')),
        (Family::Posix, Quoting::Escape) => escape_with(value, " \t\"'$`\\|&;<>()*?[]#~!{}", '\\'),
        (Family::PowerShell, Quoting::Strong) => format!("'{}'", value.replace('\'', "''")),
        (Family::PowerShell, Quoting::Weak) => format!("\"{}\"", escape_with(value, "\"`", '`')),
        (Family::PowerShell, Quoting::Escape) => escape_with(value, " \t\"'$`|&;<>(){},", '`'),
        (Family::Cmd, Quoting::Escape) => escape_with(value, " \t^&|<>()\"", '^'),
        (Family::Cmd, _) => format!("\"{}\"", value.replace('"', "\"\"")),
    }
}

fn quoted(value: &str) -> bool {
    value.len() >= 2 && ((value.starts_with('"') && value.ends_with('"')) || (value.starts_with('\'') && value.ends_with('\'')))
}

fn escape_with(value: &str, special: &str, escape: char) -> String {
    let mut out = String::with_capacity(value.len());
    for c in value.chars() {
        if special.contains(c) {
            out.push(escape);
        }
        out.push(c);
    }
    out
}

/// A command or an argument: a string, or `{ "value", "quoting" }`. A
/// value that is a list is joined with spaces, as VS Code does.
fn part(value: &Value) -> Option<(String, Option<Quoting>)> {
    match value {
        Value::String(s) => Some((s.clone(), None)),
        Value::Object(o) => {
            let value = match o.get("value")? {
                Value::String(s) => s.clone(),
                Value::Array(items) => items.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "),
                _ => return None,
            };
            let quoting = match o.get("quoting").and_then(Value::as_str) {
                Some("escape") => Some(Quoting::Escape),
                Some("strong") => Some(Quoting::Strong),
                Some("weak") => Some(Quoting::Weak),
                _ => None,
            };
            Some((value, quoting))
        }
        Value::Number(n) => Some((n.to_string(), None)),
        Value::Bool(b) => Some((b.to_string(), None)),
        _ => None,
    }
}

fn parts(value: Option<&Value>) -> Vec<(String, Option<Quoting>)> {
    match value {
        Some(Value::Array(items)) => items.iter().filter_map(part).collect(),
        _ => Vec::new(),
    }
}

/// The command of a task whose variables are substituted. `shell` is the
/// terminal's shell (`terminal.integrated.shell`, `$SHELL`). None for a
/// task that only has `dependsOn`.
pub fn build(def: &Map<String, Value>, root: &Path, shell: &str) -> Result<Option<TaskCommand>, String> {
    let options = def.get("options").and_then(Value::as_object);
    let option = |key: &str| options.and_then(|o| o.get(key));
    let cwd = match option("cwd").and_then(Value::as_str) {
        Some(dir) if Path::new(dir).is_absolute() => Path::new(dir).to_path_buf(),
        Some(dir) => root.join(dir),
        None => root.to_path_buf(),
    };
    let env: BTreeMap<String, String> = option("env")
        .and_then(Value::as_object)
        .map(|env| env.iter().map(|(k, v)| (k.clone(), v.as_str().map_or_else(|| v.to_string(), String::from))).collect())
        .unwrap_or_default();
    let shell_options = option("shell").and_then(Value::as_object);
    let shell_exe = shell_options.and_then(|s| s.get("executable")).and_then(Value::as_str).unwrap_or(shell).to_string();
    let shell_args: Option<Vec<String>> = shell_options
        .and_then(|s| s.get("args"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect());
    let family = family(&shell_exe);
    let through_shell = |line: String| {
        let mut argv = vec![shell_exe.clone()];
        argv.extend(shell_args.clone().unwrap_or_else(|| match family {
            Family::Posix => vec!["-c".into()],
            Family::PowerShell => vec!["-Command".into()],
            Family::Cmd => vec!["/d".into(), "/c".into()],
        }));
        argv.push(line.clone());
        (argv, line)
    };
    let task_type = def.get("type").and_then(Value::as_str);
    let command = def.get("command").and_then(part);
    let args = parts(def.get("args"));
    let (argv, display, cwd) = match task_type {
        Some("shell") => {
            let Some((command, quoting)) = command else { return Err("The task has no command.".into()) };
            let line = match args.is_empty() {
                // Without args the command is a whole command line.
                true if quoting.is_none() => command,
                _ => std::iter::once(quote(&command, quoting, family))
                    .chain(args.iter().map(|(a, q)| quote(a, *q, family)))
                    .collect::<Vec<_>>()
                    .join(" "),
            };
            let (argv, display) = through_shell(line);
            (argv, display, cwd)
        }
        Some("process") | None => {
            let Some((command, _)) = command else { return Ok(None) };
            let argv: Vec<String> = std::iter::once(command).chain(args.into_iter().map(|(a, _)| a)).collect();
            let display = argv.iter().map(|a| quote(a, None, Family::Posix)).collect::<Vec<_>>().join(" ");
            (argv, display, cwd)
        }
        Some("npm") => {
            let script = def.get("script").and_then(Value::as_str).ok_or("The npm task has no script.")?;
            let dir = match def.get("path").and_then(Value::as_str) {
                Some(path) if !path.is_empty() => root.join(path),
                _ => cwd,
            };
            let line = format!("{} run {}", package_manager(&dir), quote(script, None, family));
            let (argv, display) = through_shell(line);
            (argv, display, dir)
        }
        Some("cargo") => {
            let Some((command, _)) = command else { return Err("The cargo task has no command.".into()) };
            let argv: Vec<String> = ["cargo".to_string(), command].into_iter().chain(args.into_iter().map(|(a, _)| a)).collect();
            let display = argv.iter().map(|a| quote(a, None, Family::Posix)).collect::<Vec<_>>().join(" ");
            (argv, display, cwd)
        }
        Some(other) => return Err(format!("Tasks of type \"{other}\" are not supported in vstui.")),
    };
    Ok(Some(TaskCommand { argv, cwd: cwd.display().to_string(), env, display }))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn def(value: Value) -> Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    fn argv(value: Value) -> Vec<String> {
        build(&def(value), Path::new("/w"), "/bin/zsh").unwrap().unwrap().argv
    }

    #[test]
    fn shell_tasks_run_their_line_in_the_shell() {
        assert_eq!(argv(json!({"type": "shell", "command": "make all && echo $HOME"})), ["/bin/zsh", "-c", "make all && echo $HOME"]);
        assert_eq!(
            argv(json!({"type": "shell", "command": "tsc", "args": ["-p", "my dir/tsconfig.json", "$HOME"]})),
            ["/bin/zsh", "-c", "tsc -p 'my dir/tsconfig.json' $HOME"]
        );
        assert_eq!(
            argv(json!({"type": "shell", "command": "echo", "args": [
                {"value": "it's", "quoting": "strong"},
                {"value": "a \"b\" $c", "quoting": "weak"},
                {"value": "x y;z", "quoting": "escape"},
                "\"already quoted\""
            ]})),
            ["/bin/zsh", "-c", r#"echo 'it'\''s' "a \"b\" $c" x\ y\;z "already quoted""#]
        );
    }

    #[test]
    fn shell_options_choose_the_shell_and_its_quoting() {
        let pwsh = json!({"type": "shell", "command": "echo", "args": ["a b", {"value": "it's", "quoting": "strong"}],
            "options": {"shell": {"executable": "pwsh"}}});
        assert_eq!(argv(pwsh), ["pwsh", "-Command", "echo 'a b' 'it''s'"]);
        let cmd = json!({"type": "shell", "command": "dir", "args": ["a b"], "options": {"shell": {"executable": "cmd.exe"}}});
        assert_eq!(argv(cmd), ["cmd.exe", "/d", "/c", "dir \"a b\""]);
        let bash = json!({"type": "shell", "command": "ls", "options": {"shell": {"executable": "bash", "args": ["-lc"]}}});
        assert_eq!(argv(bash), ["bash", "-lc", "ls"]);
    }

    #[test]
    fn process_tasks_run_without_a_shell() {
        let c = build(&def(json!({"type": "process", "command": "node", "args": ["a b.js", 3]})), Path::new("/w"), "/bin/sh").unwrap().unwrap();
        assert_eq!(c.argv, ["node", "a b.js", "3"]);
        assert_eq!(c.display, "node 'a b.js' 3");
        assert_eq!(c.cwd, "/w");
    }

    #[test]
    fn cwd_and_env() {
        let c = build(&def(json!({"type": "shell", "command": "x", "options": {"cwd": "sub", "env": {"A": "1", "B": 2}}})), Path::new("/w"), "sh")
            .unwrap()
            .unwrap();
        assert_eq!(c.cwd, "/w/sub");
        assert_eq!(c.env.get("A").map(String::as_str), Some("1"));
        assert_eq!(c.env.get("B").map(String::as_str), Some("2"));
        let c = build(&def(json!({"type": "shell", "command": "x", "options": {"cwd": "/tmp"}})), Path::new("/w"), "sh").unwrap().unwrap();
        assert_eq!(c.cwd, "/tmp");
    }

    #[test]
    fn detected_types() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("yarn.lock"), "").unwrap();
        let c = build(&def(json!({"type": "npm", "script": "build"})), dir.path(), "/bin/sh").unwrap().unwrap();
        assert_eq!(c.argv, ["/bin/sh", "-c", "yarn run build"]);
        let c = build(&def(json!({"type": "cargo", "command": "test", "args": ["--", "--nocapture"]})), dir.path(), "/bin/sh").unwrap().unwrap();
        assert_eq!(c.argv, ["cargo", "test", "--", "--nocapture"]);
        assert_eq!(build(&def(json!({"type": "gulp", "task": "x"})), dir.path(), "sh").unwrap_err(), "Tasks of type \"gulp\" are not supported in vstui.");
        assert_eq!(build(&def(json!({"label": "all", "dependsOn": ["a"]})), dir.path(), "sh").unwrap(), None);
    }
}
