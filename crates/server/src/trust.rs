//! Workspace Trust: the folders whose code may run. Language servers run
//! code from the folder they serve (build scripts, proc macros, plugins),
//! so they start only in a trusted folder; tasks and debugging can use
//! the same check. The list is `trusted-folders.json` in the user's config
//! folder: `{"folders": ["/abs/path", ...]}`.

use std::io;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

pub const FILE_NAME: &str = "trusted-folders.json";

#[derive(Debug, Default)]
pub struct Trust {
    /// Where the list is kept; without a config folder, only in memory.
    file: Option<PathBuf>,
    /// Absolute paths, as real paths when they exist.
    folders: Vec<PathBuf>,
}

impl Trust {
    /// Reads the list in `config_dir`. A missing or broken file is an
    /// empty list.
    pub fn load(config_dir: Option<&Path>) -> Self {
        let mut trust = Self { file: config_dir.map(|d| d.join(FILE_NAME)), folders: Vec::new() };
        trust.reload();
        trust
    }

    /// Reads the list again, as another window may have changed it.
    pub fn reload(&mut self) {
        if let Some(file) = &self.file {
            self.folders = read(file);
        }
    }

    pub fn folders(&self) -> &[PathBuf] {
        &self.folders
    }

    /// Whether `folder` or a folder above it is trusted.
    pub fn trusts(&self, folder: &Path) -> bool {
        self.trusted_by(folder).is_some()
    }

    /// The nearest listed folder that trusts `folder`: itself or one above it.
    pub fn trusted_by(&self, folder: &Path) -> Option<&Path> {
        self.folders.iter().filter(|f| folder.starts_with(f)).max_by_key(|f| f.components().count()).map(PathBuf::as_path)
    }

    /// Trusts `folder`, or takes its own entry off the list (folders above
    /// it stay), and writes the list. The file is read first, so changes
    /// of other windows are kept.
    pub fn set(&mut self, folder: &Path, trusted: bool) -> io::Result<()> {
        self.reload();
        match trusted {
            true if self.trusts(folder) => return Ok(()),
            true => self.folders.push(folder.to_path_buf()),
            false => self.folders.retain(|f| f != folder),
        }
        let Some(file) = &self.file else { return Ok(()) };
        let folders: Vec<String> = self.folders.iter().map(|f| f.display().to_string()).collect();
        let text = serde_json::to_string_pretty(&json!({"folders": folders})).expect("JSON values serialize");
        // A whole new file in its place: a window reading it never sees half of it.
        let temp = file.with_extension(format!("json.{}.tmp", std::process::id()));
        std::fs::write(&temp, text + "\n")?;
        std::fs::rename(&temp, file).inspect_err(|_| {
            let _ = std::fs::remove_file(&temp);
        })
    }
}

/// The absolute paths the file lists, as real paths when they exist.
/// Other entries (such as "", which would trust every folder) are left out.
fn read(file: &Path) -> Vec<PathBuf> {
    let text = std::fs::read_to_string(file).ok();
    let value: Value = text.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
    let list = value.get("folders").and_then(Value::as_array).cloned().unwrap_or_default();
    list.iter().filter_map(Value::as_str).map(PathBuf::from).filter(|p| p.is_absolute()).map(|p| p.canonicalize().unwrap_or(p)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folders_and_their_parents_are_kept() {
        let config = tempfile::tempdir().unwrap();
        let mut trust = Trust::load(Some(config.path()));
        let (parent, work) = (Path::new("/w"), Path::new("/w/project"));
        assert!(!trust.trusts(work));
        trust.set(parent, true).unwrap();
        assert!(trust.trusts(work), "a trusted parent trusts its folders");
        assert_eq!(trust.trusted_by(work), Some(parent));
        assert!(!trust.trusts(Path::new("/other")));
        assert!(!trust.trusts(Path::new("/w2")), "whole names only");
        let again = Trust::load(Some(config.path()));
        assert!(again.trusts(work), "the list is kept");
        let text = std::fs::read_to_string(config.path().join(FILE_NAME)).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), json!({"folders": ["/w"]}));
        // Only the folder's own entry goes: the parent's trust stays.
        trust.set(work, true).unwrap();
        trust.set(parent.join("project").as_path(), false).unwrap();
        assert_eq!(trust.trusted_by(work), Some(parent));
        trust.set(parent, false).unwrap();
        assert!(!trust.trusts(work));
        assert!(!Trust::load(Some(config.path())).trusts(work));
    }

    #[test]
    fn two_windows_keep_each_others_changes() {
        let config = tempfile::tempdir().unwrap();
        std::fs::write(config.path().join(FILE_NAME), r#"{"folders": ["/a"]}"#).unwrap();
        let mut a = Trust::load(Some(config.path()));
        let mut b = Trust::load(Some(config.path()));
        a.set(Path::new("/a"), false).unwrap();
        b.set(Path::new("/b"), true).unwrap();
        let text = std::fs::read_to_string(config.path().join(FILE_NAME)).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), json!({"folders": ["/b"]}));
        assert!(!a.trusts(Path::new("/b")));
        a.reload();
        assert!(a.trusts(Path::new("/b")), "a reload sees the other window's change");
        assert!(!a.trusts(Path::new("/a")));
    }

    #[test]
    fn entries_that_are_not_absolute_paths_trust_nothing() {
        let config = tempfile::tempdir().unwrap();
        std::fs::write(config.path().join(FILE_NAME), r#"{"folders": ["", "relative/dir", 5]}"#).unwrap();
        let trust = Trust::load(Some(config.path()));
        assert!(!trust.trusts(Path::new("/")));
        assert!(!trust.trusts(Path::new("/anything")));
        assert!(!trust.trusts(Path::new("relative/dir/x")));
    }

    #[cfg(unix)]
    #[test]
    fn entries_are_read_as_their_real_paths() {
        let config = tempfile::tempdir().unwrap();
        let place = tempfile::tempdir().unwrap();
        let real = place.path().canonicalize().unwrap().join("real");
        std::fs::create_dir_all(&real).unwrap();
        let link = place.path().join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        std::fs::write(config.path().join(FILE_NAME), json!({"folders": [link]}).to_string()).unwrap();
        assert!(Trust::load(Some(config.path())).trusts(&real.join("src")));
    }

    #[test]
    fn without_a_config_folder_trust_lasts_the_session() {
        let mut trust = Trust::load(None);
        trust.set(Path::new("/w"), true).unwrap();
        assert!(trust.trusts(Path::new("/w")));
    }

    #[test]
    fn a_broken_file_trusts_nothing() {
        let config = tempfile::tempdir().unwrap();
        std::fs::write(config.path().join(FILE_NAME), "{not json").unwrap();
        assert!(!Trust::load(Some(config.path())).trusts(Path::new("/")));
    }
}
