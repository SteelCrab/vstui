//! TypeScript bindings in `packages/protocol/src/generated`.
//!
//! `cargo test -p vstui-protocol` fails when the files are out of date.
//! `UPDATE_BINDINGS=1 cargo test -p vstui-protocol` rewrites them.

use std::path::PathBuf;

use ts_rs::{Config, TS};

use crate::*;

fn out_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../packages/protocol/src/generated")
}

fn config() -> Config {
    Config::new().with_large_int("number")
}

macro_rules! files {
    ($cfg:expr, $($ty:ty),* $(,)?) => {
        vec![$((format!("{}.ts", <$ty as TS>::ident($cfg)), <$ty as TS>::export_to_string($cfg).expect("type exports")),)*]
    };
}

/// `(file name, content)` of every generated file.
pub fn generate() -> Vec<(String, String)> {
    let cfg = config();
    let mut files = files!(
        &cfg,
        AgentApproval,
        AgentEffort,
        AgentEvent,
        AgentModel,
        AgentModels,
        AgentModelsParams,
        AgentOptions,
        AgentResume,
        AgentSession,
        AgentSpeed,
        SubagentStatus,
        AgentsEventParams,
        AgentsSendParams,
        AgentsSendResult,
        AgentsStopTurnParams,
        BufferRef,
        BufferEditParams,
        BufferRevealParams,
        BufferSelectParams,
        BufferState,
        CellPosition,
        BufferTextParams,
        BufferTextResult,
        CellRange,
        ChangeKind,
        CommandHistory,
        CommandHistoryAddParams,
        CompletionApplyParams,
        ContributedSnippets,
        SnippetFileTarget,
        SnippetInfo,
        SnippetMode,
        SnippetsContributeParams,
        SnippetsFileParams,
        SnippetsFileResult,
        SnippetsInsertParams,
        SnippetsListParams,
        SnippetsListResult,
        TaskCommand,
        TaskGroup,
        TaskInfo,
        TasksConfigureParams,
        TasksConfigureResult,
        TasksListResult,
        TasksResolveParams,
        TasksResolveResult,
        VariableInput,
        InputKind,
        InputOption,
        CompletionEntry,
        CompletionParams,
        CompletionResolveParams,
        CompletionResolveResult,
        CompletionResult,
        CommandParams,
        CopyParams,
        CopyResult,
        DescribeLocationsParams,
        CursorCell,
        DebugAction,
        DebugBreakpoint,
        DebugBreakpointRef,
        DebugConfiguration,
        DebugConfigurationsResult,
        DebugControlParams,
        DebugEnableParams,
        DebugEvaluateParams,
        DebugEvaluateResult,
        DebugFrame,
        DebugFrameParams,
        DebugHoverParams,
        DebugHoverResult,
        DebugLaunchFileResult,
        DebugLineParams,
        DebugOutputParams,
        DebugRunInTerminalDoneParams,
        DebugRunInTerminalParams,
        DebugRunState,
        DebugScope,
        DebugSession,
        DebugSetBreakpointParams,
        DebugSetVariableParams,
        DebugStartParams,
        DebugStartResult,
        DebugState,
        DebugThread,
        DebugVariable,
        DebugVariablesParams,
        DebugVariablesResult,
        DebugWatch,
        DebugWatchesParams,
        EvaluateContext,
        InputKind,
        InputOption,
        VariableInput,
        DiagnosticsParams,
        DirEntry,
        EditResult,
        EditorCommand,
        Empty,
        ExternalDiagnostic,
        ExternalLocation,
        FileMatch,
        FileMatches,
        FilesSearchParams,
        FilesSearchResult,
        FilesFindParams,
        FilesFindResult,
        Frame,
        HoverParams,
        HoverResult,
        FindAction,
        FindParams,
        FindQuery,
        FindStatus,
        FsChangedParams,
        FsListParams,
        FsListResult,
        FsDeleteParams,
        FsDirectoryEntry,
        FsPath,
        FsReadDirectoryResult,
        FsReadFileResult,
        FsRenameParams,
        FsStatResult,
        FsWriteFileParams,
        InitializeParams,
        KeybindingEntry,
        KeybindingsAddParams,
        KeybindingsResult,
        KeybindingsState,
        InsertCompletionParams,
        HighlightParams,
        HighlightResult,
        InitializeResult,
        LanguageEditedParams,
        LanguageMessageParams,
        LanguagePositionParams,
        LanguagePositionResult,
        LanguageRestartParams,
        LanguageServerState,
        LanguageServerStatus,
        LanguageStatusParams,
        LineChange,
        FoldMark,
        FoldingCommand,
        FoldingRangeItem,
        FoldingRangesResult,
        CharRange,
        Markup,
        CodeActionTrigger,
        CodeActionsParams,
        CodeActionItem,
        CodeActionsResult,
        WorkspaceEditParams,
        CodeActionApplyParams,
        ClientCommand,
        CodeActionApplyResult,
        SignatureHelpParams,
        ParameterItem,
        SignatureItem,
        SignatureHelpResult,
        HighlightKind,
        HighlightItem,
        HighlightsResult,
        SetHighlightsParams,
        HighlightMark,
        WorkspaceSymbolsParams,
        WorkspaceSymbolItem,
        WorkspaceSymbolsResult,
        WorkspaceSymbolResolveParams,
        WorkspaceSymbolResolveResult,
        SelectionRangesResult,
        FormatRangeParams,
        FormatOnTypeParams,
        FormatResult,
        SetFoldingRangesParams,
        LineMatch,
        LocationItem,
        LocationKind,
        LocationsParams,
        LocationsResult,
        MotionKind,
        OpenParams,
        PrepareRenameResult,
        Problem,
        ProblemMark,
        ProblemSeverity,
        RenameParams,
        OpenVirtualParams,
        PreviewImageParams,
        PreviewImageResult,
        RemoteFolder,
        RemoteHostsResult,
        RemoteRecentResult,
        RemoteSshSettings,
        RenderLine,
        RpcError,
        DiffSource,
        DiffParams,
        DiffHunk,
        DiffResult,
        ScmChange,
        ScmChangedParams,
        ScmCommitParams,
        ScmPaths,
        ScmRepo,
        ScmResult,
        ScmStatus,
        SetTrustParams,
        SetDiagnosticsParams,
        SettingKind,
        SettingSchema,
        SettingValue,
        SettingsChangedParams,
        SettingsContributeParams,
        SettingsFileParams,
        SettingsFileResult,
        SettingsLayer,
        SettingsResult,
        SettingsScope,
        SettingsState,
        SettingsUpdateParams,
        SetTextParams,
        StyleSpan,
        SymbolItem,
        SymbolsResult,
        TerminalCreateParams,
        TerminalCreateResult,
        TerminalCursor,
        TerminalExitParams,
        TerminalInputParams,
        TerminalLine,
        TerminalModes,
        TerminalOutputParams,
        TerminalRef,
        TerminalResizeParams,
        TerminalRun,
        TerminalScreenParams,
        TerminalScrollParams,
        TrustState,
        TextChange,
        TextPosition,
        TextRange,
        TextSelection,
        WorkspaceReplaceParams,
        WorkspaceReplaceResult,
        WorkspaceSearchParams,
        WorkspaceSearchResult,
    );
    files.push(("methods.ts".into(), methods_ts(&cfg)));
    let index: String = files.iter().map(|(name, _)| format!("export * from \"./{}\";\n", name.trim_end_matches(".ts"))).collect();
    files.push(("index.ts".into(), index));
    files
}

