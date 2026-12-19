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
use vstui_protocol::InitializeParams;

/// Answers one message; pushes what the fake sends back. `false` makes the
/// fake exit, as a crash.
type Handler = Arc<dyn Fn(&Value, &mut Vec<Value>) -> bool + Send + Sync>;

struct FakeSpawner {
    handler: Handler,
    received: Arc<Mutex<Vec<Value>>>,
    spawns: Arc<AtomicU32>,
    missing: Vec<String>,
    /// How long stopping a connection takes, as a slow server's exit.
    stop_delay: Arc<Mutex<Duration>>,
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
        Ok(Box::new(FramedWriter(Some(client_write), Arc::clone(&self.stop_delay))))
    }
}

/// The client's end of a pipe to the fake; stopping closes it.
struct FramedWriter<W>(Option<W>, Arc<Mutex<Duration>>);

impl<W: Write + Send> Transport for FramedWriter<W> {
    fn send(&mut self, message: &Value) -> io::Result<()> {
        match &mut self.0 {
            Some(out) => write_message(out, message),
            None => Err(io::Error::new(io::ErrorKind::BrokenPipe, "the connection is closed")),
        }
    }

    fn stop(&mut self) {
        let delay = *self.1.lock().unwrap();
        std::thread::sleep(delay);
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
        "foldingRangeProvider": true,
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

/// The test's user settings with the fake as the Rust language server,
/// named as the real one, and with Workspace Trust off; a test that sets
/// either keeps its own.
fn user_settings_with_fake(text: Option<&str>) -> Value {
    let mut settings: Value = serde_json::from_str(text.unwrap_or("{}")).unwrap();
    let object = settings.as_object_mut().unwrap();
    object.entry("vstui.languageServers").or_insert(json!({"rust": {"command": ["rust-analyzer"]}}));
    object.entry("security.workspace.trust.enabled").or_insert(json!(false));
    settings
}

/// How long a test's server waits for a language server's answer to a
/// request the UI waits on.
const ANSWER_LIMIT: Duration = Duration::from_millis(400);
/// What a request that gives up after `ANSWER_LIMIT` may take besides: room
/// for a slow, loaded CI machine, and still well under the 4 s a server
/// waits outside tests.
const SLACK: Duration = Duration::from_secs(2);
/// How long a test waits for what it expects; a test that passes does not
/// wait it out.
const WAIT: Duration = Duration::from_secs(30);

struct H {
    _dir: TempDir,
    _config: TempDir,
    root: PathBuf,
    server: Server,
    rx: Receiver<Event>,
    lines: Vec<Value>,
    received: Arc<Mutex<Vec<Value>>>,
    spawns: Arc<AtomicU32>,
    stop_delay: Arc<Mutex<Duration>>,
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
        std::fs::write(config.path().join("settings.json"), user_settings_with_fake(user_settings).to_string()).unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let received = Arc::new(Mutex::new(Vec::new()));
        let spawns = Arc::new(AtomicU32::new(0));
        let stop_delay = Arc::new(Mutex::new(Duration::ZERO));
        let spawner = FakeSpawner {
            handler,
            received: Arc::clone(&received),
            spawns: Arc::clone(&spawns),
            missing: missing.iter().map(|m| m.to_string()).collect(),
            stop_delay: Arc::clone(&stop_delay),
        };
        let mut server =
            Server::new(dir.path().to_path_buf()).with_config_dir(config.path().to_path_buf()).with_language(Box::new(spawner), tx);
        server.language.set_answer_limit(ANSWER_LIMIT);
        let root = dir.path().canonicalize().unwrap();
        let mut h = Self { _dir: dir, _config: config, root, server, rx, lines: Vec::new(), received, spawns, stop_delay, next: 1 };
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
        let deadline = Instant::now() + WAIT;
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
        let deadline = Instant::now() + WAIT;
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
        let deadline = Instant::now() + WAIT;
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

mod actions;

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
    // Snippet mode: the cursor is on `$1`, Tab goes to `$0`.
    assert_eq!((state["cursorLine"].as_u64(), state["cursorCol"].as_u64()), (Some(3), Some(14)));
    assert_eq!(state["snippet"]["stop"], 0);
    let state = h.command(id, json!({"type": "nextTabstop"}));
    assert_eq!(state["cursorCol"].as_u64(), Some(15));
    assert!(state.get("snippet").is_none());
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
fn rename_edits_open_and_closed_files() -> std::io::Result<()> {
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
    assert_eq!(result["files"], 0, "no file was created, renamed or deleted");
    assert_eq!(texts(&result["buffers"][0])[..2], ["let bar = 1;", "bar;"]);
    assert_eq!(result["buffers"][0]["dirty"], true);
    // As VS Code: the file that was not open opens with the change, unsaved.
    let other = &result["buffers"][1];
    assert!(other["path"].as_str().is_some_and(|p| p.ends_with("b.rs")));
    assert_eq!((texts(other)[0].as_str(), &other["dirty"]), ("bar", &json!(true)));
    assert_ne!(other["bufferId"], result["buffers"][0]["bufferId"]);
    assert_eq!(std::fs::read_to_string(h.root.join("b.rs"))?, "foo\r\n");
    // Its language server hears of it, and its save keeps the line ending.
    let opened = h.received("textDocument/didOpen", 2);
    assert_eq!(opened["params"]["textDocument"]["uri"], h.uri("b.rs"));
    h.call("buffer/save", json!({"bufferId": other["bufferId"]}));
    assert_eq!(std::fs::read_to_string(h.root.join("b.rs"))?, "bar\r\n");
    let undone = h.command(id, json!({"type": "undo"}));
    assert_eq!(texts(&undone)[..2], ["let foo = 1;", "foo;"], "one undo step");
    Ok(())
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
fn a_server_that_crashes_five_times_in_three_minutes_stays_stopped() {
    let crash = handler(|m, _| (method(m) == "textDocument/hover").then_some(false));
    let mut h = H::new(&[("a.rs", "x\n")], crash);
    let id = h.open("a.rs");
    for crash in 1..=6 {
        let hover = h.call("language/hover", json!({"bufferId": id}));
        assert_eq!(hover["text"], "");
        if crash <= 5 {
            h.received("initialize", crash + 1);
            h.received("textDocument/didOpen", crash + 1);
        }
    }
    let status = h.note("language/status", |p| p["servers"][0]["state"] == "crashed");
    assert!(status["servers"][0]["message"].as_str().unwrap().contains("Restart Language Server"));
    assert_eq!(h.spawns.load(Ordering::SeqCst), 6);
    h.call("language/restart", json!({"bufferId": id}));
    h.received("initialize", 7);
    h.note("language/status", |p| p["servers"][0]["state"] == "running");
}

#[test]
fn files_outside_the_workspace_go_to_the_running_server() {
    let outside = tempfile::tempdir().unwrap();
    let o = outside.path().canonicalize().unwrap();
    for (name, text) in
        [("lib/x.rs", "x\n"), ("other/y.rs", "y\n"), ("proj/Cargo.toml", ""), ("proj/src/z.rs", "z\n"), ("proj/src/w.rs", "w\n")]
    {
        std::fs::create_dir_all(o.join(name).parent().unwrap()).unwrap();
        std::fs::write(o.join(name), text).unwrap();
    }
    let settings = r#"{"vstui.languageServers": {"rust": {"command": ["rust-analyzer"], "rootMarkers": ["Cargo.toml"]}}}"#;
    let mut h = H::with(&[("a.rs", "a\n")], Some(settings), handler(|_, _| None), &[]);
    h.open("a.rs");
    for name in ["lib/x.rs", "other/y.rs"] {
        h.call("buffer/open", json!({"path": o.join(name), "width": 40, "height": 10}));
    }
    h.received("textDocument/didOpen", 3);
    assert_eq!(h.spawns.load(Ordering::SeqCst), 1, "no project root: the workspace's server serves them");
    // A root marker finds a project: it gets a server of its own, once.
    h.call("buffer/open", json!({"path": o.join("proj/src/z.rs"), "width": 40, "height": 10}));
    h.call("buffer/open", json!({"path": o.join("proj/src/w.rs"), "width": 40, "height": 10}));
    h.received("textDocument/didOpen", 5);
    assert_eq!(h.spawns.load(Ordering::SeqCst), 2);
    assert_eq!(h.received("initialize", 2)["params"]["rootUri"], uri::from_path(&o.join("proj")));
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
        json!([{"name": "A", "kind": 23, "depth": 0, "line": 0, "start": 7, "end": 8, "startLine": 0, "endLine": 0},
            {"name": "b", "kind": 6, "depth": 1, "line": 1, "start": 3, "end": 4, "startLine": 1, "endLine": 1}])
    );
}

#[test]
fn symbol_names_lose_control_characters_and_lines_stay_in_the_text() {
    let symbols = handler(|m, out| {
        (method(m) == "textDocument/documentSymbol").then(|| {
            let whole = json!({"start": {"line": 0, "character": 0}, "end": {"line": 500, "character": 0}});
            out.push(reply(m, json!([{"name": "a\u{1b}[2Jb\n", "kind": 12, "range": whole, "selectionRange": range(0, 3, 4)}])));
            true
        })
    });
    let mut h = H::new(&[("a.rs", "fn a() {\n}\n")], symbols);
    let id = h.open("a.rs");
    let got = h.call("language/symbols", json!({"bufferId": id}));
    assert_eq!(got["symbols"][0]["name"], "a [2Jb ");
    assert_eq!(got["symbols"][0]["endLine"], 2, "the last line of the text");
}

#[test]
fn folding_ranges_of_the_server_are_clamped() {
    let ranges = handler(|m, out| {
        (method(m) == "textDocument/foldingRange").then(|| {
            let list = json!([
                {"startLine": 0, "endLine": 2, "kind": "region"},
                {"startLine": 1, "endLine": 99},
                {"startLine": 2, "endLine": 1},
                {"startLine": 3, "endLine": 3, "kind": "other"},
            ]);
            out.push(reply(m, list));
            true
        })
    });
    let mut h = H::new(&[("a.rs", "fn a() {\n    b();\n}\nfn c() {}\n")], ranges);
    let id = h.open("a.rs");
    let got = h.call("language/foldingRanges", json!({"bufferId": id}));
    assert_eq!(got["ranges"], json!([{"startLine": 0, "endLine": 2, "kind": "region"}, {"startLine": 1, "endLine": 4}]));
    let asked = h.received("initialize", 1);
    let capability = &asked["params"]["capabilities"]["textDocument"]["foldingRange"];
    assert_eq!(capability["lineFoldingOnly"], true);
}

#[test]
fn folding_ranges_are_none_without_a_provider_or_a_result() {
    let mut h = H::new(&[("a.rs", "fn a() {}\n")], handler(|_, _| None));
    let id = h.open("a.rs");
    assert_eq!(h.call("language/foldingRanges", json!({"bufferId": id})), json!({"ranges": null}));
}

#[test]
fn folding_range_requests_give_way_to_newer_ones_of_their_document_and_have_a_time_limit() {
    // The fake answers for b.rs at once and never for a.rs.
    let ranges = handler(|m, out| {
        (method(m) == "textDocument/foldingRange").then(|| {
            if m["params"]["textDocument"]["uri"].as_str().unwrap().ends_with("b.rs") {
                out.push(reply(m, json!([{"startLine": 0, "endLine": 1}])));
            }
            true
        })
    });
    let mut h = H::new(&[("a.rs", "fn a() {\n    x\n}\n"), ("b.rs", "fn b() {\n    y\n}\n")], ranges);
    let a = h.open("a.rs");
    let b = h.open("b.rs");
    h.received("textDocument/didOpen", 2);
    let first = h.send("language/foldingRanges", json!({"bufferId": a}));
    let other = h.send("language/foldingRanges", json!({"bufferId": b}));
    let started = Instant::now();
    let second = h.send("language/foldingRanges", json!({"bufferId": a}));
    // The older request of a.rs is answered at once and cancelled; b.rs's is not.
    assert_eq!(h.reply(first), json!({"ranges": null}));
    let asked = h.received("textDocument/foldingRange", 1)["id"].clone();
    assert_eq!(h.received("$/cancelRequest", 1)["params"]["id"], asked);
    assert_eq!(h.reply(other)["ranges"], json!([{"startLine": 0, "endLine": 1}]));
    // The newer one does not wait for ever, and nothing is told: nobody waits on it.
    assert_eq!(h.reply(second), json!({"ranges": null}));
    assert!(started.elapsed() < ANSWER_LIMIT + SLACK, "it waited {:?}", started.elapsed());
    assert!(!h.lines.iter().any(|l| l["method"] == "language/message"), "{:#?}", h.lines);
    // While the server starts, a request waits only so long, and quietly too.
    let mut h = H::with(&[("a.rs", "x\n")], None, never("initialize"), &[]);
    let id = h.open("a.rs");
    let started = Instant::now();
    let older = h.send("language/foldingRanges", json!({"bufferId": id}));
    let newer = h.send("language/foldingRanges", json!({"bufferId": id}));
    // A newer request of the document answers the older waiting one at once.
    assert!(h.lines.iter().any(|l| l["id"] == older && l["result"] == json!({"ranges": null})), "{:#?}", h.lines);
    assert_eq!(h.reply(newer), json!({"ranges": null}));
    assert!(started.elapsed() < ANSWER_LIMIT + SLACK, "it waited {:?}", started.elapsed());
    assert!(!h.lines.iter().any(|l| l["method"] == "language/message"), "{:#?}", h.lines);
}

#[test]
fn watched_files_are_filtered_by_the_registered_watchers() {
    let watch = handler(|m, out| match method(m) {
        "textDocument/didOpen" => {
            let uri = m["params"]["textDocument"]["uri"].as_str().unwrap();
            let base = uri.trim_end_matches("/src/a.rs");
            let watchers = json!([{"globPattern": "**/*.rs"}, {"globPattern": {"baseUri": base, "pattern": "Cargo.toml"}, "kind": 2}]);
            let registration = json!({"id": "w", "method": "workspace/didChangeWatchedFiles", "registerOptions": {"watchers": watchers}});
            out.push(
                json!({"jsonrpc": "2.0", "id": 99, "method": "client/registerCapability", "params": {"registrations": [registration]}}),
            );
            Some(true)
        }
        "textDocument/hover" => {
            let gone = json!({"unregisterations": [{"id": "w", "method": "workspace/didChangeWatchedFiles"}]});
            out.push(json!({"jsonrpc": "2.0", "id": 100, "method": "client/unregisterCapability", "params": gone}));
            out.push(reply(m, Value::Null));
            Some(true)
        }
        _ => None,
    });
    let mut h = H::new(&[("src/a.rs", "x\n"), ("Cargo.toml", "[package]\n"), ("target/x.o", "")], watch);
    let id = h.open("src/a.rs");
    // Nothing is registered yet: nothing is sent.
    h.event(Event::FsChanged(vec![h.root.join("src/a.rs")]));
    h.received("textDocument/didOpen", 1);
    h.answer(json!(99));
    h.event(Event::FsChanged(vec![h.root.join("target/x.o")]));
    // File times can lag the clock by a few milliseconds.
    std::thread::sleep(Duration::from_millis(30));
    std::fs::write(h.root.join("src/a.rs"), "changed\n").unwrap();
    std::fs::write(h.root.join("src/new.rs"), "").unwrap();
    let created = if std::fs::metadata(h.root.join("src/new.rs")).unwrap().created().is_ok() { 1 } else { 2 };
    let paths = ["src/a.rs", "src/new.rs", "src/gone.rs", "target/x.o"].map(|p| h.root.join(p)).to_vec();
    h.event(Event::FsChanged(paths));
    let changes = h.received("workspace/didChangeWatchedFiles", 1)["params"]["changes"].clone();
    let root = h.root.clone();
    let change = |p: &str, t: u32| json!({"uri": uri::from_path(&root.join(p)), "type": t});
    assert_eq!(changes, json!([change("src/a.rs", 2), change("src/new.rs", created), change("src/gone.rs", 3)]));
    // Cargo.toml is watched for changes only.
    h.event(Event::FsChanged(vec![h.root.join("Cargo.toml")]));
    assert_eq!(h.received("workspace/didChangeWatchedFiles", 2)["params"]["changes"], json!([change("Cargo.toml", 2)]));
    std::fs::remove_file(h.root.join("Cargo.toml")).unwrap();
    h.event(Event::FsChanged(vec![h.root.join("Cargo.toml")]));
    // After the server takes its registration back, nothing is sent.
    h.call("language/hover", json!({"bufferId": id}));
    h.answer(json!(100));
    h.event(Event::FsChanged(vec![h.root.join("src/a.rs")]));
    h.call("language/hover", json!({"bufferId": id}));
    assert_eq!(h.count("workspace/didChangeWatchedFiles"), 2);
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

/// A handler that never answers `method`.
fn never(name: &'static str) -> Handler {
    handler(move |m, _| (method(m) == name).then_some(true))
}

#[test]
fn a_save_does_not_wait_long_for_a_server_that_never_starts() {
    let settings = r#"{"editor.formatOnSave": true}"#;
    let mut h = H::with(&[("a.rs", "xx\n")], Some(settings), never("initialize"), &[]);
    let id = h.open("a.rs");
    h.command(id, json!({"type": "insert", "text": "y"}));
    let started = Instant::now();
    let saved = h.call("buffer/save", json!({"bufferId": id}));
    assert!(started.elapsed() < ANSWER_LIMIT + SLACK, "it waited {:?}", started.elapsed());
    assert_eq!(saved["dirty"], false);
    assert_eq!(std::fs::read_to_string(h.root.join("a.rs")).unwrap(), "yxx\n");
    h.note("language/message", |p| p["text"].as_str().unwrap().contains("did not answer in time"));
}

#[test]
fn formatting_does_not_wait_long_for_a_server_that_never_answers() {
    let mut h = H::new(&[("a.rs", "fn  f() {}\n")], never("textDocument/formatting"));
    let id = h.open("a.rs");
    h.received("textDocument/didOpen", 1);
    let started = Instant::now();
    let state = h.call("language/format", json!({"bufferId": id}));
    assert!(started.elapsed() < ANSWER_LIMIT + SLACK, "it waited {:?}", started.elapsed());
    assert_eq!(texts(&state)[0], "fn  f() {}");
    h.note("language/message", |p| p["text"].as_str().unwrap().contains("did not answer in time"));
    let cancel = h.received("$/cancelRequest", 1);
    let format = h.received("textDocument/formatting", 1);
    assert_eq!(cancel["params"]["id"], format["id"]);
    // A rename and the symbols do not wait long either.
    let mut h = H::new(&[("a.rs", "fn f() {}\n")], never("textDocument/documentSymbol"));
    let id = h.open("a.rs");
    h.received("textDocument/didOpen", 1);
    assert_eq!(h.call("language/symbols", json!({"bufferId": id}))["symbols"], json!([]));
}

#[test]
fn an_edit_made_while_formatting_drops_the_formatting() {
    let format = handler(|m, out| {
        (method(m) == "textDocument/formatting").then(|| {
            out.push(reply(m, json!([{"range": range(0, 0, 1), "newText": "Z"}])));
            true
        })
    });
    let mut h = H::new(&[("a.rs", "abc\n")], format);
    let id = h.open("a.rs");
    h.received("textDocument/didOpen", 1);
    let format = h.send("language/format", json!({"bufferId": id}));
    // The person types before the server's answer is read.
    h.send("buffer/command", json!({"bufferId": id, "command": {"type": "insert", "text": "q"}}));
    let state = h.reply(format);
    assert_eq!(texts(&state)[0], "qabc");
    h.note("language/message", |p| p["text"].as_str().unwrap().contains("changed"));
}

#[test]
fn an_edit_made_while_renaming_drops_the_rename() {
    let rename = handler(|m, out| match method(m) {
        "textDocument/prepareRename" => {
            out.push(reply(m, json!({"range": range(0, 0, 3), "placeholder": "abc"})));
            Some(true)
        }
        "textDocument/rename" => {
            let uri = m["params"]["textDocument"]["uri"].clone();
            out.push(reply(m, json!({"changes": {uri.as_str().unwrap(): [{"range": range(0, 0, 3), "newText": "xyz"}]}})));
            Some(true)
        }
        _ => None,
    });
    let mut h = H::new(&[("a.rs", "abc\n")], rename);
    let id = h.open("a.rs");
    h.received("textDocument/didOpen", 1);
    let renamed = h.send("language/rename", json!({"bufferId": id, "newName": "xyz"}));
    h.send("buffer/command", json!({"bufferId": id, "command": {"type": "insert", "text": "q"}}));
    let result = h.reply(renamed);
    assert_eq!(result["buffers"], json!([]));
    assert!(result["errors"][0].as_str().unwrap().contains("changed"));
}

const TRUST_ON: &str = r#"{"security.workspace.trust.enabled": true}"#;
const OUTSIDE: &str = "Restricted Mode: language features are off for files outside trusted folders.";

#[test]
fn no_server_starts_before_the_folder_is_trusted() {
    let mut h = H::with(&[("a.rs", "a\n"), ("b.rs", "b\n")], Some(TRUST_ON), handler(|_, _| None), &[]);
    let id = h.open("a.rs");
    let required = h.note("workspace/trustRequired", |_| true);
    assert_eq!((required["enabled"].as_bool(), required["trusted"].as_bool()), (Some(true), Some(false)));
    let status = h.note("language/status", |p| p["servers"][0]["state"] == "stopped");
    assert!(status["servers"][0]["message"].as_str().unwrap().contains("Restricted Mode"));
    assert_eq!(h.call("workspace/trust", json!({}))["trusted"], false);
    // Requests get empty answers at once, and a save does not wait.
    assert_eq!(h.call("language/hover", json!({"bufferId": id}))["text"], "");
    assert_eq!(h.call("buffer/save", json!({"bufferId": id}))["dirty"], false);
    h.open("b.rs");
    let asked = h.lines.iter().filter(|l| l["method"] == "workspace/trustRequired").count();
    assert_eq!(asked, 1, "the UI is asked once");
    assert_eq!(h.spawns.load(Ordering::SeqCst), 0);
    // Trusting the folder starts the server with both documents.
    assert_eq!(h.call("workspace/setTrust", json!({"trusted": true}))["trusted"], true);
    h.note("workspace/trustChanged", |p| p["trusted"] == true);
    h.received("textDocument/didOpen", 2);
    assert_eq!(h.spawns.load(Ordering::SeqCst), 1);
    let listed = std::fs::read_to_string(h._config.path().join("trusted-folders.json")).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&listed).unwrap()["folders"], json!([h.root]));
    // Taking the trust away stops the server.
    assert_eq!(h.call("workspace/setTrust", json!({"trusted": false}))["trusted"], false);
    h.received("exit", 1);
    h.note("language/status", |p| p["servers"][0]["state"] == "stopped" && p["servers"][0]["message"].as_str().is_some());
    let listed = std::fs::read_to_string(h._config.path().join("trusted-folders.json")).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&listed).unwrap()["folders"], json!([]));
    // A restart does not start it while the folder is not trusted.
    h.call("language/restart", json!({"bufferId": id}));
    assert_eq!(h.spawns.load(Ordering::SeqCst), 1);
}

