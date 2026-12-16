//! Source control through the `git` command, as VS Code does: hooks,
//! signing, credentials and config work as they do in a terminal.

use std::collections::HashSet;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::thread;

use vstui_protocol::{ChangeKind, ScmChange, ScmRepo};

/// The status lists at most this many entries over all groups.
pub const MAX_CHANGES: usize = 5000;

pub struct Repo {
    /// The repository's top folder.
    pub root: PathBuf,
    /// Its git folder, usually `<root>/.git`.
    pub git_dir: PathBuf,
}

pub enum Found {
    Repo(Repo),
    NoRepo,
    /// The `git` command is not installed.
    NoGit,
}

/// The repository that `dir` is in.
pub fn discover(dir: &Path) -> Found {
    match output(dir, &["rev-parse", "--show-toplevel", "--absolute-git-dir"], None) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Found::NoGit,
        Ok(out) if out.status.success() => {
            let text = String::from_utf8_lossy(&out.stdout);
            let mut lines = text.lines();
            match (lines.next(), lines.next()) {
                (Some(root), Some(git_dir)) => Found::Repo(Repo { root: root.into(), git_dir: git_dir.into() }),
                _ => Found::NoRepo,
            }
        }
        _ => Found::NoRepo,
    }
}

/// Makes `dir` a repository.
pub fn init(dir: &Path) -> Result<(), String> {
    run(dir, &["init", "-q"], None).map(drop)
}

impl Repo {
    /// Lists untracked files one by one (not their folders), unless the
    /// user turned untracked files off.
    pub fn status(&self) -> Result<ScmRepo, String> {
        let untracked = if self.shows_untracked() { "--untracked-files=all" } else { "--untracked-files=no" };
        let out = run(&self.root, &["status", "--porcelain=v2", "-z", "--branch", untracked], None)?;
        Ok(parse_status(&out, &self.root))
    }

    /// False when `status.showUntrackedFiles` is `no` (or false).
    fn shows_untracked(&self) -> bool {
        // Not `run`: an unset key fails, which is no error worth a log line.
        let Ok(out) = output(&self.root, &["config", "--get", "status.showUntrackedFiles"], None) else { return true };
        let value = String::from_utf8_lossy(&out.stdout).trim().to_ascii_lowercase();
        !matches!(value.as_str(), "no" | "false" | "off" | "0")
    }

    pub fn stage(&self, paths: &[String]) -> Result<(), String> {
        self.with_paths(&["add", "-A"], paths)
    }

    /// Takes files out of the index. Works before the first commit too.
    pub fn unstage(&self, paths: &[String]) -> Result<(), String> {
        self.with_paths(&["reset", "-q"], paths)
    }

    /// Puts working tree files back to their staged version, and deletes
    /// untracked ones. Returns the absolute paths it changed.
    pub fn discard(&self, paths: &[String]) -> Result<Vec<PathBuf>, String> {
        let status = self.status()?;
        let untracked: HashSet<&str> =
            status.changes.iter().filter(|c| c.kind == ChangeKind::Untracked).map(|c| c.path.as_str()).collect();
        let (delete, restore): (Vec<String>, Vec<String>) = paths.iter().cloned().partition(|p| untracked.contains(p.as_str()));
        self.with_paths(&["restore", "--worktree"], &restore)?;
        for path in &delete {
            std::fs::remove_file(self.root.join(path)).map_err(|e| format!("{path}: {e}"))?;
        }
        Ok(paths.iter().map(|p| self.root.join(p)).collect())
    }

    /// Commits the staged changes; with `all`, stages the Changes group first.
    pub fn commit(&self, message: &str, all: bool) -> Result<(), String> {
        if all {
            let status = self.status()?;
            let paths: Vec<String> =
                status.changes.iter().flat_map(|c| std::iter::once(c.path.clone()).chain(c.orig_path.clone())).collect();
            self.stage(&paths)?;
        }
        run(&self.root, &["commit", "-q", "-m", message], None).map(drop)
    }

