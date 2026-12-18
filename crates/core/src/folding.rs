//! Code folding, as VS Code's folding model: the ranges a document can
//! fold, which of them are folded, and the lines that hides.
//!
//! Lines are 0-based. A range keeps its first line (the header) on screen
//! and hides the lines after it through its last line.

use std::ops::Range;

use regex::Regex;
use ropey::{Rope, RopeSlice};

use crate::buffer::AppliedEdit;

/// VS Code's `FoldingRangeKind`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FoldKind {
    Comment,
    Imports,
    Region,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FoldRange {
    /// The header line, which stays on screen.
    pub start: usize,
    /// The last line the range hides; after `start`.
    pub end: usize,
    pub kind: Option<FoldKind>,
}

/// What the gutter shows for a line that starts a range.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FoldMark {
    Expanded,
    Collapsed,
}

/// VS Code's folding commands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FoldAction {
    Fold,
    Unfold,
    Toggle,
    FoldRecursively,
    UnfoldRecursively,
    FoldAll,
    UnfoldAll,
    /// Folds the ranges at a nesting level, 1 the top.
    FoldLevel(usize),
    FoldBlockComments,
    FoldMarkerRegions,
    UnfoldMarkerRegions,
    /// A click on the fold marker of a line.
    ToggleLine(usize),
}

/// The most ranges a provider may give before they are sorted and cut to
/// `editor.foldingMaximumRegions`: more are dropped unread.
pub const MAX_PROVIDED: usize = 100_000;
/// Ranges nested deeper than this are dropped.
pub const MAX_DEPTH: usize = 100;

/// How a language folds without a provider: VS Code's language
/// configuration `folding` (`offSide` and `markers`) and its block comment.
#[derive(Clone, Debug, Default)]
pub struct Rules {
    /// Blank lines at the end of a block belong to the block below
    /// (Python, YAML, Markdown).
    pub off_side: bool,
    /// The start and end of a marker region, such as `// #region`.
    pub markers: Option<(Regex, Regex)>,
    /// The start of a block comment, such as `/*`.
    pub block_comment: Option<&'static str>,
}

/// The folding rules of a VS Code language id.
pub fn rules(language_id: Option<&str>) -> Rules {
    let Some(id) = language_id else { return Rules::default() };
    let slash = (r"^\s*//\s*#?region\b", r"^\s*//\s*#?endregion\b");
    let hash = (r"^\s*#\s*region\b", r"^\s*#\s*endregion\b");
    let html = (r"^\s*<!--\s*#?region\b.*-->", r"^\s*<!--\s*#?endregion\b.*-->");
    let (off_side, markers, block_comment) = match id {
        "typescript" | "typescriptreact" | "javascript" | "javascriptreact" | "rust" | "go" => (false, Some(slash), Some("/*")),
        "json" | "jsonc" => (false, Some((r"^\s*//\s*#region", r"^\s*//\s*#endregion")), Some("/*")),
        "c" | "cpp" => (false, Some((r"^\s*#pragma\s+region\b", r"^\s*#pragma\s+endregion\b")), Some("/*")),
        "csharp" => (false, Some((r"^\s*#region\b", r"^\s*#endregion\b")), Some("/*")),
        "java" => (
            false,
            Some((r"^\s*//\s*(?:(?:#?region\b)|(?:<editor-fold\b))", r"^\s*//\s*(?:(?:#?endregion\b)|(?:</editor-fold>))")),
            Some("/*"),
        ),
        "css" | "scss" | "less" => (false, Some((r"^\s*/\*\s*#region\b\s*(.*?)\s*\*/", r"^\s*/\*\s*#endregion\b.*\*/")), Some("/*")),
        "python" => (true, Some(hash), Some("\"\"\"")),
        "yaml" => (true, Some(hash), None),
        "shellscript" => (false, Some((r"^\s*#\s*#?region\b.*", r"^\s*#\s*#?endregion\b.*")), None),
        "markdown" => (true, Some(html), Some("<!--")),
        "html" => (false, Some((r"^\s*<!--\s*#region\b.*-->", r"^\s*<!--\s*#endregion\b.*-->")), Some("<!--")),
        _ => (false, None, None),
    };
    let markers = markers.and_then(|(start, end)| Some((Regex::new(start).ok()?, Regex::new(end).ok()?)));
    Rules { off_side, markers, block_comment }
}

/// The indentation of a line in columns, or `None` when it is blank.
fn indent_level(line: RopeSlice, tab_width: usize) -> Option<usize> {
    let tab = tab_width.max(1);
    let mut indent = 0;
    for c in line.chars() {
        match c {
            ' ' => indent += 1,
            '\t' => indent = indent - indent % tab + tab,
            '\n' | '\r' => return None,
            _ => return Some(indent),
        }
    }
    None
}

