//! Run and Debug: launch configurations, breakpoints, and a debug session
//! that the server runs through a debug adapter (Debug Adapter Protocol).
//! Lines and columns count from 1, as the adapters are told.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{CellPosition, VariableInput};

/// A launch configuration of `.vstui/launch.json` or `.vscode/launch.json`.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugConfiguration {
    pub name: String,
    /// The debug type, such as `lldb` or `debugpy`.
    #[serde(rename = "type")]
    pub debug_type: String,
    /// `launch` or `attach`.
    pub request: String,
    /// The file it is in, relative to the workspace: `.vstui/launch.json`.
    pub source: String,
    pub pre_launch_task: Option<String>,
    pub post_debug_task: Option<String>,
}

/// The configurations, `.vstui/launch.json`'s first, and what is wrong in
/// the files.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugConfigurationsResult {
    pub configurations: Vec<DebugConfiguration>,
    pub errors: Vec<String>,
}

/// The launch.json to open; `created` when it was made just now.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugLaunchFileResult {
    pub path: String,
    pub created: bool,
}

/// Starts the configuration at `index` of `debug/configurations`; `name`
/// must still be its name. The active editor gives `${file}`,
/// `${lineNumber}` and `${selectedText}`; `inputs` the `${input:…}` values.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugStartParams {
    pub index: u32,
    pub name: String,
    pub buffer_id: Option<u32>,
    #[serde(default)]
    pub inputs: BTreeMap<String, String>,
    /// The configuration's `preLaunchTask` ran (or the person chose to
    /// debug anyway): start the adapter.
    #[serde(default)]
    pub pre_launch_task_done: bool,
}

