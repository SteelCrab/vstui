//! The language client against an in-process fake server over pipes,
//! through the whole `Server`: requests in, replies and notifications out.

use std::io::{self, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tempfile::TempDir;

use super::framing::{read_message, write_message};
use super::transport::{Spawner, Transport, read_loop};
use super::uri;
use crate::{Event, Server, step};

/// Answers one message; pushes what the fake sends back. `false` makes the
/// fake exit, as a crash.
type Handler = Arc<dyn Fn(&Value, &mut Vec<Value>) -> bool + Send + Sync>;

struct FakeSpawner {
    handler: Handler,
    received: Arc<Mutex<Vec<Value>>>,
    spawns: Arc<AtomicU32>,
    missing: Vec<String>,
}

impl Spawner for FakeSpawner {
    fn find(&self, program: &str) -> Option<PathBuf> {
        (!self.missing.iter().any(|m| m == program)).then(|| PathBuf::from(program))
    }

    fn spawn(&self, program: &Path, _args: &[String], _root: &Path, conn: u32, events: Sender<Event>) -> io::Result<Box<dyn Transport>> {
        self.spawns.fetch_add(1, Ordering::SeqCst);
        let (client_read, mut fake_write) = io::pipe()?;
        let (fake_read, client_write) = io::pipe()?;
        let (handler, received) = (Arc::clone(&self.handler), Arc::clone(&self.received));
        std::thread::spawn(move || {
            let mut input = BufReader::new(fake_read);
            while let Ok(Some(message)) = read_message(&mut input) {
                received.lock().unwrap().push(message.clone());
                let mut out = Vec::new();
                let keep = handler(&message, &mut out);
                for m in out {
                    if write_message(&mut fake_write, &m).is_err() {
                        return;
                    }
                }
                if !keep {
                    return;
                }
            }
        });
        let name = program.display().to_string();
        std::thread::spawn(move || read_loop(client_read, conn, &name, &events));
        Ok(Box::new(FramedWriter(Some(client_write))))
    }
}

/// The client's end of a pipe to the fake; stopping closes it.
struct FramedWriter<W>(Option<W>);

impl<W: Write + Send> Transport for FramedWriter<W> {
    fn send(&mut self, message: &Value) -> io::Result<()> {
        match &mut self.0 {
            Some(out) => write_message(out, message),
            None => Err(io::Error::new(io::ErrorKind::BrokenPipe, "the connection is closed")),
        }
    }

    fn stop(&mut self) {
        self.0 = None;
    }
}

fn method(message: &Value) -> &str {
    message.get("method").and_then(Value::as_str).unwrap_or("")
}

fn reply(message: &Value, result: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": message["id"], "result": result})
}

fn capabilities() -> Value {
    json!({
        "textDocumentSync": 2,
        "hoverProvider": true,
        "definitionProvider": true,
        "typeDefinitionProvider": true,
        "referencesProvider": true,
        "completionProvider": {"triggerCharacters": ["."], "resolveProvider": true},
        "renameProvider": {"prepareProvider": true},
        "documentFormattingProvider": true,
        "documentSymbolProvider": true,
    })
}

/// A server that answers `initialize`, `shutdown` and `exit`, and every
/// other request with `null`.
fn standard(message: &Value, out: &mut Vec<Value>) -> bool {
    match method(message) {
        "initialize" => out.push(reply(message, json!({"capabilities": capabilities()}))),
        "exit" => return false,
        _ if message.get("id").is_some() && message.get("method").is_some() => out.push(reply(message, Value::Null)),
        _ => {}
    }
    true
}

fn handler(f: impl Fn(&Value, &mut Vec<Value>) -> Option<bool> + Send + Sync + 'static) -> Handler {
    Arc::new(move |message, out| f(message, out).unwrap_or_else(|| standard(message, out)))
}

fn range(line: u32, a: u32, b: u32) -> Value {
    json!({"start": {"line": line, "character": a}, "end": {"line": line, "character": b}})
}

struct H {
    _dir: TempDir,
    _config: TempDir,
    root: PathBuf,
    server: Server,
    rx: Receiver<Event>,
    lines: Vec<Value>,
    received: Arc<Mutex<Vec<Value>>>,
    spawns: Arc<AtomicU32>,
    next: u64,
}

impl H {
    fn new(files: &[(&str, &str)], handler: Handler) -> Self {
        Self::with(files, None, handler, &[])
    }

    fn with(files: &[(&str, &str)], user_settings: Option<&str>, handler: Handler, missing: &[&str]) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let config = tempfile::tempdir().unwrap();
        for (name, text) in files {
            let path = dir.path().join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        if let Some(settings) = user_settings {
            std::fs::write(config.path().join("settings.json"), settings).unwrap();
        }
        let (tx, rx) = std::sync::mpsc::channel();
        let received = Arc::new(Mutex::new(Vec::new()));
        let spawns = Arc::new(AtomicU32::new(0));
        let spawner = FakeSpawner {
            handler,
            received: Arc::clone(&received),
            spawns: Arc::clone(&spawns),
            missing: missing.iter().map(|m| m.to_string()).collect(),
        };
        let server =
            Server::new(dir.path().to_path_buf()).with_config_dir(config.path().to_path_buf()).with_language(Box::new(spawner), tx);
        let root = dir.path().canonicalize().unwrap();
        let mut h = Self { _dir: dir, _config: config, root, server, rx, lines: Vec::new(), received, spawns, next: 1 };
        h.call("initialize", json!({}));
        h
    }

    fn event(&mut self, event: Event) {
        let mut out = Vec::new();
        step(&mut self.server, event, &mut out).unwrap();
        for line in String::from_utf8(out).unwrap().lines() {
            self.lines.push(serde_json::from_str(line).unwrap());
        }
    }

    fn send(&mut self, method: &str, params: Value) -> u64 {
        let id = self.next;
        self.next += 1;
        self.event(Event::Request(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}).to_string()));
        id
    }

    /// Handles events until a line matches; returns it.
    fn until(&mut self, what: &str, pred: impl Fn(&Value) -> bool) -> Value {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(line) = self.lines.iter().find(|l| pred(l)) {
                return line.clone();
            }
            assert!(Instant::now() < deadline, "never got {what}; lines: {:#?}", self.lines);
            if let Ok(event) = self.rx.recv_timeout(Duration::from_millis(20)) {
                self.event(event);
            }
        }
    }

    fn reply(&mut self, id: u64) -> Value {
        let line = self.until(&format!("the reply to {id}"), |l| l["id"] == id);
        assert!(line.get("error").is_none(), "request {id} failed: {line}");
        line["result"].clone()
    }

    fn call(&mut self, method: &str, params: Value) -> Value {
        let id = self.send(method, params);
        self.reply(id)
    }

    /// The `n`th (from 1) message of `method` the fake received.
    fn received(&mut self, method_name: &str, n: usize) -> Value {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let got: Vec<Value> = self.received.lock().unwrap().iter().filter(|m| method(m) == method_name).cloned().collect();
            if got.len() >= n {
                return got[n - 1].clone();
            }
            assert!(Instant::now() < deadline, "the fake never got {method_name} #{n}: {:#?}", self.received.lock().unwrap());
            if let Ok(event) = self.rx.recv_timeout(Duration::from_millis(20)) {
                self.event(event);
            }
        }
    }

    /// Handles events until `cond` holds.
    fn wait_for(&mut self, what: &str, cond: impl Fn(&[Value]) -> bool) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !cond(&self.received.lock().unwrap()) {
            assert!(Instant::now() < deadline, "never saw {what}");
            if let Ok(event) = self.rx.recv_timeout(Duration::from_millis(20)) {
                self.event(event);
            }
        }
    }

    /// The fake's message with `id` that is an answer.
    fn answer(&mut self, id: Value) -> Value {
        let is_answer = |m: &Value| m["id"] == id && m.get("method").is_none();
        self.wait_for(&format!("the answer to {id}"), |received| received.iter().any(is_answer));
        self.received.lock().unwrap().iter().find(|m| is_answer(m)).unwrap().clone()
    }

    fn count(&self, method_name: &str) -> usize {
        self.received.lock().unwrap().iter().filter(|m| method(m) == method_name).count()
    }

    fn note(&mut self, method_name: &str, pred: impl Fn(&Value) -> bool) -> Value {
        self.until(method_name, |l| l["method"] == method_name && pred(&l["params"]))["params"].clone()
    }

    fn open(&mut self, name: &str) -> u32 {
        let state = self.call("buffer/open", json!({"path": name, "width": 40, "height": 10}));
        state["bufferId"].as_u64().unwrap() as u32
    }

    fn uri(&self, name: &str) -> String {
        uri::from_path(&self.root.join(name))
    }

    fn command(&mut self, id: u32, command: Value) -> Value {
        self.call("buffer/command", json!({"bufferId": id, "command": command}))
    }

    fn select(&mut self, id: u32, line: u32, col: u32) -> Value {
        self.command(id, json!({"type": "select", "line": line, "start": col, "end": col}))
    }
}