fn line_text(line: RopeSlice<'_>) -> std::borrow::Cow<'_, str> {
    match line.as_str() {
        Some(s) => std::borrow::Cow::Borrowed(s),
        None => std::borrow::Cow::Owned(line.to_string()),
    }
}

/// VS Code's indentation strategy: a line starts a range when the lines
/// after it are indented deeper; the range ends before the next line that
/// is not. Blank lines belong to the inner block, except at the end of an
/// off-side block. Marker regions (`// #region` … `// #endregion`) fold
/// from their start line through their end line. One pass from the last
/// line up. At most `limit` ranges: the least indented ones are kept.
pub fn indentation_ranges(text: &Rope, tab_width: usize, rules: &Rules, limit: usize) -> Vec<FoldRange> {
    struct Open {
        /// -1: the end of the text; -2: an end marker.
        indent: isize,
        end_above: usize,
        line: usize,
    }
    let count = text.len_lines();
    let mut found: Vec<(FoldRange, usize)> = Vec::new();
    let mut open = vec![Open { indent: -1, end_above: count, line: count }];
    for line in (0..count).rev() {
        let slice = text.line(line);
        let Some(indent) = indent_level(slice, tab_width) else {
            if rules.off_side {
                open.last_mut().expect("the end entry stays").end_above = line;
            }
            continue;
        };
        if let Some((start, end)) = &rules.markers {
            let content = line_text(slice);
            if start.is_match(&content) {
                if let Some(i) = (1..open.len()).rev().find(|&i| open[i].indent == -2) {
                    open.truncate(i + 1);
                    let entry = &mut open[i];
                    found.push((FoldRange { start: line, end: entry.line, kind: Some(FoldKind::Region) }, indent));
                    *entry = Open { indent: indent as isize, end_above: line, line };
                    continue;
                }
            } else if end.is_match(&content) {
                open.push(Open { indent: -2, end_above: line, line });
                continue;
            }
        }
        let indent_i = indent as isize;
        if open.last().is_some_and(|o| o.indent > indent_i) {
            while open.last().is_some_and(|o| o.indent > indent_i) {
                open.pop();
            }
            let end = open.last().expect("the end entry stays").end_above - 1;
            if end > line {
                found.push((FoldRange { start: line, end, kind: None }, indent));
            }
        }
        let top = open.last_mut().expect("the end entry stays");
        if top.indent == indent_i {
            top.end_above = line;
        } else {
            open.push(Open { indent: indent_i, end_above: line, line });
        }
    }
    found.reverse();
    keep_shallow(found, limit)
}

/// At most `limit` ranges, those of the smallest `level` first, then in
/// document order (VS Code's `RangesCollector`).
fn keep_shallow(found: Vec<(FoldRange, usize)>, limit: usize) -> Vec<FoldRange> {
    if found.len() <= limit {
        return found.into_iter().map(|(r, _)| r).collect();
    }
    let mut counts: Vec<usize> = Vec::new();
    for (_, level) in &found {
        if *level >= counts.len() {
            counts.resize(level + 1, 0);
        }
        counts[*level] += 1;
    }
    let mut entries = 0;
    let mut max_level = counts.len();
    for (level, n) in counts.iter().enumerate() {
        if *n > 0 && entries + n > limit {
            max_level = level;
            break;
        }
        entries += n;
    }
    found
        .into_iter()
        .filter(|(_, level)| {
            let keep = *level < max_level || (*level == max_level && entries < limit);
            if *level == max_level && keep {
                entries += 1;
            }
            keep
        })
        .map(|(r, _)| r)
        .collect()
}

/// Ranges from a provider as the model takes them: inside a text of
/// `lines` lines, each after its start, sorted, properly nested (a range
/// that crosses another, or starts on the line of one before it, is
/// dropped), no deeper than `MAX_DEPTH`, at most `limit` of them.
pub fn sanitize(mut ranges: Vec<FoldRange>, lines: usize, limit: usize) -> Vec<FoldRange> {
    ranges.truncate(MAX_PROVIDED);
    let last = lines.saturating_sub(1);
    ranges.retain(|r| r.start < last && r.end > r.start);
    for r in &mut ranges {
        r.end = r.end.min(last);
    }
    // Stable: the first range given wins a line, as VS Code's provider rank.
    ranges.sort_by_key(|r| r.start);
    let mut stack: Vec<usize> = Vec::new();
    let mut found: Vec<(FoldRange, usize)> = Vec::new();
    for r in ranges {
        while stack.last().is_some_and(|&end| r.start > end) {
            stack.pop();
        }
        if found.last().is_some_and(|(f, _)| f.start == r.start) {
            continue;
        }
        if stack.last().is_some_and(|&end| r.end > end) || stack.len() >= MAX_DEPTH {
            continue;
        }
        let depth = stack.len();
        stack.push(r.end);
        found.push((r, depth));
    }
    keep_shallow(found, limit)
}

/// A range of the model: where its header line ends and where its last
/// line ends, as chars, so that edits move it as they move the text.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Region {
    range: FoldRange,
    collapsed: bool,
    /// How deep it is nested: 0 at the top.
    depth: usize,
    /// The start of the header line: it keeps the range on its header,
    /// even when Enter is pressed at the header's end.
    anchor: usize,
    /// The end of the header line, where the ellipsis is: an edit there
    /// unfolds the range.
    head: usize,
    /// The end of the range's last line.
    tail: usize,
}

