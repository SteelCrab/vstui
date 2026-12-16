//! Watches the workspace folder and turns changes into server events.

use std::path::{Path, PathBuf};
use std::sync::mpsc::Sender;
use std::time::Duration;

use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{DebounceEventResult, DebouncedEventBatch, Debouncer, new_debouncer};

use crate::Event;

/// Changes to one path within this time arrive as one event.
const DEBOUNCE: Duration = Duration::from_millis(100);

pub type Watcher = Debouncer<RecommendedWatcher>;

/// Sends `Event::FsChanged` for changes under `root`, except inside `.git`.
/// When the watcher lost track of events, it sends `root` itself. Watching
/// stops when the returned value is dropped.
pub fn start(root: &Path, tx: Sender<Event>) -> Result<Watcher, String> {
    let watched = root.to_path_buf();
    let mut debouncer = new_debouncer(DEBOUNCE, move |result: DebounceEventResult| {
        let paths: Vec<PathBuf> = match result {
            Ok(DebouncedEventBatch::Events(events)) => events.into_iter().map(|e| e.path).filter(|p| !in_git_folder(p)).collect(),
            Ok(_) => vec![watched.clone()],
            Err(e) => {
                eprintln!("watch error: {e}");
                return;
            }
        };
        if !paths.is_empty() {
            let _ = tx.send(Event::FsChanged(paths));
        }
    })
    .map_err(|e| e.to_string())?;
    debouncer.watcher().watch(root, RecursiveMode::Recursive).map_err(|e| e.to_string())?;
    Ok(debouncer)
}

fn in_git_folder(path: &Path) -> bool {
    path.components().any(|c| c.as_os_str() == ".git")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_folder_changes_are_ignored() {
        assert!(in_git_folder(Path::new("/w/.git/index")));
        assert!(!in_git_folder(Path::new("/w/src/.gitignore")));
    }
}
