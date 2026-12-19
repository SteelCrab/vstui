//! Language servers: vstui is their client (LSP). A server starts when the
//! first document of its language opens; documents are kept in sync; the
//! UI's language requests go to the server and its answers come back as
//! replies; diagnostics, progress and messages come as notifications.
//!
//! Positions the UI sees are lines and chars, as the editor counts them;
//! they are converted to the server's encoding here.

mod client;
mod convert;
mod edits;
mod features;
mod framing;
mod ids;
mod position;
mod snippet;
#[cfg(test)]
mod tests;
mod transport;
mod uri;
mod watchers;

use std::collections::{BTreeMap, HashMap};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::mpsc::Sender;
use std::time::{Duration, Instant};

use ropey::Rope;
use serde_json::{Value, json};
use vstui_core::buffer::Buffer;
use vstui_core::document::Document;
use vstui_protocol::*;

use crate::settings::{Effective, ServerConfig};
use crate::{Event, real_path, state};
use client::{Asked, Client, Pending, Synced};
/// For debug adapters, which frame their messages as language servers do.
pub(crate) use framing::{read_message, write_message};
use position::{Encoding, range_from_lsp, to_lsp};
use transport::Transport;
pub use snippet::plain as plain_snippet;
pub use transport::{Incoming, Processes, Spawner};
pub(crate) use transport::{kill_group, kill_group_only};

/// A server that stops by itself more than `CRASHES` times in
/// `CRASH_WINDOW` is not started again (as in VS Code).
const CRASHES: usize = 5;
const CRASH_WINDOW: Duration = Duration::from_secs(180);
/// How long a request the UI waits on (formatting, a save with
/// formatting, rename, symbols) may take, waiting for a starting server
/// included.
const ANSWER_LIMIT: Duration = Duration::from_secs(4);
const TIMED_OUT: &str = "The language server did not answer in time.";
/// JSON-RPC's code for a method the receiver does not have.
const METHOD_NOT_FOUND: i64 = -32601;

/// What the main loop writes to the UI.
#[derive(Debug)]
pub enum Out {
    Reply(u64, Result<Value, RpcError>),
    Note(Notification),
}

/// A UI request for a language feature.
pub enum Ask {
    Hover(HoverParams),
    Locations(LocationsParams),
    Completion(CompletionParams),
    Resolve(CompletionResolveParams),
    Apply(CompletionApplyParams),
    PrepareRename(BufferRef),
    Rename(RenameParams),
    Format {
        buffer: u32,
        tab_size: usize,
        insert_spaces: bool,
    },
    Symbols(BufferRef),
    FoldingRanges(BufferRef),
    Restart(LanguageRestartParams),
    /// A save with `editor.formatOnSave`.
    Save {
        buffer: u32,
        settings: Box<Effective>,
    },
    WorkspaceEdit(vstui_protocol::WorkspaceEditParams),
    CodeActions(CodeActionsParams),
    CodeActionApply(CodeActionApplyParams),
    SignatureHelp(SignatureHelpParams),
    DocumentHighlights(BufferRef),
    WorkspaceSymbols(WorkspaceSymbolsParams),
    WorkspaceSymbolResolve(WorkspaceSymbolResolveParams),
    SelectionRanges(BufferRef),
    /// `indent`: tab size and whether to indent with spaces.
    FormatRange {
        params: FormatRangeParams,
        indent: (usize, bool),
    },
    FormatOnType {
        params: FormatOnTypeParams,
        indent: (usize, bool),
    },
}

impl Ask {
    /// The buffer the request is about, when it needs its server running.
    fn buffer(&self) -> Option<u32> {
        match self {
            Ask::Hover(p) => Some(p.buffer_id),
            Ask::Locations(p) => Some(p.buffer_id),
            Ask::Completion(p) => Some(p.buffer_id),
            Ask::PrepareRename(p) | Ask::Symbols(p) | Ask::FoldingRanges(p) => Some(p.buffer_id),
            Ask::DocumentHighlights(p) | Ask::SelectionRanges(p) => Some(p.buffer_id),
            Ask::Rename(p) => Some(p.buffer_id),
            Ask::Format { buffer, .. } | Ask::Save { buffer, .. } => Some(*buffer),
            Ask::CodeActions(p) => Some(p.buffer_id),
            Ask::SignatureHelp(p) => Some(p.buffer_id),
            Ask::FormatRange { params, .. } => Some(params.buffer_id),
            Ask::FormatOnType { params, .. } => Some(params.buffer_id),
            Ask::Resolve(_)
            | Ask::Apply(_)
            | Ask::Restart(_)
            | Ask::WorkspaceEdit(_)
            | Ask::CodeActionApply(_)
            | Ask::WorkspaceSymbols(_)
            | Ask::WorkspaceSymbolResolve(_) => None,
        }
    }

    /// A request the UI makes in the background for a document: a newer
    /// one for the same document makes this one stale.
    fn gives_way_to(&self, newer: &Ask) -> bool {
        match (self, newer) {
            (Ask::Symbols(a), Ask::Symbols(b))
            | (Ask::FoldingRanges(a), Ask::FoldingRanges(b))
            | (Ask::DocumentHighlights(a), Ask::DocumentHighlights(b)) => a.buffer_id == b.buffer_id,
            (Ask::SignatureHelp(a), Ask::SignatureHelp(b)) => a.buffer_id == b.buffer_id,
            (Ask::CodeActions(a), Ask::CodeActions(b)) => a.buffer_id == b.buffer_id && a.trigger == b.trigger,
            _ => false,
        }
    }

    /// The UI waits on it, so it has a time limit.
    fn limited(&self) -> bool {
        !matches!(self, Ask::Hover(_) | Ask::Locations(_) | Ask::Completion(_) | Ask::Resolve(_) | Ask::Apply(_) | Ask::Restart(_))
    }

    /// Nobody waits on it: running out of time is not told.
    fn quiet(&self) -> bool {
        match self {
            Ask::FoldingRanges(_) | Ask::SignatureHelp(_) | Ask::DocumentHighlights(_) | Ask::FormatOnType { .. } => true,
            Ask::CodeActions(p) => p.trigger == CodeActionTrigger::Auto,
            _ => false,
        }
    }

    /// The answer when no server gave one.
    fn nothing(&self, docs: &HashMap<u32, Document>) -> Result<Value, RpcError> {
        let buffer_state = |id: u32| docs.get(&id).map_or_else(|| Err(crate::unknown_buffer(id)), |d| json_ok(state(id, d)));
        let not_formatted = |id: u32| {
            docs.get(&id).map_or_else(|| Err(crate::unknown_buffer(id)), |d| json_ok(FormatResult { formatted: false, state: state(id, d) }))
        };
        match self {
            Ask::FoldingRanges(_) => json_ok(FoldingRangesResult { ranges: None }),
            Ask::Format { buffer, .. } => buffer_state(*buffer),
            Ask::PrepareRename(_) => json_ok(PrepareRenameResult { placeholder: None, error: Some(TIMED_OUT.into()) }),
            Ask::Rename(_) => json_ok(EditResult { errors: vec![TIMED_OUT.into()], ..Default::default() }),
            Ask::Symbols(_) => json_ok(SymbolsResult { symbols: Vec::new() }),
            Ask::CodeActions(_) => json_ok(CodeActionsResult { result_id: 0, actions: Vec::new() }),
            Ask::SignatureHelp(_) => json_ok(SignatureHelpResult { signatures: Vec::new(), active_signature: 0, active_parameter: None }),
            Ask::DocumentHighlights(_) => json_ok(HighlightsResult { highlights: None }),
            Ask::SelectionRanges(_) => json_ok(SelectionRangesResult { selections: Vec::new(), ranges: None }),
            Ask::FormatRange { params, .. } => not_formatted(params.buffer_id),
            Ask::FormatOnType { params, .. } => not_formatted(params.buffer_id),
            _ => Ok(Value::Null),
        }
    }
}

/// The last completion list, kept so an item can be applied.
struct Completion {
    result_id: u32,
    buffer: u32,
    conn: u32,
    encoding: Encoding,
    items: Vec<Value>,
    /// The cursor when asked, and where the word before it starts.
    anchor: usize,
    word: usize,
}

pub struct Languages {
    spawner: Box<dyn Spawner>,
    /// Where connections send what they read; `None`: no servers start.
    events: Option<Sender<Event>>,
    deadlines: Option<Sender<(Instant, Incoming)>>,
    root: PathBuf,
    servers: BTreeMap<String, ServerConfig>,
    associations: Vec<(String, String)>,
    /// The user's settings.json, for `workspace/configuration`.
    user_settings: Option<PathBuf>,
    clients: Vec<Client>,
    next_id: u32,
    completion: Option<Completion>,
    next_result: u32,
    /// Diagnostics as servers sent them, by file and server.
    diagnostics: BTreeMap<PathBuf, BTreeMap<u32, (Encoding, Vec<Value>)>>,
    outbox: Vec<Out>,
    sent_status: Vec<LanguageServerStatus>,
    /// UI requests that wait for a starting server, as its features and
    /// position encoding are not known yet, with their time limits.
    waiting: Vec<(u64, Ask, Instant)>,
    answer_limit: Duration,
    /// The time limit of the UI request being handled.
    deadline: Instant,
    /// The workspace's trust; with Workspace Trust on, a server starts only
    /// in a folder of `trusted_folders`.
    trust: TrustState,
    trusted_folders: Vec<PathBuf>,
    /// The UI was told a server waits for trust.
    trust_asked: bool,
    /// The last buffer id given out: buffers the server opens and those
    /// edits open share the numbers.
    last_buffer: u32,
    /// The editor settings new documents take.
    editor: Option<Box<Effective>>,
    /// Buffers opened for an edit since the server last looked.
    opened: Vec<u32>,
    /// The latest code action lists, the newest last.
    action_lists: Vec<features::ActionList>,
    /// The last signature help, by buffer, for `activeSignatureHelp`.
    signature: Option<(u32, Value)>,
    /// Workspace symbol queries in flight.
    gathers: HashMap<u32, features::Gather>,
    symbol_list: Option<features::SymbolList>,
    changes: watchers::Changes,
    /// Ids for the diagnostics of other sources (extensions), by source;
    /// they share the numbers of servers, so they never collide.
    external: HashMap<String, u32>,
}

