//! Code actions, signature help, document highlights, workspace symbols,
//! selection ranges and range and on-type formatting: their requests to
//! language servers and their answers for the UI. Answers are data from
//! another program: counts are capped, ranges clamped and terminal
//! controls taken out of text.

use std::collections::HashMap;
use std::ops::Range;
use std::path::{Path, PathBuf};

use ropey::Rope;
use serde_json::{Value, json};
use vstui_core::document::Document;
use vstui_protocol::*;

use super::client::{Asked, Pending, Synced};
use super::edits::{self, Change};
use super::position::{Encoding, range_from_lsp, range_to_lsp, to_lsp};
use super::{Languages, Out, cancel_stale, convert, json_ok, read_text, uri};
use crate::char_ranges::{MAX_HIGHLIGHTS, of_chars, to_chars};
use crate::{real_path, state};

/// The most code actions taken from one answer.
pub const MAX_ACTIONS: usize = 1000;
/// The most signatures taken from one answer.
pub const MAX_SIGNATURES: usize = 100;
/// The most workspace symbols taken from all servers together.
pub const MAX_WORKSPACE_SYMBOLS: usize = 1000;
/// The most ranges around one selection.
const MAX_SELECTION_RANGES: usize = 1000;
/// Code action lists kept for applying: Quick Fix's and the light bulb's
/// may be asked for one after the other.
const KEPT_ACTION_LISTS: usize = 4;
/// The longest documentation and label taken.
const MAX_TEXT: usize = 20_000;
const MAX_LABEL: usize = 2_000;

/// A code action list, kept so an item can be applied.
pub struct ActionList {
    pub result_id: u32,
    pub conn: u32,
    pub encoding: Encoding,
    pub items: Vec<Value>,
}

/// Workspace symbols gathered from every server that gives them.
pub struct Gather {
    pub ui: u64,
    /// Servers yet to answer.
    pub left: usize,
    pub items: Vec<(u32, Encoding, Value)>,
}

/// The last workspace symbol list, kept so an item can be resolved.
pub struct SymbolList {
    pub result_id: u32,
    pub items: Vec<(u32, Encoding, Value)>,
}

/// Text from a server, with terminal controls taken out; line breaks and
/// tabs stay.
pub fn clean_text(text: &str, max: usize) -> String {
    text.chars().take(max).filter(|c| !c.is_control() || *c == '\n' || *c == '\t').collect()
}

fn markup(value: Option<&Value>) -> Option<Markup> {
    let (text, markdown) = match value? {
        Value::String(text) => (text.as_str(), false),
        other => (other.get("value")?.as_str()?, other.get("kind").and_then(Value::as_str) == Some("markdown")),
    };
    (!text.is_empty()).then(|| Markup { text: clean_text(text, MAX_TEXT), markdown })
}

/// A UTF-16 offset in `text` as a char offset.
fn utf16_to_char(text: &str, units: u64) -> u32 {
    let mut count = 0u64;
    for (chars, c) in text.chars().enumerate() {
        if count >= units {
            return chars as u32;
        }
        count += c.len_utf16() as u64;
    }
    text.chars().count() as u32
}

/// Where a parameter's label is in its signature's label, in chars: its
/// offsets, or its text as a whole word (as VS Code finds it).
fn parameter_place(label: &str, param: &Value) -> (u32, u32) {
    match param.get("label") {
        Some(Value::Array(pair)) => {
            let at = |i: usize| pair.get(i).and_then(Value::as_u64).unwrap_or(0);
            let (a, b) = (utf16_to_char(label, at(0)), utf16_to_char(label, at(1)));
            (a.min(b), b.max(a))
        }
        Some(Value::String(name)) if !name.is_empty() => {
            let word = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() || c == '_');
            let found = label.match_indices(name.as_str()).find(|(i, _)| {
                let before = label[..*i].chars().next_back();
                let after = label[i + name.len()..].chars().next();
                !(word(before) && word(name.chars().next())) && !(word(after) && word(name.chars().next_back()))
            });
            match found {
                Some((i, _)) => {
                    let start = label[..i].chars().count() as u32;
                    (start, start + name.chars().count() as u32)
                }
                None => (0, 0),
            }
        }
        _ => (0, 0),
    }
}

/// LSP's `SignatureHelp` for the UI.
pub fn signature_help(result: &Value) -> SignatureHelpResult {
    let list = result.get("signatures").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
    let signatures: Vec<SignatureItem> = list
        .iter()
        .take(MAX_SIGNATURES)
        .filter_map(|s| {
            let raw = s.get("label")?.as_str()?;
            let label = convert::plain_text_of(raw, MAX_LABEL);
            let count = label.chars().count() as u32;
            let parameters = s.get("parameters").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
            let parameters = parameters
                .iter()
                .take(MAX_SIGNATURES)
                .map(|p| {
                    let (start, end) = parameter_place(raw, p);
                    ParameterItem { start: start.min(count), end: end.min(count), documentation: markup(p.get("documentation")) }
                })
                .collect();
            let active_parameter = s.get("activeParameter").and_then(Value::as_u64).map(|a| a.min(u32::MAX as u64) as u32);
            Some(SignatureItem { label, documentation: markup(s.get("documentation")), parameters, active_parameter })
        })
        .collect();
    let last = signatures.len().saturating_sub(1) as u64;
    let active_signature = result.get("activeSignature").and_then(Value::as_u64).unwrap_or(0).min(last) as u32;
    let active_parameter = result.get("activeParameter").and_then(Value::as_u64).map(|a| a.min(u32::MAX as u64) as u32);
    SignatureHelpResult { signatures, active_signature, active_parameter }
}

