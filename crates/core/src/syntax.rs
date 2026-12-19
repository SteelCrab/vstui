//! Syntax highlighting with tree-sitter.
//!
//! The tree is updated incrementally from the edits the buffer reports.
//! Highlights are computed only for the lines that are on screen.

use std::ops::Range;
use std::path::Path;

use ropey::Rope;
use tree_sitter::{InputEdit, Language, Node, Parser, Point, Query, QueryCursor, StreamingIterator, Tree};

use crate::buffer::AppliedEdit;
use crate::view::StyleRange;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lang {
    Rust,
    TypeScript,
    Tsx,
    JavaScript,
    Json,
}

impl Lang {
    pub fn from_path(path: &Path) -> Option<Self> {
        match path.extension()?.to_str()? {
            "rs" => Some(Lang::Rust),
            "ts" | "mts" | "cts" => Some(Lang::TypeScript),
            "tsx" => Some(Lang::Tsx),
            "js" | "mjs" | "cjs" | "jsx" => Some(Lang::JavaScript),
            "json" => Some(Lang::Json),
            _ => None,
        }
    }

    /// The language of a VS Code language id, such as `rust`.
    pub fn from_name(id: &str) -> Option<Self> {
        match id {
            "rust" => Some(Lang::Rust),
            "typescript" => Some(Lang::TypeScript),
            "typescriptreact" | "tsx" => Some(Lang::Tsx),
            "javascript" | "javascriptreact" => Some(Lang::JavaScript),
            "json" | "jsonc" => Some(Lang::Json),
            _ => None,
        }
    }

    fn grammar(self) -> (Language, String) {
        let js = tree_sitter_javascript::HIGHLIGHT_QUERY;
        match self {
            Lang::Rust => (tree_sitter_rust::LANGUAGE.into(), tree_sitter_rust::HIGHLIGHTS_QUERY.into()),
            // TypeScript rules come first: for one node the first pattern wins.
            Lang::TypeScript => {
                (tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(), format!("{}\n{js}", tree_sitter_typescript::HIGHLIGHTS_QUERY))
            }
            Lang::Tsx => (tree_sitter_typescript::LANGUAGE_TSX.into(), format!("{}\n{js}", tree_sitter_typescript::HIGHLIGHTS_QUERY)),
            Lang::JavaScript => (tree_sitter_javascript::LANGUAGE.into(), js.into()),
            Lang::Json => (tree_sitter_json::LANGUAGE.into(), tree_sitter_json::HIGHLIGHTS_QUERY.into()),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Lang::Rust => "rust",
            Lang::TypeScript => "typescript",
            Lang::Tsx => "tsx",
            Lang::JavaScript => "javascript",
            Lang::Json => "json",
        }
    }
}

/// Style names the UI themes. A capture such as `function.method.call`
/// maps to the longest name here that prefixes it.
const STYLES: &[&str] = &[
    "attribute",
    "comment",
    "constant",
    "constant.builtin",
    "constructor",
    "escape",
    "function",
    "function.builtin",
    "function.macro",
    "function.method",
    "keyword",
    "label",
    "module",
    "number",
    "operator",
    "property",
    "punctuation",
    "punctuation.bracket",
    "punctuation.delimiter",
    "punctuation.special",
    "string",
    "string.special",
    "tag",
    "type",
    "type.builtin",
    "variable",
    "variable.builtin",
    "variable.parameter",
];

fn style_for_capture(name: &str) -> Option<&'static str> {
    STYLES
        .iter()
        .filter(|s| name == **s || name.strip_prefix(**s).is_some_and(|rest| rest.starts_with('.')))
        .max_by_key(|s| s.len())
        .copied()
}

pub struct Syntax {
    parser: Parser,
    tree: Option<Tree>,
    query: Query,
    /// Style of each capture index in `query`.
    styles: Vec<Option<&'static str>>,
}

impl Syntax {
    pub fn new(lang: Lang, text: &Rope) -> Self {
        let (language, source) = lang.grammar();
        let mut parser = Parser::new();
        parser.set_language(&language).expect("bundled grammar matches tree-sitter version");
        let query = Query::new(&language, &source).expect("bundled highlight query is valid");
        let styles = query.capture_names().iter().map(|n| style_for_capture(n)).collect();
        let tree = parse(&mut parser, text, None);
        Self { parser, tree, query, styles }
    }

