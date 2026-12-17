//! Run and Debug: vstui is the client of a debug adapter (Debug Adapter
//! Protocol), so debugging works in remote windows too. One session at a
//! time; breakpoints and watch expressions stay between sessions.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::mpsc::Sender;
use std::time::Duration;

use serde_json::{Value, json};
use vstui_core::document::Document;
use vstui_protocol::*;

use crate::language::Out;
use crate::variables::{self, VarContext};
use crate::{Event, Server, json as to_json, server_error};
use breakpoints::Breakpoints;
use session::{Launch, Pending, Session, UiAsk, WatchValue};
use transport::Adapter;

pub mod adapters;
mod breakpoints;
mod launch;
mod session;
#[cfg(test)]
mod tests;
mod transport;

pub use transport::{Incoming, Processes, Spawner};

/// How long a stopping adapter gets to answer `disconnect`.
const DISCONNECT_TIME: Duration = Duration::from_secs(2);
/// Output is gathered this long and sent as one notification per category
/// run, so a chatty program does not flood the UI.
const OUTPUT_SLICE: Duration = Duration::from_millis(16);
/// How long a hover waits for its value: the hover shows without it after.
#[cfg(not(test))]
const HOVER_TIME: Duration = Duration::from_millis(1500);
#[cfg(test)]
const HOVER_TIME: Duration = Duration::from_millis(300);

pub struct Debugger {
    spawner: Box<dyn Spawner>,
    events: Option<Sender<Event>>,
    session: Option<Session>,
    next_session: u32,
    breakpoints: Breakpoints,
    watches: Vec<String>,
    /// Replies and notifications for the main loop.
    outbox: Vec<Out>,
    /// The state changed since it was last sent.
    dirty: bool,
    /// Where breakpoints and watches are saved; none without a config folder.
    state_file: Option<PathBuf>,
    root: PathBuf,
    /// Counts the stops shown (`DebugState::stop`).
    stops: u32,
    /// Output not sent yet, and whether a `Flush` will come for it.
    output: Vec<DebugOutputParams>,
    flush_due: bool,
    /// Output to send first.
    ready: Vec<Out>,
    /// A session ended for Restart: the server starts it again.
    restart: Option<DebugStartParams>,
    /// The category whose last output has no line end yet.
    open_line: Option<String>,
}

impl Default for Debugger {
    fn default() -> Self {
        Self {
            spawner: Box::new(Processes::default()),
            events: None,
            session: None,
            next_session: 0,
            breakpoints: Breakpoints::default(),
            watches: Vec::new(),
            outbox: Vec::new(),
            dirty: false,
            state_file: None,
            root: PathBuf::new(),
            stops: 0,
            output: Vec::new(),
            flush_due: false,
            ready: Vec::new(),
            restart: None,
            open_line: None,
        }
    }
}

fn not_debugging() -> String {
    "There is no debug session.".into()
}

impl Debugger {
    pub fn set_spawner(&mut self, spawner: Box<dyn Spawner>) {
        self.spawner = spawner;
    }

    pub fn set_events(&mut self, events: Sender<Event>) {
        self.events = Some(events);
    }

    /// Reads the breakpoints and watches saved for the workspace `root`.
    pub fn open_workspace(&mut self, root: &Path, config_dir: Option<&Path>) {
        self.root = root.to_path_buf();
        self.state_file = config_dir.map(|d| d.join(breakpoints::STATE_FILE));
        let saved = self.state_file.as_deref().map(|f| breakpoints::load(f, root)).unwrap_or(Value::Null);
        self.breakpoints = Breakpoints::default();
        self.breakpoints.restore(&saved["breakpoints"]);
        self.watches = saved["watch"].as_array().into_iter().flatten().filter_map(|w| w.as_str().map(String::from)).collect();
    }

    fn save(&self) {
        let Some(file) = &self.state_file else { return };
        let state = json!({"breakpoints": self.breakpoints.saved(), "watch": self.watches});
        if let Err(e) = breakpoints::save(file, &self.root, state) {
            eprintln!("[debug] cannot save breakpoints: {e}");
        }
    }

    pub fn state(&self) -> DebugState {
        let session = self.session.as_ref();
        let watches = self
            .watches
            .iter()
            .enumerate()
            .map(|(i, expression)| {
                let value = session.and_then(|s| s.watch_values.get(i).cloned().flatten());
                DebugWatch {
                    expression: expression.clone(),
                    value: value.as_ref().and_then(|v| v.value.clone()),
                    error: value.as_ref().and_then(|v| v.error.clone()),
                    reference: value.map_or(0, |v| v.reference),
                }
            })
            .collect();
        DebugState {
            session: session.map(|s| DebugSession {
                name: s.launch.name.clone(),
                debug_type: s.launch.debug_type.clone(),
                state: s.state,
                reason: s.reason.clone(),
                supports_set_variable: s.supports("supportsSetVariable"),
            }),
            threads: session.map(|s| s.threads.clone()).unwrap_or_default(),
            thread_id: session.and_then(|s| s.thread_id),
            frames: session.map(|s| s.frames.clone()).unwrap_or_default(),
            frame_id: session.and_then(|s| s.frame_id),
            scopes: session.map(|s| s.scopes.clone()).unwrap_or_default(),
            watches,
            breakpoints: self.breakpoints.to_protocol(),
            stop: self.stops,
        }
    }

