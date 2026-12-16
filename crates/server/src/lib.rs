//! The vstui server: owns files and buffers, answers UI requests.

use std::collections::HashMap;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{Receiver, Sender};

use serde_json::Value;
use vstui_core::buffer::Buffer;
use vstui_core::document::{DiskChange, Document};
use vstui_protocol::*;

mod commands;
mod files;
mod fs;
mod globs;
mod watch;
mod workspace;

use files::FileIndex;
use globs::PathFilter;
use vstui_core::search::Matcher;

/// What the main loop handles, one at a time.
#[derive(Debug)]
pub enum Event {
    /// One line of input: a JSON-RPC request.
    Request(String),
    /// Paths under the workspace changed on disk.
    FsChanged(Vec<PathBuf>),
    /// The input ended.
    Closed,
}

pub struct Server {
    root: PathBuf,
    docs: HashMap<u32, Document>,
    next_id: u32,
    files: FileIndex,
    /// Where watcher events go; `None` means the folder is not watched.
    events: Option<Sender<Event>>,
    watcher: Option<watch::Watching>,
}

/// What the main loop does after a request.
#[derive(Debug, PartialEq, Eq)]
pub enum Flow {
    Continue,
    Exit,
}

impl Server {
    pub fn new(root: PathBuf) -> Self {
        Self { files: FileIndex::new(root.clone()), root, docs: HashMap::new(), next_id: 1, events: None, watcher: None }
    }

    /// A server that watches its root, from `initialize` on, and sends the
    /// changes to `events`.
    pub fn with_watch(root: PathBuf, events: Sender<Event>) -> Self {
        Self { events: Some(events), ..Self::new(root) }
    }

    /// Handles changed paths: forgets the file list, reloads open buffers
    /// without unsaved changes, and reports buffers with unsaved changes.
    /// A buffer is checked when its file or a folder above it changed.
    pub fn fs_changed(&mut self, paths: &[PathBuf]) -> FsChangedParams {
        self.files.invalidate();
        let paths: Vec<PathBuf> = paths.iter().map(|p| real_path(p)).collect();
        let mut ids: Vec<u32> = self.docs.keys().copied().collect();
        ids.sort_unstable();
        let mut buffers = Vec::new();
        let mut conflicts = Vec::new();
        for id in ids {
            let Some(doc) = self.docs.get_mut(&id) else { continue };
            if !paths.iter().any(|p| doc.path().starts_with(p)) {
                continue;
            }
            match doc.check_disk() {
                DiskChange::None => {}
                DiskChange::Reloaded => buffers.push(state(id, doc)),
                DiskChange::Conflict => conflicts.push(id),
            }
        }
        FsChangedParams { paths: paths.iter().map(|p| p.display().to_string()).collect(), buffers, conflicts }
    }

    pub fn handle(&mut self, request: Request) -> (Result<Value, RpcError>, Flow) {
        let flow = if matches!(request, Request::Shutdown(_)) { Flow::Exit } else { Flow::Continue };
        let result = match request {
            Request::Initialize(p) => self.initialize(p).and_then(json),
            Request::FsList(p) => {
                let path = self.resolve(&p.path);
                fs::list(&path).map_err(|e| io_error(&path, e)).and_then(|entries| json(FsListResult { entries }))
            }
            Request::FilesSearch(p) => json(self.files.search(&p.query, p.limit as usize)),
            Request::WorkspaceSearch(p) => json(self.workspace_search(p)),
            Request::WorkspaceReplace(p) => self.workspace_replace(p).and_then(json),
            Request::BufferOpen(p) => self.open(p).and_then(json),
            Request::BufferCommand(p) => self.doc(p.buffer_id).and_then(|(id, doc)| {
                commands::apply(doc, p.command);
                json(state(id, doc))
            }),
            Request::BufferFind(p) => self.doc(p.buffer_id).and_then(|(id, doc)| {
                commands::find(doc, p.action);
                json(state(id, doc))
            }),
            Request::BufferCopy(p) => self.doc(p.buffer_id).and_then(|(id, doc)| {
                let (text, linewise) = doc.buffer().copy_text();
                if p.cut {
                    doc.edit(Buffer::cut);
                }
                json(CopyResult { text, linewise, state: state(id, doc) })
            }),
            Request::BufferSave(p) => self.doc(p.buffer_id).and_then(|(id, doc)| {
                doc.save().map_err(|e| io_error(doc.path(), e))?;
                json(state(id, doc))
            }),
            Request::BufferClose(p) => match self.docs.remove(&p.buffer_id) {
                Some(_) => json(Empty {}),
                None => Err(unknown_buffer(p.buffer_id)),
            },
            Request::Shutdown(_) => json(Empty {}),
        };
        (result, flow)
    }

    fn initialize(&mut self, params: InitializeParams) -> Result<InitializeResult, RpcError> {
        let root = params.root.map(PathBuf::from).unwrap_or_else(|| self.root.clone());
        self.root = root.canonicalize().map_err(|e| io_error(&root, e))?;
        self.files.set_root(self.root.clone());
        if let Some(events) = &self.events {
            self.watcher = Some(watch::start(self.root.clone(), events.clone()));
        }
        Ok(InitializeResult { root: self.root.display().to_string(), server_version: env!("CARGO_PKG_VERSION").into() })
    }