impl Languages {
    pub fn new(spawner: Box<dyn Spawner>) -> Self {
        Self {
            spawner,
            events: None,
            deadlines: None,
            root: PathBuf::new(),
            servers: BTreeMap::new(),
            associations: Vec::new(),
            user_settings: None,
            clients: Vec::new(),
            next_id: 1,
            completion: None,
            next_result: 1,
            diagnostics: BTreeMap::new(),
            outbox: Vec::new(),
            sent_status: Vec::new(),
            waiting: Vec::new(),
            answer_limit: ANSWER_LIMIT,
            deadline: Instant::now(),
            trust: TrustState { enabled: true, trusted: false, folder: String::new(), trusted_by: None },
            trusted_folders: Vec::new(),
            trust_asked: false,
            last_buffer: 0,
            editor: None,
            opened: Vec::new(),
            action_lists: Vec::new(),
            signature: None,
            gathers: HashMap::new(),
            symbol_list: None,
            changes: watchers::Changes::new(),
            external: HashMap::new(),
        }
    }

    #[cfg(test)]
    pub fn set_answer_limit(&mut self, limit: Duration) {
        self.answer_limit = limit;
    }

    /// Takes the workspace's trust and the trusted folders. Servers whose
    /// folder became trusted start; servers whose folder is no longer
    /// trusted stop.
    pub fn set_trust(&mut self, trust: TrustState, folders: Vec<PathBuf>, docs: &mut HashMap<u32, Document>) {
        if trust == self.trust && folders == self.trusted_folders {
            return;
        }
        let was = std::mem::replace(&mut self.trust, trust.clone());
        self.trusted_folders = folders;
        if (was.enabled, was.trusted) != (trust.enabled, trust.trusted) {
            self.outbox.push(Out::Note(Notification::WorkspaceTrustChanged(trust)));
        }
        if self.trust.trusted && !was.trusted {
            self.trust_asked = false;
        }
        for index in 0..self.clients.len() {
            let trusted = self.trusts(&self.clients[index].root);
            if self.clients[index].blocked && trusted {
                self.start(index, Some(docs));
            } else if !self.clients[index].blocked && !trusted {
                self.stop(index, docs);
                let message = self.restricted_message(index);
                let client = &mut self.clients[index];
                client.blocked = true;
                client.message = Some(message.to_string());
            }
        }
    }

    /// Whether a server may run in `folder`: Workspace Trust is off, or a
    /// trusted folder has it.
    fn trusts(&self, folder: &Path) -> bool {
        !self.trust.enabled || self.trusted_folders.iter().any(|f| folder.starts_with(f))
    }

