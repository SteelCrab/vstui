//! The debug client against an in-process fake adapter over pipes,
//! through the whole `Server`: requests in, replies and notifications out.

use std::io::{self, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tempfile::TempDir;
use vstui_protocol::{DebugRunState, DebugState};

use super::transport::{Adapter, Spawner, Transport, read_loop};
use crate::language::{read_message, write_message};
use crate::{Event, Server, step};

/// Answers one message; pushes what the fake sends back. `false` makes the
/// fake exit, as a crash.
type Handler = Arc<dyn Fn(&Value, &mut Vec<Value>) -> bool + Send + Sync>;

struct FakeSpawner {
    handler: Handler,
    received: Arc<Mutex<Vec<Value>>>,
    started: Arc<Mutex<Vec<Adapter>>>,
    missing: Vec<String>,
}

impl Spawner for FakeSpawner {
    fn find(&self, program: &str) -> Option<PathBuf> {
        (!self.missing.iter().any(|m| m == program)).then(|| PathBuf::from(program))
    }

    fn start(&self, adapter: &Adapter, _cwd: &Path, session: u32, events: Sender<Event>) -> io::Result<Box<dyn Transport>> {
        self.started.lock().unwrap().push(adapter.clone());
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
        std::thread::spawn(move || read_loop(client_read, session, &events));
        Ok(Box::new(Writer(Some(client_write))))
    }
}

struct Writer<W>(Option<W>);

impl<W: Write + Send> Transport for Writer<W> {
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

fn command(message: &Value) -> &str {
    message.get("command").and_then(Value::as_str).unwrap_or("")
}

fn response(request: &Value, body: Value) -> Value {
    json!({"seq": 0, "type": "response", "request_seq": request["seq"], "success": true, "command": request["command"], "body": body})
}

fn failure(request: &Value, message: &str) -> Value {
    json!({"seq": 0, "type": "response", "request_seq": request["seq"], "success": false, "command": request["command"], "message": message})
}

fn event(name: &str, body: Value) -> Value {
    json!({"seq": 0, "type": "event", "event": name, "body": body})
}

/// An adapter for a program that stops on entry at line 3 of `main.c`.
fn standard(message: &Value, out: &mut Vec<Value>) -> bool {
    let args = &message["arguments"];
    match command(message) {
        "initialize" => out.push(response(message, json!({"supportsConfigurationDoneRequest": true, "supportsSetVariable": true}))),
        "launch" | "attach" => {
            out.push(response(message, json!({})));
            out.push(event("initialized", json!({})));
        }
        "setBreakpoints" => {
            let lines = args["breakpoints"].as_array().unwrap().iter().map(|b| b["line"].as_u64().unwrap());
            let bps: Vec<Value> = lines.enumerate().map(|(i, l)| json!({"id": 100 + i, "verified": true, "line": l})).collect();
            out.push(response(message, json!({"breakpoints": bps})));
        }
        "configurationDone" => {
            out.push(response(message, json!({})));
            out.push(event("stopped", json!({"reason": "entry", "threadId": 1})));
        }
        "threads" => out.push(response(message, json!({"threads": [{"id": 1, "name": "main"}, {"id": 2, "name": "worker"}]}))),
        "stackTrace" => out.push(response(
            message,
            json!({"stackFrames": [
                {"id": 10, "name": "main", "source": {"path": "/src/main.c"}, "line": 3, "column": 5},
                {"id": 11, "name": "start", "line": 0, "column": 0},
            ]}),
        )),
        "scopes" => {
            let frame = args["frameId"].as_i64().unwrap();
            out.push(response(
                message,
                json!({"scopes": [
                    {"name": "Locals", "variablesReference": frame * 10, "expensive": false},
                    {"name": "Registers", "variablesReference": 999, "expensive": true},
                ]}),
            ))
        }
        "variables" => {
            let reference = args["variablesReference"].as_i64().unwrap();
            let vars = match reference {
                100 => {
                    json!([{"name": "x", "value": "1", "type": "int", "variablesReference": 0}, {"name": "p", "value": "{...}", "variablesReference": 500}])
                }
                110 => json!([{"name": "argc", "value": "2", "variablesReference": 0}]),
                500 => json!([{"name": "y", "value": "2", "variablesReference": 0, "evaluateName": "p.y"}]),
                _ => json!([]),
            };
            out.push(response(message, json!({"variables": vars})));
        }
        "evaluate" => {
            let expression = args["expression"].as_str().unwrap();
            if expression == "bad" {
                out.push(failure(message, "no such name"));
            } else {
                out.push(response(message, json!({"result": format!("={expression}"), "type": "int", "variablesReference": 0})));
            }
        }
        "setVariable" => out.push(response(message, json!({"value": args["value"], "type": "int", "variablesReference": 0}))),
        "disconnect" => {
            out.push(response(message, json!({})));
            return false;
        }
        _ => out.push(response(message, json!({}))),
    }
    true
}

fn handler(f: impl Fn(&Value, &mut Vec<Value>) -> Option<bool> + Send + Sync + 'static) -> Handler {
    Arc::new(move |message, out| f(message, out).unwrap_or_else(|| standard(message, out)))
}

/// How long a test waits for what it expects: long enough for a slow,
/// loaded CI machine; a test that passes does not wait it out.
const WAIT: Duration = Duration::from_secs(30);

const LAUNCH: &str = r#"{
  "version": "0.2.0",
  "configurations": [
    {"type": "fake", "request": "launch", "name": "Run", "program": "${workspaceFolder}/prog", "args": ["${input:args}"]},
    {"type": "fake", "request": "attach", "name": "Attach", "port": 1},
    {"type": "nothing", "request": "launch", "name": "No adapter"},
  ],
  "inputs": [{"id": "args", "type": "promptString", "description": "Arguments"}],
}"#;

struct Harness {
    dir: TempDir,
    server: Server,
    rx: Receiver<Event>,
    out: Vec<Value>,
    next_id: u64,
    received: Arc<Mutex<Vec<Value>>>,
    started: Arc<Mutex<Vec<Adapter>>>,
}

fn user_settings(dir: &Path) {
    let settings =
        json!({"vstui.debugAdapters": {"fake": {"command": ["fake-adapter", "--stdio"]}, "nothing": {"command": ["not-there"]}}});
    std::fs::write(dir.join("settings.json"), settings.to_string()).unwrap();
}

fn harness_in(dir: TempDir, config: &Path, handler: Handler) -> Harness {
    let received = Arc::new(Mutex::new(Vec::new()));
    let started = Arc::new(Mutex::new(Vec::new()));
    let spawner =
        FakeSpawner { handler, received: Arc::clone(&received), started: Arc::clone(&started), missing: vec!["not-there".into()] };
    harness_with(dir, config, Box::new(spawner), received, started)
}

/// A harness with another spawner, such as real processes.
fn harness_with(
    dir: TempDir,
    config: &Path,
    spawner: Box<dyn Spawner>,
    received: Arc<Mutex<Vec<Value>>>,
    started: Arc<Mutex<Vec<Adapter>>>,
) -> Harness {
    let (tx, rx) = std::sync::mpsc::channel();
    let server = Server::new(dir.path().to_path_buf()).with_config_dir(config.to_path_buf()).with_debug(spawner, tx);
    let mut h = Harness { dir, server, rx, out: Vec::new(), next_id: 0, received, started };
    h.request("initialize", json!({}));
    h.request("workspace/setTrust", json!({"trusted": true}));
    h
}

fn harness(handler: Handler) -> (Harness, TempDir) {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join(".vscode")).unwrap();
    std::fs::write(dir.path().join(".vscode/launch.json"), LAUNCH).unwrap();
    let config = tempfile::tempdir().unwrap();
    user_settings(config.path());
    (harness_in(dir, config.path(), handler), config)
}

