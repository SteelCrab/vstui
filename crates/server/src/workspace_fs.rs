//! Files for the extension API (`vscode.workspace.fs`, `findFiles`). The
//! extension host runs next to the UI, so these go through the server and
//! work on whatever machine the server runs on.

use std::io;
use std::path::Path;
use std::time::UNIX_EPOCH;

use globset::{GlobBuilder, GlobMatcher};
use vstui_protocol::{
    FilesFindParams, FilesFindResult, FsDeleteParams, FsDirectoryEntry, FsReadDirectoryResult, FsReadFileResult, FsRenameParams,
    FsStatResult, FsWriteFileParams, RpcError,
};

use crate::Server;

/// An error as VS Code's `FileSystemError` names it: `FileNotFound: /a`.
fn fs_error(path: &Path, e: io::Error) -> RpcError {
    let code = match e.kind() {
        io::ErrorKind::NotFound => "FileNotFound",
        io::ErrorKind::AlreadyExists => "FileExists",
        io::ErrorKind::PermissionDenied => "NoPermissions",
        io::ErrorKind::NotADirectory => "FileNotADirectory",
        io::ErrorKind::IsADirectory => "FileIsADirectory",
        _ => "Unavailable",
    };
    RpcError { code: RpcError::SERVER, message: format!("{code}: {}: {e}", path.display()) }
}

fn millis(time: io::Result<std::time::SystemTime>) -> u64 {
    time.ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64)
}

/// What is at `path`, following a symlink; `is_symlink` says whether it was one.
pub fn stat(path: &Path) -> Result<FsStatResult, RpcError> {
    let link = std::fs::symlink_metadata(path).map_err(|e| fs_error(path, e))?;
    let meta = std::fs::metadata(path).unwrap_or_else(|_| link.clone());
    Ok(FsStatResult {
        is_file: meta.is_file(),
        is_dir: meta.is_dir(),
        is_symlink: link.file_type().is_symlink(),
        size: meta.len(),
        mtime: millis(meta.modified()),
        ctime: millis(meta.created()),
    })
}

pub fn read_file(path: &Path) -> Result<FsReadFileResult, RpcError> {
    if path.is_dir() {
        return Err(fs_error(path, io::Error::from(io::ErrorKind::IsADirectory)));
    }
    let bytes = std::fs::read(path).map_err(|e| fs_error(path, e))?;
    Ok(FsReadFileResult { data: base64::encode(&bytes) })
}

/// Writes a file, creating its folders.
pub fn write_file(params: &FsWriteFileParams) -> Result<(), RpcError> {
    let path = Path::new(&params.path);
    let bytes =
        base64::decode(&params.data).ok_or_else(|| RpcError { code: RpcError::SERVER, message: "The file data is not base64.".into() })?;
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder).map_err(|e| fs_error(folder, e))?;
    }
    std::fs::write(path, bytes).map_err(|e| fs_error(path, e))
}

pub fn read_directory(path: &Path) -> Result<FsReadDirectoryResult, RpcError> {
    let mut entries = Vec::new();
    for entry in std::fs::read_dir(path).map_err(|e| fs_error(path, e))? {
        let entry = entry.map_err(|e| fs_error(path, e))?;
        let full = entry.path();
        let is_symlink = entry.file_type().is_ok_and(|t| t.is_symlink());
        entries.push(FsDirectoryEntry {
            name: entry.file_name().to_string_lossy().into_owned(),
            is_file: full.is_file(),
            is_dir: full.is_dir(),
            is_symlink,
        });
    }
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(FsReadDirectoryResult { entries })
}

pub fn create_directory(path: &Path) -> Result<(), RpcError> {
    std::fs::create_dir_all(path).map_err(|e| fs_error(path, e))
}

/// Deletes a file or an empty folder; with `recursive`, a folder and all in it.
pub fn delete(params: &FsDeleteParams) -> Result<(), RpcError> {
    let path = Path::new(&params.path);
    let meta = std::fs::symlink_metadata(path).map_err(|e| fs_error(path, e))?;
    let result = match (meta.is_dir(), params.recursive) {
        (true, true) => std::fs::remove_dir_all(path),
        (true, false) => std::fs::remove_dir(path),
        (false, _) => std::fs::remove_file(path),
    };
    result.map_err(|e| fs_error(path, e))
}

