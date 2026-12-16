//! Applies editor commands to documents.

use vstui_core::buffer::{Buffer, Motion};
use vstui_core::document::Document;
use vstui_protocol::{EditorCommand, MotionKind};

pub fn apply(doc: &mut Document, command: EditorCommand) {
    match command {
        EditorCommand::Insert { text } => {
            let text = text.replace("\r\n", "\n").replace('\r', "\n");
            doc.edit(|b| b.insert(&text));
        }
        EditorCommand::Backspace => doc.edit(Buffer::backspace),
        EditorCommand::DeleteForward => doc.edit(Buffer::delete_forward),
        EditorCommand::Newline => doc.edit(Buffer::newline),
        EditorCommand::Tab => doc.edit(Buffer::insert_tab),
        EditorCommand::Move { motion, extend } => {
            let page = doc.view.height.saturating_sub(1).max(1);
            doc.edit(|b| b.move_cursors(motion_of(motion, page), extend));
        }
        EditorCommand::Undo => doc.edit(Buffer::undo),
        EditorCommand::Redo => doc.edit(Buffer::redo),
        EditorCommand::SelectAll => doc.edit(Buffer::select_all),
        EditorCommand::AddCursorAbove => doc.edit(|b| b.add_cursor(Motion::Up)),
        EditorCommand::AddCursorBelow => doc.edit(|b| b.add_cursor(Motion::Down)),
        EditorCommand::CollapseCursors => doc.edit(Buffer::collapse_to_primary),
        EditorCommand::Click { row, col, extend } => {
            let (line, col) = (doc.view.top + row as usize, doc.view.left + col as usize);
            doc.edit(|b| b.click(line, col, extend));
        }
        EditorCommand::Scroll { lines } => doc.scroll(lines as isize),
        EditorCommand::Resize { width, height } => doc.resize(width as usize, height as usize),
    }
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