fn texts(state: &Value) -> Vec<String> {
    state["frame"]["lines"].as_array().unwrap().iter().map(|l| l["text"].as_str().unwrap().to_string()).collect()
}

#[test]
fn starts_the_server_and_opens_the_document() {
    let mut h = H::new(&[("src/main.rs", "fn main() {}\n")], handler(|_, _| None));
    let id = h.open("src/main.rs");
    let open = h.received("textDocument/didOpen", 1);
    let document = &open["params"]["textDocument"];
    assert_eq!(document["uri"], h.uri("src/main.rs"));
    assert_eq!((document["languageId"].as_str(), document["version"].as_i64()), (Some("rust"), Some(1)));
    assert_eq!(document["text"], "fn main() {}\n");
    let received = h.received.lock().unwrap().clone();
    let methods: Vec<&str> = received.iter().map(method).collect();
    assert_eq!(&methods[..3], ["initialize", "initialized", "textDocument/didOpen"]);
    let init = &received[0]["params"];
    assert_eq!(init["rootUri"], uri::from_path(&h.root));
    assert_eq!(init["capabilities"]["general"]["positionEncodings"], json!(["utf-8", "utf-16"]));
    assert_eq!(init["capabilities"]["textDocument"]["completion"]["completionItem"]["snippetSupport"], true);
    let status = h.note("language/status", |p| p["servers"][0]["state"] == "running");
    assert_eq!(status["servers"][0]["name"], "rust-analyzer");
    assert_eq!(status["servers"][0]["languages"], json!(["rust"]));
    assert_eq!(h.call("buffer/close", json!({"bufferId": id})), json!({}));
    assert_eq!(h.received("textDocument/didClose", 1)["params"]["textDocument"]["uri"], h.uri("src/main.rs"));
}