#[test]
fn trust_is_kept_covers_subfolders_and_can_be_turned_off() {
    let config = tempfile::tempdir().unwrap();
    let parent = tempfile::tempdir().unwrap();
    let work = parent.path().join("project");
    std::fs::create_dir_all(&work).unwrap();
    let trust = |config: &Path| {
        let mut server = Server::new(work.clone()).with_config_dir(config.to_path_buf());
        server.initialize(InitializeParams { root: None }).unwrap();
        server.trust_state()
    };
    std::fs::write(config.path().join("settings.json"), TRUST_ON).unwrap();
    assert!(!trust(config.path()).trusted);
    let listed = json!({"folders": [parent.path().canonicalize().unwrap()]});
    std::fs::write(config.path().join("trusted-folders.json"), listed.to_string()).unwrap();
    let state = trust(config.path());
    assert!(state.trusted, "a trusted parent trusts the workspace");
    assert_eq!(PathBuf::from(state.folder), work.canonicalize().unwrap());
    let parent_entry = parent.path().canonicalize().unwrap().display().to_string();
    assert_eq!(state.trusted_by.as_deref(), Some(parent_entry.as_str()));
    // Stopping the trust of the workspace keeps the parent's: the parent
    // goes only when named.
    let mut server = Server::new(work.clone()).with_config_dir(config.path().to_path_buf());
    server.initialize(InitializeParams { root: None }).unwrap();
    assert!(server.set_trust(false, None).unwrap().trusted);
    assert!(server.set_trust(false, Some("/elsewhere".into())).is_err(), "only a folder above the workspace");
    let state = server.set_trust(false, Some(parent_entry.clone())).unwrap();
    assert!(!state.trusted && state.trusted_by.is_none());
    std::fs::remove_file(config.path().join("trusted-folders.json")).unwrap();
    let mut server = Server::new(work.clone()).with_config_dir(config.path().to_path_buf());
    server.initialize(InitializeParams { root: None }).unwrap();
    assert!(server.set_trust(true, None).unwrap().trusted);
    assert!(trust(config.path()).trusted, "the choice is kept for the next session");
    std::fs::write(config.path().join("settings.json"), r#"{"security.workspace.trust.enabled": false}"#).unwrap();
    let other = tempfile::tempdir().unwrap();
    let mut server = Server::new(other.path().to_path_buf()).with_config_dir(config.path().to_path_buf());
    server.initialize(InitializeParams { root: None }).unwrap();
    let state = server.trust_state();
    assert_eq!((state.enabled, state.trusted), (false, true), "with the setting off every folder is trusted");
}

#[test]
fn a_file_outside_the_trusted_folders_starts_no_server() {
    let outside = tempfile::tempdir().unwrap();
    let o = outside.path().canonicalize().unwrap();
    for (name, text) in [("x.rs", "x\n"), ("proj/Cargo.toml", ""), ("proj/src/z.rs", "z\n")] {
        std::fs::create_dir_all(o.join(name).parent().unwrap()).unwrap();
        std::fs::write(o.join(name), text).unwrap();
    }
    let settings = r#"{"security.workspace.trust.enabled": true,
        "vstui.languageServers": {"rust": {"command": ["rust-analyzer"], "rootMarkers": ["Cargo.toml"]}}}"#;
    let mut h = H::with(&[("a.rs", "a\n")], Some(settings), handler(|_, _| None), &[]);
    assert_eq!(h.call("workspace/setTrust", json!({"trusted": true}))["trusted"], true);
    // No server runs yet: a file outside does not start one, nor does a
    // project its root marker finds there.
    h.call("buffer/open", json!({"path": o.join("x.rs"), "width": 40, "height": 10}));
    h.call("buffer/open", json!({"path": o.join("proj/src/z.rs"), "width": 40, "height": 10}));
    let outside_only = |p: &Value| {
        let servers = p["servers"].as_array().unwrap();
        servers.len() == 2 && servers.iter().all(|s| s["state"] == "stopped" && s["message"] == OUTSIDE)
    };
    h.note("language/status", outside_only);
    assert_eq!(h.spawns.load(Ordering::SeqCst), 0);
    assert!(!h.lines.iter().any(|l| l["method"] == "workspace/trustRequired"), "no question: trusting the workspace does not help");
    // Trusting the project's folder (here, by another window) starts its server.
    let listed = json!({"folders": [h.root, o.join("proj")]});
    std::fs::write(h._config.path().join("trusted-folders.json"), listed.to_string()).unwrap();
    h.call("workspace/trust", json!({}));
    assert_eq!(h.received("initialize", 1)["params"]["rootUri"], uri::from_path(&o.join("proj")));
    assert_eq!(h.spawns.load(Ordering::SeqCst), 1);
}