    /// The staged text of a file; `None` when it is not in the index (stage
    /// 0, so not for unmerged files) or not UTF-8.
    pub fn staged_text(&self, rel: &str) -> Option<String> {
        let out = output(&self.root, &["show", &format!(":0:{rel}")], None).ok()?;
        if !out.status.success() {
            return None;
        }
        String::from_utf8(out.stdout).ok()
    }

    /// Runs a command on `paths`. An empty list does nothing: no pathspec
    /// would mean every file.
    fn with_paths(&self, args: &[&str], paths: &[String]) -> Result<(), String> {
        if paths.is_empty() {
            return Ok(());
        }
        let args = [args, &["--pathspec-from-file=-", "--pathspec-file-nul"]].concat();
        run(&self.root, &args, Some(paths)).map(drop)
    }
}

/// Runs git in `dir`. Fails with git's first message line; the whole
/// output goes to stderr, the server's log.
fn run(dir: &Path, args: &[&str], paths: Option<&[String]>) -> Result<Vec<u8>, String> {
    let out = output(dir, args, paths).map_err(|e| format!("git: {e}"))?;
    if out.status.success() {
        return Ok(out.stdout);
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    eprintln!("git {}: {stdout}{stderr}", args.join(" "));
    let first = |s: &str| s.lines().map(str::trim).find(|l| !l.is_empty()).map(str::to_string);
    Err(first(&stderr).or_else(|| first(&stdout)).unwrap_or_else(|| format!("git {} failed", args[0])))
}

/// Runs git with `paths` NUL-separated on its stdin, or with no stdin: the
/// server's own stdin carries the requests and must never reach git.
fn output(dir: &Path, args: &[&str], paths: Option<&[String]>) -> io::Result<Output> {
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(dir)
        .args(args)
        // Never wait for a password.
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Reading must not rewrite the index: the watcher would see it. Only
    // here, as commands that write run hooks, which must get the
    // environment they get in a terminal.
    if matches!(args.first(), Some(&"status" | &"show")) {
        command.env("GIT_OPTIONAL_LOCKS", "0");
    }
    let Some(paths) = paths else { return command.output() };
    // A name like `*.rs` is only that name.
    command.env("GIT_LITERAL_PATHSPECS", "1");
    let mut child = command.stdin(Stdio::piped()).spawn()?;
    let mut input = Vec::new();
    for path in paths {
        input.extend_from_slice(path.as_bytes());
        input.push(0);
    }
    let mut stdin = child.stdin.take().expect("stdin is piped");
    // Written on another thread: git may fill its output pipe before it
    // reads every path.
    let writer = thread::spawn(move || stdin.write_all(&input));
    let out = child.wait_with_output();
    let _ = writer.join();
    out
}

#[derive(Clone, Copy)]
enum Group {
    Merge,
    Staged,
    Changes,
}

/// Reads `git status --porcelain=v2 -z --branch`: header lines, then one
/// record per file; a rename's old path is the record after it.
fn parse_status(out: &[u8], root: &Path) -> ScmRepo {
    let mut repo = ScmRepo {
        root: root.display().to_string(),
        branch: String::new(),
        upstream: None,
        ahead: 0,
        behind: 0,
        merge: Vec::new(),
        staged: Vec::new(),
        changes: Vec::new(),
        truncated: false,
    };
    let mut oid = String::new();
    let mut detached = false;
    let mut entries: Vec<(Group, ScmChange)> = Vec::new();
    let text = String::from_utf8_lossy(out);
    let mut records = text.split('\0');
    while let Some(record) = records.next() {
        match record.split_once(' ') {
            Some(("#", header)) => match header.split_once(' ') {
                Some(("branch.oid", value)) => oid = value.to_string(),
                Some(("branch.head", "(detached)")) => detached = true,
                Some(("branch.head", value)) => repo.branch = value.to_string(),
                Some(("branch.upstream", value)) => repo.upstream = Some(value.to_string()),
                Some(("branch.ab", value)) => {
                    for part in value.split(' ') {
                        if let Some(n) = part.strip_prefix('+') {
                            repo.ahead = n.parse().unwrap_or(0);
                        } else if let Some(n) = part.strip_prefix('-') {
                            repo.behind = n.parse().unwrap_or(0);
                        }
                    }
                }
                _ => {}
            },
            // XY sub mH mI mW hH hI path
            Some(("1", rest)) => {
                if let Some((xy, path)) = fields(rest, 8) {
                    push_xy(&mut entries, xy, path, None);
                }
            }
            // XY sub mH mI mW hH hI Xscore path, then the old path
            Some(("2", rest)) => {
                let orig = records.next();
                if let Some((xy, path)) = fields(rest, 9) {
                    push_xy(&mut entries, xy, path, orig);
                }
            }
            // XY sub m1 m2 m3 mW h1 h2 h3 path
            Some(("u", rest)) => {
                if let Some((_, path)) = fields(rest, 10) {
                    entries.push((Group::Merge, change(path, ChangeKind::Conflict, None)));
                }
            }
            Some(("?", path)) => entries.push((Group::Changes, change(path, ChangeKind::Untracked, None))),
            _ => {}
        }
    }
    if detached {
        repo.branch = oid.chars().take(8).collect();
    }
    repo.truncated = entries.len() > MAX_CHANGES;
    for (group, change) in entries.into_iter().take(MAX_CHANGES) {
        match group {
            Group::Merge => repo.merge.push(change),
            Group::Staged => repo.staged.push(change),
            Group::Changes => repo.changes.push(change),
        }
    }
    for group in [&mut repo.merge, &mut repo.staged, &mut repo.changes] {
        group.sort_by(|a, b| a.path.cmp(&b.path));
    }
    repo
}

/// The first field (XY) and the path of a record with `count` fields; the
/// path is last and may hold spaces.
fn fields(rest: &str, count: usize) -> Option<(&str, &str)> {
    let fields: Vec<&str> = rest.splitn(count, ' ').collect();
    (fields.len() == count).then(|| (fields[0], fields[count - 1]))
}

/// An entry for the index column X (staged) and the worktree column Y.
/// A rename's old path goes with the column that renamed.
fn push_xy(entries: &mut Vec<(Group, ScmChange)>, xy: &str, path: &str, orig: Option<&str>) {
    let mut columns = xy.bytes();
    for group in [Group::Staged, Group::Changes] {
        let Some(kind) = columns.next().and_then(kind_of) else { continue };
        let orig = orig.filter(|_| matches!(kind, ChangeKind::Renamed | ChangeKind::Copied)).map(str::to_string);
        entries.push((group, change(path, kind, orig)));
    }
}

fn change(path: &str, kind: ChangeKind, orig_path: Option<String>) -> ScmChange {
    ScmChange { path: path.to_string(), kind, orig_path }
}

fn kind_of(column: u8) -> Option<ChangeKind> {
    Some(match column {
        b'M' => ChangeKind::Modified,
        b'A' => ChangeKind::Added,
        b'D' => ChangeKind::Deleted,
        b'R' => ChangeKind::Renamed,
        b'C' => ChangeKind::Copied,
        b'T' => ChangeKind::TypeChanged,
        _ => return None,
    })
}

/// Test repositories: a real `git` with local identity and no signing.
#[cfg(test)]
pub(crate) mod testing {
    use std::path::Path;
    use std::process::Command;

    use tempfile::TempDir;

    /// Runs git in `dir` and returns its stdout. Panics when git fails.
    pub fn git(dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git").arg("-C").arg(dir).args(args).output().expect("git runs");
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8(out.stdout).unwrap()
    }

    /// An empty repository on branch `main`.
    pub fn repo() -> TempDir {
        let dir = tempfile::tempdir().unwrap();
        git(dir.path(), &["init", "-q", "-b", "main"]);
        for (key, value) in [("user.name", "test"), ("user.email", "test@example.com"), ("commit.gpgsign", "false")] {
            git(dir.path(), &["config", key, value]);
        }
        dir
    }

    /// A repository with `files` committed.
    pub fn repo_with(files: &[(&str, &str)]) -> TempDir {
        let dir = repo();
        for (name, text) in files {
            std::fs::write(dir.path().join(name), text).unwrap();
        }
        git(dir.path(), &["add", "-A"]);
        git(dir.path(), &["commit", "-q", "-m", "init"]);
        dir
    }
}

#[cfg(test)]
mod tests {
    use super::testing::*;
    use super::*;
    use vstui_protocol::ChangeKind::*;

    fn kinds(changes: &[ScmChange]) -> Vec<(&str, ChangeKind, Option<&str>)> {
        changes.iter().map(|c| (c.path.as_str(), c.kind, c.orig_path.as_deref())).collect()
    }

    const H: &str = "0123456789abcdef0123456789abcdef01234567";

    #[test]
    fn parse_status_groups_and_kinds() {
        let out = [
            "# branch.oid 1234567890abcdef1234567890abcdef12345678".to_string(),
            "# branch.head main".into(),
            "# branch.upstream origin/main".into(),
            "# branch.ab +2 -1".into(),
            format!("1 .M N... 100644 100644 100644 {H} {H} z.txt"),
            format!("1 A. N... 000000 100644 100644 {H} {H} new.rs"),
            format!("1 MM N... 100644 100644 100644 {H} {H} both of.txt"),
            format!("2 R. N... 100644 100644 100644 {H} {H} R100 renamed.txt\0old.txt"),
            format!("u UU N... 100644 100644 100644 100644 {H} {H} {H} conflict.txt"),
            "? n.txt".into(),
        ]
        .join("\0")
            + "\0";
        let repo = parse_status(out.as_bytes(), Path::new("/r"));
        assert_eq!(repo.root, "/r");
        assert_eq!((repo.branch.as_str(), repo.upstream.as_deref(), repo.ahead, repo.behind), ("main", Some("origin/main"), 2, 1));
        assert_eq!(kinds(&repo.merge), vec![("conflict.txt", Conflict, None)]);
        assert_eq!(kinds(&repo.staged), vec![("both of.txt", Modified, None), ("new.rs", Added, None), ("renamed.txt", Renamed, Some("old.txt"))]);
        assert_eq!(kinds(&repo.changes), vec![("both of.txt", Modified, None), ("n.txt", Untracked, None), ("z.txt", Modified, None)]);
        assert!(!repo.truncated);
    }

    #[test]
    fn parse_status_detached_and_initial() {
        let detached = parse_status(b"# branch.oid 1234567890abcdef1234567890abcdef12345678\0# branch.head (detached)\0", Path::new("/r"));
        assert_eq!(detached.branch, "12345678");
        let initial = parse_status(b"# branch.oid (initial)\0# branch.head main\0", Path::new("/r"));
        assert_eq!((initial.branch.as_str(), initial.upstream, initial.ahead, initial.behind), ("main", None, 0, 0));
    }

    #[test]
    fn parse_status_caps_entries() {
        let out: String = (0..MAX_CHANGES + 1).map(|i| format!("? f{i:05}.txt\0")).collect();
        let repo = parse_status(out.as_bytes(), Path::new("/r"));
        assert_eq!(repo.changes.len(), MAX_CHANGES);
        assert!(repo.truncated);
    }

    /// The id git gives empty content.
    const EMPTY_BLOB: &str = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";

    #[test]
    fn git_never_reads_server_stdin() {
        // In a copy of this test binary whose stdin holds bytes, as the
        // server's stdin holds requests, git must still read nothing.
        if std::env::var_os("VSTUI_STDIN_PROBE").is_some() {
            let dir = tempfile::tempdir().unwrap();
            let out = run(dir.path(), &["hash-object", "--stdin"], None).unwrap();
            println!("hash={}", String::from_utf8(out).unwrap().trim());
            return;
        }
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "git::tests::git_never_reads_server_stdin", "--nocapture", "--test-threads=1"])
            .env("VSTUI_STDIN_PROBE", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(b"{\"jsonrpc\":\"2.0\"}\n").unwrap();
        let out = child.wait_with_output().unwrap();
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(stdout.contains(&format!("hash={EMPTY_BLOB}")), "{stdout}");
    }

    #[test]
    fn status_does_not_touch_index() {
        let dir = repo_with(&[("a.txt", "a\n")]);
        let path = dir.path().join("a.txt");
        // Same bytes, new modification time: a status that may lock would refresh the index.
        std::thread::sleep(std::time::Duration::from_millis(1100));
        std::fs::write(&path, "a\n").unwrap();
        let index = dir.path().join(".git/index");
        let before = std::fs::read(&index).unwrap();
        let Found::Repo(repo) = discover(dir.path()) else { panic!("no repo") };
        let status = repo.status().unwrap();
        assert!(status.changes.is_empty(), "{:?}", status.changes);
        assert_eq!(std::fs::read(&index).unwrap(), before);
    }

    #[cfg(unix)]
    #[test]
    fn commit_hooks_see_a_plain_environment() {
        use std::os::unix::fs::PermissionsExt;
        let dir = repo_with(&[("a.txt", "a\n")]);
        let out = tempfile::tempdir().unwrap();
        let seen = out.path().join("env.txt");
        let hook = dir.path().join(".git/hooks/pre-commit");
        std::fs::write(&hook, format!("#!/bin/sh\nenv > '{}'\n", seen.display())).unwrap();
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(dir.path().join("a.txt"), "b\n").unwrap();
        let Found::Repo(repo) = discover(dir.path()) else { panic!("no repo") };
        repo.commit("hooked", true).unwrap();
        let env = std::fs::read_to_string(&seen).expect("the hook ran");
        assert!(!env.contains("GIT_LITERAL_PATHSPECS"), "{env}");
        assert!(!env.contains("GIT_OPTIONAL_LOCKS"), "{env}");
    }

    #[test]
    fn status_respects_show_untracked_files_no() {
        // A dotfiles repository in the home folder often sets this; listing
        // every home file instead would be slow and huge.
        let dir = repo_with(&[("a.txt", "a\n")]);
        git(dir.path(), &["config", "status.showUntrackedFiles", "no"]);
        std::fs::write(dir.path().join("a.txt"), "b\n").unwrap();
        std::fs::write(dir.path().join("new.txt"), "n\n").unwrap();
        let Found::Repo(repo) = discover(dir.path()) else { panic!("no repo") };
        let status = repo.status().unwrap();
        let paths: Vec<&str> = status.changes.iter().map(|c| c.path.as_str()).collect();
        assert_eq!(paths, ["a.txt"]);
    }

    #[test]
    fn discover_finds_the_top_from_a_subfolder() {
        let dir = repo_with(&[("a.txt", "a\n")]);
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        let Found::Repo(repo) = discover(&dir.path().join("sub")) else { panic!("no repo") };
        assert_eq!(repo.root, dir.path().canonicalize().unwrap());
        assert_eq!(repo.git_dir, dir.path().canonicalize().unwrap().join(".git"));
        assert!(matches!(discover(tempfile::tempdir().unwrap().path()), Found::NoRepo));
    }

    #[test]
    fn staged_text_reads_the_index() {
        let dir = repo_with(&[("a.txt", "a\n")]);
        std::fs::write(dir.path().join("a.txt"), "b\n").unwrap();
        let Found::Repo(repo) = discover(dir.path()) else { panic!("no repo") };
        assert_eq!(repo.staged_text("a.txt").as_deref(), Some("a\n"));
        assert_eq!(repo.staged_text("missing.txt"), None);
    }
}
