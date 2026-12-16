//! Watches the workspace folder and turns changes into server events.

use std::path::{Path, PathBuf};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{DebounceEventResult, DebouncedEventBatch, Debouncer, new_debouncer};

use crate::Event;

/// Changes to one path within this time arrive as one event.
const DEBOUNCE: Duration = Duration::from_millis(100);

type Watcher = Debouncer<RecommendedWatcher>;

/// A watcher that may still be starting. Watching stops when this is
/// dropped, also if that happens before the start is done.
pub struct Watching(#[allow(dead_code)] Arc<Mutex<Option<Watcher>>>);

/// Starts watching `root`, the repository's `git_dir` when it is outside
/// `root`, and each `extra` folder outside `root` without its subfolders,
/// on another thread: on Linux, inotify adds a watch for every folder,
/// which takes long in a big tree. Errors go to stderr.
pub fn start(root: PathBuf, git_dir: Option<PathBuf>, extra: Vec<PathBuf>, tx: Sender<Event>) -> Watching {
    let slot = Arc::new(Mutex::new(None));
    let weak = Arc::downgrade(&slot);
    thread::spawn(move || match start_now(&root, git_dir, &extra, tx) {
        // If the server already dropped its handle, the watcher drops here.
        Ok(watcher) => {
            if let Some(slot) = weak.upgrade() {
                *slot.lock().unwrap_or_else(|e| e.into_inner()) = Some(watcher);
            }
        }
        Err(e) => eprintln!("cannot watch {}: {e}", root.display()),
    });
    Watching(slot)
}

/// Sends `Event::FsChanged` for changes under `root` outside git's folder,
/// and `Event::GitChanged` for changes inside it. When the watcher lost
/// track of events, it sends `root` itself and `GitChanged`.
fn start_now(root: &Path, git_dir: Option<PathBuf>, extra: &[PathBuf], tx: Sender<Event>) -> Result<Watcher, String> {
    let watched = root.to_path_buf();
    let outside = git_dir.clone().filter(|dir| !dir.starts_with(root));
    let mut debouncer = new_debouncer(DEBOUNCE, move |result: DebounceEventResult| {
        let (paths, git) = match result {
            Ok(DebouncedEventBatch::Events(events)) => classify(events.into_iter().map(|e| e.path).collect(), git_dir.as_deref()),
            Ok(_) => (vec![watched.clone()], true),
            Err(e) => {
                eprintln!("watch error: {e}");
                return;
            }
        };
        if !paths.is_empty() {
            let _ = tx.send(Event::FsChanged(paths));
        }
        if git {
            let _ = tx.send(Event::GitChanged);
        }
    })
    .map_err(|e| e.to_string())?;
    debouncer.watcher().watch(root, RecursiveMode::Recursive).map_err(|e| e.to_string())?;
    if let Some(dir) = outside {
        debouncer.watcher().watch(&dir, RecursiveMode::Recursive).map_err(|e| e.to_string())?;
    }
    for dir in extra.iter().filter(|d| !d.starts_with(root)) {
        if let Err(e) = debouncer.watcher().watch(dir, RecursiveMode::NonRecursive) {
            eprintln!("cannot watch {}: {e}", dir.display());
        }
    }
    Ok(debouncer)
}

/// The parts of git's folder whose change can change the status: the
/// index, HEAD and refs, merge and rebase state, excludes and config.
/// Everything else (objects, logs, the fsmonitor daemon's cookies, which it
/// writes on every status) is ignored, or reading the status would fire
/// the watcher again.
const GIT_STATE: &[&str] = &[
    "index",
    "HEAD",
    "ORIG_HEAD",
    "FETCH_HEAD",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "REBASE_HEAD",
    "packed-refs",
    "refs",
    "rebase-merge",
    "rebase-apply",
    "info",
    "config",
];

/// Splits changed paths into working tree paths and whether git's folder
/// changed: a `.git` folder, or the repository's `git_dir`. Only the
/// `GIT_STATE` parts count, and not their lock files.
fn classify(paths: Vec<PathBuf>, git_dir: Option<&Path>) -> (Vec<PathBuf>, bool) {
    let mut worktree = Vec::new();
    let mut git = false;
    for path in paths {
        let inside = git_dir.and_then(|dir| path.strip_prefix(dir).ok()).map(Path::to_path_buf).or_else(|| after_git(&path));
        match inside {
            Some(rel) => git |= is_git_state(&rel),
            None => worktree.push(path),
        }
    }
    (worktree, git)
}

/// Whether a path inside git's folder is part of its state. The folder
/// itself counts: `git init` makes it.
fn is_git_state(rel: &Path) -> bool {
    let Some(first) = rel.components().next() else { return true };
    GIT_STATE.iter().any(|name| first.as_os_str() == *name) && !rel.extension().is_some_and(|e| e == "lock")
}

/// The part of `path` after a `.git` folder.
fn after_git(path: &Path) -> Option<PathBuf> {
    let mut parts = path.components();
    parts.by_ref().find(|c| c.as_os_str() == ".git")?;
    Some(parts.as_path().to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_splits_git_paths() {
        let p = PathBuf::from;
        let (worktree, git) = classify(vec![p("/w/.git/index"), p("/w/src/a.rs")], None);
        assert_eq!((worktree, git), (vec![p("/w/src/a.rs")], true));
        for path in ["/w/.git/refs/heads/main", "/w/.git/HEAD", "/w/.git"] {
            assert_eq!(classify(vec![p(path)], None), (vec![], true), "{path}");
        }
        for path in ["/w/.git/MERGE_HEAD", "/w/.git/packed-refs", "/w/.git/info/exclude", "/w/.git/rebase-merge/done"] {
            assert_eq!(classify(vec![p(path)], None), (vec![], true), "{path}");
        }
        // git's fsmonitor daemon writes cookies on every status: listening to them would loop.
        for path in ["/w/.git/objects/ab/cd", "/w/.git/index.lock", "/w/.git/fsmonitor--daemon/cookies/1-2", "/w/.git/logs/HEAD"] {
            assert_eq!(classify(vec![p(path)], None), (vec![], false), "{path}");
        }
        assert_eq!(classify(vec![p("/w/src/.gitignore")], None), (vec![p("/w/src/.gitignore")], false));
        assert_eq!(classify(vec![p("/r/gitdir/index")], Some(Path::new("/r/gitdir"))), (vec![], true));
    }
}