    /// What the main loop writes: replies, notifications, and the state
    /// when it changed.
    pub fn take_outbox(&mut self, docs: &HashMap<u32, Document>) -> Vec<Out> {
        let moved = self.breakpoints.track(docs);
        if !moved.is_empty() {
            self.save();
            for path in &moved {
                self.send_breakpoints(path);
            }
            self.dirty = true;
        }
        // Output that came first goes first: before an answer, such as
        // an evaluation's, and before a new state.
        if self.events.is_none() || self.dirty || !self.outbox.is_empty() {
            self.flush_output();
        }
        let mut out = std::mem::take(&mut self.ready);
        out.append(&mut self.outbox);
        if std::mem::take(&mut self.dirty) {
            out.push(Out::Note(Notification::DebugStateChanged(self.state())));
        }
        out
    }

    /// A line of the server's own: on a line of its own, ended.
    fn say(&mut self, category: &str, text: impl Into<String>) {
        let mut text = text.into();
        if self.open_line.as_deref() == Some(category) {
            text.insert(0, '\n');
        }
        if !text.ends_with('\n') {
            text.push('\n');
        }
        self.output(category, text);
    }

    /// Adds output for the next `Flush`: text of the category before it
    /// joins that.
    fn output(&mut self, category: &str, output: impl Into<String>) {
        let output = output.into();
        if !output.is_empty() {
            self.open_line = (!output.ends_with('\n')).then(|| category.to_string());
        }
        match self.output.last_mut() {
            Some(last) if last.category == category => last.output.push_str(&output),
            _ => self.output.push(DebugOutputParams { category: category.into(), output }),
        }
        if !self.flush_due
            && let Some(events) = &self.events
        {
            transport::flush_after(events, OUTPUT_SLICE);
            self.flush_due = true;
        }
    }

    /// Makes the gathered output ready to send, ahead of the outbox.
    fn flush_output(&mut self) {
        self.flush_due = false;
        for params in self.output.drain(..) {
            self.ready.push(Out::Note(Notification::DebugOutput(params)));
        }
    }

    /// Starts a session.
    fn start(&mut self, launch: Launch) -> Result<(), String> {
        if let Some(s) = &self.session {
            return Err(format!("{} is being debugged. Stop it first (Shift+F5).", s.launch.name));
        }
        let events = self.events.clone().ok_or("This server cannot run debug adapters.")?;
        self.next_session += 1;
        let id = self.next_session;
        let transport =
            self.spawner.start(&launch.adapter, &launch.cwd, id, events).map_err(|e| format!("The debug adapter did not start: {e}"))?;
        if launch.adapter.port == Some(0) && launch.adapter.program.is_some() {
            // The wait may be long: say what it is for.
            self.say("console", format!("Waiting for {} to say which port it listens on…", launch.debug_type));
        }
        let mut session = Session::new(id, launch, transport);
        let arguments = session::initialize_arguments(&session.launch.debug_type);
        session.request("initialize", arguments, Pending::Initialize);
        self.session = Some(session);
        self.dirty = true;
        Ok(())
    }

    /// Asks the adapter to end the session; it ends when the adapter
    /// answers, ends, or has had its time.
    fn disconnect(&mut self) {
        let Some(s) = &mut self.session else { return };
        if s.state == DebugRunState::Stopping {
            return;
        }
        s.state = DebugRunState::Stopping;
        let terminate = s.launch.request == "launch";
        s.request("disconnect", json!({"restart": false, "terminateDebuggee": terminate}), Pending::Disconnect);
        if let Some(events) = &self.events {
            transport::timeout_after(events, DISCONNECT_TIME, s.id);
        }
        self.dirty = true;
    }

    /// Ends the session now; starts it again for Restart.
    fn end(&mut self) {
        let Some(mut s) = self.session.take() else { return };
        s.stop_transport();
        for pending in s.pending.values() {
            if let Pending::Ui { ui, .. } = pending {
                self.outbox.push(Out::Reply(*ui, Err(server_error("The debug session ended.".into()))));
            }
        }
        if let Some(code) = s.exit_code {
            let category = if s.stopped_by_user { "console" } else { "important" };
            self.say(category, format!("{} ended with exit code {code}.", s.launch.name));
        }
        self.breakpoints.unverify();
        self.dirty = true;
        // The last words of the session come before its end.
        self.flush_output();
        if s.restart {
            self.restart = Some(s.launch.params);
        }
    }

    /// Shows what the adapter last printed for people, after it failed.
    fn last_words(&mut self) {
        let lines = self.session.as_ref().map(Session::last_lines).unwrap_or_default();
        if !lines.is_empty() {
            self.say("stderr", lines.join("\n"));
        }
    }

    /// The session failed: says why, and ends it.
    fn fail(&mut self, message: String) {
        self.say("important", message);
        if let Some(s) = &mut self.session {
            s.restart = false;
        }
        self.end();
    }

    pub fn shutdown(&mut self) {
        if let Some(s) = &mut self.session {
            s.restart = false;
            let terminate = s.launch.request == "launch";
            s.request("disconnect", json!({"restart": false, "terminateDebuggee": terminate}), Pending::Disconnect);
        }
        self.end();
    }

