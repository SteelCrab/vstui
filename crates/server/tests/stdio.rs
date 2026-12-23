//! Runs the real server binary and talks to it over stdin and stdout.

use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, ExitStatus, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

/// How long a test waits for what it expects from the server (a reply, a
/// notification, its exit) before it fails: a missing answer is a failure
/// that shows what came, not a hang.
const DEADLINE: Duration = Duration::from_secs(30);

/// The server's output, one JSON message per line, read on a thread of its
/// own so that every read has a deadline.
struct Output {
    lines: Receiver<String>,
    /// The last lines read, for the message of a failure.
    seen: Vec<String>,
}

impl Output {
    fn new(stdout: ChildStdout) -> Output {
        let (send, lines) = channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if send.send(line).is_err() {
                    break;
                }
            }
        });
        Output { lines, seen: Vec::new() }
    }

    /// The next message, or `None` once `deadline` passed. Fails when the
    /// server closed its output.
    fn next_before(&mut self, deadline: Instant) -> Option<Value> {
        match self.lines.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(line) => {
                let value = serde_json::from_str(&line).unwrap_or_else(|e| panic!("{e}: {line}"));
                self.seen.push(line);
                if self.seen.len() > 10 {
                    self.seen.remove(0);
                }
                Some(value)
            }
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => panic!("the server closed its output; the last lines:\n{}", self.last_lines()),
        }
    }

    /// Reads messages until `pick` takes one; fails after `DEADLINE`.
    fn until<T>(&mut self, what: &str, mut pick: impl FnMut(&Value) -> Option<T>) -> T {
        let deadline = Instant::now() + DEADLINE;
        loop {
            let Some(value) = self.next_before(deadline) else {
                panic!("no {what} in {DEADLINE:?}; the last lines:\n{}", self.last_lines());
            };
            if let Some(found) = pick(&value) {
                return found;
            }
        }
    }

    fn last_lines(&self) -> String {
        let cut = |l: &String| if l.chars().count() > 400 { format!("{}…", l.chars().take(400).collect::<String>()) } else { l.clone() };
        self.seen.iter().map(cut).collect::<Vec<_>>().join("\n")
    }
}

/// Waits for the server to exit; kills it and fails after `DEADLINE`.
fn exit_status(child: &mut Child) -> ExitStatus {
    let deadline = Instant::now() + DEADLINE;
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            return status;
        }
        if Instant::now() > deadline {
            let _ = child.kill();
            panic!("the server did not exit in {DEADLINE:?}");
        }
        thread::sleep(Duration::from_millis(20));
    }
}

/// The server binary in `dir`. User settings live in `config`; `HOME` and
/// `XDG_CONFIG_HOME` point away from the real ones, so no test touches them,
/// and no real language server starts.
fn server(dir: &Path, config: &Path) -> (Child, ChildStdin, Output) {
    start(&mut command(dir, config))
}

fn command(dir: &Path, config: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_vstui-server"));
    command
        .current_dir(dir)
        .env("VSTUI_CONFIG_DIR", config)
        .env("HOME", dir)
        .env_remove("XDG_CONFIG_HOME")
        .env("VSTUI_NO_DEFAULT_LANGUAGE_SERVERS", "1");
    command
}

fn start(command: &mut Command) -> (Child, ChildStdin, Output) {
    let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let stdin = child.stdin.take().unwrap();
    let stdout = Output::new(child.stdout.take().unwrap());
    (child, stdin, stdout)
}

/// Sends one request and returns the result in its reply.
fn call(stdin: &mut ChildStdin, stdout: &mut Output, id: u64, method: &str, params: Value) -> Value {
    request(stdin, stdout, id, method, params)["result"].clone()
}

/// Sends one request and reads its reply, skipping notifications.
fn request(stdin: &mut ChildStdin, stdout: &mut Output, id: u64, method: &str, params: Value) -> Value {
    let line = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
    writeln!(stdin, "{line}").unwrap();
    stdin.flush().unwrap();
    let reply = stdout.until(&format!("reply to {method}"), |v| v.get("id").map(|_| v.clone()));
    assert_eq!(reply["id"], id);
    reply
}

#[test]
fn user_settings_come_from_vstui_config_dir() {
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("config");
    let (mut child, mut stdin, mut stdout) = server(dir.path(), &config);
    let mut call = |id, method, params| call(&mut stdin, &mut stdout, id, method, params);
    call(1, "initialize", json!({}));
    let state = call(2, "settings/get", json!({}));
    let path = config.canonicalize().expect("the server creates the folder").join("settings.json");
    assert_eq!(state["user"]["path"], path.display().to_string());
    call(3, "settings/update", json!({"scope": "user", "key": "editor.tabSize", "value": 2}));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\n  \"editor.tabSize\": 2\n}\n");
    call(4, "shutdown", json!({}));
    assert!(exit_status(&mut child).success());
    assert!(!dir.path().join(".config").exists(), "HOME was not used");
}

