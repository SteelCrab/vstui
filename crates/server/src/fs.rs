//! Folder listing for the explorer.

use std::io;
use std::path::Path;

use vstui_protocol::DirEntry;

/// Children of `dir`: folders first, then files, each by name ignoring case.
/// The `.git` folder is left out.
pub fn list(dir: &Path) -> io::Result<Vec<DirEntry>> {
    let mut entries = Vec::new();
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == ".git" {
            continue;
        }
        let path = entry.path();
        entries.push(DirEntry { is_dir: path.is_dir(), path: path.display().to_string(), name });
    }
    entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(entries)
}