impl Harness {
    fn root(&self) -> PathBuf {
        self.dir.path().canonicalize().unwrap()
    }

    fn write_lines(&mut self, event: Event) {
        let mut bytes = Vec::new();
        step(&mut self.server, event, &mut bytes).unwrap();
        for line in String::from_utf8(bytes).unwrap().lines() {
            self.out.push(serde_json::from_str(line).unwrap());
        }
    }

    /// Sends a request; returns its reply's `result`, or `error`'s message
    /// as `Err`, waiting for a reply that comes later.
    fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.next_id += 1;
        let id = self.next_id;
        let line = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}).to_string();
        self.write_lines(Event::Request(line));
        let reply = self.pump_until(|out| out.iter().any(|m| m["id"] == json!(id)), &format!("the reply to {method}"));
        let reply = reply.iter().find(|m| m["id"] == json!(id)).unwrap().clone();
        match reply.get("error") {
            Some(error) => Err(error["message"].as_str().unwrap().to_string()),
            None => Ok(reply["result"].clone()),
        }
    }

    fn request(&mut self, method: &str, params: Value) -> Value {
        self.call(method, params).unwrap_or_else(|e| panic!("{method} failed: {e}"))
    }

    /// Handles events until `done` holds for everything written so far.
    fn pump_until(&mut self, done: impl Fn(&[Value]) -> bool, what: &str) -> Vec<Value> {
        let deadline = Instant::now() + WAIT;
        while !done(&self.out) {
            let left = deadline.saturating_duration_since(Instant::now());
            match self.rx.recv_timeout(left) {
                Ok(event) => self.write_lines(event),
                Err(_) => panic!("never got {what}; sent to the adapter: {:#?}\nwritten: {:#?}", self.sent(), self.out),
            }
        }
        self.out.clone()
    }

    /// The commands the adapter received, in order.
    fn commands(&self) -> Vec<String> {
        self.received.lock().unwrap().iter().filter_map(|m| m.get("command")?.as_str().map(String::from)).collect()
    }

    fn sent(&self) -> Vec<Value> {
        self.received.lock().unwrap().clone()
    }

    /// The arguments of the last `command` the adapter received.
    fn arguments(&self, command: &str) -> Value {
        let sent = self.sent();
        sent.iter().rev().find(|m| m["command"] == json!(command)).map(|m| m["arguments"].clone()).unwrap_or(Value::Null)
    }

    fn wait_for_command(&mut self, command: &str) {
        let deadline = Instant::now() + WAIT;
        while !self.commands().iter().any(|c| c == command) {
            assert!(Instant::now() < deadline, "the adapter never got {command}: {:?}", self.commands());
            if let Ok(event) = self.rx.recv_timeout(Duration::from_millis(20)) {
                self.write_lines(event);
            }
        }
    }

    fn notes(&self, method: &str) -> Vec<Value> {
        self.out.iter().filter(|m| m["method"] == json!(method) && m.get("id").is_none()).map(|m| m["params"].clone()).collect()
    }

    fn state(&self) -> DebugState {
        serde_json::from_value(self.notes("debug/state").last().cloned().expect("a debug/state")).unwrap()
    }

    /// Waits for a `debug/state` that `pred` accepts.
    fn wait_state(&mut self, pred: impl Fn(&DebugState) -> bool, what: &str) -> DebugState {
        let ok = |out: &[Value]| {
            out.iter()
                .filter(|m| m["method"] == json!("debug/state"))
                .any(|m| pred(&serde_json::from_value::<DebugState>(m["params"].clone()).unwrap()))
        };
        self.pump_until(ok, what);
        self.state()
    }

    /// Waits for a state without a session after one with a session.
    fn wait_end(&mut self) -> DebugState {
        let ended = |out: &[Value]| {
            let states = out.iter().filter(|m| m["method"] == json!("debug/state")).map(|m| m["params"]["session"].is_null());
            states.skip_while(|none| *none).any(|none| none)
        };
        self.pump_until(ended, "the end of the session");
        self.state()
    }

    fn start(&mut self, index: u32, name: &str) -> Value {
        self.request("debug/start", json!({"index": index, "name": name, "bufferId": null, "inputs": {"args": "--fast"}}))
    }

    /// Starts "Run" and waits until it stopped at its entry with its
    /// variables.
    fn stopped(&mut self) -> DebugState {
        assert_eq!(self.start(0, "Run"), json!({"kind": "started"}));
        self.wait_state(|s| s.stop >= 1 && s.scopes.first().is_some_and(|s| s.variables.is_some()), "a stop with variables")
    }

    fn outputs(&self) -> Vec<(String, String)> {
        self.notes("debug/output").iter().map(|p| (p["category"].as_str().unwrap().into(), p["output"].as_str().unwrap().into())).collect()
    }
}

fn running(s: &DebugState) -> bool {
    s.session.as_ref().is_some_and(|s| s.state == DebugRunState::Running)
}

#[test]
fn start_sends_initialize_launch_breakpoints_and_configuration_done_in_order() {
    let (mut h, _config) = harness(handler(|_, _| None));
    let file = h.root().join("main.c");
    h.request("debug/setBreakpoint", json!({"path": file, "line": 4, "condition": "i > 2", "hitCondition": "3", "logMessage": null}));
    h.request("debug/setBreakpoint", json!({"path": file, "line": 9, "condition": null, "hitCondition": null, "logMessage": "i={i}"}));
    assert_eq!(h.start(0, "Run"), json!({"kind": "started"}));
    h.wait_for_command("configurationDone");
    assert_eq!(h.commands()[..5], ["initialize", "launch", "setBreakpoints", "setExceptionBreakpoints", "configurationDone"]);
    let init = h.arguments("initialize");
    for (key, value) in [
        ("clientID", json!("vstui")),
        ("adapterID", json!("fake")),
        ("linesStartAt1", json!(true)),
        ("columnsStartAt1", json!(true)),
        ("pathFormat", json!("path")),
        ("supportsVariableType", json!(true)),
        ("supportsRunInTerminalRequest", json!(true)),
    ] {
        assert_eq!(init[key], value, "{key}");
    }
    let launch = h.arguments("launch");
    assert_eq!(launch["program"], json!(format!("{}/prog", h.root().display())));
    assert_eq!(launch["args"], json!(["--fast"]));
    assert_eq!(launch["name"], json!("Run"));
    // The adapter runs outside the workspace: the program runs in it unless told otherwise.
    assert_eq!(launch["cwd"], json!(h.root().display().to_string()));
    let bps = h.arguments("setBreakpoints");
    assert_eq!(bps["source"]["path"], json!(file));
    assert_eq!(bps["breakpoints"], json!([{"line": 4, "condition": "i > 2", "hitCondition": "3"}, {"line": 9, "logMessage": "i={i}"}]));
    assert_eq!(h.arguments("setExceptionBreakpoints"), json!({"filters": []}));
    let started = h.started.lock().unwrap().clone();
    assert_eq!(started[0].program, Some(PathBuf::from("fake-adapter")));
    assert_eq!(started[0].args, ["--stdio"]);
    let state = h.wait_state(|s| s.breakpoints.iter().all(|b| b.verified), "verified breakpoints");
    assert_eq!(state.breakpoints.len(), 2);
}