/// Renames a file or folder. Without `overwrite`, an existing target is a
/// `FileExists` error.
pub fn rename(params: &FsRenameParams) -> Result<(), RpcError> {
    let (from, to) = (Path::new(&params.from), Path::new(&params.to));
    std::fs::symlink_metadata(from).map_err(|e| fs_error(from, e))?;
    if !params.overwrite && std::fs::symlink_metadata(to).is_ok() {
        return Err(fs_error(to, io::Error::from(io::ErrorKind::AlreadyExists)));
    }
    std::fs::rename(from, to).map_err(|e| fs_error(from, e))
}

/// A glob as VS Code's `GlobPattern`: relative to the workspace folder,
/// `*` stays within one folder, `**` crosses folders, `{a,b}` picks one.
fn glob(pattern: &str) -> Result<GlobMatcher, RpcError> {
    let pattern = pattern.trim_start_matches("./");
    GlobBuilder::new(pattern)
        .literal_separator(true)
        .build()
        .map(|g| g.compile_matcher())
        .map_err(|e| RpcError { code: RpcError::SERVER, message: format!("{pattern}: {e}") })
}

impl Server {
    /// Workspace files that `include` matches and `exclude` does not, from
    /// the file list (which leaves out what `files.exclude` hides).
    pub(crate) fn files_find(&mut self, params: FilesFindParams) -> Result<FilesFindResult, RpcError> {
        let include = glob(&params.include)?;
        let exclude = params.exclude.as_deref().filter(|e| !e.is_empty()).map(glob).transpose()?;
        let limit = params.max_results.map_or(usize::MAX, |n| n as usize);
        let root = self.root.clone();
        let paths = self
            .files
            .files()
            .iter()
            .filter(|rel| include.is_match(rel) && !exclude.as_ref().is_some_and(|x| x.is_match(rel)))
            .take(limit)
            .map(|rel| root.join(rel).display().to_string())
            .collect();
        Ok(FilesFindResult { paths })
    }
}

/// Standard base64 with padding, for file bytes in JSON.
pub(crate) mod base64 {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

