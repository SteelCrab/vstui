//! Read-only comparisons. Paths for Git are relative to the repository.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::ScmChange;

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DiffSource {
    Files { original: String, modified: String },
    Saved { path: String },
    Git { change: ScmChange, staged: bool },
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiffParams {
    pub source: DiffSource,
    pub ignore_trim_whitespace: bool,
}

/// Zero-based line offsets and counts. A missing side has length zero.
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiffHunk {
    pub original_start: u32,
    pub original_count: u32,
    pub modified_start: u32,
    pub modified_count: u32,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DiffResult {
    Text { original: String, modified: String, hunks: Vec<DiffHunk> },
    Binary,
    TooLarge,
}