#[test]
fn a_stop_fetches_threads_the_stack_scopes_variables_and_watches() {
    let (mut h, _config) = harness(handler(|_, _| None));
    h.request("debug/setWatches", json!({"expressions": ["x + 1", "bad"]}));
    let state = h.stopped();
    let session = state.session.clone().unwrap();
    assert_eq!((session.state, session.reason.as_deref(), session.name.as_str()), (DebugRunState::Stopped, Some("entry"), "Run"));
    assert_eq!(state.threads.iter().map(|t| t.name.as_str()).collect::<Vec<_>>(), ["main", "worker"]);
    assert_eq!(state.thread_id, Some(1));
    assert_eq!((state.frames[0].path.as_deref(), state.frames[0].line, state.frames[0].column), (Some("/src/main.c"), 3, 5));
    assert_eq!(state.frames[1].path, None);
    assert_eq!(state.frame_id, Some(10));
    assert_eq!(state.scopes[0].name, "Locals");
    let vars = state.scopes[0].variables.clone().unwrap();
    assert_eq!((vars[0].name.as_str(), vars[0].value.as_str(), vars[0].var_type.as_deref()), ("x", "1", Some("int")));
    assert_eq!(vars[1].reference, 500);
    assert_eq!(state.scopes[1].variables, None, "an expensive scope waits until it opens");
    let state = h.wait_state(|s| s.watches.iter().all(|w| w.value.is_some() || w.error.is_some()), "watch values");
    assert_eq!(state.watches[0].value.as_deref(), Some("=x + 1"));
    assert_eq!(state.watches[1].error.as_deref(), Some("no such name"));
    assert_eq!(h.arguments("evaluate")["context"], json!("watch"));
    assert_eq!(h.arguments("stackTrace")["threadId"], json!(1));
}

#[test]
fn children_values_and_set_variable_are_answered_later() {
    let (mut h, _config) = harness(handler(|_, _| None));
    h.stopped();
    let children = h.request("debug/variables", json!({"reference": 500}));
    assert_eq!(children["variables"][0]["name"], json!("y"));
    assert_eq!(children["variables"][0]["evaluateName"], json!("p.y"));
    let value = h.request("debug/evaluate", json!({"expression": "argc", "context": "repl"}));
    assert_eq!(value["result"], json!("=argc"));
    assert_eq!(h.arguments("evaluate")["frameId"], json!(10));
    assert_eq!(h.arguments("evaluate")["context"], json!("repl"));
    assert_eq!(h.call("debug/evaluate", json!({"expression": "bad", "context": "repl"})), Err("no such name".into()));
    let set = h.request("debug/setVariable", json!({"reference": 100, "name": "x", "value": "7"}));
    assert_eq!(set["value"], json!("7"));
    assert_eq!(h.arguments("setVariable"), json!({"variablesReference": 100, "name": "x", "value": "7"}));
}

#[test]
fn selecting_a_frame_fetches_its_scopes() {
    let (mut h, _config) = harness(handler(|_, _| None));
    h.stopped();
    h.request("debug/selectFrame", json!({"frameId": 11}));
    let state = h.wait_state(
        |s| s.frame_id == Some(11) && s.scopes.first().and_then(|s| s.variables.as_ref()).is_some_and(|v| v[0].name == "argc"),
        "the second frame's variables",
    );
    assert_eq!(state.scopes[0].reference, 110);
}

#[test]
fn continue_step_and_pause_are_sent_for_the_stopped_thread() {
    let (mut h, _config) = harness(handler(|m, out| match command(m) {
        "next" | "stepIn" | "stepOut" => {
            out.push(response(m, json!({})));
            out.push(event("stopped", json!({"reason": "step", "threadId": 1})));
            Some(true)
        }
        "continue" | "pause" => {
            out.push(response(m, json!({})));
            Some(true)
        }
        _ => None,
    }));
    h.stopped();
    for (n, cmd) in ["next", "stepIn", "stepOut"].into_iter().enumerate() {
        h.request("debug/control", json!({"action": cmd}));
        h.wait_for_command(cmd);
        assert_eq!(h.arguments(cmd)["threadId"], json!(1), "{cmd}");
        let stop = n as u32 + 2;
        let state = h.wait_state(|s| s.stop == stop, "the next stop");
        assert_eq!(state.session.unwrap().reason.as_deref(), Some("step"));
    }
    h.request("debug/control", json!({"action": "continue"}));
    h.wait_for_command("continue");
    let state = h.wait_state(running, "running");
    assert!(state.frames.is_empty() && state.scopes.is_empty(), "a running program shows no stack");
    assert_eq!(h.call("debug/control", json!({"action": "next"})), Err("The program is not paused.".into()));
    h.request("debug/control", json!({"action": "pause"}));
    h.wait_for_command("pause");
    assert_eq!(h.arguments("pause")["threadId"], json!(1));
}

#[test]
fn output_events_go_to_the_debug_console() {
    let (mut h, _config) = harness(handler(|m, out| {
        (command(m) == "configurationDone").then(|| {
            out.push(response(m, json!({})));
            out.push(event("output", json!({"category": "stdout", "output": "hello\n"})));
            out.push(event("output", json!({"category": "telemetry", "output": "secret"})));
            out.push(event("output", json!({"category": "stderr", "output": "oops\n"})));
            out.push(event("output", json!({"output": "plain\n"})));
            true
        })
    }));
    h.start(0, "Run");
    h.pump_until(|out| out.iter().filter(|m| m["method"] == json!("debug/output")).count() >= 3, "three outputs");
    let outputs = h.outputs();
    assert_eq!(
        &outputs[..3],
        [("stdout".into(), "hello\n".into()), ("stderr".into(), "oops\n".into()), ("console".into(), "plain\n".into())]
    );
}

