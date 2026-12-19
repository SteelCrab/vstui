//! Read snapshots without opening buffers or changing the index. The UI holds
//! the text of just the visible comparison, including over Remote-SSH.

use std::fs;
use std::io::{self, Read};
use std::path::{Component, Path};
use std::process::{Command, Stdio};

use crate::{Server, real_path, server_error};
use vstui_protocol::{ChangeKind, DiffHunk, DiffParams, DiffResult, DiffSource, RpcError};

const MAX_BYTES: usize = 2 * 1024 * 1024;

enum Failure {
    Binary,
    TooLarge,
    Read(String),
}

type Snapshot = Result<String, Failure>;

impl From<io::Error> for Failure {
    fn from(e: io::Error) -> Self {
        Self::Read(e.to_string())
    }
}

fn read(reader: impl Read) -> Snapshot {
    let mut bytes = Vec::new();
    reader.take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > MAX_BYTES {
        return Err(Failure::TooLarge);
    }
    if bytes.contains(&0) {
        return Err(Failure::Binary);
    }
    let text = String::from_utf8(bytes).map_err(|_| Failure::Binary)?;
    Ok(if text.contains("\r\n") { text.replace("\r\n", "\n") } else { text })
}

fn disk(path: &Path) -> Snapshot {
    if !fs::metadata(path)?.is_file() {
        return Err(Failure::Read("Not a regular file.".into()));
    }
    read(fs::File::open(path)?)
}

/// Request raw blobs, never a patch, external diff, textconv or a lazy
/// network fetch. Drop the pipe before waiting, also on oversized blobs.
fn blob(root: &Path, revision: &str, path: &str) -> Snapshot {
    let mut child = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["cat-file", "blob", &format!("{revision}:{path}")])
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let text = read(child.stdout.take().expect("git stdout is piped"));
    let status = child.wait()?;
    if !status.success() && text.is_ok() {
        return Err(Failure::Read(format!("Git could not read {path}.")));
    }
    text
}

fn relative(path: &str) -> Result<(), Failure> {
    if path.is_empty() || Path::new(path).components().any(|part| !matches!(part, Component::Normal(_))) {
        return Err(Failure::Read("Invalid repository path.".into()));
    }
    Ok(())
}

impl Server {
    fn snapshot(&self, path: &Path) -> Snapshot {
        let path = real_path(path);
        if let Some(doc) = self.docs.values().find(|doc| doc.path() == path) {
            let text = doc.buffer().text();
            if text.len_bytes() > MAX_BYTES {
                return Err(Failure::TooLarge);
            }
            let text = text.to_string();
            if text.contains('\0') {
                return Err(Failure::Binary);
            }
            return Ok(text);
        }
        disk(&path)
    }

    fn working_copy(&self, root: &Path, rel: &str) -> Snapshot {
        let path = root.join(rel);
        if !path.parent().is_some_and(|parent| real_path(parent).starts_with(root)) {
            return Err(Failure::Read("The path leaves the repository.".into()));
        }
        if path.is_symlink() {
            return Ok(fs::read_link(path)?.to_string_lossy().into_owned());
        }
        self.snapshot(&path)
    }

    fn comparison_text(&mut self, source: DiffSource) -> Result<(String, String), Failure> {
        match source {
            DiffSource::Files { original, modified } => {
                Ok((self.snapshot(&self.resolve(&original))?, self.snapshot(&self.resolve(&modified))?))
            }
            DiffSource::Saved { path } => {
                let path = self.resolve(&path);
                Ok((disk(&path)?, self.snapshot(&path)?))
            }
            DiffSource::Git { change, staged } => {
                let root = self.repo().ok_or_else(|| Failure::Read("No git repository.".into()))?.root.clone();
                let path = &change.path;
                let old = change.orig_path.as_ref().unwrap_or(path);
                relative(path)?;
                relative(old)?;
                let original = match change.kind {
                    ChangeKind::Added | ChangeKind::Untracked => String::new(),
                    ChangeKind::Conflict => blob(&root, ":2", old)?,
                    _ => blob(&root, if staged { "HEAD" } else { ":0" }, old)?,
                };
                let modified = match change.kind {
                    ChangeKind::Deleted => String::new(),
                    _ if staged => blob(&root, ":0", path)?,
                    _ => self.working_copy(&root, path)?,
                };
                Ok((original, modified))
            }
        }
    }

