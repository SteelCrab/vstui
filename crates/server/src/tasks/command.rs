//! A resolved task's command: the argv the terminal runs, with shell
//! quoting as VS Code applies it.

use std::collections::BTreeMap;
use std::path::Path;

use serde_json::{Map, Value};
use vstui_protocol::TaskCommand;

use super::detect::package_manager;
use crate::variables::{self, VarContext};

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

/// Text with its `${…}` variables apart: (text, came from a variable).
/// It splits as `variables::substitute` reads, and each variable gets the
/// value `substitute` gives it.
fn pieces(template: &str, ctx: &VarContext) -> Result<Vec<(String, bool)>, String> {
    let mut out = Vec::new();
    let mut rest = template;
    while let Some(start) = rest.find("${") {
        let Some(len) = rest[start + 2..].find('}') else { break };
        if start > 0 {
            out.push((rest[..start].to_string(), false));
        }
        let value = variables::substitute(&rest[start..start + 3 + len], ctx).map_err(|e| e.to_string())?;
        out.push((value, true));
        rest = &rest[start + 3 + len..];
    }
    if !rest.is_empty() {
        out.push((rest.to_string(), false));
    }
    Ok(out)
}

fn joined(pieces: &[(String, bool)]) -> String {
    pieces.iter().map(|(t, _)| t.as_str()).collect()
}

/// Chars a word may have and mean only itself to the shell.
fn plain_word(value: &str, family: Family) -> bool {
    let extra: &[char] = match family {
        Family::Posix => &['_', '-', '.', '/', ':', '@', '%', '+', '=', ','],
        Family::PowerShell => &['_', '-', '.', '/', ':', '\\'],
        Family::Cmd => &['_', '-', '.', '/', ':', '\\'],
    };
    !value.is_empty() && value.chars().all(|c| c.is_ascii_alphanumeric() || extra.contains(&c))
}

/// A value as one literal word: as it is when it is plain, else strongly
/// quoted.
fn literal_word(value: &str, family: Family) -> String {
    if plain_word(value, family) { value.to_string() } else { quote(value, Some(Quoting::Strong), family) }
}

/// Where the person's own text is: outside quotes, or inside single or
/// double ones.
#[derive(Clone, Copy, PartialEq, Eq)]
enum InQuotes {
    No,
    Single,
    Double,
}

/// A value escaped so that, where it goes, the shell reads it as text.
fn escaped(value: &str, at: InQuotes, family: Family) -> String {
    match (family, at) {
        (_, InQuotes::No) => literal_word(value, family),
        (Family::Posix, InQuotes::Single) => value.replace('\'', r"'\''"),
        (Family::Posix, InQuotes::Double) => escape_with(value, "\"\\$`", '\\'),
        (Family::PowerShell, InQuotes::Single) => value.replace('\'', "''"),
        (Family::PowerShell, InQuotes::Double) => escape_with(value, "\"`$", '`'),
        // cmd: best effort; `%` still expands.
        (Family::Cmd, _) => value.replace('"', "\"\""),
    }
}

/// The person's command text as written, with each variable's value
/// escaped for the quotes it stands in.
fn command_line(pieces: &[(String, bool)], family: Family) -> String {
    let mut out = String::new();
    let mut at = InQuotes::No;
    for (text, from_variable) in pieces {
        if *from_variable {
            out.push_str(&escaped(text, at, family));
            continue;
        }
        let mut chars = text.chars();
        while let Some(c) = chars.next() {
            out.push(c);
            let escape = match family {
                Family::Posix => Some('\\'),
                Family::PowerShell => Some('`'),
                Family::Cmd => None,
            };
            match (at, c) {
                (InQuotes::No | InQuotes::Double, c) if Some(c) == escape => {
                    if let Some(next) = chars.next() {
                        out.push(next);
                    }
                }
                (InQuotes::No, '\'') if family != Family::Cmd => at = InQuotes::Single,
                (InQuotes::No, '"') => at = InQuotes::Double,
                (InQuotes::Single, '\'') | (InQuotes::Double, '"') => at = InQuotes::No,
                _ => {}
            }
        }
    }
    out
}

/// A command or an argument of a shell task as one shell word, or for a
/// command without arguments, the person's whole command line.
fn shell_word(pieces: &[(String, bool)], quoting: Option<Quoting>, family: Family) -> String {
    let value = joined(pieces);
    match quoting {
        Some(Quoting::Weak) => {
            let inner: String = pieces
                .iter()
                .map(|(t, var)| if *var { escaped(t, InQuotes::Double, family) } else { weak_text(t, family) })
                .collect();
            format!("\"{inner}\"")
        }
        Some(q) => quote(&value, Some(q), family),
        None => {
            let own: String = pieces.iter().filter(|(_, var)| !var).map(|(t, _)| t.as_str()).collect();
            if own.chars().any(char::is_whitespace) && !quoted(&own) {
                quote(&value, Some(Quoting::Strong), family)
            } else {
                command_line(pieces, family)
            }
        }
    }
}

