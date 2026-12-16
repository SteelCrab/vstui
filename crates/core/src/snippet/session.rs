//! Snippet mode: the tab stops of an inserted snippet, which follow edits,
//! and which one Tab is on.

use std::ops::Range;

use super::expand::{Expanded, Stop};
use super::{SnippetState, format};
use crate::buffer::{AppliedEdit, Selection};

/// The stops of an inserted snippet, in document chars.
#[derive(Debug, Clone)]
pub struct Session {
    /// In the order Tab visits them; the final stop is last.
    stops: Vec<Stop>,
    current: usize,
}

impl Session {
    /// The session of a snippet inserted at `at`; `None` when it has no
    /// stop but the final one.
    pub fn new(expanded: Expanded, at: usize) -> Option<Self> {
        let mut stops = expanded.stops;
        for stop in &mut stops {
            for o in &mut stop.occurrences {
                o.range = o.range.start + at..o.range.end + at;
            }
        }
        let session = Self { stops, current: 0 };
        (session.stops.len() > 1).then_some(session)
    }

    /// Where the final stop is.
    pub fn final_range(&self) -> Range<usize> {
        self.stops.last().and_then(|s| s.occurrences.first()).map_or(0..0, |o| o.range.clone())
    }

    /// The ranges of the current stop that get a cursor.
    pub fn editable(&self) -> Vec<Range<usize>> {
        editable(&self.stops[self.current])
    }

    pub fn state(&self) -> SnippetState {
        SnippetState { stop: self.current, has_prev: self.current > 0, has_next: true, choices: self.stops[self.current].choices.clone() }
    }

    /// Whether every selection is inside a stop.
    pub fn covers(&self, selections: &[Selection]) -> bool {
        selections.iter().all(|s| {
            self.stops.iter().flat_map(|stop| &stop.occurrences).any(|o| o.range.start <= s.start() && s.end() <= o.range.end)
        })
    }

    /// Moves the stops through edits, in the order they were applied. The
    /// current stop grows with text typed at its ends; other stops do not.
    pub fn shift(&mut self, edits: &[AppliedEdit]) {
        for edit in edits {
            let current = self.editable();
            for (i, stop) in self.stops.iter_mut().enumerate() {
                let is_current = i == self.current;
                let is_final = stop.index == 0;
                stop.occurrences.retain_mut(|o| {
                    let grow = (is_current && o.transform.is_none())
                        || current.iter().any(|c| {
                            c.start <= edit.start_char && edit.old_end_char <= c.end && o.range.start <= c.start && c.end <= o.range.end
                        });
                    match moved(o.range.clone(), edit, grow) {
                        Some(range) => o.range = range,
                        None if is_final => o.range = edit.new_end_char..edit.new_end_char,
                        None => return false,
                    }
                    true
                });
            }
        }
    }

    /// The replacements that bring the current stop's transformed mirrors
    /// up to date, last first.
    pub fn transforms(&self, text: &ropey::Rope) -> Vec<(usize, Range<usize>, String)> {
        let stop = &self.stops[self.current];
        let value = editable(stop).first().map(|r| text.slice(r.clone()).to_string()).unwrap_or_default();
        let mut out: Vec<(usize, Range<usize>, String)> = stop
            .occurrences
            .iter()
            .enumerate()
            .filter_map(|(i, o)| Some((i, o.range.clone(), format::apply(o.transform.as_ref()?, &value, super::expand::MAX_TEXT))))
            .collect();
        out.sort_by_key(|(_, r, _)| std::cmp::Reverse(r.start));
        out
    }

    /// Sets the range of occurrence `i` of the current stop.
    pub fn set_range(&mut self, i: usize, range: Range<usize>) {
        if let Some(o) = self.stops[self.current].occurrences.get_mut(i) {
            o.range = range;
        }
    }

    /// Goes `delta` stops on, past stops with nothing to edit. Returns
    /// false when that is the final stop (or before the first).
    pub fn go(&mut self, delta: isize) -> bool {
        let last = self.stops.len() - 1;
        let mut next = self.current as isize;
        loop {
            next += delta;
            if next < 0 {
                return true;
            }
            if next as usize >= last {
                self.current = last;
                return false;
            }
            if !editable(&self.stops[next as usize]).is_empty() {
                self.current = next as usize;
                return true;
            }
        }
    }
}

fn editable(stop: &Stop) -> Vec<Range<usize>> {
    stop.occurrences.iter().filter(|o| o.transform.is_none()).map(|o| o.range.clone()).collect()
}