    /// Why the server of `clients[index]` does not start.
    fn restricted_message(&self, index: usize) -> &'static str {
        match self.clients[index].root.starts_with(&self.root) {
            true => RESTRICTED,
            false => RESTRICTED_OUTSIDE,
        }
    }

    pub fn set_spawner(&mut self, spawner: Box<dyn Spawner>) {
        self.spawner = spawner;
    }

    pub fn set_events(&mut self, events: Sender<Event>) {
        self.deadlines = Some(transport::deadlines(events.clone()));
        self.events = Some(events);
    }

    pub fn set_root(&mut self, root: PathBuf) {
        self.root = root;
    }

    /// A new buffer id.
    pub fn new_buffer_id(&mut self) -> u32 {
        self.last_buffer += 1;
        self.last_buffer
    }

    /// Buffers an edit opened since the last call.
    pub fn take_opened(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.opened)
    }

    /// Takes new settings. Returns whether language ids may have changed.
    pub fn configure(&mut self, effective: &Effective, user_settings: Option<PathBuf>) -> bool {
        self.editor = Some(Box::new(effective.clone()));
        self.servers = effective.language_servers.clone();
        self.user_settings = user_settings;
        let changed = self.associations != effective.associations;
        self.associations = effective.associations.clone();
        changed
    }

    pub fn language_id(&self, path: &Path) -> Option<String> {
        ids::language_id(path, &self.root, &self.associations)
    }

    /// Gives every open document the language id of its path again; a
    /// document whose id changed moves to its new server. Returns them.
    pub fn relabel(&mut self, docs: &mut HashMap<u32, Document>) -> Vec<u32> {
        let mut ids: Vec<u32> = docs.keys().copied().collect();
        ids.sort_unstable();
        let mut changed = Vec::new();
        for id in ids {
            let Some(doc) = docs.get_mut(&id) else { continue };
            // Output and untitled buffers have no file to name their language.
            if doc.is_virtual() {
                continue;
            }
            let language = self.language_id(doc.path());
            if doc.language_id() != language.as_deref() {
                self.detach(id);
                doc.set_language_id(language);
                self.attach(id, doc);
                changed.push(id);
            }
        }
        changed
    }

    /// Tells the document's server about it, starting the server when it
    /// is the first document. Diagnostics reported before it opened show.
    pub fn attach(&mut self, buffer: u32, doc: &mut Document) {
        let Some(language) = doc.language_id().map(String::from) else { return };
        let Some(config) = self.servers.get(&language).cloned() else { return };
        if self.events.is_none() {
            return;
        }
        let index = match self.client_at(doc.path(), &config) {
            Ok(index) => index,
            Err(root) => {
                let program = &config.command[0];
                let name = Path::new(program).file_name().map_or(program.clone(), |n| n.to_string_lossy().into_owned());
                let id = self.next_id;
                self.next_id += 1;
                self.clients.push(Client::new(id, name, config, root, language.clone()));
                let index = self.clients.len() - 1;
                self.start(index, None);
                index
            }
        };
        if !self.clients[index].languages.contains(&language) {
            self.clients[index].languages.push(language.clone());
        }
        if self.clients[index].state == LanguageServerState::Missing {
            self.start(index, None);
        }
        let client = &mut self.clients[index];
        let synced =
            Synced { uri: uri::from_path(doc.path()), language, version: 1, text: doc.buffer().text().clone(), revision: doc.revision() };
        if client.is_up() {
            client.notify("textDocument/didOpen", did_open(&synced));
        }
        client.docs.insert(buffer, synced);
        let shown = self.doc_diagnostics(doc.path(), doc.buffer().text());
        doc.set_diagnostics(shown);
    }

    /// The client for a document at `path`, or `Err` with the folder a new
    /// one starts in. In the workspace: the project found by root markers,
    /// else the workspace. Outside it (a library's sources, system
    /// headers): a server whose folder has the file; else, when root
    /// markers find no project, any server of the same command, so going
    /// to a definition does not start a server per folder.
    fn client_at(&self, path: &Path, config: &ServerConfig) -> Result<usize, PathBuf> {
        let same = |c: &Client| c.config.command == config.command;
        let inside = path.starts_with(&self.root);
        let marked = marked_root(path, &self.root, &config.root_markers);
        let root = match (marked, inside) {
            (Some(root), _) => root,
            (None, true) => self.root.clone(),
            (None, false) => {
                let around = self.clients.iter().enumerate().filter(|(_, c)| same(c) && path.starts_with(&c.root));
                let nearest = around.max_by_key(|(_, c)| c.root.components().count()).map(|(i, _)| i);
                if let Some(index) = nearest.or_else(|| self.clients.iter().position(same)) {
                    return Ok(index);
                }
                path.parent().unwrap_or(&self.root).to_path_buf()
            }
        };
        self.clients.iter().position(|c| same(c) && c.root == root).ok_or(root)
    }

    /// The document closed.
    pub fn detach(&mut self, buffer: u32) {
        for client in &mut self.clients {
            if let Some(synced) = client.docs.remove(&buffer)
                && client.is_up()
            {
                client.notify("textDocument/didClose", json!({"textDocument": {"uri": synced.uri}}));
            }
        }
        if self.completion.as_ref().is_some_and(|c| c.buffer == buffer) {
            self.completion = None;
        }
    }

    /// Starts the server of `clients[index]` on a new connection and opens
    /// its documents there, with their text from `docs` after a restart.
    fn start(&mut self, index: usize, docs: Option<&HashMap<u32, Document>>) {
        let Some(events) = self.events.clone() else { return };
        if !self.trusts(&self.clients[index].root) {
            let message = self.restricted_message(index);
            let client = &mut self.clients[index];
            client.state = LanguageServerState::Stopped;
            client.blocked = true;
            client.message = Some(message.to_string());
            // Trusting the workspace helps only a server inside it.
            if message == RESTRICTED && !self.trust_asked {
                self.trust_asked = true;
                self.outbox.push(Out::Note(Notification::WorkspaceTrustRequired(self.trust.clone())));
            }
            return;
        }
        let conn = self.next_id;
        self.next_id += 1;
        let client = &mut self.clients[index];
        client.blocked = false;
        let program = &client.config.command[0];
        let Some(path) = self.spawner.find(program) else {
            if client.state != LanguageServerState::Missing {
                eprintln!("language server {program} was not found on PATH");
            }
            client.state = LanguageServerState::Missing;
            client.message = Some(format!("{program} was not found. Install it or change vstui.languageServers."));
            return;
        };
        let transport = match self.spawner.spawn(&path, &client.config.command[1..], &client.root, conn, events) {
            Ok(transport) => transport,
            Err(e) => {
                eprintln!("cannot start {program}: {e}");
                client.state = LanguageServerState::Stopped;
                client.message = Some(format!("{program}: {e}"));
                return;
            }
        };
        client.connect(conn, transport);
        let params = initialize_params(&client.root, client.config.initialization_options.clone());
        client.request("initialize", params, Pending::Initialize);
        for (buffer, synced) in client.docs.iter_mut() {
            if let Some(doc) = docs.and_then(|d| d.get(buffer)) {
                synced.text = doc.buffer().text().clone();
                synced.revision = doc.revision();
            }
            synced.version = 1;
        }
        let opens: Vec<Value> = client.docs.values().map(did_open).collect();
        for open in opens {
            client.notify("textDocument/didOpen", open);
        }
    }

    /// Sends the changes of every document whose text changed since the
    /// server last heard of it.
    pub fn sync(&mut self, docs: &HashMap<u32, Document>) {
        // A starting server hears of changes once it runs: its sync kind
        // and encoding are not known before.
        for client in self.clients.iter_mut().filter(|c| c.state == LanguageServerState::Running && c.transport.is_some()) {
            let kind = client.sync_kind();
            let encoding = client.encoding;
            let mut changes = Vec::new();
            for (buffer, synced) in client.docs.iter_mut() {
                let Some(doc) = docs.get(buffer) else { continue };
                if doc.revision() == synced.revision {
                    continue;
                }
                let new = doc.buffer().text().clone();
                let change = match kind {
                    2 => {
                        let (start, old_end, new_end) = changed_range(&synced.text, &new);
                        let range = position::range_to_lsp(&synced.text, start..old_end, encoding);
                        json!({"range": range, "text": new.slice(start..new_end).to_string()})
                    }
                    _ => json!({"text": new.to_string()}),
                };
                synced.text = new;
                synced.revision = doc.revision();
                synced.version += 1;
                if kind != 0 {
                    changes.push(json!({"textDocument": {"uri": synced.uri, "version": synced.version}, "contentChanges": [change]}));
                }
            }
            for change in changes {
                client.notify("textDocument/didChange", change);
            }
        }
    }

    /// The document was saved.
    pub fn saved(&mut self, buffer: u32, docs: &HashMap<u32, Document>) {
        self.sync(docs);
        for client in &mut self.clients {
            let Some(include_text) = client.save_kind() else { continue };
            let Some(synced) = client.docs.get(&buffer) else { continue };
            let mut params = json!({"textDocument": {"uri": synced.uri}});
            if include_text {
                params["text"] = json!(synced.text.to_string());
            }
            if client.is_up() {
                client.notify("textDocument/didSave", params);
            }
        }
    }

    /// Files changed on disk: each server hears of the changes its
    /// registered watchers want, and nothing without them.
    pub fn files_changed(&mut self, paths: &[PathBuf]) {
        let changes: Vec<(&PathBuf, u8)> = paths.iter().map(|p| (p, self.changes.of(p))).collect();
        for client in self.clients.iter_mut().filter(|c| c.is_up()) {
            let wanted: Vec<Value> = changes
                .iter()
                .filter(|(p, change)| client.watchers.wants(p, &client.root, *change))
                .map(|(p, change)| json!({"uri": uri::from_path(p), "type": change}))
                .collect();
            if !wanted.is_empty() {
                client.notify("workspace/didChangeWatchedFiles", json!({"changes": wanted}));
            }
        }
    }

    /// A settings file changed: servers read their configuration again.
    pub fn settings_changed(&mut self) {
        for client in self.clients.iter_mut().filter(|c| c.state == LanguageServerState::Running) {
            client.notify("workspace/didChangeConfiguration", json!({"settings": null}));
        }
    }

    /// Asks every server to exit, and makes sure they do.
    pub fn shutdown(&mut self) {
        let mut stopping = Vec::new();
        for client in &mut self.clients {
            if client.is_up() {
                client.request("shutdown", Value::Null, Pending::Shutdown);
                client.notify("exit", Value::Null);
            }
            client.state = LanguageServerState::Stopped;
            if let Some(mut transport) = client.transport.take() {
                stopping.push(std::thread::spawn(move || transport.stop()));
            }
        }
        for thread in stopping {
            let _ = thread.join();
        }
    }

    /// Replies and notifications to write, with the servers' states when
    /// they changed.
    pub fn take_outbox(&mut self) -> Vec<Out> {
        let status: Vec<LanguageServerStatus> = self.clients.iter().map(Client::status).collect();
        if status != self.sent_status {
            self.sent_status = status.clone();
            self.outbox.push(Out::Note(Notification::LanguageStatus(LanguageStatusParams { servers: status })));
        }
        std::mem::take(&mut self.outbox)
    }

    /// Handles a UI request. `Some` is the answer now; else it comes later
    /// through the outbox.
    pub fn ask(&mut self, ui: u64, ask: Ask, docs: &mut HashMap<u32, Document>) -> Option<Result<Value, RpcError>> {
        let deadline = Instant::now() + self.answer_limit;
        self.ask_until(ui, ask, deadline, docs)
    }

    /// Handles a UI request that must be answered by `deadline`, when the
    /// UI waits on it.
    fn ask_until(&mut self, ui: u64, ask: Ask, deadline: Instant, docs: &mut HashMap<u32, Document>) -> Option<Result<Value, RpcError>> {
        self.sync(docs);
        self.deadline = deadline;
        if let Some(buffer) = ask.buffer()
            && self
                .clients
                .iter()
                .any(|c| c.docs.contains_key(&buffer) && c.state == LanguageServerState::Starting && c.transport.is_some())
        {
            if ask.limited()
                && let Some(timer) = &self.deadlines
            {
                let _ = timer.send((deadline, Incoming::Waited { ui }));
            }
            // An older wait of the same kind for the document is answered empty now.
            let (stale, waiting) = std::mem::take(&mut self.waiting).into_iter().partition(|(_, w, _)| w.gives_way_to(&ask));
            self.waiting = waiting;
            for (id, older, _) in stale {
                self.outbox.push(Out::Reply(id, older.nothing(docs)));
            }
            self.waiting.push((ui, ask, deadline));
            return None;
        }
        let missing = |id: u32| Some(Err(crate::unknown_buffer(id)));
        match ask {
            Ask::Hover(p) => {
                let Some(doc) = docs.get(&p.buffer_id) else { return missing(p.buffer_id) };
                let pos = match p.at {
                    Some(cell) => match pos_at_cell(doc, cell) {
                        Some(pos) => pos,
                        None => return Some(Ok(empty(&Asked::Hover))),
                    },
                    None => doc.buffer().primary().head,
                };
                self.send_ui(ui, p.buffer_id, ("textDocument/hover", "hoverProvider"), pos, json!({}), Asked::Hover)
            }
            Ask::Locations(p) => {
                let Some(doc) = docs.get(&p.buffer_id) else { return missing(p.buffer_id) };
                let pos = doc.buffer().primary().head;
                let method = match p.kind {
                    LocationKind::Definition => ("textDocument/definition", "definitionProvider"),
                    LocationKind::Declaration => ("textDocument/declaration", "declarationProvider"),
                    LocationKind::TypeDefinition => ("textDocument/typeDefinition", "typeDefinitionProvider"),
                    LocationKind::Implementation => ("textDocument/implementation", "implementationProvider"),
                    LocationKind::References => ("textDocument/references", "referencesProvider"),
                };
                let extra = match p.kind {
                    LocationKind::References => json!({"context": {"includeDeclaration": true}}),
                    _ => json!({}),
                };
                self.send_ui(ui, p.buffer_id, method, pos, extra, Asked::Locations)
            }
            Ask::Completion(p) => {
                let Some(doc) = docs.get(&p.buffer_id) else { return missing(p.buffer_id) };
                let text = doc.buffer().text();
                let anchor = doc.buffer().primary().head;
                let word = convert::word_start(text, anchor);
                let prefix = text.slice(word..anchor).to_string();
                let asked = Asked::Completion { anchor, word, prefix };
                let context = match &p.trigger_character {
                    Some(c) => {
                        let index = self.client_for(p.buffer_id, "completionProvider");
                        if !index.is_some_and(|i| self.clients[i].trigger_characters().contains(c)) {
                            return Some(Ok(empty(&asked)));
                        }
                        json!({"triggerKind": 2, "triggerCharacter": c})
                    }
                    None => json!({"triggerKind": 1}),
                };
                let method = ("textDocument/completion", "completionProvider");
                self.send_ui(ui, p.buffer_id, method, anchor, json!({"context": context}), asked)
            }
            Ask::Resolve(p) => self.resolve(ui, p),
            Ask::Apply(p) => Some(self.apply_completion(p, docs)),
            Ask::PrepareRename(p) => {
                let Some(doc) = docs.get(&p.buffer_id) else { return missing(p.buffer_id) };
                let pos = doc.buffer().primary().head;
                let word = convert::word_at(doc.buffer().text(), pos);
                let Some(index) = self.client_for(p.buffer_id, "renameProvider") else {
                    let error = Some("No language server can rename here.".to_string());
                    return Some(json_ok(PrepareRenameResult { placeholder: None, error }));
                };
                let client = &self.clients[index];
                if client.capabilities.pointer("/renameProvider/prepareProvider") != Some(&Value::Bool(true)) {
                    let error = word.is_none().then(|| "The element can't be renamed.".to_string());
                    return Some(json_ok(PrepareRenameResult { placeholder: word, error }));
                }
                let method = ("textDocument/prepareRename", "renameProvider");
                self.send_ui(ui, p.buffer_id, method, pos, json!({}), Asked::PrepareRename { word })
            }
            Ask::Rename(p) => {
                let Some(doc) = docs.get(&p.buffer_id) else { return missing(p.buffer_id) };
                let pos = doc.buffer().primary().head;
                let extra = json!({"newName": p.new_name});
                let asked = Asked::Rename { revision: doc.revision() };
                self.send_ui(ui, p.buffer_id, ("textDocument/rename", "renameProvider"), pos, extra, asked)
            }
            Ask::Format { buffer, tab_size, insert_spaces } => {
                let Some(doc) = docs.get(&buffer) else { return missing(buffer) };
                let extra = json!({"options": {"tabSize": tab_size, "insertSpaces": insert_spaces}});
                let method = ("textDocument/formatting", "documentFormattingProvider");
                let unchanged = json_ok(state(buffer, doc));
                let asked = Asked::Format { revision: doc.revision() };
                self.send_ui(ui, buffer, method, 0, extra, asked).map(|_| unchanged)
            }
            Ask::Symbols(p) => {
                let method = ("textDocument/documentSymbol", "documentSymbolProvider");
                self.send_ui(ui, p.buffer_id, method, 0, json!({}), Asked::Symbols)
            }
            Ask::FoldingRanges(p) => {
                let method = ("textDocument/foldingRange", "foldingRangeProvider");
                self.send_ui(ui, p.buffer_id, method, 0, json!({}), Asked::FoldingRanges)
            }
            Ask::Save { buffer, settings } => {
                let Some(revision) = docs.get(&buffer).map(Document::revision) else { return missing(buffer) };
                if self.format_before_save(ui, buffer, &settings, revision) {
                    return None;
                }
                Some(self.save_now(buffer, &settings, docs))
            }
            Ask::WorkspaceEdit(p) => Some(json_ok(self.apply_workspace_edit(&p.edit, Encoding::Utf16, docs, p.allow_outside))),
            Ask::CodeActions(p) => self.code_actions(ui, p, docs),
            Ask::CodeActionApply(p) => self.apply_action(ui, p, true, docs),
            Ask::SignatureHelp(p) => self.signature_help_ask(ui, p, docs),
            Ask::DocumentHighlights(p) => self.highlights_ask(ui, p, docs),
            Ask::WorkspaceSymbols(p) => self.workspace_symbols_ask(ui, p),
            Ask::WorkspaceSymbolResolve(p) => self.workspace_symbol_resolve(ui, p, docs),
            Ask::SelectionRanges(p) => self.selection_ranges_ask(ui, p, docs),
            Ask::FormatRange { params, indent } => self.format_range_ask(ui, params, indent, docs),
            Ask::FormatOnType { params, indent } => self.format_on_type_ask(ui, params, indent, docs),
            Ask::Restart(p) => {
                let indexes: Vec<usize> =
                    (0..self.clients.len()).filter(|&i| p.buffer_id.is_none_or(|b| self.clients[i].docs.contains_key(&b))).collect();
                for index in indexes {
                    self.restart(index, docs);
                }
                Some(json_ok(Empty {}))
            }
        }
    }

    /// Asks for the details of a completion item, when the server offers it.
    fn resolve(&mut self, ui: u64, p: CompletionResolveParams) -> Option<Result<Value, RpcError>> {
        let asked = Asked::Resolve { result_id: p.result_id, index: p.index };
        let now = Some(Ok(empty(&asked)));
        let Some(c) = self.completion.as_ref().filter(|c| c.result_id == p.result_id) else { return now };
        let Some(item) = c.items.get(p.index as usize).cloned() else { return now };
        let buffer = c.buffer;
        let Some(client) = self.clients.iter_mut().find(|cl| cl.conn == c.conn && cl.is_up()) else { return now };
        if client.capabilities.pointer("/completionProvider/resolveProvider") != Some(&Value::Bool(true)) {
            return now;
        }
        cancel_stale(client, &asked, buffer, &mut self.outbox);
        client.request("completionItem/resolve", item, Pending::Ui { ui, buffer, ask: asked });
        None
    }

    /// Saves a document without formatting it.
    fn save_now(&mut self, buffer: u32, settings: &Effective, docs: &mut HashMap<u32, Document>) -> Result<Value, RpcError> {
        let Some(doc) = docs.get_mut(&buffer) else { return Err(crate::unknown_buffer(buffer)) };
        let saved = crate::save_document(doc, settings.trim_trailing_whitespace, settings.insert_final_newline);
        let answer = saved.and_then(|_| json_ok(state(buffer, doc)));
        self.saved(buffer, docs);
        answer
    }

    /// Formats a document before it is saved; `false` when no server can,
    /// and the document is to be saved at once. The reply comes after the
    /// save.
    fn format_before_save(&mut self, ui: u64, buffer: u32, settings: &Effective, revision: u64) -> bool {
        let Some(index) = self.client_for(buffer, "documentFormattingProvider") else { return false };
        let client = &mut self.clients[index];
        let uri = client.docs[&buffer].uri.clone();
        let params =
            json!({"textDocument": {"uri": uri}, "options": {"tabSize": settings.tab_size, "insertSpaces": settings.insert_spaces}});
        let (trim, final_newline) = (settings.trim_trailing_whitespace, settings.insert_final_newline);
        let ask = Asked::FormatOnSave { trim, final_newline, revision };
        let request = client.request("textDocument/formatting", params, Pending::Ui { ui, buffer, ask });
        let conn = client.conn;
        self.limit(conn, request);
        true
    }

    /// Gives up on a request the UI waits on at the time limit of the UI
    /// request being handled.
    fn limit(&self, conn: u32, request: i64) {
        if let Some(timer) = &self.deadlines {
            let _ = timer.send((self.deadline, Incoming::Timeout { conn, request }));
        }
    }

    /// Answers a UI request that waited too long for its server to start:
    /// empty, and a save happens without formatting.
    fn give_up(&mut self, ask: Ask, docs: &mut HashMap<u32, Document>) -> Result<Value, RpcError> {
        // Nobody waits on folding ranges and the like: no message for them.
        if !ask.quiet() {
            self.tell(TIMED_OUT);
        }
        match ask {
            Ask::Save { buffer, settings } => self.save_now(buffer, &settings, docs),
            other => other.nothing(docs),
        }
    }

    /// Shows a message in the status bar.
    fn tell(&mut self, text: &str) {
        self.outbox.push(Out::Note(Notification::LanguageMessage(LanguageMessageParams { text: text.to_string(), error: false })));
    }

    /// The first running server of the buffer that offers `provider`.
    fn client_for(&self, buffer: u32, provider: &str) -> Option<usize> {
        self.clients.iter().position(|c| {
            c.docs.contains_key(&buffer) && c.state == LanguageServerState::Running && c.transport.is_some() && c.has(provider)
        })
    }

    /// Asks again what waited for servers that are now running or gone.
    fn retry_waiting(&mut self, docs: &mut HashMap<u32, Document>) {
        let starting = |l: &Self, buffer: u32| {
            l.clients.iter().any(|c| c.docs.contains_key(&buffer) && c.state == LanguageServerState::Starting && c.transport.is_some())
        };
        let (ready, waiting): (Vec<_>, Vec<_>) =
            std::mem::take(&mut self.waiting).into_iter().partition(|(_, ask, _)| !ask.buffer().is_some_and(|b| starting(self, b)));
        self.waiting = waiting;
        for (ui, ask, deadline) in ready {
            if let Some(answer) = self.ask_until(ui, ask, deadline, docs) {
                self.outbox.push(Out::Reply(ui, answer));
            }
        }
    }

    /// Sends a request (method, provider) about the position `pos` of a
    /// buffer for the UI. Without a server for it, the empty answer comes now.
    fn send_ui(
        &mut self,
        ui: u64,
        buffer: u32,
        method: (&str, &str),
        pos: usize,
        extra: Value,
        asked: Asked,
    ) -> Option<Result<Value, RpcError>> {
        let Some(index) = self.client_for(buffer, method.1) else { return Some(Ok(empty(&asked))) };
        let client = &mut self.clients[index];
        let synced = &client.docs[&buffer];
        let mut params = json!({"textDocument": {"uri": synced.uri}, "position": to_lsp(&synced.text, pos, client.encoding)});
        if let (Some(params), Some(extra)) = (params.as_object_mut(), extra.as_object()) {
            params.extend(extra.clone());
        }
        cancel_stale(client, &asked, buffer, &mut self.outbox);
        let limited = asked.limited();
        let request = client.request(method.0, params, Pending::Ui { ui, buffer, ask: asked });
        if limited {
            let conn = client.conn;
            self.limit(conn, request);
        }
        None
    }

    /// Stops a server and starts it again, as the person asked.
    fn restart(&mut self, index: usize, docs: &mut HashMap<u32, Document>) {
        self.stop(index, docs);
        self.clients[index].crashes.clear();
        if self.clients[index].blocked && !self.trust.trusted {
            return;
        }
        self.start(index, Some(docs));
    }

    /// Asks a server to exit and stops it, off the main loop; what was
    /// asked of it gets no answer.
    fn stop(&mut self, index: usize, docs: &mut HashMap<u32, Document>) {
        let client = &mut self.clients[index];
        if client.is_up() {
            client.request("shutdown", Value::Null, Pending::Shutdown);
            client.notify("exit", Value::Null);
        }
        client.state = LanguageServerState::Stopped;
        stop_later(client.transport.take());
        let pending: Vec<Pending> = client.pending.drain().map(|(_, p)| p).collect();
        let id = client.id;
        self.fail(pending, "The language server stopped.", docs);
        self.clear_diagnostics(id, docs);
    }

    /// Handles what a connection sent.
    pub fn event(&mut self, incoming: Incoming, docs: &mut HashMap<u32, Document>) {
        self.handle_incoming(incoming, docs);
        if !self.waiting.is_empty() {
            self.retry_waiting(docs);
        }
    }

    fn handle_incoming(&mut self, incoming: Incoming, docs: &mut HashMap<u32, Document>) {
        match incoming {
            Incoming::Message { conn, message } => {
                let Some(index) = self.clients.iter().position(|c| c.conn == conn && c.transport.is_some()) else { return };
                self.message(index, message, docs);
            }
            Incoming::Closed { conn } => {
                let Some(index) = self.clients.iter().position(|c| c.conn == conn && c.transport.is_some()) else { return };
                self.closed(index, docs);
            }
            Incoming::Timeout { conn, request } => {
                let Some(client) = self.clients.iter_mut().find(|c| c.conn == conn) else { return };
                let Some(pending) = client.pending.remove(&request) else { return };
                client.notify("$/cancelRequest", json!({"id": request}));
                eprintln!("[{}] request {request} took too long", client.name);
                if !matches!(&pending, Pending::Ui { ask, .. } if ask.quiet()) {
                    self.tell(TIMED_OUT);
                }
                self.fail(vec![pending], TIMED_OUT, docs);
            }
            Incoming::Waited { ui } => {
                let Some(at) = self.waiting.iter().position(|(id, _, _)| *id == ui) else { return };
                let (_, ask, _) = self.waiting.remove(at);
                let answer = self.give_up(ask, docs);
                self.outbox.push(Out::Reply(ui, answer));
            }
        }
    }

    fn message(&mut self, index: usize, message: Value, docs: &mut HashMap<u32, Document>) {
        let method = message.get("method").and_then(Value::as_str).map(String::from);
        let params = message.get("params").cloned().unwrap_or(Value::Null);
        match (method, message.get("id").cloned()) {
            (Some(method), Some(id)) => self.server_request(index, id, &method, params, docs),
            (Some(method), None) => self.server_notification(index, &method, params, docs),
            (None, Some(id)) => {
                let Some(id) = id.as_i64() else { return };
                let Some(pending) = self.clients[index].pending.remove(&id) else { return };
                let result = match message.get("error") {
                    Some(error) => Err(error.get("message").and_then(Value::as_str).unwrap_or("The request failed.").to_string()),
                    None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
                };
                self.response(index, pending, result, docs);
            }
            (None, None) => {}
        }
    }

    fn response(&mut self, index: usize, pending: Pending, result: Result<Value, String>, docs: &mut HashMap<u32, Document>) {
        let client = &mut self.clients[index];
        match pending {
            Pending::Initialize => match result {
                Ok(result) => {
                    client.initialized(result.get("capabilities").cloned().unwrap_or(json!({})));
                    // Changes made while it started were held back.
                    self.sync(docs);
                }
                Err(error) => {
                    eprintln!("[{}] initialize failed: {error}", client.name);
                    client.state = LanguageServerState::Stopped;
                    client.message = Some(error);
                    stop_later(client.transport.take());
                }
            },
            Pending::Shutdown => {}
            Pending::Ui { ui, buffer, ask } => {
                let (conn, encoding) = (client.conn, client.encoding);
                if let Asked::WorkspaceSymbols { gather } = ask {
                    self.gathered(gather, result.ok(), (conn, encoding), docs);
                    return;
                }
                if let Asked::CodeActionResolve { result_id, index, allow_outside } = ask {
                    // A failed resolve applies the action as it was.
                    if let Some(answer) = self.resolved_action(ui, (result_id, index, allow_outside), result.ok(), docs) {
                        self.outbox.push(Out::Reply(ui, answer));
                    }
                    return;
                }
                let answer = match result {
                    Ok(result) => self.answer(buffer, &ask, result, (conn, encoding), docs),
                    Err(error) => failed(&ask, buffer, &error, docs),
                };
                self.outbox.push(Out::Reply(ui, answer));
            }
        }
    }

    /// The UI's answer for a server's result, from the connection `conn`.
    fn answer(
        &mut self,
        buffer: u32,
        ask: &Asked,
        result: Value,
        (conn, encoding): (u32, Encoding),
        docs: &mut HashMap<u32, Document>,
    ) -> Result<Value, RpcError> {
        match ask {
            Asked::Hover => json_ok(convert::hover(&result)),
            Asked::Locations => {
                let locations = convert::locations(&result)
                    .into_iter()
                    .filter_map(|(target, range)| location_item(&target, &range, encoding, docs))
                    .collect();
                json_ok(LocationsResult { locations })
            }
            Asked::Completion { anchor, word, prefix } => {
                let (items, is_incomplete) = convert::completion_items(&result);
                let result_id = self.next_result;
                self.next_result += 1;
                let entries = items.iter().map(convert::completion_entry).collect();
                self.completion = Some(Completion { result_id, buffer, conn, encoding, items, anchor: *anchor, word: *word });
                json_ok(CompletionResult { result_id, items: entries, is_incomplete, prefix: prefix.clone() })
            }
            Asked::Resolve { result_id, index } => {
                if let Some(c) = self.completion.as_mut().filter(|c| c.result_id == *result_id)
                    && let Some(item) = c.items.get_mut(*index as usize)
                    && result.is_object()
                {
                    *item = result.clone();
                }
                let entry = convert::completion_entry(&result);
                json_ok(CompletionResolveResult { detail: entry.detail, documentation: entry.documentation })
            }
            Asked::PrepareRename { word } => {
                let Some(doc) = docs.get(&buffer) else { return Ok(empty(ask)) };
                let text = doc.buffer().text();
                let placeholder = match &result {
                    Value::Null => None,
                    r if r.get("placeholder").is_some() => r["placeholder"].as_str().map(String::from),
                    r if r.get("defaultBehavior").is_some() => word.clone(),
                    r => r
                        .get("range")
                        .or(Some(r))
                        .and_then(|range| range_from_lsp(text, range, encoding))
                        .map(|c| text.slice(c).to_string()),
                };
                let error = placeholder.is_none().then(|| "The element can't be renamed.".to_string());
                json_ok(PrepareRenameResult { placeholder, error })
            }
            _ if ask.revision().is_some_and(|r| docs.get(&buffer).is_some_and(|d| d.revision() != r)) => {
                let why = match ask {
                    Asked::Rename { .. } => "The document changed before the rename finished; nothing was renamed.",
                    _ => "The document changed before formatting finished; it was not formatted.",
                };
                if !ask.quiet() {
                    self.tell(why);
                }
                failed(ask, buffer, why, docs)
            }
            Asked::Rename { .. } => match result {
                Value::Null => json_ok(EditResult { errors: vec!["No result.".into()], ..Default::default() }),
                edit => json_ok(self.apply_workspace_edit(&edit, encoding, docs, false)),
            },
            Asked::RangeFormat { .. } | Asked::FormatOnType { .. } => {
                let Some(doc) = docs.get_mut(&buffer) else { return Err(crate::unknown_buffer(buffer)) };
                apply_text_edits(doc, &result, encoding);
                json_ok(FormatResult { formatted: true, state: state(buffer, doc) })
            }
            Asked::CodeActions { only, .. } => json_ok(self.code_actions_answer(&result, only.as_deref(), (conn, encoding))),
            // Its answer came through `response`.
            Asked::CodeActionResolve { .. } | Asked::WorkspaceSymbols { .. } => Ok(empty(ask)),
            Asked::ExecuteCommand { done } => json_ok(done.as_ref()),
            Asked::SignatureHelp => json_ok(self.signature_help_answer(buffer, &result)),
            Asked::DocumentHighlights => {
                let Some(doc) = docs.get(&buffer) else { return Ok(empty(ask)) };
                json_ok(Self::highlights_answer(&result, doc.buffer().text(), encoding))
            }
            Asked::WorkspaceSymbolResolve => json_ok(Self::workspace_symbol_resolved(&result, encoding, docs)),
            Asked::SelectionRanges { selections } => {
                let Some(doc) = docs.get(&buffer) else { return Ok(empty(ask)) };
                json_ok(Self::selection_ranges_answer(&result, selections, doc.buffer().text(), encoding))
            }
            Asked::Format { .. } => {
                let Some(doc) = docs.get_mut(&buffer) else { return Err(crate::unknown_buffer(buffer)) };
                apply_text_edits(doc, &result, encoding);
                json_ok(state(buffer, doc))
            }
            Asked::FormatOnSave { trim, final_newline, .. } => {
                let saved = docs.get_mut(&buffer).map(|doc| {
                    apply_text_edits(doc, &result, encoding);
                    crate::save_document(doc, *trim, *final_newline).map(|_| state(buffer, doc))
                });
                self.saved(buffer, docs);
                match saved {
                    Some(Ok(state)) => json_ok(state),
                    Some(Err(e)) => Err(e),
                    None => Err(crate::unknown_buffer(buffer)),
                }
            }
            Asked::Symbols => {
                let Some(doc) = docs.get(&buffer) else { return Ok(empty(ask)) };
                json_ok(SymbolsResult { symbols: convert::symbols(&result, doc.buffer().text(), encoding) })
            }
            // `null`: the server has none, and indentation folds; `[]`: nothing folds.
            Asked::FoldingRanges => {
                let Some(doc) = docs.get(&buffer).filter(|_| !result.is_null()) else { return Ok(empty(ask)) };
                json_ok(FoldingRangesResult { ranges: Some(convert::folding_ranges(&result, doc.buffer().text())) })
            }
        }
    }

    /// Answers UI requests that will get no answer from the server.
    fn fail(&mut self, pending: Vec<Pending>, why: &str, docs: &mut HashMap<u32, Document>) {
        let mut saves = Vec::new();
        for p in pending {
            let Pending::Ui { ui, buffer, ask } = p else { continue };
            if let Asked::WorkspaceSymbols { gather } = ask {
                self.gathered(gather, None, (0, Encoding::Utf16), docs);
                continue;
            }
            if matches!(ask, Asked::FormatOnSave { .. }) {
                saves.push(buffer);
            }
            self.outbox.push(Out::Reply(ui, failed(&ask, buffer, why, docs)));
        }
        for buffer in saves {
            self.saved(buffer, docs);
        }
    }

    /// A connection closed. A server that stopped by itself starts again,
    /// unless it stops too often (see `restart_after_crash`).
    fn closed(&mut self, index: usize, docs: &mut HashMap<u32, Document>) {
        let client = &mut self.clients[index];
        stop_later(client.transport.take());
        if client.state == LanguageServerState::Stopped {
            return;
        }
        let pending: Vec<Pending> = client.pending.drain().map(|(_, p)| p).collect();
        let again = restart_after_crash(&mut client.crashes, Instant::now());
        let (id, name, crashes) = (client.id, client.name.clone(), client.crashes.len());
        eprintln!("[{name}] stopped unexpectedly ({crashes} in {} minutes)", CRASH_WINDOW.as_secs() / 60);
        if !again {
            client.state = LanguageServerState::Crashed;
            client.message = Some(format!(
                "{name} stopped {crashes} times in {} minutes. Run Developer: Restart Language Server to start it again.",
                CRASH_WINDOW.as_secs() / 60
            ));
        }
        self.fail(pending, &format!("{name} stopped."), docs);
        self.clear_diagnostics(id, docs);
        if again {
            self.start(index, Some(docs));
        }
    }

    fn server_notification(&mut self, index: usize, method: &str, params: Value, docs: &mut HashMap<u32, Document>) {
        let client = &mut self.clients[index];
        match method {
            "textDocument/publishDiagnostics" => {
                let Some(path) = params.get("uri").and_then(Value::as_str).and_then(uri::to_path) else { return };
                let list = params.get("diagnostics").and_then(Value::as_array).cloned().unwrap_or_default();
                let path = real_path(&path);
                let (id, encoding) = (client.id, client.encoding);
                let entry = self.diagnostics.entry(path.clone()).or_default();
                match list.is_empty() {
                    true => entry.remove(&id),
                    false => entry.insert(id, (encoding, list)),
                };
                if entry.is_empty() {
                    self.diagnostics.remove(&path);
                }
                self.publish(&path, docs);
            }
            "window/logMessage" => {
                let message = params.get("message").and_then(Value::as_str).unwrap_or("");
                eprintln!("[{}] {message}", client.name);
            }
            "window/showMessage" => self.show_message(index, &params),
            "$/progress" => {
                let Some(token) = params.get("token").map(|t| t.to_string()) else { return };
                let value = params.get("value").cloned().unwrap_or(Value::Null);
                let text = |key: &str| value.get(key).and_then(Value::as_str).filter(|t| !t.is_empty()).map(String::from);
                match value.get("kind").and_then(Value::as_str) {
                    Some("begin") => {
                        client.progress.insert(token.clone(), text("title").unwrap_or_default());
                        client.progress_titles.insert(token.clone(), text("title").unwrap_or_default());
                    }
                    Some("end") => {
                        client.progress.remove(&token);
                        client.progress_titles.remove(&token);
                        return;
                    }
                    _ => {}
                }
                let title = client.progress_titles.get(&token).cloned().unwrap_or_default();
                let message = text("message").map(|m| format!(" — {m}")).unwrap_or_default();
                let percent = value.get("percentage").and_then(Value::as_u64).map(|p| format!(" {p}%")).unwrap_or_default();
                client.progress.insert(token, format!("{title}{message}{percent}").trim().to_string());
            }
            _ => {}
        }
    }

    fn show_message(&mut self, index: usize, params: &Value) {
        let client = &self.clients[index];
        let message = params.get("message").and_then(Value::as_str).unwrap_or("");
        let kind = params.get("type").and_then(Value::as_u64).unwrap_or(3);
        eprintln!("[{}] {message}", client.name);
        if kind <= 3 {
            let text = format!("{}: {message}", client.name);
            self.outbox.push(Out::Note(Notification::LanguageMessage(LanguageMessageParams { text, error: kind == 1 })));
        }
    }

    fn server_request(&mut self, index: usize, id: Value, method: &str, params: Value, docs: &mut HashMap<u32, Document>) {
        let result = match method {
            "workspace/configuration" => {
                let items = params.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
                let settings = self.user_settings.as_deref().map(read_settings).unwrap_or_default();
                let fallback = self.clients[index].config.initialization_options.clone();
                let values: Vec<Value> = items
                    .iter()
                    .map(|item| {
                        let section = item.get("section").and_then(Value::as_str).unwrap_or("");
                        section_of(&settings, section).or_else(|| fallback.clone()).unwrap_or(Value::Null)
                    })
                    .collect();
                Ok(Value::Array(values))
            }
            "client/registerCapability" | "client/unregisterCapability" => {
                // `unregisterations` is the protocol's spelling.
                let key = if method == "client/registerCapability" { "registrations" } else { "unregisterations" };
                let list = params.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
                let watchers = &mut self.clients[index].watchers;
                for r in list.iter().filter(|r| r.get("method").and_then(Value::as_str) == Some("workspace/didChangeWatchedFiles")) {
                    let id = r.get("id").and_then(Value::as_str).unwrap_or("");
                    match r.get("registerOptions") {
                        Some(options) if key == "registrations" => watchers.register(id, options),
                        _ => watchers.unregister(id),
                    }
                }
                Ok(Value::Null)
            }
            "window/workDoneProgress/create" => Ok(Value::Null),
            "workspace/applyEdit" => {
                let encoding = self.clients[index].encoding;
                let edit = params.get("edit").cloned().unwrap_or(Value::Null);
                let result = self.apply_workspace_edit(&edit, encoding, docs, false);
                let answer = match (result.errors.is_empty(), result.outside.is_empty()) {
                    (true, true) => json!({"applied": true}),
                    (_, false) => {
                        let why = "vstui does not change files outside the workspace folder for a language server.";
                        self.tell(why);
                        json!({"applied": false, "failureReason": why})
                    }
                    (false, true) => json!({"applied": false, "failureReason": result.errors.join("; ")}),
                };
                if !result.buffers.is_empty() {
                    self.outbox.push(Out::Note(Notification::LanguageEdited(LanguageEditedParams { buffers: result.buffers })));
                }
                Ok(answer)
            }
            "window/showMessageRequest" => {
                self.show_message(index, &params);
                Ok(Value::Null)
            }
            "workspace/workspaceFolders" => {
                let root = &self.clients[index].root;
                Ok(json!([{"uri": uri::from_path(root), "name": folder_name(root)}]))
            }
            m if m.ends_with("/refresh") => Ok(Value::Null),
            m => Err((METHOD_NOT_FOUND, format!("vstui does not handle {m}"))),
        };
        self.clients[index].respond(id, result);
    }

    /// The problems an extension's collection reports for a file; they
    /// show with the servers' problems, and an empty list takes them away.
    pub fn set_external_diagnostics(&mut self, p: SetDiagnosticsParams, docs: &mut HashMap<u32, Document>) {
        let next = &mut self.next_id;
        let id = *self.external.entry(p.source).or_insert_with(|| {
            *next += 1;
            *next - 1
        });
        let list: Vec<Value> = p
            .diagnostics
            .iter()
            .map(|d| {
                let severity = d.severity.min(3) + 1;
                json!({"range": d.range, "severity": severity, "message": d.message, "source": d.source, "code": d.code})
            })
            .collect();
        let path = real_path(Path::new(&p.path));
        let entry = self.diagnostics.entry(path.clone()).or_default();
        match list.is_empty() {
            true => entry.remove(&id),
            false => entry.insert(id, (Encoding::Utf16, list)),
        };
        if entry.is_empty() {
            self.diagnostics.remove(&path);
        }
        self.publish(&path, docs);
    }

    /// Diagnostics of a file, drawn in its open buffer, sent to the UI.
    fn publish(&mut self, path: &Path, docs: &mut HashMap<u32, Document>) {
        let open: Option<u32> = docs.iter().find(|(_, d)| d.path() == path).map(|(&id, _)| id);
        let text = match open {
            Some(id) => Some(docs[&id].buffer().text().clone()),
            None => read_text(path),
        };
        let mut problems: Vec<Problem> = Vec::new();
        for (encoding, list) in self.diagnostics.get(path).into_iter().flat_map(BTreeMap::values) {
            problems.extend(list.iter().filter_map(|d| convert::problem(d, text.as_ref(), *encoding)));
        }
        problems.sort_by_key(|p| (p.line, p.column, p.severity));
        let mut buffers = Vec::new();
        if let Some(id) = open
            && let Some(doc) = docs.get_mut(&id)
        {
            let shown = self.doc_diagnostics(path, doc.buffer().text());
            doc.set_diagnostics(shown);
            buffers.push(state(id, doc));
        }
        let path = path.display().to_string();
        self.outbox.push(Out::Note(Notification::LanguageDiagnostics(DiagnosticsParams { path, problems, buffers })));
    }

    /// The diagnostics to draw in a document with `text`.
    fn doc_diagnostics(&self, path: &Path, text: &Rope) -> Vec<vstui_core::diagnostic::Diagnostic> {
        let lists = self.diagnostics.get(path).into_iter().flat_map(BTreeMap::values);
        lists.flat_map(|(encoding, list)| list.iter().filter_map(|d| convert::diagnostic(d, text, *encoding))).collect()
    }

    /// Forgets what a server reported, as it stopped.
    fn clear_diagnostics(&mut self, client: u32, docs: &mut HashMap<u32, Document>) {
        let paths: Vec<PathBuf> = self.diagnostics.iter().filter(|(_, by)| by.contains_key(&client)).map(|(p, _)| p.clone()).collect();
        for path in paths {
            if let Some(by) = self.diagnostics.get_mut(&path) {
                by.remove(&client);
                if by.is_empty() {
                    self.diagnostics.remove(&path);
                }
            }
            self.publish(&path, docs);
        }
    }

    /// Applies a completion item: its edit, or its text over the word
    /// before the cursor, and its other edits (such as an import). Text
    /// typed after the list came moves the end of the edit along.
    fn apply_completion(&mut self, p: CompletionApplyParams, docs: &mut HashMap<u32, Document>) -> Result<Value, RpcError> {
        let doc = docs.get_mut(&p.buffer_id).ok_or_else(|| crate::unknown_buffer(p.buffer_id))?;
        let Some(c) = self.completion.as_ref().filter(|c| c.result_id == p.result_id && c.buffer == p.buffer_id) else {
            return json_ok(state(p.buffer_id, doc));
        };
        let Some(item) = c.items.get(p.index as usize) else { return json_ok(state(p.buffer_id, doc)) };
        let text = doc.buffer().text();
        let head = doc.buffer().primary().head;
        let typed = head.saturating_sub(c.anchor);
        let raw = convert::raw_insert_text(item);
        let is_snippet = convert::is_snippet(item);
        let new_text = if is_snippet { String::new() } else { raw.clone() };
        let edit_range = item.get("textEdit").and_then(|e| e.get("range").or_else(|| e.get("insert")));
        let main: Range<usize> = match edit_range.and_then(|r| range_from_lsp(text, r, c.encoding)) {
            Some(r) if r.end >= c.anchor => r.start..r.end + typed,
            Some(r) => r,
            None => c.word.min(head)..head,
        };
        let additional = item.get("additionalTextEdits").and_then(Value::as_array);
        let mut changes = additional.and_then(|edits| edits::ranges(text, edits, c.encoding).ok()).unwrap_or_default();
        changes.retain(|(r, _)| r.end <= main.start || r.start >= main.end);
        let at = changes.partition_point(|(r, _)| r.start < main.start);
        changes.insert(at, (main, new_text));
        doc.edit(|b| b.apply_edits(changes, Some(at)));
        if is_snippet {
            // The main edit removed the word; the snippet goes where it was,
            // in snippet mode.
            let head = doc.buffer().primary().head;
            let env = crate::snippets::env(Some(&self.root), p.clipboard.clone(), doc.language_id());
            doc.insert_snippet(head..head, &raw, &env);
        }
        json_ok(state(p.buffer_id, doc))
    }
}