#[test]
fn buffers_without_a_file_keep_no_language_when_associations_change() {
    let mut h = H::new(&[("a.txt", "a\n")], handler(|_, _| None));
    let params = json!({"name": "notes.rs", "text": "x\n", "language": null, "readOnly": false, "width": 40, "height": 10});
    let id = h.call("buffer/openVirtual", params)["bufferId"].clone();
    let associations = json!({"scope": "workspace", "key": "files.associations", "value": {"*.md": "markdown"}});
    assert_eq!(h.call("settings/update", associations)["error"], Value::Null);
    assert_eq!(h.call("buffer/text", json!({"bufferId": id, "includeText": false}))["languageId"], Value::Null);
    assert_eq!(h.spawns.load(Ordering::SeqCst), 0);
}

#[test]
fn a_restart_does_not_wait_for_the_old_server_to_stop() {
    let mut h = H::new(&[("a.rs", "x\n")], handler(|_, _| None));
    let id = h.open("a.rs");
    h.received("textDocument/didOpen", 1);
    // Longer than `SLACK`: a restart that waited for the old server fails.
    *h.stop_delay.lock().unwrap() = Duration::from_secs(3);
    let started = Instant::now();
    h.call("language/restart", json!({"bufferId": id}));
    assert!(started.elapsed() < SLACK, "it waited {:?}", started.elapsed());
    h.received("initialize", 2);
}