    /// Sends a file's breakpoints when the session takes them.
    fn send_breakpoints(&mut self, path: &Path) {
        let (arguments, ids) = self.breakpoints.arguments(path);
        let Some(s) = self.session.as_mut().filter(|s| s.configured) else { return };
        s.set_breakpoints(path.to_path_buf(), arguments, ids);
    }

    /// Breakpoints changed in `files`: saves them and tells the adapter.
    fn breakpoints_changed(&mut self, files: Vec<PathBuf>) {
        self.save();
        for path in files {
            self.send_breakpoints(&path);
        }
        self.dirty = true;
    }

    pub fn event(&mut self, incoming: Incoming) {
        let current = self.session.as_ref().map(|s| s.id);
        match incoming {
            Incoming::Message { session, message } if Some(session) == current => self.message(message),
            Incoming::Closed { session } if Some(session) == current => {
                let s = self.session.as_mut().expect("the current session");
                if s.state != DebugRunState::Stopping && !s.reported {
                    let name = s.launch.name.clone();
                    s.restart = false;
                    self.last_words();
                    self.say("important", format!("The debug adapter of {name} exited unexpectedly."));
                }
                self.end();
            }
            Incoming::Failed { session, message } if Some(session) == current => {
                self.last_words();
                self.fail(message)
            }
            Incoming::Flush => self.flush_output(),
            Incoming::Late { session, seq } if Some(session) == current => {
                let s = self.session.as_mut().expect("the current session");
                if let Some(Pending::Ui { ui, .. }) = s.pending.remove(&seq) {
                    self.outbox.push(Out::Reply(ui, Err(server_error("The debug adapter did not answer in time.".into()))));
                }
            }
            Incoming::Timeout { session }
                if Some(session) == current && self.session.as_ref().is_some_and(|s| s.state == DebugRunState::Stopping) =>
            {
                self.end()
            }
            // Late news of an earlier session.
            _ => {}
        }
    }

    fn message(&mut self, message: Value) {
        let body = message.get("body").cloned().unwrap_or(Value::Null);
        match message.get("type").and_then(Value::as_str) {
            Some("response") => {
                let Some(seq) = message.get("request_seq").and_then(Value::as_i64) else { return };
                let Some(pending) = self.session.as_mut().and_then(|s| s.pending.remove(&seq)) else { return };
                let result = match message.get("success").and_then(Value::as_bool) {
                    Some(true) => Ok(body),
                    _ => Err(session::error_text(&message)),
                };
                self.response(pending, result);
            }
            Some("event") => self.adapter_event(message.get("event").and_then(Value::as_str).unwrap_or(""), &body),
            Some("request") => {
                let seq = message.get("seq").and_then(Value::as_i64).unwrap_or(0);
                let command = message.get("command").and_then(Value::as_str).unwrap_or("").to_string();
                self.reverse_request(seq, &command, message.get("arguments").unwrap_or(&Value::Null));
            }
            _ => {}
        }
    }

    fn response(&mut self, pending: Pending, result: Result<Value, String>) {
        let Some(s) = self.session.as_mut() else { return };
        // What the state shows changes with the answers to the requests
        // for it; a UI request's answer goes to the UI alone.
        let shows = matches!(
            pending,
            Pending::Threads { .. }
                | Pending::StackTrace { .. }
                | Pending::Scopes { .. }
                | Pending::ScopeVariables { .. }
                | Pending::Watch { .. }
        );
        self.dirty |= shows;
        let generation = s.generation;
        let fresh = |g: u32| g == generation;
        match (pending, result) {
            (Pending::Initialize, Ok(body)) => {
                s.capabilities = body;
                let (request, arguments) = (s.launch.request.clone(), s.launch.arguments.clone());
                s.request(&request, arguments, Pending::Launch);
            }
            (Pending::Initialize | Pending::Launch, Err(e)) => {
                let message = format!("{}: {e}", s.launch.name);
                s.reported = true;
                self.fail(message);
            }
            (Pending::SetBreakpoints { path, ids, request }, Ok(body)) => {
                // An answer to an older request is about other breakpoints.
                if s.breakpoint_requests.get(&path) != Some(&request) {
                    return;
                }
                let answers = body.get("breakpoints").and_then(Value::as_array).cloned().unwrap_or_default();
                self.breakpoints.verified(&ids, &answers);
                self.dirty = true;
            }
            (Pending::Threads { generation }, Ok(body)) if fresh(generation) => {
                s.threads = session::threads(&body);
                if s.thread_id.is_none_or(|id| !s.threads.iter().any(|t| t.id == id)) {
                    s.thread_id = s.threads.first().map(|t| t.id).or(s.thread_id);
                }
                if let Some(thread) = s.thread_id {
                    let arguments = json!({"threadId": thread, "startFrame": 0, "levels": 50});
                    s.request("stackTrace", arguments, Pending::StackTrace { generation });
                }
            }
            (Pending::StackTrace { generation }, Ok(body)) if fresh(generation) => {
                s.frames = session::frames(&body);
                s.frame_id = s.frames.first().map(|f| f.id);
                self.stops += 1;
                self.load_frame();
            }
            (Pending::Scopes { generation }, Ok(body)) if fresh(generation) => {
                s.scopes = session::scopes(&body);
                let cheap: Vec<(usize, i64)> = s
                    .scopes
                    .iter()
                    .enumerate()
                    .filter(|(_, sc)| !sc.expensive && sc.reference > 0)
                    .map(|(i, sc)| (i, sc.reference))
                    .collect();
                for (index, reference) in cheap {
                    s.request("variables", json!({"variablesReference": reference}), Pending::ScopeVariables { generation, index });
                }
            }
            (Pending::ScopeVariables { generation, index }, Ok(body)) if fresh(generation) => {
                if let Some(scope) = s.scopes.get_mut(index) {
                    scope.variables = Some(session::variables(&body));
                }
            }
            (Pending::Watch { generation, index }, result) if fresh(generation) => {
                let value = match result {
                    Ok(body) => WatchValue {
                        value: Some(session::text(&body, "result").unwrap_or_default()),
                        error: None,
                        reference: body.get("variablesReference").and_then(Value::as_i64).unwrap_or(0),
                    },
                    Err(e) => WatchValue { value: None, error: Some(e), reference: 0 },
                };
                if let Some(slot) = s.watch_values.get_mut(index) {
                    *slot = Some(value);
                }
            }
            (Pending::Ui { ui, ask }, result) => {
                let reply = result.map_err(server_error).and_then(|body| ui_answer(&ask, &body));
                if matches!(ask, UiAsk::SetVariable { .. }) && reply.is_ok() {
                    s.generation += 1;
                    self.load_frame();
                }
                self.outbox.push(Out::Reply(ui, reply));
            }
            (Pending::Disconnect, _) => self.end(),
            (Pending::Other, Err(e)) => self.say("important", e),
            _ => {}
        }
    }