#[test]
fn edits_are_sent_as_incremental_changes() {
    let mut h = H::new(&[("a.rs", "let x = 1;\n")], handler(|_, _| None));
    let id = h.open("a.rs");
    h.command(id, json!({"type": "insert", "text": "é"}));
    let change = h.received("textDocument/didChange", 1)["params"].clone();
    assert_eq!(change["textDocument"]["version"], 2);
    assert_eq!(change["contentChanges"], json!([{"range": range(0, 0, 0), "text": "é"}]));
    h.command(id, json!({"type": "move", "motion": "lineEnd", "extend": false}));
    h.command(id, json!({"type": "backspace"}));
    let change = h.received("textDocument/didChange", 2)["params"].clone();
    assert_eq!(change["textDocument"]["version"], 3);
    assert_eq!(change["contentChanges"], json!([{"range": range(0, 10, 11), "text": ""}]));
    assert_eq!(h.count("textDocument/didChange"), 2, "moving the cursor sends nothing");
}

#[test]
fn full_sync_sends_the_whole_text() {
    let full = handler(|m, out| {
        (method(m) == "initialize").then(|| {
            out.push(reply(m, json!({"capabilities": {"textDocumentSync": {"openClose": true, "change": 1}}})));
            true
        })
    });
    let mut h = H::new(&[("a.rs", "ab\n")], full);
    let id = h.open("a.rs");
    h.command(id, json!({"type": "insert", "text": "x"}));
    let change = h.received("textDocument/didChange", 1)["params"].clone();
    assert_eq!(change["contentChanges"], json!([{"text": "xab\n"}]));
}