impl Drop for Languages {
    fn drop(&mut self) {
        for client in &mut self.clients {
            client.state = LanguageServerState::Stopped;
            client.stop_transport();
        }
    }
}

fn json_ok(value: impl serde::Serialize) -> Result<Value, RpcError> {
    crate::json(value)
}

/// The answer to a request that got nothing.
fn empty(ask: &Asked) -> Value {
    let value = match ask {
        Asked::Hover => serde_json::to_value(HoverResult { text: String::new(), markdown: false }),
        Asked::Locations => serde_json::to_value(LocationsResult { locations: Vec::new() }),
        Asked::Completion { prefix, .. } => {
            serde_json::to_value(CompletionResult { result_id: 0, items: Vec::new(), is_incomplete: false, prefix: prefix.clone() })
        }
        Asked::Resolve { .. } => serde_json::to_value(CompletionResolveResult { detail: None, documentation: None }),
        Asked::PrepareRename { .. } => serde_json::to_value(PrepareRenameResult { placeholder: None, error: Some("No result.".into()) }),
        Asked::Rename { .. } => serde_json::to_value(EditResult { errors: vec!["No result.".into()], ..Default::default() }),
        Asked::Symbols => serde_json::to_value(SymbolsResult { symbols: Vec::new() }),
        Asked::FoldingRanges => serde_json::to_value(FoldingRangesResult { ranges: None }),
        Asked::CodeActions { .. } => serde_json::to_value(CodeActionsResult { result_id: 0, actions: Vec::new() }),
        Asked::CodeActionResolve { .. } => serde_json::to_value(CodeActionApplyResult {
            edit: EditResult { errors: vec!["No result.".into()], ..Default::default() },
            command: None,
        }),
        Asked::ExecuteCommand { done } => serde_json::to_value(done.as_ref()),
        Asked::SignatureHelp => serde_json::to_value(SignatureHelpResult { signatures: Vec::new(), active_signature: 0, active_parameter: None }),
        Asked::DocumentHighlights => serde_json::to_value(HighlightsResult { highlights: None }),
        Asked::WorkspaceSymbols { .. } => serde_json::to_value(WorkspaceSymbolsResult { result_id: 0, symbols: Vec::new() }),
        Asked::WorkspaceSymbolResolve => serde_json::to_value(WorkspaceSymbolResolveResult { symbol: None }),
        Asked::SelectionRanges { .. } => serde_json::to_value(SelectionRangesResult { selections: Vec::new(), ranges: None }),
        Asked::Format { .. } | Asked::FormatOnSave { .. } | Asked::RangeFormat { .. } | Asked::FormatOnType { .. } => Ok(Value::Null),
    };
    value.unwrap_or(Value::Null)
}