#[test]
fn positions_for_extensions_count_utf16_units() {
    let mut h = H::new(&[("a.rs", "é😀 ab_c x\n")], handler(|_, _| None));
    let id = h.open("a.rs");
    h.select(id, 0, 7);
    let at = h.call("language/position", json!({"bufferId": id}));
    assert_eq!(at, json!({"position": {"line": 0, "character": 8}, "prefix": "ab_c"}));
    // The cell under the mouse: 😀 takes two cells.
    let at = h.call("language/position", json!({"bufferId": id, "at": {"row": 0, "col": 4}}));
    assert_eq!(at["position"], json!({"line": 0, "character": 4}));
    assert_eq!(h.call("language/position", json!({"bufferId": id, "at": {"row": 0, "col": 30}}))["position"], Value::Null);
}

#[test]
fn locations_from_extensions_get_chars_and_previews() {
    let mut h = H::new(&[("a.rs", "x\n"), ("b.rs", "  😀 target\n")], handler(|_, _| None));
    h.open("a.rs");
    let range = json!({"start": {"line": 0, "character": 5}, "end": {"line": 0, "character": 11}});
    let result = h.call("language/describeLocations", json!({"locations": [{"uri": h.uri("b.rs"), "range": range}]}));
    let b = h.root.join("b.rs").display().to_string();
    assert_eq!(result["locations"], json!([{"path": b, "line": 0, "start": 4, "end": 10, "preview": "😀 target"}]));
}

