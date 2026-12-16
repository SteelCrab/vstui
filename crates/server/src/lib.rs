//! The vstui server: owns files and buffers, answers UI requests.

use std::collections::HashMap;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};

use serde_json::Value;
use vstui_core::document::Document;
use vstui_protocol::*;

mod commands;
mod fs;

pub struct Server {
    root: PathBuf,
    docs: HashMap<u32, Document>,
    next_id: u32,
}

/// What the main loop does after a request.
#[derive(Debug, PartialEq, Eq)]
pub enum Flow {
    Continue,
    Exit,
}

impl Server {
    pub fn new(root: PathBuf) -> Self {
        Self { root, docs: HashMap::new(), next_id: 1 }
    }

    pub fn handle(&mut self, request: Request) -> (Result<Value, RpcError>, Flow) {
        let flow = if matches!(request, Request::Shutdown(_)) { Flow::Exit } else { Flow::Continue };
        let result = match request {
            Request::Initialize(p) => self.initialize(p).and_then(json),
            Request::FsList(p) => {
                let path = self.resolve(&p.path);
                fs::list(&path).map_err(|e| io_error(&path, e)).and_then(|entries| json(FsListResult { entries }))
            }
            Request::BufferOpen(p) => self.open(p).and_then(json),
            Request::BufferCommand(p) => self.doc(p.buffer_id).and_then(|(id, doc)| {
                commands::apply(doc, p.command);
                json(state(id, doc))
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
        Ok(InitializeResult { root: self.root.display().to_string(), server_version: env!("CARGO_PKG_VERSION").into() })
    }

    fn open(&mut self, params: OpenParams) -> Result<BufferState, RpcError> {
        let path = self.resolve(&params.path);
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

fn state(id: u32, doc: &Document) -> BufferState {
    let buffer = doc.buffer();
    let head = buffer.primary().head;
    let frame = doc.frame();
    BufferState {
        buffer_id: id,
        path: doc.path().display().to_string(),
        language: doc.lang().map(|l| l.name().to_string()),
        dirty: buffer.is_dirty(),
        cursor_line: buffer.text().char_to_line(head) as u32 + 1,
        cursor_col: buffer.col_at(head) as u32 + 1,
        cursor_count: buffer.selections().len() as u32,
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
                    selections: l.selections.into_iter().map(|(a, b)| CellRange { start: a as u32, end: b as u32 }).collect(),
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
/// `shutdown` or end of input.
pub fn run(server: &mut Server, input: impl BufRead, mut output: impl Write) -> io::Result<()> {
    for line in input.lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let (reply, flow) = reply_to(server, &line);
        writeln!(output, "{reply}")?;
        output.flush()?;
        if flow == Flow::Exit {
            break;
        }
    }
    Ok(())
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
}
