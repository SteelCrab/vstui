//! One language server: its connection, requests in flight, capabilities
//! and the documents it was told about.

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::time::Instant;

use ropey::Rope;
use serde_json::{Value, json};
use vstui_protocol::{LanguageServerState, LanguageServerStatus};

use super::position::Encoding;
use super::transport::Transport;
use super::watchers::Registrations;
use crate::settings::ServerConfig;

/// What a request to the server was for.
#[derive(Debug, Clone)]
pub enum Pending {
    Initialize,
    Shutdown,
    /// A UI request waits for the answer.
    Ui {
        ui: u64,
        buffer: u32,
        ask: Asked,
    },
}

/// The UI requests that wait for a server's answer.
#[derive(Debug, Clone, PartialEq)]
pub enum Asked {
    Hover,
    Locations,
    /// `anchor`: the cursor when asked; `word`: where the word before it starts.
    Completion {
        anchor: usize,
        word: usize,
        prefix: String,
    },
    Resolve {
        result_id: u32,
        index: u32,
    },
    /// `word`: the name to show when the server gives no placeholder.
    PrepareRename {
        word: Option<String>,
    },
    /// `revision`: the document's when asked; an answer for another is
    /// dropped.
    Rename {
        revision: u64,
    },
    Format {
        revision: u64,
    },
    /// Formats, then saves with these clean-ups.
    FormatOnSave {
        trim: bool,
        final_newline: bool,
        revision: u64,
    },
    Symbols,
    FoldingRanges,
}

impl Asked {
    /// A newer request of the same kind makes an older one stale; for the
    /// kinds of one document (see `per_document`), of the same document.
    pub fn same_kind(&self, other: &Asked) -> bool {
        std::mem::discriminant(self) == std::mem::discriminant(other)
            && matches!(
                self,
                Asked::Hover | Asked::Locations | Asked::Completion { .. } | Asked::Resolve { .. } | Asked::Symbols | Asked::FoldingRanges
            )
    }

    /// A newer request makes only an older one of the same document stale:
    /// the UI asks for these of a document in the background.
    pub fn per_document(&self) -> bool {
        matches!(self, Asked::Symbols | Asked::FoldingRanges)
    }

    /// The UI waits on it, so it has a time limit.
    pub fn limited(&self) -> bool {
        matches!(
            self,
            Asked::PrepareRename { .. }
                | Asked::Rename { .. }
                | Asked::Format { .. }
                | Asked::FormatOnSave { .. }
                | Asked::Symbols
                | Asked::FoldingRanges
        )
    }

    /// Nobody waits on it: running out of time is not told.
    pub fn quiet(&self) -> bool {
        matches!(self, Asked::FoldingRanges)
    }

    /// The document revision the answer must be for.
    pub fn revision(&self) -> Option<u64> {
        match self {
            Asked::Rename { revision } | Asked::Format { revision } | Asked::FormatOnSave { revision, .. } => Some(*revision),
            _ => None,
        }
    }
}

/// A document as the server last heard of it.
#[derive(Debug, Clone)]
pub struct Synced {
    pub uri: String,
    pub language: String,
    pub version: i32,
    pub text: Rope,
    /// The document's revision `text` is from.
    pub revision: u64,
}

pub struct Client {
    /// Names the server for diagnostics; stays the same across restarts.
    pub id: u32,
    /// Names the current connection; a restart gets a new one, so late
    /// messages of the old process are told apart.
    pub conn: u32,
    /// The program's file name, such as `rust-analyzer`.
    pub name: String,
    pub config: ServerConfig,
    pub root: PathBuf,
    pub state: LanguageServerState,
    pub message: Option<String>,
    /// Work in progress by token, as shown: `Indexing — 3/7 40%`.
    pub progress: BTreeMap<String, String>,
    /// The title each progress token began with.
    pub progress_titles: BTreeMap<String, String>,
    pub transport: Option<Box<dyn Transport>>,
    next_request: i64,
    pub pending: HashMap<i64, Pending>,
    /// Messages held until the server answers `initialize`.
    queue: Vec<Value>,
    pub capabilities: Value,
    pub encoding: Encoding,
    /// Documents it serves, by buffer id.
    pub docs: BTreeMap<u32, Synced>,
    /// The languages it was started for.
    pub languages: Vec<String>,
    /// When it stopped by itself lately (see `restart_after_crash`).
    pub crashes: Vec<Instant>,
    /// Its `workspace/didChangeWatchedFiles` registrations.
    pub watchers: Registrations,
    /// It waits for the workspace to be trusted.
    pub blocked: bool,
}

