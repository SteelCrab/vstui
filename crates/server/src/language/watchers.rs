//! The files a server asked to hear about: its `workspace/didChangeWatchedFiles`
//! registrations, and the change type of a file vstui saw change.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use globset::{GlobBuilder, GlobMatcher};
use serde_json::Value;

use super::uri;

/// `FileChangeType`: what happened to a file.
pub const CREATED: u8 = 1;
pub const CHANGED: u8 = 2;
pub const DELETED: u8 = 3;

/// One `FileSystemWatcher`.
struct Watcher {
    /// A `RelativePattern`'s folder; the pattern matches paths under it.
    base: Option<PathBuf>,
    glob: GlobMatcher,
    /// `WatchKind` bits: create 1, change 2, delete 4.
    kind: u8,
}

impl Watcher {
    fn from_lsp(value: &Value) -> Option<Self> {
        let pattern = value.get("globPattern")?;
        let (base, pattern) = match pattern {
            Value::String(p) => (None, p.as_str()),
            relative => {
                let base = relative.get("baseUri")?;
                let base = base.as_str().or_else(|| base.get("uri").and_then(Value::as_str))?;
                (Some(uri::to_path(base)?), relative.get("pattern")?.as_str()?)
            }
        };
        let glob = GlobBuilder::new(pattern).literal_separator(true).build().ok()?.compile_matcher();
        let kind = value.get("kind").and_then(Value::as_u64).map_or(7, |k| k as u8);
        Some(Self { base, glob, kind })
    }

    fn matches(&self, path: &Path, root: &Path, change: u8) -> bool {
        if self.kind & (1 << (change - 1)) == 0 {
            return false;
        }
        match &self.base {
            Some(base) => path.strip_prefix(base).is_ok_and(|rel| self.glob.is_match(rel)),
            None => self.glob.is_match(path) || path.strip_prefix(root).is_ok_and(|rel| self.glob.is_match(rel)),
        }
    }
}

/// A server's registrations, by id.
#[derive(Default)]
pub struct Registrations(Vec<(String, Vec<Watcher>)>);

impl Registrations {
    pub fn register(&mut self, id: &str, options: &Value) {
        let list = options.get("watchers").and_then(Value::as_array).cloned().unwrap_or_default();
        let watchers = list.iter().filter_map(Watcher::from_lsp).collect();
        self.unregister(id);
        self.0.push((id.to_string(), watchers));
    }

    pub fn unregister(&mut self, id: &str) {
        self.0.retain(|(i, _)| i != id);
    }

    pub fn clear(&mut self) {
        self.0.clear();
    }

    /// Whether a watcher wants `change` of `path`; `root` is the server's
    /// folder, for patterns given without one.
    pub fn wants(&self, path: &Path, root: &Path, change: u8) -> bool {
        self.0.iter().flat_map(|(_, w)| w).any(|w| w.matches(path, root, change))
    }
}

/// Tells a created file from a changed one: a file created after vstui
/// last saw it, or after vstui started, is new.
pub struct Changes {
    started: SystemTime,
    seen: HashMap<PathBuf, SystemTime>,
}

impl Changes {
    pub fn new() -> Self {
        Self { started: SystemTime::now(), seen: HashMap::new() }
    }

    /// The change type of a path the file watcher reported.
    pub fn of(&mut self, path: &Path) -> u8 {
        let now = SystemTime::now();
        let last = self.seen.insert(path.to_path_buf(), now).unwrap_or(self.started);
        let Ok(meta) = std::fs::metadata(path) else {
            self.seen.remove(path);
            return DELETED;
        };
        match meta.created() {
            Ok(created) if created >= last => CREATED,
            _ => CHANGED,
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn patterns_and_kinds() {
        let mut r = Registrations::default();
        let root = Path::new("/w");
        assert!(!r.wants(Path::new("/w/a.rs"), root, CHANGED), "nothing registered");
        let watchers = json!([
            {"globPattern": "**/*.rs"},
            {"globPattern": {"baseUri": "file:///w/sub", "pattern": "*.toml"}, "kind": 4},
            {"globPattern": {"baseUri": {"uri": "file:///w", "name": "w"}, "pattern": "{a,b}.json"}, "kind": 1},
        ]);
        r.register("1", &json!({"watchers": watchers}));
        assert!(r.wants(Path::new("/w/src/a.rs"), root, CHANGED));
        assert!(r.wants(Path::new("/elsewhere/a.rs"), root, CREATED));
        assert!(!r.wants(Path::new("/w/target/x.o"), root, CHANGED));
        assert!(r.wants(Path::new("/w/sub/Cargo.toml"), root, DELETED));
        assert!(!r.wants(Path::new("/w/sub/Cargo.toml"), root, CHANGED), "deletions only");
        assert!(!r.wants(Path::new("/w/sub/deeper/Cargo.toml"), root, DELETED), "* stays in one folder");
        assert!(r.wants(Path::new("/w/b.json"), root, CREATED));
        assert!(!r.wants(Path::new("/w/c.json"), root, CREATED));
        r.unregister("1");
        assert!(!r.wants(Path::new("/w/src/a.rs"), root, CHANGED));
    }

    #[test]
    fn created_changed_and_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("old.rs");
        std::fs::write(&old, "").unwrap();
        let mut changes = Changes::new();
        // File times can lag the clock by a few milliseconds.
        std::thread::sleep(std::time::Duration::from_millis(30));
        let new = dir.path().join("new.rs");
        std::fs::write(&new, "").unwrap();
        let birth = std::fs::metadata(&new).unwrap().created().is_ok();
        assert_eq!(changes.of(&old), CHANGED, "it was there before vstui started");
        assert_eq!(changes.of(&new), if birth { CREATED } else { CHANGED });
        std::fs::write(&new, "x").unwrap();
        assert_eq!(changes.of(&new), CHANGED, "seen before, and not created again");
        std::fs::remove_file(&new).unwrap();
        assert_eq!(changes.of(&new), DELETED);
    }
}