/// A code action or command as the UI lists it.
pub fn code_action_item(item: &Value) -> Option<CodeActionItem> {
    let title = item.get("title")?.as_str()?;
    let kind = item.get("kind").and_then(Value::as_str).filter(|k| k.len() <= 200).map(|k| convert::plain_text_of(k, 200));
    let disabled = item.pointer("/disabled/reason").and_then(Value::as_str).map(|r| convert::plain_text_of(r, MAX_LABEL));
    Some(CodeActionItem {
        title: convert::plain_text_of(title, MAX_LABEL),
        kind,
        preferred: item.get("isPreferred").and_then(Value::as_bool).unwrap_or(false),
        disabled,
    })
}

/// Whether a code action kind is `only` or under one of them.
pub fn kind_matches(kind: Option<&str>, only: &[String]) -> bool {
    let Some(kind) = kind else { return false };
    only.iter().any(|o| o.is_empty() || kind == o || kind.strip_prefix(o.as_str()).is_some_and(|rest| rest.starts_with('.')))
}

/// A `SymbolInformation` or `WorkspaceSymbol` for the UI. One without a
/// range is placed at the start of its file until it is resolved.
fn workspace_symbol(item: &Value, encoding: Encoding, docs: &HashMap<u32, Document>, resolve_file: bool) -> Option<WorkspaceSymbolItem> {
    let name = convert::plain_text_of(item.get("name")?.as_str()?, MAX_LABEL);
    let location = item.get("location")?;
    let path = real_path(&uri::to_path(location.get("uri")?.as_str()?)?);
    let container =
        item.get("containerName").and_then(Value::as_str).filter(|c| !c.is_empty()).map(|c| convert::plain_text_of(c, MAX_LABEL));
    let kind = item.get("kind").and_then(Value::as_u64).unwrap_or(0).min(26) as u32;
    let (line, start, end, resolve) = match location.get("range") {
        Some(range) => {
            // A query can list a thousand different files. Read only the
            // chosen one to translate its UTF offsets into editor columns.
            let open = docs.values().find(|doc| doc.path() == path);
            if open.is_none() && !resolve_file {
                (0, 0, 0, true)
            } else {
                let text = open.map(|doc| doc.buffer().text().clone()).or_else(|| read_text(&path))?;
                let chars = range_from_lsp(&text, range, encoding)?;
                let (line, start, end) = convert::on_one_line(&text, chars);
                (line, start, end, false)
            }
        }
        None => (0, 0, 0, true),
    };
    Some(WorkspaceSymbolItem { name, kind, container, path: path.display().to_string(), line, start, end, resolve })
}

/// The ranges of an LSP `SelectionRange`, from the inside out.
fn selection_chain(value: &Value, text: &Rope, encoding: Encoding) -> Vec<Range<usize>> {
    let mut out = Vec::new();
    let mut at = Some(value);
    while let Some(range) = at.filter(|v| v.is_object()) {
        if out.len() >= MAX_SELECTION_RANGES {
            break;
        }
        if let Some(r) = range.get("range").and_then(|r| range_from_lsp(text, r, encoding)) {
            out.push(r);
        }
        at = range.get("parent");
    }
    out
}

impl Languages {
    /// The diagnostics a server gave for a file that touch `range`, as it
    /// sent them: code actions are asked for with them.
    fn diagnostics_at(&self, path: &Path, client: u32, text: &Rope, range: &Range<usize>) -> Vec<Value> {
        let Some((encoding, list)) = self.diagnostics.get(path).and_then(|by| by.get(&client)) else { return Vec::new() };
        list.iter()
            .filter(|d| {
                d.get("range")
                    .and_then(|r| range_from_lsp(text, r, *encoding))
                    .is_some_and(|r| r.start <= range.end && range.start <= r.end)
            })
            .take(MAX_ACTIONS)
            .cloned()
            .collect()
    }

    /// Sends a request about a buffer for the UI, its params made from the
    /// text the server knows. Without a server for it, `None`.
    fn send_for(
        &mut self,
        ui: u64,
        buffer: u32,
        method: (&str, &str),
        params: impl FnOnce(&Synced, Encoding) -> Value,
        asked: Asked,
    ) -> Option<()> {
        let index = self.client_for(buffer, method.1)?;
        let client = &mut self.clients[index];
        let synced = &client.docs[&buffer];
        let mut body = json!({"textDocument": {"uri": synced.uri}});
        if let (Some(body), Value::Object(extra)) = (body.as_object_mut(), params(synced, client.encoding)) {
            body.extend(extra);
        }
        cancel_stale(client, &asked, buffer, &mut self.outbox);
        let limited = asked.limited();
        let request = client.request(method.0, body, Pending::Ui { ui, buffer, ask: asked });
        if limited {
            let conn = client.conn;
            self.limit(conn, request);
        }
        Some(())
    }