/// Where ranges come from.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Source {
    Indentation,
    /// A language server's, an extension's or a built-in provider's.
    Provided,
}

/// The folding state of one document.
#[derive(Clone, Debug)]
pub struct Folding {
    enabled: bool,
    /// `editor.foldingStrategy` is "indentation": providers are not used.
    indentation_only: bool,
    limit: usize,
    source: Source,
    regions: Vec<Region>,
    /// The lines folded ranges hide, sorted and apart.
    hidden: Vec<Range<usize>>,
    /// How often `refresh` read every line for indentation ranges.
    #[cfg(test)]
    scans: usize,
}

impl Default for Folding {
    fn default() -> Self {
        Self {
            enabled: true,
            indentation_only: false,
            limit: 5000,
            source: Source::Indentation,
            regions: Vec::new(),
            hidden: Vec::new(),
            #[cfg(test)]
            scans: 0,
        }
    }
}

/// Where a char index lands after an edit. A position inside the replaced
/// text goes to `inside`.
fn moved(pos: usize, edit: &AppliedEdit, inside: usize) -> usize {
    if pos < edit.start_char {
        pos
    } else if pos >= edit.old_end_char {
        pos - edit.old_end_char + edit.new_end_char
    } else {
        inside
    }
}

fn line_end(text: &Rope, line: usize) -> usize {
    let line = line.min(text.len_lines() - 1);
    text.line_to_char(line) + crate::columns::line_len(text.line(line))
}

impl Folding {
    /// Applies `editor.folding`, `editor.foldingStrategy` and
    /// `editor.foldingMaximumRegions`. Returns whether anything changed;
    /// the caller then calls `refresh`.
    pub fn configure(&mut self, enabled: bool, indentation_only: bool, limit: usize) -> bool {
        let changed = (enabled, indentation_only, limit) != (self.enabled, self.indentation_only, self.limit);
        self.enabled = enabled;
        self.indentation_only = indentation_only;
        self.limit = limit.max(1);
        if indentation_only {
            self.source = Source::Indentation;
        }
        changed
    }

    /// Whether ranges come from a provider rather than indentation.
    pub fn uses_provider(&self) -> bool {
        self.source == Source::Provided
    }

    /// Moves the ranges with edits. An edit at or around the end of a
    /// folded header line, where the ellipsis is, unfolds its range.
    /// Returns whether one was unfolded.
    pub fn edited(&mut self, edits: &[AppliedEdit]) -> bool {
        let mut unfolded = false;
        for edit in edits {
            for r in &mut self.regions {
                if r.collapsed && edit.start_char <= r.head && r.head <= edit.old_end_char {
                    r.collapsed = false;
                    unfolded = true;
                }
                r.anchor = moved(r.anchor, edit, edit.start_char);
                r.head = moved(r.head, edit, edit.start_char);
                r.tail = moved(r.tail, edit, edit.new_end_char);
            }
        }
        unfolded
    }

