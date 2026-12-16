//! How vstui talks to a debug adapter: DAP messages (framed with
//! `Content-Length`, as LSP's) over the adapter's stdio or over a TCP
//! socket. A `Spawner` makes the connection; tests use fakes.

use std::io::{self, BufReader, Read, Write};
use std::net::{Shutdown, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::Event;
use crate::language::{kill_group, kill_group_only, read_message, write_message};

/// What comes from a debug adapter's connection, for the main loop.
#[derive(Debug)]
pub enum Incoming {
    Message {
        session: u32,
        message: Value,
    },
    /// The connection closed: the adapter exited or crashed.
    Closed {
        session: u32,
    },
    /// The adapter could not be reached.
    Failed {
        session: u32,
        message: String,
    },
    /// A stopping session's adapter had its time to end.
    Timeout {
        session: u32,
    },
}

/// One connection to an adapter.
pub trait Transport: Send {
    fn send(&mut self, message: &Value) -> io::Result<()>;
    /// Closes the connection and makes sure the adapter ends: it gets a
    /// short time to exit, then it is killed with what it started.
    fn stop(&mut self);
}

/// An adapter to start: a program over stdio, a program that listens on
/// `port`, or (no program) an adapter already listening on `port`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Adapter {
    pub program: Option<PathBuf>,
    pub args: Vec<String>,
    pub port: Option<u16>,
}

/// Starts debug adapters.
pub trait Spawner: Send {
    /// The program's path: as given when it has a `/`, else found on PATH.
    fn find(&self, program: &str) -> Option<PathBuf>;
    /// Starts the adapter in `cwd`. What it sends, and its end, come as
    /// `Event::Debug` for `session`.
    fn start(&self, adapter: &Adapter, cwd: &Path, session: u32, events: Sender<Event>) -> io::Result<Box<dyn Transport>>;
}

/// Reads messages until the connection ends, then sends `Closed`. A
/// message that is not JSON is skipped.
pub fn read_loop(reader: impl Read, session: u32, events: &Sender<Event>) {
    let mut reader = BufReader::new(reader);
    loop {
        match read_message(&mut reader) {
            Ok(Some(message)) => {
                if events.send(Event::Debug(Incoming::Message { session, message })).is_err() {
                    return;
                }
            }
            Ok(None) => break,
            Err(e) if e.kind() == io::ErrorKind::InvalidData => eprintln!("[debug adapter] bad message: {e}"),
            Err(_) => break,
        }
    }
    let _ = events.send(Event::Debug(Incoming::Closed { session }));
}

/// Adapters as child processes. With a `launcher` (the server binary) each
/// runs in a session of its own, without the editor's terminal; without
/// one (tests), in a process group of its own.
#[derive(Default)]
pub struct Processes {
    pub launcher: Option<PathBuf>,
}

/// How long a stopped adapter gets to exit, and to accept a connection.
const GRACE: Duration = Duration::from_millis(1000);
#[cfg(not(test))]
const CONNECT_TIME: Duration = Duration::from_secs(10);
#[cfg(test)]
const CONNECT_TIME: Duration = Duration::from_millis(500);

impl Spawner for Processes {
    fn find(&self, program: &str) -> Option<PathBuf> {
        crate::agents::find_program(program)
    }

    fn start(&self, adapter: &Adapter, cwd: &Path, session: u32, events: Sender<Event>) -> io::Result<Box<dyn Transport>> {
        let stdio = adapter.port.is_none();
        let child = match &adapter.program {
            Some(program) => Some(self.spawn(program, &adapter.args, cwd, stdio)?),
            None => None,
        };
        let mut process = child.map(|mut child| {
            if let Some(stderr) = child.stderr.take() {
                thread::spawn(move || log_lines(stderr));
            }
            Process { stdin: child.stdin.take(), stdout: child.stdout.take(), child, stopped: false }
        });
        match adapter.port {
            None => {
                let mut process = process.ok_or_else(|| io::Error::other("the adapter has neither a command nor a port"))?;
                if let Some(stdout) = process.stdout.take() {
                    thread::spawn(move || read_loop(stdout, session, &events));
                }
                Ok(Box::new(process))
            }
            Some(port) => {
                if let Some(stdout) = process.as_mut().and_then(|p| p.stdout.take()) {
                    thread::spawn(move || log_lines(stdout));
                }
                let (tx, rx) = channel();
                thread::spawn(move || connect_and_write(port, rx, session, events));
                Ok(Box::new(Socket { messages: Some(tx), process }))
            }
        }
    }
}