fn hover_handler(encoding: Option<&'static str>) -> Handler {
    handler(move |m, out| match method(m) {
        "initialize" => {
            let mut caps = capabilities();
            if let Some(encoding) = encoding {
                caps["positionEncoding"] = json!(encoding);
            }
            out.push(reply(m, json!({"capabilities": caps})));
            Some(true)
        }
        "textDocument/hover" => {
            out.push(reply(m, json!({"contents": {"kind": "markdown", "value": "**x**"}})));
            Some(true)
        }
        _ => None,
    })
}

#[test]
fn positions_count_utf16_units_or_utf8_bytes() {
    for (encoding, character) in [(None, 4), (Some("utf-8"), 7)] {
        let mut h = H::new(&[("a.rs", "😀é x\n")], hover_handler(encoding));
        let id = h.open("a.rs");
        h.select(id, 0, 3);
        let hover = h.call("language/hover", json!({"bufferId": id}));
        assert_eq!(hover, json!({"text": "**x**", "markdown": true}));
        let asked = h.received("textDocument/hover", 1)["params"].clone();
        assert_eq!(asked["position"], json!({"line": 0, "character": character}), "{encoding:?}");
    }
}

#[test]
fn hover_under_the_mouse_and_past_the_text() {
    let mut h = H::new(&[("a.rs", "\tab\n")], hover_handler(None));
    let id = h.open("a.rs");
    h.call("language/hover", json!({"bufferId": id, "at": {"row": 0, "col": 5}}));
    assert_eq!(h.received("textDocument/hover", 1)["params"]["position"], json!({"line": 0, "character": 2}));
    let none = h.call("language/hover", json!({"bufferId": id, "at": {"row": 0, "col": 9}}));
    assert_eq!(none["text"], "");
    assert_eq!(h.count("textDocument/hover"), 1);
}

#[test]
fn diagnostics_reach_the_editor_and_problems() {
    let publish = handler(|m, out| {
        (method(m) == "textDocument/didOpen").then(|| {
            let uri = m["params"]["textDocument"]["uri"].as_str().unwrap();
            let other = uri.replace("a.rs", "b.rs");
            let diagnostics = json!([{"range": range(0, 4, 7), "severity": 1, "message": "bad name", "source": "fake"},
                {"range": range(1, 0, 1), "severity": 2, "message": "odd"}]);
            out.push(
                json!({"jsonrpc": "2.0", "method": "textDocument/publishDiagnostics", "params": {"uri": uri, "diagnostics": diagnostics}}),
            );
            let closed = json!([{"range": range(0, 2, 3), "severity": 3, "message": "info"}]);
            out.push(
                json!({"jsonrpc": "2.0", "method": "textDocument/publishDiagnostics", "params": {"uri": other, "diagnostics": closed}}),
            );
            true
        })
    });
    let mut h = H::new(&[("a.rs", "let bad = 1;\nx\n"), ("b.rs", "😀x\n")], publish);
    let id = h.open("a.rs");
    let a = h.root.join("a.rs").display().to_string();
    let diagnostics = h.note("language/diagnostics", |p| p["path"] == a.as_str());
    assert_eq!(diagnostics["problems"][0]["message"], "bad name");
    assert_eq!(diagnostics["problems"][0]["source"], "fake");
    assert_eq!(diagnostics["problems"][1]["severity"], "warning");
    assert_eq!(diagnostics["buffers"][0]["frame"]["lines"][0]["marks"], json!([{"start": 4, "end": 7, "severity": "error"}]));
    let b = h.root.join("b.rs").display().to_string();
    let closed = h.note("language/diagnostics", |p| p["path"] == b.as_str());
    assert_eq!(closed["problems"][0]["column"], 1, "UTF-16 units read as chars from the file");
    assert_eq!(closed["buffers"], json!([]));
    let state = h.select(id, 0, 5);
    assert_eq!(state["problem"], "bad name");
}

