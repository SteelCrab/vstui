//! A resolved task's command: the argv the terminal runs, with shell
//! quoting as VS Code applies it.

use std::collections::BTreeMap;
use std::path::Path;

use serde_json::{Map, Value};
use vstui_protocol::TaskCommand;

use super::detect::package_manager;
use crate::variables::{self, VarContext};

/// Shells quote differently. fish has its own rules: `\'` and `\\`
/// are escapes inside single quotes, `(…)` substitutes a command.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Family {
    Posix,
    Fish,
    PowerShell,
    Cmd,
}

fn family(shell: &str) -> Family {
    let name = Path::new(shell).file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
    match name.as_str() {
        "pwsh" | "powershell" => Family::PowerShell,
        "cmd" => Family::Cmd,
        "fish" => Family::Fish,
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
    // A line break or another control char cannot be escaped: it is quoted.
    let quoting = if quoting == Quoting::Escape && value.chars().any(char::is_control) { Quoting::Strong } else { quoting };
    match (family, quoting) {
        (Family::Posix, Quoting::Strong) => format!("'{}'", value.replace('\'', r"'\''")),
        (Family::Fish, Quoting::Strong) => format!("'{}'", escape_with(value, "\\'", '\\')),
        (Family::Posix, Quoting::Weak) => format!("\"{}\"", escape_with(value, "\"\\", '\\')),
        (Family::Fish, Quoting::Weak) => format!("\"{}\"", escape_with(value, "\"\\$", '\\')),
        (Family::Posix | Family::Fish, Quoting::Escape) => escape_with(value, " \t\"'$`\\|&;<>()*?[]#~!{}", '\\'),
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

/// Chars a word may have and mean only itself to the shell.
fn plain_word(value: &str, family: Family) -> bool {
    let extra: &[char] = match family {
        Family::Posix | Family::Fish => &['_', '-', '.', '/', ':', '@', '%', '+', '=', ','],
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

/// Where a char of the person's command line is, as the shell reads it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Ctx {
    /// Outside quotes: at the top, or inside `$(…)`, backticks or `${…}`
    /// (`Closer`), with the parentheses opened in it.
    Plain(Closer, u32),
    Single,
    Double,
    /// `$'…'`, ANSI-C quotes.
    AnsiC,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Closer {
    Top,
    Paren,
    Backtick,
    Brace,
}

/// The prefix of the environment variables that carry values.
const VALUE_VAR: &str = "VSTUI_TASK_VALUE_";

/// Builds a shell command line from the person's text and the values of
/// variables. For sh and fish a value that is not a plain word never goes
/// into the text: it goes into the task's environment, and the line names
/// it in the form its quotes need (`"$V"`, `${V}`, `'"$V"'`). The shell
/// expands a variable without reading its value as code, so a file named
/// `$(rm -rf ~).js` stays a name in `$(…)`, backticks and `$'…'` alike;
/// a wrong guess of the quotes could change text, never run it. What the
/// quote tracker cannot follow (here-documents, `case` in `$(…)`, quotes
/// left open, cmd.exe) is refused rather than guessed.
struct Line {
    family: Family,
    env: BTreeMap<String, String>,
}

impl Line {
    fn new(family: Family) -> Self {
        Line { family, env: BTreeMap::new() }
    }

    /// A value where `ctx` says.
    fn value(&mut self, value: &str, ctx: Ctx, unsure: Option<&str>) -> Result<String, String> {
        if plain_word(value, self.family) {
            return Ok(value.to_string());
        }
        if value.contains('\0') {
            return Err("A variable's value has a NUL char: it cannot be passed to the shell.".into());
        }
        if let Some(why) = unsure {
            return Err(why.to_string());
        }
        let family = self.family;
        if family == Family::Cmd {
            return Err(format!("vstui puts only plain values (letters, digits and -._/:) in a cmd.exe command line; this one is {value:?}."));
        }
        if family == Family::PowerShell {
            return Ok(match ctx {
                Ctx::Single => value.replace('\'', "''"),
                Ctx::Double => escape_with(value, "\"`$", '`'),
                _ => quote(value, Some(Quoting::Strong), family),
            });
        }
        let name = format!("{VALUE_VAR}{}", self.env.len() + 1);
        self.env.insert(name.clone(), value.to_string());
        Ok(match (family, ctx) {
            (_, Ctx::Plain(..)) => format!("\"${name}\""),
            (Family::Fish, Ctx::Double) => format!("\"\"${name}\"\""),
            (_, Ctx::Double) => format!("${{{name}}}"),
            (_, Ctx::Single) => format!("'\"${name}\"'"),
            (_, Ctx::AnsiC) => format!("'\"${name}\"$'"),
        })
    }

    /// The person's whole command line, with the values in it.
    fn command_line(&mut self, pieces: &[(String, bool)]) -> Result<String, String> {
        let mut tracker = Tracker::new(self.family);
        let mut out = String::new();
        let mut placed = false;
        for (text, from_variable) in pieces {
            if *from_variable {
                // PowerShell: a value is escaped, which `$(…)` may undo.
                let nested = self.family == Family::PowerShell && tracker.nested();
                let value = self.value(text, tracker.at(), if nested { Some(CANNOT_TELL) } else { tracker.unsure() })?;
                placed |= value != *text || !plain_word(text, self.family);
                out.push_str(&value);
            } else {
                tracker.read(text);
                out.push_str(text);
            }
        }
        if placed && !tracker.balanced() {
            return Err(CANNOT_TELL.into());
        }
        Ok(out)
    }

    /// A command or an argument of a shell task as one word, quoted as
    /// `quoting` says; without, the person's text as written.
    fn word(&mut self, pieces: &[(String, bool)], quoting: Option<Quoting>) -> Result<String, String> {
        let family = self.family;
        let own: String = pieces.iter().filter(|(_, var)| !var).map(|(t, _)| t.as_str()).collect();
        let quoting = match quoting {
            None if own.chars().any(char::is_whitespace) && !quoted(&own) => Some(Quoting::Strong),
            None => return self.command_line(pieces),
            q => q,
        };
        // cmd.exe has only double quotes.
        let quoting = if family == Family::Cmd && quoting == Some(Quoting::Strong) { Some(Quoting::Weak) } else { quoting };
        let (open, ctx, close) = match quoting {
            Some(Quoting::Strong) => ("'", Ctx::Single, "'"),
            Some(Quoting::Weak) => ("\"", Ctx::Double, "\""),
            _ => ("", Ctx::Plain(Closer::Top, 0), ""),
        };
        let mut out = open.to_string();
        for (text, from_variable) in pieces {
            if *from_variable {
                out.push_str(&self.value(text, ctx, None)?);
                continue;
            }
            out.push_str(&match (quoting, family) {
                (Some(Quoting::Strong), Family::Posix) => text.replace('\'', r"'\''"),
                (Some(Quoting::Strong), Family::Fish) => escape_with(text, "\\'", '\\'),
                (Some(Quoting::Strong), Family::PowerShell) => text.replace('\'', "''"),
                (Some(Quoting::Weak), Family::Posix) => escape_with(text, "\"\\", '\\'),
                (Some(Quoting::Weak), Family::Fish) => escape_with(text, "\"\\", '\\'),
                (Some(Quoting::Weak), Family::PowerShell) => escape_with(text, "\"`", '`'),
                (Some(Quoting::Weak), Family::Cmd) => text.replace('"', "\"\""),
                _ => quote(text, Some(Quoting::Escape), family),
            });
        }
        out.push_str(close);
        Ok(out)
    }
}

const CANNOT_TELL: &str = "vstui cannot tell how the shell quotes a variable's value in this command (an open quote or `$(`, or `case` inside `$(…)`); use the variable in a simpler place, or pass it in `args`.";
const HEREDOC: &str = "vstui cannot put a variable's value in a here-document safely; pass it in `args` or through `options.env`.";

/// Follows the quotes of the person's text, one char after another.
struct Tracker {
    family: Family,
    stack: Vec<Ctx>,
    /// Why a value cannot be placed from here on.
    unsure: Option<&'static str>,
    /// The char before, and the word read so far, for `<<` and `case`.
    last: char,
    word: String,
    /// A `\` to skip the next char.
    escaped: bool,
}

impl Tracker {
    fn new(family: Family) -> Self {
        Tracker { family, stack: vec![Ctx::Plain(Closer::Top, 0)], unsure: None, last: ' ', word: String::new(), escaped: false }
    }

    fn at(&self) -> Ctx {
        *self.stack.last().unwrap_or(&Ctx::Plain(Closer::Top, 0))
    }

    fn unsure(&self) -> Option<&'static str> {
        self.unsure
    }

    /// Inside `$(…)`, backticks or `${…}`.
    fn nested(&self) -> bool {
        self.stack.iter().any(|c| matches!(c, Ctx::Plain(closer, _) if *closer != Closer::Top))
    }

    fn balanced(&self) -> bool {
        self.stack == [Ctx::Plain(Closer::Top, 0)] && !self.escaped
    }

    fn read(&mut self, text: &str) {
        let chars: Vec<char> = text.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            let c = chars[i];
            let next = chars.get(i + 1).copied();
            i += 1;
            if self.escaped {
                self.escaped = false;
                self.last = c;
                continue;
            }
            i += self.step(c, next);
            self.last = c;
        }
    }

    /// One char; how many more it took.
    fn step(&mut self, c: char, next: Option<char>) -> usize {
        let family = self.family;
        let escape = match family {
            Family::PowerShell => '`',
            Family::Cmd => '\0',
            _ => '\\',
        };
        match self.at() {
            Ctx::Single => {
                // fish: `\'` and `\\` are escapes in single quotes.
                if family == Family::Fish && c == '\\' && matches!(next, Some('\'' | '\\')) {
                    return 1;
                }
                if c == '\'' {
                    self.stack.pop();
                }
            }
            Ctx::AnsiC => match c {
                '\\' => self.escaped = true,
                '\'' => {
                    self.stack.pop();
                }
                _ => {}
            },
            Ctx::Double => match c {
                _ if c == escape && family != Family::Cmd => self.escaped = true,
                '"' => {
                    self.stack.pop();
                }
                '$' if next == Some('(') && family != Family::Cmd => {
                    self.stack.push(Ctx::Plain(Closer::Paren, 0));
                    return 1;
                }
                '$' if next == Some('{') && family == Family::Posix => {
                    self.stack.push(Ctx::Plain(Closer::Brace, 0));
                    return 1;
                }
                '`' if family == Family::Posix => self.stack.push(Ctx::Plain(Closer::Backtick, 0)),
                _ => {}
            },
            Ctx::Plain(closer, parens) => {
                self.word_char(c, closer);
                match c {
                    _ if c == escape && family != Family::Cmd => self.escaped = true,
                    '\'' if family != Family::Cmd => self.stack.push(Ctx::Single),
                    '"' => self.stack.push(Ctx::Double),
                    '$' if next == Some('\'') && family == Family::Posix => {
                        self.stack.push(Ctx::AnsiC);
                        return 1;
                    }
                    '$' if next == Some('(') && family != Family::Cmd => {
                        self.stack.push(Ctx::Plain(Closer::Paren, 0));
                        return 1;
                    }
                    '$' if next == Some('{') && family == Family::Posix => {
                        self.stack.push(Ctx::Plain(Closer::Brace, 0));
                        return 1;
                    }
                    // fish substitutes a command in bare parentheses.
                    '(' if family == Family::Fish => self.stack.push(Ctx::Plain(Closer::Paren, 0)),
                    '(' => self.set_top(Ctx::Plain(closer, parens + 1)),
                    ')' if parens > 0 => self.set_top(Ctx::Plain(closer, parens - 1)),
                    ')' if closer == Closer::Paren => {
                        self.stack.pop();
                    }
                    '`' if family == Family::Posix && closer == Closer::Backtick => {
                        self.stack.pop();
                    }
                    '`' if family == Family::Posix => self.stack.push(Ctx::Plain(Closer::Backtick, 0)),
                    '}' if closer == Closer::Brace => {
                        self.stack.pop();
                    }
                    '<' if next == Some('<') && family == Family::Posix => {
                        self.unsure = Some(HEREDOC);
                        return 1;
                    }
                    _ => {}
                }
            }
        }
        0
    }

    fn set_top(&mut self, ctx: Ctx) {
        if let Some(top) = self.stack.last_mut() {
            *top = ctx;
        }
    }

    /// `case` inside `$(…)`: its patterns end in `)` that closes nothing.
    fn word_char(&mut self, c: char, closer: Closer) {
        if c.is_alphanumeric() || c == '_' {
            if !(self.last.is_alphanumeric() || self.last == '_') {
                self.word.clear();
            }
            self.word.push(c);
        } else {
            if self.word == "case" && closer != Closer::Top {
                self.unsure = Some(CANNOT_TELL);
            }
            self.word.clear();
        }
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
    let mut env: BTreeMap<String, String> = option("env")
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
            Family::Posix | Family::Fish => vec!["-c".into()],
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
            let mut line = Line::new(family);
            let text = match args.is_empty() {
                // Without args the command is a whole command line.
                true if quoting.is_none() => line.command_line(&command)?,
                _ => {
                    let mut words = vec![line.word(&command, quoting)?];
                    for (arg, quoting) in &args {
                        words.push(line.word(&pieces(arg, ctx)?, *quoting)?);
                    }
                    words.join(" ")
                }
            };
            env.extend(line.env);
            let (argv, display) = through_shell(text);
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

    /// Runs a built command, with its environment, in `dir`: its output.
    fn run_in(dir: &Path, c: &TaskCommand) -> String {
        let out = std::process::Command::new(&c.argv[0]).args(&c.argv[1..]).envs(&c.env).current_dir(dir).output().unwrap();
        String::from_utf8_lossy(&out.stdout).trim_end_matches('\n').to_string()
    }

    #[test]
    fn variable_values_are_kept_out_of_the_command_text() {
        // A plain value stays in the line; another comes from the task's
        // environment, as one word, whatever quotes it stands in.
        assert_eq!(line(json!({"type": "shell", "command": "echo", "args": ["--at=${lineNumber}"]}), "/bin/sh"), "echo --at=1");
        let c = build(&def(json!({"type": "shell", "command": "echo building ${relativeFile}"})), Path::new("/w"), "/bin/sh", &hostile()).unwrap().unwrap();
        assert_eq!(c.argv[2], r#"echo building "$VSTUI_TASK_VALUE_1""#);
        assert_eq!(c.env["VSTUI_TASK_VALUE_1"], "$(touch${IFS}pwned).js");
        assert_eq!(line(json!({"type": "shell", "command": "echo \"a ${selectedText} b\""}), "/bin/sh"), r#"echo "a ${VSTUI_TASK_VALUE_1} b""#);
        assert_eq!(line(json!({"type": "shell", "command": "echo 'a ${selectedText}'"}), "/bin/sh"), r#"echo 'a '"$VSTUI_TASK_VALUE_1"''"#);
        // The person's own text stays as written.
        assert_eq!(line(json!({"type": "shell", "command": "echo $HOME && ls *.js"}), "/bin/sh"), "echo $HOME && ls *.js");
        // PowerShell escapes the value for its quotes.
        assert_eq!(line(json!({"type": "shell", "command": "echo ${selectedText}"}), "pwsh"), "echo 'x;rm${IFS}-rf${IFS}~'");
    }

    #[test]
    fn the_shell_sees_the_value_and_runs_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("$(touch PWNED).ts");
        let selected = "it's \\' ; touch PWNED3 ; echo \\' $(touch PWNED2) `touch PWNED4` \"q\" ~";
        let ctx = VarContext { workspace_folder: dir.path().into(), file: Some(file.clone()), selected_text: Some(selected.into()), ..VarContext::default() };
        let name = "$(touch PWNED).ts";
        // dash, /bin/sh on Debian and Ubuntu, has no `$'…'`: there the `$`
        // stays text, so the value comes between two `$`; as text either way.
        let ansi_c = std::process::Command::new("/bin/sh").args(["-c", "printf %s $'a'"]).output().unwrap().stdout == b"a";
        let in_ansi_c = if ansi_c { selected.to_string() } else { format!("${selected}$") };
        let cases: &[(Value, &str)] = &[
            (json!({"type": "shell", "command": "echo \"$(basename \"${file}\")\""}), name),
            (json!({"type": "shell", "command": "echo `basename ${file}`"}), name),
            (json!({"type": "shell", "command": "echo \"`basename \"${file}\"`\""}), name),
            (json!({"type": "shell", "command": "echo \"$(echo \"$(basename '${file}')\")\""}), name),
            (json!({"type": "shell", "command": "printf %s ${selectedText}"}), selected),
            (json!({"type": "shell", "command": "printf %s \"${selectedText}\""}), selected),
            (json!({"type": "shell", "command": "printf %s '${selectedText}'"}), selected),
            (json!({"type": "shell", "command": "printf %s $'${selectedText}'"}), &in_ansi_c),
            (json!({"type": "shell", "command": "printf %s \"$(printf %s ${selectedText})\""}), selected),
            (json!({"type": "shell", "command": "printf", "args": ["%s", {"value": "${selectedText}", "quoting": "escape"}]}), selected),
            (json!({"type": "shell", "command": "printf", "args": ["%s", {"value": "${selectedText}", "quoting": "weak"}]}), selected),
            (json!({"type": "shell", "command": "printf", "args": ["%s", {"value": "${selectedText}", "quoting": "strong"}]}), selected),
        ];
        for (value, expected) in cases {
            let c = build(&def(value.clone()), dir.path(), "/bin/sh", &ctx).unwrap().unwrap();
            assert_eq!(run_in(dir.path(), &c), *expected, "{value}");
        }
        // A newline in a value with escape quoting is no line break.
        let lines = VarContext { selected_text: Some("a\ntouch PWNED5".into()), ..ctx.clone() };
        let c = build(&def(json!({"type": "shell", "command": "printf", "args": ["%s", {"value": "${selectedText}", "quoting": "escape"}]})), dir.path(), "/bin/sh", &lines).unwrap().unwrap();
        assert_eq!(run_in(dir.path(), &c), "a\ntouch PWNED5");
        let names: Vec<_> = std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
        assert!(names.iter().all(|n| !n.starts_with("PWNED")), "{names:?}");
    }

    #[test]
    fn what_the_quote_tracker_cannot_follow_is_refused() {
        let refused = |command: &str, shell: &str| build(&def(json!({"type": "shell", "command": command})), Path::new("/w"), shell, &hostile()).unwrap_err();
        assert!(refused("cat <<EOF\n${file}\nEOF", "/bin/sh").contains("here-document"));
        assert!(refused("echo \"$(case ${file} in *) echo x;; esac)\"", "/bin/sh").contains("cannot tell"));
        assert!(refused("echo \"$(echo ${file}", "/bin/sh").contains("cannot tell"));
        assert!(refused("echo ${file}", "cmd.exe").contains("cmd"));
        assert!(refused("echo \"$(echo ${file})\"", "pwsh").contains("cannot tell"));
        // A plain value is fine anywhere.
        let ok = build(&def(json!({"type": "shell", "command": "cat <<EOF\n${lineNumber}\nEOF"})), Path::new("/w"), "/bin/sh", &hostile());
        assert!(ok.is_ok());
    }

    #[test]
    fn fish_quotes_by_its_own_rules() {
        assert_eq!(quote(r"it's \ x", Some(Quoting::Strong), Family::Fish), r"'it\'s \\ x'");
        assert_eq!(line(json!({"type": "shell", "command": "echo '${selectedText}'"}), "/usr/local/bin/fish"), r#"echo ''"$VSTUI_TASK_VALUE_1"''"#);
        assert_eq!(line(json!({"type": "shell", "command": "echo \"a ${selectedText}\""}), "fish"), r#"echo "a ""$VSTUI_TASK_VALUE_1""""#);
        assert_eq!(line(json!({"type": "shell", "command": "echo (basename ${file})"}), "fish"), r#"echo (basename "$VSTUI_TASK_VALUE_1")"#);
        // In fish `\'` does not end a quoted string.
        assert_eq!(line(json!({"type": "shell", "command": r"echo 'it\'s ${selectedText}'"}), "fish"), r#"echo 'it\'s '"$VSTUI_TASK_VALUE_1"''"#);
        let c = build(&def(json!({"type": "npm", "script": "it's"})), Path::new("/w"), "fish", &VarContext::default()).unwrap().unwrap();
        assert!(c.argv[2].ends_with(r"run 'it\'s'"), "{}", c.argv[2]);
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

