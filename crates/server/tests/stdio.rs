//! Runs the real server binary and talks to it over stdin and stdout.

use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

use serde_json::{Value, json};

/// The server binary in `dir`. User settings live in `config`; `HOME` and
/// `XDG_CONFIG_HOME` point away from the real ones, so no test touches them,
/// and no real language server starts.
fn server(dir: &Path, config: &Path) -> (Child, ChildStdin, BufReader<ChildStdout>) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_vstui-server"))
        .current_dir(dir)
        .env("VSTUI_CONFIG_DIR", config)
        .env("HOME", dir)
        .env_remove("XDG_CONFIG_HOME")
        .env("VSTUI_NO_DEFAULT_LANGUAGE_SERVERS", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let stdin = child.stdin.take().unwrap();
    let stdout = BufReader::new(child.stdout.take().unwrap());
    (child, stdin, stdout)
}

/// Sends one request and reads its reply, skipping notifications.
fn call(stdin: &mut ChildStdin, stdout: &mut BufReader<ChildStdout>, id: u64, method: &str, params: Value) -> Value {
    let line = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
    writeln!(stdin, "{line}").unwrap();
    stdin.flush().unwrap();
    loop {
        let mut reply = String::new();
        stdout.read_line(&mut reply).unwrap();
        let reply: Value = serde_json::from_str(&reply).unwrap();
        if reply.get("id").is_some() {
            assert_eq!(reply["id"], id);
            return reply["result"].clone();
        }
    }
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
    assert!(child.wait().unwrap().success());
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
    assert!(child.wait().unwrap().success());
}

#[test]
fn version_flag_prints_the_version_and_exits() {
    let out = Command::new(env!("CARGO_BIN_EXE_vstui-server")).arg("--version").stdin(Stdio::null()).output().unwrap();
    assert!(out.status.success());
    assert_eq!(String::from_utf8(out.stdout).unwrap(), format!("vstui-server {}\n", env!("CARGO_PKG_VERSION")));
}

/// Reads lines until the `agents/event` `done` of `turn`; returns the
/// turn's text.
fn agent_text(stdout: &mut BufReader<ChildStdout>, turn: u64) -> String {
    let mut text = String::new();
    loop {
        let mut line = String::new();
        assert!(stdout.read_line(&mut line).unwrap() > 0, "the server closed its output");
        let v: Value = serde_json::from_str(&line).unwrap();
        if v["method"] != "agents/event" || v["params"]["turn"] != turn {
            continue;
        }
        let event = &v["params"]["event"];
        match event["type"].as_str() {
            Some("text") => text.push_str(event["text"].as_str().unwrap()),
            Some("done") => return text,
            _ => {}
        }
    }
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
    let message = loop {
        let mut line = String::new();
        stdout.read_line(&mut line).unwrap();
        let v: Value = serde_json::from_str(&line).unwrap();
        if v["method"] == "agents/event" && v["params"]["turn"] == turn && v["params"]["event"]["type"] == "error" {
            break v["params"]["event"]["message"].as_str().unwrap().to_string();
        }
    };
    assert_eq!(message, "no-such-agent-program was not found. Change agents.customCommand.");
    call(&mut stdin, &mut stdout, 5, "shutdown", json!({}));
    assert!(child.wait().unwrap().success());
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
    let required = loop {
        let mut line = String::new();
        assert!(stdout.read_line(&mut line).unwrap() > 0, "the server closed its output");
        let v: Value = serde_json::from_str(&line).unwrap();
        if v["method"] == "workspace/trustRequired" {
            break v["params"].clone();
        }
    };
    assert_eq!(required["trusted"], false);
    assert!(!pid_file.exists(), "no language server before trust");
    let trust = call(&mut stdin, &mut stdout, 5, "workspace/setTrust", json!({"trusted": true}));
    assert_eq!(trust["trusted"], true);
    let listed = std::fs::read_to_string(config.join("trusted-folders.json")).unwrap();
    assert!(listed.contains(&serde_json::to_string(&dir.path().canonicalize().unwrap()).unwrap()));
    let problems = loop {
        let mut line = String::new();
        assert!(stdout.read_line(&mut line).unwrap() > 0, "the server closed its output");
        let v: Value = serde_json::from_str(&line).unwrap();
        if v["method"] == "language/diagnostics" {
            break v["params"].clone();
        }
    };
    assert_eq!(problems["problems"][0]["message"], "fake problem");
    assert_eq!(problems["buffers"][0]["frame"]["lines"][0]["marks"], json!([{"start": 3, "end": 7, "severity": "error"}]));
    let hover = call(&mut stdin, &mut stdout, 3, "language/hover", json!({"bufferId": id}));
    assert_eq!(hover["text"], "notty");
    call(&mut stdin, &mut stdout, 4, "shutdown", json!({}));
    assert!(child.wait().unwrap().success());
    let pid = std::fs::read_to_string(&pid_file).unwrap();
    let alive = Command::new("kill").args(["-0", pid.trim()]).stderr(Stdio::null()).status().unwrap().success();
    assert!(!alive, "the language server stopped");
}

/// Reads notifications until a terminal's screen shows `text`; returns
/// what it showed.
/// The terminal's rows once one of them is `row` (the typed command line,
/// which holds it too, does not count).
fn terminal_text(stdout: &mut BufReader<ChildStdout>, row: &str) -> String {
    let mut rows: Vec<String> = Vec::new();
    loop {
        let mut line = String::new();
        stdout.read_line(&mut line).unwrap();
        let v: Value = serde_json::from_str(&line).unwrap();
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
    assert!(child.wait().unwrap().success());
}
