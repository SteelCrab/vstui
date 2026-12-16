//! The values of snippet variables (VS Code's `TM_*`, `CURRENT_*`, …).

use std::path::Path;

use super::{Resolver, SnippetEnv};

/// Every variable name VS Code knows.
const NAMES: &[&str] = &[
    "TM_SELECTED_TEXT",
    "SELECTION",
    "TM_CURRENT_LINE",
    "TM_CURRENT_WORD",
    "TM_LINE_INDEX",
    "TM_LINE_NUMBER",
    "TM_FILENAME",
    "TM_FILENAME_BASE",
    "TM_DIRECTORY",
    "TM_FILEPATH",
    "RELATIVE_FILEPATH",
    "CLIPBOARD",
    "WORKSPACE_NAME",
    "WORKSPACE_FOLDER",
    "CURRENT_YEAR",
    "CURRENT_YEAR_SHORT",
    "CURRENT_MONTH",
    "CURRENT_MONTH_NAME",
    "CURRENT_MONTH_NAME_SHORT",
    "CURRENT_DATE",
    "CURRENT_DAY_NAME",
    "CURRENT_DAY_NAME_SHORT",
    "CURRENT_HOUR",
    "CURRENT_MINUTE",
    "CURRENT_SECOND",
    "CURRENT_SECONDS_UNIX",
    "CURRENT_TIMEZONE_OFFSET",
    "RANDOM",
    "RANDOM_HEX",
    "UUID",
    "LINE_COMMENT",
    "BLOCK_COMMENT_START",
    "BLOCK_COMMENT_END",
];

const MONTHS: [&str; 12] =
    ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS: [&str; 7] = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/// Whether `name` is a snippet variable.
pub fn is_known(name: &str) -> bool {
    NAMES.contains(&name)
}

/// The variables at a place in a document.
pub struct DocumentVariables<'a> {
    pub selected_text: String,
    pub current_line: String,
    pub current_word: Option<String>,
    /// 0-based.
    pub line_index: usize,
    pub path: &'a Path,
    pub env: &'a SnippetEnv,
}

impl Resolver for DocumentVariables<'_> {
    fn variable(&self, name: &str) -> Option<Option<String>> {
        if !is_known(name) {
            return None;
        }
        let env = self.env;
        let clock = &env.clock;
        let file_name = self.path.file_name().map(|n| n.to_string_lossy().into_owned());
        let some = |s: String| Some(Some(s));
        match name {
            "TM_SELECTED_TEXT" | "SELECTION" => Some(Some(self.selected_text.clone()).filter(|s| !s.is_empty())),
            "TM_CURRENT_LINE" => some(self.current_line.clone()),
            "TM_CURRENT_WORD" => Some(self.current_word.clone()),
            "TM_LINE_INDEX" => some(self.line_index.to_string()),
            "TM_LINE_NUMBER" => some((self.line_index + 1).to_string()),
            "TM_FILENAME" => Some(file_name),
            "TM_FILENAME_BASE" => Some(file_name.map(|n| match n.rfind('.') {
                Some(dot) if dot > 0 => n[..dot].to_string(),
                _ => n,
            })),
            "TM_DIRECTORY" => Some(self.path.parent().map(|p| p.display().to_string())),
            "TM_FILEPATH" => some(self.path.display().to_string()),
            "RELATIVE_FILEPATH" => {
                let relative = env.workspace_folder.as_deref().and_then(|w| self.path.strip_prefix(w).ok());
                some(relative.unwrap_or(self.path).display().to_string())
            }
            "CLIPBOARD" => Some(env.clipboard.clone()),
            "WORKSPACE_NAME" => Some(env.workspace_folder.as_deref().and_then(Path::file_name).map(|n| n.to_string_lossy().into_owned())),
            "WORKSPACE_FOLDER" => Some(env.workspace_folder.as_ref().map(|w| w.display().to_string())),
            "CURRENT_YEAR" => some(clock.year.to_string()),
            "CURRENT_YEAR_SHORT" => some(format!("{:02}", clock.year.rem_euclid(100))),
            "CURRENT_MONTH" => some(format!("{:02}", clock.month)),
            "CURRENT_MONTH_NAME" => some(MONTHS[(clock.month.clamp(1, 12) - 1) as usize].to_string()),
            "CURRENT_MONTH_NAME_SHORT" => some(MONTHS[(clock.month.clamp(1, 12) - 1) as usize][..3].to_string()),
            "CURRENT_DATE" => some(format!("{:02}", clock.day)),
            "CURRENT_DAY_NAME" => some(DAYS[(clock.weekday % 7) as usize].to_string()),
            "CURRENT_DAY_NAME_SHORT" => some(DAYS[(clock.weekday % 7) as usize][..3].to_string()),
            "CURRENT_HOUR" => some(format!("{:02}", clock.hour)),
            "CURRENT_MINUTE" => some(format!("{:02}", clock.minute)),
            "CURRENT_SECOND" => some(format!("{:02}", clock.second)),
            "CURRENT_SECONDS_UNIX" => some(clock.unix.to_string()),
            "CURRENT_TIMEZONE_OFFSET" => some(offset(clock.utc_offset_minutes)),
            "RANDOM" => some(env.random.clone()),
            "RANDOM_HEX" => some(env.random_hex.clone()),
            "UUID" => some(env.uuid.clone()),
            "LINE_COMMENT" => Some(env.line_comment.clone()),
            "BLOCK_COMMENT_START" => Some(env.block_comment.as_ref().map(|b| b.0.clone())),
            "BLOCK_COMMENT_END" => Some(env.block_comment.as_ref().map(|b| b.1.clone())),
            _ => Some(None),
        }
    }
}

/// VS Code's offset form: `+09:00`, `-05:30`.
fn offset(minutes: i32) -> String {
    let sign = if minutes < 0 { '-' } else { '+' };
    let m = minutes.unsigned_abs();
    format!("{sign}{:02}:{:02}", m / 60, m % 60)
}
