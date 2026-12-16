//! An open file: its buffer, syntax tree and view.

use std::io;
use std::path::{Path, PathBuf};

use crate::buffer::Buffer;
use crate::syntax::{Lang, Syntax};
use crate::view::{Frame, View};

pub struct Document {
    path: PathBuf,
    buffer: Buffer,
    lang: Option<Lang>,
    syntax: Option<Syntax>,
    pub view: View,
}

impl Document {
    /// Opens a file. A missing file opens as an empty document that is
    /// created on save. Files that are not UTF-8 are refused.
    pub fn open(path: &Path) -> io::Result<Self> {
        let content = match std::fs::read(path) {
            Ok(bytes) => String::from_utf8(bytes)
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, format!("{} is not UTF-8 text", path.display())))?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => String::new(),
            Err(e) => return Err(e),
        };
        let buffer = Buffer::new(&content);
        let lang = Lang::from_path(path);
        let syntax = lang.map(|l| Syntax::new(l, buffer.text()));
        Ok(Self { path: path.to_path_buf(), buffer, lang, syntax, view: View::new(80, 24) })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn lang(&self) -> Option<Lang> {
        self.lang
    }

    pub fn buffer(&self) -> &Buffer {
        &self.buffer
    }

    /// Runs an edit or cursor change, then updates the syntax tree and
    /// scrolls the view to the primary cursor.
    pub fn edit(&mut self, f: impl FnOnce(&mut Buffer)) {
        f(&mut self.buffer);
        let edits = self.buffer.take_edits();
        if let Some(syntax) = &mut self.syntax {
            syntax.apply(&edits, self.buffer.text());
        }
        self.view.scroll_to_cursor(&self.buffer);
    }

    /// Sets the size of the text area in cells.
    pub fn resize(&mut self, width: usize, height: usize) {
        self.view.width = width;
        self.view.height = height;
        self.view.scroll_to_cursor(&self.buffer);
    }

    /// Scrolls without moving the cursor, as a mouse wheel does.
    pub fn scroll(&mut self, lines: isize) {
        self.view.scroll_by(&self.buffer, lines);
    }

    pub fn save(&mut self) -> io::Result<()> {
        std::fs::write(&self.path, self.buffer.content_for_save())?;
        self.buffer.mark_saved();
        Ok(())
    }

    pub fn frame(&self) -> Frame {
        let lines = self.view.visible_lines(&self.buffer);
        let styles = match &self.syntax {
            Some(syntax) => syntax.highlight(self.buffer.text(), lines),
            None => Vec::new(),
        };
        self.view.render(&self.buffer, &styles)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::buffer::Motion;

    #[test]
    fn edit_and_save_keeps_crlf() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.txt");
        std::fs::write(&path, "one\r\ntwo\r\n").unwrap();
        let mut doc = Document::open(&path).unwrap();
        doc.edit(|b| b.insert("X"));
        assert!(doc.buffer().is_dirty());
        doc.save().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "Xone\r\ntwo\r\n");
        assert!(!doc.buffer().is_dirty());
    }

    #[test]
    fn missing_file_opens_empty_and_is_created_on_save() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("new.rs");
        let mut doc = Document::open(&path).unwrap();
        assert_eq!(doc.buffer().text().len_chars(), 0);
        doc.edit(|b| b.insert("fn x() {}"));
        doc.save().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "fn x() {}");
    }

    #[test]
    fn non_utf8_file_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bin.dat");
        std::fs::write(&path, [0xff, 0xfe, 0x00]).unwrap();
        let err = Document::open(&path).err().unwrap();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);
    }

    #[test]
    fn frame_carries_highlights_for_known_languages() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("m.rs");
        std::fs::write(&path, "fn main() {}\n").unwrap();
        let doc = Document::open(&path).unwrap();
        assert_eq!(doc.lang(), Some(Lang::Rust));
        let line = &doc.frame().lines[0];
        assert!(line.spans.iter().any(|s| s.style == "keyword" && (s.start, s.end) == (0, 2)), "{:?}", line.spans);
    }

    #[test]
    fn highlights_follow_edits() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("m.rs");
        std::fs::write(&path, "main() {}\n").unwrap();
        let mut doc = Document::open(&path).unwrap();
        doc.edit(|b| b.insert("fn "));
        let spans = &doc.frame().lines[0].spans;
        assert!(spans.iter().any(|s| s.style == "keyword" && (s.start, s.end) == (0, 2)), "{spans:?}");
    }

    #[test]
    fn edit_scrolls_view_to_cursor() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("long.txt");
        std::fs::write(&path, "x\n".repeat(50)).unwrap();
        let mut doc = Document::open(&path).unwrap();
        doc.view.height = 10;
        doc.edit(|b| b.move_cursors(Motion::DocEnd, false));
        assert_eq!(doc.frame().top, 41);
    }
}
