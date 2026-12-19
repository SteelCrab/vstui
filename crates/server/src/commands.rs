//! Applies editor commands to documents.

use vstui_core::buffer::{Buffer, Motion};
use vstui_core::document::Document;
use vstui_core::folding::FoldAction;
use vstui_core::search::Query;
use vstui_protocol::{EditorCommand, FindAction, FindQuery, FoldingCommand, MotionKind};

pub fn apply(doc: &mut Document, command: EditorCommand) {
    match command {
        EditorCommand::Insert { text } => {
            let text = lf(&text);
            doc.edit(|b| b.insert(&text));
        }
        EditorCommand::Paste { text, linewise } => {
            let text = lf(&text);
            doc.edit(|b| b.paste(&text, linewise));
        }
        EditorCommand::Backspace => doc.edit(Buffer::backspace),
        EditorCommand::DeleteForward => doc.edit(Buffer::delete_forward),
        EditorCommand::DeleteWordLeft => doc.edit(Buffer::delete_word_left),
        EditorCommand::DeleteWordRight => doc.edit(Buffer::delete_word_right),
        EditorCommand::Newline => doc.edit(Buffer::newline),
        EditorCommand::InsertLineAfter => doc.edit(Buffer::insert_line_after),
        EditorCommand::InsertLineBefore => doc.edit(Buffer::insert_line_before),
        EditorCommand::Tab => doc.edit(Buffer::insert_tab),
        EditorCommand::Move { motion, extend } => {
            let page = doc.view.height.saturating_sub(1).max(1);
            doc.move_cursors(motion_of(motion, page), extend);
        }
        EditorCommand::Undo => doc.edit(Buffer::undo),
        EditorCommand::Redo => doc.edit(Buffer::redo),
        EditorCommand::SelectAll => doc.edit(Buffer::select_all),
        EditorCommand::AddCursorAbove => doc.add_cursor(Motion::Up),
        EditorCommand::AddCursorBelow => doc.add_cursor(Motion::Down),
        EditorCommand::CollapseCursors => doc.edit(Buffer::collapse_to_primary),
        EditorCommand::Click { row, col, extend } => doc.click(row as usize, col as usize, extend),
        EditorCommand::Scroll { lines } => doc.scroll(lines as isize),
        EditorCommand::ScrollTo { line } => doc.scroll_to(line as usize),
        EditorCommand::Resize { width, height } => doc.resize(width as usize, height as usize),
        EditorCommand::Select { line, start, end } => doc.select_in_line(line as usize, start as usize, end as usize),
        EditorCommand::MoveToHighlight { forward } => doc.move_to_highlight(forward),
        EditorCommand::SelectRanges { ranges } => {
            let text = doc.buffer().text().clone();
            let ranges: Vec<_> = ranges.iter().take(crate::char_ranges::MAX_RANGES).map(|r| crate::char_ranges::to_chars(&text, r)).collect();
            doc.select_char_ranges(&ranges);
        }
        EditorCommand::NextTabstop => doc.next_tabstop(),
        EditorCommand::PrevTabstop => doc.prev_tabstop(),
        EditorCommand::LeaveSnippet => doc.leave_snippet(),
        EditorCommand::Folding { command } => {
            doc.fold(fold_action(command));
        }
    }
}

fn fold_action(command: FoldingCommand) -> FoldAction {
    match command {
        FoldingCommand::Fold => FoldAction::Fold,
        FoldingCommand::Unfold => FoldAction::Unfold,
        FoldingCommand::ToggleFold => FoldAction::Toggle,
        FoldingCommand::FoldRecursively => FoldAction::FoldRecursively,
        FoldingCommand::UnfoldRecursively => FoldAction::UnfoldRecursively,
        FoldingCommand::FoldAll => FoldAction::FoldAll,
        FoldingCommand::UnfoldAll => FoldAction::UnfoldAll,
        FoldingCommand::FoldLevel { level } => FoldAction::FoldLevel(level as usize),
        FoldingCommand::FoldAllBlockComments => FoldAction::FoldBlockComments,
        FoldingCommand::FoldAllMarkerRegions => FoldAction::FoldMarkerRegions,
        FoldingCommand::UnfoldAllMarkerRegions => FoldAction::UnfoldMarkerRegions,
        // A line before the first counts as the first.
        FoldingCommand::ToggleLine { line } => FoldAction::ToggleLine((line as usize).saturating_sub(1)),
    }
}

pub fn query_of(query: FindQuery) -> Query {
    Query { text: query.text, regex: query.regex, case_sensitive: query.case_sensitive, whole_word: query.whole_word }
}

pub fn find(doc: &mut Document, action: FindAction) {
    match action {
        FindAction::Search { query } => doc.find_search(query_of(query)),
        FindAction::Next => doc.find_next(),
        FindAction::Previous => doc.find_previous(),
        FindAction::Replace { replacement } => doc.find_replace(&replacement),
        FindAction::ReplaceAll { replacement } => {
            doc.find_replace_all(&replacement);
        }
        FindAction::SelectAll => doc.find_select_all(),
        FindAction::Close => doc.find_close(),
    }
}

/// Pasted or typed text may carry CRLF or CR line breaks; the buffer uses LF.
fn lf(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

fn motion_of(kind: MotionKind, page: usize) -> Motion {
    match kind {
        MotionKind::Left => Motion::Left,
        MotionKind::Right => Motion::Right,
        MotionKind::Up => Motion::Up,
        MotionKind::Down => Motion::Down,
        MotionKind::WordLeft => Motion::WordLeft,
        MotionKind::WordRight => Motion::WordRight,
        MotionKind::LineStart => Motion::LineStart,
        MotionKind::LineEnd => Motion::LineEnd,
        MotionKind::DocStart => Motion::DocStart,
        MotionKind::DocEnd => Motion::DocEnd,
        MotionKind::PageUp => Motion::PageUp(page),
        MotionKind::PageDown => Motion::PageDown(page),
    }
}