    /// Fetches the selected frame's scopes, their variables, and the
    /// watch values.
    fn load_frame(&mut self) {
        let watches = self.watches.clone();
        let Some(s) = self.session.as_mut() else { return };
        let Some(frame) = s.frame_id else { return };
        let generation = s.generation;
        // The old scopes show until the new ones come, so the view does not jump.
        s.request("scopes", json!({"frameId": frame}), Pending::Scopes { generation });
        s.watch_values = vec![None; watches.len()];
        for (index, expression) in watches.into_iter().enumerate() {
            let arguments = json!({"expression": expression, "frameId": frame, "context": "watch"});
            s.request("evaluate", arguments, Pending::Watch { generation, index });
        }
    }

    fn adapter_event(&mut self, name: &str, body: &Value) {
        // Output goes to the console only: no new state for it.
        self.dirty |= matches!(name, "initialized" | "stopped" | "continued" | "breakpoint" | "thread" | "capabilities");
        match name {
            "initialized" => {
                for path in self.breakpoints.files() {
                    let (arguments, ids) = self.breakpoints.arguments(&path);
                    if let Some(s) = self.session.as_mut() {
                        s.set_breakpoints(path, arguments, ids);
                    }
                }
                let Some(s) = self.session.as_mut() else { return };
                s.configured = true;
                // The filters on by default, as VS Code sets them: debugpy's
                // "uncaught", for one.
                let filters: Vec<Value> = s
                    .capabilities
                    .get("exceptionBreakpointFilters")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter(|f| f.get("default").and_then(Value::as_bool) == Some(true))
                    .filter_map(|f| f.get("filter").cloned())
                    .collect();
                s.request("setExceptionBreakpoints", json!({"filters": filters}), Pending::Other);
                if s.supports("supportsConfigurationDoneRequest") {
                    s.request("configurationDone", json!({}), Pending::Other);
                }
                if s.state == DebugRunState::Initializing {
                    s.state = DebugRunState::Running;
                }
            }
            "stopped" => {
                // A stopping session stays so until it ends or has had its time.
                let Some(s) = self.session.as_mut().filter(|s| s.state != DebugRunState::Stopping) else { return };
                s.running();
                s.state = DebugRunState::Stopped;
                s.reason = session::text(body, "description").or_else(|| session::text(body, "reason"));
                if let Some(thread) = body.get("threadId").and_then(Value::as_i64) {
                    s.thread_id = Some(thread);
                }
                let generation = s.generation;
                s.request("threads", Value::Null, Pending::Threads { generation });
            }
            "continued" => {
                if let Some(s) = self.session.as_mut().filter(|s| s.state != DebugRunState::Stopping) {
                    s.running();
                }
            }
            "output" => {
                let category = session::text(body, "category").unwrap_or_else(|| "console".into());
                if category != "telemetry" {
                    self.output(&category, session::text(body, "output").unwrap_or_default());
                }
            }
            "terminated" => self.disconnect(),
            "exited" => {
                if let Some(s) = self.session.as_mut() {
                    s.exit_code = body.get("exitCode").and_then(Value::as_i64);
                }
            }
            "breakpoint" => {
                if let Some(breakpoint) = body.get("breakpoint") {
                    self.breakpoints.changed(breakpoint);
                }
            }
            "thread" => {
                let Some(s) = self.session.as_mut() else { return };
                let Some(id) = body.get("threadId").and_then(Value::as_i64) else { return };
                match session::text(body, "reason").as_deref() {
                    Some("started") if !s.threads.iter().any(|t| t.id == id) => {
                        s.threads.push(DebugThread { id, name: format!("Thread {id}") })
                    }
                    Some("exited") => s.threads.retain(|t| t.id != id),
                    _ => {}
                }
            }
            "capabilities" => {
                let Some(s) = self.session.as_mut() else { return };
                if let (Some(caps), Some(have)) = (body.get("capabilities").and_then(Value::as_object), s.capabilities.as_object_mut()) {
                    have.extend(caps.clone());
                }
            }
            _ => {}
        }
    }

