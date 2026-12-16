//! Runs the real server binary and talks to it over stdin and stdout.

use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

use serde_json::{Value, json};

/// The server binary in `dir`. User settings live in `config`; `HOME` and
/// `XDG_CONFIG_HOME` point away from the real ones, so no test touches them.
fn server(dir: &Path, config: &Path) -> (Child, ChildStdin, BufReader<ChildStdout>) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_vstui-server"))
        .current_dir(dir)
        .env("VSTUI_CONFIG_DIR", config)
        .env("HOME", dir)
        .env_remove("XDG_CONFIG_HOME")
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