#[test]
fn definitions_and_references_with_previews() {
    let locate = handler(|m, out| {
        let uri = m["params"]["textDocument"]["uri"].as_str().unwrap_or("").to_string();
        let other = uri.replace("a.rs", "b.rs");
        match method(m) {
            "textDocument/definition" => {
                let link = json!({"targetUri": other, "targetRange": range(1, 0, 9), "targetSelectionRange": range(1, 11, 12)});
                out.push(reply(m, json!([{"uri": uri, "range": range(0, 3, 4)}, link])));
                Some(true)
            }
            "textDocument/references" => {
                assert_eq!(m["params"]["context"]["includeDeclaration"], true);
                out.push(reply(m, json!([{"uri": uri, "range": range(1, 0, 1)}])));
                Some(true)
            }
            _ => None,
        }
    });
    let mut h = H::new(&[("a.rs", "fn f() {}\nf();\n"), ("b.rs", "\n    pub fn g() {}\n")], locate);
    let id = h.open("a.rs");
    let found = h.call("language/locations", json!({"bufferId": id, "kind": "definition"}));
    let a = h.root.join("a.rs").display().to_string();
    let b = h.root.join("b.rs").display().to_string();
    assert_eq!(
        found["locations"],
        json!([{"path": a, "line": 0, "start": 3, "end": 4, "preview": "fn f() {}"},
            {"path": b, "line": 1, "start": 11, "end": 12, "preview": "pub fn g() {}"}])
    );
    let refs = h.call("language/locations", json!({"bufferId": id, "kind": "references"}));
    assert_eq!(refs["locations"], json!([{"path": a, "line": 1, "start": 0, "end": 1, "preview": "f();"}]));
    let none = h.call("language/locations", json!({"bufferId": id, "kind": "implementation"}));
    assert_eq!(none["locations"], json!([]), "the server has no implementation provider");
}

#[test]
fn completion_applies_text_edit_and_additional_edits() {
    let complete = handler(|m, out| {
        (method(m) == "textDocument/completion").then(|| {
            let item = json!({"label": "foo", "kind": 3, "insertTextFormat": 2,
                "textEdit": {"range": range(1, 9, 11), "newText": "foo($1)$0"},
                "additionalTextEdits": [{"range": range(0, 0, 0), "newText": "use b;\n"}]});
            out.push(reply(m, json!({"isIncomplete": false, "items": [item, {"label": "for"}]})));
            true
        })
    });
    let mut h = H::new(&[("a.rs", "use a;\nfn f() { fo }\n")], complete);
    let id = h.open("a.rs");
    h.select(id, 1, 11);
    let list = h.call("language/completion", json!({"bufferId": id}));
    assert_eq!(list["prefix"], "fo");
    assert_eq!(list["items"][0]["label"], "foo");
    assert_eq!(list["items"][0]["insertText"], "foo()");
    assert_eq!(list["items"][0]["snippet"], "foo($1)$0");
    assert_eq!(h.received("textDocument/completion", 1)["params"]["context"], json!({"triggerKind": 1}));
    h.command(id, json!({"type": "insert", "text": "o"}));
    let state = h.call("language/completionApply", json!({"bufferId": id, "resultId": list["resultId"], "index": 0}));
    assert_eq!(texts(&state)[..3], ["use b;", "use a;", "fn f() { foo() }"]);
    assert_eq!((state["cursorLine"].as_u64(), state["cursorCol"].as_u64()), (Some(3), Some(15)));
    let other = h.call("language/completion", json!({"bufferId": id, "triggerCharacter": "("}));
    assert_eq!(other["items"], json!([]));
    assert_eq!(h.count("textDocument/completion"), 1, "( is not a trigger character");
}

