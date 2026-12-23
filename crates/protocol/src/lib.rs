//! Messages between the UI and the server.
//!
//! The transport is newline-delimited JSON-RPC 2.0 over stdio. Every type
//! here also exists in TypeScript, generated into `packages/protocol`.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub mod bindings;
mod actions;
mod debug;
mod diff;
mod language;
mod markdown;
mod snippets;
mod tasks;
mod terminal;
mod trust;
mod variables;

pub use actions::*;
pub use debug::*;
pub use diff::*;
pub use language::*;
pub use markdown::*;
pub use snippets::*;
pub use tasks::*;
pub use terminal::*;
pub use trust::*;
pub use variables::*;

/// Declares every method with its params and result types. This generates
/// the [`Request`] enum and the TypeScript method map.
macro_rules! methods {
    ($($name:literal => $variant:ident($params:ty) -> $result:ty;)*) => {
        #[derive(Debug, Deserialize)]
        #[serde(tag = "method", content = "params")]
        pub enum Request {
            $(#[serde(rename = $name)] $variant($params),)*
        }

        /// `(method, params type, result type)` for every method.
        pub fn method_table(cfg: &ts_rs::Config) -> Vec<(&'static str, String, String)> {
            vec![$(($name, <$params as TS>::name(cfg), <$result as TS>::name(cfg)),)*]
        }
    };
}

methods! {
    "initialize" => Initialize(InitializeParams) -> InitializeResult;
    "fs/list" => FsList(FsListParams) -> FsListResult;
    "files/search" => FilesSearch(FilesSearchParams) -> FilesSearchResult;
    "workspace/search" => WorkspaceSearch(WorkspaceSearchParams) -> WorkspaceSearchResult;
    "workspace/replace" => WorkspaceReplace(WorkspaceReplaceParams) -> WorkspaceReplaceResult;
    "diff/compare" => DiffCompare(DiffParams) -> DiffResult;
    "scm/status" => ScmStatus(Empty) -> ScmStatus;
    "scm/stage" => ScmStage(ScmPaths) -> ScmResult;
    "scm/unstage" => ScmUnstage(ScmPaths) -> ScmResult;
    "scm/discard" => ScmDiscard(ScmPaths) -> ScmResult;
    "scm/commit" => ScmCommit(ScmCommitParams) -> ScmResult;
    "scm/init" => ScmInit(Empty) -> ScmResult;
    "settings/get" => SettingsGet(Empty) -> SettingsState;
    "settings/update" => SettingsUpdate(SettingsUpdateParams) -> SettingsResult;
    "settings/file" => SettingsFile(SettingsFileParams) -> SettingsFileResult;
    "settings/contribute" => SettingsContribute(SettingsContributeParams) -> SettingsResult;
    "keybindings/get" => KeybindingsGet(Empty) -> KeybindingsState;
    "keybindings/file" => KeybindingsFile(Empty) -> SettingsFileResult;
    "keybindings/add" => KeybindingsAdd(KeybindingsAddParams) -> KeybindingsResult;
    "agents/send" => AgentsSend(AgentsSendParams) -> AgentsSendResult;
    "agents/stopTurn" => AgentsStopTurn(AgentsStopTurnParams) -> Empty;
    "agents/stop" => AgentsStop(Empty) -> Empty;
    "agents/new" => AgentsNew(Empty) -> Empty;
    "agents/models" => AgentsModels(AgentModelsParams) -> AgentModels;
    "remote/hosts" => RemoteHosts(Empty) -> RemoteHostsResult;
    "remote/recent" => RemoteRecent(Empty) -> RemoteRecentResult;
    "remote/addRecent" => RemoteAddRecent(RemoteFolder) -> RemoteRecentResult;
    "remote/settings" => RemoteSettings(Empty) -> RemoteSshSettings;
    "commandHistory/get" => CommandHistoryGet(Empty) -> CommandHistory;
    "commandHistory/add" => CommandHistoryAdd(CommandHistoryAddParams) -> CommandHistory;
    "commandHistory/clear" => CommandHistoryClear(Empty) -> CommandHistory;
    "buffer/open" => BufferOpen(OpenParams) -> BufferState;
    "buffer/command" => BufferCommand(CommandParams) -> BufferState;
    "buffer/copy" => BufferCopy(CopyParams) -> CopyResult;
    "buffer/find" => BufferFind(FindParams) -> BufferState;
    "buffer/save" => BufferSave(BufferRef) -> BufferState;
    "buffer/close" => BufferClose(BufferRef) -> Empty;
    "language/hover" => LanguageHover(HoverParams) -> HoverResult;
    "language/locations" => LanguageLocations(LocationsParams) -> LocationsResult;
    "language/completion" => LanguageCompletion(CompletionParams) -> CompletionResult;
    "language/completionResolve" => LanguageCompletionResolve(CompletionResolveParams) -> CompletionResolveResult;
    "language/completionApply" => LanguageCompletionApply(CompletionApplyParams) -> BufferState;
    "language/prepareRename" => LanguagePrepareRename(BufferRef) -> PrepareRenameResult;
    "language/rename" => LanguageRename(RenameParams) -> EditResult;
    "language/format" => LanguageFormat(BufferRef) -> BufferState;
    "language/symbols" => LanguageSymbols(BufferRef) -> SymbolsResult;
    "language/foldingRanges" => LanguageFoldingRanges(BufferRef) -> FoldingRangesResult;
    "language/restart" => LanguageRestart(LanguageRestartParams) -> Empty;
    "language/applyWorkspaceEdit" => LanguageApplyWorkspaceEdit(WorkspaceEditParams) -> EditResult;
    "language/codeActions" => LanguageCodeActions(CodeActionsParams) -> CodeActionsResult;
    "language/codeActionApply" => LanguageCodeActionApply(CodeActionApplyParams) -> CodeActionApplyResult;
    "language/signatureHelp" => LanguageSignatureHelp(SignatureHelpParams) -> SignatureHelpResult;
    "language/documentHighlights" => LanguageDocumentHighlights(BufferRef) -> HighlightsResult;
    "language/workspaceSymbols" => LanguageWorkspaceSymbols(WorkspaceSymbolsParams) -> WorkspaceSymbolsResult;
    "language/workspaceSymbolResolve" => LanguageWorkspaceSymbolResolve(WorkspaceSymbolResolveParams) -> WorkspaceSymbolResolveResult;
    "language/selectionRanges" => LanguageSelectionRanges(BufferRef) -> SelectionRangesResult;
    "language/formatRange" => LanguageFormatRange(FormatRangeParams) -> FormatResult;
    "language/formatOnType" => LanguageFormatOnType(FormatOnTypeParams) -> FormatResult;
    "terminal/create" => TerminalCreate(TerminalCreateParams) -> TerminalCreateResult;
    "terminal/input" => TerminalInput(TerminalInputParams) -> Empty;
    "terminal/resize" => TerminalResize(TerminalResizeParams) -> Empty;
    "terminal/scroll" => TerminalScroll(TerminalScrollParams) -> Empty;
    "terminal/clear" => TerminalClear(TerminalRef) -> Empty;
    "terminal/kill" => TerminalKill(TerminalRef) -> Empty;
    "language/position" => LanguagePosition(LanguagePositionParams) -> LanguagePositionResult;
    "language/describeLocations" => LanguageDescribeLocations(DescribeLocationsParams) -> LocationsResult;
    "language/setDiagnostics" => LanguageSetDiagnostics(SetDiagnosticsParams) -> Empty;
    "language/insertCompletion" => LanguageInsertCompletion(InsertCompletionParams) -> BufferState;
    "workspace/trust" => WorkspaceTrust(Empty) -> TrustState;
    "workspace/setTrust" => WorkspaceSetTrust(SetTrustParams) -> TrustState;
    "buffer/text" => BufferText(BufferTextParams) -> BufferTextResult;
    "buffer/edit" => BufferEdit(BufferEditParams) -> BufferState;
    "buffer/select" => BufferSelect(BufferSelectParams) -> BufferState;
    "buffer/reveal" => BufferReveal(BufferRevealParams) -> BufferState;
    "buffer/openVirtual" => BufferOpenVirtual(OpenVirtualParams) -> BufferState;
    "buffer/setText" => BufferSetText(SetTextParams) -> BufferState;
    "buffer/setFoldingRanges" => BufferSetFoldingRanges(SetFoldingRangesParams) -> BufferState;
    "buffer/setHighlights" => BufferSetHighlights(SetHighlightsParams) -> BufferState;
    "buffer/wordHighlights" => BufferWordHighlights(BufferRef) -> HighlightsResult;
    "buffer/selectionRanges" => BufferSelectionRanges(BufferRef) -> SelectionRangesResult;
    "fs/stat" => FsStat(FsPath) -> FsStatResult;
    "fs/readFile" => FsReadFile(FsPath) -> FsReadFileResult;
    "fs/writeFile" => FsWriteFile(FsWriteFileParams) -> Empty;
    "fs/readDirectory" => FsReadDirectory(FsPath) -> FsReadDirectoryResult;
    "fs/createDirectory" => FsCreateDirectory(FsPath) -> Empty;
    "fs/delete" => FsDelete(FsDeleteParams) -> Empty;
    "fs/rename" => FsRename(FsRenameParams) -> Empty;
    "files/find" => FilesFind(FilesFindParams) -> FilesFindResult;
    "debug/configurations" => DebugConfigurations(Empty) -> DebugConfigurationsResult;
    "debug/openLaunchJson" => DebugOpenLaunchJson(Empty) -> DebugLaunchFileResult;
    "debug/getState" => DebugGetState(Empty) -> DebugState;
    "debug/start" => DebugStart(DebugStartParams) -> DebugStartResult;
    "debug/stop" => DebugStop(Empty) -> Empty;
    "debug/restart" => DebugRestart(Empty) -> Empty;
    "debug/control" => DebugControl(DebugControlParams) -> Empty;
    "debug/selectFrame" => DebugSelectFrame(DebugFrameParams) -> Empty;
    "debug/variables" => DebugVariables(DebugVariablesParams) -> DebugVariablesResult;
    "debug/evaluate" => DebugEvaluate(DebugEvaluateParams) -> DebugEvaluateResult;
    "debug/hover" => DebugHover(DebugHoverParams) -> DebugHoverResult;
    "debug/setVariable" => DebugSetVariable(DebugSetVariableParams) -> DebugVariable;
    "debug/toggleBreakpoint" => DebugToggleBreakpoint(DebugLineParams) -> Empty;
    "debug/setBreakpoint" => DebugSetBreakpoint(DebugSetBreakpointParams) -> Empty;
    "debug/enableBreakpoint" => DebugEnableBreakpoint(DebugEnableParams) -> Empty;
    "debug/removeBreakpoint" => DebugRemoveBreakpoint(DebugBreakpointRef) -> Empty;
    "debug/removeAllBreakpoints" => DebugRemoveAllBreakpoints(Empty) -> Empty;
    "debug/setWatches" => DebugSetWatches(DebugWatchesParams) -> Empty;
    "debug/runInTerminalDone" => DebugRunInTerminalDone(DebugRunInTerminalDoneParams) -> Empty;
    "snippets/list" => SnippetsList(SnippetsListParams) -> SnippetsListResult;
    "snippets/completion" => SnippetsCompletion(BufferRef) -> CompletionResult;
    "snippets/insert" => SnippetsInsert(SnippetsInsertParams) -> BufferState;
    "snippets/contribute" => SnippetsContribute(SnippetsContributeParams) -> Empty;
    "snippets/file" => SnippetsFile(SnippetsFileParams) -> SnippetsFileResult;
    "tasks/list" => TasksList(Empty) -> TasksListResult;
    "tasks/resolve" => TasksResolve(TasksResolveParams) -> TasksResolveResult;
    "tasks/configure" => TasksConfigure(TasksConfigureParams) -> TasksConfigureResult;
    "syntax/highlight" => SyntaxHighlight(HighlightParams) -> HighlightResult;
    "markdown/image" => MarkdownImage(PreviewImageParams) -> PreviewImageResult;
    "shutdown" => Shutdown(Empty) -> Empty;
}

/// Declares every notification the server sends without a request. This
/// generates the [`Notification`] enum and the TypeScript notification map.
macro_rules! notifications {
    ($($name:literal => $variant:ident($params:ty);)*) => {
        /// Serializes as `{"method":...,"params":...}`; the server adds `"jsonrpc"`.
        #[derive(Debug, Serialize)]
        #[serde(tag = "method", content = "params")]
        pub enum Notification {
            $(#[serde(rename = $name)] $variant($params),)*
        }

        /// `(method, params type)` for every notification.
        pub fn notification_table(cfg: &ts_rs::Config) -> Vec<(&'static str, String)> {
            vec![$(($name, <$params as TS>::name(cfg)),)*]
        }
    };
}

notifications! {
    "fs/changed" => FsChanged(FsChangedParams);
    "scm/changed" => ScmChanged(ScmChangedParams);
    "settings/changed" => SettingsChanged(SettingsChangedParams);
    "keybindings/changed" => KeybindingsChanged(KeybindingsState);
    "agents/event" => AgentsEvent(AgentsEventParams);
    "language/diagnostics" => LanguageDiagnostics(DiagnosticsParams);
    "language/status" => LanguageStatus(LanguageStatusParams);
    "language/message" => LanguageMessage(LanguageMessageParams);
    "language/edited" => LanguageEdited(LanguageEditedParams);
    "terminal/screen" => TerminalScreen(TerminalScreenParams);
    "terminal/exit" => TerminalExit(TerminalExitParams);
    "terminal/output" => TerminalOutput(TerminalOutputParams);
    "workspace/trustRequired" => WorkspaceTrustRequired(TrustState);
    "workspace/trustChanged" => WorkspaceTrustChanged(TrustState);
    "debug/state" => DebugStateChanged(DebugState);
    "debug/output" => DebugOutput(DebugOutputParams);
    "debug/runInTerminal" => DebugRunInTerminal(DebugRunInTerminalParams);
}

/// A folder on a remote host, opened over SSH.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteFolder {
    /// What ssh connects to: `user@host` or a `Host` of the SSH config.
    pub host: String,
    /// Absolute path on the host.
    pub path: String,
}

/// The hosts of the SSH config file, for Remote-SSH: Connect to Host.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteHostsResult {
    /// `Host` names without wildcards, in file order, `Include`s followed.
    pub hosts: Vec<String>,
    /// The config file read; empty when there is no home folder.
    pub config_file: String,
}