/// The person's text inside weak (double) quotes.
fn weak_text(text: &str, family: Family) -> String {
    match family {
        Family::Posix => escape_with(text, "\"\\", '\\'),
        Family::PowerShell => escape_with(text, "\"`", '`'),
        Family::Cmd => text.replace('"', "\"\""),
    }
}

/// The command of a task. Its `options` are substituted already; its
/// command and arguments are substituted here, so that for a shell the
/// values of variables stay text (a file name such as `$(rm -rf ~).js`
/// runs nothing). `shell` is the terminal's shell. None for a task that
/// only has `dependsOn`.
pub fn build(def: &Map<String, Value>, root: &Path, shell: &str, ctx: &VarContext) -> Result<Option<TaskCommand>, String> {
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
    // Without a shell a value is one argument whatever it holds.
    let raw = |text: &str| variables::substitute(text, ctx).map_err(|e| e.to_string());
    let task_type = def.get("type").and_then(Value::as_str);
    let command = def.get("command").and_then(part);
    let args = parts(def.get("args"));
    let compound = def.get("dependsOn").is_some_and(|d| !d.is_null());
    let (argv, display, cwd) = match task_type {
        Some("shell") => {
            let Some((command, quoting)) = command else {
                return if compound { Ok(None) } else { Err("The task has no command.".into()) };
            };
            let command = pieces(&command, ctx)?;
            let line = match args.is_empty() {
                // Without args the command is a whole command line.
                true if quoting.is_none() => command_line(&command, family),
                _ => {
                    let mut words = vec![shell_word(&command, quoting, family)];
                    for (arg, quoting) in &args {
                        words.push(shell_word(&pieces(arg, ctx)?, *quoting, family));
                    }
                    words.join(" ")
                }
            };
            let (argv, display) = through_shell(line);
            (argv, display, cwd)
        }
        Some("process") | None => {
            let Some((command, _)) = command else { return Ok(None) };
            let mut argv = vec![raw(&command)?];
            for (arg, _) in &args {
                argv.push(raw(arg)?);
            }
            let display = argv.iter().map(|a| quote(a, None, Family::Posix)).collect::<Vec<_>>().join(" ");
            (argv, display, cwd)
        }
        Some("npm") => {
            let script = raw(def.get("script").and_then(Value::as_str).ok_or("The npm task has no script.")?)?;
            let dir = match def.get("path").and_then(Value::as_str) {
                Some(path) if !path.is_empty() => root.join(path),
                _ => cwd,
            };
            // A script name is one word, whatever package.json calls it.
            let line = format!("{} run {}", package_manager(&dir), literal_word(&script, family));
            let (argv, display) = through_shell(line);
            (argv, display, dir)
        }
        Some("cargo") => {
            let Some((command, _)) = command else {
                return if compound { Ok(None) } else { Err("The cargo task has no command.".into()) };
            };
            let mut argv = vec!["cargo".to_string(), raw(&command)?];
            for (arg, _) in &args {
                argv.push(raw(arg)?);
            }
            let display = argv.iter().map(|a| quote(a, None, Family::Posix)).collect::<Vec<_>>().join(" ");
            (argv, display, cwd)
        }
        Some(_) if compound && command.is_none() => return Ok(None),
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
        build(&def(value), Path::new("/w"), "/bin/zsh", &VarContext::default()).unwrap().unwrap().argv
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
        let c = build(&def(json!({"type": "process", "command": "node", "args": ["a b.js", 3]})), Path::new("/w"), "/bin/sh", &VarContext::default()).unwrap().unwrap();
        assert_eq!(c.argv, ["node", "a b.js", "3"]);
        assert_eq!(c.display, "node 'a b.js' 3");
        assert_eq!(c.cwd, "/w");
    }

    #[test]
    fn cwd_and_env() {
        let c = build(&def(json!({"type": "shell", "command": "x", "options": {"cwd": "sub", "env": {"A": "1", "B": 2}}})), Path::new("/w"), "sh", &VarContext::default())
            .unwrap()
            .unwrap();
        assert_eq!(c.cwd, "/w/sub");
        assert_eq!(c.env.get("A").map(String::as_str), Some("1"));
        assert_eq!(c.env.get("B").map(String::as_str), Some("2"));
        let c = build(&def(json!({"type": "shell", "command": "x", "options": {"cwd": "/tmp"}})), Path::new("/w"), "sh", &VarContext::default()).unwrap().unwrap();
        assert_eq!(c.cwd, "/tmp");
    }

    #[test]
    fn detected_types() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("yarn.lock"), "").unwrap();
        let c = build(&def(json!({"type": "npm", "script": "build"})), dir.path(), "/bin/sh", &VarContext::default()).unwrap().unwrap();
        assert_eq!(c.argv, ["/bin/sh", "-c", "yarn run build"]);
        let c = build(&def(json!({"type": "cargo", "command": "test", "args": ["--", "--nocapture"]})), dir.path(), "/bin/sh", &VarContext::default()).unwrap().unwrap();
        assert_eq!(c.argv, ["cargo", "test", "--", "--nocapture"]);
        assert_eq!(build(&def(json!({"type": "gulp", "task": "x"})), dir.path(), "sh", &VarContext::default()).unwrap_err(), "Tasks of type \"gulp\" are not supported in vstui.");
        assert_eq!(build(&def(json!({"label": "all", "dependsOn": ["a"]})), dir.path(), "sh", &VarContext::default()).unwrap(), None);
        let compound = json!({"label": "all", "type": "shell", "dependsOn": ["a"]});
        assert_eq!(build(&def(compound), dir.path(), "sh", &VarContext::default()).unwrap(), None, "a compound shell task has no command of its own");
        assert_eq!(build(&def(json!({"type": "shell"})), dir.path(), "sh", &VarContext::default()).unwrap_err(), "The task has no command.");
    }

    /// A context whose active editor has hostile names and text.
    fn hostile() -> VarContext {
        VarContext {
            workspace_folder: "/w".into(),
            file: Some("/w/$(touch${IFS}pwned).js".into()),
            selected_text: Some("x;rm${IFS}-rf${IFS}~".into()),
            line: Some(1),
            ..VarContext::default()
        }
    }

    fn line(value: Value, shell: &str) -> String {
        build(&def(value), Path::new("/w"), shell, &hostile()).unwrap().unwrap().argv.last().unwrap().clone()
    }

    #[test]
    fn variable_values_are_one_literal_word_for_the_shell() {
        assert_eq!(line(json!({"type": "shell", "command": "echo building ${relativeFile}"}), "/bin/sh"), "echo building '$(touch${IFS}pwned).js'");
        assert_eq!(line(json!({"type": "shell", "command": "echo", "args": ["${selectedText}"]}), "/bin/sh"), "echo 'x;rm${IFS}-rf${IFS}~'");
        assert_eq!(line(json!({"type": "shell", "command": "echo", "args": ["--at=${lineNumber}"]}), "/bin/sh"), "echo --at=1", "a plain value stays as it is");
        // Inside the person's own quotes a value is escaped for those quotes.
        assert_eq!(line(json!({"type": "shell", "command": "echo \"${selectedText}\""}), "/bin/sh"), r#"echo "x;rm\${IFS}-rf\${IFS}~""#);
        assert_eq!(line(json!({"type": "shell", "command": "echo '${relativeFile}'"}), "/bin/sh"), "echo '$(touch${IFS}pwned).js'");
        assert_eq!(line(json!({"type": "shell", "command": "echo", "args": [{"value": "${selectedText}", "quoting": "weak"}]}), "/bin/sh"), r#"echo "x;rm\${IFS}-rf\${IFS}~""#);
        // The person's own text stays as written.
        assert_eq!(line(json!({"type": "shell", "command": "echo $HOME && ls *.js"}), "/bin/sh"), "echo $HOME && ls *.js");
        // PowerShell.
        assert_eq!(line(json!({"type": "shell", "command": "echo ${selectedText}"}), "pwsh"), "echo 'x;rm${IFS}-rf${IFS}~'");
    }

    #[test]
    fn the_shell_sees_the_value_and_runs_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let ctx = VarContext { workspace_folder: dir.path().into(), selected_text: Some("it's $(touch pwned); `touch pwned2` \"q\" \\ ~".into()), ..hostile() };
        for command in ["printf %s ${selectedText}", "printf %s \"${selectedText}\"", "printf %s '${selectedText}'"] {
            let c = build(&def(json!({"type": "shell", "command": command})), dir.path(), "/bin/sh", &ctx).unwrap().unwrap();
            let out = std::process::Command::new(&c.argv[0]).args(&c.argv[1..]).current_dir(dir.path()).output().unwrap();
            assert_eq!(String::from_utf8_lossy(&out.stdout), ctx.selected_text.as_deref().unwrap(), "{command}");
        }
        assert!(!dir.path().join("pwned").exists() && !dir.path().join("pwned2").exists());
    }

    #[test]
    fn npm_script_names_are_quoted() {
        let dir = tempfile::tempdir().unwrap();
        let c = build(&def(json!({"type": "npm", "script": "build$(id)"})), dir.path(), "/bin/sh", &VarContext::default()).unwrap().unwrap();
        assert_eq!(c.argv, ["/bin/sh", "-c", "npm run 'build$(id)'"]);
        let c = build(&def(json!({"type": "npm", "script": "test:unit"})), dir.path(), "/bin/sh", &VarContext::default()).unwrap().unwrap();
        assert_eq!(c.argv[2], "npm run test:unit");
    }
}