#[test]
fn completion_without_text_edit_replaces_the_word() {
    let complete = handler(|m, out| {
        (method(m) == "textDocument/completion").then(|| {
            out.push(reply(m, json!([{"label": "length", "insertText": "length"}])));
            true
        })
    });
    let mut h = H::new(&[("a.rs", "x.le\n")], complete);
    let id = h.open("a.rs");
    h.select(id, 0, 4);
    let list = h.call("language/completion", json!({"bufferId": id, "triggerCharacter": "."}));
    assert_eq!(h.received("textDocument/completion", 1)["params"]["context"], json!({"triggerKind": 2, "triggerCharacter": "."}));
    let state = h.call("language/completionApply", json!({"bufferId": id, "resultId": list["resultId"], "index": 0}));
    assert_eq!(texts(&state)[0], "x.length");
}

#[test]
fn rename_edits_open_and_closed_files() {
    let rename = handler(|m, out| {
        let uri = m["params"]["textDocument"]["uri"].as_str().unwrap_or("").to_string();
        match method(m) {
            "textDocument/prepareRename" => {
                out.push(reply(m, json!({"range": range(0, 4, 7), "placeholder": "foo"})));
                Some(true)
            }
            "textDocument/rename" => {
                let name = m["params"]["newName"].clone();
                let other = uri.replace("a.rs", "b.rs");
                let edit = json!({"changes": {
                    uri: [{"range": range(0, 4, 7), "newText": name}, {"range": range(1, 0, 3), "newText": name}],
                    other: [{"range": range(0, 0, 3), "newText": name}]}});
                out.push(reply(m, edit));
                Some(true)
            }
            _ => None,
        }
    });
    let mut h = H::new(&[("a.rs", "let foo = 1;\nfoo;\n"), ("b.rs", "foo\r\n")], rename);
    let id = h.open("a.rs");
    h.select(id, 0, 5);
    let prepared = h.call("language/prepareRename", json!({"bufferId": id}));
    assert_eq!(prepared, json!({"placeholder": "foo", "error": null}));
    let result = h.call("language/rename", json!({"bufferId": id, "newName": "bar"}));
    assert_eq!(result["errors"], json!([]));
    assert_eq!(result["files"], 1);
    assert_eq!(texts(&result["buffers"][0])[..2], ["let bar = 1;", "bar;"]);
    assert_eq!(result["buffers"][0]["dirty"], true);
    assert_eq!(std::fs::read_to_string(h.root.join("b.rs")).unwrap(), "bar\r\n");
    let undone = h.command(id, json!({"type": "undo"}));
    assert_eq!(texts(&undone)[..2], ["let foo = 1;", "foo;"], "one undo step");
}

#[test]
fn formatting_keeps_the_cursor() {
    let format = handler(|m, out| {
        (method(m) == "textDocument/formatting").then(|| {
            assert_eq!(m["params"]["options"], json!({"tabSize": 4, "insertSpaces": true}));
            out.push(reply(m, json!([{"range": range(0, 2, 5), "newText": " "}])));
            true
        })
    });
    let mut h = H::new(&[("a.rs", "fn   f() {}\n")], format);
    let id = h.open("a.rs");
    h.select(id, 0, 6);
    let state = h.call("language/format", json!({"bufferId": id}));
    assert_eq!(texts(&state)[0], "fn f() {}");
    assert_eq!(state["cursorCol"], 5);
}

