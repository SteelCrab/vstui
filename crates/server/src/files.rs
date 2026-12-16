//! The workspace's file list for quick open, ranked by fuzzy match.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use ignore::WalkBuilder;
use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};
use unicode_normalization::UnicodeNormalization;
use vstui_protocol::{FileMatch, FilesSearchResult};

use crate::globs::PathFilter;

/// A walk stops here, so opening a huge folder such as `~` stays usable.
const MAX_FILES: usize = 200_000;

pub struct FileIndex {
    root: PathBuf,
    /// Relative paths, sorted. Walked on first use.
    files: Option<Vec<String>>,
    /// Files changed since the walk; see [`FileIndex::invalidate`].
    stale: bool,
    /// Paths `files.exclude` hides; the walk does not go into them.
    exclude: Arc<PathFilter>,
    matcher: Matcher,
}

impl FileIndex {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            files: None,
            stale: false,
            exclude: Arc::new(PathFilter::default()),
            matcher: Matcher::new(Config::DEFAULT.match_paths()),
        }
    }

    /// Hides what `exclude` matches from the next walk on.
    pub fn set_exclude(&mut self, exclude: Arc<PathFilter>) {
        self.exclude = exclude;
        self.files = None;
    }

    pub fn set_root(&mut self, root: PathBuf) {
        self.root = root;
        self.files = None;
    }

    /// Marks the list old. The next search with an empty query, which quick
    /// open sends when it opens, walks the folder again. Typing does not:
    /// during a build, files change all the time.
    pub fn invalidate(&mut self) {
        self.stale = true;
    }

    /// The file list, sorted, walked again when it is missing or old.
    pub fn files(&mut self) -> &[String] {
        if self.stale {
            self.files = None;
            self.stale = false;
        }
        self.files.get_or_insert_with(|| walk(&self.root, &self.exclude))
    }

    pub fn search(&mut self, query: &str, limit: usize) -> FilesSearchResult {
        if self.stale && query.trim().is_empty() {
            self.files = None;
            self.stale = false;
        }
        let files = self.files.get_or_insert_with(|| walk(&self.root, &self.exclude));
        if query.trim().is_empty() {
            let items = files.iter().take(limit).map(|path| FileMatch { path: path.clone(), indices: Vec::new() }).collect();
            return FilesSearchResult { items, total: files.len() as u32 };
        }
        let pattern = Pattern::parse(query, CaseMatching::Smart, Normalization::Smart);
        let mut chars = Vec::new();
        let mut scored: Vec<(u32, &String)> = files
            .iter()
            .filter_map(|path| pattern.score(haystack(path, &mut chars), &mut self.matcher).map(|score| (score, path)))
            .collect();
        scored.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.len().cmp(&b.1.len())).then(a.1.cmp(b.1)));
        let total = scored.len() as u32;
        let items = scored
            .into_iter()
            .take(limit)
            .map(|(_, path)| {
                let mut indices = Vec::new();
                pattern.indices(haystack(path, &mut chars), &mut self.matcher, &mut indices);
                indices.sort_unstable();
                indices.dedup();
                FileMatch { path: path.clone(), indices }
            })
            .collect();
        FilesSearchResult { items, total }
    }
}

/// The text a query matches: `path` composed (NFC), one entry per char.
/// macOS often stores names decomposed (NFD), and a typed query is NFC.
/// `Utf32Str::new` is not used: it keeps one char per grapheme, which drops
/// decomposed jamo and makes indices count graphemes, not chars.
fn haystack<'a>(path: &'a str, chars: &'a mut Vec<char>) -> Utf32Str<'a> {
    if path.is_ascii() {
        return Utf32Str::Ascii(path.as_bytes());
    }
    chars.clear();
    chars.extend(path.nfc());
    Utf32Str::Unicode(chars)
}