    fn reverse_request(&mut self, seq: i64, command: &str, arguments: &Value) {
        let root = self.root.display().to_string();
        let Some(s) = self.session.as_mut() else { return };
        if command != "runInTerminal" {
            s.respond(seq, command, Err(format!("vstui does not support {command}.")));
            return;
        }
        s.next_terminal += 1;
        let id = s.next_terminal;
        s.terminal_requests.insert(id, seq);
        let args =
            arguments.get("args").and_then(Value::as_array).into_iter().flatten().filter_map(|a| a.as_str().map(String::from)).collect();
        let env = arguments
            .get("env")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .map(|(k, v)| (k.clone(), v.as_str().map(String::from)))
            .collect();
        let params = DebugRunInTerminalParams {
            id,
            title: session::text(arguments, "title"),
            cwd: session::text(arguments, "cwd").unwrap_or(root),
            args,
            env,
        };
        self.outbox.push(Out::Note(Notification::DebugRunInTerminal(params)));
    }

    fn run_in_terminal_done(&mut self, params: DebugRunInTerminalDoneParams) -> Result<(), String> {
        let s = self.session.as_mut().ok_or_else(not_debugging)?;
        let seq = s.terminal_requests.remove(&params.id).ok_or("The adapter does not wait for that terminal.")?;
        let result = match params.error {
            None => Ok(json!({})),
            Some(e) => Err(e),
        };
        s.respond(seq, "runInTerminal", result);
        Ok(())
    }

    fn control(&mut self, action: DebugAction) -> Result<(), String> {
        let s = self.session.as_mut().ok_or_else(not_debugging)?;
        let command = match action {
            DebugAction::Continue => "continue",
            DebugAction::Next => "next",
            DebugAction::StepIn => "stepIn",
            DebugAction::StepOut => "stepOut",
            DebugAction::Pause => "pause",
        };
        match (action, s.state) {
            (DebugAction::Pause, DebugRunState::Running) => {}
            (DebugAction::Pause, _) => return Err("The program is not running.".into()),
            (_, DebugRunState::Stopped) => {}
            _ => return Err("The program is not paused.".into()),
        }
        let thread = s.thread().ok_or("The adapter named no thread.")?;
        s.request(command, json!({"threadId": thread}), Pending::Other);
        if action != DebugAction::Pause {
            s.running();
        }
        self.dirty = true;
        Ok(())
    }

    fn select_frame(&mut self, frame_id: i64) -> Result<(), String> {
        let s = self.session.as_mut().ok_or_else(not_debugging)?;
        if !s.frames.iter().any(|f| f.id == frame_id) {
            return Err(format!("There is no frame {frame_id}."));
        }
        s.frame_id = Some(frame_id);
        s.generation += 1;
        self.load_frame();
        self.dirty = true;
        Ok(())
    }

    /// Sends a request a UI request waits for. A hover waits a short
    /// time only; the rest wait for the answer or the end of the session.
    fn ask(&mut self, ui: u64, command: &str, arguments: Value, ask: UiAsk) -> Result<Value, RpcError> {
        let s = self.session.as_mut().ok_or_else(|| server_error(not_debugging()))?;
        let hover = matches!(ask, UiAsk::Hover { .. });
        let seq = s.request(command, arguments, Pending::Ui { ui, ask });
        if hover && let Some(events) = &self.events {
            transport::late_after(events, HOVER_TIME, s.id, seq);
        }
        Err(RpcError { code: crate::LATER, message: "answered later".into() })
    }

    fn evaluate(&mut self, ui: u64, expression: &str, context: &str, ask: UiAsk) -> Result<Value, RpcError> {
        let frame = self.session.as_ref().and_then(|s| s.frame_id);
        let mut arguments = json!({"expression": expression, "context": context});
        if let Some(frame) = frame {
            arguments["frameId"] = json!(frame);
        }
        self.ask(ui, "evaluate", arguments, ask)
    }

    fn set_watches(&mut self, expressions: Vec<String>) {
        self.watches = expressions.into_iter().map(|e| e.trim().to_string()).filter(|e| !e.is_empty()).collect();
        self.save();
        if let Some(s) = self.session.as_mut().filter(|s| s.state == DebugRunState::Stopped) {
            s.generation += 1;
            self.load_frame();
        }
        self.dirty = true;
    }
}