#[test]
fn extension_diagnostics_show_with_the_servers() {
    let mut h = H::new(&[("a.rs", "let 😀 = bad;\n")], handler(|_, _| None));
    let id = h.open("a.rs");
    let path = h.root.join("a.rs").display().to_string();
    let range = json!({"start": {"line": 0, "character": 9}, "end": {"line": 0, "character": 12}});
    let diagnostic = json!({"range": range, "severity": 1, "message": "bad word", "source": "lint"});
    let params = json!({"source": "test.lint:words", "path": path, "diagnostics": [diagnostic]});
    assert_eq!(h.call("language/setDiagnostics", params), json!({}));
    let note = h.note("language/diagnostics", |p| p["problems"].as_array().is_some_and(|p| !p.is_empty()));
    let problem = &note["problems"][0];
    assert_eq!((problem["line"].as_u64(), problem["column"].as_u64(), problem["endColumn"].as_u64()), (Some(0), Some(8), Some(11)));
    assert_eq!(
        (problem["severity"].as_str(), problem["message"].as_str(), problem["source"].as_str()),
        (Some("warning"), Some("bad word"), Some("lint"))
    );
    let marks = &note["buffers"][0]["frame"]["lines"][0]["marks"];
    // Marks count screen cells: 😀 takes two.
    assert_eq!(marks, &json!([{"start": 9, "end": 12, "severity": "warning"}]));
    assert_eq!(note["buffers"][0]["bufferId"], id);
    // An empty list takes them away.
    h.call("language/setDiagnostics", json!({"source": "test.lint:words", "path": path, "diagnostics": []}));
    h.note("language/diagnostics", |p| p["problems"] == json!([]));
}