    pub(super) fn compare(&mut self, params: DiffParams) -> Result<DiffResult, RpcError> {
        let (original, modified) = match self.comparison_text(params.source) {
            Ok(pair) => pair,
            Err(Failure::TooLarge) => return Ok(DiffResult::TooLarge),
            Err(Failure::Binary) => return Ok(DiffResult::Binary),
            Err(Failure::Read(message)) => return Err(server_error(message)),
        };
        let Some(changes) = vstui_core::diff::compare(&original, &modified, params.ignore_trim_whitespace) else {
            return Ok(DiffResult::TooLarge);
        };
        let hunks = changes
            .into_iter()
            .map(|(a, b)| DiffHunk {
                original_start: a.start as u32,
                original_count: a.len() as u32,
                modified_start: b.start as u32,
                modified_count: b.len() as u32,
            })
            .collect();
        Ok(DiffResult::Text { original, modified, hunks })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::testing::{git, repo, repo_with};
    use vstui_protocol::{OpenParams, ScmChange};

    fn diff(server: &mut Server, source: DiffSource) -> Result<DiffResult, String> {
        server.compare(DiffParams { source, ignore_trim_whitespace: false }).map_err(|e| e.message)
    }

    fn source(name: &str, kind: ChangeKind, staged: bool) -> DiffSource {
        DiffSource::Git { change: ScmChange { path: name.into(), kind, orig_path: None }, staged }
    }

    fn pair(server: &mut Server, source: DiffSource) -> Result<(String, String), String> {
        match diff(server, source)? {
            DiffResult::Text { original, modified, .. } => Ok((original, modified)),
            result => Err(format!("expected text, got {result:?}")),
        }
    }

    #[test]
    fn staged_and_unstaged_versions_do_not_mix() -> Result<(), String> {
        let dir = repo_with(&[("-a b", "head\r\n")]);
        let root = dir.path();
        let mut server = Server::new(root.to_owned());
        std::fs::write(root.join("-a b"), "index\n").map_err(|e| e.to_string())?;
        git(root, &["add", "--", "-a b"]);
        std::fs::write(root.join("-a b"), "working\n").map_err(|e| e.to_string())?;
        assert_eq!(pair(&mut server, source("-a b", ChangeKind::Modified, true))?, ("head\n".into(), "index\n".into()));
        assert_eq!(pair(&mut server, source("-a b", ChangeKind::Modified, false))?, ("index\n".into(), "working\n".into()));
        assert!(server.docs.is_empty());
        Ok(())
    }

    #[test]
    fn new_repository_and_deleted_file_have_one_empty_side() -> Result<(), String> {
        let dir = repo();
        let root = dir.path();
        let mut server = Server::new(root.to_owned());
        std::fs::write(root.join("new"), "text").map_err(|e| e.to_string())?;
        let added = (String::new(), "text".into());
        assert_eq!(pair(&mut server, source("new", ChangeKind::Untracked, false))?, added);
        git(root, &["add", "new"]);
        assert_eq!(pair(&mut server, source("new", ChangeKind::Added, true))?, added);
        std::fs::remove_file(root.join("new")).map_err(|e| e.to_string())?;
        assert_eq!(pair(&mut server, source("new", ChangeKind::Deleted, false))?, ("text".into(), String::new()));
        assert!(!root.join("new").exists());
        Ok(())
    }

    #[test]
    fn rename_reads_head_at_the_old_path() -> Result<(), String> {
        let dir = repo_with(&[("old", "before")]);
        let root = dir.path();
        git(root, &["mv", "old", "new"]);
        let mut server = Server::new(root.to_owned());
        let change = ScmChange { path: "new".into(), orig_path: Some("old".into()), kind: ChangeKind::Renamed };
        assert_eq!(pair(&mut server, DiffSource::Git { change, staged: true })?, ("before".into(), "before".into()));
        Ok(())
    }

    #[test]
    fn compare_uses_the_open_buffer_without_writing_it() -> Result<(), String> {
        let dir = repo_with(&[("a", "saved\n"), ("b", "other")]);
        let mut server = Server::new(dir.path().to_owned());
        let state = server.open(OpenParams { path: "a".into(), width: 80, height: 10 }).map_err(|e| e.message)?;
        server.docs.get_mut(&state.buffer_id).ok_or("buffer missing")?.edit(|buffer| buffer.insert("un"));
        let saved = DiffSource::Saved { path: "a".into() };
        assert_eq!(pair(&mut server, saved)?, ("saved\n".into(), "unsaved\n".into()));
        let files = DiffSource::Files { original: "b".into(), modified: "a".into() };
        assert_eq!(pair(&mut server, files)?, ("other".into(), "unsaved\n".into()));
        assert_eq!(std::fs::read_to_string(dir.path().join("a")).map_err(|e| e.to_string())?, "saved\n");
        Ok(())
    }

    #[test]
    fn rejects_binary_large_and_invalid_targets() -> Result<(), String> {
        let dir = repo_with(&[("a", "a\0b"), ("b", "ok"), ("big", &"a".repeat(MAX_BYTES + 1))]);
        let mut server = Server::new(dir.path().to_owned());
        let files = |path: &str| DiffSource::Files { original: path.into(), modified: "b".into() };
        assert_eq!(diff(&mut server, files("a"))?, DiffResult::Binary);
        assert_eq!(diff(&mut server, files("big"))?, DiffResult::TooLarge);
        assert_eq!(diff(&mut server, source("big", ChangeKind::Deleted, false))?, DiffResult::TooLarge);
        assert!(diff(&mut server, files("missing")).is_err());
        assert!(diff(&mut server, files(".")).is_err());
        assert!(diff(&mut server, source("../bad", ChangeKind::Untracked, false)).is_err());
        assert!(diff(&mut server, source("missing", ChangeKind::Modified, true)).is_err());
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn git_compares_symlink_contents_without_reading_the_target() -> Result<(), String> {
        let dir = repo();
        let mut server = Server::new(dir.path().to_owned());
        std::os::unix::fs::symlink("../outside", dir.path().join("link")).map_err(|e| e.to_string())?;
        assert_eq!(pair(&mut server, source("link", ChangeKind::Untracked, false))?, (String::new(), "../outside".into()));
        Ok(())
    }
}
