//! The Markdown preview: code highlighting for fenced blocks, and local
//! images read through the server, so a preview also works over SSH.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::StyleSpan;

/// Highlights a piece of code that is not a buffer, such as a fenced code
/// block of a Markdown preview.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HighlightParams {
    /// A VS Code language id such as `rust`, or a fence name such as `rs`.
    pub language: String,
    pub text: String,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HighlightResult {
    /// The style spans of each line, in chars; empty when the server has
    /// no grammar for the language.
    pub lines: Vec<Vec<StyleSpan>>,
}

/// An image a Markdown document shows.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PreviewImageParams {
    /// Absolute path of the image.
    pub path: String,
    /// Absolute path of the Markdown file: images next to it may show too.
    pub document: String,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PreviewImageResult {
    /// The bytes, in base64.
    pub data: String,
}