    /// After `edited` unfolded nothing: whether the ranges are still right
    /// for `after`, the text `edits` made of `before`, so that `refresh` is
    /// not needed. They are when no edit added or removed a line and each
    /// edited line folds as before (the same indentation, or blank, and the
    /// same markers), as when typing inside a line: indentation gives the
    /// same ranges then, and a provider's ranges stay on their lines. The
    /// headers on edited lines start at their line again, as `refresh` puts
    /// them. A large file then is not read line by line for each typed char.
    pub fn still_right(&mut self, before: &Rope, after: &Rope, edits: &[AppliedEdit], tab_width: usize, rules: &Rules) -> bool {
        if before.len_lines() != after.len_lines() {
            return false;
        }
        let markers = |line: RopeSlice| {
            rules.markers.as_ref().map(|(start, end)| {
                let content = line_text(line);
                (start.is_match(&content), end.is_match(&content))
            })
        };
        let folds_as_before = |line: usize| {
            let (old, new) = (before.line(line), after.line(line));
            indent_level(old, tab_width) == indent_level(new, tab_width) && markers(old) == markers(new)
        };
        let in_line = |e: &AppliedEdit| e.old_end_point.0 == e.start_point.0 && e.new_end_point.0 == e.start_point.0;
        if !edits.iter().all(|e| in_line(e) && folds_as_before(e.start_point.0)) {
            return false;
        }
        for line in edits.iter().map(|e| e.start_point.0) {
            let at = self.regions.partition_point(|r| r.range.start < line);
            for r in self.regions[at..].iter_mut().take_while(|r| r.range.start == line) {
                r.anchor = after.line_to_char(line);
            }
        }
        true
    }

    /// Computes the ranges again for the text as it is: from indentation,
    /// or from the provider's ranges as edits moved them. Folded ranges
    /// stay folded where a range still starts on their header line; one
    /// whose header no longer starts a range stays folded as it was (VS
    /// Code's recovered range).
    pub fn refresh(&mut self, text: &Rope, tab_width: usize, rules: &Rules) {
        let lines = text.len_lines();
        let to_range = |r: &Region| {
            let start = text.char_to_line(r.anchor.min(text.len_chars()));
            let end = text.char_to_line(r.tail.min(text.len_chars()));
            FoldRange { start, end, kind: r.range.kind }
        };
        let folded: Vec<FoldRange> = self.regions.iter().filter(|r| r.collapsed).map(to_range).filter(|r| r.end > r.start).collect();
        let ranges = if !self.enabled {
            Vec::new()
        } else if self.source == Source::Provided {
            sanitize(self.regions.iter().map(to_range).collect(), lines, self.limit)
        } else {
            #[cfg(test)]
            {
                self.scans += 1;
            }
            indentation_ranges(text, tab_width, rules, self.limit)
        };
        self.set_ranges(text, ranges, &folded);
    }

    /// Takes a provider's ranges; `None` goes back to indentation. Folded
    /// ranges stay folded as `refresh` keeps them.
    pub fn provide(&mut self, text: &Rope, tab_width: usize, rules: &Rules, ranges: Option<Vec<FoldRange>>) {
        let folded: Vec<FoldRange> = self.regions.iter().filter(|r| r.collapsed).map(|r| r.range.clone()).collect();
        match ranges {
            Some(ranges) if !self.indentation_only => {
                self.source = Source::Provided;
                let ranges = if self.enabled { sanitize(ranges, text.len_lines(), self.limit) } else { Vec::new() };
                self.set_ranges(text, ranges, &folded);
            }
            _ => {
                self.source = Source::Indentation;
                self.refresh(text, tab_width, rules);
            }
        }
    }

    /// Makes sorted, nested `ranges` the model's: a range on the header
    /// line of a range of `folded` is folded, and a folded range no range
    /// replaces is kept. Folded ranges win over ranges that cross them, as
    /// in VS Code's `sanitizeAndMerge`.
    fn set_ranges(&mut self, text: &Rope, ranges: Vec<FoldRange>, folded: &[FoldRange]) {
        let mut folded_starts: Vec<usize> = folded.iter().map(|f| f.start).collect();
        folded_starts.sort_unstable();
        let new_starts: Vec<usize> = ranges.iter().map(|r| r.start).collect();
        let mut entries: Vec<(FoldRange, bool)> =
            ranges.into_iter().map(|r| (r.clone(), folded_starts.binary_search(&r.start).is_ok())).collect();
        if self.enabled {
            let recovered = folded.iter().filter(|f| new_starts.binary_search(&f.start).is_err());
            entries.extend(recovered.map(|f| (f.clone(), true)));
        }
        entries.sort_by_key(|(r, collapsed)| (r.start, !collapsed));
        let mut keep = vec![true; entries.len()];
        let mut stack: Vec<usize> = Vec::new();
        // The folded ranges alone: the first of two that cross wins.
        for i in (0..entries.len()).filter(|&i| entries[i].1) {
            let r = &entries[i].0;
            while stack.last().is_some_and(|&j| r.start > entries[j].0.end) {
                stack.pop();
            }
            if stack.last().is_some_and(|&j| entries[j].0.start == r.start || r.end > entries[j].0.end) {
                keep[i] = false;
            } else {
                stack.push(i);
            }
        }
        // All of them: a range that crosses a folded one goes.
        stack.clear();
        for i in 0..entries.len() {
            if !keep[i] {
                continue;
            }
            let (r, collapsed) = &entries[i];
            while stack.last().is_some_and(|&j| r.start > entries[j].0.end) {
                stack.pop();
            }
            if *collapsed {
                while let Some(&j) = stack.last().filter(|&&j| !entries[j].1 && (entries[j].0.start == r.start || entries[j].0.end < r.end))
                {
                    keep[j] = false;
                    stack.pop();
                }
            } else if stack.last().is_some_and(|&j| entries[j].0.start == r.start || r.end > entries[j].0.end) {
                keep[i] = false;
                continue;
            }
            stack.push(i);
        }
        stack.clear();
        let mut regions: Vec<Region> = Vec::new();
        for (range, collapsed) in entries.into_iter().zip(keep).filter(|(_, k)| *k).map(|(e, _)| e) {
            while stack.last().is_some_and(|&end| range.start > end) {
                stack.pop();
            }
            let depth = stack.len();
            stack.push(range.end);
            let anchor = text.line_to_char(range.start.min(text.len_lines() - 1));
            let (head, tail) = (line_end(text, range.start), line_end(text, range.end));
            regions.push(Region { range, collapsed, depth, anchor, head, tail });
        }
        self.regions = regions;
        self.update_hidden();
    }