#[test]
fn terminated_and_exited_end_the_session_with_the_exit_code() {
    let (mut h, _config) = harness(handler(|m, out| {
        (command(m) == "configurationDone").then(|| {
            out.push(response(m, json!({})));
            out.push(event("exited", json!({"exitCode": 3})));
            out.push(event("terminated", json!({})));
            true
        })
    }));
    h.request("debug/toggleBreakpoint", json!({"path": "/src/main.c", "line": 2}));
    h.start(0, "Run");
    let state = h.wait_end();
    assert!(state.breakpoints.iter().all(|b| !b.verified), "nothing is set without a session");
    assert!(h.commands().contains(&"disconnect".to_string()), "{:?}", h.commands());
    let outputs = h.outputs();
    assert!(outputs.contains(&("important".into(), "Run ended with exit code 3.\n".into())), "{outputs:?}");
}

#[test]
fn breakpoint_events_verify_and_move_breakpoints() {
    let (mut h, _config) = harness(handler(|m, out| {
        (command(m) == "configurationDone").then(|| {
            out.push(response(m, json!({})));
            out.push(event("breakpoint", json!({"reason": "changed", "breakpoint": {"id": 100, "verified": true, "line": 7}})));
            true
        })
    }));
    h.request("debug/toggleBreakpoint", json!({"path": "/src/main.c", "line": 5}));
    h.start(0, "Run");
    let state = h.wait_state(|s| s.breakpoints.first().is_some_and(|b| b.line == 7), "the moved breakpoint");
    assert!(state.breakpoints[0].verified);
}

#[test]
fn a_breakpoint_set_while_debugging_is_sent_at_once() {
    let (mut h, _config) = harness(handler(|_, _| None));
    h.stopped();
    let count = h.commands().iter().filter(|c| *c == "setBreakpoints").count();
    h.request("debug/toggleBreakpoint", json!({"path": "/src/other.c", "line": 8}));
    h.pump_until(|_| true, "nothing");
    let deadline = Instant::now() + WAIT;
    while h.commands().iter().filter(|c| *c == "setBreakpoints").count() == count {
        assert!(Instant::now() < deadline);
        if let Ok(e) = h.rx.recv_timeout(Duration::from_millis(20)) {
            h.write_lines(e);
        }
    }
    assert_eq!(h.arguments("setBreakpoints")["source"]["path"], json!("/src/other.c"));
    let id = h.wait_state(|s| s.breakpoints.iter().any(|b| b.verified), "verified").breakpoints[0].id;
    h.request("debug/enableBreakpoint", json!({"id": id, "enabled": false}));
    h.pump_until(|_| true, "nothing");
    let deadline = Instant::now() + WAIT;
    while h.arguments("setBreakpoints")["breakpoints"] != json!([]) {
        assert!(Instant::now() < deadline);
        if let Ok(e) = h.rx.recv_timeout(Duration::from_millis(20)) {
            h.write_lines(e);
        }
    }
}

#[test]
fn run_in_terminal_asks_the_ui_and_answers_the_adapter() {
    let (mut h, _config) = harness(handler(|m, out| match (m["type"].as_str(), command(m)) {
        (Some("request"), "launch") => {
            out.push(json!({"seq": 50, "type": "request", "command": "runInTerminal", "arguments": {
                "kind": "integrated", "title": "Debuggee", "cwd": "/tmp", "args": ["/bin/prog", "a b"], "env": {"X": "1", "Y": null}
            }}));
            out.push(response(m, json!({})));
            out.push(event("initialized", json!({})));
            Some(true)
        }
        (Some("response"), "runInTerminal") => Some(true),
        _ => None,
    }));
    h.start(0, "Run");
    h.pump_until(|out| out.iter().any(|m| m["method"] == json!("debug/runInTerminal")), "runInTerminal");
    let asked = h.notes("debug/runInTerminal")[0].clone();
    assert_eq!(asked["args"], json!(["/bin/prog", "a b"]));
    assert_eq!(asked["title"], json!("Debuggee"));
    assert_eq!(asked["cwd"], json!("/tmp"));
    assert_eq!(asked["env"], json!({"X": "1", "Y": null}));
    h.request("debug/runInTerminalDone", json!({"id": asked["id"], "error": null}));
    h.wait_for_command("runInTerminal");
    let answer = h.sent().into_iter().find(|m| m["type"] == json!("response")).unwrap();
    assert_eq!((answer["request_seq"].clone(), answer["success"].clone()), (json!(50), json!(true)));
}

#[test]
fn unknown_reverse_requests_are_refused() {
    let (mut h, _config) = harness(handler(|m, out| match (m["type"].as_str(), command(m)) {
        (Some("request"), "launch") => {
            out.push(json!({"seq": 60, "type": "request", "command": "startDebugging", "arguments": {}}));
            out.push(response(m, json!({})));
            Some(true)
        }
        (Some("response"), _) => Some(true),
        _ => None,
    }));
    h.start(0, "Run");
    h.wait_for_command("startDebugging");
    let answer = h.sent().into_iter().find(|m| m["type"] == json!("response")).unwrap();
    assert_eq!((answer["request_seq"].clone(), answer["success"].clone()), (json!(60), json!(false)));
}

#[test]
fn stop_disconnects_and_terminates_a_launched_program() {
    let (mut h, _config) = harness(handler(|_, _| None));
    h.stopped();
    h.request("debug/stop", json!({}));
    h.wait_end();
    assert_eq!(h.arguments("disconnect"), json!({"restart": false, "terminateDebuggee": true}));
}

#[test]
fn stop_after_restart_ends_the_session() {
    let (mut h, _config) = harness(handler(|_, _| None));
    h.stopped();
    // Both come before the adapter answers the disconnect: the stop wins.
    h.request("debug/restart", json!({}));
    h.request("debug/stop", json!({}));
    h.wait_end();
    let deadline = Instant::now() + Duration::from_millis(300);
    while Instant::now() < deadline {
        if let Ok(event) = h.rx.recv_timeout(Duration::from_millis(20)) {
            h.write_lines(event);
        }
    }
    assert_eq!(h.started.lock().unwrap().len(), 1, "no new adapter");
    assert!(h.state().session.is_none());
}

#[test]
fn the_exit_code_of_a_program_the_user_stopped_is_not_important() {
    let (mut h, _config) = harness(handler(|m, out| {
        (command(m) == "disconnect").then(|| {
            out.push(event("exited", json!({"exitCode": 247})));
            out.push(response(m, json!({})));
            true
        })
    }));
    h.stopped();
    h.request("debug/stop", json!({}));
    h.wait_end();
    let outputs = h.outputs();
    assert!(outputs.contains(&("console".into(), "Run ended with exit code 247.\n".into())), "{outputs:?}");
}

#[test]
fn an_adapter_that_does_not_answer_disconnect_is_stopped_anyway() {
    let (mut h, _config) = harness(handler(|m, _| (command(m) == "disconnect").then_some(true)));
    h.stopped();
    h.request("debug/stop", json!({}));
    let state = h.wait_end();
    assert!(state.session.is_none());
}

#[test]
fn attach_does_not_terminate_the_program() {
    let (mut h, _config) = harness(handler(|_, _| None));
    h.request("debug/start", json!({"index": 1, "name": "Attach", "bufferId": null, "inputs": {}}));
    h.wait_for_command("attach");
    h.request("debug/stop", json!({}));
    h.wait_end();
    assert_eq!(h.arguments("disconnect")["terminateDebuggee"], json!(false));
}