#[test]
fn an_extension_snippet_takes_the_place_of_the_word_before_the_cursor() {
    let mut h = H::new(&[("a.txt", "x lo\n")], handler(|_, _| None));
    let id = h.open("a.txt");
    h.select(id, 0, 4);
    let state = h.call("language/insertCompletion", json!({"bufferId": id, "text": "log(${1:msg}, $0)", "snippet": true}));
    assert_eq!(h.call("buffer/text", json!({"bufferId": id, "includeText": true}))["text"], "x log(msg, )\n");
    // Snippet mode: the placeholder is selected, the cursor after it.
    assert_eq!((state["cursorLine"].as_u64(), state["cursorCol"].as_u64()), (Some(1), Some(10)));
    assert_eq!(state["snippet"]["stop"], 0);
    // Plain text goes in as it is; the cursor ends after it.
    h.select(id, 0, 1);
    let state = h.call("language/insertCompletion", json!({"bufferId": id, "text": "y$0", "snippet": false}));
    assert_eq!(h.call("buffer/text", json!({"bufferId": id, "includeText": true}))["text"], "y$0 log(msg, )\n");
    assert_eq!(state["cursorCol"].as_u64(), Some(4));
}

#[test]
fn clipboard_goes_into_language_server_and_extension_snippets() {
    let complete = handler(|m, out| {
        (method(m) == "textDocument/completion").then(|| {
            out.push(reply(m, json!([{"label": "paste", "insertTextFormat": 2, "insertText": "p(${CLIPBOARD})$0"}])));
            true
        })
    });
    let mut h = H::new(&[("a.rs", "fn f() { pa }\n")], complete);
    let id = h.open("a.rs");
    h.select(id, 0, 11);
    let list = h.call("language/completion", json!({"bufferId": id}));
    h.call("language/completionApply", json!({"bufferId": id, "resultId": list["resultId"], "index": 0, "clipboard": "copied"}));
    assert_eq!(h.call("buffer/text", json!({"bufferId": id, "includeText": true}))["text"], "fn f() { p(copied) }\n");
    h.select(id, 0, 0);
    h.call("language/insertCompletion", json!({"bufferId": id, "text": "[$CLIPBOARD]", "snippet": true, "clipboard": "c2"}));
    assert_eq!(h.call("buffer/text", json!({"bufferId": id, "includeText": true}))["text"], "[c2]fn f() { p(copied) }\n");
}
