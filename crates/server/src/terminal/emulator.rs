//! A terminal's screen: the program's output parsed by `vt100`, turned
//! into rows of style runs, and the rows that changed since the last
//! screen sent.

use std::num::NonZeroU16;

use vstui_protocol::{TerminalCursor, TerminalLine, TerminalModes, TerminalRun, TerminalScreenParams};

/// Bits of `TerminalRun::style`.
const BOLD: u8 = 1;
const DIM: u8 = 2;
const ITALIC: u8 = 4;
const UNDERLINE: u8 = 8;
const INVERSE: u8 = 16;
/// Marks a 24-bit color in `TerminalRun::fg` and `bg`.
const RGB: u32 = 0x100_0000;

/// What the UI was sent last.
#[derive(Debug, Default)]
struct Sent {
    rows: u16,
    cols: u16,
    lines: Vec<TerminalLine>,
    cursor: Option<TerminalCursor>,
    modes: TerminalModes,
}

/// Answers to the program's questions about the terminal, which `vt100`
/// does not answer itself.
#[derive(Default)]
struct Hooks {
    replies: Vec<u8>,
}

impl vt100::Callbacks for Hooks {
    fn unhandled_csi(&mut self, screen: &mut vt100::Screen, i1: Option<u8>, _i2: Option<u8>, params: &[&[u16]], c: char) {
        let first = params.first().and_then(|p| p.first()).copied().unwrap_or(0);
        match (i1, c, first) {
            // Device status report: "OK", and the cursor position.
            (None, 'n', 5) => self.replies.extend_from_slice(b"\x1b[0n"),
            (None, 'n', 6) => {
                let (row, col) = screen.cursor_position();
                self.replies.extend_from_slice(format!("\x1b[{};{}R", row + 1, col + 1).as_bytes());
            }
            // Primary device attributes: a VT100 with advanced video, as xterm.js says.
            (None, 'c', 0) => self.replies.extend_from_slice(b"\x1b[?1;2c"),
            // Secondary device attributes.
            (Some(b'>'), 'c', 0) => self.replies.extend_from_slice(b"\x1b[>0;276;0c"),
            _ => {}
        }
    }
}

pub struct Emulator {
    parser: vt100::Parser<Hooks>,
    sent: Sent,
}

impl Emulator {
    pub fn new(rows: u16, cols: u16, scrollback: usize) -> Self {
        Self { parser: vt100::Parser::new_with_callbacks(size(rows), size(cols), scrollback, Hooks::default()), sent: Sent::default() }
    }

    /// Parses the program's output. Returns the answers to send back to it.
    pub fn process(&mut self, bytes: &[u8]) -> Vec<u8> {
        self.parser.process(bytes);
        std::mem::take(&mut self.parser.callbacks_mut().replies)
    }

    pub fn resize(&mut self, rows: u16, cols: u16) {
        self.parser.screen_mut().set_size(size(rows), size(cols));
    }

    /// Moves the view in the scrollback; negative `lines` go back.
    pub fn scroll(&mut self, lines: i32) {
        let screen = self.parser.screen_mut();
        let offset = (screen.scrollback() as i64 - lines as i64).max(0) as usize;
        screen.set_scrollback(offset);
    }

    /// Shows the live screen again, as typing does.
    pub fn show_live(&mut self) {
        self.parser.screen_mut().set_scrollback(0);
    }

    /// Clears the scrollback and the screen but the cursor's row, which
    /// becomes the top row (VS Code's Terminal: Clear). A full-screen
    /// program's screen is left alone.
    pub fn clear(&mut self) {
        let screen = self.parser.screen();
        if screen.alternate_screen() {
            return;
        }
        let (row, col) = screen.cursor_position();
        if row > 0 {
            self.parser.process(format!("\x1b[{row}S\x1b[1;{}H", col + 1).as_bytes());
        }
        let screen = self.parser.screen_mut();
        screen.clear_scrollback();
        screen.set_scrollback(0);
    }

    /// The rows that changed since the last call, with the cursor and the
    /// modes; `None` when nothing changed. After a resize every row comes.
    pub fn update(&mut self, id: u32) -> Option<TerminalScreenParams> {
        let screen = self.parser.screen();
        let (rows, cols) = screen.size();
        let (rows, cols) = (rows.get(), cols.get());
        let resized = (rows, cols) != (self.sent.rows, self.sent.cols);
        let mut lines = Vec::new();
        self.sent.lines.resize_with(rows as usize, TerminalLine::default);
        for row in 0..rows {
            let wrapped = screen.row_wrapped(row);
            let line = TerminalLine { row: row as u32, runs: runs(screen, row, cols, wrapped), wrapped: wrapped.then_some(true) };
            let old = &mut self.sent.lines[row as usize];
            if resized || *old != line {
                lines.push(line.clone());
                *old = line;
            }
        }
        let (row, col) = screen.cursor_position();
        let cursor = TerminalCursor { row: row as u32, col: col as u32, visible: !screen.hide_cursor() && screen.scrollback() == 0 };
        let modes = modes(screen);
        if !resized && lines.is_empty() && self.sent.cursor == Some(cursor) && self.sent.modes == modes {
            return None;
        }
        self.sent.rows = rows;
        self.sent.cols = cols;
        self.sent.cursor = Some(cursor);
        self.sent.modes = modes;
        Some(TerminalScreenParams { id, cols: cols as u32, rows: rows as u32, lines, cursor, modes })
    }