impl Processes {
    fn spawn(&self, program: &Path, args: &[String], cwd: &Path, stdio: bool) -> io::Result<Child> {
        let mut command = match &self.launcher {
            Some(launcher) => {
                let mut command = Command::new(launcher);
                command.arg(crate::agents::NEW_SESSION_FLAG).arg(program);
                command
            }
            None => {
                let mut command = Command::new(program);
                #[cfg(unix)]
                std::os::unix::process::CommandExt::process_group(&mut command, 0);
                command
            }
        };
        let stdin = if stdio { Stdio::piped() } else { Stdio::null() };
        command.args(args).current_dir(cwd).stdin(stdin).stdout(Stdio::piped()).stderr(Stdio::piped());
        command.spawn()
    }
}

/// Connects to a socket adapter, trying until it listens, then writes
/// what `messages` brings. A failure comes as `Failed`.
fn connect_and_write(port: u16, messages: Receiver<Value>, session: u32, events: Sender<Event>) {
    let deadline = Instant::now() + CONNECT_TIME;
    let stream = loop {
        match TcpStream::connect(("127.0.0.1", port)) {
            Ok(stream) => break stream,
            Err(_) if Instant::now() < deadline => thread::sleep(Duration::from_millis(50)),
            Err(e) => {
                let message = format!("Could not connect to the debug adapter on port {port}: {e}");
                let _ = events.send(Event::Debug(Incoming::Failed { session, message }));
                return;
            }
        }
    };
    match stream.try_clone() {
        Ok(reader) => {
            thread::spawn(move || read_loop(reader, session, &events));
        }
        Err(e) => {
            let _ = events.send(Event::Debug(Incoming::Failed { session, message: e.to_string() }));
            return;
        }
    }
    let mut writer = &stream;
    for message in messages {
        if write_message(&mut writer, &message).is_err() {
            break;
        }
    }
    let _ = writer.flush();
    let _ = stream.shutdown(Shutdown::Both);
}

/// Writes an adapter's stderr (or a socket adapter's stdout) to the log.
fn log_lines(output: impl Read) {
    use std::io::BufRead;
    for line in BufReader::new(output).lines() {
        let Ok(line) = line else { break };
        eprintln!("[debug adapter] {line}");
    }
}

/// An adapter process.
struct Process {
    stdin: Option<ChildStdin>,
    stdout: Option<std::process::ChildStdout>,
    child: Child,
    stopped: bool,
}

impl Transport for Process {
    fn send(&mut self, message: &Value) -> io::Result<()> {
        match &mut self.stdin {
            Some(stdin) => write_message(stdin, message),
            None => Err(io::Error::new(io::ErrorKind::BrokenPipe, "the connection is closed")),
        }
    }

    /// The debuggee and what else the adapter started share its group:
    /// they are killed too.
    fn stop(&mut self) {
        if std::mem::replace(&mut self.stopped, true) {
            return;
        }
        self.stdin = None;
        let pid = self.child.id();
        let deadline = Instant::now() + GRACE;
        while Instant::now() < deadline {
            match self.child.try_wait() {
                Ok(Some(_)) | Err(_) => {
                    kill_group_only(pid);
                    return;
                }
                Ok(None) => thread::sleep(Duration::from_millis(10)),
            }
        }
        kill_group(pid);
        let _ = self.child.wait();
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        self.stop();
    }
}

/// A socket adapter: the writing thread's queue, and the process when
/// vstui started it.
struct Socket {
    messages: Option<Sender<Value>>,
    process: Option<Process>,
}

impl Transport for Socket {
    fn send(&mut self, message: &Value) -> io::Result<()> {
        let closed = || io::Error::new(io::ErrorKind::BrokenPipe, "the connection is closed");
        self.messages.as_ref().ok_or_else(closed)?.send(message.clone()).map_err(|_| closed())
    }