/// Files under `root` that `.gitignore` and similar files, and `exclude`,
/// do not hide. Dotfiles are listed; the `.git` folder is not.
fn walk(root: &Path, exclude: &Arc<PathFilter>) -> Vec<String> {
    let exclude = Arc::clone(exclude);
    let base = root.to_path_buf();
    let mut files: Vec<String> = WalkBuilder::new(root)
        .hidden(false)
        .require_git(false)
        .filter_entry(move |e| {
            e.file_name() != ".git"
                && e.path().strip_prefix(&base).map_or(true, |rel| exclude.allows(&rel.to_string_lossy().replace('\\', "/")))
        })
        .build()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_some_and(|t| t.is_file()))
        .filter_map(|e| e.path().strip_prefix(root).ok().map(|p| p.to_string_lossy().replace('\\', "/")))
        .take(MAX_FILES)
        .collect();
    files.sort();
    files
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn tree(files: &[&str]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for f in files {
            let path = dir.path().join(f);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "").unwrap();
        }
        dir
    }

    fn paths(result: &FilesSearchResult) -> Vec<&str> {
        result.items.iter().map(|m| m.path.as_str()).collect()
    }

    fn index(dir: &Path) -> FileIndex {
        FileIndex::new(dir.to_path_buf())
    }

    #[test]
    fn honors_gitignore_and_hides_git() {
        let dir = tree(&["target/x.rs", "a.log", "src/main.rs", ".env", ".git/config"]);
        std::fs::write(dir.path().join(".gitignore"), "target/\n*.log\n").unwrap();
        let result = index(dir.path()).search("", 50);
        assert_eq!(paths(&result), [".env", ".gitignore", "src/main.rs"]);
        assert_eq!(result.total, 3);
    }

    #[test]
    fn ranks_closer_match_first() {
        let dir = tree(&["a/blib/x.txt", "src/lib.rs"]);
        let result = index(dir.path()).search("lib", 50);
        assert_eq!(paths(&result), ["src/lib.rs", "a/blib/x.txt"]);
    }

    #[test]
    fn leaves_out_files_that_do_not_match() {
        let dir = tree(&["src/lib.rs", "README.md"]);
        let result = index(dir.path()).search("lib", 50);
        assert_eq!(paths(&result), ["src/lib.rs"]);
        assert_eq!(result.total, 1);
    }

    #[test]
    fn reports_match_indices() {
        let dir = tree(&["src/lib.rs"]);
        let result = index(dir.path()).search("lib", 50);
        assert_eq!(result.items[0].indices, [4, 5, 6]);
    }

    #[test]
    fn empty_query_lists_files_up_to_the_limit() {
        let dir = tree(&["a", "b", "c"]);
        let result = index(dir.path()).search("", 2);
        assert_eq!(paths(&result), ["a", "b"]);
        assert_eq!(result.total, 3);
    }

    #[test]
    fn korean_file_names() {
        let dir = tree(&["문서/한글.txt"]);
        let result = index(dir.path()).search("한글", 50);
        assert_eq!(paths(&result), ["문서/한글.txt"]);
        assert_eq!(result.items[0].indices, [3, 4]);
    }

    #[test]
    fn decomposed_korean_file_names() {
        use unicode_normalization::UnicodeNormalization;
        // macOS often stores Korean names decomposed (NFD).
        let nfd: String = "문서/한글.txt".nfd().collect();
        let dir = tree(&[nfd.as_str()]);
        let mut files = index(dir.path());
        let result = files.search("한글", 50);
        assert_eq!(paths(&result), [nfd.as_str()], "the path stays as the disk has it");
        assert_eq!(result.items[0].indices, [3, 4], "indices count chars of the NFC form");
        assert_eq!(files.search("txt", 50).items[0].indices, [6, 7, 8]);
    }

    #[test]
    fn invalidate_picks_up_new_files() {
        let dir = tree(&["a.txt"]);
        let mut files = index(dir.path());
        assert_eq!(files.search("", 50).total, 1);
        std::fs::write(dir.path().join("b.txt"), "").unwrap();
        assert_eq!(files.search("", 50).total, 1, "the list is cached");
        files.invalidate();
        assert_eq!(files.search("", 50).total, 2);
    }

    #[test]
    fn files_walks_again_once_invalidated() {
        let dir = tree(&["a.txt"]);
        let mut files = index(dir.path());
        assert_eq!(files.files(), ["a.txt"]);
        std::fs::write(dir.path().join("b.txt"), "").unwrap();
        files.invalidate();
        assert_eq!(files.files(), ["a.txt", "b.txt"]);
    }
}