/// Remote folders opened before, newest first.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteRecentResult {
    pub folders: Vec<RemoteFolder>,
}

/// The commands run from the Command Palette, most recent first: VS Code's
/// "recently used" commands, by id. The server keeps them in its user
/// settings folder, at most `limit`: `workbench.commandPalette.history` of
/// its user settings, read fresh at each request (0: the history is off).
/// So the machine that keeps the list sets its limit, whichever window
/// asks. `commandHistory/get` also cuts the file to the limit, and
/// `commandHistory/clear` empties it.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CommandHistory {
    pub commands: Vec<String>,
    pub limit: u32,
}

/// Puts `command` first in the command history; nothing while the history is off.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CommandHistoryAddParams {
    pub command: String,
}

/// The `remote.SSH.*` settings of this machine's user settings.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSshSettings {
    /// The ssh program.
    pub path: String,
    /// Empty means `~/.ssh/config`.
    pub config_file: String,
    /// Where vstui-server is on the remote host; the remote shell expands `~`.
    pub server_path: String,
    /// Copy vstui-server to the host when it is missing or another version.
    pub install_server: bool,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AgentEffort {
    Low,
    Medium,
    High,
    Xhigh,
    Max,
    Ultra,
    Persistent,
    /// Claude Code only: xhigh with automatic workflows.
    Ultracode,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AgentSpeed {
    Standard,
    Fast,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AgentApproval {
    /// Plan without granting write access or reusing a session with edit rights.
    Plan,
    Ask,
    Auto,
    Full,
}

/// Asks the CLI of `claude`, `codex`, `antigravity` or `opencode`, on the
/// machine that runs the chats, for its models.
#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AgentModelsParams {
    pub provider: String,
    // A local account UUID. Omit to keep the CLI's default configuration.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
}

/// Public picker fields only. A CLI's answer can also contain the account,
/// instructions and other private data. The CLI takes `id` as its model; an
/// empty one is the CLI's own default. An alias or the default stands for
/// the `resolved` ID now. Without `efforts` the CLI did not say.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentModel {
    pub id: String,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub efforts: Option<Vec<AgentEffort>>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_effort: Option<AgentEffort>,
    pub fast: bool,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u32>,
}