    /// The text on the screen, rows ending in a line break.
    #[cfg(test)]
    pub fn text(&self) -> String {
        let screen = self.parser.screen();
        let cols = screen.size().1.get();
        screen.rows(0, cols).map(|r| r + "\n").collect()
    }
}

fn size(n: u16) -> NonZeroU16 {
    NonZeroU16::new(n).unwrap_or(NonZeroU16::MIN)
}

fn modes(screen: &vt100::Screen) -> TerminalModes {
    TerminalModes {
        application_cursor: screen.application_cursor(),
        bracketed_paste: screen.bracketed_paste(),
        mouse: screen.mouse_protocol_mode() != vt100::MouseProtocolMode::None,
        mouse_sgr: screen.mouse_protocol_encoding() == vt100::MouseProtocolEncoding::Sgr,
        alternate_screen: screen.alternate_screen(),
    }
}

fn color(c: vt100::Color) -> Option<u32> {
    match c {
        vt100::Color::Default => None,
        vt100::Color::Idx(i) => Some(i as u32),
        vt100::Color::Rgb(r, g, b) => Some(RGB | (r as u32) << 16 | (g as u32) << 8 | b as u32),
    }
}

/// The runs of equal style of a row. Blank cells at the end that show
/// nothing are left out, except spaces inside a wrapped line.
fn runs(screen: &vt100::Screen, row: u16, cols: u16, wrapped: bool) -> Vec<TerminalRun> {
    let mut runs: Vec<TerminalRun> = Vec::new();
    for col in 0..cols {
        let Some(cell) = screen.cell(row, col) else { break };
        if cell.is_wide_continuation() {
            continue;
        }
        let bits =
            [(cell.bold(), BOLD), (cell.dim(), DIM), (cell.italic(), ITALIC), (cell.underline(), UNDERLINE), (cell.inverse(), INVERSE)]
                .into_iter()
                .filter(|(on, _)| *on)
                .fold(0, |acc, (_, bit)| acc | bit);
        let style = (bits != 0).then_some(bits);
        let (fg, bg) = (color(cell.fgcolor()), color(cell.bgcolor()));
        let text = if cell.has_contents() { cell.contents() } else { " " };
        match runs.last_mut() {
            Some(last) if last.fg == fg && last.bg == bg && last.style == style => last.text.push_str(text),
            _ => runs.push(TerminalRun { text: text.to_string(), fg, bg, style }),
        }
    }
    if wrapped {
        return runs;
    }
    while let Some(last) = runs.last_mut() {
        if last.bg.is_some() || last.style.is_some_and(|s| s & (UNDERLINE | INVERSE) != 0) {
            break;
        }
        let kept = last.text.trim_end_matches(' ').len();
        last.text.truncate(kept);
        if !last.text.is_empty() {
            break;
        }
        runs.pop();
    }
    runs
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(text: &str) -> TerminalRun {
        TerminalRun { text: text.into(), ..TerminalRun::default() }
    }

    fn texts(screen: &TerminalScreenParams) -> Vec<(u32, String)> {
        screen.lines.iter().map(|l| (l.row, l.runs.iter().map(|r| r.text.as_str()).collect())).collect()
    }

    #[test]
    fn plain_text_is_one_run_per_row() {
        let mut e = Emulator::new(3, 20, 100);
        e.process(b"hi\r\nthere");
        let screen = e.update(7).unwrap();
        assert_eq!((screen.id, screen.cols, screen.rows), (7, 20, 3));
        assert_eq!(screen.lines[0].runs, [run("hi")]);
        assert_eq!(screen.lines[1].runs, [run("there")]);
        assert_eq!(screen.lines[2].runs, []);
        assert_eq!(screen.cursor, TerminalCursor { row: 1, col: 5, visible: true });
    }

    #[test]
    fn wrapping_updates_the_previous_row_and_keeps_word_separators() -> Result<(), &'static str> {
        let mut e = Emulator::new(5, 4, 0);
        e.process(b"abcd");
        let full = e.update(1).ok_or("expected the first screen")?;
        assert_eq!(full.lines[0].wrapped, None);

        e.process(b"e\r\nabc f");
        let next = e.update(1).ok_or("expected the wrapped lines")?;
        assert_eq!(texts(&next), [(0, "abcd".into()), (1, "e".into()), (2, "abc ".into()), (3, "f".into())]);
        assert_eq!(next.lines.iter().map(|line| line.wrapped).collect::<Vec<_>>(), [Some(true), None, Some(true), None]);
        Ok(())
    }

    #[test]
    fn styles_and_colors_make_runs() {
        let mut e = Emulator::new(2, 20, 0);
        e.process(b"\x1b[31mred\x1b[0m \x1b[1;38;5;196mX\x1b[0m\x1b[38;2;1;2;3mT\x1b[7mI\x1b[0m\x1b[4;3;2mU\x1b[0m\x1b[41m  \x1b[0m   ");
        let runs = e.update(1).unwrap().lines.remove(0).runs;
        let styled = |text: &str, fg, bg, style| TerminalRun { text: text.into(), fg, bg, style };
        assert_eq!(
            runs,
            [
                styled("red", Some(1), None, None),
                run(" "),
                styled("X", Some(196), None, Some(BOLD)),
                styled("T", Some(RGB | 0x010203), None, None),
                styled("I", Some(RGB | 0x010203), None, Some(INVERSE)),
                styled("U", None, None, Some(UNDERLINE | ITALIC | DIM)),
                styled("  ", None, Some(1), None),
            ]
        );
    }

    #[test]
    fn wide_chars_are_one_char_in_the_text() {
        let mut e = Emulator::new(1, 10, 0);
        e.process("한글 ok".as_bytes());
        assert_eq!(texts(&e.update(1).unwrap()), [(0, "한글 ok".to_string())]);
    }

    #[test]
    fn later_updates_send_only_changed_rows() {
        let mut e = Emulator::new(3, 10, 0);
        e.process(b"a\r\nb");
        assert_eq!(e.update(1).unwrap().lines.len(), 3);
        e.process(b"\x1b[1;1Hc");
        let screen = e.update(1).unwrap();
        assert_eq!(texts(&screen), [(0, "c".to_string())]);
        assert_eq!((screen.cursor.row, screen.cursor.col), (0, 1));
        assert_eq!(e.update(1), None);
        e.process(b"\x1b[3;1H");
        let screen = e.update(1).unwrap();
        assert!(screen.lines.is_empty(), "only the cursor moved");
        assert_eq!(screen.cursor.row, 2);
    }

    #[test]
    fn resize_sends_every_row() {
        let mut e = Emulator::new(3, 10, 0);
        e.process(b"a");
        e.update(1);
        e.resize(5, 20);
        let screen = e.update(1).unwrap();
        assert_eq!((screen.rows, screen.cols, screen.lines.len()), (5, 20, 5));
    }

    #[test]
    fn answers_status_and_attribute_questions() {
        let mut e = Emulator::new(5, 10, 0);
        assert_eq!(e.process(b"\x1b[2;3H\x1b[6n"), b"\x1b[2;3R");
        assert_eq!(e.process(b"\x1b[5n\x1b[c"), b"\x1b[0n\x1b[?1;2c");
        assert_eq!(e.process(b"\x1b[>c"), b"\x1b[>0;276;0c");
        assert_eq!(e.process(b"plain"), b"");
    }

    #[test]
    fn scrolling_back_shows_older_rows_and_hides_the_cursor() {
        let mut e = Emulator::new(3, 10, 100);
        e.process(b"1\r\n2\r\n3\r\n4\r\n5\r\n6");
        e.update(1);
        e.scroll(-2);
        let screen = e.update(1).unwrap();
        assert_eq!(texts(&screen), [(0, "2".to_string()), (1, "3".to_string()), (2, "4".to_string())]);
        assert!(!screen.cursor.visible);
        e.scroll(5);
        let screen = e.update(1).unwrap();
        assert_eq!(texts(&screen), [(0, "4".to_string()), (1, "5".to_string()), (2, "6".to_string())]);
        assert!(screen.cursor.visible);
        e.scroll(-100);
        assert_eq!(e.text(), "1\n2\n3\n");
        e.show_live();
        assert_eq!(e.text(), "4\n5\n6\n");
    }

    #[test]
    fn clear_keeps_the_cursor_row_at_the_top() {
        let mut e = Emulator::new(4, 10, 100);
        e.process(b"0\r\na\r\nb\r\nc\r\n$ ");
        e.clear();
        assert_eq!(e.text(), "$ \n\n\n\n");
        let screen = e.update(1).unwrap();
        assert_eq!((screen.cursor.row, screen.cursor.col), (0, 2));
        e.scroll(-10);
        assert_eq!(e.text(), "$ \n\n\n\n", "the scrollback is empty");
    }

    #[test]
    fn modes_follow_the_program() {
        let mut e = Emulator::new(4, 10, 0);
        assert_eq!(e.update(1).unwrap().modes, TerminalModes::default());
        e.process(b"\x1b[?1h\x1b[?2004h\x1b[?1000h\x1b[?1006h\x1b[?1049h");
        let modes = e.update(1).unwrap().modes;
        assert_eq!(
            modes,
            TerminalModes { application_cursor: true, bracketed_paste: true, mouse: true, mouse_sgr: true, alternate_screen: true }
        );
    }
}
