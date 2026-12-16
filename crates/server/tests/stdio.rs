//! Runs the real server binary and talks to it over stdin and stdout.

use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};

use serde_json::{Value, json};

#[test]
fn edit_and_save_over_stdio() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("hello.rs");
    std::fs::write(&file, "fn main() {}\n").unwrap();

    let mut child = Command::new(env!("CARGO_BIN_EXE_vstui-server"))
        .current_dir(dir.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());

    let mut call = |id: u64, method: &str, params: Value| -> Value {
        let line = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        writeln!(stdin, "{line}").unwrap();
        stdin.flush().unwrap();
        let mut reply = String::new();
        stdout.read_line(&mut reply).unwrap();
        let reply: Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(reply["id"], id);
        reply["result"].clone()
    };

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