    fn update_hidden(&mut self) {
        let mut hidden: Vec<Range<usize>> = Vec::new();
        for r in self.regions.iter().filter(|r| r.collapsed) {
            let lines = r.range.start + 1..r.range.end + 1;
            match hidden.last_mut() {
                Some(last) if lines.start <= last.end => last.end = last.end.max(lines.end),
                _ => hidden.push(lines),
            }
        }
        self.hidden = hidden;
    }

    /// How often `refresh` read every line for indentation ranges.
    #[cfg(test)]
    pub(crate) fn scans(&self) -> usize {
        self.scans
    }

    /// Whether `refresh` would leave the ranges and folds as they are.
    #[cfg(test)]
    pub(crate) fn as_refreshed(&self, text: &Rope, tab_width: usize, rules: &Rules) -> bool {
        let mut fresh = self.clone();
        fresh.refresh(text, tab_width, rules);
        fresh.regions == self.regions && fresh.hidden == self.hidden
    }

    /// The lines folded ranges hide, sorted and apart.
    pub fn hidden(&self) -> &[Range<usize>] {
        &self.hidden
    }

    /// The ranges, sorted by header line.
    pub fn ranges(&self) -> impl Iterator<Item = (&FoldRange, bool)> {
        self.regions.iter().map(|r| (&r.range, r.collapsed))
    }

    /// The gutter mark of a line that starts a range.
    pub fn mark(&self, line: usize) -> Option<FoldMark> {
        let i = self.regions.binary_search_by_key(&line, |r| r.range.start).ok()?;
        Some(if self.regions[i].collapsed { FoldMark::Collapsed } else { FoldMark::Expanded })
    }

    /// The regions that contain `line` (header included), outermost first.
    fn containing(&self, line: usize) -> Vec<usize> {
        let upto = self.regions.partition_point(|r| r.range.start <= line);
        (0..upto).filter(|&i| self.regions[i].range.end >= line).collect()
    }