/// The answer to a request that failed: empty, the error for a rename,
/// and for a save without formatting, the save.
fn failed(ask: &Asked, buffer: u32, error: &str, docs: &mut HashMap<u32, Document>) -> Result<Value, RpcError> {
    match ask {
        Asked::PrepareRename { .. } => json_ok(PrepareRenameResult { placeholder: None, error: Some(error.to_string()) }),
        Asked::Rename { .. } => json_ok(EditResult { errors: vec![error.to_string()], ..Default::default() }),
        Asked::RangeFormat { .. } | Asked::FormatOnType { .. } => docs
            .get(&buffer)
            .map_or_else(|| Err(crate::unknown_buffer(buffer)), |doc| json_ok(FormatResult { formatted: false, state: state(buffer, doc) })),
        Asked::Format { .. } => docs.get(&buffer).map_or_else(|| Err(crate::unknown_buffer(buffer)), |doc| json_ok(state(buffer, doc))),
        Asked::FormatOnSave { trim, final_newline, .. } => {
            let doc = docs.get_mut(&buffer).ok_or_else(|| crate::unknown_buffer(buffer))?;
            crate::save_document(doc, *trim, *final_newline)?;
            json_ok(state(buffer, doc))
        }
        other => Ok(empty(other)),
    }
}