    pub(super) fn code_actions(&mut self, ui: u64, p: CodeActionsParams, docs: &HashMap<u32, Document>) -> Option<Result<Value, RpcError>> {
        let Some(doc) = docs.get(&p.buffer_id) else { return Some(Err(crate::unknown_buffer(p.buffer_id))) };
        let text = doc.buffer().text();
        let range = match &p.range {
            Some(r) => to_chars(text, r),
            None => doc.buffer().primary().start()..doc.buffer().primary().end(),
        };
        let auto = p.trigger == CodeActionTrigger::Auto;
        let asked = Asked::CodeActions { auto, only: p.only.clone() };
        let Some(index) = self.client_for(p.buffer_id, "codeActionProvider") else {
            return Some(json_ok(CodeActionsResult { result_id: 0, actions: Vec::new() }));
        };
        let diagnostics = self.diagnostics_at(doc.path(), self.clients[index].id, text, &range);
        let mut context = json!({"diagnostics": diagnostics, "triggerKind": if auto { 2 } else { 1 }});
        if let Some(only) = &p.only {
            context["only"] = json!(only);
        }
        let method = ("textDocument/codeAction", "codeActionProvider");
        self.send_for(
            ui,
            p.buffer_id,
            method,
            |synced, encoding| json!({"range": range_to_lsp(&synced.text, range, encoding), "context": context}),
            asked,
        );
        None
    }

    /// A server's code actions: kept for applying, listed for the UI.
    pub(super) fn code_actions_answer(
        &mut self,
        result: &Value,
        only: Option<&[String]>,
        (conn, encoding): (u32, Encoding),
    ) -> CodeActionsResult {
        let list = result.as_array().map(Vec::as_slice).unwrap_or(&[]);
        let mut items = Vec::new();
        let mut actions = Vec::new();
        for item in list.iter().take(MAX_ACTIONS) {
            let Some(action) = code_action_item(item) else { continue };
            if only.is_some_and(|only| !kind_matches(action.kind.as_deref(), only)) {
                continue;
            }
            items.push(item.clone());
            actions.push(action);
        }
        let result_id = self.next_result;
        self.next_result += 1;
        self.action_lists.push(ActionList { result_id, conn, encoding, items });
        if self.action_lists.len() > KEPT_ACTION_LISTS {
            self.action_lists.remove(0);
        }
        CodeActionsResult { result_id, actions }
    }

    /// Applies a code action: resolves it first when it has no edit and
    /// its server resolves, then its edit, then its command.
    pub(super) fn apply_action(
        &mut self,
        ui: u64,
        p: CodeActionApplyParams,
        resolve: bool,
        docs: &mut HashMap<u32, Document>,
    ) -> Option<Result<Value, RpcError>> {
        let gone = |why: &str| {
            Some(json_ok(CodeActionApplyResult { edit: EditResult { errors: vec![why.into()], ..Default::default() }, command: None }))
        };
        let Some(list) = self.action_lists.iter().find(|l| l.result_id == p.result_id) else {
            return gone("The code action is no longer there.");
        };
        let Some(item) = list.items.get(p.index as usize).cloned() else { return gone("The code action is no longer there.") };
        let (conn, encoding) = (list.conn, list.encoding);
        if let Some(reason) = item.pointer("/disabled/reason").and_then(Value::as_str) {
            return gone(&convert::plain_text_of(reason, MAX_LABEL));
        }
        let Some(index) = self.clients.iter().position(|c| c.conn == conn && c.is_up()) else {
            return gone("The language server stopped.");
        };
        // A bare `Command` has its name in `command`; a `CodeAction` has a `Command` there.
        let bare = item.get("command").is_some_and(Value::is_string);
        let client = &mut self.clients[index];
        if resolve && !bare && item.get("edit").is_none() && client.says("/codeActionProvider/resolveProvider") {
            let asked = Asked::CodeActionResolve { result_id: p.result_id, index: p.index, allow_outside: p.allow_outside };
            let request = client.request("codeAction/resolve", item, Pending::Ui { ui, buffer: 0, ask: asked });
            self.limit(conn, request);
            return None;
        }
        let edit = match item.get("edit") {
            Some(edit) if !bare => self.apply_workspace_edit(edit, encoding, docs, p.allow_outside),
            _ => EditResult::default(),
        };
        if !edit.errors.is_empty() || !edit.outside.is_empty() {
            return Some(json_ok(CodeActionApplyResult { edit, command: None }));
        }
        let command = if bare { Some(&item) } else { item.get("command") };
        let Some(name) = command.and_then(|c| c.get("command")).and_then(Value::as_str) else {
            return Some(json_ok(CodeActionApplyResult { edit, command: None }));
        };
        let arguments = command.and_then(|c| c.get("arguments")).and_then(Value::as_array).cloned().unwrap_or_default();
        let client = &mut self.clients[index];
        if !client.commands().iter().any(|c| c == name) {
            let command = ClientCommand { command: name.chars().take(MAX_LABEL).collect(), arguments };
            return Some(json_ok(CodeActionApplyResult { edit, command: Some(command) }));
        }
        let asked = Asked::ExecuteCommand { done: Box::new(CodeActionApplyResult { edit, command: None }) };
        let request = client.request(
            "workspace/executeCommand",
            json!({"command": name, "arguments": arguments}),
            Pending::Ui { ui, buffer: 0, ask: asked },
        );
        self.limit(conn, request);
        None
    }