    pub fn encode(bytes: &[u8]) -> String {
        let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
        for chunk in bytes.chunks(3) {
            let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | (*b as u32) << (16 - 8 * i));
            for i in 0..4 {
                if i <= chunk.len() {
                    out.push(ALPHABET[(n >> (18 - 6 * i) & 63) as usize] as char);
                } else {
                    out.push('=');
                }
            }
        }
        out
    }

    /// `None` when `text` is not base64.
    pub fn decode(text: &str) -> Option<Vec<u8>> {
        let text = text.trim_end_matches('=');
        let mut out = Vec::with_capacity(text.len() * 3 / 4);
        let (mut bits, mut count) = (0u32, 0);
        for c in text.bytes() {
            let value = ALPHABET.iter().position(|a| *a == c)? as u32;
            bits = bits << 6 | value;
            count += 6;
            if count >= 8 {
                count -= 8;
                out.push((bits >> count & 0xff) as u8);
            }
        }
        Some(out)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;
    use vstui_protocol::*;

    use super::*;

    fn ok(server: &mut Server, request: Request) -> Value {
        server.handle(request).0.expect("request succeeds")
    }

    fn err(server: &mut Server, request: Request) -> String {
        server.handle(request).0.expect_err("request fails").message
    }

    fn path(dir: &tempfile::TempDir, rel: &str) -> String {
        dir.path().join(rel).display().to_string()
    }

    fn setup() -> (tempfile::TempDir, Server) {
        let dir = tempfile::tempdir().unwrap();
        let mut server = Server::new(dir.path().to_path_buf());
        ok(&mut server, Request::Initialize(InitializeParams { root: None }));
        (dir, server)
    }

    #[test]
    fn base64_round_trips() {
        for bytes in [&b""[..], b"f", b"fo", b"foo", b"foob", &[0, 255, 128, 7]] {
            assert_eq!(base64::decode(&base64::encode(bytes)).as_deref(), Some(bytes));
        }
        assert_eq!(base64::encode(b"hello"), "aGVsbG8=");
        assert_eq!(base64::decode("not base64!"), None);
    }

    #[test]
    fn files_are_written_read_and_stated() {
        let (dir, mut server) = setup();
        let file = path(&dir, "deep/new/a.bin");
        ok(&mut server, Request::FsWriteFile(FsWriteFileParams { path: file.clone(), data: "AP8A".into() }));
        assert_eq!(std::fs::read(&file).unwrap(), [0, 255, 0]);
        let read: FsReadFileResult = serde_json::from_value(ok(&mut server, Request::FsReadFile(FsPath { path: file.clone() }))).unwrap();
        assert_eq!(read.data, "AP8A");
        let stat: FsStatResult = serde_json::from_value(ok(&mut server, Request::FsStat(FsPath { path: file.clone() }))).unwrap();
        assert!(stat.is_file && !stat.is_dir && !stat.is_symlink);
        assert_eq!(stat.size, 3);
        assert!(stat.mtime > 0);
        let missing = err(&mut server, Request::FsStat(FsPath { path: path(&dir, "nope") }));
        assert!(missing.starts_with("FileNotFound: "), "{missing}");
        let folder = err(&mut server, Request::FsReadFile(FsPath { path: path(&dir, "deep") }));
        assert!(folder.starts_with("FileIsADirectory: "), "{folder}");
    }

    #[test]
    fn folders_are_listed_created_renamed_and_deleted() {
        let (dir, mut server) = setup();
        ok(&mut server, Request::FsCreateDirectory(FsPath { path: path(&dir, "a/b") }));
        std::fs::write(dir.path().join("a/z.txt"), "z").unwrap();
        let list: FsReadDirectoryResult =
            serde_json::from_value(ok(&mut server, Request::FsReadDirectory(FsPath { path: path(&dir, "a") }))).unwrap();
        let names: Vec<(&str, bool)> = list.entries.iter().map(|e| (e.name.as_str(), e.is_dir)).collect();
        assert_eq!(names, [("b", true), ("z.txt", false)]);
        std::fs::write(dir.path().join("y.txt"), "y").unwrap();
        let taken =
            err(&mut server, Request::FsRename(FsRenameParams { from: path(&dir, "y.txt"), to: path(&dir, "a/z.txt"), overwrite: false }));
        assert!(taken.starts_with("FileExists: "), "{taken}");
        ok(&mut server, Request::FsRename(FsRenameParams { from: path(&dir, "y.txt"), to: path(&dir, "a/z.txt"), overwrite: true }));
        assert_eq!(std::fs::read_to_string(dir.path().join("a/z.txt")).unwrap(), "y");
        let full = err(&mut server, Request::FsDelete(FsDeleteParams { path: path(&dir, "a"), recursive: false }));
        assert!(full.starts_with("Unavailable: ") || full.starts_with("FileExists: "), "{full}");
        ok(&mut server, Request::FsDelete(FsDeleteParams { path: path(&dir, "a"), recursive: true }));
        assert!(!dir.path().join("a").exists());
    }

    #[test]
    fn find_files_matches_globs_from_the_root() {
        let (dir, mut server) = setup();
        for rel in ["a.ts", "b.js", "src/c.ts", "src/deep/d.ts", "src/e.md"] {
            let p = dir.path().join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, "").unwrap();
        }
        let find = |server: &mut Server, include: &str, exclude: Option<&str>, max: Option<u32>| -> Vec<String> {
            let params = FilesFindParams { include: include.into(), exclude: exclude.map(String::from), max_results: max };
            let result: FilesFindResult = serde_json::from_value(ok(server, Request::FilesFind(params))).unwrap();
            let root = dir.path().canonicalize().unwrap();
            result.paths.iter().map(|p| Path::new(p).strip_prefix(&root).unwrap().display().to_string()).collect()
        };
        assert_eq!(find(&mut server, "**/*.ts", None, None), ["a.ts", "src/c.ts", "src/deep/d.ts"]);
        assert_eq!(find(&mut server, "*.ts", None, None), ["a.ts"]);
        assert_eq!(find(&mut server, "**/*.{js,md}", None, None), ["b.js", "src/e.md"]);
        assert_eq!(find(&mut server, "**/*.ts", Some("src/deep/**"), None), ["a.ts", "src/c.ts"]);
        assert_eq!(find(&mut server, "**/*.ts", None, Some(1)), ["a.ts"]);
        let bad = err(&mut server, Request::FilesFind(FilesFindParams { include: "a[".into(), exclude: None, max_results: None }));
        assert!(bad.starts_with("a["), "{bad}");
    }
}