    /// The regions inside region `i`, not itself.
    fn inside(&self, i: usize) -> impl Iterator<Item = usize> + '_ {
        let end = self.regions[i].range.end;
        (i + 1..self.regions.len()).take_while(move |&j| self.regions[j].range.start <= end)
    }

    fn set(&mut self, indexes: impl IntoIterator<Item = usize>, collapsed: bool) -> bool {
        let mut changed = false;
        for i in indexes {
            if self.regions[i].collapsed != collapsed {
                self.regions[i].collapsed = collapsed;
                changed = true;
            }
        }
        if changed {
            self.update_hidden();
        }
        changed
    }

    /// `editor.fold`: at each line, the innermost range that is not
    /// folded, or the first unfolded one around a folded one.
    pub fn fold(&mut self, lines: &[usize]) -> bool {
        let found: Vec<usize> =
            lines.iter().filter_map(|&l| self.containing(l).into_iter().rev().find(|&i| !self.regions[i].collapsed)).collect();
        self.set(found, true)
    }

    /// `editor.unfold`: the innermost range at each line.
    pub fn unfold(&mut self, lines: &[usize]) -> bool {
        let found: Vec<usize> = lines.iter().filter_map(|&l| self.containing(l).last().copied()).collect();
        self.set(found, false)
    }

    /// `editor.toggleFold`: the innermost range at each line.
    pub fn toggle(&mut self, lines: &[usize]) -> bool {
        let mut changed = false;
        for &l in lines {
            if let Some(i) = self.containing(l).last().copied() {
                let collapsed = !self.regions[i].collapsed;
                changed |= self.set([i], collapsed);
            }
        }
        changed
    }

    /// `editor.foldRecursively` and `editor.unfoldRecursively`: the
    /// innermost range at each line and every range inside it.
    pub fn set_recursively(&mut self, lines: &[usize], collapsed: bool) -> bool {
        let mut found = Vec::new();
        for &l in lines {
            if let Some(i) = self.containing(l).last().copied() {
                found.push(i);
                found.extend(self.inside(i));
            }
        }
        self.set(found, collapsed)
    }

    /// `editor.foldAll` and `editor.unfoldAll`.
    pub fn set_all(&mut self, collapsed: bool) -> bool {
        self.set(0..self.regions.len(), collapsed)
    }

    /// `editor.foldLevelN`: folds the ranges at nesting level `level` (1 is
    /// the top) that hold none of `lines`.
    pub fn fold_level(&mut self, level: usize, lines: &[usize]) -> bool {
        let found: Vec<usize> = (0..self.regions.len())
            .filter(|&i| {
                let r = &self.regions[i];
                r.depth + 1 == level && !lines.iter().any(|&l| r.range.start <= l && l <= r.range.end)
            })
            .collect();
        self.set(found, true)
    }

    /// Folds or unfolds the ranges `matches` picks, by kind and header line.
    pub fn set_matching(&mut self, collapsed: bool, matches: impl Fn(&FoldRange) -> bool) -> bool {
        let found: Vec<usize> = (0..self.regions.len()).filter(|&i| matches(&self.regions[i].range)).collect();
        self.set(found, collapsed)
    }

    /// Unfolds every range that hides `line`.
    pub fn reveal(&mut self, line: usize) -> bool {
        let found: Vec<usize> = self.containing(line).into_iter().filter(|&i| line > self.regions[i].range.start).collect();
        self.set(found, false)
    }
}

/// The hidden range of `hidden` that `line` is in.
pub fn hidden_at(hidden: &[Range<usize>], line: usize) -> Option<Range<usize>> {
    let i = hidden.partition_point(|h| h.end <= line);
    hidden.get(i).filter(|h| h.start <= line).cloned()
}

/// The line `delta` shown lines away from shown line `line`, skipping
/// hidden ones; it stops at the first and the last shown line. `None`
/// when it cannot move at all.
pub fn step(hidden: &[Range<usize>], line: usize, delta: isize, line_count: usize) -> Option<usize> {
    let last = line_count.saturating_sub(1);
    let mut at = line;
    let mut moved = false;
    for _ in 0..delta.unsigned_abs() {
        let next = if delta > 0 {
            if at >= last {
                break;
            }
            let next = at + 1;
            match hidden_at(hidden, next) {
                Some(h) if h.end > last => break,
                Some(h) => h.end,
                None => next,
            }
        } else {
            if at == 0 {
                break;
            }
            let prev = at - 1;
            match hidden_at(hidden, prev) {
                Some(h) => h.start - 1,
                None => prev,
            }
        };
        at = next;
        moved = true;
    }
    moved.then_some(at)
}