/// Where a range goes through an edit; `None` when the edit replaced it
/// and more. A range that `grow`s takes text inserted at its ends.
fn moved(range: Range<usize>, edit: &AppliedEdit, grow: bool) -> Option<Range<usize>> {
    let (s, e) = (range.start, range.end);
    let (start, old_end, new_end) = (edit.start_char, edit.old_end_char, edit.new_end_char);
    let shifted = |p: usize| (p + new_end).saturating_sub(old_end);
    if start == old_end {
        let len = new_end - start;
        if start < s || (start == s && !grow) {
            return Some(s + len..e + len);
        }
        if start > e || (start == e && !grow) {
            return Some(s..e);
        }
        return Some(s..e + len);
    }
    if e < start || (e == start && start < old_end) {
        return Some(s..e);
    }
    if s >= old_end {
        return Some(shifted(s)..shifted(e));
    }
    if s <= start && old_end <= e {
        return Some(s..shifted(e));
    }
    if start <= s && e <= old_end {
        return None;
    }
    if s < start {
        return Some(s..new_end);
    }
    Some(new_end..shifted(e))
}

#[cfg(test)]
mod tests {
    use crate::buffer::{Buffer, Motion, Selection};
    use crate::document::Document;
    use crate::snippet::{Clock, SnippetEnv};

    fn env() -> SnippetEnv {
        SnippetEnv {
            workspace_folder: Some("/w".into()),
            clipboard: Some("clip".into()),
            clock: Clock { year: 2026, month: 3, day: 7, hour: 9, minute: 5, second: 2, weekday: 6, unix: 1_772_874_302, utc_offset_minutes: -330 },
            random: "123456".into(),
            random_hex: "abcdef".into(),
            uuid: "00000000-0000-4000-8000-000000000000".into(),
            line_comment: Some("//".into()),
            block_comment: Some(("/*".into(), "*/".into())),
        }
    }

    /// A document with `text` and the cursor at the `|`.
    fn doc(text: &str) -> Document {
        let at = text.find('|').unwrap();
        let mut doc = Document::from_text("/w/src/main.rs", &text.replace('|', ""), None);
        doc.edit(|b| b.set_selections(vec![Selection::cursor(text[..at].chars().count())], 0));
        doc
    }

    fn insert(doc: &mut Document, snippet: &str) {
        let at = doc.buffer().primary().head;
        doc.insert_snippet(at..at, snippet, &env());
    }

    fn text(doc: &Document) -> String {
        doc.buffer().text().to_string()
    }

    /// The selected texts, in order.
    fn selected(doc: &Document) -> Vec<String> {
        let t = doc.buffer().text();
        doc.buffer().selections().iter().map(|s| t.slice(s.start()..s.end()).to_string()).collect()
    }

    fn cursor(doc: &Document) -> usize {
        doc.buffer().primary().head
    }

    fn typing(doc: &mut Document, s: &str) {
        doc.edit(|b| b.insert(s));
    }

    #[test]
    fn the_first_stop_is_selected_and_tab_walks_to_the_end() {
        let mut d = doc("|");
        insert(&mut d, "fn ${1:name}(${2:arg}) {$0}");
        assert_eq!(text(&d), "fn name(arg) {}");
        assert_eq!(selected(&d), ["name"]);
        typing(&mut d, "go");
        d.next_tabstop();
        assert_eq!(selected(&d), ["arg"]);
        assert!(d.snippet_state().is_some_and(|s| s.has_prev));
        d.prev_tabstop();
        assert_eq!(selected(&d), ["go"]);
        d.next_tabstop();
        d.next_tabstop();
        assert_eq!(cursor(&d), 12, "on $0");
        assert!(d.snippet_state().is_none(), "the final stop ends snippet mode");
    }

    #[test]
    fn typing_into_empty_stops_moves_the_later_ones() {
        let mut d = doc("|");
        insert(&mut d, "a$1b$2c");
        typing(&mut d, "xy");
        d.next_tabstop();
        assert_eq!((text(&d), cursor(&d)), ("axybc".to_string(), 4));
        typing(&mut d, "z");
        d.next_tabstop();
        assert_eq!((text(&d), cursor(&d)), ("axybzc".to_string(), 6));
    }

    #[test]
    fn a_stop_right_after_another_does_not_take_its_text() {
        let mut d = doc("|");
        insert(&mut d, "${1:a}${2:b}");
        typing(&mut d, "xyz");
        d.next_tabstop();
        assert_eq!(selected(&d), ["b"]);
    }

    #[test]
    fn mirrors_get_a_cursor_each() {
        let mut d = doc("|");
        insert(&mut d, "let ${1:x} = $1 + $1;");
        assert_eq!(selected(&d), ["x", "x", "x"]);
        typing(&mut d, "ab");
        assert_eq!(text(&d), "let ab = ab + ab;");
    }