/// What `debug/start` did.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DebugStartResult {
    Started {
        /// The configuration's `postDebugTask`, its variables resolved: the
        /// UI runs it when the session ends.
        #[ts(optional)]
        #[serde(default, rename = "postDebugTask", skip_serializing_if = "Option::is_none")]
        post_debug_task: Option<String>,
        /// `preRestartTask` and `postRestartTask`, resolved the same way:
        /// the UI's Restart runs them, as VS Code's.
        #[ts(optional)]
        #[serde(default, rename = "preRestartTask", skip_serializing_if = "Option::is_none")]
        pre_restart_task: Option<String>,
        #[ts(optional)]
        #[serde(default, rename = "postRestartTask", skip_serializing_if = "Option::is_none")]
        post_restart_task: Option<String>,
    },
    /// Run this task (the `preLaunchTask`, its variables resolved;
    /// `${defaultBuildTask}` as it is), then start again with
    /// `preLaunchTaskDone`.
    PreLaunchTask { label: String },
    /// Ask for these, then start again with their values.
    NeedsInputs { inputs: Vec<VariableInput> },
    /// The workspace is not trusted (Restricted Mode): nothing started.
    Untrusted,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DebugAction {
    Continue,
    Next,
    StepIn,
    StepOut,
    Pause,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugControlParams {
    pub action: DebugAction,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugFrameParams {
    pub frame_id: i64,
}

/// The children of a variable or scope, by its `reference`.
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugVariablesParams {
    pub reference: i64,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugVariablesResult {
    pub variables: Vec<DebugVariable>,
}

/// A variable; `reference` is above 0 when it has children.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugVariable {
    pub name: String,
    pub value: String,
    #[serde(rename = "type")]
    pub var_type: Option<String>,
    pub reference: i64,
    pub evaluate_name: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum EvaluateContext {
    Repl,
    Watch,
    Hover,
}

/// Evaluates an expression in the selected frame.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugEvaluateParams {
    pub expression: String,
    pub context: EvaluateContext,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugEvaluateResult {
    pub result: String,
    #[serde(rename = "type")]
    pub var_type: Option<String>,
    pub reference: i64,
}

/// Evaluates the expression at the cursor of a buffer (Debug: Show Hover).
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugHoverParams {
    pub buffer_id: u32,
    /// A cell of the view the mouse rests on; else the primary cursor.
    #[ts(optional)]
    #[serde(default)]
    pub at: Option<CellPosition>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugHoverResult {
    pub expression: String,
    pub result: String,
}

/// Sets a variable of the container `reference` (a scope or a variable).
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugSetVariableParams {
    pub reference: i64,
    pub name: String,
    pub value: String,
}

/// A line of a file.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugLineParams {
    pub path: String,
    pub line: u32,
}

/// Puts a breakpoint on a line, in place of one there; with a
/// `condition`, `hitCondition` or `logMessage` (a logpoint).
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugSetBreakpointParams {
    pub path: String,
    pub line: u32,
    pub condition: Option<String>,
    pub hit_condition: Option<String>,
    pub log_message: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugBreakpointRef {
    pub id: u32,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugEnableParams {
    pub id: u32,
    pub enabled: bool,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugWatchesParams {
    pub expressions: Vec<String>,
}

/// The adapter asked to run a command in a terminal (`runInTerminal`).
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugRunInTerminalParams {
    pub id: u32,
    pub title: Option<String>,
    pub cwd: String,
    pub args: Vec<String>,
    /// Variables to set; null removes one.
    pub env: BTreeMap<String, Option<String>>,
}

/// The command of `debug/runInTerminal` runs, or could not start.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugRunInTerminalDoneParams {
    pub id: u32,
    pub error: Option<String>,
}

/// Output of the session for the Debug Console. `category` is the
/// adapter's (`console`, `stdout`, `stderr`), or `important` for what the
/// status bar shows too.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugOutputParams {
    pub category: String,
    pub output: String,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DebugRunState {
    /// The adapter starts, or the program is being launched.
    Initializing,
    Running,
    Stopped,
    /// Stop was asked; the adapter has not ended yet.
    Stopping,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugSession {
    pub name: String,
    #[serde(rename = "type")]
    pub debug_type: String,
    pub state: DebugRunState,
    /// Why it stopped: `breakpoint`, `step`, the adapter's description.
    pub reason: Option<String>,
    /// The adapter can change values (`setVariable`).
    pub supports_set_variable: bool,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugThread {
    pub id: i64,
    pub name: String,
}

/// A stack frame of the stopped thread; `path` is none for code without
/// a file.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugFrame {
    pub id: i64,
    pub name: String,
    pub path: Option<String>,
    pub line: u32,
    pub column: u32,
}

/// A scope of the selected frame. `variables` are its children, when they
/// were fetched (an expensive scope's are fetched when it opens).
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugScope {
    pub name: String,
    pub reference: i64,
    pub expensive: bool,
    pub variables: Option<Vec<DebugVariable>>,
}

/// A watch expression and its value in the selected frame.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugWatch {
    pub expression: String,
    pub value: Option<String>,
    pub error: Option<String>,
    pub reference: i64,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DebugBreakpoint {
    /// vstui's own id; it stays across sessions.
    pub id: u32,
    pub path: String,
    pub line: u32,
    pub enabled: bool,
    /// The adapter set it. False without a session.
    pub verified: bool,
    pub condition: Option<String>,
    pub hit_condition: Option<String>,
    pub log_message: Option<String>,
    /// Why the adapter did not set it.
    pub message: Option<String>,
}

/// Everything the RUN AND DEBUG view, the editor and the status bar show.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct DebugState {
    pub session: Option<DebugSession>,
    pub threads: Vec<DebugThread>,
    /// The thread that stopped; `frames` are its.
    pub thread_id: Option<i64>,
    pub frames: Vec<DebugFrame>,
    /// The selected frame: the top one after a stop.
    pub frame_id: Option<i64>,
    pub scopes: Vec<DebugScope>,
    pub watches: Vec<DebugWatch>,
    pub breakpoints: Vec<DebugBreakpoint>,
    /// Counts the stops: a new number means a new stop to show.
    pub stop: u32,
}