/// A shown line for `line`: itself, or the header of the range hiding it.
pub fn shown(hidden: &[Range<usize>], line: usize) -> usize {
    hidden_at(hidden, line).map_or(line, |h| h.start - 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hid(f: &Folding) -> Vec<(usize, usize)> {
        f.hidden().iter().map(|h| (h.start, h.end)).collect()
    }

    fn r(start: usize, end: usize) -> FoldRange {
        FoldRange { start, end, kind: None }
    }

    fn pairs(ranges: &[FoldRange]) -> Vec<(usize, usize)> {
        ranges.iter().map(|r| (r.start, r.end)).collect()
    }

    fn indent(text: &str, id: Option<&str>) -> Vec<(usize, usize)> {
        pairs(&indentation_ranges(&Rope::from_str(text), 4, &rules(id), 5000))
    }

    #[test]
    fn deeper_lines_after_a_line_fold_into_it_and_blank_lines_go_inside() {
        let text = "fn a() {\n    x\n\n    if y {\n        z\n    }\n}\nfn b() {}\n";
        assert_eq!(indent(text, None), [(0, 5), (3, 4)]);
    }

    #[test]
    fn off_side_blocks_leave_their_last_blank_lines_out() {
        let text = "def a():\n    x\n\ndef b():\n    y\n";
        assert_eq!(indent(text, Some("python")), [(0, 1), (3, 4)]);
        // Elsewhere the blank lines, the last one too, go inside.
        assert_eq!(indent(text, None), [(0, 2), (3, 5)]);
    }

    #[test]
    fn tabs_indent_to_the_next_stop() {
        assert_eq!(indent("a\n\tb\n  \tc\nd\n", None), [(0, 2)]);
    }

    #[test]
    fn marker_regions_fold_through_their_end_line() {
        let text = "// #region one\nlet a = 1;\n// #endregion\nlet b = 2;\n";
        let got = indentation_ranges(&Rope::from_str(text), 4, &rules(Some("typescript")), 5000);
        assert_eq!(pairs(&got), [(0, 2)]);
        assert_eq!(got[0].kind, Some(FoldKind::Region));
        assert_eq!(indent("# region\nx = 1\n# endregion\n", Some("python")), [(0, 2)]);
        assert_eq!(indent("<!-- #region -->\ntext\n<!-- #endregion -->\n", Some("markdown")), [(0, 2)]);
        // Without markers for the language, a comment is a line.
        assert_eq!(indent(text, None), Vec::<(usize, usize)>::new());
    }

    #[test]
    fn a_start_marker_without_an_end_is_a_line() {
        assert_eq!(indent("fn a() {\n    // #region\n    x\n}\n", Some("rust")), [(0, 2)]);
    }

    #[test]
    fn the_limit_keeps_the_least_indented_ranges() {
        let text = "a\n  b\n    c\nd\n  e\n    f";
        assert_eq!(indent(text, None), [(0, 2), (1, 2), (3, 5), (4, 5)]);
        let got = indentation_ranges(&Rope::from_str(text), 4, &Rules::default(), 3);
        assert_eq!(pairs(&got), [(0, 2), (1, 2), (3, 5)]);
        let got = indentation_ranges(&Rope::from_str(text), 4, &Rules::default(), 1);
        assert_eq!(pairs(&got), [(0, 2)]);
    }

    #[test]
    fn indentation_is_linear_on_a_large_file() {
        let block = "fn f() {\n    let x = 1;\n    if x {\n        y();\n    }\n}\n";
        let text = Rope::from_str(&block.repeat(20_000));
        let started = std::time::Instant::now();
        let got = indentation_ranges(&text, 4, &rules(Some("rust")), 5000);
        assert_eq!(got.len(), 5000);
        assert!(got.iter().all(|r| r.end - r.start == 4), "top-level ranges are kept first");
        assert!(started.elapsed() < std::time::Duration::from_secs(5), "{:?}", started.elapsed());
    }

    #[test]
    fn provided_ranges_are_clamped_sorted_and_nested() {
        let got = sanitize(vec![r(5, 9), r(0, 3), r(2, 2), r(4, 1), r(1, 2), r(2, 6), r(0, 1), r(8, 10), r(10, 99)], 12, 100);
        // (2, 2) and (4, 1) are inverted, (2, 6) and (8, 10) cross a range
        // before them, (0, 1) starts on a line taken, (10, 99) ends at the
        // last line.
        assert_eq!(pairs(&got), [(0, 3), (1, 2), (5, 9), (10, 11)]);
        let deep: Vec<FoldRange> = (0..200).map(|i| r(i, 400 - i)).collect();
        assert_eq!(sanitize(deep, 1000, 5000).len(), MAX_DEPTH);
    }

    fn model(text: &str) -> (Rope, Folding) {
        let rope = Rope::from_str(text);
        let mut f = Folding::default();
        f.refresh(&rope, 4, &Rules::default());
        (rope, f)
    }

    const NESTED: &str = "a {\n  b {\n    c\n  }\n  d\n}\ne\n";

    #[test]
    fn fold_takes_the_innermost_range_then_its_parent() {
        let (_, mut f) = model(NESTED);
        assert_eq!(f.ranges().map(|(r, _)| (r.start, r.end)).collect::<Vec<_>>(), [(0, 4), (1, 2)]);
        assert!(f.fold(&[2]));
        assert_eq!(hid(&f), [(2, 3)]);
        assert_eq!((f.mark(1), f.mark(0)), (Some(FoldMark::Collapsed), Some(FoldMark::Expanded)));
        assert!(f.fold(&[1]));
        assert_eq!(hid(&f), [(1, 5)]);
        assert!(f.unfold(&[0]));
        assert_eq!(hid(&f), [(2, 3)], "the inner range stays folded");
        assert!(f.toggle(&[1]));
        assert!(f.hidden().is_empty());
    }

    #[test]
    fn recursive_all_and_level_folds() {
        let (_, mut f) = model(NESTED);
        f.set_recursively(&[0], true);
        assert_eq!(f.ranges().filter(|(_, c)| *c).count(), 2);
        f.set_all(false);
        assert!(f.hidden().is_empty());
        f.set_all(true);
        assert_eq!(hid(&f), [(1, 5)]);
        f.set_all(false);
        f.fold_level(2, &[]);
        assert_eq!(hid(&f), [(2, 3)]);
        f.set_all(false);
        assert!(!f.fold_level(1, &[3]), "the level 1 range holds the cursor");
    }

    #[test]
    fn reveal_unfolds_what_hides_a_line() {
        let (_, mut f) = model(NESTED);
        f.set_all(true);
        assert!(f.reveal(2));
        assert!(f.hidden().is_empty());
        assert!(!f.reveal(0), "a header is not hidden");
    }

    fn edit(rope: &mut Rope, start: usize, end: usize, text: &str) -> AppliedEdit {
        rope.remove(start..end);
        rope.insert(start, text);
        AppliedEdit {
            start_byte: 0,
            old_end_byte: 0,
            new_end_byte: 0,
            start_point: (0, 0),
            old_end_point: (0, 0),
            new_end_point: (0, 0),
            start_char: start,
            old_end_char: end,
            new_end_char: start + text.chars().count(),
        }
    }

    #[test]
    fn folds_move_with_edits_and_stay_folded() {
        let (mut rope, mut f) = model(NESTED);
        f.fold(&[1]);
        // A line above the range.
        let e = edit(&mut rope, 0, 0, "x\n");
        f.edited(&[e]);
        f.refresh(&rope, 4, &Rules::default());
        assert_eq!(hid(&f), [(3, 4)]);
        // Inside the hidden lines: still folded, with the new end.
        let at = rope.line_to_char(3);
        let e = edit(&mut rope, at, at, "    c2\n");
        f.edited(&[e]);
        f.refresh(&rope, 4, &Rules::default());
        assert_eq!(hid(&f), [(3, 5)]);
    }

    #[test]
    fn an_edit_at_the_end_of_a_folded_header_unfolds_it() {
        let (mut rope, mut f) = model(NESTED);
        f.fold(&[1]);
        let end = line_end(&rope, 1);
        let e = edit(&mut rope, end, end, " x");
        f.edited(&[e]);
        f.refresh(&rope, 4, &Rules::default());
        assert!(f.hidden().is_empty());
    }

    #[test]
    fn a_folded_range_whose_header_starts_none_now_is_kept() {
        let (mut rope, mut f) = model(NESTED);
        f.fold(&[1]);
        // `  c` loses its indent: `  b {` starts no indentation range now.
        let at = rope.line_to_char(2);
        let e = edit(&mut rope, at, at + 4, "");
        f.edited(&[e]);
        f.refresh(&rope, 4, &Rules::default());
        assert_eq!(hid(&f), [(2, 3)]);
    }

    #[test]
    fn provided_ranges_take_over_and_keep_folds() {
        let (rope, mut f) = model(NESTED);
        f.fold(&[1]);
        f.provide(&rope, 4, &Rules::default(), Some(vec![r(1, 3), r(0, 5)]));
        assert!(f.uses_provider());
        assert_eq!(hid(&f), [(2, 4)]);
        f.provide(&rope, 4, &Rules::default(), None);
        assert!(!f.uses_provider());
        assert_eq!(hid(&f), [(2, 3)]);
        f.configure(false, false, 5000);
        f.refresh(&rope, 4, &Rules::default());
        assert_eq!((f.ranges().count(), f.hidden().len()), (0, 0));
    }

    #[test]
    fn steps_skip_hidden_lines() {
        let hidden = [2..4, 6..7];
        assert_eq!(step(&hidden, 1, 1, 10), Some(4));
        assert_eq!(step(&hidden, 4, -1, 10), Some(1));
        assert_eq!(step(&hidden, 1, 3, 10), Some(7));
        assert_eq!(step(&hidden, 9, 1, 10), None);
        assert_eq!(step(&hidden, 0, -1, 10), None);
        let rest = vec![1..2, 5..10];
        assert_eq!(step(&rest, 4, 1, 10), None, "the rest is hidden");
        assert_eq!(shown(&hidden, 3), 1);
        assert_eq!(shown(&hidden, 5), 5);
    }
}