    fn stop(&mut self) {
        self.messages = None;
        if let Some(process) = &mut self.process {
            process.stop();
        }
    }
}

impl Drop for Socket {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Sends `Timeout` for `session` after `delay`.
pub fn timeout_after(events: &Sender<Event>, delay: Duration, session: u32) {
    let events = events.clone();
    thread::spawn(move || {
        thread::sleep(delay);
        let _ = events.send(Event::Debug(Incoming::Timeout { session }));
    });
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::language::write_message;
    use serde_json::json;
    use std::net::TcpListener;

    fn next(rx: &Receiver<Event>) -> Incoming {
        match rx.recv_timeout(Duration::from_secs(10)).expect("an event") {
            Event::Debug(incoming) => incoming,
            other => panic!("not a debug event: {other:?}"),
        }
    }

    /// A tiny adapter in sh: it answers `initialize` with its own framing,
    /// whatever the request's length, then exits when its input ends.
    const SH_ADAPTER: &str = r#"
read header
read blank
len=$(echo "$header" | tr -d '\r' | sed 's/Content-Length: //')
body=$(dd bs=1 count="$len" 2>/dev/null)
seq=$(echo "$body" | sed 's/.*"seq":\([0-9]*\).*/\1/')
reply="{\"seq\":1,\"type\":\"response\",\"request_seq\":$seq,\"success\":true,\"command\":\"initialize\",\"body\":{\"supportsConfigurationDoneRequest\":true}}"
printf 'Content-Length: %s\r\n\r\n%s' "${#reply}" "$reply"
cat >/dev/null
"#;

    #[test]
    fn a_stdio_adapter_process_speaks_dap_framing() {
        let dir = tempfile::tempdir().unwrap();
        let (tx, rx) = channel();
        let adapter = Adapter { program: Some("/bin/sh".into()), args: vec!["-c".into(), SH_ADAPTER.into()], port: None };
        let mut transport = Processes::default().start(&adapter, dir.path(), 7, tx).unwrap();
        transport.send(&json!({"seq": 42, "type": "request", "command": "initialize", "arguments": {"clientID": "vstui"}})).unwrap();
        match next(&rx) {
            Incoming::Message { session, message } => {
                assert_eq!(session, 7);
                assert_eq!(message["request_seq"], json!(42));
                assert_eq!(message["body"]["supportsConfigurationDoneRequest"], json!(true));
            }
            other => panic!("{other:?}"),
        }
        transport.stop();
        assert!(matches!(next(&rx), Incoming::Closed { session: 7 }));
    }

    #[test]
    fn a_socket_adapter_is_connected_to_and_closed() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let fake = thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let request = read_message(&mut reader).unwrap().unwrap();
            let mut writer = &stream;
            write_message(&mut writer, &json!({"type": "response", "request_seq": request["seq"], "success": true})).unwrap();
            // The client closes its side when it stops.
            assert_eq!(read_message(&mut reader).unwrap(), None);
        });
        let (tx, rx) = channel();
        let adapter = Adapter { program: None, args: Vec::new(), port: Some(port) };
        let mut transport = Processes::default().start(&adapter, Path::new("/"), 3, tx).unwrap();
        transport.send(&json!({"seq": 1, "type": "request", "command": "initialize"})).unwrap();
        match next(&rx) {
            Incoming::Message { message, .. } => assert_eq!(message["request_seq"], json!(1)),
            other => panic!("{other:?}"),
        }
        transport.stop();
        assert!(matches!(next(&rx), Incoming::Closed { session: 3 }));
        fake.join().unwrap();
    }

    #[test]
    fn a_socket_nobody_listens_on_fails() {
        let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let (tx, rx) = channel();
        let adapter = Adapter { program: Some("/bin/sh".into()), args: vec!["-c".into(), "exit 0".into()], port: Some(port) };
        let _transport = Processes::default().start(&adapter, Path::new("/"), 4, tx).unwrap();
        match next(&rx) {
            Incoming::Failed { session, message } => {
                assert_eq!(session, 4);
                assert!(message.contains(&port.to_string()), "{message}");
            }
            other => panic!("{other:?}"),
        }
    }
}
