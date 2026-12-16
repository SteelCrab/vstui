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
