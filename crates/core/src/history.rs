//! Undo and redo stacks.
//!
//! An undo step is a group of transactions. Consecutive typing joins one
//! group until something else happens, so undo removes a typed word at once.

use crate::buffer::Selection;

#[derive(Clone, Debug)]
pub(crate) struct ChangeRecord {
    /// Char index in the text as it was before the transaction.
    pub start: usize,
    pub removed: String,
    pub inserted: String,
}

#[derive(Clone, Debug)]
pub(crate) struct Transaction {
    /// Ascending by `start`, without overlap.
    pub changes: Vec<ChangeRecord>,
    pub before: (Vec<Selection>, usize),
    pub after: (Vec<Selection>, usize),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum EditKind {
    Typing,
    Other,
}

struct Group {
    id: u64,
    txs: Vec<Transaction>,
}

#[derive(Default)]
pub(crate) struct History {
    undo: Vec<Group>,
    redo: Vec<Group>,
    next_id: u64,
    saved: Option<u64>,
    /// The top group may still absorb typing.
    open: bool,
}

impl History {
    pub fn record(&mut self, kind: EditKind, tx: Transaction) {
        self.redo.clear();
        if self.open
            && kind == EditKind::Typing
            && let Some(group) = self.undo.last_mut()
        {
            group.txs.push(tx);
            return;
        }
        self.next_id += 1;
        self.undo.push(Group { id: self.next_id, txs: vec![tx] });
        self.open = kind == EditKind::Typing;
    }

    pub fn close_group(&mut self) {
        self.open = false;
    }

    /// Moves the top undo group to the redo stack and returns its
    /// transactions in the order they were applied.
    pub fn undo_group(&mut self) -> Option<Vec<Transaction>> {
        self.open = false;
        let group = self.undo.pop()?;
        let txs = group.txs.clone();
        self.redo.push(group);
        Some(txs)
    }

    pub fn redo_group(&mut self) -> Option<Vec<Transaction>> {
        self.open = false;
        let group = self.redo.pop()?;
        let txs = group.txs.clone();
        self.undo.push(group);
        Some(txs)
    }

    pub fn mark_saved(&mut self) {
        self.open = false;
        self.saved = self.top_id();
    }

    pub fn is_dirty(&self) -> bool {
        self.top_id() != self.saved
    }

    fn top_id(&self) -> Option<u64> {
        self.undo.last().map(|g| g.id)
    }
}