/// Drops an older request of the same kind (and document, for the kinds of
/// one document): it is answered empty and the server is told to cancel it.
fn cancel_stale(client: &mut Client, asked: &Asked, buffer: u32, outbox: &mut Vec<Out>) {
    let stale_for = |ask: &Asked, of: u32| ask.same_kind(asked) && (!asked.per_document() || of == buffer);
    let stale: Vec<i64> = client
        .pending
        .iter()
        .filter(|(_, p)| matches!(p, Pending::Ui { ask, buffer, .. } if stale_for(ask, *buffer)))
        .map(|(&id, _)| id)
        .collect();
    for id in stale {
        if let Some(Pending::Ui { ui, ask, .. }) = client.pending.remove(&id) {
            outbox.push(Out::Reply(ui, Ok(empty(&ask))));
        }
        client.notify("$/cancelRequest", json!({"id": id}));
    }
}

/// Applies `TextEdit`s to a document as one undo step; the cursor keeps
/// its place in the text.
fn apply_text_edits(doc: &mut Document, edits: &Value, encoding: Encoding) {
    let Some(list) = edits.as_array() else { return };
    match edits::ranges(doc.buffer().text(), list, encoding) {
        Ok(changes) if !changes.is_empty() => doc.edit(|b| b.apply_edits(changes, None)),
        Ok(_) => {}
        Err(e) => eprintln!("cannot apply edits: {e}"),
    }
}

