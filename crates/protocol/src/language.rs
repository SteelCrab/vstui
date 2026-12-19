//! Language features: what the UI asks of language servers, and what the
//! server reports about them. Positions are 0-based lines and chars
//! (Unicode scalar values) of a line, as the editor counts them.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{BufferState, TextPosition, TextRange};

/// A cell of the editor's text area, counted from its top left.
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CellPosition {
    pub row: u32,
    pub col: u32,
}

/// Asks for the hover at the primary cursor, or at a cell under the mouse.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HoverParams {
    pub buffer_id: u32,
    #[ts(optional)]
    #[serde(default)]
    pub at: Option<CellPosition>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HoverResult {
    /// Empty when there is nothing to show.
    pub text: String,
    /// `text` is Markdown; else plain text.
    pub markdown: bool,
}

/// What a location request looks for.
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum LocationKind {
    Definition,
    Declaration,
    TypeDefinition,
    Implementation,
    References,
}

/// Locations of the symbol at the primary cursor.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocationsParams {
    pub buffer_id: u32,
    pub kind: LocationKind,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocationItem {
    /// Absolute path.
    pub path: String,
    pub line: u32,
    /// Chars of `line`. A range that goes on past the line ends at its end.
    pub start: u32,
    pub end: u32,
    /// The line's text, without leading blanks.
    pub preview: String,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocationsResult {
    pub locations: Vec<LocationItem>,
}

/// Asks for completions at the primary cursor.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CompletionParams {
    pub buffer_id: u32,
    /// The typed char that asked, one of the server's trigger characters;
    /// `None` when the person asked (Ctrl+Space) or typed a word char.
    #[ts(optional)]
    #[serde(default)]
    pub trigger_character: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CompletionEntry {
    pub label: String,
    /// LSP's `CompletionItemKind` (1 text, 2 method, 3 function, …); 0 when
    /// the server gave none.
    pub kind: u32,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub documentation: Option<String>,
    /// The text the typed word is matched against.
    pub filter_text: String,
    /// Orders items that match equally well.
    pub sort_text: String,
    /// The text accepting inserts, snippet placeholders removed.
    pub insert_text: String,
    /// The snippet as the server sent it, when the item is a snippet.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snippet: Option<String>,
    pub preselect: bool,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CompletionResult {
    /// Names this list for `language/completionApply`.
    pub result_id: u32,
    pub items: Vec<CompletionEntry>,
    /// Typing more should ask again.
    pub is_incomplete: bool,
    /// The word chars before the cursor when asked; the list is filtered by
    /// what the person types after them.
    pub prefix: String,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CompletionApplyParams {
    pub buffer_id: u32,
    pub result_id: u32,
    /// Index into the result's items.
    pub index: u32,    /// The clipboard text, for `$CLIPBOARD` in a snippet.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clipboard: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CompletionResolveParams {
    pub result_id: u32,
    pub index: u32,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CompletionResolveResult {
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub documentation: Option<String>,
}

/// The name a rename starts from.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PrepareRenameResult {
    pub placeholder: Option<String>,
    /// Why the symbol at the cursor cannot be renamed.
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RenameParams {
    pub buffer_id: u32,
    pub new_name: String,
}

/// What applying a language server's edit across files did.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[derive(Default)]
pub struct EditResult {
    /// Buffers that changed, opened for it when they were not open. They
    /// keep the change unsaved.
    pub buffers: Vec<BufferState>,
    /// Files created, renamed or deleted on disk.
    pub files: u32,
    /// Files that could not be changed, as `path: reason`, or why there was
    /// no edit.
    pub errors: Vec<String>,
    /// Files outside the workspace folder affected by this edit.
    /// Nothing was changed. The person is asked first.
    #[ts(as = "Option<Vec<String>>", optional)]
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub outside: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SymbolItem {
    pub name: String,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// LSP's `SymbolKind` (5 class, 6 method, 12 function, …).
    pub kind: u32,
    /// How deep it is nested in other symbols.
    pub depth: u32,
    pub line: u32,
    /// Chars of `line` of the symbol's name.
    pub start: u32,
    pub end: u32,
    /// The first and the last line of the whole symbol, its body included.
    pub start_line: u32,
    pub end_line: u32,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SymbolsResult {
    /// In document order, each after the symbol it is in.
    pub symbols: Vec<SymbolItem>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LanguageRestartParams {
    /// Restarts the servers of this buffer; all servers when `None`.
    pub buffer_id: Option<u32>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub enum ProblemSeverity {
    Error,
    Warning,
    Info,
    Hint,
}

/// One diagnostic, as the Problems panel lists it.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    pub line: u32,
    pub column: u32,
    pub end_line: u32,
    pub end_column: u32,
    pub severity: ProblemSeverity,
    pub message: String,
    /// Who reported it, such as `rustc`.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

/// The problems of one file changed.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsParams {
    /// Absolute path.
    pub path: String,
    /// Every problem the file has now, by line.
    pub problems: Vec<Problem>,
    /// The file's buffer, drawn again with them, when it is open.
    pub buffers: Vec<BufferState>,
}

/// A problem's cells in a rendered line.
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProblemMark {
    pub start: u32,
    pub end: u32,
    pub severity: ProblemSeverity,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum LanguageServerState {
    Starting,
    Running,
    /// The program was not found on PATH.
    Missing,
    /// It stopped too often and was not started again.
    Crashed,
    Stopped,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LanguageServerStatus {
    /// The program's name, such as `rust-analyzer`.
    pub name: String,
    /// The language ids of the documents it serves.
    pub languages: Vec<String>,
    pub root: String,
    pub state: LanguageServerState,
    /// Why it is missing or stopped.
    pub message: Option<String>,
    /// Work the server reports, such as `Indexing 40%`.
    pub progress: Option<String>,
    /// The features it offers, by their capability names, such as
    /// `codeActionProvider`.
    #[ts(as = "Option<Vec<String>>", optional)]
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub providers: Vec<String>,
    /// The kinds of code actions it gives, such as `source.organizeImports`.
    #[ts(as = "Option<Vec<String>>", optional)]
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub code_action_kinds: Vec<String>,
    #[ts(as = "Option<Vec<String>>", optional)]
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub signature_triggers: Vec<String>,
}

/// Every language server and its state.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LanguageStatusParams {
    pub servers: Vec<LanguageServerStatus>,
}

/// A message a language server shows to the person.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LanguageMessageParams {
    pub text: String,
    pub error: bool,
}

/// A language server changed open buffers (`workspace/applyEdit`).
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LanguageEditedParams {
    pub buffers: Vec<BufferState>,
}

/// Asks where an extension's language provider is asked: at the primary
/// cursor, or at the char of a cell under the mouse.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LanguagePositionParams {
    pub buffer_id: u32,
    #[ts(optional)]
    #[serde(default)]
    pub at: Option<CellPosition>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LanguagePositionResult {
    /// VS Code's position (UTF-16 code units); `None` past the end of the
    /// line under the mouse.
    pub position: Option<TextPosition>,
    /// The word before the position, which a completion replaces.
    pub prefix: String,
}

/// A location an extension gave, in VS Code's positions.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExternalLocation {
    pub uri: String,
    pub range: TextRange,
}

/// Turns extensions' locations into locations as the UI lists them.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DescribeLocationsParams {
    pub locations: Vec<ExternalLocation>,
}

/// A problem an extension reports, in VS Code's positions.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExternalDiagnostic {
    pub range: TextRange,
    /// VS Code's severity: 0 error, 1 warning, 2 information, 3 hint.
    pub severity: u32,
    pub message: String,
    #[ts(optional)]
    #[serde(default)]
    pub source: Option<String>,
    #[ts(optional)]
    #[serde(default)]
    pub code: Option<String>,
}

/// The problems a source (an extension's diagnostic collection) reports
/// for a file; they replace what it reported before. They show with the
/// language servers' problems.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SetDiagnosticsParams {
    /// Such as `publisher.name:collection`.
    pub source: String,
    pub path: String,
    pub diagnostics: Vec<ExternalDiagnostic>,
}

/// Puts an extension's completion in place of the word before the cursor.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InsertCompletionParams {
    pub buffer_id: u32,
    pub text: String,
    /// `text` is a snippet: placeholders become their default text and the
    /// cursor goes to `$0`, else to the end.
    pub snippet: bool,    /// The clipboard text, for `$CLIPBOARD` in a snippet.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clipboard: Option<String>,
}
