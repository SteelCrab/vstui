//! Snippets: VS Code snippet files, and snippet mode in a buffer.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Snippet mode in a buffer: Tab goes to the next tab stop.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SnippetMode {
    /// Which tab stop is active, counting from 0 in the order Tab visits
    /// them; it changes when Tab or Shift+Tab moves.
    pub stop: u32,
    pub has_prev: bool,
    pub has_next: bool,
    /// The options of a choice (`${1|a,b|}`), shown as completions.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub choices: Option<Vec<String>>,
}

/// A snippet of the buffer's language.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SnippetInfo {
    /// Its key in the snippet file.
    pub name: String,
    pub prefixes: Vec<String>,
    /// The body, lines joined with `\n`.
    pub body: String,
    pub description: String,
    /// Where it comes from: `User`, `Workspace`, or an extension's name.
    pub source: String,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SnippetsListParams {
    pub buffer_id: u32,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SnippetsListResult {
    pub snippets: Vec<SnippetInfo>,
    /// Snippet files that could not be read.
    pub errors: Vec<String>,
}

/// Inserts a snippet at the primary cursor, over the selection, or over
/// the word before the cursor.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SnippetsInsertParams {
    pub buffer_id: u32,
    pub snippet: String,
    /// Replace the word before the cursor (a typed prefix) instead of the
    /// selection.
    #[serde(default)]
    pub replace_word: bool,
    /// The clipboard text, for `$CLIPBOARD`.
    #[ts(optional)]
    #[serde(default)]
    pub clipboard: Option<String>,
}

/// A snippet file of an extension (`contributes.snippets`).
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContributedSnippets {
    /// The extension's display name.
    pub extension: String,
    /// The language id the file is for; none for every language.
    #[ts(optional)]
    #[serde(default)]
    pub language: Option<String>,
    /// The file's text (JSON with comments).
    pub text: String,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SnippetsContributeParams {
    pub files: Vec<ContributedSnippets>,
}

/// Which snippet file Snippets: Configure Snippets opens.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SnippetFileTarget {
    /// `snippets/<languageId>.json` in the user folder.
    #[serde(rename_all = "camelCase")]
    Language { language_id: String },
    /// `snippets/<name>.code-snippets` in the user folder.
    Global { name: String },
    /// `.vscode/<name>.code-snippets` in the workspace.
    Workspace { name: String },
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SnippetsFileParams {
    pub target: SnippetFileTarget,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SnippetsFileResult {
    pub path: String,
}