    #[test]
    fn transforms_apply_when_the_stop_is_left() {
        let mut d = doc("|");
        insert(&mut d, "${1:foo} ${1/(.*)/${1:/upcase}/} $2");
        assert_eq!(selected(&d), ["foo"], "a transformed mirror gets no cursor");
        typing(&mut d, "bar");
        assert_eq!(text(&d), "bar FOO ");
        d.next_tabstop();
        assert_eq!(text(&d), "bar BAR ");
        assert_eq!(cursor(&d), 8);
    }

    #[test]
    fn choices_are_in_the_state() {
        let mut d = doc("|");
        insert(&mut d, "${1|one,two|} $2");
        let state = d.snippet_state().unwrap();
        assert_eq!(state.choices.as_deref(), Some(&["one".to_string(), "two".to_string()][..]));
        d.next_tabstop();
        assert_eq!(d.snippet_state().unwrap().choices, None);
    }

    #[test]
    fn leaving_or_moving_outside_ends_snippet_mode() {
        let mut d = doc("|");
        insert(&mut d, "(${1:a}, ${2:b})");
        d.leave_snippet();
        assert!(d.snippet_state().is_none());
        assert_eq!(selected(&d), ["a"], "the selection stays");

        let mut d = doc("x |");
        insert(&mut d, "(${1:a}, ${2:b})");
        d.edit(|b| b.move_cursors(Motion::Right, false));
        assert!(d.snippet_state().is_some(), "still in a stop");
        d.edit(|b| b.move_cursors(Motion::DocStart, false));
        assert!(d.snippet_state().is_none());
    }

    #[test]
    fn lines_keep_the_indent_and_tabs_follow_the_settings() {
        let mut d = doc("    |");
        d.set_indent(2, true);
        insert(&mut d, "if {\n\t$1\n}");
        assert_eq!(text(&d), "    if {\n      \n    }");
        assert_eq!(cursor(&d), 15);
        let mut d = doc("\t|");
        d.set_indent(4, false);
        insert(&mut d, "a\n\tb");
        assert_eq!(text(&d), "\ta\n\t\tb");
    }

    #[test]
    fn a_snippet_without_stops_puts_the_cursor_at_its_end_or_final_stop() {
        let mut d = doc("|");
        insert(&mut d, "foo($0)");
        assert_eq!((text(&d), cursor(&d)), ("foo()".to_string(), 4));
        assert!(d.snippet_state().is_none());
        insert(&mut d, "bar");
        assert_eq!(cursor(&d), 7);
    }

    #[test]
    fn the_snippet_replaces_the_range() {
        let mut d = doc("let fo|");
        d.insert_snippet(4..6, "for ${1:x}", &env());
        assert_eq!(text(&d), "let for x");
        assert_eq!(selected(&d), ["x"]);
        d.edit(Buffer::undo);
        assert_eq!(text(&d), "let fo");
    }

    #[test]
    fn variables_come_from_the_document_and_the_environment() {
        let mut d = doc("hello wor|ld");
        d.edit(|b| b.move_cursors(Motion::WordLeft, true));
        let snippet = "[$TM_SELECTED_TEXT|$TM_CURRENT_LINE|$TM_LINE_INDEX|$TM_LINE_NUMBER|$TM_FILENAME|$TM_FILENAME_BASE|$TM_DIRECTORY|$TM_FILEPATH|$RELATIVE_FILEPATH|$WORKSPACE_NAME|$WORKSPACE_FOLDER|$CLIPBOARD]";
        let at = d.buffer().primary();
        d.insert_snippet(at.start()..at.end(), snippet, &env());
        assert_eq!(text(&d), "hello [wor|hello world|0|1|main.rs|main|/w/src|/w/src/main.rs|src/main.rs|w|/w|clip]ld");
        let mut d = doc("word|");
        insert(&mut d, "[$TM_CURRENT_WORD]");
        assert!(text(&d).starts_with("word[word]"));
    }

    #[test]
    fn date_random_and_comment_variables() {
        let mut d = doc("|");
        insert(&mut d, "$CURRENT_YEAR $CURRENT_YEAR_SHORT $CURRENT_MONTH $CURRENT_MONTH_NAME $CURRENT_MONTH_NAME_SHORT $CURRENT_DATE $CURRENT_DAY_NAME $CURRENT_DAY_NAME_SHORT $CURRENT_HOUR:$CURRENT_MINUTE:$CURRENT_SECOND $CURRENT_SECONDS_UNIX $CURRENT_TIMEZONE_OFFSET");
        assert_eq!(text(&d), "2026 26 03 March Mar 07 Saturday Sat 09:05:02 1772874302 -05:30");
        let mut d = doc("|");
        insert(&mut d, "$RANDOM $RANDOM_HEX $UUID $LINE_COMMENT $BLOCK_COMMENT_START $BLOCK_COMMENT_END");
        assert_eq!(text(&d), "123456 abcdef 00000000-0000-4000-8000-000000000000 // /* */");
    }
}