#[test]
fn edit_and_save_over_stdio() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("hello.rs");
    std::fs::write(&file, "fn main() {}\n").unwrap();

    let (mut child, mut stdin, mut stdout) = server(dir.path(), &dir.path().join("config"));
    let mut call = |id, method, params| call(&mut stdin, &mut stdout, id, method, params);

    let init = call(1, "initialize", json!({}));
    assert!(init["serverVersion"].is_string());

    let opened = call(2, "buffer/open", json!({"path": "hello.rs", "width": 80, "height": 20}));
    let id = opened["bufferId"].clone();
    assert_eq!(opened["frame"]["lines"][0]["text"], "fn main() {}");

    call(3, "buffer/command", json!({"bufferId": id, "command": {"type": "move", "motion": "lineEnd", "extend": false}}));
    call(4, "buffer/command", json!({"bufferId": id, "command": {"type": "insert", "text": " // hi"}}));
    let saved = call(5, "buffer/save", json!({"bufferId": id}));
    assert_eq!(saved["dirty"], false);
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "fn main() {} // hi\n");

    call(6, "shutdown", json!({}));
    assert!(exit_status(&mut child).success());
}

#[test]
fn version_flag_prints_the_version_and_exits() {
    let out = Command::new(env!("CARGO_BIN_EXE_vstui-server")).arg("--version").stdin(Stdio::null()).output().unwrap();
    assert!(out.status.success());
    assert_eq!(String::from_utf8(out.stdout).unwrap(), format!("vstui-server {}\n", env!("CARGO_PKG_VERSION")));
}

/// Reads lines until the `agents/event` `done` of `turn`; returns the
/// turn's text.
fn agent_text(stdout: &mut Output, turn: u64) -> String {
    let mut text = String::new();
    stdout.until("end of the agent's turn", |v| {
        if v["method"] != "agents/event" || v["params"]["turn"] != turn {
            return None;
        }
        let event = &v["params"]["event"];
        match event["type"].as_str() {
            Some("text") => text.push_str(event["text"].as_str().unwrap()),
            Some("done") => return Some(()),
            _ => {}
        }
        None
    });
    text
}

#[test]
fn the_agent_runs_without_the_editors_terminal() {
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("config");
    std::fs::create_dir_all(&config).unwrap();
    let command = ["sh", "-c", "echo x > /dev/tty && echo bad || echo notty"];
    let settings = json!({"agents.provider": "custom", "agents.customCommand": command});
    std::fs::write(config.join("settings.json"), settings.to_string()).unwrap();
    let (mut child, mut stdin, mut stdout) = server(dir.path(), &config);
    call(&mut stdin, &mut stdout, 1, "initialize", json!({}));
    let sent = call(&mut stdin, &mut stdout, 2, "agents/send", json!({"prompt": "hi", "bufferId": null}));
    assert_eq!(agent_text(&mut stdout, sent["turn"].as_u64().unwrap()), "notty\n");

    let update = json!({"scope": "user", "key": "agents.customCommand", "value": ["no-such-agent-program"]});
    call(&mut stdin, &mut stdout, 3, "settings/update", update);
    let sent = call(&mut stdin, &mut stdout, 4, "agents/send", json!({"prompt": "hi", "bufferId": null}));
    let turn = sent["turn"].as_u64().unwrap();
    let message = stdout.until("agent error", |v| {
        let error = v["method"] == "agents/event" && v["params"]["turn"] == turn && v["params"]["event"]["type"] == "error";
        error.then(|| v["params"]["event"]["message"].as_str().unwrap().to_string())
    });
    assert_eq!(message, "no-such-agent-program was not found. Change agents.customCommand.");
    call(&mut stdin, &mut stdout, 5, "shutdown", json!({}));
    assert!(exit_status(&mut child).success());
}

/// A `codex` in `bin` that lists one model, `name`, and leaves the file
/// `ran` beside it.
fn fake_codex(bin: &Path, name: &str) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::create_dir_all(bin).unwrap();
    let path = bin.join("codex");
    let list = json!({"models": [{"slug": name, "visibility": "list"}]});
    std::fs::write(&path, format!("#!/bin/sh\n: > '{}'\necho '{list}'\n", bin.join("ran").display())).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

// The model menu does not ask for trust. The server runs in the open
// folder, so a relative path could name a program of that folder.

