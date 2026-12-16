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
    folders: Vec<PathBuf>,
}

impl Trust {
    /// Reads the list in `config_dir`. A missing or broken file is an
    /// empty list.
    pub fn load(config_dir: Option<&Path>) -> Self {
        let file = config_dir.map(|d| d.join(FILE_NAME));
        let text = file.as_deref().and_then(|f| std::fs::read_to_string(f).ok());
        let value: Value = text.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
        let list = value.get("folders").and_then(Value::as_array).cloned().unwrap_or_default();
        let folders = list.iter().filter_map(Value::as_str).map(PathBuf::from).collect();
        Self { file, folders }
    }

    /// Whether `folder` or a folder above it is trusted.
    pub fn trusts(&self, folder: &Path) -> bool {
        self.folders.iter().any(|f| folder.starts_with(f))
    }

    /// Trusts `folder`, or stops trusting it and every listed folder
    /// above it, and writes the list.
    pub fn set(&mut self, folder: &Path, trusted: bool) -> io::Result<()> {
        match trusted {
            true if self.trusts(folder) => return Ok(()),
            true => self.folders.push(folder.to_path_buf()),
            false => self.folders.retain(|f| !folder.starts_with(f)),
        }
        let Some(file) = &self.file else { return Ok(()) };
        let folders: Vec<String> = self.folders.iter().map(|f| f.display().to_string()).collect();
        let text = serde_json::to_string_pretty(&json!({"folders": folders})).expect("JSON values serialize");
        std::fs::write(file, text + "\n")
    }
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
        assert!(!trust.trusts(Path::new("/other")));
        assert!(!trust.trusts(Path::new("/w2")), "whole names only");
        let again = Trust::load(Some(config.path()));
        assert!(again.trusts(work), "the list is kept");
        let text = std::fs::read_to_string(config.path().join(FILE_NAME)).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), json!({"folders": ["/w"]}));
        trust.set(work, false).unwrap();
        assert!(!trust.trusts(work), "the parent's trust goes too");
        assert!(!Trust::load(Some(config.path())).trusts(work));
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