    /// A code action came back resolved: it takes the place of the one in
    /// its list, and is applied.
    pub(super) fn resolved_action(
        &mut self,
        ui: u64,
        (result_id, index, allow_outside): (u32, u32, bool),
        resolved: Option<Value>,
        docs: &mut HashMap<u32, Document>,
    ) -> Option<Result<Value, RpcError>> {
        if let Some(resolved) = resolved.filter(Value::is_object)
            && let Some(list) = self.action_lists.iter_mut().find(|l| l.result_id == result_id)
            && let Some(item) = list.items.get_mut(index as usize)
        {
            *item = resolved;
        }
        self.apply_action(ui, CodeActionApplyParams { result_id, index, allow_outside }, false, docs)
    }

    pub(super) fn signature_help_ask(
        &mut self,
        ui: u64,
        p: SignatureHelpParams,
        docs: &HashMap<u32, Document>,
    ) -> Option<Result<Value, RpcError>> {
        let Some(doc) = docs.get(&p.buffer_id) else { return Some(Err(crate::unknown_buffer(p.buffer_id))) };
        let none = Some(json_ok(SignatureHelpResult { signatures: Vec::new(), active_signature: 0, active_parameter: None }));
        let Some(index) = self.client_for(p.buffer_id, "signatureHelpProvider") else { return none };
        let client = &self.clients[index];
        let mut chars = client.characters("/signatureHelpProvider/triggerCharacters");
        if p.retrigger {
            chars.extend(client.characters("/signatureHelpProvider/retriggerCharacters"));
        }
        // A char that triggers nothing asks again only for help that shows,
        // as a change of the content (VS Code's `ContentChange`).
        let mut context = match &p.trigger_character {
            Some(c) if chars.contains(c) => json!({"triggerKind": 2, "triggerCharacter": c, "isRetrigger": p.retrigger}),
            Some(_) | None if p.retrigger => json!({"triggerKind": 3, "isRetrigger": true}),
            Some(_) => return none,
            None => json!({"triggerKind": 1, "isRetrigger": false}),
        };
        if p.retrigger
            && let Some((buffer, last)) = &self.signature
            && *buffer == p.buffer_id
        {
            let mut last = last.clone();
            if let Some(active) = p.active_signature {
                last["activeSignature"] = json!(active);
            }
            context["activeSignatureHelp"] = last;
        }
        let pos = doc.buffer().primary().head;
        let method = ("textDocument/signatureHelp", "signatureHelpProvider");
        self.send_for(
            ui,
            p.buffer_id,
            method,
            |synced, encoding| json!({"position": to_lsp(&synced.text, pos, encoding), "context": context}),
            Asked::SignatureHelp,
        );
        None
    }

    pub(super) fn signature_help_answer(&mut self, buffer: u32, result: &Value) -> SignatureHelpResult {
        let answer = signature_help(result);
        self.signature = (!answer.signatures.is_empty()).then(|| (buffer, result.clone()));
        answer
    }

    pub(super) fn highlights_ask(&mut self, ui: u64, p: BufferRef, docs: &HashMap<u32, Document>) -> Option<Result<Value, RpcError>> {
        let Some(doc) = docs.get(&p.buffer_id) else { return Some(Err(crate::unknown_buffer(p.buffer_id))) };
        let pos = doc.buffer().primary().head;
        let method = ("textDocument/documentHighlight", "documentHighlightProvider");
        let sent = self.send_for(
            ui,
            p.buffer_id,
            method,
            |synced, encoding| json!({"position": to_lsp(&synced.text, pos, encoding)}),
            Asked::DocumentHighlights,
        );
        match sent {
            Some(()) => None,
            None => Some(json_ok(HighlightsResult { highlights: None })),
        }
    }

    /// `null`: the server has none here, and words are highlighted.
    pub(super) fn highlights_answer(result: &Value, text: &Rope, encoding: Encoding) -> HighlightsResult {
        let Some(list) = result.as_array() else { return HighlightsResult { highlights: None } };
        let highlights = list
            .iter()
            .take(MAX_HIGHLIGHTS)
            .filter_map(|h| {
                let range = range_from_lsp(text, h.get("range")?, encoding)?;
                let kind = match h.get("kind").and_then(Value::as_u64) {
                    Some(2) => HighlightKind::Read,
                    Some(3) => HighlightKind::Write,
                    _ => HighlightKind::Text,
                };
                Some(HighlightItem { range: of_chars(text, range), kind })
            })
            .collect();
        HighlightsResult { highlights: Some(highlights) }
    }