#[test]
fn format_on_save_formats_then_saves() {
    let format = handler(|m, out| {
        (method(m) == "textDocument/formatting").then(|| {
            out.push(reply(m, json!([{"range": range(0, 0, 2), "newText": "y"}])));
            true
        })
    });
    let mut h = H::with(&[("a.rs", "xx\n")], Some(r#"{"editor.formatOnSave": true}"#), format, &[]);
    let id = h.open("a.rs");
    let saved = h.call("buffer/save", json!({"bufferId": id}));
    assert_eq!(saved["dirty"], false);
    assert_eq!(std::fs::read_to_string(h.root.join("a.rs")).unwrap(), "y\n");
    assert_eq!(h.received("textDocument/didSave", 1)["params"]["textDocument"]["uri"], h.uri("a.rs"));
}

#[test]
fn server_requests_configuration_and_edits() {
    let ask = handler(|m, out| {
        (method(m) == "textDocument/didOpen").then(|| {
            let uri = m["params"]["textDocument"]["uri"].clone();
            out.push(json!({"jsonrpc": "2.0", "id": "c1", "method": "workspace/configuration",
                "params": {"items": [{"section": "fake"}, {"section": "other"}]}}));
            let edit = json!({"changes": {uri.as_str().unwrap(): [{"range": range(0, 0, 0), "newText": "// "}]}});
            out.push(json!({"jsonrpc": "2.0", "id": "c2", "method": "workspace/applyEdit", "params": {"edit": edit}}));
            out.push(json!({"jsonrpc": "2.0", "id": "c3", "method": "window/workDoneProgress/create", "params": {"token": "t"}}));
            out.push(json!({"jsonrpc": "2.0", "method": "$/progress", "params": {"token": "t", "value": {"kind": "begin", "title": "Indexing", "percentage": 10}}}));
            out.push(json!({"jsonrpc": "2.0", "method": "window/showMessage", "params": {"type": 1, "message": "boom"}}));
            out.push(json!({"jsonrpc": "2.0", "id": "c4", "method": "nope/unknown", "params": {}}));
            true
        })
    });
    let settings = r#"{"fake.a.b": 1, "fake.c": true, "other2.x": 1}"#;
    let mut h = H::with(&[("a.rs", "x\n")], Some(settings), ask, &[]);
    h.open("a.rs");
    let answers: Vec<Value> = (1..=4).map(|i| h.answer(json!(format!("c{i}")))).collect();
    assert_eq!(answers[0]["result"], json!([{"a": {"b": 1}, "c": true}, null]));
    assert_eq!(answers[1]["result"]["applied"], true);
    assert_eq!(answers[2]["result"], Value::Null);
    assert_eq!(answers[3]["error"]["code"], -32601);
    let edited = h.note("language/edited", |_| true);
    assert_eq!(texts(&edited["buffers"][0])[0], "// x");
    let status = h.note("language/status", |p| !p["servers"][0]["progress"].is_null());
    assert_eq!(status["servers"][0]["progress"], "Indexing 10%");
    assert_eq!(h.note("language/message", |_| true), json!({"text": "rust-analyzer: boom", "error": true}));
}

#[test]
fn a_crashed_server_restarts_up_to_three_times() {
    let crash = handler(|m, _| (method(m) == "textDocument/hover").then_some(false));
    let mut h = H::new(&[("a.rs", "x\n")], crash);
    let id = h.open("a.rs");
    for restart in 1..=4 {
        let hover = h.call("language/hover", json!({"bufferId": id}));
        assert_eq!(hover["text"], "");
        if restart <= 3 {
            h.received("initialize", restart + 1);
            h.received("textDocument/didOpen", restart + 1);
        }
    }
    let status = h.note("language/status", |p| p["servers"][0]["state"] == "crashed");
    assert!(status["servers"][0]["message"].as_str().unwrap().contains("Restart Language Server"));
    assert_eq!(h.spawns.load(Ordering::SeqCst), 4);
    h.call("language/restart", json!({"bufferId": id}));
    h.received("initialize", 5);
    h.note("language/status", |p| p["servers"][0]["state"] == "running");
}

#[test]
fn a_missing_program_shows_in_the_status() {
    let mut h = H::with(&[("a.rs", "x\n")], None, handler(|_, _| None), &["rust-analyzer"]);
    let id = h.open("a.rs");
    let status = h.note("language/status", |p| p["servers"][0]["state"] == "missing");
    assert!(status["servers"][0]["message"].as_str().unwrap().contains("rust-analyzer"));
    assert_eq!(h.call("language/hover", json!({"bufferId": id}))["text"], "");
    assert_eq!(h.spawns.load(Ordering::SeqCst), 0);
}

#[test]
fn a_newer_request_cancels_the_older_one() {
    let slow = handler(|m, _| (method(m) == "textDocument/hover").then_some(true));
    let mut h = H::new(&[("a.rs", "x\n")], slow);
    let id = h.open("a.rs");
    h.received("textDocument/didOpen", 1);
    let first = h.send("language/hover", json!({"bufferId": id}));
    h.send("language/hover", json!({"bufferId": id}));
    assert_eq!(h.reply(first)["text"], "");
    let asked = h.received("textDocument/hover", 1)["id"].clone();
    assert_eq!(h.received("$/cancelRequest", 1)["params"]["id"], asked);
}

#[test]
fn symbols_of_the_document() {
    let symbols = handler(|m, out| {
        (method(m) == "textDocument/documentSymbol").then(|| {
            let child = json!({"name": "b", "kind": 6, "range": range(1, 0, 9), "selectionRange": range(1, 3, 4)});
            out.push(reply(
                m,
                json!([{"name": "A", "kind": 23, "range": range(0, 0, 9), "selectionRange": range(0, 7, 8), "children": [child]}]),
            ));
            true
        })
    });
    let mut h = H::new(&[("a.rs", "struct A\nfn b() {}\n")], symbols);
    let id = h.open("a.rs");
    let got = h.call("language/symbols", json!({"bufferId": id}));
    assert_eq!(
        got["symbols"],
        json!([{"name": "A", "kind": 23, "depth": 0, "line": 0, "start": 7, "end": 8},
            {"name": "b", "kind": 6, "depth": 1, "line": 1, "start": 3, "end": 4}])
    );
}

#[test]
fn watched_files_changes_are_sent() {
    let watch = handler(|m, out| {
        (method(m) == "initialized").then(|| {
            let registration = json!({"id": "w", "method": "workspace/didChangeWatchedFiles", "registerOptions": {"watchers": [{"globPattern": "**/*.rs"}]}});
            out.push(json!({"jsonrpc": "2.0", "id": 99, "method": "client/registerCapability", "params": {"registrations": [registration]}}));
            true
        })
    });
    let mut h = H::new(&[("a.rs", "x\n"), ("b.rs", "y\n")], watch);
    h.open("a.rs");
    h.received("textDocument/didOpen", 1);
    h.answer(json!(99));
    let gone = h.root.join("gone.rs");
    h.event(Event::FsChanged(vec![h.root.join("b.rs"), gone]));
    let changes = h.received("workspace/didChangeWatchedFiles", 1)["params"]["changes"].clone();
    assert_eq!(changes, json!([{"uri": h.uri("b.rs"), "type": 2}, {"uri": h.uri("gone.rs"), "type": 3}]));
}

#[test]
fn shutdown_ends_the_servers() {
    let mut h = H::new(&[("a.rs", "x\n")], handler(|_, _| None));
    h.open("a.rs");
    h.received("textDocument/didOpen", 1);
    h.call("shutdown", json!({}));
    h.received("shutdown", 1);
    h.received("exit", 1);
}

#[test]
fn files_of_other_languages_start_nothing() {
    let mut h = H::new(&[("a.txt", "x\n")], handler(|_, _| None));
    let state = h.call("buffer/open", json!({"path": "a.txt", "width": 40, "height": 10}));
    assert!(state.get("language").is_none_or(Value::is_null));
    assert_eq!(h.spawns.load(Ordering::SeqCst), 0);
}