/// The CLI's version and what it listed: nothing when it cannot.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
pub struct AgentModels {
    pub version: Option<String>,
    pub models: Vec<AgentModel>,
}

/// Explicit chat choices. Never take these from workspace settings or a restored layout.
#[derive(Debug, Default, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentOptions {
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effort: Option<AgentEffort>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed: Option<AgentSpeed>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approval: Option<AgentApproval>,
    // The user approved this turn. A subsequent send must ask again.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confirmed: Option<bool>,
    // Isolated, read-only investigation. Older servers reject this option.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worker: Option<bool>,
}

/// A CLI conversation, scoped to the profile that created it. Policy is
/// compared with the current turn, never used to grant permissions.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSession {
    pub id: String,
    pub provider: String,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    pub policy: String,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
pub struct AgentResume {
    pub session: AgentSession,
    // Bounded conversation excerpt, only sent to the CLI on a fresh start.
    pub fallback: String,
}

/// A prompt for the agent. It starts a turn: the agent's process runs
/// until it answers, fails or is stopped.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentsSendParams {
    pub prompt: String,
    /// The active editor. With `agents.includeActiveFile` on, its file,
    /// cursor line and selected text go with the prompt.
    pub buffer_id: Option<u32>,
    // A conversation in this window. Older clients use the default chat.
    #[ts(optional)]
    pub chat_id: Option<u32>,
    // Select a configured provider for this chat, never a program or arguments.
    #[ts(optional)]
    pub provider: Option<String>,
    // A local account UUID. Omit to keep the CLI's default configuration.
    #[ts(optional)]
    pub account_id: Option<String>,
    // Base64-encoded image contents. Never paths on the server.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub images: Option<Vec<String>>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options: Option<AgentOptions>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resume: Option<AgentResume>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentsSendResult {
    /// Numbers the turn's `agents/event` notifications.
    pub turn: u32,
    /// The context sent with the prompt, such as `src/main.rs:12`.
    pub context: Option<String>,
}

