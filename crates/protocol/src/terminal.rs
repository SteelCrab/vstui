//! The integrated terminal: shells (or commands) on a pseudo-terminal of
//! the server's machine, and their screens. Rows and columns count from 0.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Starts a terminal of `cols` x `rows` cells. Without `command`, it runs
/// the shell of `terminal.integrated.shell`.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TerminalCreateParams {
    pub cols: u32,
    pub rows: u32,
    /// The working folder: absolute, or relative to the workspace. By
    /// default `terminal.integrated.cwd`, else the workspace folder.
    #[ts(optional)]
    #[serde(default)]
    pub cwd: Option<String>,
    /// The name in the terminal list; by default the program's name.
    #[ts(optional)]
    #[serde(default)]
    pub name: Option<String>,
    /// A program and its arguments to run instead of the shell, as tasks
    /// do. When it ends, the terminal stays until a key closes it.
    #[ts(optional)]
    #[serde(default)]
    pub command: Option<Vec<String>>,
    /// More environment variables, over `terminal.integrated.env`; null
    /// removes one.
    #[ts(optional)]
    #[serde(default)]
    pub env: Option<BTreeMap<String, Option<String>>>,
    /// Also send all the program's output as `terminal/output`, as tasks
    /// read it.
    #[ts(optional)]
    #[serde(default)]
    pub tap: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TerminalCreateResult {
    pub id: u32,
    pub name: String,
}

/// Names a terminal.
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TerminalRef {
    pub id: u32,
}

/// Text for the program, as the keys and pastes encode it.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInputParams {
    pub id: u32,
    pub data: String,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TerminalResizeParams {
    pub id: u32,
    pub cols: u32,
    pub rows: u32,
}

/// Moves the view in the scrollback: negative lines go back in time.
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TerminalScrollParams {
    pub id: u32,
    pub lines: i32,
}

/// Cells of one style. A color below 256 is a palette index; `0x1000000 |
/// rgb` is a 24-bit color; none is the terminal's default color.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct TerminalRun {
    /// One char per cell; a wide char takes two cells.
    pub text: String,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fg: Option<u32>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bg: Option<u32>,
    /// Bits: 1 bold, 2 dim, 4 italic, 8 underline, 16 inverse.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<u8>,
}

/// A row of the screen. Cells after the last run are blank.
/// When `wrapped` is true, the next row continues this line without a newline.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct TerminalLine {
    pub row: u32,
    pub runs: Vec<TerminalRun>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wrapped: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TerminalCursor {
    pub row: u32,
    pub col: u32,
    /// Shown by the program, and the view is not scrolled back.
    pub visible: bool,
}

/// What the program asked of the terminal, for encoding keys, pastes and
/// the mouse wheel.
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct TerminalModes {
    /// Arrow keys send `ESC O A` instead of `ESC [ A`.
    pub application_cursor: bool,
    pub bracketed_paste: bool,
    /// The program reads mouse events.
    pub mouse: bool,
    /// Mouse events use the SGR encoding (`ESC [ < b ; x ; y M`).
    pub mouse_sgr: bool,
    /// A full-screen program shows its own screen (no scrollback).
    pub alternate_screen: bool,
}

/// The rows of a terminal's screen that changed since the last one, and
/// the cursor and modes.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TerminalScreenParams {
    pub id: u32,
    pub cols: u32,
    pub rows: u32,
    pub lines: Vec<TerminalLine>,
    pub cursor: TerminalCursor,
    pub modes: TerminalModes,
}

/// The terminal's program ended. `code` is none when a signal ended it.
#[derive(Debug, Serialize, Deserialize, TS, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TerminalExitParams {
    pub id: u32,
    pub code: Option<i32>,
}

/// Output of a terminal created with `tap`: every byte the program wrote,
/// as UTF-8 text in order. The last comes before the terminal's
/// `terminal/exit`.
#[derive(Debug, Serialize, Deserialize, TS, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TerminalOutputParams {
    pub id: u32,
    pub data: String,
}