/// Where an extension's provider is asked, in VS Code's positions: the
/// primary cursor, or the char at a cell under the mouse.
pub fn position_for_extensions(doc: &Document, at: Option<CellPosition>) -> LanguagePositionResult {
    let pos = match at {
        Some(cell) => pos_at_cell(doc, cell),
        None => Some(doc.buffer().primary().head),
    };
    let Some(pos) = pos else { return LanguagePositionResult { position: None, prefix: String::new() } };
    let text = doc.buffer().text();
    let word = convert::word_start(text, pos);
    LanguagePositionResult { position: Some(crate::documents::position(doc.buffer(), pos)), prefix: text.slice(word..pos).to_string() }
}

/// Puts an extension's completion item in place of the word before the
/// cursor, as one undo step; a snippet starts snippet mode.
pub fn insert_completion(doc: &mut Document, p: &InsertCompletionParams, root: &Path) {
    let head = doc.buffer().primary().head;
    let word = convert::word_start(doc.buffer().text(), head);
    if p.snippet {
        let env = crate::snippets::env(Some(root), p.clipboard.clone(), doc.language_id());
        return doc.insert_snippet(word..head, &p.text, &env);
    }
    doc.edit(|b| b.apply_edits(vec![(word..head, p.text.clone())], Some(0)));
}

/// Extensions' locations as the UI lists them.
pub fn describe_locations(locations: &[ExternalLocation], docs: &HashMap<u32, Document>) -> LocationsResult {
    let items = locations.iter().filter_map(|l| location_item(&l.uri, &json!(l.range), Encoding::Utf16, docs)).collect();
    LocationsResult { locations: items }
}

/// A location as the UI lists it, with its line for a preview.
fn location_item(target: &str, range: &Value, encoding: Encoding, docs: &HashMap<u32, Document>) -> Option<LocationItem> {
    let path = real_path(&uri::to_path(target)?);
    let open = docs.values().find(|d| d.path() == path).map(|d| d.buffer().text().clone());
    let (line, start, end, preview) = match open.or_else(|| read_text(&path)) {
        Some(text) => {
            let (line, start, end) = convert::on_one_line(&text, range_from_lsp(&text, range, encoding)?);
            let preview = text.line(line as usize).to_string();
            (line, start, end, preview.trim_end_matches(['\n', '\r']).trim_start().to_string())
        }
        None => {
            let n = |p: &str| range.pointer(p).and_then(Value::as_u64).map(|n| n as u32);
            (n("/start/line")?, n("/start/character")?, n("/end/character")?, String::new())
        }
    };
    Some(LocationItem { path: path.display().to_string(), line, start, end, preview })
}

/// A file's text as the editor would have it, for positions in files that
/// are not open. Large files are not read.
fn read_text(path: &Path) -> Option<Rope> {
    const MAX: u64 = 8 * 1024 * 1024;
    if std::fs::metadata(path).ok()?.len() > MAX {
        return None;
    }
    let content = std::fs::read_to_string(path).ok()?;
    Some(Buffer::new(&content).text().clone())
}

