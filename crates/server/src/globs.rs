//! Include and exclude filters for workspace search, from comma-separated globs.

use globset::{GlobBuilder, GlobSet, GlobSetBuilder};
use unicode_normalization::UnicodeNormalization;

/// Which workspace files a search looks at.
#[derive(Default)]
pub struct PathFilter {
    /// `None` means every file.
    include: Option<GlobSet>,
    exclude: Option<GlobSet>,
}

impl PathFilter {
    /// A pattern without `/` matches a name at any depth (`*.rs`, `target`);
    /// one with `/`, or starting with `./`, matches from the root
    /// (`src/**/*.ts`). A pattern also matches everything inside a folder it
    /// matches. `*` does not cross `/`. The error is one line.
    pub fn new(include: &str, exclude: &str) -> Result<Self, String> {
        Ok(Self { include: glob_set(include.split(','))?, exclude: glob_set(exclude.split(','))? })
    }

    /// A filter that leaves out what any of `patterns` matches; the
    /// patterns work as in [`PathFilter::new`] and may hold commas.
    pub fn excluding(patterns: &[String]) -> Result<Self, String> {
        Ok(Self { include: None, exclude: glob_set(patterns.iter().map(String::as_str))? })
    }

    /// Whether to search `rel`, a path relative to the root with `/`
    /// between parts. Exclude wins over include. Paths and patterns compare
    /// composed (NFC): macOS stores names such as Korean ones decomposed.
    pub fn allows(&self, rel: &str) -> bool {
        if self.include.is_none() && self.exclude.is_none() {
            return true;
        }
        let rel: String = rel.nfc().collect();
        self.include.as_ref().is_none_or(|set| set.is_match(&rel)) && !self.exclude.as_ref().is_some_and(|set| set.is_match(&rel))
    }
}

/// The globs of `patterns`; `None` when there are none.
fn glob_set<'a>(patterns: impl Iterator<Item = &'a str>) -> Result<Option<GlobSet>, String> {
    let mut builder = GlobSetBuilder::new();
    let mut any = false;
    for pattern in patterns.map(|p| p.nfc().collect::<String>()) {
        let pattern = pattern.trim();
        if pattern.is_empty() {
            continue;
        }
        let rooted = pattern.starts_with('/') || pattern.starts_with("./") || pattern.trim_end_matches('/').contains('/');
        let pattern = pattern.trim_start_matches("./").trim_start_matches('/').trim_end_matches('/');
        if pattern.is_empty() {
            continue;
        }
        let base = if rooted { pattern.to_string() } else { format!("**/{pattern}") };
        for glob in [format!("{base}/**"), base] {
            builder.add(GlobBuilder::new(&glob).literal_separator(true).build().map_err(|e| e.to_string())?);
        }
        any = true;
    }
    if !any {
        return Ok(None);
    }
    builder.build().map(Some).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn filter(include: &str, exclude: &str) -> PathFilter {
        PathFilter::new(include, exclude).unwrap()
    }

    #[test]
    fn empty_filter_allows_all() {
        assert!(filter("", "").allows("a/b/c.txt"));
        assert!(filter(" , ", "").allows("x"));
    }

    #[test]
    fn name_pattern_matches_at_any_depth() {
        let f = filter("*.rs", "");
        assert!(f.allows("lib.rs"));
        assert!(f.allows("src/lib.rs"));
        assert!(!f.allows("src/lib.ts"));
    }

    #[test]
    fn folder_pattern_matches_inside() {
        let f = filter("", "target");
        assert!(!f.allows("target/debug/x"));
        assert!(!f.allows("crates/a/target/x"));
        assert!(f.allows("src/target.rs"));
    }

    #[test]
    fn rooted_pattern() {
        let f = filter("src/**/*.ts, ./docs", "");
        assert!(f.allows("src/a/b.ts"));
        assert!(!f.allows("lib/src/b.ts"));
        assert!(f.allows("docs/x.md"));
    }

    #[test]
    fn exclude_wins() {
        let f = filter("src", "*.txt");
        assert!(f.allows("src/a.rs"));
        assert!(!f.allows("src/a.txt"));
        assert!(!f.allows("b.rs"));
    }

    #[test]
    fn decomposed_paths_match_composed_patterns() {
        use unicode_normalization::UnicodeNormalization;
        // macOS stores Korean names decomposed (NFD); a typed pattern is composed (NFC).
        let path: String = "문서/a.txt".nfd().collect();
        assert!(filter("문서", "").allows(&path));
        assert!(!filter("", "문서").allows(&path));
        let pattern: String = "문서".nfd().collect();
        assert!(filter(&pattern, "").allows("문서/a.txt"));
    }

    #[test]
    fn bad_glob_is_an_error() {
        assert!(PathFilter::new("a[", "").is_err());
        assert!(PathFilter::new("", "{a").is_err());
    }
}
