//! One debug session: its connection to the adapter, the requests in
//! flight, and what the adapter told of the program.

use std::collections::HashMap;
use std::path::PathBuf;

use serde_json::{Value, json};
use vstui_protocol::{DebugFrame, DebugRunState, DebugScope, DebugStartParams, DebugThread, DebugVariable};

use super::transport::{Adapter, Transport};

/// What starts a session, kept for Restart.
#[derive(Debug, Clone)]
pub struct Launch {
    pub name: String,
    pub debug_type: String,
    /// `launch` or `attach`.
    pub request: String,
    /// The configuration with its variables substituted: the launch or
    /// attach arguments.
    pub arguments: Value,
    pub adapter: Adapter,
    pub cwd: PathBuf,
    /// How it was started: Restart resolves the configuration again.
    pub params: DebugStartParams,
}

/// What a request to the adapter was for. `generation` tells answers for
/// an older stop or frame, which are dropped.
#[derive(Debug, Clone)]
pub enum Pending {
    Initialize,
    Launch,
    /// The breakpoints of a file, by id in the order sent; `request`
    /// counts the file's requests, so an answer to an older one is dropped.
    SetBreakpoints {
        path: PathBuf,
        ids: Vec<u32>,
        request: u32,
    },
    Threads {
        generation: u32,
    },
    StackTrace {
        generation: u32,
    },
    Scopes {
        generation: u32,
    },
    ScopeVariables {
        generation: u32,
        index: usize,
    },
    Watch {
        generation: u32,
        index: usize,
    },
    /// A UI request waits for the answer.
    Ui {
        ui: u64,
        ask: UiAsk,
    },
    Disconnect,
    /// Nothing waits; a failure is shown.
    Other,
}

#[derive(Debug, Clone)]
pub enum UiAsk {
    Variables,
    Evaluate,
    Hover { expression: String },
    SetVariable { name: String },
}

/// A watch expression's value, or why it has none.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WatchValue {
    pub value: Option<String>,
    pub error: Option<String>,
    pub reference: i64,
}

pub struct Session {
    pub id: u32,
    pub launch: Launch,
    transport: Option<Box<dyn Transport>>,
    seq: i64,
    pub pending: HashMap<i64, Pending>,
    pub capabilities: Value,
    pub state: DebugRunState,
    pub reason: Option<String>,
    pub threads: Vec<DebugThread>,
    pub thread_id: Option<i64>,
    pub frames: Vec<DebugFrame>,
    pub frame_id: Option<i64>,
    pub scopes: Vec<DebugScope>,
    pub watch_values: Vec<Option<WatchValue>>,
    /// Counts stops, continues and frame selections.
    pub generation: u32,
    pub exit_code: Option<i64>,
    /// `initialized` came: breakpoints changes go to the adapter.
    pub configured: bool,
    /// `runInTerminal` requests waiting for the UI: our id to their seq.
    pub terminal_requests: HashMap<u32, i64>,
    pub next_terminal: u32,
    /// Start the session again when it ends (Restart).
    pub restart: bool,
    /// The person asked to stop or restart: how the program ended is no news.
    pub stopped_by_user: bool,
    /// It ended by itself in a way already reported.
    pub reported: bool,
    /// The last `setBreakpoints` request of each file.
    pub breakpoint_requests: HashMap<PathBuf, u32>,
}

impl Session {
    pub fn new(id: u32, launch: Launch, transport: Box<dyn Transport>) -> Self {
        Self {
            id,
            launch,
            transport: Some(transport),
            seq: 0,
            pending: HashMap::new(),
            capabilities: Value::Null,
            state: DebugRunState::Initializing,
            reason: None,
            threads: Vec::new(),
            thread_id: None,
            frames: Vec::new(),
            frame_id: None,
            scopes: Vec::new(),
            watch_values: Vec::new(),
            generation: 0,
            exit_code: None,
            configured: false,
            terminal_requests: HashMap::new(),
            next_terminal: 0,
            restart: false,
            stopped_by_user: false,
            reported: false,
            breakpoint_requests: HashMap::new(),
        }
    }

    /// Sends a file's breakpoints, `ids` in the order of `arguments`.
    pub fn set_breakpoints(&mut self, path: PathBuf, arguments: Value, ids: Vec<u32>) {
        let count = self.breakpoint_requests.entry(path.clone()).or_default();
        *count += 1;
        let request = *count;
        self.request("setBreakpoints", arguments, Pending::SetBreakpoints { path, ids, request });
    }

    /// Sends a request; returns its seq.
    pub fn request(&mut self, command: &str, arguments: Value, pending: Pending) -> i64 {
        self.seq += 1;
        let seq = self.seq;
        self.pending.insert(seq, pending);
        self.write(&json!({"seq": seq, "type": "request", "command": command, "arguments": arguments}));
        seq
    }