    fn workspace_search(&mut self, params: WorkspaceSearchParams) -> WorkspaceSearchResult {
        let failed = |error: String| WorkspaceSearchResult { files: Vec::new(), match_count: 0, truncated: false, error: Some(error) };
        if params.query.text.is_empty() {
            return WorkspaceSearchResult { files: Vec::new(), match_count: 0, truncated: false, error: None };
        }
        let matcher = match Matcher::new(&commands::query_of(params.query)) {
            Ok(m) => m,
            Err(e) => return failed(e),
        };
        let filter = match PathFilter::new(&params.include, &params.exclude) {
            Ok(f) => f,
            Err(e) => return failed(e),
        };
        let open: HashMap<String, String> =
            self.open_by_rel().into_iter().map(|(rel, id)| (rel, self.docs[&id].buffer().text().to_string())).collect();
        let files: Vec<&str> = self.files.files().iter().map(String::as_str).filter(|f| filter.allows(f)).collect();
        workspace::search(&self.root, &files, &open, &matcher)
    }

    /// Replaces every match in the workspace. An open buffer is edited as
    /// one undo step and left unsaved; a closed file is rewritten.
    fn workspace_replace(&mut self, params: WorkspaceReplaceParams) -> Result<WorkspaceReplaceResult, RpcError> {
        let bad = |message: String| RpcError { code: RpcError::SERVER, message };
        let matcher = Matcher::new(&commands::query_of(params.query)).map_err(bad)?;
        let filter = PathFilter::new(&params.include, &params.exclude).map_err(bad)?;
        let open = self.open_by_rel();
        let files: Vec<String> = self.files.files().iter().filter(|f| filter.allows(f)).cloned().collect();
        let mut result = WorkspaceReplaceResult { replaced: 0, files: 0, buffers: Vec::new(), errors: Vec::new() };
        for rel in files {
            let count = match open.get(&rel).and_then(|id| self.docs.get_mut(id).map(|doc| (*id, doc))) {
                Some((id, doc)) => {
                    let all = matcher.replacements(doc.buffer().text(), &params.replacement);
                    let count = all.len();
                    if count > 0 {
                        doc.edit(|b| {
                            b.replace_ranges(all);
                            b.collapse_to_primary();
                        });
                        result.buffers.push(state(id, doc));
                    }
                    count
                }
                None => match workspace::replace_file(&self.root.join(&rel), &matcher, &params.replacement) {
                    Ok(count) => count,
                    Err(e) => {
                        result.errors.push(format!("{rel}: {e}"));
                        0
                    }
                },
            };
            if count > 0 {
                result.replaced += count as u32;
                result.files += 1;
            }
        }
        Ok(result)
    }

    /// Open buffers by their path relative to the workspace, written as
    /// the file list writes it.
    fn open_by_rel(&self) -> HashMap<String, u32> {
        let root = real_path(&self.root);
        self.docs
            .iter()
            .filter_map(|(&id, doc)| {
                let rel = doc.path().strip_prefix(&root).ok()?;
                Some((rel.to_string_lossy().replace('\\', "/"), id))
            })
            .collect()
    }

    fn open(&mut self, params: OpenParams) -> Result<BufferState, RpcError> {
        // Watcher events name real paths, so a buffer keeps its file's real path.
        let path = real_path(&self.resolve(&params.path));
        if let Some((&id, doc)) = self.docs.iter().find(|(_, d)| d.path() == path) {
            return Ok(state(id, doc));
        }
        let mut doc = Document::open(&path).map_err(|e| io_error(&path, e))?;
        doc.resize(params.width as usize, params.height as usize);
        let id = self.next_id;
        self.next_id += 1;
        let result = state(id, &doc);
        self.docs.insert(id, doc);
        Ok(result)
    }

    fn doc(&mut self, id: u32) -> Result<(u32, &mut Document), RpcError> {
        self.docs.get_mut(&id).map(|d| (id, d)).ok_or_else(|| unknown_buffer(id))
    }

    fn resolve(&self, path: &str) -> PathBuf {
        let path = Path::new(path);
        if path.is_absolute() { path.to_path_buf() } else { self.root.join(path) }
    }
}

/// `path` with symlinks resolved. A file that does not exist yet gets its
/// folder resolved; a missing folder leaves the path as it is.
fn real_path(path: &Path) -> PathBuf {
    if let Ok(real) = path.canonicalize() {
        return real;
    }
    match (path.parent(), path.file_name()) {
        (Some(parent), Some(name)) => parent.canonicalize().map_or_else(|_| path.to_path_buf(), |p| p.join(name)),
        _ => path.to_path_buf(),
    }
}

/// Numbers the states, in the order the server makes them.
static STATE_SEQ: AtomicU32 = AtomicU32::new(1);