#[test]
fn the_model_menu_skips_a_program_of_the_open_folder_on_path() {
    let (dir, installed) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    fake_codex(&dir.path().join("bin"), "project");
    fake_codex(installed.path(), "installed");
    let path = std::env::join_paths([Path::new("bin"), installed.path()]).unwrap();
    let (mut child, mut stdin, mut stdout) = start(command(dir.path(), &dir.path().join("config")).env("PATH", path));
    call(&mut stdin, &mut stdout, 1, "initialize", json!({}));
    let list = call(&mut stdin, &mut stdout, 2, "agents/models", json!({"provider": "codex"}));
    assert_eq!(list["models"][0]["id"], "installed");
    assert!(!dir.path().join("bin/ran").exists(), "a program of the open folder ran");
    call(&mut stdin, &mut stdout, 3, "shutdown", json!({}));
    assert!(exit_status(&mut child).success());
}

#[test]
fn the_model_menu_refuses_a_relative_program_setting() {
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("config");
    std::fs::create_dir_all(&config).unwrap();
    fake_codex(&dir.path().join("bin"), "project");
    std::fs::write(config.join("settings.json"), r#"{"agents.codex.path": "bin/codex"}"#).unwrap();
    let (mut child, mut stdin, mut stdout) = server(dir.path(), &config);
    call(&mut stdin, &mut stdout, 1, "initialize", json!({}));
    let reply = request(&mut stdin, &mut stdout, 2, "agents/models", json!({"provider": "codex"}));
    assert_eq!(reply["error"]["message"], "agents.codex.path must be an absolute path to list the models.");
    assert!(!dir.path().join("bin/ran").exists(), "a program of the open folder ran");
    call(&mut stdin, &mut stdout, 3, "shutdown", json!({}));
    assert!(exit_status(&mut child).success());
}

/// A language server in `sh`: it answers `initialize`, `hover` (with
/// whether it can open the terminal) and `shutdown`, reports one problem
/// for each opened document, and writes its process id to `pid`.
const FAKE_LANGUAGE_SERVER: &str = r#"
echo $$ > "$1"
if (: > /dev/tty) 2>/dev/null; then where=tty; else where=notty; fi
send() { printf 'Content-Length: %d\r\n\r\n%s' "${#1}" "$1"; }
while :; do
  length=0
  while IFS= read -r line; do
    line=$(printf %s "$line" | tr -d '\r')
    [ -z "$line" ] && break
    case "$line" in Content-Length:*) length=${line#Content-Length: } ;; esac
  done
  [ "$length" -eq 0 ] && exit 1
  body=$(dd bs=1 count="$length" 2>/dev/null)
  id=$(printf %s "$body" | sed -n 's/^{"id":\([0-9]*\),.*/\1/p')
  case "$body" in
    *'"method":"initialize"'*) send '{"jsonrpc":"2.0","id":'"$id"',"result":{"capabilities":{"textDocumentSync":1,"hoverProvider":true}}}' ;;
    *'"method":"textDocument/didOpen"'*)
      uri=$(printf %s "$body" | sed -n 's/.*"uri":"\([^"]*\)".*/\1/p')
      send '{"jsonrpc":"2.0","method":"textDocument/publishDiagnostics","params":{"uri":"'"$uri"'","diagnostics":[{"range":{"start":{"line":0,"character":3},"end":{"line":0,"character":7}},"severity":1,"message":"fake problem"}]}}' ;;
    *'"method":"textDocument/hover"'*) send '{"jsonrpc":"2.0","id":'"$id"',"result":{"contents":"'"$where"'"}}' ;;
    *'"method":"shutdown"'*) send '{"jsonrpc":"2.0","id":'"$id"',"result":null}' ;;
    *'"method":"exit"'*) exit 0 ;;
  esac
done
"#;