    /// Updates the tree after the buffer changed. `edits` must be in the
    /// order they were applied.
    pub fn apply(&mut self, edits: &[AppliedEdit], text: &Rope) {
        if edits.is_empty() {
            return;
        }
        if let Some(tree) = &mut self.tree {
            for e in edits {
                tree.edit(&InputEdit {
                    start_byte: e.start_byte,
                    old_end_byte: e.old_end_byte,
                    new_end_byte: e.new_end_byte,
                    start_position: point(e.start_point),
                    old_end_position: point(e.old_end_point),
                    new_end_position: point(e.new_end_point),
                });
            }
        }
        self.tree = parse(&mut self.parser, text, self.tree.as_ref());
    }

    /// The char ranges of the named nodes around a char range, from the
    /// smallest out; none without a tree.
    pub fn nodes_around(&self, text: &Rope, range: Range<usize>) -> Vec<Range<usize>> {
        let Some(tree) = &self.tree else { return Vec::new() };
        let (start, end) = (text.char_to_byte(range.start), text.char_to_byte(range.end));
        let mut out = Vec::new();
        let mut node = tree.root_node().named_descendant_for_byte_range(start, end);
        while let Some(n) = node {
            out.push(text.byte_to_char(n.start_byte())..text.byte_to_char(n.end_byte()));
            node = n.parent();
        }
        out
    }

