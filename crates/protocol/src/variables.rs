//! Variables in launch configurations and tasks, such as `${file}`, and
//! the `${input:…}` values the person is asked for first.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// An `inputs` entry that a configuration uses as `${input:id}`: the UI
/// asks for its value before the configuration runs.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VariableInput {
    pub id: String,
    pub kind: InputKind,
    /// The question.
    pub description: String,
    pub default: Option<String>,
    /// The choices of a `pickString` input.
    pub options: Vec<InputOption>,
    /// A `promptString` input whose text is hidden.
    pub password: bool,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum InputKind {
    PromptString,
    PickString,
}

/// A choice of a `pickString` input: its label, and the value it gives.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InputOption {
    pub label: String,
    pub value: String,
}