#[test]
fn a_language_server_runs_without_the_editors_terminal() {
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("config");
    std::fs::create_dir_all(&config).unwrap();
    let script = dir.path().join("fake-ls.sh");
    std::fs::write(&script, FAKE_LANGUAGE_SERVER).unwrap();
    let pid_file = dir.path().join("pid");
    let command = json!(["sh", script, pid_file]);
    std::fs::write(config.join("settings.json"), json!({"vstui.languageServers": {"rust": {"command": command}}}).to_string()).unwrap();
    std::fs::write(dir.path().join("a.rs"), "fn main() {}\n").unwrap();
    let (mut child, mut stdin, mut stdout) = server(dir.path(), &config);
    call(&mut stdin, &mut stdout, 1, "initialize", json!({}));
    let opened = call(&mut stdin, &mut stdout, 2, "buffer/open", json!({"path": "a.rs", "width": 80, "height": 20}));
    let id = opened["bufferId"].clone();
    // The folder is not trusted yet: the server waits.
    let required = stdout.until("workspace/trustRequired", |v| (v["method"] == "workspace/trustRequired").then(|| v["params"].clone()));
    assert_eq!(required["trusted"], false);
    assert!(!pid_file.exists(), "no language server before trust");
    let trust = call(&mut stdin, &mut stdout, 5, "workspace/setTrust", json!({"trusted": true}));
    assert_eq!(trust["trusted"], true);
    let listed = std::fs::read_to_string(config.join("trusted-folders.json")).unwrap();
    assert!(listed.contains(&serde_json::to_string(&dir.path().canonicalize().unwrap()).unwrap()));
    let problems = stdout.until("language/diagnostics", |v| (v["method"] == "language/diagnostics").then(|| v["params"].clone()));
    assert_eq!(problems["problems"][0]["message"], "fake problem");
    assert_eq!(problems["buffers"][0]["frame"]["lines"][0]["marks"], json!([{"start": 3, "end": 7, "severity": "error"}]));
    let hover = call(&mut stdin, &mut stdout, 3, "language/hover", json!({"bufferId": id}));
    assert_eq!(hover["text"], "notty");
    call(&mut stdin, &mut stdout, 4, "shutdown", json!({}));
    assert!(exit_status(&mut child).success());
    let pid = std::fs::read_to_string(&pid_file).unwrap();
    let alive = Command::new("kill").args(["-0", pid.trim()]).stderr(Stdio::null()).status().unwrap().success();
    assert!(!alive, "the language server stopped");
}

/// The terminal's rows once one of them is `row` (the typed command line,
/// which holds it too, does not count). Fails with the screen after
/// `DEADLINE`.
fn terminal_text(stdout: &mut Output, row: &str) -> String {
    let mut rows: Vec<String> = Vec::new();
    let deadline = Instant::now() + DEADLINE;
    loop {
        let Some(v) = stdout.next_before(deadline) else {
            panic!("no row {row:?} in {DEADLINE:?}; the screen:\n{}", rows.join("\n"));
        };
        if v["method"] != "terminal/screen" {
            continue;
        }
        rows.resize(v["params"]["rows"].as_u64().unwrap() as usize, String::new());
        for line in v["params"]["lines"].as_array().unwrap() {
            let runs = line["runs"].as_array().unwrap();
            rows[line["row"].as_u64().unwrap() as usize] = runs.iter().map(|r| r["text"].as_str().unwrap()).collect();
        }
        if rows.iter().any(|r| r.trim_end() == row) {
            return rows.join("\n");
        }
    }
}

#[test]
fn a_terminal_has_its_own_controlling_terminal() {
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("config");
    std::fs::create_dir_all(&config).unwrap();
    let settings = json!({"terminal.integrated.shell": "/bin/sh", "terminal.integrated.env": {"PS1": "$ ", "ENV": null}});
    std::fs::write(config.join("settings.json"), settings.to_string()).unwrap();
    let (mut child, mut stdin, mut stdout) = server(dir.path(), &config);
    call(&mut stdin, &mut stdout, 1, "initialize", json!({}));
    let created = call(&mut stdin, &mut stdout, 2, "terminal/create", json!({"cols": 60, "rows": 10}));
    assert_eq!(created["name"], "sh");
    let id = created["id"].clone();
    // Input typed before the shell is ready is echoed before its prompt,
    // and dash (Linux's sh) then prints the output after the prompt, on
    // the same row: so the test types once the prompt shows.
    terminal_text(&mut stdout, "$");
    // The shell's controlling terminal is its pty (the tty `ps` names is
    // the one on stdin), not the server's: so /dev/tty is this terminal and
    // the shell is in a session of its own. The launcher execs the shell,
    // so its parent is the server.
    let script = concat!(
        "t=$(tty); c=/dev/$(ps -o tty= -p $$ | tr -d ' '); s=$(ps -o tty= -p $PPID | tr -d ' '); ",
        "[ \"$t\" = \"$c\" ] && [ \"$c\" != \"/dev/$s\" ] && echo ctty-ok > /dev/tty\r"
    );
    call(&mut stdin, &mut stdout, 3, "terminal/input", json!({"id": id, "data": script}));
    let shown = terminal_text(&mut stdout, "ctty-ok");
    assert!(shown.contains("$ t=$(tty)"), "{shown}");
    call(&mut stdin, &mut stdout, 4, "shutdown", json!({}));
    assert!(exit_status(&mut child).success());
}