impl Client {
    pub fn new(id: u32, name: String, config: ServerConfig, root: PathBuf, language: String) -> Self {
        Self {
            id,
            conn: 0,
            name,
            config,
            root,
            state: LanguageServerState::Starting,
            message: None,
            progress: BTreeMap::new(),
            progress_titles: BTreeMap::new(),
            transport: None,
            next_request: 1,
            pending: HashMap::new(),
            queue: Vec::new(),
            capabilities: Value::Null,
            encoding: Encoding::Utf16,
            docs: BTreeMap::new(),
            languages: vec![language],
            crashes: Vec::new(),
            watchers: Registrations::default(),
            blocked: false,
        }
    }

    /// Takes a new connection; what was in flight on the old one is gone.
    pub fn connect(&mut self, conn: u32, transport: Box<dyn Transport>) {
        self.conn = conn;
        self.transport = Some(transport);
        self.state = LanguageServerState::Starting;
        self.message = None;
        self.progress.clear();
        self.progress_titles.clear();
        self.pending.clear();
        self.queue.clear();
        self.capabilities = Value::Null;
        self.encoding = Encoding::Utf16;
        self.watchers.clear();
        self.blocked = false;
    }

    /// Whether it can take requests now or after `initialize`.
    pub fn is_up(&self) -> bool {
        matches!(self.state, LanguageServerState::Starting | LanguageServerState::Running) && self.transport.is_some()
    }

    /// Sends a request; returns its id.
    pub fn request(&mut self, method: &str, params: Value, pending: Pending) -> i64 {
        let id = self.next_request;
        self.next_request += 1;
        self.pending.insert(id, pending);
        self.send(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}));
        id
    }

    pub fn notify(&mut self, method: &str, params: Value) {
        self.send(json!({"jsonrpc": "2.0", "method": method, "params": params}));
    }

    /// Answers a request of the server, at once even while it starts.
    pub fn respond(&mut self, id: Value, result: Result<Value, (i64, String)>) {
        let message = match result {
            Ok(result) => json!({"jsonrpc": "2.0", "id": id, "result": result}),
            Err((code, message)) => json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}}),
        };
        self.write(&message);
    }

    /// Writes a message, or holds it until the server is initialized.
    fn send(&mut self, message: Value) {
        let initialize = message.get("method").and_then(Value::as_str) == Some("initialize");
        if self.state == LanguageServerState::Starting && !initialize {
            self.queue.push(message);
            return;
        }
        self.write(&message);
    }

    fn write(&mut self, message: &Value) {
        let Some(transport) = &mut self.transport else { return };
        if let Err(e) = transport.send(message) {
            eprintln!("[{}] cannot send: {e}", self.name);
        }
    }

    /// The server answered `initialize`: sends `initialized` and what was
    /// held.
    pub fn initialized(&mut self, capabilities: Value) {
        self.encoding = Encoding::chosen(capabilities.get("positionEncoding").and_then(Value::as_str));
        self.capabilities = capabilities;
        self.state = LanguageServerState::Running;
        self.write(&json!({"jsonrpc": "2.0", "method": "initialized", "params": {}}));
        for message in std::mem::take(&mut self.queue) {
            self.write(&message);
        }
    }

    /// Closes the connection and ends the server.
    pub fn stop_transport(&mut self) {
        if let Some(mut transport) = self.transport.take() {
            transport.stop();
        }
    }

    /// Whether the server offers a feature, such as `hoverProvider`.
    pub fn has(&self, provider: &str) -> bool {
        self.capabilities.get(provider).is_some_and(|v| !v.is_null() && *v != Value::Bool(false))
    }

    /// `textDocumentSync`'s change kind: 0 none, 1 full, 2 incremental.
    pub fn sync_kind(&self) -> u64 {
        match self.capabilities.get("textDocumentSync") {
            Some(Value::Number(n)) => n.as_u64().unwrap_or(0),
            Some(sync) => sync.get("change").and_then(Value::as_u64).unwrap_or(0),
            None => 0,
        }
    }

    /// Whether `didSave` should be sent, and with the text.
    pub fn save_kind(&self) -> Option<bool> {
        match self.capabilities.get("textDocumentSync") {
            Some(Value::Number(_)) => Some(false),
            Some(sync) => match sync.get("save") {
                Some(Value::Bool(true)) => Some(false),
                Some(save @ Value::Object(_)) => Some(save.get("includeText").and_then(Value::as_bool).unwrap_or(false)),
                _ => None,
            },
            None => None,
        }
    }

    pub fn trigger_characters(&self) -> Vec<String> {
        let chars = self.capabilities.pointer("/completionProvider/triggerCharacters").and_then(Value::as_array);
        chars.map(|c| c.iter().filter_map(|c| c.as_str().map(String::from)).collect()).unwrap_or_default()
    }

    pub fn status(&self) -> LanguageServerStatus {
        LanguageServerStatus {
            name: self.name.clone(),
            languages: self.languages.clone(),
            root: self.root.display().to_string(),
            state: self.state,
            message: self.message.clone(),
            progress: self.progress.values().last().cloned(),
        }
    }
}
