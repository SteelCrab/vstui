//! VS Code snippets: the TextMate snippet syntax, its expansion into text
//! with tab stops, and the snippet session on a document.

use std::path::PathBuf;

mod expand;
pub mod format;
pub mod parse;
mod session;
mod variables;

pub use expand::{Expanded, Layout, MAX_TEXT, Occurrence, Resolver, Stop, expand, expand_limited};
pub use parse::{FormatItem, GroupFormat, Node, Transform, parse};
pub use session::Session;
pub use variables::{DocumentVariables, is_known};

/// The local time, for the `CURRENT_*` variables.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Clock {
    pub year: i32,
    /// 1 to 12.
    pub month: u32,
    pub day: u32,
    pub hour: u32,
    pub minute: u32,
    pub second: u32,
    /// 0 is Sunday.
    pub weekday: u32,
    /// Seconds since 1970.
    pub unix: i64,
    /// Local time minus UTC, in minutes.
    pub utc_offset_minutes: i32,
}

/// What snippet variables take from outside the document.
#[derive(Debug, Clone, Default)]
pub struct SnippetEnv {
    pub workspace_folder: Option<PathBuf>,
    pub clipboard: Option<String>,
    pub clock: Clock,
    /// `RANDOM`: six decimal digits.
    pub random: String,
    /// `RANDOM_HEX`: six hex digits.
    pub random_hex: String,
    pub uuid: String,
    pub line_comment: Option<String>,
    pub block_comment: Option<(String, String)>,
}

/// Snippet mode, as the editor shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SnippetState {
    /// Which stop Tab is on, counting from 0 in the order Tab visits them.
    pub stop: usize,
    pub has_prev: bool,
    /// Always true: the last Tab goes to the final stop.
    pub has_next: bool,
    /// The options of a choice stop.
    pub choices: Option<Vec<String>>,
}
