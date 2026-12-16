//! Messages between the UI and the server.
//!
//! The transport is newline-delimited JSON-RPC 2.0 over stdio. Every type
//! here also exists in TypeScript, generated into `packages/protocol`.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub mod bindings;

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
    "buffer/open" => BufferOpen(OpenParams) -> BufferState;
    "buffer/command" => BufferCommand(CommandParams) -> BufferState;
    "buffer/save" => BufferSave(BufferRef) -> BufferState;
    "buffer/close" => BufferClose(BufferRef) -> Empty;
    "shutdown" => Shutdown(Empty) -> Empty;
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

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InitializeResult {
    /// Absolute path of the workspace folder.
    pub root: String,
    pub server_version: String,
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
    Newline,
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
    Resize { width: u32, height: u32 },
}

/// Everything the UI needs to draw one buffer.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BufferState {
    pub buffer_id: u32,
    pub path: String,
    #[ts(optional)]
    pub language: Option<String>,
    pub dirty: bool,
    /// Primary cursor, 1-based, for the status bar.
    pub cursor_line: u32,
    pub cursor_col: u32,
    pub cursor_count: u32,
    pub frame: Frame,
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
    fn typescript_bindings_are_current() {
        bindings::check_or_update();
    }
}