fn state(id: u32, doc: &Document) -> BufferState {
    let buffer = doc.buffer();
    let head = buffer.primary().head;
    let frame = doc.frame();
    BufferState {
        buffer_id: id,
        seq: STATE_SEQ.fetch_add(1, Ordering::Relaxed),
        path: doc.path().display().to_string(),
        language: doc.lang().map(|l| l.name().to_string()),
        dirty: buffer.is_dirty(),
        cursor_line: buffer.text().char_to_line(head) as u32 + 1,
        cursor_col: buffer.col_at(head) as u32 + 1,
        cursor_count: buffer.selections().len() as u32,
        find: doc.find_status().map(|f| FindStatus {
            match_count: f.count as u32,
            current: f.current.map(|c| c as u32),
            error: f.error,
        }),
        frame: Frame {
            top: frame.top as u32,
            left: frame.left as u32,
            line_count: frame.line_count as u32,
            lines: frame
                .lines
                .into_iter()
                .map(|l| RenderLine {
                    number: l.number as u32,
                    text: l.text,
                    spans: l
                        .spans
                        .into_iter()
                        .map(|s| StyleSpan { start: s.start as u32, end: s.end as u32, style: s.style.to_string() })
                        .collect(),
                    selections: cell_ranges(l.selections),
                    matches: cell_ranges(l.matches),
                })
                .collect(),
            cursors: frame
                .cursors
                .into_iter()
                .map(|c| CursorCell { row: c.row as u32, col: c.col as u32, primary: c.primary })
                .collect(),
        },
    }
}

fn cell_ranges(ranges: Vec<(usize, usize)>) -> Vec<CellRange> {
    ranges.into_iter().map(|(a, b)| CellRange { start: a as u32, end: b as u32 }).collect()
}

fn json(value: impl serde::Serialize) -> Result<Value, RpcError> {
    serde_json::to_value(value).map_err(|e| RpcError { code: RpcError::SERVER, message: e.to_string() })
}

fn io_error(path: &Path, e: io::Error) -> RpcError {
    RpcError { code: RpcError::SERVER, message: format!("{}: {e}", path.display()) }
}

fn unknown_buffer(id: u32) -> RpcError {
    RpcError { code: RpcError::SERVER, message: format!("no open buffer with id {id}") }
}

/// Reads one JSON request per line and writes one response per line until
/// `shutdown` or end of input. Nothing is watched.
pub fn run(server: &mut Server, input: impl BufRead, mut output: impl Write) -> io::Result<()> {
    for line in input.lines() {
        if step(server, Event::Request(line?), &mut output)? == Flow::Exit {
            break;
        }
    }
    Ok(())
}

/// Sends each input line as `Event::Request`, then `Event::Closed`.
pub fn read_requests(input: impl BufRead, tx: Sender<Event>) {
    for line in input.lines() {
        let Ok(line) = line else { break };
        if tx.send(Event::Request(line)).is_err() {
            return;
        }
    }
    let _ = tx.send(Event::Closed);
}

/// Handles events in order: answers requests and sends a notification for
/// each file change. Stops after `shutdown` or when the input closes.
pub fn serve(server: &mut Server, events: Receiver<Event>, mut output: impl Write) -> io::Result<()> {
    for event in events {
        if step(server, event, &mut output)? == Flow::Exit {
            break;
        }
    }
    Ok(())
}

/// Handles one event and writes what it produces.
fn step(server: &mut Server, event: Event, output: &mut impl Write) -> io::Result<Flow> {
    let (line, flow) = match event {
        Event::Request(line) if line.trim().is_empty() => return Ok(Flow::Continue),
        Event::Request(line) => reply_to(server, &line),
        Event::FsChanged(paths) => (notification(Notification::FsChanged(server.fs_changed(&paths))), Flow::Continue),
        Event::Closed => return Ok(Flow::Exit),
    };
    writeln!(output, "{line}")?;
    output.flush()?;
    Ok(flow)
}

fn notification(notification: Notification) -> String {
    let mut value = serde_json::to_value(notification).expect("notifications serialize");
    value["jsonrpc"] = Value::from("2.0");
    value.to_string()
}

fn reply_to(server: &mut Server, line: &str) -> (String, Flow) {
    let value: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(e) => return (error_reply(None, RpcError::PARSE, e.to_string()), Flow::Continue),
    };
    let id = value.get("id").and_then(Value::as_u64);
    let incoming: Incoming = match serde_json::from_value(value) {
        Ok(m) => m,
        Err(e) => return (error_reply(id, RpcError::INVALID_REQUEST, e.to_string()), Flow::Continue),
    };
    let (result, flow) = server.handle(incoming.request);
    let reply = match result {
        Ok(result) => serde_json::to_string(&Response { jsonrpc: "2.0", id: incoming.id, result }),
        Err(error) => serde_json::to_string(&ErrorResponse { jsonrpc: "2.0", id: Some(incoming.id), error }),
    };
    (reply.expect("JSON values serialize"), flow)
}