#[test]
fn a_crashing_adapter_ends_the_session_and_says_so() {
    let (mut h, _config) = harness(handler(|m, _| (command(m) == "configurationDone").then_some(false)));
    h.start(0, "Run");
    h.wait_end();
    let outputs = h.outputs();
    assert!(outputs.contains(&("important".into(), "The debug adapter of Run exited unexpectedly.\n".into())), "{outputs:?}");
}

#[test]
fn a_failed_launch_ends_the_session_with_the_adapters_message() {
    let (mut h, _config) = harness(handler(|m, out| {
        (command(m) == "launch").then(|| {
            out.push(failure(m, "program not found"));
            true
        })
    }));
    h.start(0, "Run");
    h.wait_end();
    assert!(h.outputs().contains(&("important".into(), "Run: program not found\n".into())), "{:?}", h.outputs());
}

#[test]
fn a_missing_adapter_program_is_an_error_naming_it() {
    let (mut h, _config) = harness(handler(|_, _| None));
    let err = h.call("debug/start", json!({"index": 2, "name": "No adapter", "bufferId": null, "inputs": {}})).unwrap_err();
    assert_eq!(err, "The debug adapter not-there was not found. Install it, or set vstui.debugAdapters in the user settings.");
    assert!(h.started.lock().unwrap().is_empty());
}

#[test]
fn a_changed_launch_json_is_an_error() {
    let (mut h, _config) = harness(handler(|_, _| None));
    let err = h.call("debug/start", json!({"index": 0, "name": "Old name", "bufferId": null, "inputs": {}})).unwrap_err();
    assert_eq!(err, "launch.json changed: choose the configuration again.");
}

#[test]
fn an_untrusted_folder_starts_nothing() {
    let (mut h, _config) = harness(handler(|_, _| None));
    h.request("workspace/setTrust", json!({"trusted": false}));
    assert_eq!(h.start(0, "Run"), json!({"kind": "untrusted"}));
    assert!(h.started.lock().unwrap().is_empty());
}

#[test]
fn inputs_are_asked_for_first() {
    let (mut h, _config) = harness(handler(|_, _| None));
    let answer = h.request("debug/start", json!({"index": 0, "name": "Run", "bufferId": null, "inputs": {}}));
    assert_eq!(answer["kind"], json!("needsInputs"));
    assert_eq!(answer["inputs"][0]["id"], json!("args"));
    assert_eq!(answer["inputs"][0]["description"], json!("Arguments"));
    assert!(h.started.lock().unwrap().is_empty());
}

#[test]
fn a_second_session_is_refused() {
    let (mut h, _config) = harness(handler(|_, _| None));
    h.stopped();
    let err = h.call("debug/start", json!({"index": 0, "name": "Run", "bufferId": null, "inputs": {"args": ""}})).unwrap_err();
    assert_eq!(err, "Run is being debugged. Stop it first (Shift+F5).");
}

#[test]
fn restart_ends_the_session_and_starts_it_again() {
    let (mut h, _config) = harness(handler(|_, _| None));
    h.stopped();
    // launch.json changed meanwhile: Restart reads it again, as VS Code does.
    let changed = LAUNCH.replace("${workspaceFolder}/prog", "${workspaceFolder}/other");
    std::fs::write(h.root().join(".vscode/launch.json"), changed).unwrap();
    h.request("debug/restart", json!({}));
    let deadline = Instant::now() + WAIT;
    while h.commands().iter().filter(|c| *c == "initialize").count() < 2 {
        assert!(Instant::now() < deadline, "{:?}", h.commands());
        if let Ok(e) = h.rx.recv_timeout(Duration::from_millis(20)) {
            h.write_lines(e);
        }
    }
    let commands = h.commands();
    let disconnect = commands.iter().position(|c| c == "disconnect").unwrap();
    assert!(disconnect < commands.iter().rposition(|c| c == "initialize").unwrap());
    assert_eq!(h.started.lock().unwrap().len(), 2);
    while h.commands().iter().filter(|c| *c == "launch").count() < 2 {
        assert!(Instant::now() < deadline, "{:?}", h.commands());
        if let Ok(e) = h.rx.recv_timeout(Duration::from_millis(20)) {
            h.write_lines(e);
        }
    }
    let launch = h.arguments("launch");
    assert_eq!(launch["program"], json!(format!("{}/other", h.root().display())));
    assert_eq!(launch["args"], json!(["--fast"]), "the inputs stay");
}