    /// Asks every running server that gives workspace symbols; an older
    /// query still in flight is dropped.
    pub(super) fn workspace_symbols_ask(&mut self, ui: u64, p: WorkspaceSymbolsParams) -> Option<Result<Value, RpcError>> {
        for (gather, older) in std::mem::take(&mut self.gathers) {
            self.outbox.push(Out::Reply(older.ui, json_ok(WorkspaceSymbolsResult { result_id: 0, symbols: Vec::new() })));
            for client in &mut self.clients {
                let stale: Vec<i64> = client
                    .pending
                    .iter()
                    .filter(|(_, p)| matches!(p, Pending::Ui { ask: Asked::WorkspaceSymbols { gather: g }, .. } if *g == gather))
                    .map(|(&id, _)| id)
                    .collect();
                for id in stale {
                    client.pending.remove(&id);
                    client.notify("$/cancelRequest", json!({"id": id}));
                }
            }
        }
        let query: String = p.query.chars().take(MAX_LABEL).collect();
        let gather = self.next_result;
        self.next_result += 1;
        let mut sent = Vec::new();
        for client in self
            .clients
            .iter_mut()
            .filter(|c| c.state == LanguageServerState::Running && c.transport.is_some() && c.has("workspaceSymbolProvider"))
        {
            let asked = Asked::WorkspaceSymbols { gather };
            let request = client.request("workspace/symbol", json!({"query": query}), Pending::Ui { ui, buffer: 0, ask: asked });
            sent.push((client.conn, request));
        }
        if sent.is_empty() {
            return Some(json_ok(WorkspaceSymbolsResult { result_id: 0, symbols: Vec::new() }));
        }
        for &(conn, request) in &sent {
            self.limit(conn, request);
        }
        self.gathers.insert(gather, Gather { ui, left: sent.len(), items: Vec::new() });
        None
    }

    /// One server answered workspace symbols (or failed: `None`); the
    /// answer goes out when every server has.
    pub(super) fn gathered(
        &mut self,
        gather: u32,
        result: Option<Value>,
        (conn, encoding): (u32, Encoding),
        docs: &HashMap<u32, Document>,
    ) {
        let Some(g) = self.gathers.get_mut(&gather) else { return };
        let room = MAX_WORKSPACE_SYMBOLS.saturating_sub(g.items.len());
        let list = result.as_ref().and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
        g.items.extend(list.iter().take(room).map(|item| (conn, encoding, item.clone())));
        g.left -= 1;
        if g.left > 0 {
            return;
        }
        let Some(g) = self.gathers.remove(&gather) else { return };
        let mut kept = Vec::new();
        let mut symbols = Vec::new();
        for (conn, encoding, item) in g.items {
            if let Some(symbol) = workspace_symbol(&item, encoding, docs, false) {
                symbols.push(symbol);
                kept.push((conn, encoding, item));
            }
        }
        let result_id = self.next_result;
        self.next_result += 1;
        self.symbol_list = Some(SymbolList { result_id, items: kept });
        self.outbox.push(Out::Reply(g.ui, json_ok(WorkspaceSymbolsResult { result_id, symbols })));
    }

    pub(super) fn workspace_symbol_resolve(
        &mut self,
        ui: u64,
        p: WorkspaceSymbolResolveParams,
        docs: &HashMap<u32, Document>,
    ) -> Option<Result<Value, RpcError>> {
        let none = Some(json_ok(WorkspaceSymbolResolveResult { symbol: None }));
        let Some(list) = self.symbol_list.as_ref().filter(|l| l.result_id == p.result_id) else { return none };
        let Some((conn, encoding, item)) = list.items.get(p.index as usize).cloned() else { return none };
        let symbol = workspace_symbol(&item, encoding, docs, true);
        if item.pointer("/location/range").is_some() {
            return Some(json_ok(WorkspaceSymbolResolveResult { symbol }));
        }
        let Some(client) = self.clients.iter_mut().find(|c| c.conn == conn && c.is_up()) else {
            return Some(json_ok(WorkspaceSymbolResolveResult { symbol }));
        };
        if !client.says("/workspaceSymbolProvider/resolveProvider") {
            return Some(json_ok(WorkspaceSymbolResolveResult { symbol }));
        }
        cancel_stale(client, &Asked::WorkspaceSymbolResolve, 0, &mut self.outbox);
        let request = client.request("workspaceSymbol/resolve", item, Pending::Ui { ui, buffer: 0, ask: Asked::WorkspaceSymbolResolve });
        self.limit(conn, request);
        None
    }

    pub(super) fn workspace_symbol_resolved(
        result: &Value,
        encoding: Encoding,
        docs: &HashMap<u32, Document>,
    ) -> WorkspaceSymbolResolveResult {
        WorkspaceSymbolResolveResult { symbol: workspace_symbol(result, encoding, docs, true) }
    }

