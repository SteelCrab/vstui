//! Workspace Trust: whether code from the workspace folder may run.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// The workspace folder's trust. Language servers (and later tasks and
/// debugging) run only when `trusted`.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct TrustState {
    /// `security.workspace.trust.enabled`. When off, every folder is trusted.
    pub enabled: bool,
    pub trusted: bool,
    /// The workspace folder.
    pub folder: String,
}

/// Trusts the workspace folder, or stops trusting it.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SetTrustParams {
    pub trusted: bool,
}