#[test]
fn configurations_list_both_files() {
    let (mut h, _config) = harness(handler(|_, _| None));
    let result = h.request("debug/configurations", json!({}));
    let names: Vec<&str> = result["configurations"].as_array().unwrap().iter().map(|c| c["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["Run", "Attach", "No adapter"]);
    assert_eq!(result["configurations"][0]["source"], json!(".vscode/launch.json"));
}

#[test]
fn breakpoints_and_watches_survive_a_new_server() {
    let config = tempfile::tempdir().unwrap();
    user_settings(config.path());
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let mut h = harness_in(dir, config.path(), handler(|_, _| None));
    h.request("debug/toggleBreakpoint", json!({"path": "/src/a.c", "line": 4}));
    h.request("debug/setWatches", json!({"expressions": ["n"]}));
    let Harness { dir, .. } = h;
    let mut again = harness_in(dir, config.path(), handler(|_, _| None));
    let state: DebugState = serde_json::from_value(again.request("debug/getState", json!({}))).unwrap();
    assert_eq!(state.breakpoints.iter().map(|b| (b.path.as_str(), b.line)).collect::<Vec<_>>(), [("/src/a.c", 4)]);
    assert_eq!(state.watches.iter().map(|w| w.expression.as_str()).collect::<Vec<_>>(), ["n"]);
    assert!(root.exists());
}

#[test]
fn editing_an_open_file_moves_its_breakpoints() {
    let (mut h, _config) = harness(handler(|_, _| None));
    let file = h.root().join("main.c");
    std::fs::write(&file, "a\nb\nc\n").unwrap();
    h.request("debug/toggleBreakpoint", json!({"path": file, "line": 3}));
    let opened = h.request("buffer/open", json!({"path": file, "width": 40, "height": 10}));
    let id = opened["bufferId"].clone();
    h.request("buffer/command", json!({"bufferId": id, "command": {"type": "insert", "text": "new\n"}}));
    let state = h.wait_state(|s| s.breakpoints.first().is_some_and(|b| b.line == 4), "the moved breakpoint");
    assert_eq!(state.breakpoints.len(), 1);
}

#[test]
fn hover_evaluates_the_expression_at_the_cursor() {
    let (mut h, _config) = harness(handler(|_, _| None));
    let file = h.root().join("main.c");
    std::fs::write(&file, "int x = p.y + 1;\n").unwrap();
    let opened = h.request("buffer/open", json!({"path": file, "width": 40, "height": 10}));
    let id = opened["bufferId"].clone();
    h.request("buffer/command", json!({"bufferId": id, "command": {"type": "select", "line": 0, "start": 10, "end": 10}}));
    h.stopped();
    let hover = h.request("debug/hover", json!({"bufferId": id}));
    assert_eq!(hover, json!({"expression": "p.y", "result": "=p.y"}));
    assert_eq!(h.arguments("evaluate")["context"], json!("hover"));
    // The mouse rests on a cell: the expression there, not at the cursor.
    let hover = h.request("debug/hover", json!({"bufferId": id, "at": {"row": 0, "col": 4}}));
    assert_eq!(hover, json!({"expression": "x", "result": "=x"}));
    assert_eq!(
        h.call("debug/hover", json!({"bufferId": id, "at": {"row": 0, "col": 30}})),
        Err("There is no expression at the cursor.".into())
    );
}

#[test]
fn a_late_set_breakpoints_answer_changes_neither_lines_nor_conditions() {
    // The first answer is held until the second request comes: it is for
    // the breakpoints of the first request, and older than the second.
    let held: Arc<Mutex<Option<Value>>> = Arc::default();
    let (mut h, _config) = harness(handler(move |m, out| {
        if command(m) != "setBreakpoints" {
            return None;
        }
        let mut held = held.lock().unwrap();
        match held.take() {
            None => {
                let moved: Vec<Value> = m["arguments"]["breakpoints"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .enumerate()
                    .map(|(i, b)| json!({"id": 100 + i, "verified": true, "line": b["line"].as_u64().unwrap() + 1}))
                    .collect();
                *held = Some(response(m, json!({"breakpoints": moved})));
                Some(true)
            }
            Some(late) => {
                out.push(late);
                None
            }
        }
    }));
    let file = h.root().join("main.c");
    let set = |line: u32, condition: Option<&str>| json!({"path": file, "line": line, "condition": condition, "hitCondition": null, "logMessage": null});
    h.request("debug/setBreakpoint", set(3, Some("a")));
    h.request("debug/setBreakpoint", set(9, Some("b")));
    h.start(0, "Run");
    h.wait_for_command("setBreakpoints");
    h.request("debug/toggleBreakpoint", json!({"path": file, "line": 5}));
    let state = h.wait_state(|s| s.breakpoints.len() == 3 && s.breakpoints.iter().all(|b| b.verified), "verified breakpoints");
    let mut lines: Vec<(u32, Option<String>)> = state.breakpoints.iter().map(|b| (b.line, b.condition.clone())).collect();
    lines.sort();
    assert_eq!(lines, [(3, Some("a".into())), (5, None), (9, Some("b".into()))]);
    assert_eq!(h.arguments("setBreakpoints")["lines"], json!([3, 5, 9]));
}

#[test]
fn the_adapters_line_shows_during_the_session_only() {
    let (mut h, config) = harness(handler(|m, out| {
        (command(m) == "setBreakpoints").then(|| {
            out.push(response(m, json!({"breakpoints": [{"id": 100, "verified": true, "line": 7}]})));
            true
        })
    }));
    h.request("debug/toggleBreakpoint", json!({"path": "/src/main.c", "line": 5}));
    h.stopped();
    let state = h.wait_state(|s| s.breakpoints.first().is_some_and(|b| b.verified), "the verified breakpoint");
    assert_eq!(state.breakpoints[0].line, 7, "the line the adapter set it on");
    let saved = std::fs::read_to_string(config.path().join("debug-state.json")).unwrap();
    assert!(saved.contains("\"line\": 5"), "{saved}");
    h.request("debug/stop", json!({}));
    let state = h.wait_end();
    assert_eq!(state.breakpoints[0].line, 5, "the user's line");
    // Toggling the line it shows on during a session removes it.
    h.out.clear();
    h.stopped();
    h.wait_state(|s| s.breakpoints.first().is_some_and(|b| b.line == 7), "the moved breakpoint");
    h.request("debug/toggleBreakpoint", json!({"path": "/src/main.c", "line": 7}));
    let state = h.wait_state(|s| s.breakpoints.is_empty(), "no breakpoint");
    assert!(state.breakpoints.is_empty());
}

#[test]
fn a_flood_of_output_sends_few_states_and_batched_output() {
    let (mut h, _config) = harness(handler(|m, out| {
        (command(m) == "configurationDone").then(|| {
            out.push(response(m, json!({})));
            for i in 0..10_000 {
                out.push(event("output", json!({"category": "stdout", "output": format!("line {i}\n")})));
            }
            out.push(event("output", json!({"category": "stderr", "output": "done\n"})));
            true
        })
    }));
    h.start(0, "Run");
    h.pump_until(
        |out| out.iter().any(|m| m["method"] == json!("debug/output") && m["params"]["output"] == json!("done\n")),
        "the last output",
    );
    let outputs = h.outputs();
    let stdout: String = outputs.iter().filter(|(c, _)| c == "stdout").map(|(_, o)| o.as_str()).collect();
    let want: String = (0..10_000).map(|i| format!("line {i}\n")).collect();
    assert!(stdout == want, "the output comes whole and in order");
    assert!(outputs.len() < 1_000, "{} output notifications", outputs.len());
    let states = h.notes("debug/state").len();
    assert!(states < 20, "{states} debug/state notifications");
}

#[test]
fn a_hover_the_adapter_never_answers_ends_in_time_and_a_repl_evaluation_waits() {
    let (mut h, _config) =
        harness(handler(|m, _| (command(m) == "evaluate" && m["arguments"]["expression"] == json!("hang")).then_some(true)));
    let file = h.root().join("main.c");
    std::fs::write(&file, "hang = 1\n").unwrap();
    let opened = h.request("buffer/open", json!({"path": file, "width": 40, "height": 10}));
    let id = opened["bufferId"].clone();
    h.stopped();
    let started = Instant::now();
    assert_eq!(h.call("debug/hover", json!({"bufferId": id})), Err("The debug adapter did not answer in time.".into()));
    assert!(started.elapsed() < Duration::from_secs(3));
    // A repl evaluation has no time limit: the server goes on meanwhile.
    h.next_id += 1;
    let waiting = h.next_id;
    let line = json!({"jsonrpc": "2.0", "id": waiting, "method": "debug/evaluate", "params": {"expression": "hang", "context": "repl"}});
    h.write_lines(Event::Request(line.to_string()));
    assert_eq!(h.request("debug/evaluate", json!({"expression": "x", "context": "repl"}))["result"], json!("=x"));
    h.request("debug/stop", json!({}));
    h.wait_end();
    let late = h.out.iter().find(|m| m["id"] == json!(waiting)).cloned().expect("the waiting evaluation ends with the session");
    assert_eq!(late["error"]["message"], json!("The debug session ended."));
}

/// A workspace whose "sh" debug type runs `script` in /bin/sh as its adapter
/// (with `port`, as a socket adapter), with real processes.
#[cfg(unix)]
fn process_harness(script: &str, port: Option<u16>) -> (Harness, TempDir) {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join(".vscode")).unwrap();
    let launch = json!({"configurations": [{"type": "sh", "request": "launch", "name": "Py"}]});
    std::fs::write(dir.path().join(".vscode/launch.json"), launch.to_string()).unwrap();
    let config = tempfile::tempdir().unwrap();
    let mut adapter = json!({"command": ["/bin/sh", "-c", script]});
    if let Some(port) = port {
        adapter["port"] = json!(port);
    }
    std::fs::write(config.path().join("settings.json"), json!({"vstui.debugAdapters": {"sh": adapter}}).to_string()).unwrap();
    let h = harness_with(dir, config.path(), Box::new(super::Processes::default()), Arc::default(), Arc::default());
    (h, config)
}

#[cfg(unix)]
#[test]
fn an_adapter_that_exits_at_once_shows_its_last_error_lines() {
    let script = "echo starting; echo 'Traceback (most recent call last):' >&2; echo \"No module named 'debugpy'\" >&2; exit 1";
    let (mut h, _config) = process_harness(script, None);
    h.request("debug/start", json!({"index": 0, "name": "Py", "bufferId": null, "inputs": {}}));
    h.wait_end();
    let outputs = h.outputs();
    assert!(outputs.contains(&("stderr".into(), "Traceback (most recent call last):\nNo module named 'debugpy'\n".into())), "{outputs:?}");
    assert!(outputs.contains(&("important".into(), "The debug adapter of Py exited unexpectedly.\n".into())), "{outputs:?}");
}

#[cfg(unix)]
#[test]
fn a_socket_adapter_that_exits_fails_at_once_with_its_output() {
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let (mut h, _config) = process_harness("echo 'cannot listen' >&2; echo 'out line'; exit 2", Some(port));
    let started = Instant::now();
    h.request("debug/start", json!({"index": 0, "name": "Py", "bufferId": null, "inputs": {}}));
    h.wait_end();
    // Without the fix it waits the connect time (5 s in tests).
    assert!(started.elapsed() < Duration::from_secs(2), "it failed after {:?}", started.elapsed());
    let outputs = h.outputs();
    let text: String = outputs.iter().filter(|(c, _)| c == "stderr").map(|(_, o)| o.as_str()).collect();
    assert!(text.contains("cannot listen") && text.contains("out line"), "{outputs:?}");
    assert!(outputs.iter().any(|(c, o)| c == "important" && o.contains("exited")), "{outputs:?}");
}

#[test]
fn a_stop_while_stopping_keeps_stopping_and_refuses_steps() {
    let (mut h, _config) = harness(handler(|m, out| {
        (command(m) == "disconnect").then(|| {
            out.push(event("stopped", json!({"reason": "pause", "threadId": 1})));
            true
        })
    }));
    h.stopped();
    h.out.clear();
    h.request("debug/stop", json!({}));
    h.wait_state(|s| s.session.as_ref().is_some_and(|s| s.state == DebugRunState::Stopping), "stopping");
    h.wait_for_command("disconnect");
    // The adapter's `stopped` event comes meanwhile.
    let until = Instant::now() + Duration::from_millis(300);
    while Instant::now() < until {
        if let Ok(e) = h.rx.recv_timeout(Duration::from_millis(20)) {
            h.write_lines(e);
        }
    }
    let state = h.request("debug/getState", json!({}));
    assert_eq!(state["session"]["state"], json!("stopping"));
    assert_eq!(h.call("debug/control", json!({"action": "next"})), Err("The program is not paused.".into()));
    let state = h.wait_end();
    assert!(state.session.is_none(), "the time to stop still ends it");
}

#[test]
fn exception_filters_on_by_default_are_set() {
    let (mut h, _config) = harness(handler(|m, out| {
        (command(m) == "initialize").then(|| {
            let filters = json!([
                {"filter": "raised", "label": "Raised Exceptions", "default": false},
                {"filter": "uncaught", "label": "Uncaught Exceptions", "default": true},
                {"filter": "userUnhandled", "label": "User Uncaught Exceptions"},
            ]);
            out.push(response(m, json!({"supportsConfigurationDoneRequest": true, "exceptionBreakpointFilters": filters})));
            true
        })
    }));
    h.start(0, "Run");
    h.wait_for_command("setExceptionBreakpoints");
    assert_eq!(h.arguments("setExceptionBreakpoints"), json!({"filters": ["uncaught"]}));
}

#[cfg(unix)]
#[test]
fn adapters_run_outside_the_workspace_so_its_files_cannot_stand_in_for_theirs() {
    // `python3 -m debugpy.adapter` imports from its working folder first: a
    // repo's own `debugpy/` would run in place of the real one.
    let (mut h, config) = process_harness("pwd >&2; exit 1", None);
    h.request("debug/start", json!({"index": 0, "name": "Py", "bufferId": null, "inputs": {}}));
    h.wait_end();
    let outputs = h.outputs();
    let (_, cwd) = outputs.iter().find(|(c, _)| c == "stderr").expect("the adapter's pwd");
    let cwd = PathBuf::from(cwd.trim()).canonicalize().unwrap();
    assert!(!cwd.starts_with(h.root()), "{cwd:?} is in the workspace");
    assert_eq!(cwd, config.path().canonicalize().unwrap());
}

#[test]
fn an_adapters_error_body_is_the_reason_shown() {
    // lldb-dap gives the reason only in `body.error.format`; Delve a short
    // `message` with the detail there, with `{name}` variables.
    for (body, message, want) in [
        (json!({"error": {"id": 1, "format": "'a.out' does not exist", "showUser": true}}), None, "Run: 'a.out' does not exist"),
        (
            json!({"error": {"id": 2, "format": "could not launch {path}: {_why} ({unknown})", "variables": {"path": "/w/x", "_why": "no file"}}}),
            Some("Failed to launch"),
            "Run: could not launch /w/x: no file ({unknown})",
        ),
        (json!({}), Some("short"), "Run: short"),
        (json!({}), None, "Run: The debug adapter refused the request."),
    ] {
        let (mut h, _config) = harness(handler(move |m, out| {
            (command(m) == "launch").then(|| {
                let mut answer =
                    json!({"seq": 0, "type": "response", "request_seq": m["seq"], "success": false, "command": "launch", "body": body});
                if let Some(message) = message {
                    answer["message"] = json!(message);
                }
                out.push(answer);
                true
            })
        }));
        h.start(0, "Run");
        h.wait_end();
        assert!(h.outputs().contains(&("important".into(), format!("{want}\n"))), "{:?}", h.outputs());
    }
}

#[test]
fn the_servers_own_lines_never_join_other_output() {
    let (mut h, _config) = harness(handler(|m, out| {
        (command(m) == "configurationDone").then(|| {
            out.push(response(m, json!({})));
            out.push(event("output", json!({"category": "important", "output": "loading"})));
            false
        })
    }));
    h.start(0, "Run");
    h.wait_end();
    let important: String = h.outputs().iter().filter(|(c, _)| c == "important").map(|(_, o)| o.as_str()).collect();
    assert_eq!(important, "loading\nThe debug adapter of Run exited unexpectedly.\n");
}

#[test]
fn output_before_an_answer_shows_before_it() {
    // `print(1)` in the Debug Console: the program prints, then the adapter answers.
    let (mut h, _config) = harness(handler(|m, out| {
        (command(m) == "evaluate" && m["arguments"]["context"] == json!("repl")).then(|| {
            out.push(event("output", json!({"category": "stdout", "output": "1\n"})));
            out.push(response(m, json!({"result": "None", "variablesReference": 0})));
            true
        })
    }));
    h.stopped();
    h.out.clear();
    h.request("debug/evaluate", json!({"expression": "print(1)", "context": "repl"}));
    let printed = h.out.iter().position(|m| m["method"] == json!("debug/output") && m["params"]["output"] == json!("1\n"));
    let answer = h.out.iter().position(|m| m["result"]["result"] == json!("None")).unwrap();
    assert!(printed.is_some_and(|p| p < answer), "{:#?}", h.out);
}

/// The launch arguments the adapter gets for one configuration.
fn launched_with(h: &mut Harness, config: Value) -> Value {
    let launch = json!({"version": "0.2.0", "configurations": [config]});
    std::fs::write(h.root().join(".vscode/launch.json"), launch.to_string()).unwrap();
    let name = config["name"].as_str().unwrap().to_string();
    assert_eq!(h.request("debug/start", json!({"index": 0, "name": name, "bufferId": null, "inputs": {}})), json!({"kind": "started"}));
    h.wait_for_command("launch");
    let arguments = h.arguments("launch");
    h.request("debug/stop", json!({}));
    h.wait_end();
    h.received.lock().unwrap().clear();
    h.out.clear();
    arguments
}

#[test]
fn relative_paths_resolve_against_the_workspace_not_the_adapters_folder() {
    let (mut h, _config) = harness(handler(|_, _| None));
    let root = h.root();
    std::fs::create_dir_all(root.join("sub")).unwrap();
    std::fs::write(root.join("a.out"), "").unwrap();
    std::fs::write(root.join("sub/b.out"), "").unwrap();
    let run = |extra: Value| {
        let mut config = json!({"type": "fake", "request": "launch", "name": "Run"});
        config.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        config
    };
    let args = launched_with(&mut h, run(json!({"cwd": "sub", "program": "./b.out"})));
    assert_eq!(args["cwd"], json!(root.join("sub").display().to_string()));
    assert_eq!(args["program"], json!(root.join("sub/b.out").display().to_string()));
    let args = launched_with(&mut h, run(json!({"program": "./a.out"})));
    assert_eq!(
        (args["cwd"].clone(), args["program"].clone()),
        (json!(root.display().to_string()), json!(root.join("a.out").display().to_string()))
    );
    // A module or package name, not a file there: as it is.
    let args = launched_with(&mut h, run(json!({"program": "pkg.main"})));
    assert_eq!(args["program"], json!("pkg.main"));
}

#[test]
fn go_runs_in_the_programs_folder_unless_told() {
    let (mut h, _config) = harness(handler(|_, _| None));
    let root = h.root();
    std::fs::create_dir_all(root.join("cmd/app")).unwrap();
    std::fs::write(root.join("cmd/app/main.go"), "package main\n").unwrap();
    let go = |program: &str| json!({"type": "go", "request": "launch", "name": "Go", "program": program});
    assert_eq!(launched_with(&mut h, go("${workspaceFolder}/cmd/app"))["cwd"], json!(root.join("cmd/app").display().to_string()));
    assert_eq!(launched_with(&mut h, go("${workspaceFolder}/cmd/app/main.go"))["cwd"], json!(root.join("cmd/app").display().to_string()));
    let mut told = go("${workspaceFolder}/cmd/app");
    told["cwd"] = json!("${workspaceFolder}");
    assert_eq!(launched_with(&mut h, told)["cwd"], json!(root.display().to_string()));
}

#[test]
fn waiting_for_an_adapters_port_is_said() {
    let (mut h, _config) = harness(handler(|_, _| None));
    let launch = json!({"configurations": [{"type": "go", "request": "launch", "name": "Go", "program": "${workspaceFolder}"}]});
    std::fs::write(h.root().join(".vscode/launch.json"), launch.to_string()).unwrap();
    h.request("debug/start", json!({"index": 0, "name": "Go", "bufferId": null, "inputs": {}}));
    assert_eq!(h.started.lock().unwrap()[0].args, ["dap", "--listen", "127.0.0.1:0"]);
    h.pump_until(|out| out.iter().any(|m| m["method"] == json!("debug/output")), "an output");
    assert_eq!(h.outputs()[0], ("console".into(), "Waiting for go to say which port it listens on…\n".into()));
}

#[test]
fn a_pre_launch_task_runs_first_then_the_adapter_starts() {
    let (mut h, _config) = harness(handler(|_, _| None));
    let launch = json!({"version": "0.2.0", "configurations": [
        {"type": "fake", "request": "launch", "name": "Run", "preLaunchTask": "build ${input:mode}", "postDebugTask": "clean ${workspaceFolderBasename}",
         "preRestartTask": "save ${input:mode}", "postRestartTask": "${defaultBuildTask}", "program": "${workspaceFolder}/a.out"},
        {"type": "fake", "request": "launch", "name": "Default", "preLaunchTask": "${defaultBuildTask}"},
    ], "inputs": [{"id": "mode", "type": "promptString", "description": "Mode"}]});
    std::fs::write(h.root().join(".vscode/launch.json"), launch.to_string()).unwrap();
    let folder = h.root().file_name().unwrap().to_string_lossy().into_owned();
    // The task's label is resolved too, with the same inputs.
    let start = |done: bool| json!({"index": 0, "name": "Run", "bufferId": null, "inputs": {"mode": "fast"}, "preLaunchTaskDone": done});
    assert_eq!(h.request("debug/start", start(false)), json!({"kind": "preLaunchTask", "label": "build fast"}));
    assert!(h.started.lock().unwrap().is_empty(), "no adapter before the task ran");
    // The restart tasks too, for the UI's Restart.
    assert_eq!(
        h.request("debug/start", start(true)),
        json!({"kind": "started", "postDebugTask": format!("clean {folder}"), "preRestartTask": "save fast", "postRestartTask": "${defaultBuildTask}"})
    );
    h.wait_for_command("launch");
    // The adapter gets none of the four.
    let arguments = h.arguments("launch");
    for key in ["preLaunchTask", "postDebugTask", "preRestartTask", "postRestartTask"] {
        assert!(arguments.get(key).is_none(), "{key} went to the adapter");
    }
    h.request("debug/stop", json!({}));
    h.wait_end();
    // ${defaultBuildTask} is the UI's to find.
    let default = json!({"index": 1, "name": "Default", "bufferId": null, "inputs": {}});
    assert_eq!(h.request("debug/start", default), json!({"kind": "preLaunchTask", "label": "${defaultBuildTask}"}));
}