/// Stops only this turn. A turn that ended already has no effect.
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
pub struct AgentsStopTurnParams {
    pub turn: u32,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SubagentStatus {
    Running,
    Completed,
    Failed,
    Stopped,
}

/// Something the agent did in a turn.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AgentEvent {
    /// Display metadata from the main Claude Code process, never a model override.
    ClaudeInfo {
        model: Option<String>,
        version: Option<String>,
    },
    /// More of the agent's answer, to append.
    Text {
        text: String,
    },
    /// The agent used a tool: `Edit` and a file, `Bash` and a command.
    Tool {
        name: String,
        detail: String,
    },
    /// A native child of the current turn. Never includes child prompts or replies.
    Subagent {
        id: String,
        label: String,
        status: SubagentStatus,
    },
    /// A raster image from a tool result. The data is base64 without a URL prefix.
    Image {
        data: String,
        #[serde(rename = "mimeType")]
        mime_type: String,
    },
    Error {
        message: String,
    },
    /// Token counts for the latest context, or a turn total when the CLI reports only that.
    Usage {
        used: u32,
        limit: Option<u32>,
        #[serde(rename = "turnOnly")]
        turn_only: bool,
    },
    /// Account quota for one rate-limit window, distinct from chat context.
    Quota {
        window: String,
        #[serde(rename = "basisPoints")]
        basis_points: u32,
        #[serde(rename = "resetsAt")]
        resets_at: Option<u32>,
    },
    /// The turn ended. `stopped`: by `agents/stopTurn`, `agents/stop` or `agents/new`.
    Done {
        ok: bool,
        stopped: bool,
    },
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentsEventParams {
    pub turn: u32,
    pub event: AgentEvent,
    // Only present on successful completion of a resumable chat turn.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session: Option<AgentSession>,
}

/// A settings file changed on disk and the settings that apply changed.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SettingsChangedParams {
    pub state: SettingsState,
    /// Open buffers drawn again for new settings.
    pub buffers: Vec<BufferState>,
}

/// Something in the git folder changed: the index, a branch, HEAD.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScmChangedParams {
    /// Open buffers whose gutter marks changed.
    pub buffers: Vec<BufferState>,
}

/// Files or folders under the workspace changed on disk.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FsChangedParams {
    /// Changed paths, absolute. A folder may stand for anything inside it.
    pub paths: Vec<String>,
    /// Open buffers that had no unsaved changes and were reloaded.
    pub buffers: Vec<BufferState>,
    /// Open buffers with unsaved changes whose file changed.
    pub conflicts: Vec<u32>,
}

/// How a file differs, with VS Code's letter.
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ChangeKind {
    /// `M`
    Modified,
    /// `A`
    Added,
    /// `D`
    Deleted,
    /// `R`
    Renamed,
    /// `C`
    Copied,
    /// `T`
    TypeChanged,
    /// `U`: not tracked by git.
    Untracked,
    /// `!`: unmerged.
    Conflict,
}

/// One file in a source control group.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScmChange {
    /// Relative to the repository's top folder, with `/` between parts.
    pub path: String,
    pub kind: ChangeKind,
    /// The old path of a renamed or copied file.
    pub orig_path: Option<String>,
}