    /// Style ranges for each line in `lines`.
    pub fn highlight(&self, text: &Rope, lines: Range<usize>) -> Vec<Vec<StyleRange>> {
        let lines = lines.start.min(text.len_lines())..lines.end.min(text.len_lines());
        // For every char on the visible lines: (style, byte length of the node that set it).
        let mut paint: Vec<Vec<Option<(&'static str, usize)>>> =
            lines.clone().map(|l| vec![None; text.line(l).len_chars()]).collect();
        let Some(tree) = &self.tree else {
            return paint.iter().map(|_| Vec::new()).collect();
        };

        let start_byte = text.line_to_byte(lines.start);
        let end_byte = text.line_to_byte(lines.end);
        let mut cursor = QueryCursor::new();
        cursor.set_byte_range(start_byte..end_byte);
        let provider = |node: Node| text.byte_slice(node.byte_range()).chunks().map(str::as_bytes);
        let mut captures = cursor.captures(&self.query, tree.root_node(), provider);

        let mut last_node = None;
        while let Some((m, i)) = captures.next() {
            let cap = m.captures()[*i];
            // For one node only the first matching pattern counts.
            if last_node == Some(cap.node.id()) {
                continue;
            }
            last_node = Some(cap.node.id());
            let Some(style) = self.styles[cap.index as usize] else {
                continue;
            };
            let size = cap.node.byte_range().len();
            let (from, to) = (cap.node.start_byte().max(start_byte), cap.node.end_byte().min(end_byte));
            if from >= to {
                continue;
            }
            let (first, last) = (text.byte_to_char(from), text.byte_to_char(to));
            for line in text.char_to_line(first)..=text.char_to_line(last - 1) {
                let line_start = text.line_to_char(line);
                let row = &mut paint[line - lines.start];
                let a = first.max(line_start) - line_start;
                let b = (last - line_start).min(row.len());
                for cell in &mut row[a..b] {
                    // Smaller (inner) nodes win over the nodes around them.
                    if cell.is_none_or(|(_, old)| size <= old) {
                        *cell = Some((style, size));
                    }
                }
            }
        }

        paint.iter().map(|row| runs(row)).collect()
    }
}

/// Joins equal neighbouring styles into ranges.
fn runs(row: &[Option<(&'static str, usize)>]) -> Vec<StyleRange> {
    let mut out: Vec<StyleRange> = Vec::new();
    for (i, cell) in row.iter().enumerate() {
        let Some((style, _)) = cell else { continue };
        match out.last_mut() {
            Some(r) if r.end == i && r.style == *style => r.end = i + 1,
            _ => out.push(StyleRange { start: i, end: i + 1, style }),
        }
    }
    out
}

fn point((row, column): (usize, usize)) -> Point {
    Point { row, column }
}

fn parse(parser: &mut Parser, text: &Rope, old: Option<&Tree>) -> Option<Tree> {
    parser.parse_with_options(
        &mut |byte: usize, _: Point| -> &[u8] {
            if byte >= text.len_bytes() {
                return &[];
            }
            let (chunk, chunk_start, _, _) = text.chunk_at_byte(byte);
            &chunk.as_bytes()[byte - chunk_start..]
        },
        old,
        None,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::buffer::Buffer;

    fn styles_of(lang: Lang, src: &str, line: usize) -> Vec<(String, &'static str)> {
        let b = Buffer::new(src);
        let s = Syntax::new(lang, b.text());
        words(&b, &s, line)
    }

    /// The styled text pieces of one line, as (text, style).
    fn words(b: &Buffer, s: &Syntax, line: usize) -> Vec<(String, &'static str)> {
        let ranges = s.highlight(b.text(), line..line + 1).remove(0);
        let text: Vec<char> = b.text().line(line).chars().collect();
        ranges.iter().map(|r| (text[r.start..r.end].iter().collect(), r.style)).collect()
    }

    fn has(pieces: &[(String, &'static str)], text: &str, style: &str) -> bool {
        pieces.iter().any(|(t, s)| t == text && *s == style)
    }

    #[test]
    fn language_comes_from_file_extension() {
        assert_eq!(Lang::from_path(Path::new("src/a.rs")), Some(Lang::Rust));
        assert_eq!(Lang::from_path(Path::new("a.ts")), Some(Lang::TypeScript));
        assert_eq!(Lang::from_path(Path::new("a.tsx")), Some(Lang::Tsx));
        assert_eq!(Lang::from_path(Path::new("a.mjs")), Some(Lang::JavaScript));
        assert_eq!(Lang::from_path(Path::new("package.json")), Some(Lang::Json));
        assert_eq!(Lang::from_path(Path::new("notes.txt")), None);
    }

    #[test]
    fn rust_keyword_and_function_name() {
        let p = styles_of(Lang::Rust, "fn main() {}", 0);
        assert!(has(&p, "fn", "keyword"), "{p:?}");
        assert!(has(&p, "main", "function"), "{p:?}");
    }

    #[test]
    fn typescript_uses_javascript_rules_too() {
        let p = styles_of(Lang::TypeScript, "const x: number = \"a\"", 0);
        assert!(has(&p, "const", "keyword"), "{p:?}");
        assert!(has(&p, "number", "type.builtin"), "{p:?}");
        assert!(has(&p, "\"a\"", "string"), "{p:?}");
    }

    #[test]
    fn block_comment_styles_every_line_it_covers() {
        let b = Buffer::new("/* a\nb */\nfn x() {}");
        let s = Syntax::new(Lang::Rust, b.text());
        assert_eq!(words(&b, &s, 1), vec![("b */".to_string(), "comment")]);
    }

    #[test]
    fn returns_one_entry_per_requested_line() {
        let b = Buffer::new("fn a() {}\nfn b() {}\nfn c() {}");
        let s = Syntax::new(Lang::Rust, b.text());
        assert_eq!(s.highlight(b.text(), 1..3).len(), 2);
    }

    #[test]
    fn inner_node_style_wins_over_outer() {
        let p = styles_of(Lang::Rust, r#"let s = "a\nb";"#, 0);
        assert!(has(&p, "\\n", "escape"), "{p:?}");
    }

    #[test]
    fn incremental_edit_updates_highlights() {
        let mut b = Buffer::new("fn main() {}");
        let mut s = Syntax::new(Lang::Rust, b.text());
        b.insert("pub ");
        s.apply(&b.take_edits(), b.text());
        let p = words(&b, &s, 0);
        assert!(has(&p, "pub", "keyword"), "{p:?}");
        assert!(has(&p, "main", "function"), "{p:?}");
    }
}
