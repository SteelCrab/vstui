//! Tasks: `.vscode/tasks.json` and detected tasks (npm scripts, cargo).
//! The server reads and resolves them; the UI runs them in terminals.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::VariableInput;

/// A task the UI can run.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TaskInfo {
    pub label: String,
    /// `shell`, `process`, `npm`, `cargo`; empty for a task with only
    /// `dependsOn`.
    pub task_type: String,
    /// `Workspace` for tasks.json, else what detected it (`npm`, `cargo`).
    pub source: String,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<TaskGroup>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// Labels of the tasks that run first.
    pub depends_on: Vec<String>,
    /// The tasks of `dependsOn` run one after another, not all at once.
    pub depends_in_sequence: bool,
    /// A watcher that keeps running: it is ready when its problem matcher
    /// says a run ended.
    pub is_background: bool,
    /// The `problemMatcher` value as the file has it: names (`$tsc`) and
    /// matcher objects, in a list.
    #[ts(type = "Array<unknown>")]
    pub problem_matchers: Vec<serde_json::Value>,
    /// The `presentation` object as the file has it.
    #[ts(type = "{ [key: string]: unknown }")]
    pub presentation: serde_json::Map<String, serde_json::Value>,
    /// `hide`: not offered by Run Task.
    pub hide: bool,
    /// tasks.json has the task (or customizes the detected one).
    pub configured: bool,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaskGroup {
    /// `build`, `test`, or another name.
    pub kind: String,
    pub is_default: bool,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TasksListResult {
    pub tasks: Vec<TaskInfo>,
    /// Problems with tasks.json or detection, one line each.
    pub errors: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TasksResolveParams {
    pub label: String,
    /// The active editor, for `${file}` and the like.
    #[ts(optional)]
    #[serde(default)]
    pub buffer_id: Option<u32>,
    /// The values of `${input:id}` asked so far.
    #[serde(default)]
    pub inputs: BTreeMap<String, String>,
}

/// A task's command, or the inputs to ask for first.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TasksResolveResult {
    /// Ask these, then resolve again with their values.
    pub inputs: Vec<VariableInput>,
    /// None for a task with only `dependsOn`, and while inputs are needed.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<TaskCommand>,
}

/// What the terminal runs.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaskCommand {
    /// The program and its arguments; a shell task is `[shell, "-c",
    /// line]`.
    pub argv: Vec<String>,
    pub cwd: String,
    /// More environment variables (`options.env`).
    pub env: BTreeMap<String, String>,
    /// The command line, as the terminal shows it before the output.
    pub display: String,
}

/// Configure Task and Configure Default Build / Test Task.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TasksConfigureParams {
    /// The task to configure; none creates tasks.json from a template.
    #[ts(optional)]
    #[serde(default)]
    pub label: Option<String>,
    /// Make the task the default of this group (`build`, `test`).
    #[ts(optional)]
    #[serde(default)]
    pub default_group: Option<String>,
}

/// Where tasks.json has the task: the editor opens it there.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TasksConfigureResult {
    pub path: String,
    /// 0-based.
    pub line: u32,
}
