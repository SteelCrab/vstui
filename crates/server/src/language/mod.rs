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
mod framing;
mod ids;
mod position;
mod snippet;
#[cfg(test)]
mod tests;
mod transport;
mod uri;

use std::collections::{BTreeMap, HashMap};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::mpsc::Sender;
use std::time::Duration;

use ropey::Rope;
use serde_json::{Value, json};
use vstui_core::buffer::Buffer;
use vstui_core::document::Document;
use vstui_protocol::*;

use crate::settings::{Effective, ServerConfig};
use crate::{Event, real_path, state};
use client::{Asked, Client, Pending, Synced};
use position::{Encoding, range_from_lsp, to_lsp};
pub use transport::{Incoming, Processes, Spawner};

/// Times a server is started again after it stops by itself.
const RESTARTS: u32 = 3;
/// How long a save waits for formatting.
const FORMAT_ON_SAVE_WAIT: Duration = Duration::from_millis(2000);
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
    Restart(LanguageRestartParams),
    /// A save with `editor.formatOnSave`.
    Save {
        buffer: u32,
        settings: Box<Effective>,
    },
}

impl Ask {
    /// The buffer the request is about, when it needs its server running.
    fn buffer(&self) -> Option<u32> {
        match self {
            Ask::Hover(p) => Some(p.buffer_id),
            Ask::Locations(p) => Some(p.buffer_id),
            Ask::Completion(p) => Some(p.buffer_id),
            Ask::PrepareRename(p) | Ask::Symbols(p) => Some(p.buffer_id),
            Ask::Rename(p) => Some(p.buffer_id),
            Ask::Format { buffer, .. } | Ask::Save { buffer, .. } => Some(*buffer),
            Ask::Resolve(_) | Ask::Apply(_) | Ask::Restart(_) => None,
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
    /// position encoding are not known yet.
    waiting: Vec<(u64, Ask)>,
}

impl Languages {
    pub fn new(spawner: Box<dyn Spawner>) -> Self {
        Self {
            spawner,
            events: None,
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
        }
    }

    pub fn set_spawner(&mut self, spawner: Box<dyn Spawner>) {
        self.spawner = spawner;
    }

    pub fn set_events(&mut self, events: Sender<Event>) {
        self.events = Some(events);
    }

    pub fn set_root(&mut self, root: PathBuf) {
        self.root = root;
    }

    /// Takes new settings. Returns whether language ids may have changed.
    pub fn configure(&mut self, effective: &Effective, user_settings: Option<PathBuf>) -> bool {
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
        let root = root_for(doc.path(), &self.root, &config.root_markers);
        let index = match self.clients.iter().position(|c| c.config.command == config.command && c.root == root) {
            Some(index) => index,
            None => {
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
        let conn = self.next_id;
        self.next_id += 1;
        let client = &mut self.clients[index];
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

    /// Files changed on disk: servers that asked to watch files hear of
    /// the ones under their folder.
    pub fn files_changed(&mut self, paths: &[PathBuf]) {
        for client in self.clients.iter_mut().filter(|c| c.watches_files && c.is_up()) {
            let changes: Vec<Value> = paths
                .iter()
                .filter(|p| p.starts_with(&client.root) && !p.components().any(|c| c.as_os_str() == ".git"))
                .map(|p| json!({"uri": uri::from_path(p), "type": if p.exists() { 2 } else { 3 }}))
                .collect();
            if !changes.is_empty() {
                client.notify("workspace/didChangeWatchedFiles", json!({"changes": changes}));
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
        self.sync(docs);
        if let Some(buffer) = ask.buffer()
            && self
                .clients
                .iter()
                .any(|c| c.docs.contains_key(&buffer) && c.state == LanguageServerState::Starting && c.transport.is_some())
        {
            self.waiting.push((ui, ask));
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
                self.send_ui(ui, p.buffer_id, ("textDocument/rename", "renameProvider"), pos, extra, Asked::Rename)
            }
            Ask::Format { buffer, tab_size, insert_spaces } => {
                let Some(doc) = docs.get(&buffer) else { return missing(buffer) };
                let extra = json!({"options": {"tabSize": tab_size, "insertSpaces": insert_spaces}});
                let method = ("textDocument/formatting", "documentFormattingProvider");
                let unchanged = json_ok(state(buffer, doc));
                self.send_ui(ui, buffer, method, 0, extra, Asked::Format).map(|_| unchanged)
            }
            Ask::Symbols(p) => {
                let method = ("textDocument/documentSymbol", "documentSymbolProvider");
                self.send_ui(ui, p.buffer_id, method, 0, json!({}), Asked::Symbols)
            }
            Ask::Save { buffer, settings } => {
                if self.format_before_save(ui, buffer, &settings) {
                    return None;
                }
                let Some(doc) = docs.get_mut(&buffer) else { return missing(buffer) };
                let saved = crate::save_document(doc, settings.trim_trailing_whitespace, settings.insert_final_newline);
                let answer = saved.and_then(|_| json_ok(state(buffer, doc)));
                self.saved(buffer, docs);
                Some(answer)
            }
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
        cancel_stale(client, &asked, &mut self.outbox);
        client.request("completionItem/resolve", item, Pending::Ui { ui, buffer, ask: asked });
        None
    }

    /// Formats a document before it is saved; `false` when no server can,
    /// and the document is to be saved at once. The reply comes after the
    /// save.
    fn format_before_save(&mut self, ui: u64, buffer: u32, settings: &Effective) -> bool {
        let Some(index) = self.client_for(buffer, "documentFormattingProvider") else { return false };
        let client = &mut self.clients[index];
        let uri = client.docs[&buffer].uri.clone();
        let params =
            json!({"textDocument": {"uri": uri}, "options": {"tabSize": settings.tab_size, "insertSpaces": settings.insert_spaces}});
        let ask = Asked::FormatOnSave { trim: settings.trim_trailing_whitespace, final_newline: settings.insert_final_newline };
        let request = client.request("textDocument/formatting", params, Pending::Ui { ui, buffer, ask });
        if let Some(events) = &self.events {
            transport::timeout(events, client.conn, request, FORMAT_ON_SAVE_WAIT);
        }
        true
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
            std::mem::take(&mut self.waiting).into_iter().partition(|(_, ask)| !ask.buffer().is_some_and(|b| starting(self, b)));
        self.waiting = waiting;
        for (ui, ask) in ready {
            if let Some(answer) = self.ask(ui, ask, docs) {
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
        cancel_stale(client, &asked, &mut self.outbox);
        client.request(method.0, params, Pending::Ui { ui, buffer, ask: asked });
        None
    }

    /// Stops a server and starts it again, as the person asked.
    fn restart(&mut self, index: usize, docs: &mut HashMap<u32, Document>) {
        let client = &mut self.clients[index];
        if client.is_up() {
            client.request("shutdown", Value::Null, Pending::Shutdown);
            client.notify("exit", Value::Null);
        }
        client.state = LanguageServerState::Stopped;
        client.stop_transport();
        client.crashes = 0;
        let pending: Vec<Pending> = client.pending.drain().map(|(_, p)| p).collect();
        let id = client.id;
        self.fail(pending, "The language server restarted.", docs);
        self.clear_diagnostics(id, docs);
        self.start(index, Some(docs));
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
                eprintln!("[{}] formatting took too long; saving without it", client.name);
                self.fail(vec![pending], "Formatting took too long.", docs);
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
                    client.stop_transport();
                }
            },
            Pending::Shutdown => {}
            Pending::Ui { ui, buffer, ask } => {
                let (conn, encoding) = (client.conn, client.encoding);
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
            Asked::Rename => match result {
                Value::Null => json_ok(EditResult { buffers: Vec::new(), files: 0, errors: vec!["No result.".into()] }),
                edit => json_ok(apply_workspace_edit(&edit, encoding, docs)),
            },
            Asked::Format => {
                let Some(doc) = docs.get_mut(&buffer) else { return Err(crate::unknown_buffer(buffer)) };
                apply_text_edits(doc, &result, encoding);
                json_ok(state(buffer, doc))
            }
            Asked::FormatOnSave { trim, final_newline } => {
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
        }
    }

    /// Answers UI requests that will get no answer from the server.
    fn fail(&mut self, pending: Vec<Pending>, why: &str, docs: &mut HashMap<u32, Document>) {
        let mut saves = Vec::new();
        for p in pending {
            let Pending::Ui { ui, buffer, ask } = p else { continue };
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
    /// up to `RESTARTS` times.
    fn closed(&mut self, index: usize, docs: &mut HashMap<u32, Document>) {
        let client = &mut self.clients[index];
        client.stop_transport();
        if client.state == LanguageServerState::Stopped {
            return;
        }
        let pending: Vec<Pending> = client.pending.drain().map(|(_, p)| p).collect();
        client.crashes += 1;
        let (id, name, crashes) = (client.id, client.name.clone(), client.crashes);
        eprintln!("[{name}] stopped unexpectedly ({crashes})");
        if crashes > RESTARTS {
            client.state = LanguageServerState::Crashed;
            client.message = Some(format!("{name} stopped {crashes} times. Run Developer: Restart Language Server to start it again."));
        }
        self.fail(pending, &format!("{name} stopped."), docs);
        self.clear_diagnostics(id, docs);
        if crashes <= RESTARTS {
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
            "client/registerCapability" => {
                let registrations = params.get("registrations").and_then(Value::as_array).cloned().unwrap_or_default();
                if registrations.iter().any(|r| r.get("method").and_then(Value::as_str) == Some("workspace/didChangeWatchedFiles")) {
                    self.clients[index].watches_files = true;
                }
                Ok(Value::Null)
            }
            "client/unregisterCapability" | "window/workDoneProgress/create" => Ok(Value::Null),
            "workspace/applyEdit" => {
                let encoding = self.clients[index].encoding;
                let edit = params.get("edit").cloned().unwrap_or(Value::Null);
                let result = apply_workspace_edit(&edit, encoding, docs);
                let answer = match result.errors.is_empty() {
                    true => json!({"applied": true}),
                    false => json!({"applied": false, "failureReason": result.errors.join("; ")}),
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
        let new_text = if convert::is_snippet(item) { snippet::plain(&raw) } else { raw };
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
        Asked::Rename => serde_json::to_value(EditResult { buffers: Vec::new(), files: 0, errors: vec!["No result.".into()] }),
        Asked::Symbols => serde_json::to_value(SymbolsResult { symbols: Vec::new() }),
        Asked::Format | Asked::FormatOnSave { .. } => Ok(Value::Null),
    };
    value.unwrap_or(Value::Null)
}

/// The answer to a request that failed: empty, the error for a rename,
/// and for a save without formatting, the save.
fn failed(ask: &Asked, buffer: u32, error: &str, docs: &mut HashMap<u32, Document>) -> Result<Value, RpcError> {
    match ask {
        Asked::PrepareRename { .. } => json_ok(PrepareRenameResult { placeholder: None, error: Some(error.to_string()) }),
        Asked::Rename => json_ok(EditResult { buffers: Vec::new(), files: 0, errors: vec![error.to_string()] }),
        Asked::Format => docs.get(&buffer).map_or_else(|| Err(crate::unknown_buffer(buffer)), |doc| json_ok(state(buffer, doc))),
        Asked::FormatOnSave { trim, final_newline } => {
            let doc = docs.get_mut(&buffer).ok_or_else(|| crate::unknown_buffer(buffer))?;
            crate::save_document(doc, *trim, *final_newline)?;
            json_ok(state(buffer, doc))
        }
        other => Ok(empty(other)),
    }
}

/// Drops an older request of the same kind: it is answered empty and the
/// server is told to cancel it.
fn cancel_stale(client: &mut Client, asked: &Asked, outbox: &mut Vec<Out>) {
    let stale: Vec<i64> =
        client.pending.iter().filter(|(_, p)| matches!(p, Pending::Ui { ask, .. } if ask.same_kind(asked))).map(|(&id, _)| id).collect();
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

/// Applies a `WorkspaceEdit`: open documents change and stay unsaved,
/// other files change on disk.
fn apply_workspace_edit(edit: &Value, encoding: Encoding, docs: &mut HashMap<u32, Document>) -> EditResult {
    let mut result = EditResult { buffers: Vec::new(), files: 0, errors: Vec::new() };
    let documents = match edits::by_document(edit) {
        Ok(documents) => documents,
        Err(e) => {
            result.errors.push(e);
            return result;
        }
    };
    for (target, list) in documents {
        let Some(path) = uri::to_path(&target).map(|p| real_path(&p)) else {
            result.errors.push(format!("{target}: not a file"));
            continue;
        };
        match docs.iter_mut().find(|(_, d)| d.path() == path) {
            Some((&id, doc)) => match edits::ranges(doc.buffer().text(), &list, encoding) {
                Ok(changes) => {
                    doc.edit(|b| b.apply_edits(changes, None));
                    result.buffers.push(state(id, doc));
                }
                Err(e) => result.errors.push(format!("{}: {e}", path.display())),
            },
            None => match edits::edit_file(&path, &list, encoding) {
                Ok(()) => result.files += 1,
                Err(e) => result.errors.push(e),
            },
        }
    }
    result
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
fn pos_at_cell(doc: &Document, cell: CellPosition) -> Option<usize> {
    let buffer = doc.buffer();
    let line = doc.view.top + cell.row as usize;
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
fn changed_range(old: &Rope, new: &Rope) -> (usize, usize, usize) {
    let prefix = old.chars().zip(new.chars()).take_while(|(a, b)| a == b).count();
    let room = old.len_chars().min(new.len_chars()) - prefix;
    let (old_back, new_back) = (old.chars_at(old.len_chars()).reversed(), new.chars_at(new.len_chars()).reversed());
    let suffix = old_back.zip(new_back).take(room).take_while(|(a, b)| a == b).count();
    (prefix, old.len_chars() - suffix, new.len_chars() - suffix)
}

fn did_open(synced: &Synced) -> Value {
    json!({"textDocument": {"uri": synced.uri, "languageId": synced.language, "version": synced.version, "text": synced.text.to_string()}})
}

/// The folder a server for `path` runs in: the nearest folder above the
/// file with one of `markers`, not above the workspace; else the
/// workspace, or the file's folder when it is outside the workspace.
fn root_for(path: &Path, workspace: &Path, markers: &[String]) -> PathBuf {
    let inside = path.starts_with(workspace);
    let mut folders = path.ancestors().skip(1).take_while(|dir| !inside || dir.starts_with(workspace));
    match (folders.find(|dir| markers.iter().any(|m| dir.join(m).exists())), inside) {
        (Some(dir), _) => dir.to_path_buf(),
        (None, true) => workspace.to_path_buf(),
        (None, false) => path.parent().unwrap_or(workspace).to_path_buf(),
    }
}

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
                "workspaceEdit": {"documentChanges": true},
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
                "formatting": {},
                "rename": {"prepareSupport": true},
                "publishDiagnostics": {"relatedInformation": false},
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
        assert_eq!(root_for(&w.join("crate/src/a.rs"), w, &markers), w.join("crate"));
        assert_eq!(root_for(&w.join("crate/src/a.rs"), w, &[]), w);
        assert_eq!(root_for(&w.join("other/a.rs"), w, &markers), w);
        assert_eq!(root_for(Path::new("/elsewhere/x/a.rs"), w, &[]), Path::new("/elsewhere/x"));
    }

    #[test]
    fn settings_sections_nest_dotted_keys() {
        let settings = vec![("a.b.c".to_string(), json!(1)), ("a".to_string(), json!({"d": 2})), ("ab.x".to_string(), json!(3))];
        assert_eq!(section_of(&settings, "a"), Some(json!({"b": {"c": 1}, "d": 2})));
        assert_eq!(section_of(&settings, "a.b"), Some(json!({"c": 1})));
        assert_eq!(section_of(&settings, "z"), None);
    }
}
