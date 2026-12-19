//! Code actions, signature help, document highlights, workspace symbols,
//! selection ranges and range formatting: what the UI asks of language
//! servers for them. Positions are 0-based lines and chars (Unicode scalar
//! values) of a line, as the editor counts them.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{BufferState, EditResult};

/// A range of a buffer: chars of its lines, lines 0-based.
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct CharRange {
    pub start_line: u32,
    pub start: u32,
    pub end_line: u32,
    pub end: u32,
}

/// Extension edits have the same shape as a UTF-16 LSP WorkspaceEdit.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceEditParams {
    #[ts(type = "unknown")]
    pub edit: serde_json::Value,
    pub allow_outside: bool,
}

/// Text that may be Markdown, such as a parameter's documentation.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Markup {
    pub text: String,
    pub markdown: bool,
}

/// Why code actions are asked for: the person asked (Quick Fix and the
/// like), or the cursor moved (the light bulb, and the actions of a save).
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CodeActionTrigger {
    Invoke,
    Auto,
}

/// Asks for the code actions of a range and the problems there.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodeActionsParams {
    pub buffer_id: u32,
    /// Only actions of these kinds, or kinds under them (`refactor` takes
    /// `refactor.extract`); every kind when `None`.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub only: Option<Vec<String>>,
    pub trigger: CodeActionTrigger,
    /// The range asked about; the primary selection when `None`.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub range: Option<CharRange>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodeActionItem {
    pub title: String,
    /// Such as `quickfix`, `refactor.extract` or `source.organizeImports`.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// The fix to apply first: Auto Fix applies it.
    pub preferred: bool,
    /// Why it cannot be applied now; it shows greyed.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disabled: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodeActionsResult {
    /// Names this list for `language/codeActionApply`.
    pub result_id: u32,
    pub actions: Vec<CodeActionItem>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodeActionApplyParams {
    pub result_id: u32,
    /// Index into the result's actions.
    pub index: u32,
    /// The person agreed to create, rename or delete files outside the
    /// workspace folder.
    #[ts(as = "Option<bool>", optional)]
    #[serde(default)]
    pub allow_outside: bool,
}

/// A command that a code action runs and its language server does not
/// offer: the UI runs it as one of its own or an extension's.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClientCommand {
    pub command: String,
    #[ts(type = "Array<unknown>")]
    pub arguments: Vec<serde_json::Value>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodeActionApplyResult {
    /// What its edit did. With `edit.outside` set nothing was done: the
    /// person is asked, and the action applied again with `allowOutside`.
    pub edit: EditResult,
    /// Its command, when the UI is to run it.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<ClientCommand>,
}

/// Asks for the signatures of the call at the primary cursor.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SignatureHelpParams {
    pub buffer_id: u32,
    /// The char just typed; only a trigger character of the server asks.
    /// `None` when the person asked or the cursor moved.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trigger_character: Option<String>,
    /// The signatures show already: asked again as the text or the cursor changed.
    #[ts(as = "Option<bool>", optional)]
    #[serde(default)]
    pub retrigger: bool,
    /// The signature the person chose with Up and Down.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_signature: Option<u32>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ParameterItem {
    /// Chars of the signature's label that name the parameter; equal when
    /// the label does not show it.
    pub start: u32,
    pub end: u32,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub documentation: Option<Markup>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SignatureItem {
    pub label: String,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub documentation: Option<Markup>,
    pub parameters: Vec<ParameterItem>,
    /// This signature's own active parameter, over the result's.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_parameter: Option<u32>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SignatureHelpResult {
    /// Empty when there is no call at the cursor.
    pub signatures: Vec<SignatureItem>,
    pub active_signature: u32,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_parameter: Option<u32>,
}

/// How an occurrence of the symbol at the cursor uses it.
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum HighlightKind {
    /// The same word, without a language's knowledge.
    Text,
    Read,
    Write,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HighlightItem {
    pub range: CharRange,
    pub kind: HighlightKind,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HighlightsResult {
    /// `None` when no language server of the buffer gives highlights.
    pub highlights: Option<Vec<HighlightItem>>,
}

/// The highlights to draw in a buffer until its text changes.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SetHighlightsParams {
    pub buffer_id: u32,
    /// The text version they are for; highlights for another are dropped.
    pub version: u32,
    pub highlights: Vec<HighlightItem>,
}

/// A highlight's cells in a rendered line.
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HighlightMark {
    pub start: u32,
    pub end: u32,
    pub kind: HighlightKind,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSymbolsParams {
    pub query: String,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSymbolItem {
    pub name: String,
    /// LSP's `SymbolKind`.
    pub kind: u32,
    /// The symbol it is in, such as its class.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub container: Option<String>,
    /// Absolute path.
    pub path: String,
    pub line: u32,
    /// Chars of `line` of the symbol's name.
    pub start: u32,
    pub end: u32,
    /// Resolve the location on selection. Its range may need to be
    /// requested or converted using the file's text.
    pub resolve: bool,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSymbolsResult {
    /// Names this list for `language/workspaceSymbolResolve`.
    pub result_id: u32,
    pub symbols: Vec<WorkspaceSymbolItem>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSymbolResolveParams {
    pub result_id: u32,
    pub index: u32,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSymbolResolveResult {
    /// `None` when the symbol is gone.
    pub symbol: Option<WorkspaceSymbolItem>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SelectionRangesResult {
    /// The buffer's selections, the primary one first.
    pub selections: Vec<CharRange>,
    /// For each selection, the ranges around it from the smallest out;
    /// `None` when no language server gives them.
    pub ranges: Option<Vec<Vec<CharRange>>>,
}

/// Formats a range: its own, or the primary selection (its line when the
/// selection is empty).
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FormatRangeParams {
    pub buffer_id: u32,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub range: Option<CharRange>,
}

/// Formats after a char was typed at the primary cursor.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FormatOnTypeParams {
    pub buffer_id: u32,
    /// The char typed: one of the server's trigger characters, or `\n`.
    pub ch: String,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FormatResult {
    /// A language server took the request, even when nothing changed.
    pub formatted: bool,
    pub state: BufferState,
}