fn methods_ts(cfg: &Config) -> String {
    let table = method_table(cfg);
    let notes = notification_table(cfg);
    let mut types: Vec<&str> =
        table.iter().flat_map(|(_, p, r)| [p.as_str(), r.as_str()]).chain(notes.iter().map(|(_, p)| p.as_str())).collect();
    types.sort();
    types.dedup();
    let mut out = String::from("// This file was generated by vstui-protocol. Do not edit it by hand.\n");
    for ty in types {
        out.push_str(&format!("import type {{ {ty} }} from \"./{ty}\";\n"));
    }
    out.push_str("\n/** Params and result of every request method. */\nexport interface Methods {\n");
    for (name, params, result) in &table {
        out.push_str(&format!("  \"{name}\": {{ params: {params}; result: {result} }};\n"));
    }
    out.push_str("}\n");
    out.push_str("\n/** Params of every notification the server sends. */\nexport interface Notifications {\n");
    for (name, params) in &notes {
        out.push_str(&format!("  \"{name}\": {params};\n"));
    }
    out.push_str("}\n");
    out
}

pub fn check_or_update() {
    let dir = out_dir();
    let files = generate();
    if std::env::var_os("UPDATE_BINDINGS").is_some() {
        std::fs::create_dir_all(&dir).expect("create bindings folder");
        for (name, content) in &files {
            std::fs::write(dir.join(name), content).expect("write binding");
        }
        return;
    }
    for (name, content) in &files {
        let on_disk = std::fs::read_to_string(dir.join(name)).unwrap_or_default();
        assert!(on_disk == *content, "{name} is out of date. Run: UPDATE_BINDINGS=1 cargo test -p vstui-protocol");
    }
}