/// The repository the workspace is in, and its changes.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScmRepo {
    /// Absolute path of the repository's top folder.
    pub root: String,
    /// The branch, or a short commit id when no branch is checked out.
    pub branch: String,
    pub upstream: Option<String>,
    /// Commits on the branch that its upstream does not have.
    pub ahead: u32,
    /// Commits on the upstream that the branch does not have.
    pub behind: u32,
    /// Unmerged files.
    pub merge: Vec<ScmChange>,
    /// Changes in the index.
    pub staged: Vec<ScmChange>,
    /// Changes in the working tree, and untracked files.
    pub changes: Vec<ScmChange>,
    /// The groups hold only the first entries git listed.
    pub truncated: bool,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScmStatus {
    /// `None` when the workspace is not in a git repository.
    pub repo: Option<ScmRepo>,
    /// The `git` command was not found.
    pub git_missing: bool,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScmPaths {
    /// Relative to the repository's top folder, as `ScmChange` has them.
    pub paths: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScmCommitParams {
    pub message: String,
    /// Stage every entry of the Changes group first.
    pub all: bool,
}

/// What a source control action did.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScmResult {
    /// The status after the action.
    pub status: ScmStatus,
    /// Why the action failed, as git says it.
    pub error: Option<String>,
    /// Open buffers that changed: reloaded, or new gutter marks.
    pub buffers: Vec<BufferState>,
    /// Open buffers with unsaved changes whose file changed.
    pub conflicts: Vec<u32>,
}

/// A request as it arrives: `{"jsonrpc":"2.0","id":1,"method":...,"params":...}`.
#[derive(Debug, Deserialize)]
pub struct Incoming {
    pub id: u64,
    #[serde(flatten)]
    pub request: Request,
}

#[derive(Debug, Serialize)]
pub struct Response<T> {
    pub jsonrpc: &'static str,
    pub id: u64,
    pub result: T,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
pub struct RpcError {
    pub code: i32,
    pub message: String,
}

impl RpcError {
    pub const PARSE: i32 = -32700;
    pub const INVALID_REQUEST: i32 = -32600;
    pub const SERVER: i32 = -32000;
}

#[derive(Debug, Serialize)]
pub struct ErrorResponse {
    pub jsonrpc: &'static str,
    pub id: Option<u64>,
    pub error: RpcError,
}

#[derive(Debug, Default, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
pub struct Empty {}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InitializeParams {
    /// Workspace folder. The server's working directory when absent.
    #[ts(optional)]
    pub root: Option<String>,
}

/// Servers that support `agents/stopTurn` report their limit in `maxConcurrentChats`.
/// Older servers allow one regular chat and only support global stop.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InitializeResult {
    /// Absolute path of the workspace folder.
    pub root: String,
    pub server_version: String,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_concurrent_chats: Option<u32>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_resume: Option<bool>,
}

/// The value of a setting.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq)]
#[serde(untagged)]
pub enum SettingValue {
    Bool(bool),
    Int(i64),
    /// A number with a fraction, of a `number` setting.
    Number(f64),
    Text(String),
    List(Vec<String>),
    /// A JSON object, such as `files.associations`.
    Object(#[ts(type = "{ [key: string]: unknown }")] serde_json::Map<String, serde_json::Value>),
}

/// What values a setting takes.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SettingKind {
    Boolean,
    Integer {
        min: i64,
        max: i64,
    },
    /// Any number, also with a fraction, between optional bounds.
    Number {
        min: Option<f64>,
        max: Option<f64>,
    },
    Enum {
        options: Vec<String>,
    },
    /// A list of glob patterns.
    Globs,
    /// Any text.
    String,
    /// A list of texts, such as a program and its arguments.
    StringList,
    /// A JSON object, edited in `settings.json`.
    Object,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SettingSchema {
    /// The key in `settings.json`, such as `editor.tabSize`.
    pub key: String,
    pub title: String,
    pub group: String,
    pub description: String,
    pub kind: SettingKind,
    pub default: SettingValue,
    /// Only the user's settings may set it, as VS Code's machine and
    /// application settings: a workspace must not choose a program to run
    /// or what it may do.
    pub user_only: bool,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SettingsScope {
    User,
    Workspace,
}

/// One `settings.json` file.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SettingsLayer {
    pub path: String,
    /// The valid values of known settings in the file.
    pub values: std::collections::BTreeMap<String, SettingValue>,
    /// One line each: a parse error, or a known setting with a wrong value.
    pub errors: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SettingsState {
    pub schema: Vec<SettingSchema>,
    /// `None` when the server has no user settings folder.
    pub user: Option<SettingsLayer>,
    /// The workspace file that workspace changes go to: `.vscode/settings.json`
    /// when it exists and `.vstui/settings.json` does not, else
    /// `.vstui/settings.json`.
    pub workspace: SettingsLayer,
    /// `.vscode/settings.json` when `.vstui/settings.json` exists too: it
    /// applies under `workspace`.
    pub workspace_base: Option<Box<SettingsLayer>>,
    /// The value that applies to every setting: workspace, else the
    /// workspace base, else user, else the default.
    pub effective: std::collections::BTreeMap<String, SettingValue>,
}

/// One entry of `keybindings.json`, as VS Code has it. A `command` that
/// starts with `-` removes the default binding of that command.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KeybindingEntry {
    /// A key, such as `ctrl+shift+p`, or a chord, such as `ctrl+k ctrl+s`.
    pub key: String,
    pub command: String,
    pub when: Option<String>,
    /// What the command gets; null when the entry has none.
    #[ts(type = "unknown")]
    pub args: Option<serde_json::Value>,
}

/// The user's `keybindings.json`, next to the user `settings.json`.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct KeybindingsState {
    /// Empty when the server has no user settings folder.
    pub path: String,
    /// The valid entries, in file order: later ones win.
    pub entries: Vec<KeybindingEntry>,
    /// One line each: a parse error, or an entry that is not one.
    pub errors: Vec<String>,
}

/// Adds entries at the end of `keybindings.json`.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KeybindingsAddParams {
    pub entries: Vec<KeybindingEntry>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KeybindingsResult {
    pub state: KeybindingsState,
    /// Why nothing was written.
    pub error: Option<String>,
}

/// Sets a setting in one `settings.json`; `value: null` removes it there.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SettingsUpdateParams {
    pub scope: SettingsScope,
    pub key: String,
    pub value: Option<SettingValue>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SettingsResult {
    pub state: SettingsState,
    /// Why nothing was written.
    pub error: Option<String>,
    /// Open buffers drawn again for new settings.
    pub buffers: Vec<BufferState>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SettingsFileParams {
    pub scope: SettingsScope,
}

/// The settings that extensions contribute. They replace the ones sent
/// before; a key the server has already is left out.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SettingsContributeParams {
    pub settings: Vec<SettingSchema>,
}

/// The path of a settings file, created when it was missing.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SettingsFileResult {
    pub path: String,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FsListParams {
    /// Absolute path of a folder.
    pub path: String,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FsListResult {
    /// Folders first, then files, each sorted by name.
    pub entries: Vec<DirEntry>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FilesSearchParams {
    /// Fuzzy query. Empty lists files by path.
    pub query: String,
    pub limit: u32,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FilesSearchResult {
    /// Best matches first, at most `limit`.
    pub items: Vec<FileMatch>,
    /// How many files matched in all.
    pub total: u32,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileMatch {
    /// Relative to the workspace folder, with `/` between parts, as stored
    /// on disk. Use it to open the file.
    pub path: String,
    /// Chars of `path` in composed form (Unicode NFC) that the query
    /// matched. Show the NFC form to put them on the right chars.
    pub indices: Vec<u32>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpenParams {
    pub path: String,
    /// Size of the editor area in cells.
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BufferRef {
    pub buffer_id: u32,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CommandParams {
    pub buffer_id: u32,
    pub command: EditorCommand,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MotionKind {
    Left,
    Right,
    Up,
    Down,
    WordLeft,
    WordRight,
    LineStart,
    LineEnd,
    DocStart,
    DocEnd,
    PageUp,
    PageDown,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum EditorCommand {
    Insert { text: String },
    Backspace,
    DeleteForward,
    /// VS Code's `deleteWordLeft` and `deleteWordRight`.
    DeleteWordLeft,
    DeleteWordRight,
    Newline,
    /// VS Code's `editor.action.insertLineAfter` and `insertLineBefore`.
    InsertLineAfter,
    InsertLineBefore,
    Tab,
    Move { motion: MotionKind, extend: bool },
    Undo,
    Redo,
    SelectAll,
    AddCursorAbove,
    AddCursorBelow,
    CollapseCursors,
    /// A click at a cell of the editor area, counted from its top left.
    Click { row: u32, col: u32, extend: bool },
    Scroll { lines: i32 },
    /// Puts a buffer line (from 0) at the top; a folded one shows its header.
    ScrollTo { line: u32 },
    Resize { width: u32, height: u32 },
    /// Clipboard text. `linewise` text goes above the line of each empty
    /// selection; see `CopyResult`.
    Paste { text: String, linewise: bool },
    /// Selects chars `start..end` of a 0-based line, as a search result
    /// gives them, and scrolls it into view.
    Select { line: u32, start: u32, end: u32 },
    /// Selects ranges, one selection each, from their start to their end;
    /// the first is the primary one. Expand and Shrink Selection use it.
    SelectRanges { ranges: Vec<CharRange> },
    /// Selects the next (or the previous) of the highlights of the symbol
    /// at the cursor, wrapping around (F7 and Shift+F7).
    MoveToHighlight { forward: bool },
    /// Snippet mode: the next tab stop (Tab).
    NextTabstop,
    /// Snippet mode: the tab stop before (Shift+Tab).
    PrevTabstop,
    /// Ends snippet mode (Escape).
    LeaveSnippet,
    /// Folds or unfolds ranges; VS Code's `editor.fold` and the like.
    Folding {
        command: FoldingCommand,
    },
}

/// VS Code's folding commands. Those without a line act at the first line
/// of each selection.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum FoldingCommand {
    /// `editor.fold`: the innermost unfolded range.
    Fold,
    /// `editor.unfold`.
    Unfold,
    /// `editor.toggleFold`.
    ToggleFold,
    FoldRecursively,
    UnfoldRecursively,
    FoldAll,
    UnfoldAll,
    /// `editor.foldLevel1` … `7`: the ranges at a nesting level that hold
    /// no selection.
    FoldLevel {
        level: u32,
    },
    FoldAllBlockComments,
    FoldAllMarkerRegions,
    UnfoldAllMarkerRegions,
    /// A click on the fold marker of a line, 1-based as `RenderLine.number`.
    ToggleLine {
        line: u32,
    },
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CopyParams {
    pub buffer_id: u32,
    /// Also remove the copied text.
    pub cut: bool,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CopyResult {
    pub text: String,
    /// The text is whole lines, copied from a cursor with no selection.
    pub linewise: bool,
    pub state: BufferState,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FindParams {
    pub buffer_id: u32,
    pub action: FindAction,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum FindAction {
    /// Sets the query and selects the first match at or after the cursor.
    Search { query: FindQuery },
    Next,
    Previous,
    /// Replaces the selected match, then selects the next one.
    Replace { replacement: String },
    ReplaceAll { replacement: String },
    /// Puts a cursor on every match.
    SelectAll,
    Close,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FindQuery {
    pub text: String,
    pub regex: bool,
    pub case_sensitive: bool,
    pub whole_word: bool,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FindStatus {
    pub match_count: u32,
    /// 1-based index of the selected match.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current: Option<u32>,
    /// Why the query is not a valid regex.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSearchParams {
    pub query: FindQuery,
    /// Comma-separated globs of the files to search. Empty means all.
    pub include: String,
    /// Comma-separated globs of the files to skip.
    pub exclude: String,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSearchResult {
    /// Files with matches, sorted by path.
    pub files: Vec<FileMatches>,
    pub match_count: u32,
    /// The search stopped at its match limit (10,000).
    pub truncated: bool,
    /// Why the query or a glob is not valid.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileMatches {
    /// Relative to the workspace folder, with `/` between parts, as stored
    /// on disk.
    pub path: String,
    pub matches: Vec<LineMatch>,
}

/// One match. Columns count chars.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LineMatch {
    /// 0-based line where the match starts.
    pub line: u32,
    /// Columns of the match in its line; a match that goes on past the line
    /// ends at the line's end.
    pub start: u32,
    pub end: u32,
    /// The line around the match, without leading blanks.
    pub preview: String,
    /// Column of the line where `preview` starts.
    pub preview_start: u32,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceReplaceParams {
    pub query: FindQuery,
    pub replacement: String,
    pub include: String,
    pub exclude: String,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceReplaceResult {
    /// Matches replaced, in all files.
    pub replaced: u32,
    /// Files that changed.
    pub files: u32,
    /// Open buffers that changed. They keep the change unsaved.
    pub buffers: Vec<BufferState>,
    /// Files that could not be written, as `path: reason`.
    pub errors: Vec<String>,
}

/// Everything the UI needs to draw one buffer.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BufferState {
    pub buffer_id: u32,
    /// Grows with every state the server makes. A state with a smaller
    /// number than the one shown is older: a notification can reach the UI
    /// after a newer reply.
    pub seq: u32,
    pub path: String,
    #[ts(optional)]
    pub language: Option<String>,
    pub dirty: bool,
    /// Grows with every change of the text, as VS Code's document version.
    pub version: u32,
    /// The buffer has no file (an untitled or an output buffer) and is not saved.
    pub is_virtual: bool,
    /// The buffer refuses edits, such as an extension's output.
    pub read_only: bool,
    /// Primary cursor, 1-based, for the status bar.
    pub cursor_line: u32,
    pub cursor_col: u32,
    /// Primary selection in characters, independent of tab and display widths.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selection: Option<CharRange>,
    pub cursor_count: u32,
    /// Present while a find query is active.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub find: Option<FindStatus>,
    /// The message of the most severe problem at the primary cursor.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
    /// Present in snippet mode.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snippet: Option<SnippetMode>,
    pub frame: Frame,
}

/// A place in a buffer as VS Code counts it: a 0-based line and the UTF-16
/// code units before it in the line.
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TextPosition {
    pub line: u32,
    pub character: u32,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TextRange {
    pub start: TextPosition,
    pub end: TextPosition,
}

/// A selection: where it started and where the cursor is.
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TextSelection {
    pub anchor: TextPosition,
    pub active: TextPosition,
}

/// Replaces a range with text.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TextChange {
    pub range: TextRange,
    pub text: String,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BufferTextParams {
    pub buffer_id: u32,
    /// Leave the text out: only the version and selections are wanted.
    pub include_text: bool,
}

/// A buffer's text and selections, for the extension API.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BufferTextResult {
    /// LF line breaks; `None` unless asked for.
    pub text: Option<String>,
    pub version: u32,
    pub dirty: bool,
    pub path: String,
    pub language: Option<String>,
    /// VS Code's language id, from `files.associations` and the file
    /// name; `None` when unknown.
    pub language_id: Option<String>,
    /// `\r\n` when the file uses CRLF line breaks, else `\n`.
    pub eol: String,
    /// The primary selection first.
    pub selections: Vec<TextSelection>,
}

/// Replaces ranges of the text as one undo step. The ranges are in the
/// text before the edit and must not overlap.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BufferEditParams {
    pub buffer_id: u32,
    pub edits: Vec<TextChange>,
}

/// Sets the selections, the first one primary, and scrolls to its cursor.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BufferSelectParams {
    pub buffer_id: u32,
    pub selections: Vec<TextSelection>,
}

/// Scrolls a 0-based line into view, without moving the cursor.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BufferRevealParams {
    pub buffer_id: u32,
    pub line: u32,
}

/// Opens a buffer without a file: an untitled document, or the read-only
/// text of an extension's output channel.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpenVirtualParams {
    /// The tab title, such as `Untitled-1`.
    pub name: String,
    pub text: String,
    /// A language id such as `rust`; the buffer is highlighted when the
    /// server knows it.
    pub language: Option<String>,
    pub read_only: bool,
    pub width: u32,
    pub height: u32,
}

/// Replaces the whole text of a buffer without a file. A read-only buffer
/// keeps showing its end when it showed it before.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SetTextParams {
    pub buffer_id: u32,
    pub text: String,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FsPath {
    /// Absolute path.
    pub path: String,
}

/// What `fs/stat` found. Errors name VS Code's `FileSystemError` code
/// first, such as `FileNotFound: /a/b`.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FsStatResult {
    pub is_file: bool,
    pub is_dir: bool,
    pub is_symlink: bool,
    pub size: u64,
    /// Milliseconds since 1970.
    pub mtime: u64,
    pub ctime: u64,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FsReadFileResult {
    /// The bytes, in base64.
    pub data: String,
}

/// Writes a file, creating it and its folders.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FsWriteFileParams {
    pub path: String,
    /// The bytes, in base64.
    pub data: String,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FsDirectoryEntry {
    pub name: String,
    pub is_file: bool,
    pub is_dir: bool,
    pub is_symlink: bool,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FsReadDirectoryResult {
    /// Every entry, `.git` too, sorted by name.
    pub entries: Vec<FsDirectoryEntry>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FsDeleteParams {
    pub path: String,
    /// Delete a folder with what is in it.
    pub recursive: bool,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FsRenameParams {
    pub from: String,
    pub to: String,
    /// Replace a file at `to`; otherwise that is an error.
    pub overwrite: bool,
}

/// Workspace files whose path matches a glob, as VS Code's `findFiles`.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FilesFindParams {
    /// A glob relative to the workspace folder: `**` crosses folders, `{ts,js}` picks one.
    pub include: String,
    /// A glob of files to leave out, besides `files.exclude`.
    pub exclude: Option<String>,
    pub max_results: Option<u32>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FilesFindResult {
    /// Absolute paths, sorted.
    pub paths: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    pub top: u32,
    pub left: u32,
    pub line_count: u32,
    pub lines: Vec<RenderLine>,
    pub cursors: Vec<CursorCell>,
}

/// Columns are cells from the left edge of the text area.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RenderLine {
    pub number: u32,
    pub text: String,
    pub spans: Vec<StyleSpan>,
    pub selections: Vec<CellRange>,
    /// Find matches.
    pub matches: Vec<CellRange>,
    /// How the line differs from the staged file.
    pub change: Option<LineChange>,
    /// Cells of problems on the line; left out when there are none.
    #[ts(as = "Option<Vec<ProblemMark>>", optional)]
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub marks: Vec<ProblemMark>,
    /// The line starts a range that can fold; left out when it does not.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fold: Option<FoldMark>,
    /// Occurrences of the symbol at the cursor; left out when there are none.
    #[ts(as = "Option<Vec<HighlightMark>>", optional)]
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub highlights: Vec<HighlightMark>,
}

/// A gutter fold marker: VS Code's ⌄ (expanded) or › (collapsed).
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FoldMark {
    Expanded,
    Collapsed,
}

/// A range that can fold: VS Code's `FoldingRange`. Lines are 0-based;
/// `end_line` is the last line it hides.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FoldingRangeItem {
    pub start_line: u32,
    pub end_line: u32,
    /// `comment`, `imports` or `region`.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FoldingRangesResult {
    /// `None` when no language server of the buffer gives folding ranges.
    pub ranges: Option<Vec<FoldingRangeItem>>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SetFoldingRangesParams {
    pub buffer_id: u32,
    /// The text version the ranges are for; ranges for another are dropped.
    pub version: u32,
    /// The providers' ranges; `None` folds by indentation.
    pub ranges: Option<Vec<FoldingRangeItem>>,
}

/// A gutter mark.
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum LineChange {
    Added,
    Modified,
    /// Lines after this one were removed.
    RemovedBelow,
    /// Lines before the first line were removed.
    RemovedAbove,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StyleSpan {
    pub start: u32,
    pub end: u32,
    /// Highlight name such as `keyword` or `function.method`.
    pub style: String,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CellRange {
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CursorCell {
    pub row: u32,
    pub col: u32,
    pub primary: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_parses_from_wire_json() {
        let line = r#"{"jsonrpc":"2.0","id":7,"method":"buffer/command","params":{"bufferId":3,"command":{"type":"move","motion":"wordLeft","extend":true}}}"#;
        let msg: Incoming = serde_json::from_str(line).unwrap();
        assert_eq!(msg.id, 7);
        match msg.request {
            Request::BufferCommand(p) => {
                assert_eq!(p.buffer_id, 3);
                assert_eq!(p.command, EditorCommand::Move { motion: MotionKind::WordLeft, extend: true });
            }
            other => panic!("wrong request {other:?}"),
        }
    }

    #[test]
    fn unit_command_has_only_a_type_tag() {
        let json = serde_json::to_string(&EditorCommand::Undo).unwrap();
        assert_eq!(json, r#"{"type":"undo"}"#);
    }

    #[test]
    fn unknown_method_is_an_error() {
        let line = r#"{"jsonrpc":"2.0","id":1,"method":"nope","params":{}}"#;
        assert!(serde_json::from_str::<Incoming>(line).is_err());
    }

    #[test]
    fn stopping_one_turn_requires_an_explicit_id_and_support_from_the_server() -> Result<(), serde_json::Error> {
        let old: InitializeResult = serde_json::from_str(r#"{"root":"/w","serverVersion":"0.1.2"}"#)?;
        assert_eq!(old.max_concurrent_chats, None);
        let request: Incoming = serde_json::from_str(r#"{"id":1,"method":"agents/stopTurn","params":{"turn":7}}"#)?;
        assert!(matches!(request.request, Request::AgentsStopTurn(AgentsStopTurnParams { turn: 7 })));
        assert!(serde_json::from_str::<Incoming>(r#"{"id":2,"method":"agents/stopTurn","params":{}}"#).is_err());
        Ok(())
    }

    #[test]
    fn notification_has_method_and_params() {
        let n = Notification::FsChanged(FsChangedParams { paths: vec!["/a".into()], buffers: vec![], conflicts: vec![] });
        let json = serde_json::to_value(&n).unwrap();
        assert_eq!(json, serde_json::json!({"method":"fs/changed","params":{"paths":["/a"],"buffers":[],"conflicts":[]}}));
    }

    #[test]
    fn tool_image_event_on_the_wire() -> Result<(), serde_json::Error> {
        let event = AgentEvent::Image { data: "YWJj".into(), mime_type: "image/png".into() };
        let json = serde_json::to_value(&event)?;
        assert_eq!(json, serde_json::json!({"type":"image","data":"YWJj","mimeType":"image/png"}));
        assert_eq!(serde_json::from_value::<AgentEvent>(json)?, event);
        Ok(())
    }

    #[test]
    fn agents_event_notification_on_the_wire() {
        let n = Notification::AgentsEvent(AgentsEventParams { turn: 2, session: None, event: AgentEvent::Tool { name: "Edit".into(), detail: "a.rs".into() } });
        let json = serde_json::to_value(&n).unwrap();
        assert_eq!(json, serde_json::json!({"method":"agents/event","params":{"turn":2,"event":{"type":"tool","name":"Edit","detail":"a.rs"}}}));
        let done = serde_json::to_value(AgentEvent::Done { ok: false, stopped: true }).unwrap();
        assert_eq!(done, serde_json::json!({"type":"done","ok":false,"stopped":true}));
        let line = r#"{"jsonrpc":"2.0","id":3,"method":"agents/send","params":{"prompt":"hi","bufferId":null}}"#;
        let msg: Incoming = serde_json::from_str(line).unwrap();
        assert!(matches!(
            msg.request,
            Request::AgentsSend(AgentsSendParams { ref prompt, resume: None, buffer_id: None, chat_id: None, provider: None, account_id: None, images: None, options: None }) if prompt == "hi"
        ));
    }

    #[test]
    fn agent_options_have_explicit_fields_and_closed_enums() -> Result<(), serde_json::Error> {
        let options = serde_json::json!({"model":"opus","effort":"xhigh","speed":"fast","approval":"ask","confirmed":true});
        let params: AgentsSendParams = serde_json::from_value(serde_json::json!({"prompt":"hello","options":options}))?;
        assert_eq!(serde_json::to_value(params.options)?, options);
        for invalid in [
            serde_json::json!({"args":["--dangerously-skip-permissions"]}),
            serde_json::json!({"approval":"bypassPermissions"}),
            serde_json::json!({"effort":"--config"}),
            serde_json::json!({"speed":"free"}),
            serde_json::json!({"confirmed":"true"}),
        ] {
            assert!(serde_json::from_value::<AgentOptions>(invalid).is_err());
        }
        Ok(())
    }

    #[test]
    fn agent_account_is_an_optional_string() -> Result<(), serde_json::Error> {
        let params = serde_json::json!({
            "prompt": "hi", "bufferId": null, "chatId": 1, "provider": "codex", "accountId": "ae1e2112-3634-4712-8235-95e1175a52b3",
        });
        let send: AgentsSendParams = serde_json::from_value(params.clone())?;
        assert_eq!(send.account_id.as_deref(), Some("ae1e2112-3634-4712-8235-95e1175a52b3"));
        assert_eq!(serde_json::to_value(send)?, params);
        assert!(serde_json::from_value::<AgentsSendParams>(serde_json::json!({"prompt": "hi", "accountId": 123})).is_err());
        Ok(())
    }

    #[test]
    fn language_requests_and_notifications_on_the_wire() {
        let line = r#"{"jsonrpc":"2.0","id":4,"method":"language/locations","params":{"bufferId":2,"kind":"typeDefinition"}}"#;
        let msg: Incoming = serde_json::from_str(line).unwrap();
        assert!(matches!(msg.request, Request::LanguageLocations(LocationsParams { buffer_id: 2, kind: LocationKind::TypeDefinition })));
        let line = r#"{"jsonrpc":"2.0","id":5,"method":"language/hover","params":{"bufferId":2}}"#;
        let msg: Incoming = serde_json::from_str(line).unwrap();
        assert!(matches!(msg.request, Request::LanguageHover(HoverParams { buffer_id: 2, at: None })));
        let problem = Problem {
            line: 1,
            column: 2,
            end_line: 1,
            end_column: 5,
            severity: ProblemSeverity::Warning,
            message: "unused".into(),
            source: Some("rustc".into()),
            code: None,
        };
        let n = Notification::LanguageDiagnostics(DiagnosticsParams { path: "/a.rs".into(), problems: vec![problem], buffers: vec![] });
        assert_eq!(
            serde_json::to_value(&n).unwrap(),
            serde_json::json!({"method":"language/diagnostics","params":{"path":"/a.rs","buffers":[],"problems":[
                {"line":1,"column":2,"endLine":1,"endColumn":5,"severity":"warning","message":"unused","source":"rustc"}]}})
        );
    }

    #[test]
    fn object_setting_values() {
        let value: SettingValue = serde_json::from_str(r#"{"*.h": "cpp"}"#).unwrap();
        assert!(matches!(&value, SettingValue::Object(map) if map["*.h"] == "cpp"));
        assert_eq!(serde_json::to_string(&value).unwrap(), r#"{"*.h":"cpp"}"#);
        let list: SettingValue = serde_json::from_str(r#"["a"]"#).unwrap();
        assert_eq!(list, SettingValue::List(vec!["a".into()]));
    }

    #[test]
    fn native_subagent_reports_identity_and_state_only() -> Result<(), serde_json::Error> {
        let event = AgentEvent::Subagent { id: "worker".into(), label: "Review".into(), status: SubagentStatus::Running };
        let json = serde_json::to_value(&event)?;
        assert_eq!(json, serde_json::json!({"type": "subagent", "id": "worker", "label": "Review", "status": "running"}));
        assert_eq!(serde_json::from_value::<AgentEvent>(json)?, event);
        Ok(())
    }

    #[test]
    fn typescript_bindings_are_current() {
        bindings::check_or_update();
    }
}