/// The UI's answer from the adapter's.
fn ui_answer(ask: &UiAsk, body: &Value) -> Result<Value, RpcError> {
    let reference = body.get("variablesReference").and_then(Value::as_i64).unwrap_or(0);
    match ask {
        UiAsk::Variables => to_json(DebugVariablesResult { variables: session::variables(body) }),
        UiAsk::Evaluate => to_json(DebugEvaluateResult {
            result: session::text(body, "result").unwrap_or_default(),
            var_type: session::text(body, "type"),
            reference,
        }),
        UiAsk::Hover { expression } => {
            to_json(DebugHoverResult { expression: expression.clone(), result: session::text(body, "result").unwrap_or_default() })
        }
        UiAsk::SetVariable { name } => to_json(DebugVariable {
            name: name.clone(),
            value: session::text(body, "value").unwrap_or_default(),
            var_type: session::text(body, "type"),
            reference,
            evaluate_name: None,
        }),
    }
}

/// The expression at a char of a line: a name with the names before it
/// joined by dots, such as `p.y`.
fn expression_at(line: &str, at: usize) -> Option<String> {
    let chars: Vec<char> = line.chars().collect();
    let word = |c: char| c.is_alphanumeric() || c == '_';
    let mut end = at.min(chars.len());
    while end < chars.len() && word(chars[end]) {
        end += 1;
    }
    let mut start = at.min(chars.len());
    while start > 0 && (word(chars[start - 1]) || chars[start - 1] == '.') {
        start -= 1;
    }
    let text: String = chars[start..end].iter().collect();
    let text = text.trim_matches('.').to_string();
    (!text.is_empty() && !text.starts_with(|c: char| c.is_ascii_digit())).then_some(text)
}

impl Server {
    /// Handles the `debug/*` requests.
    pub(crate) fn debug_request(&mut self, request: Request) -> Result<Value, RpcError> {
        let ui = self.request_id;
        let done = |r: Result<(), String>| r.map_err(server_error).and_then(|_| to_json(Empty {}));
        let missing = |id: u32| server_error(format!("There is no breakpoint {id}."));
        match request {
            Request::DebugConfigurations(_) => {
                let (configs, errors) = launch::read(&self.root);
                to_json(DebugConfigurationsResult { configurations: configs.into_iter().map(|c| c.info).collect(), errors })
            }
            Request::DebugOpenLaunchJson(_) => {
                let (path, created) = launch::open_or_create(&self.root).map_err(server_error)?;
                to_json(DebugLaunchFileResult { path: crate::real_path(&path).display().to_string(), created })
            }
            Request::DebugGetState(_) => to_json(self.debug.state()),
            Request::DebugStart(p) => self.debug_start(p).map_err(server_error).and_then(to_json),
            Request::DebugStop(_) => {
                let s = self.debug.session.as_mut().ok_or_else(|| server_error(not_debugging()))?;
                // A stop after a restart that has not happened yet wins.
                s.restart = false;
                s.stopped_by_user = true;
                self.debug.disconnect();
                to_json(Empty {})
            }
            Request::DebugRestart(_) => {
                let s = self.debug.session.as_mut().ok_or_else(|| server_error(not_debugging()))?;
                s.restart = true;
                s.stopped_by_user = true;
                self.debug.disconnect();
                to_json(Empty {})
            }
            Request::DebugControl(p) => done(self.debug.control(p.action)),
            Request::DebugSelectFrame(p) => done(self.debug.select_frame(p.frame_id)),
            Request::DebugVariables(p) => self.debug.ask(ui, "variables", json!({"variablesReference": p.reference}), UiAsk::Variables),
            Request::DebugEvaluate(p) => {
                let context = match p.context {
                    EvaluateContext::Repl => "repl",
                    EvaluateContext::Watch => "watch",
                    EvaluateContext::Hover => "hover",
                };
                self.debug.evaluate(ui, &p.expression, context, UiAsk::Evaluate)
            }
            Request::DebugHover(p) => {
                let doc = self.docs.get(&p.buffer_id).ok_or_else(|| crate::unknown_buffer(p.buffer_id))?;
                let text = doc.buffer().text();
                let head = match p.at {
                    Some(cell) => crate::language::pos_at_cell(doc, cell),
                    None => Some(doc.buffer().primary().head),
                };
                let expression = head
                    .and_then(|head| {
                        let line = text.char_to_line(head);
                        expression_at(&text.line(line).to_string(), head - text.line_to_char(line))
                    })
                    .ok_or_else(|| server_error("There is no expression at the cursor.".into()))?;
                self.debug.evaluate(ui, &expression.clone(), "hover", UiAsk::Hover { expression })
            }
            Request::DebugSetVariable(p) => {
                let supported = self.debug.session.as_ref().is_some_and(|s| s.supports("supportsSetVariable"));
                if !supported {
                    return Err(server_error("The debug adapter cannot change values.".into()));
                }
                let arguments = json!({"variablesReference": p.reference, "name": p.name, "value": p.value});
                self.debug.ask(ui, "setVariable", arguments, UiAsk::SetVariable { name: p.name })
            }
            Request::DebugToggleBreakpoint(p) => {
                let path = PathBuf::from(&p.path);
                self.debug.breakpoints.toggle(&path, p.line);
                self.debug.breakpoints_changed(vec![path]);
                to_json(Empty {})
            }
            Request::DebugSetBreakpoint(p) => {
                self.debug.breakpoints.set(&p);
                self.debug.breakpoints_changed(vec![PathBuf::from(&p.path)]);
                to_json(Empty {})
            }
            Request::DebugEnableBreakpoint(p) => {
                let file = self.debug.breakpoints.enable(p.id, p.enabled).ok_or_else(|| missing(p.id))?;
                self.debug.breakpoints_changed(vec![file]);
                to_json(Empty {})
            }
            Request::DebugRemoveBreakpoint(p) => {
                let file = self.debug.breakpoints.remove(p.id).ok_or_else(|| missing(p.id))?;
                self.debug.breakpoints_changed(vec![file]);
                to_json(Empty {})
            }
            Request::DebugRemoveAllBreakpoints(_) => {
                let files = self.debug.breakpoints.clear();
                self.debug.breakpoints_changed(files);
                to_json(Empty {})
            }
            Request::DebugSetWatches(p) => {
                self.debug.set_watches(p.expressions);
                to_json(Empty {})
            }
            Request::DebugRunInTerminalDone(p) => done(self.debug.run_in_terminal_done(p)),
            other => Err(server_error(format!("The server cannot handle {other:?}."))),
        }
    }