    pub(super) fn selection_ranges_ask(&mut self, ui: u64, p: BufferRef, docs: &HashMap<u32, Document>) -> Option<Result<Value, RpcError>> {
        let Some(doc) = docs.get(&p.buffer_id) else { return Some(Err(crate::unknown_buffer(p.buffer_id))) };
        let selections: Vec<Range<usize>> = doc.ordered_selections().into_iter().take(crate::char_ranges::MAX_RANGES).collect();
        let heads: Vec<usize> = {
            let buffer = doc.buffer();
            let primary = buffer.primary_index();
            let all = buffer.selections();
            std::iter::once(primary).chain((0..all.len()).filter(|&i| i != primary)).take(selections.len()).map(|i| all[i].head).collect()
        };
        let method = ("textDocument/selectionRange", "selectionRangeProvider");
        let asked = Asked::SelectionRanges { selections };
        let params =
            |synced: &Synced, encoding| json!({"positions": heads.iter().map(|&h| to_lsp(&synced.text, h, encoding)).collect::<Vec<_>>()});
        match self.send_for(ui, p.buffer_id, method, params, asked) {
            Some(()) => None,
            None => Some(json_ok(SelectionRangesResult { selections: Vec::new(), ranges: None })),
        }
    }

    /// The server's ranges around each selection, with the word, quote and
    /// bracket ranges VS Code adds to every language's.
    pub(super) fn selection_ranges_answer(
        result: &Value,
        selections: &[Range<usize>],
        text: &Rope,
        encoding: Encoding,
    ) -> SelectionRangesResult {
        let Some(list) = result.as_array() else { return SelectionRangesResult { selections: Vec::new(), ranges: None } };
        let ranges = selections
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let chain = list.get(i).map(|v| selection_chain(v, text, encoding)).unwrap_or_default();
                let all = vstui_core::smart_select::with_ranges(text, s.clone(), &chain);
                all.into_iter().map(|r| of_chars(text, r)).collect()
            })
            .collect();
        SelectionRangesResult { selections: selections.iter().map(|s| of_chars(text, s.clone())).collect(), ranges: Some(ranges) }
    }

    pub(super) fn format_range_ask(
        &mut self,
        ui: u64,
        p: FormatRangeParams,
        (tab_size, insert_spaces): (usize, bool),
        docs: &HashMap<u32, Document>,
    ) -> Option<Result<Value, RpcError>> {
        let Some(doc) = docs.get(&p.buffer_id) else { return Some(Err(crate::unknown_buffer(p.buffer_id))) };
        let text = doc.buffer().text();
        let range = match &p.range {
            Some(r) => to_chars(text, r),
            None => {
                let primary = doc.buffer().primary();
                match primary.start() == primary.end() {
                    // An empty selection formats its line, as VS Code.
                    true => {
                        let line = text.char_to_line(primary.head);
                        text.line_to_char(line)..text.line_to_char(line) + vstui_core::columns::line_len(text.line(line))
                    }
                    false => primary.start()..primary.end(),
                }
            }
        };
        let options = json!({"tabSize": tab_size, "insertSpaces": insert_spaces});
        let asked = Asked::RangeFormat { revision: doc.revision() };
        let method = ("textDocument/rangeFormatting", "documentRangeFormattingProvider");
        let range_params =
            |synced: &Synced, encoding| json!({"range": range_to_lsp(&synced.text, range.clone(), encoding), "options": options});
        if self.send_for(ui, p.buffer_id, method, range_params, asked.clone()).is_some() {
            return None;
        }
        // Only an empty selection may fall back to whole-document formatting.
        if p.range.is_none()
            && doc.buffer().primary().is_empty()
            && self
                .send_for(
                    ui,
                    p.buffer_id,
                    ("textDocument/formatting", "documentFormattingProvider"),
                    |_, _| json!({"options": options}),
                    asked,
                )
                .is_some()
        {
            return None;
        }
        Some(json_ok(FormatResult { formatted: false, state: state(p.buffer_id, doc) }))
    }

    pub(super) fn format_on_type_ask(
        &mut self,
        ui: u64,
        p: FormatOnTypeParams,
        (tab_size, insert_spaces): (usize, bool),
        docs: &HashMap<u32, Document>,
    ) -> Option<Result<Value, RpcError>> {
        let Some(doc) = docs.get(&p.buffer_id) else { return Some(Err(crate::unknown_buffer(p.buffer_id))) };
        let not_now = Some(json_ok(FormatResult { formatted: false, state: state(p.buffer_id, doc) }));
        let Some(index) = self.client_for(p.buffer_id, "documentOnTypeFormattingProvider") else { return not_now };
        let client = &self.clients[index];
        let mut chars = client.characters("/documentOnTypeFormattingProvider/moreTriggerCharacter");
        chars.extend(
            client
                .capabilities
                .pointer("/documentOnTypeFormattingProvider/firstTriggerCharacter")
                .and_then(Value::as_str)
                .map(String::from),
        );
        if !chars.contains(&p.ch) {
            return not_now;
        }
        let pos = doc.buffer().primary().head;
        let options = json!({"tabSize": tab_size, "insertSpaces": insert_spaces});
        let asked = Asked::FormatOnType { revision: doc.revision() };
        let method = ("textDocument/onTypeFormatting", "documentOnTypeFormattingProvider");
        let ch = p.ch.clone();
        self.send_for(
            ui,
            p.buffer_id,
            method,
            |synced, encoding| json!({"position": to_lsp(&synced.text, pos, encoding), "ch": ch, "options": options}),
            asked,
        );
        None
    }

    /// Opens a file in the background for an edit of it: the edit leaves
    /// it unsaved, as VS Code does. It gets an id of its own; the UI shows
    /// it in a tab when it hears of it.
    fn open_for_edit(&mut self, path: &Path, docs: &mut HashMap<u32, Document>) -> Result<u32, String> {
        let mut doc = Document::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
        if let Some(e) = &self.editor {
            doc.set_indent(e.tab_size, e.insert_spaces);
            crate::configure_folding(&mut doc, e.folding);
        }
        // The UI sizes it when it shows it.
        doc.resize(80, 24);
        let id = self.new_buffer_id();
        doc.set_language_id(self.language_id(path));
        self.attach(id, &mut doc);
        docs.insert(id, doc);
        self.opened.push(id);
        Ok(id)
    }

    /// Applies a `WorkspaceEdit` in its order: text edits change buffers
    /// (opening files that are not open), and files are created, renamed
    /// and deleted on disk. File operations happen only in a trusted
    /// workspace and inside its folder; outside it only when
    /// `allow_outside`: else nothing is done and they are listed. The
    /// first failure stops the rest (LSP's `abort`).
    pub(super) fn apply_workspace_edit(
        &mut self,
        edit: &Value,
        encoding: Encoding,
        docs: &mut HashMap<u32, Document>,
        allow_outside: bool,
    ) -> EditResult {
        let mut result = EditResult::default();
        let changes = match edits::changes(edit) {
            Ok(changes) => changes,
            Err(e) => {
                result.errors.push(e);
                return result;
            }
        };
        let root = edits::resolved(&self.root);
        let mut paths = HashMap::new();
        for change in &changes {
            let text = matches!(change, Change::Text { .. });
            if !text && !self.trusts(&self.root) {
                result.errors.push("Restricted Mode: files are not created, renamed or deleted until you trust this folder.".into());
                return result;
            }
            for target in change.targets() {
                let path = match edits::target(target, text) {
                    Ok(path) => path,
                    Err(error) => {
                        result.errors.push(error);
                        return result;
                    }
                };
                if !text && root.starts_with(&path) {
                    result.errors.push("A file operation cannot replace the workspace folder or its parents.".into());
                    return result;
                }
                if !path.starts_with(&root) && !allow_outside {
                    result.outside.push(path.display().to_string());
                }
                paths.insert((target, text), path);
            }
        }
        if !result.outside.is_empty() {
            result.outside.sort();
            result.outside.dedup();
            return result;
        }
        let mut touched = Vec::new();
        for change in &changes {
            // An earlier rename can put a link where a folder was. Check
            // again before each operation, even after outside approval.
            let text = matches!(change, Change::Text { .. });
            let path = |uri: &str| {
                let path = edits::target(uri, text)?;
                if paths.get(&(uri, text)) != Some(&path) {
                    return Err(format!("{uri}: the file target changed during the edit."));
                }
                Ok(path)
            };
            let mut apply = || -> Result<(), String> {
                match change {
                    Change::Text { uri, edits } => {
                        let id = self.edit_text(&path(uri)?, edits, encoding, docs)?;
                        touched.push(id);
                    }
                    Change::Create { uri, overwrite, ignore_if_exists } => {
                        let created = edits::create(&path(uri)?, *overwrite, *ignore_if_exists)?;
                        result.files += u32::from(created);
                    }
                    Change::Rename { from, to, overwrite, ignore_if_exists } => {
                        let options = (*overwrite, *ignore_if_exists);
                        if let Some(ids) = self.rename_file(&path(from)?, &path(to)?, options, docs)? {
                            result.files += 1;
                            touched.extend(ids);
                        }
                    }
                    Change::Delete { uri, recursive, ignore_if_not_exists } => {
                        let deleted = edits::delete(&path(uri)?, *recursive, *ignore_if_not_exists)?;
                        result.files += u32::from(deleted);
                    }
                }
                Ok(())
            };
            if let Err(error) = apply() {
                result.errors.push(error);
                break;
            }
        }
        let mut seen = std::collections::HashSet::new();
        touched.retain(|id| seen.insert(*id));
        result.buffers = touched.iter().filter_map(|id| docs.get(id).map(|doc| state(*id, doc))).collect();
        result
    }

    /// Text edits of one file, in its open buffer or one opened for them.
    fn edit_text(&mut self, path: &Path, list: &[Value], encoding: Encoding, docs: &mut HashMap<u32, Document>) -> Result<u32, String> {
        let open = docs.iter().find(|(_, d)| d.path() == path).map(|(&id, _)| id);
        let id = match open {
            Some(id) => id,
            None => self.open_for_edit(path, docs)?,
        };
        let Some(doc) = docs.get_mut(&id) else { return Err(format!("{}: not open", path.display())) };
        if doc.read_only {
            return Err(format!("{}: the buffer is read-only.", path.display()));
        }
        let changes = edits::ranges(doc.buffer().text(), list, encoding).map_err(|e| format!("{}: {e}", path.display()))?;
        if !changes.is_empty() {
            doc.edit(|b| b.apply_edits(changes, None));
        }
        Ok(id)
    }

    /// Renames a file or folder; the open buffers of what moved follow it
    /// (and their language servers hear of it). Returns them.
    fn rename_file(
        &mut self,
        from: &Path,
        to: &Path,
        (overwrite, ignore_if_exists): (bool, bool),
        docs: &mut HashMap<u32, Document>,
    ) -> Result<Option<Vec<u32>>, String> {
        if docs.values().any(|d| d.path() == to) {
            return Err(format!("{}: the file is open in a buffer.", to.display()));
        }
        if !edits::rename(from, to, overwrite, ignore_if_exists)? {
            return Ok(None);
        }
        let moved: Vec<u32> = docs.iter().filter(|(_, d)| d.path().starts_with(from)).map(|(&id, _)| id).collect();
        for &id in &moved {
            self.detach(id);
            let Some(doc) = docs.get_mut(&id) else { continue };
            let new = to.join(doc.path().strip_prefix(from).unwrap_or(Path::new("")));
            let new = new.components().collect::<PathBuf>();
            doc.set_path(&new);
            doc.set_language_id(self.language_id(&new));
            self.attach(id, doc);
        }
        Ok(Some(moved))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signatures_are_cleaned_and_their_parameters_found() {
        let result = json!({
            "signatures": [
                {"label": "fn add(a: i32, b: i32)\u{1b}[31m", "documentation": {"kind": "markdown", "value": "Adds."},
                 "parameters": [{"label": "a: i32"}, {"label": [15, 21], "documentation": "the second"}]},
                {"label": "fn add(x: 😀, y)", "parameters": [{"label": [7, 12]}, {"label": "y"}], "activeParameter": 1}
            ],
            "activeSignature": 7,
            "activeParameter": 0
        });
        let got = signature_help(&result);
        assert_eq!(got.active_signature, 1, "clamped to the last");
        assert!(!got.signatures[0].label.contains('\u{1b}'));
        assert_eq!((got.signatures[0].parameters[0].start, got.signatures[0].parameters[0].end), (7, 13));
        assert_eq!((got.signatures[0].parameters[1].start, got.signatures[0].parameters[1].end), (15, 21));
        assert_eq!(got.signatures[0].documentation, Some(Markup { text: "Adds.".into(), markdown: true }));
        // UTF-16 offsets: the emoji is two units and one char.
        assert_eq!((got.signatures[1].parameters[0].start, got.signatures[1].parameters[0].end), (7, 11));
        assert_eq!((got.signatures[1].parameters[1].start, got.signatures[1].parameters[1].end), (13, 14));
        assert_eq!(got.signatures[1].active_parameter, Some(1));
    }

    #[test]
    fn file_operations_are_refused_in_an_untrusted_workspace() -> std::io::Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().canonicalize()?;
        let mut languages = Languages::new(Box::new(super::super::Processes::default()));
        languages.set_root(root.clone());
        let mut docs = HashMap::new();
        let edit = json!({"documentChanges": [{"kind": "create", "uri": uri::from_path(&root.join("new.rs"))}]});
        let refused = languages.apply_workspace_edit(&edit, Encoding::Utf16, &mut docs, true);
        assert!(refused.errors[0].starts_with("Restricted Mode"), "{refused:?}");
        assert!(!root.join("new.rs").exists());
        let trust = TrustState { enabled: false, trusted: true, folder: String::new(), trusted_by: None };
        languages.set_trust(trust, Vec::new(), &mut docs);
        let done = languages.apply_workspace_edit(&edit, Encoding::Utf16, &mut docs, false);
        assert_eq!((done.errors.len(), done.files), (0, 1));
        assert!(root.join("new.rs").exists());
        Ok(())
    }

    #[test]
    fn code_action_kinds_match_their_parents() {
        let only = vec!["refactor".to_string()];
        assert!(kind_matches(Some("refactor.extract"), &only));
        assert!(kind_matches(Some("refactor"), &only));
        assert!(!kind_matches(Some("refactoring"), &only));
        assert!(!kind_matches(None, &only));
        let item = code_action_item(&json!({"title": "Fix\u{7}", "kind": "quickfix", "isPreferred": true, "disabled": {"reason": "no"}}))
            .expect("a quick fix with a title");
        assert_eq!((item.title.as_str(), item.preferred, item.disabled.as_deref()), ("Fix ", true, Some("no")));
    }
}