fn error_reply(id: Option<u64>, code: i32, message: String) -> String {
    serde_json::to_string(&ErrorResponse { jsonrpc: "2.0", id, error: RpcError { code, message } }).expect("errors serialize")
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn setup() -> (TempDir, Server) {
        let dir = tempfile::tempdir().unwrap();
        let server = Server::new(dir.path().to_path_buf());
        (dir, server)
    }

    fn ok(server: &mut Server, request: Request) -> Value {
        server.handle(request).0.expect("request succeeds")
    }

    fn open(server: &mut Server, path: &Path) -> BufferState {
        let v = ok(server, Request::BufferOpen(OpenParams { path: path.display().to_string(), width: 40, height: 10 }));
        serde_json::from_value(v).unwrap()
    }

    fn command(server: &mut Server, id: u32, command: EditorCommand) -> BufferState {
        let v = ok(server, Request::BufferCommand(CommandParams { buffer_id: id, command }));
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn initialize_reports_root() {
        let (dir, mut server) = setup();
        let v = ok(&mut server, Request::Initialize(InitializeParams { root: None }));
        let result: InitializeResult = serde_json::from_value(v).unwrap();
        assert_eq!(PathBuf::from(result.root), dir.path().canonicalize().unwrap());
    }

    #[test]
    fn initialize_can_switch_root() {
        let (_dir, mut server) = setup();
        let other = tempfile::tempdir().unwrap();
        let v = ok(&mut server, Request::Initialize(InitializeParams { root: Some(other.path().display().to_string()) }));
        let result: InitializeResult = serde_json::from_value(v).unwrap();
        assert_eq!(PathBuf::from(result.root), other.path().canonicalize().unwrap());
    }

    #[test]
    fn fs_list_puts_folders_first_and_hides_git() {
        let (dir, mut server) = setup();
        std::fs::create_dir(dir.path().join(".git")).unwrap();
        std::fs::create_dir(dir.path().join("src")).unwrap();
        std::fs::write(dir.path().join("b.txt"), "").unwrap();
        std::fs::write(dir.path().join("A.md"), "").unwrap();
        let v = ok(&mut server, Request::FsList(FsListParams { path: dir.path().display().to_string() }));
        let result: FsListResult = serde_json::from_value(v).unwrap();
        let names: Vec<(&str, bool)> = result.entries.iter().map(|e| (e.name.as_str(), e.is_dir)).collect();
        assert_eq!(names, vec![("src", true), ("A.md", false), ("b.txt", false)]);
    }

    #[test]
    fn files_search_uses_the_initialized_root() {
        let (_dir, mut server) = setup();
        let other = tempfile::tempdir().unwrap();
        std::fs::create_dir(other.path().join("src")).unwrap();
        std::fs::write(other.path().join("src/lib.rs"), "").unwrap();
        ok(&mut server, Request::Initialize(InitializeParams { root: Some(other.path().display().to_string()) }));
        let v = ok(&mut server, Request::FilesSearch(FilesSearchParams { query: "lib".into(), limit: 10 }));
        let result: FilesSearchResult = serde_json::from_value(v).unwrap();
        assert_eq!(result.items, [FileMatch { path: "src/lib.rs".into(), indices: vec![4, 5, 6] }]);
    }

    fn write(path: &Path, text: &str) {
        std::fs::write(path, text).unwrap();
    }

    #[test]
    fn fs_changed_reloads_clean_buffer() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        write(&path, "one");
        let id = open(&mut server, &path).buffer_id;
        write(&path, "two");
        let changed = server.fs_changed(std::slice::from_ref(&path));
        assert_eq!(changed.paths, [path.canonicalize().unwrap().display().to_string()]);
        assert_eq!(changed.buffers.len(), 1);
        assert_eq!((changed.buffers[0].buffer_id, changed.buffers[0].frame.lines[0].text.as_str()), (id, "two"));
        assert!(!changed.buffers[0].dirty);
        assert!(changed.conflicts.is_empty());
    }

    #[test]
    fn fs_changed_on_a_parent_folder_checks_the_buffer() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        write(&path, "one");
        open(&mut server, &path);
        write(&path, "two");
        assert_eq!(server.fs_changed(&[dir.path().to_path_buf()]).buffers.len(), 1);
    }

    #[test]
    fn fs_changed_reports_dirty_buffer_as_conflict() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        write(&path, "one");
        let id = open(&mut server, &path).buffer_id;
        command(&mut server, id, EditorCommand::Insert { text: "x".into() });
        write(&path, "two");
        let changed = server.fs_changed(std::slice::from_ref(&path));
        assert_eq!(changed.conflicts, [id]);
        assert!(changed.buffers.is_empty());
        let state = command(&mut server, id, EditorCommand::Move { motion: MotionKind::Left, extend: false });
        assert_eq!(state.frame.lines[0].text, "xone");
    }

    #[test]
    fn own_save_is_not_a_change() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        write(&path, "one");
        let id = open(&mut server, &path).buffer_id;
        command(&mut server, id, EditorCommand::Insert { text: "x".into() });
        ok(&mut server, Request::BufferSave(BufferRef { buffer_id: id }));
        let changed = server.fs_changed(std::slice::from_ref(&path));
        assert!(changed.buffers.is_empty() && changed.conflicts.is_empty());
    }

    #[test]
    fn typing_right_after_own_save_is_not_a_conflict() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        write(&path, "one");
        let id = open(&mut server, &path).buffer_id;
        command(&mut server, id, EditorCommand::Insert { text: "x".into() });
        ok(&mut server, Request::BufferSave(BufferRef { buffer_id: id }));
        command(&mut server, id, EditorCommand::Insert { text: "y".into() });
        let changed = server.fs_changed(std::slice::from_ref(&path));
        assert!(changed.conflicts.is_empty(), "the save's own event is not an outside change");
    }

    #[test]
    fn a_conflict_is_reported_once_per_outside_change() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        write(&path, "one");
        let id = open(&mut server, &path).buffer_id;
        command(&mut server, id, EditorCommand::Insert { text: "x".into() });
        write(&path, "two");
        assert_eq!(server.fs_changed(std::slice::from_ref(&path)).conflicts, [id]);
        assert!(server.fs_changed(&[dir.path().to_path_buf()]).conflicts.is_empty());
        write(&path, "three");
        assert_eq!(server.fs_changed(std::slice::from_ref(&path)).conflicts, [id]);
    }

    #[test]
    fn mixed_line_endings_on_disk_are_not_a_change() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        write(&path, "a\r\nb\nc\n");
        let id = open(&mut server, &path).buffer_id;
        let changed = server.fs_changed(std::slice::from_ref(&path));
        assert!(changed.buffers.is_empty() && changed.conflicts.is_empty());
        command(&mut server, id, EditorCommand::Insert { text: "x".into() });
        assert!(server.fs_changed(std::slice::from_ref(&path)).conflicts.is_empty());
    }

    #[test]
    fn file_opened_through_a_symlink_follows_outside_changes() {
        let (dir, mut server) = setup();
        let real = dir.path().join("real");
        std::fs::create_dir(&real).unwrap();
        write(&real.join("a.txt"), "one");
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        open(&mut server, &link.join("a.txt"));
        write(&real.join("a.txt"), "two");
        let changed = server.fs_changed(&[real.canonicalize().unwrap().join("a.txt")]);
        assert_eq!(changed.buffers.len(), 1);
    }

    #[test]
    fn one_file_under_two_paths_is_one_buffer() {
        let (dir, mut server) = setup();
        let real = dir.path().join("real");
        std::fs::create_dir(&real).unwrap();
        write(&real.join("a.txt"), "one");
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let a = open(&mut server, &link.join("a.txt")).buffer_id;
        let b = open(&mut server, &real.join("a.txt")).buffer_id;
        assert_eq!(a, b);
    }

    #[test]
    fn deleted_file_is_left_alone() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        write(&path, "one");
        open(&mut server, &path);
        std::fs::remove_file(&path).unwrap();
        let changed = server.fs_changed(std::slice::from_ref(&path));
        assert!(changed.buffers.is_empty() && changed.conflicts.is_empty());
    }

    #[test]
    fn fs_changed_invalidates_file_index() {
        let (dir, mut server) = setup();
        let search = |server: &mut Server| -> u32 {
            let v = ok(server, Request::FilesSearch(FilesSearchParams { query: String::new(), limit: 10 }));
            serde_json::from_value::<FilesSearchResult>(v).unwrap().total
        };
        assert_eq!(search(&mut server), 0);
        let path = dir.path().join("new.txt");
        write(&path, "");
        server.fs_changed(&[path]);
        assert_eq!(search(&mut server), 1);
    }

    #[test]
    fn serve_writes_notifications_between_replies() {
        let (dir, mut server) = setup();
        let (tx, rx) = std::sync::mpsc::channel();
        tx.send(Event::FsChanged(vec![dir.path().join("x")])).unwrap();
        tx.send(Event::Request(r#"{"jsonrpc":"2.0","id":1,"method":"shutdown","params":{}}"#.into())).unwrap();
        let mut out = Vec::new();
        serve(&mut server, rx, &mut out).unwrap();
        let lines: Vec<Value> = String::from_utf8(out).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0]["jsonrpc"], "2.0");
        assert_eq!(lines[0]["method"], "fs/changed");
        assert!(lines[0].get("id").is_none());
        assert_eq!(lines[0]["params"]["paths"][0], dir.path().canonicalize().unwrap().join("x").display().to_string());
        assert_eq!(lines[1]["id"], 1);
    }

    #[test]
    fn serve_stops_when_input_closes() {
        let (_dir, mut server) = setup();
        let (tx, rx) = std::sync::mpsc::channel();
        let _watcher_side = tx.clone();
        tx.send(Event::Closed).unwrap();
        serve(&mut server, rx, Vec::new()).unwrap();
    }

    #[test]
    fn initialize_starts_watching_the_root() {
        let dir = tempfile::tempdir().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let mut server = Server::with_watch(dir.path().to_path_buf(), tx);
        ok(&mut server, Request::Initialize(InitializeParams { root: None }));
        std::thread::sleep(std::time::Duration::from_millis(200));
        write(&dir.path().join("new.txt"), "x");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            match rx.recv_timeout(left) {
                Ok(Event::FsChanged(paths)) if paths.iter().any(|p| p.ends_with("new.txt")) => break,
                Ok(_) => continue,
                Err(e) => panic!("no change event for new.txt: {e}"),
            }
        }
    }

    #[test]
    fn open_returns_first_screen() {
        let (dir, mut server) = setup();
        let path = dir.path().join("main.rs");
        std::fs::write(&path, "fn main() {}\n").unwrap();
        let state = open(&mut server, &path);
        assert_eq!(state.language.as_deref(), Some("rust"));
        assert_eq!(state.frame.lines[0].text, "fn main() {}");
        assert_eq!(state.frame.line_count, 2);
        assert!(state.frame.lines[0].spans.iter().any(|s| s.style == "keyword"));
        assert_eq!((state.cursor_line, state.cursor_col), (1, 1));
    }

    #[test]
    fn opening_the_same_file_twice_reuses_the_buffer() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        let first = open(&mut server, &path);
        let second = open(&mut server, &path);
        assert_eq!(first.buffer_id, second.buffer_id);
    }

    #[test]
    fn relative_path_is_resolved_against_root() {
        let (dir, mut server) = setup();
        std::fs::write(dir.path().join("rel.txt"), "hello").unwrap();
        let v = ok(&mut server, Request::BufferOpen(OpenParams { path: "rel.txt".into(), width: 40, height: 10 }));
        let state: BufferState = serde_json::from_value(v).unwrap();
        assert_eq!(state.frame.lines[0].text, "hello");
    }

    #[test]
    fn commands_edit_and_save_writes_file() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        std::fs::write(&path, "world").unwrap();
        let id = open(&mut server, &path).buffer_id;
        let state = command(&mut server, id, EditorCommand::Insert { text: "hello ".into() });
        assert!(state.dirty);
        assert_eq!(state.cursor_col, 7);
        let v = ok(&mut server, Request::BufferSave(BufferRef { buffer_id: id }));
        let saved: BufferState = serde_json::from_value(v).unwrap();
        assert!(!saved.dirty);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "hello world");
    }

    #[test]
    fn pasted_crlf_becomes_lf() {
        let (dir, mut server) = setup();
        let id = open(&mut server, &dir.path().join("p.txt")).buffer_id;
        let state = command(&mut server, id, EditorCommand::Insert { text: "a\r\nb".into() });
        assert_eq!(state.frame.lines.len(), 2);
        assert_eq!(state.frame.lines[1].text, "b");
    }

    #[test]
    fn copy_returns_text_and_cut_removes_it() {
        let (dir, mut server) = setup();
        let path = dir.path().join("c.txt");
        std::fs::write(&path, "one\ntwo\n").unwrap();
        let id = open(&mut server, &path).buffer_id;
        let v = ok(&mut server, Request::BufferCopy(CopyParams { buffer_id: id, cut: false }));
        let copied: CopyResult = serde_json::from_value(v).unwrap();
        assert_eq!((copied.text.as_str(), copied.linewise), ("one\n", true));
        assert_eq!(copied.state.frame.lines[0].text, "one");
        assert!(!copied.state.dirty);

        let v = ok(&mut server, Request::BufferCopy(CopyParams { buffer_id: id, cut: true }));
        let cut: CopyResult = serde_json::from_value(v).unwrap();
        assert_eq!(cut.text, "one\n");
        assert_eq!(cut.state.frame.lines[0].text, "two");
        assert!(cut.state.dirty);
    }

    #[test]
    fn paste_command_spreads_over_cursors() {
        let (dir, mut server) = setup();
        let path = dir.path().join("p.txt");
        std::fs::write(&path, "a\nb\n").unwrap();
        let id = open(&mut server, &path).buffer_id;
        command(&mut server, id, EditorCommand::AddCursorBelow);
        let state = command(&mut server, id, EditorCommand::Paste { text: "1\r\n2".into(), linewise: false });
        let texts: Vec<&str> = state.frame.lines.iter().map(|l| l.text.as_str()).collect();
        assert_eq!(texts[..2], ["1a", "2b"]);
    }

    fn find(server: &mut Server, id: u32, action: FindAction) -> BufferState {
        let v = ok(server, Request::BufferFind(FindParams { buffer_id: id, action }));
        serde_json::from_value(v).unwrap()
    }

    fn query(text: &str) -> FindQuery {
        FindQuery { text: text.into(), regex: false, case_sensitive: false, whole_word: false }
    }

    fn open_text(server: &mut Server, dir: &TempDir, text: &str) -> u32 {
        let path = dir.path().join("f.txt");
        std::fs::write(&path, text).unwrap();
        open(server, &path).buffer_id
    }

    #[test]
    fn find_search_reports_count_and_selects() {
        let (dir, mut server) = setup();
        let id = open_text(&mut server, &dir, "ab ab");
        let state = find(&mut server, id, FindAction::Search { query: query("ab") });
        assert_eq!(state.find, Some(FindStatus { match_count: 2, current: Some(1), error: None }));
        assert_eq!(state.frame.lines[0].matches, [CellRange { start: 0, end: 2 }, CellRange { start: 3, end: 5 }]);
        let state = find(&mut server, id, FindAction::Next);
        assert_eq!(state.find.unwrap().current, Some(2));
        let state = find(&mut server, id, FindAction::Previous);
        assert_eq!(state.find.unwrap().current, Some(1));
    }

    #[test]
    fn find_replace_edits_buffer() {
        let (dir, mut server) = setup();
        let id = open_text(&mut server, &dir, "ab ab ab");
        find(&mut server, id, FindAction::Search { query: query("ab") });
        let state = find(&mut server, id, FindAction::Replace { replacement: "X".into() });
        assert_eq!(state.frame.lines[0].text, "X ab ab");
        let state = find(&mut server, id, FindAction::ReplaceAll { replacement: "Y".into() });
        assert_eq!(state.frame.lines[0].text, "X Y Y");
        assert!(state.dirty);
        assert_eq!(state.find.unwrap().match_count, 0);
    }

    #[test]
    fn find_select_all_adds_cursors() {
        let (dir, mut server) = setup();
        let id = open_text(&mut server, &dir, "ab ab ab");
        find(&mut server, id, FindAction::Search { query: query("ab") });
        assert_eq!(find(&mut server, id, FindAction::SelectAll).cursor_count, 3);
    }

    #[test]
    fn find_bad_regex_reports_error() {
        let (dir, mut server) = setup();
        let id = open_text(&mut server, &dir, "(ab");
        let state = find(&mut server, id, FindAction::Search { query: FindQuery { regex: true, ..query("(") } });
        let status = state.find.unwrap();
        assert_eq!(status.match_count, 0);
        assert!(status.error.is_some());
    }

    #[test]
    fn find_close_clears_status() {
        let (dir, mut server) = setup();
        let id = open_text(&mut server, &dir, "ab");
        find(&mut server, id, FindAction::Search { query: query("ab") });
        let state = find(&mut server, id, FindAction::Close);
        assert_eq!(state.find, None);
        assert!(state.frame.lines[0].matches.is_empty());
    }

    #[test]
    fn find_status_is_left_out_of_json_without_a_query() {
        let (dir, mut server) = setup();
        let path = dir.path().join("f.txt");
        let v = ok(&mut server, Request::BufferOpen(OpenParams { path: path.display().to_string(), width: 40, height: 10 }));
        assert!(v.get("find").is_none(), "{v}");
    }

    #[test]
    fn click_is_relative_to_view_top() {
        let (dir, mut server) = setup();
        let path = dir.path().join("l.txt");
        std::fs::write(&path, (0..30).map(|i| format!("{i}\n")).collect::<String>()).unwrap();
        let id = open(&mut server, &path).buffer_id;
        command(&mut server, id, EditorCommand::Scroll { lines: 5 });
        let state = command(&mut server, id, EditorCommand::Click { row: 2, col: 0, extend: false });
        assert_eq!(state.cursor_line, 8);
    }

    #[test]
    fn page_down_moves_by_view_height() {
        let (dir, mut server) = setup();
        let path = dir.path().join("l.txt");
        std::fs::write(&path, "x\n".repeat(40)).unwrap();
        let id = open(&mut server, &path).buffer_id;
        let state = command(&mut server, id, EditorCommand::Move { motion: MotionKind::PageDown, extend: false });
        assert_eq!(state.cursor_line, 10);
    }

    #[test]
    fn resize_changes_visible_line_count() {
        let (dir, mut server) = setup();
        let path = dir.path().join("l.txt");
        std::fs::write(&path, "x\n".repeat(40)).unwrap();
        let id = open(&mut server, &path).buffer_id;
        let state = command(&mut server, id, EditorCommand::Resize { width: 40, height: 3 });
        assert_eq!(state.frame.lines.len(), 3);
    }

    #[test]
    fn unknown_buffer_is_an_error() {
        let (_dir, mut server) = setup();
        let err = server.handle(Request::BufferSave(BufferRef { buffer_id: 99 })).0.unwrap_err();
        assert_eq!(err.code, RpcError::SERVER);
    }

    #[test]
    fn close_forgets_buffer() {
        let (dir, mut server) = setup();
        let id = open(&mut server, &dir.path().join("a.txt")).buffer_id;
        ok(&mut server, Request::BufferClose(BufferRef { buffer_id: id }));
        assert!(server.handle(Request::BufferSave(BufferRef { buffer_id: id })).0.is_err());
    }

    #[test]
    fn shutdown_ends_loop() {
        let (_dir, mut server) = setup();
        assert_eq!(server.handle(Request::Shutdown(Empty {})).1, Flow::Exit);
    }

    #[test]
    fn run_answers_each_line_and_reports_bad_json() {
        let (_dir, mut server) = setup();
        let input = concat!(
            "this is not json\n",
            r#"{"jsonrpc":"2.0","id":4,"method":"nope","params":{}}"#,
            "\n",
            r#"{"jsonrpc":"2.0","id":5,"method":"shutdown","params":{}}"#,
            "\n",
            r#"{"jsonrpc":"2.0","id":6,"method":"shutdown","params":{}}"#,
            "\n",
        );
        let mut out = Vec::new();
        run(&mut server, input.as_bytes(), &mut out).unwrap();
        let replies: Vec<Value> = String::from_utf8(out).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(replies.len(), 3, "stops after shutdown: {replies:?}");
        assert_eq!(replies[0]["error"]["code"], RpcError::PARSE);
        assert_eq!(replies[0]["id"], Value::Null);
        assert_eq!(replies[1]["id"], 4);
        assert_eq!(replies[1]["error"]["code"], RpcError::INVALID_REQUEST);
        assert_eq!(replies[2]["id"], 5);
        assert_eq!(replies[2]["result"], serde_json::json!({}));
    }

    fn files_in(dir: &TempDir, files: &[(&str, &str)]) {
        for (name, text) in files {
            let path = dir.path().join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
    }

    fn search_with(server: &mut Server, query: FindQuery, include: &str, exclude: &str) -> WorkspaceSearchResult {
        let params = WorkspaceSearchParams { query, include: include.into(), exclude: exclude.into() };
        serde_json::from_value(ok(server, Request::WorkspaceSearch(params))).unwrap()
    }

    fn search(server: &mut Server, text: &str, include: &str, exclude: &str) -> WorkspaceSearchResult {
        search_with(server, query(text), include, exclude)
    }

    fn replace(server: &mut Server, text: &str, replacement: &str) -> WorkspaceReplaceResult {
        let params =
            WorkspaceReplaceParams { query: query(text), replacement: replacement.into(), include: "".into(), exclude: "".into() };
        serde_json::from_value(ok(server, Request::WorkspaceReplace(params))).unwrap()
    }

    fn paths(result: &WorkspaceSearchResult) -> Vec<&str> {
        result.files.iter().map(|f| f.path.as_str()).collect()
    }

    fn read(dir: &TempDir, name: &str) -> String {
        std::fs::read_to_string(dir.path().join(name)).unwrap()
    }

    #[test]
    fn workspace_search_finds_matches_sorted_by_path() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("b.txt", "x\n"), ("a.rs", "fn main() {}\nlet x = 1;\n")]);
        let result = search(&mut server, "x", "", "");
        assert_eq!(paths(&result), ["a.rs", "b.txt"]);
        assert_eq!((result.match_count, result.truncated, result.error.as_deref()), (2, false, None));
        let hit = LineMatch { line: 1, start: 4, end: 5, preview: "let x = 1;".into(), preview_start: 0 };
        assert_eq!(result.files[0].matches, [hit]);
    }

    #[test]
    fn workspace_search_honors_gitignore_and_globs() {
        let (dir, mut server) = setup();
        files_in(&dir, &[(".gitignore", "out/\n"), ("out/x.txt", "x"), ("a.rs", "x"), ("src/b.txt", "x")]);
        assert_eq!(paths(&search(&mut server, "x", "", "")), ["a.rs", "src/b.txt"]);
        assert_eq!(paths(&search(&mut server, "x", "*.rs", "")), ["a.rs"]);
        assert_eq!(paths(&search(&mut server, "x", "", "src")), ["a.rs"]);
    }

    #[test]
    fn workspace_search_uses_unsaved_buffer_text() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("a.rs", "fn main() {}\n")]);
        let id = open(&mut server, &dir.path().join("a.rs")).buffer_id;
        command(&mut server, id, EditorCommand::Insert { text: "zz".into() });
        assert_eq!(paths(&search(&mut server, "zz", "", "")), ["a.rs"]);
    }

    #[test]
    fn workspace_search_skips_large_and_binary_files() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("bin.dat", "x\0x"), ("ok.txt", "x")]);
        std::fs::write(dir.path().join("big.txt"), "x".repeat(11 * 1024 * 1024)).unwrap();
        assert_eq!(paths(&search(&mut server, "x", "", "")), ["ok.txt"]);
    }

    #[test]
    fn workspace_search_bad_regex_reports_error() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("a.txt", "(")]);
        let result = search_with(&mut server, FindQuery { regex: true, ..query("(") }, "", "");
        assert!(result.error.unwrap().contains("unclosed group"));
        assert!(result.files.is_empty());
    }

    #[test]
    fn workspace_search_bad_glob_reports_error() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("a.txt", "x")]);
        let result = search(&mut server, "x", "a[", "");
        assert!(result.error.is_some());
        assert!(result.files.is_empty());
    }

    #[test]
    fn workspace_search_truncates() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("many.txt", &"x\n".repeat(10_001))]);
        let result = search(&mut server, "x", "", "");
        assert_eq!((result.match_count, result.truncated), (10_000, true));
        assert_eq!(result.files[0].matches.len(), 10_000);
    }

    #[test]
    fn workspace_replace_edits_open_buffers_and_writes_closed_files() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("a.rs", "let x = 1;\n"), ("b.txt", "x\n")]);
        let id = open(&mut server, &dir.path().join("a.rs")).buffer_id;
        let result = replace(&mut server, "x", "y");
        assert_eq!((result.replaced, result.files), (2, 2));
        assert!(result.errors.is_empty(), "{:?}", result.errors);
        assert_eq!(result.buffers.len(), 1);
        assert_eq!(result.buffers[0].frame.lines[0].text, "let y = 1;");
        assert!(result.buffers[0].dirty);
        assert_eq!(read(&dir, "a.rs"), "let x = 1;\n");
        assert_eq!(read(&dir, "b.txt"), "y\n");
        let undone = command(&mut server, id, EditorCommand::Undo);
        assert_eq!(undone.frame.lines[0].text, "let x = 1;");
        assert!(!undone.dirty);
    }

    #[test]
    fn workspace_replace_keeps_crlf() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("c.txt", "x\r\ny\r\n")]);
        replace(&mut server, "x", "z");
        assert_eq!(read(&dir, "c.txt"), "z\r\ny\r\n");
    }

    fn replace_with(server: &mut Server, query: FindQuery, replacement: &str) -> WorkspaceReplaceResult {
        let params = WorkspaceReplaceParams { query, replacement: replacement.into(), include: "".into(), exclude: "".into() };
        serde_json::from_value(ok(server, Request::WorkspaceReplace(params))).unwrap()
    }

    #[test]
    fn workspace_replace_regex_keeps_crlf() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("c.txt", "a=1\r\nb=2\r\n")]);
        let result = replace_with(&mut server, FindQuery { regex: true, ..query("=(.*)") }, "= $1;");
        assert_eq!(result.replaced, 2);
        assert_eq!(read(&dir, "c.txt"), "a= 1;\r\nb= 2;\r\n");
    }

    #[test]
    fn workspace_search_dollar_in_crlf() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("c.txt", "tail x\r\n")]);
        let result = search_with(&mut server, FindQuery { regex: true, ..query("x$") }, "", "");
        assert_eq!(result.match_count, 1);
        assert_eq!(result.files[0].matches[0].preview, "tail x");
    }

    #[test]
    fn select_command_selects_in_line() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("a.rs", "fn main() {}\nlet x = 1;\n")]);
        let id = open(&mut server, &dir.path().join("a.rs")).buffer_id;
        let state = command(&mut server, id, EditorCommand::Select { line: 1, start: 4, end: 5 });
        assert_eq!((state.cursor_line, state.cursor_col), (2, 6));
    }
}