    pub(crate) fn debug_event(&mut self, incoming: Incoming) {
        self.debug.event(incoming);
        // Restart reads launch.json and finds the adapter again: either may
        // have changed (a new port, for one).
        if let Some(params) = self.debug.restart.take() {
            let name = params.name.clone();
            let problem = match self.debug_start(params) {
                Ok(DebugStartResult::Started { .. }) => None,
                // Restart keeps `preLaunchTaskDone`: the UI ran the task first.
                Ok(DebugStartResult::PreLaunchTask { .. }) => Some("its preLaunchTask did not run.".to_string()),
                Ok(DebugStartResult::Untrusted) => Some("The folder is not trusted.".to_string()),
                Ok(DebugStartResult::NeedsInputs { .. }) => Some("launch.json asks for new inputs: start it again (F5).".to_string()),
                Err(e) => Some(e),
            };
            if let Some(problem) = problem {
                self.debug.say("important", format!("{name} did not restart: {problem}"));
            }
        }
    }

    /// Starts a launch configuration, unless the folder is not trusted or
    /// inputs are needed first.
    fn debug_start(&mut self, params: DebugStartParams) -> Result<DebugStartResult, String> {
        if !self.current_trust().trusted {
            return Ok(DebugStartResult::Untrusted);
        }
        let (configs, _) = launch::read(&self.root);
        let config = configs
            .into_iter()
            .nth(params.index as usize)
            .filter(|c| c.info.name == params.name)
            .ok_or("launch.json changed: choose the configuration again.")?;
        let needed = variables::inputs_needed(&config.value, &config.inputs, &params.inputs).map_err(|e| e.to_string())?;
        if !needed.is_empty() {
            return Ok(DebugStartResult::NeedsInputs { inputs: needed });
        }
        let ctx = self.var_context(params.buffer_id, params.inputs.clone());
        let mut value = config.value.clone();
        let tasks = task_labels(&mut value, &ctx).map_err(|e| format!("{}: {e}", config.info.name))?;
        let mut arguments = variables::substitute_json(&value, &ctx).map_err(|e| format!("{}: {e}", config.info.name))?;
        if config.info.request == "launch" {
            launch_paths(&mut arguments, &self.root, &config.info.debug_type);
        }
        if let Some(s) = &self.debug.session {
            return Err(format!("{} is being debugged. Stop it first (Shift+F5).", s.launch.name));
        }
        if let Some(label) = tasks.pre_launch.filter(|_| !params.pre_launch_task_done) {
            return Ok(DebugStartResult::PreLaunchTask { label });
        }
        let adapter = self.debug_adapter(&config.info.debug_type)?;
        let launch = Launch {
            name: config.info.name,
            debug_type: config.info.debug_type,
            request: config.info.request,
            arguments,
            adapter,
            cwd: self.adapter_cwd(),
            params,
        };
        self.debug.start(launch)?;
        Ok(DebugStartResult::Started {
            post_debug_task: tasks.post_debug,
            pre_restart_task: tasks.pre_restart,
            post_restart_task: tasks.post_restart,
        })
    }

    /// The adapter of a debug type, with its program found. With port 0
    /// the adapter picks its port and prints it.
    fn debug_adapter(&self, debug_type: &str) -> Result<Adapter, String> {
        let config = adapters::adapter_for(debug_type, &self.settings.effective().debug_adapters)?;
        let port = config.port;
        let with_port = |s: &String| port.map_or_else(|| s.clone(), |p| s.replace("${port}", &p.to_string()));
        let Some((program, args)) = config.command.split_first() else {
            return Ok(Adapter { program: None, args: Vec::new(), port });
        };
        let found = std::iter::once(program).chain(&config.fallbacks).find_map(|p| self.debug.spawner.find(p)).ok_or_else(|| {
            format!("The debug adapter {program} was not found. Install it, or set vstui.debugAdapters in the user settings.")
        })?;
        Ok(Adapter { program: Some(found), args: args.iter().map(with_port).collect(), port })
    }