/// The char at a cell of the view; `None` past the end of its line.
pub(crate) fn pos_at_cell(doc: &Document, cell: CellPosition) -> Option<usize> {
    let buffer = doc.buffer();
    let line = doc.line_at_row(cell.row as usize);
    if line >= buffer.text().len_lines() {
        return None;
    }
    let col = doc.view.left + cell.col as usize;
    let pos = buffer.pos_at(line, col);
    let line_end = buffer.text().line_to_char(line) + buffer.line_len(line);
    (pos < line_end).then_some(pos)
}

/// The first and last chars that differ: `start..old_end` of `old` became
/// `start..new_end` of `new`.
pub(crate) fn changed_range(old: &Rope, new: &Rope) -> (usize, usize, usize) {
    let prefix = old.chars().zip(new.chars()).take_while(|(a, b)| a == b).count();
    let room = old.len_chars().min(new.len_chars()) - prefix;
    let (old_back, new_back) = (old.chars_at(old.len_chars()).reversed(), new.chars_at(new.len_chars()).reversed());
    let suffix = old_back.zip(new_back).take(room).take_while(|(a, b)| a == b).count();
    (prefix, old.len_chars() - suffix, new.len_chars() - suffix)
}

fn did_open(synced: &Synced) -> Value {
    json!({"textDocument": {"uri": synced.uri, "languageId": synced.language, "version": synced.version, "text": synced.text.to_string()}})
}

/// The project folder of `path`: the nearest folder above it with one of
/// `markers`, not above the workspace when the file is in it.
fn marked_root(path: &Path, workspace: &Path, markers: &[String]) -> Option<PathBuf> {
    let inside = path.starts_with(workspace);
    let mut folders = path.ancestors().skip(1).take_while(|dir| !inside || dir.starts_with(workspace));
    folders.find(|dir| markers.iter().any(|m| dir.join(m).exists())).map(Path::to_path_buf)
}

/// Counts a crash at `now`; whether the server starts again: not after
/// more than `CRASHES` crashes in `CRASH_WINDOW`.
fn restart_after_crash(crashes: &mut Vec<Instant>, now: Instant) -> bool {
    crashes.retain(|t| now.duration_since(*t) < CRASH_WINDOW);
    crashes.push(now);
    crashes.len() <= CRASHES
}

/// Stops a server's connection off the main loop: a server gets a moment
/// to exit before it is killed.
fn stop_later(transport: Option<Box<dyn Transport>>) {
    if let Some(mut transport) = transport {
        std::thread::spawn(move || transport.stop());
    }
}

/// The status of a server that waits for the workspace to be trusted.
const RESTRICTED: &str = "Restricted Mode: language servers start once you trust this folder.";
const RESTRICTED_OUTSIDE: &str = "Restricted Mode: language features are off for files outside trusted folders.";

fn folder_name(path: &Path) -> String {
    path.file_name().map_or_else(|| path.display().to_string(), |n| n.to_string_lossy().into_owned())
}

/// The members of a settings file: key and value.
fn read_settings(path: &Path) -> Vec<(String, Value)> {
    let Ok(text) = std::fs::read_to_string(path) else { return Vec::new() };
    let Ok(object) = crate::jsonc::parse(&text) else { return Vec::new() };
    object.members.into_iter().map(|m| (m.key, m.value)).collect()
}

/// A settings section as an object, as VS Code gives it: `a.b.c: 1` in
/// section `a` is `{"b": {"c": 1}}`. `None` when nothing is set in it.
fn section_of(settings: &[(String, Value)], section: &str) -> Option<Value> {
    let mut out = json!({});
    let mut found = false;
    for (key, value) in settings {
        if key == section {
            if let (Some(out), Some(value)) = (out.as_object_mut(), value.as_object()) {
                out.extend(value.clone());
                found = true;
            }
            continue;
        }
        let rest = match section {
            "" => Some(key.as_str()),
            _ => key.strip_prefix(section).and_then(|r| r.strip_prefix('.')),
        };
        let Some(rest) = rest else { continue };
        let parts: Vec<&str> = rest.split('.').collect();
        let mut at = &mut out;
        for part in &parts[..parts.len() - 1] {
            if !at.get(*part).is_some_and(Value::is_object) {
                at[*part] = json!({});
            }
            at = &mut at[*part];
        }
        at[parts[parts.len() - 1]] = value.clone();
        found = true;
    }
    found.then_some(out)
}

/// What vstui tells a server it can do.
fn initialize_params(root: &Path, options: Option<Value>) -> Value {
    let root_uri = uri::from_path(root);
    json!({
        "processId": std::process::id(),
        "clientInfo": {"name": "vstui", "version": env!("CARGO_PKG_VERSION")},
        "rootUri": root_uri,
        "rootPath": root.display().to_string(),
        "workspaceFolders": [{"uri": root_uri, "name": folder_name(root)}],
        "initializationOptions": options,
        "capabilities": {
            "general": {"positionEncodings": ["utf-8", "utf-16"]},
            "workspace": {
                "applyEdit": true,
                "workspaceEdit": {
                    "documentChanges": true,
                    "resourceOperations": ["create", "rename", "delete"],
                    "failureHandling": "abort",
                },
                "executeCommand": {"dynamicRegistration": false},
                "symbol": {
                    "symbolKind": {"valueSet": (1..=26).collect::<Vec<u32>>()},
                    "resolveSupport": {"properties": ["location.range"]},
                },
                "configuration": true,
                "workspaceFolders": true,
                "didChangeConfiguration": {"dynamicRegistration": false},
                "didChangeWatchedFiles": {"dynamicRegistration": true},
            },
            "textDocument": {
                "synchronization": {"didSave": true, "willSave": false, "willSaveWaitUntil": false, "dynamicRegistration": false},
                "hover": {"contentFormat": ["markdown", "plaintext"]},
                "completion": {
                    "completionItem": {
                        "snippetSupport": true,
                        "documentationFormat": ["markdown", "plaintext"],
                        "insertReplaceSupport": true,
                        "resolveSupport": {"properties": ["documentation", "detail"]},
                    },
                    "contextSupport": true,
                },
                "definition": {"linkSupport": true},
                "declaration": {"linkSupport": true},
                "typeDefinition": {"linkSupport": true},
                "implementation": {"linkSupport": true},
                "references": {},
                "documentSymbol": {"hierarchicalDocumentSymbolSupport": true},
                "foldingRange": {"lineFoldingOnly": true, "rangeLimit": 5000},
                "formatting": {},
                "rangeFormatting": {},
                "onTypeFormatting": {},
                "rename": {"prepareSupport": true},
                "publishDiagnostics": {"relatedInformation": false},
                "codeAction": {
                    "codeActionLiteralSupport": {"codeActionKind": {"valueSet": [
                        "", "quickfix", "refactor", "refactor.extract", "refactor.inline", "refactor.move", "refactor.rewrite",
                        "source", "source.organizeImports", "source.fixAll",
                    ]}},
                    "isPreferredSupport": true,
                    "disabledSupport": true,
                    "dataSupport": true,
                    "resolveSupport": {"properties": ["edit"]},
                },
                "signatureHelp": {
                    "signatureInformation": {
                        "documentationFormat": ["markdown", "plaintext"],
                        "parameterInformation": {"labelOffsetSupport": true},
                        "activeParameterSupport": true,
                    },
                    "contextSupport": true,
                },
                "documentHighlight": {},
                "selectionRange": {},
            },
            "window": {"workDoneProgress": true, "showMessage": {}},
        },
    })
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    fn changed_range_finds_the_differing_part() {
        let r = |a: &str, b: &str| changed_range(&Rope::from_str(a), &Rope::from_str(b));
        assert_eq!(r("abc", "abXc"), (2, 2, 3));
        assert_eq!(r("aaa", "aa"), (2, 3, 2));
        assert_eq!(r("한글", "한글"), (2, 2, 2));
        assert_eq!(r("", "x"), (0, 0, 1));
    }

    #[test]
    fn root_markers_find_the_nearest_project_folder() {
        let dir = tempfile::tempdir().unwrap();
        let w = dir.path();
        std::fs::create_dir_all(w.join("crate/src")).unwrap();
        std::fs::write(w.join("crate/Cargo.toml"), "").unwrap();
        let markers = ["Cargo.toml".to_string()];
        assert_eq!(marked_root(&w.join("crate/src/a.rs"), w, &markers), Some(w.join("crate")));
        assert_eq!(marked_root(&w.join("crate/src/a.rs"), w, &[]), None);
        assert_eq!(marked_root(&w.join("other/a.rs"), w, &markers), None);
        assert_eq!(marked_root(&w.join("x/a.rs"), &w.join("crate"), &markers), None, "outside: up to /");
    }

    #[test]
    fn crashes_count_within_three_minutes() {
        let start = Instant::now();
        let at = |secs: u64| start + Duration::from_secs(secs);
        let mut crashes = Vec::new();
        for i in 0..5 {
            assert!(restart_after_crash(&mut crashes, at(i * 10)), "crash {} restarts", i + 1);
        }
        assert!(!restart_after_crash(&mut crashes, at(50)), "the sixth crash in three minutes stops it");
        let mut rare = Vec::new();
        for i in 0..10 {
            assert!(restart_after_crash(&mut rare, at(i * 60)), "rare crashes always restart");
        }
    }

    #[test]
    fn settings_sections_nest_dotted_keys() {
        let settings = vec![("a.b.c".to_string(), json!(1)), ("a".to_string(), json!({"d": 2})), ("ab.x".to_string(), json!(3))];
        assert_eq!(section_of(&settings, "a"), Some(json!({"b": {"c": 1}, "d": 2})));
        assert_eq!(section_of(&settings, "a.b"), Some(json!({"c": 1})));
        assert_eq!(section_of(&settings, "z"), None);
    }
}