    /// Answers a request of the adapter.
    pub fn respond(&mut self, request_seq: i64, command: &str, result: Result<Value, String>) {
        self.seq += 1;
        let mut message = json!({"seq": self.seq, "type": "response", "request_seq": request_seq, "command": command});
        match result {
            Ok(body) => {
                message["success"] = json!(true);
                message["body"] = body;
            }
            Err(error) => {
                message["success"] = json!(false);
                message["message"] = json!(error);
            }
        }
        self.write(&message);
    }

    fn write(&mut self, message: &Value) {
        let Some(transport) = &mut self.transport else { return };
        if let Err(e) = transport.send(message) {
            eprintln!("[debug adapter] cannot send: {e}");
        }
    }

    /// Closes the connection and ends the adapter.
    /// What the adapter last printed for people.
    pub fn last_lines(&self) -> Vec<String> {
        self.transport.as_ref().map(|t| t.last_lines()).unwrap_or_default()
    }

    pub fn stop_transport(&mut self) {
        if let Some(mut transport) = self.transport.take() {
            transport.stop();
        }
    }

    pub fn supports(&self, capability: &str) -> bool {
        self.capabilities.get(capability).and_then(Value::as_bool).unwrap_or(false)
    }

    /// The thread the program control acts on.
    pub fn thread(&self) -> Option<i64> {
        self.thread_id.or_else(|| self.threads.first().map(|t| t.id))
    }

    /// The program runs: what was known of its stop is gone.
    pub fn running(&mut self) {
        self.state = DebugRunState::Running;
        self.reason = None;
        self.frames.clear();
        self.frame_id = None;
        self.scopes.clear();
        self.watch_values.clear();
        self.generation += 1;
    }
}

/// `initialize`'s arguments.
pub fn initialize_arguments(debug_type: &str) -> Value {
    json!({
        "clientID": "vstui",
        "clientName": "vstui",
        "adapterID": debug_type,
        "locale": "en",
        "linesStartAt1": true,
        "columnsStartAt1": true,
        "pathFormat": "path",
        "supportsVariableType": true,
        "supportsVariablePaging": false,
        "supportsRunInTerminalRequest": true,
    })
}

pub fn threads(body: &Value) -> Vec<DebugThread> {
    let list = body.get("threads").and_then(Value::as_array).cloned().unwrap_or_default();
    list.iter().filter_map(|t| Some(DebugThread { id: t.get("id")?.as_i64()?, name: text(t, "name").unwrap_or_default() })).collect()
}

pub fn frames(body: &Value) -> Vec<DebugFrame> {
    let list = body.get("stackFrames").and_then(Value::as_array).cloned().unwrap_or_default();
    let number = |f: &Value, key: &str| f.get(key).and_then(Value::as_u64).unwrap_or(0) as u32;
    list.iter()
        .filter_map(|f| {
            Some(DebugFrame {
                id: f.get("id")?.as_i64()?,
                name: text(f, "name").unwrap_or_default(),
                path: f.get("source").and_then(|s| text(s, "path")),
                line: number(f, "line"),
                column: number(f, "column"),
            })
        })
        .collect()
}

pub fn scopes(body: &Value) -> Vec<DebugScope> {
    let list = body.get("scopes").and_then(Value::as_array).cloned().unwrap_or_default();
    list.iter()
        .map(|s| DebugScope {
            name: text(s, "name").unwrap_or_default(),
            reference: s.get("variablesReference").and_then(Value::as_i64).unwrap_or(0),
            expensive: s.get("expensive").and_then(Value::as_bool).unwrap_or(false),
            variables: None,
        })
        .collect()
}

pub fn variables(body: &Value) -> Vec<DebugVariable> {
    let list = body.get("variables").and_then(Value::as_array).cloned().unwrap_or_default();
    list.iter()
        .map(|v| DebugVariable {
            name: text(v, "name").unwrap_or_default(),
            value: text(v, "value").unwrap_or_default(),
            var_type: text(v, "type"),
            reference: v.get("variablesReference").and_then(Value::as_i64).unwrap_or(0),
            evaluate_name: text(v, "evaluateName"),
        })
        .collect()
}

/// Why an adapter refused a request, as VS Code shows it: the error's
/// `format` with its `{name}` variables filled in (unknown ones stay),
/// else the response's `message`.
pub fn error_text(response: &Value) -> String {
    let error = &response["body"]["error"];
    if let Some(format) = error.get("format").and_then(Value::as_str) {
        let variables = &error["variables"];
        let mut out = String::new();
        let mut rest = format;
        while let Some(start) = rest.find('{') {
            out.push_str(&rest[..start]);
            let after = &rest[start + 1..];
            match after.find('}') {
                Some(end) => {
                    let name = &after[..end];
                    match variables.get(name) {
                        Some(Value::String(v)) => out.push_str(v),
                        Some(v) if !v.is_null() => out.push_str(&v.to_string()),
                        _ => out.push_str(&rest[start..start + end + 2]),
                    }
                    rest = &after[end + 1..];
                }
                None => {
                    out.push_str(&rest[start..]);
                    rest = "";
                }
            }
        }
        out.push_str(rest);
        return out;
    }
    text(response, "message").unwrap_or_else(|| "The debug adapter refused the request.".into())
}

pub fn text(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(String::from)
}