    /// Where adapters run: never in the workspace, whose files must not
    /// stand in for an adapter's own (`python3 -m debugpy.adapter` imports
    /// from its working folder first). The user config folder, else `/`.
    fn adapter_cwd(&self) -> PathBuf {
        self.config_dir.clone().filter(|d| d.is_dir()).unwrap_or_else(|| PathBuf::from("/"))
    }

    /// What `${…}` variables are made of: the workspace, the active
    /// editor, the environment, the settings and the inputs.
    fn var_context(&self, buffer: Option<u32>, inputs: BTreeMap<String, String>) -> VarContext {
        let doc = buffer.and_then(|id| self.docs.get(&id)).filter(|d| !d.is_virtual());
        let (line, selected_text) = match doc {
            Some(doc) => {
                let b = doc.buffer();
                let sel = b.primary();
                let (start, end) = (sel.anchor.min(sel.head), sel.anchor.max(sel.head));
                (Some(b.text().char_to_line(sel.head) as u32 + 1), Some(b.text().slice(start..end).to_string()))
            }
            None => (None, None),
        };
        let settings = self.settings.state().effective.into_iter().filter_map(|(k, v)| Some((k, serde_json::to_value(v).ok()?))).collect();
        let home = self.home.clone().or_else(|| std::env::var_os("HOME").map(PathBuf::from));
        VarContext {
            workspace_folder: self.root.clone(),
            file: doc.map(|d| d.path().to_path_buf()),
            line,
            selected_text,
            env: std::env::vars().collect(),
            cwd: std::env::current_dir().unwrap_or_else(|_| self.root.clone()),
            home,
            settings,
            inputs,
            commands: BTreeMap::new(),
        }
    }

    /// The debugger's replies and notifications after a step.
    pub(crate) fn debug_outbox(&mut self) -> Vec<Out> {
        self.debug.take_outbox(&self.docs)
    }
}

/// The adapter runs outside the workspace (see `adapter_cwd`), so the
/// paths of a launch are made absolute here: a relative `cwd` against the
/// workspace, a relative `program` against the cwd when it is a path
/// there (else it may be a module or package name, and stays). Without a
/// `cwd` the program runs in the workspace, as VS Code's debug extensions
/// default it; Go in the program's folder, as vscode-go does.
fn launch_paths(arguments: &mut Value, root: &Path, debug_type: &str) {
    let Some(object) = arguments.as_object_mut() else { return };
    let told = object.get("cwd").and_then(Value::as_str).map(|c| plain(&root.join(c)));
    let base = told.clone().unwrap_or_else(|| root.to_path_buf());
    let program = object.get("program").and_then(Value::as_str).map(|p| {
        let path = Path::new(p);
        let there = plain(&base.join(path));
        if path.is_relative() && there.exists() { there } else { path.to_path_buf() }
    });
    if let Some(program) = &program {
        object.insert("program".into(), json!(program.display().to_string()));
    }
    let cwd = told.unwrap_or_else(|| match program.filter(|p| debug_type == "go" && p.is_absolute() && p.exists()) {
        Some(p) if p.is_dir() => p,
        Some(p) => p.parent().map_or_else(|| root.to_path_buf(), Path::to_path_buf),
        None => root.to_path_buf(),
    });
    object.insert("cwd".into(), json!(cwd.display().to_string()));
}

/// A configuration's tasks (`preLaunchTask`, `postDebugTask`,
/// `preRestartTask`, `postRestartTask`), resolved.
struct TaskLabels {
    pre_launch: Option<String>,
    post_debug: Option<String>,
    pre_restart: Option<String>,
    post_restart: Option<String>,
}

/// Takes the task labels out of a configuration and resolves them, as VS
/// Code does; `${defaultBuildTask}` stays for the UI, which knows the tasks.
/// The adapter gets the configuration without them.
fn task_labels(value: &mut Value, ctx: &variables::VarContext) -> Result<TaskLabels, variables::VarError> {
    let mut take = |key: &str| -> Result<Option<String>, variables::VarError> {
        let Some(label) = value.as_object_mut().and_then(|o| o.remove(key)) else { return Ok(None) };
        match label.as_str() {
            None | Some("") => Ok(None),
            Some(DEFAULT_BUILD_TASK) => Ok(Some(DEFAULT_BUILD_TASK.into())),
            Some(label) => variables::substitute(label, ctx).map(Some),
        }
    };
    Ok(TaskLabels {
        pre_launch: take("preLaunchTask")?,
        post_debug: take("postDebugTask")?,
        pre_restart: take("preRestartTask")?,
        post_restart: take("postRestartTask")?,
    })
}

const DEFAULT_BUILD_TASK: &str = "${defaultBuildTask}";

/// A path without its `.` parts.
fn plain(path: &Path) -> PathBuf {
    path.components().filter(|c| !matches!(c, std::path::Component::CurDir)).collect()
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    fn the_expression_at_a_char_takes_names_before_it_with_dots() {
        let line = "int x = p.y + count_2;";
        assert_eq!(expression_at(line, 10).as_deref(), Some("p.y"));
        assert_eq!(expression_at(line, 9).as_deref(), Some("p"));
        assert_eq!(expression_at(line, 16).as_deref(), Some("count_2"));
        assert_eq!(expression_at(line, 6), None);
        assert_eq!(expression_at("x = 42", 5), None);
    }
}
