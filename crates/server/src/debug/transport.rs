//! How vstui talks to a debug adapter: DAP messages (framed with
//! `Content-Length`, as LSP's) over the adapter's stdio or over a TCP
//! socket. A `Spawner` makes the connection; tests use fakes.

use std::collections::VecDeque;
use std::io::{self, BufReader, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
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
    /// Time to send the output gathered since the last one.
    Flush,
    /// A UI request's time to wait for request `seq` ran out.
    Late {
        session: u32,
        seq: i64,
    },
}

/// One connection to an adapter.
pub trait Transport: Send {
    fn send(&mut self, message: &Value) -> io::Result<()>;
    /// Closes the connection and makes sure the adapter ends: it gets a
    /// short time to exit, then it is killed with what it started.
    fn stop(&mut self);
    /// The last lines the adapter printed for people (its stderr, and a
    /// socket adapter's stdout): why it failed, when it did.
    fn last_lines(&self) -> Vec<String> {
        Vec::new()
    }
}

/// Lines kept of what an adapter prints for people.
const TAIL_LINES: usize = 20;

/// The last lines of an adapter's output streams.
#[derive(Clone, Default)]
struct Tail(Arc<Mutex<VecDeque<String>>>);

impl Tail {
    fn push(&self, line: String) {
        let mut lines = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if lines.len() == TAIL_LINES {
            lines.pop_front();
        }
        lines.push_back(line);
    }

    fn lines(&self) -> Vec<String> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).iter().cloned().collect()
    }
}

/// An adapter to start: a program over stdio, a program that listens on
/// `port` (0: on the port it prints, as dlv's `listening at` line), or
/// (no program) an adapter already listening on `port`.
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
    if read_messages(reader, session, events) {
        let _ = events.send(Event::Debug(Incoming::Closed { session }));
    }
}

/// Sends the messages until the connection ends; false when the main loop
/// is gone.
fn read_messages(reader: impl Read, session: u32, events: &Sender<Event>) -> bool {
    let mut reader = BufReader::new(reader);
    loop {
        match read_message(&mut reader) {
            Ok(Some(message)) => {
                if events.send(Event::Debug(Incoming::Message { session, message })).is_err() {
                    return false;
                }
            }
            Ok(None) => return true,
            Err(e) if e.kind() == io::ErrorKind::InvalidData => eprintln!("[debug adapter] bad message: {e}"),
            Err(_) => return true,
        }
    }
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
        let tail = Tail::default();
        // Counts the streams for people still open: none open, the process ended.
        let open = Arc::new(AtomicUsize::new(0));
        let (done_tx, done) = channel();
        let mut process = child.map(|mut child| {
            if let Some(stderr) = child.stderr.take() {
                log_lines(stderr, &tail, &open, done_tx.clone(), None);
            }
            Process { stdin: child.stdin.take(), stdout: child.stdout.take(), child, stopped: false, tail: tail.clone() }
        });
        match adapter.port {
            None => {
                let mut process = process.ok_or_else(|| io::Error::other("the adapter has neither a command nor a port"))?;
                if let Some(stdout) = process.stdout.take() {
                    thread::spawn(move || {
                        if read_messages(stdout, session, &events) {
                            // Its last words on stderr come before the end.
                            let _ = done.recv_timeout(GRACE);
                            let _ = events.send(Event::Debug(Incoming::Closed { session }));
                        }
                    });
                }
                Ok(Box::new(process))
            }
            Some(port) => {
                // Port 0: the adapter picks one and says which on stdout.
                let (announce, announced) = channel();
                if let Some(stdout) = process.as_mut().and_then(|p| p.stdout.take()) {
                    log_lines(stdout, &tail, &open, done_tx, (port == 0).then_some(announce));
                }
                let port = if port == 0 { Port::Announced(announced) } else { Port::Fixed(port) };
                let ended = process.as_ref().map(|_| open);
                let (tx, rx) = channel();
                thread::spawn(move || connect_and_write(port, rx, session, events, ended));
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

/// The port of a socket adapter: given, or the one it prints.
enum Port {
    Fixed(u16),
    Announced(Receiver<(String, u16)>),
}

/// The host and port of a line such as dlv's `DAP server listening at: 127.0.0.1:41235`.
fn listening_at(line: &str) -> Option<(String, u16)> {
    let (_, at) = line.split_once("listening at")?;
    let address = at.trim_start_matches(':').split_whitespace().next()?;
    let (host, port) = address.rsplit_once(':')?;
    let port = port.parse().ok().filter(|p| *p != 0)?;
    Some((host.trim_start_matches('[').trim_end_matches(']').to_string(), port))
}

/// The addresses to try for an announced host: loopback ones only, so
/// what the workspace makes an adapter print cannot send the connection
/// elsewhere. `localhost` is ::1, then 127.0.0.1.
fn loopback(host: &str, port: u16) -> Result<Vec<SocketAddr>, String> {
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
    if host.eq_ignore_ascii_case("localhost") {
        return Ok(vec![(Ipv6Addr::LOCALHOST, port).into(), (Ipv4Addr::LOCALHOST, port).into()]);
    }
    match host.parse::<IpAddr>() {
        Ok(ip) if ip.is_loopback() => Ok(vec![SocketAddr::new(ip, port)]),
        _ => Err(format!(
            "The debug adapter listens at {host}:{port}, which is not this computer: vstui connects to loopback addresses only."
        )),
    }
}

/// Connects to a socket adapter, trying until it listens, then writes
/// what `messages` brings. A failure comes as `Failed`: at once when the
/// adapter process ends first (`open` streams of it drop to none).
fn connect_and_write(port: Port, messages: Receiver<Value>, session: u32, events: Sender<Event>, open: Option<Arc<AtomicUsize>>) {
    let deadline = Instant::now() + CONNECT_TIME;
    let fail = |message: String| {
        let _ = events.send(Event::Debug(Incoming::Failed { session, message }));
    };
    let mut known: Option<(Vec<SocketAddr>, u16)> = match &port {
        Port::Fixed(port) => Some((vec![SocketAddr::from(([127, 0, 0, 1], *port))], *port)),
        Port::Announced(_) => None,
    };
    let stream = loop {
        let exited = open.as_ref().is_some_and(|o| o.load(Ordering::SeqCst) == 0);
        if let (None, Port::Announced(announced)) = (&known, &port)
            && let Ok((host, port)) = announced.try_recv()
        {
            match loopback(&host, port) {
                Ok(addresses) => known = Some((addresses, port)),
                Err(e) => return fail(e),
            }
        }
        let Some((addresses, port)) = &known else {
            if exited || Instant::now() >= deadline {
                return fail("The debug adapter did not say which port it listens on.".into());
            }
            thread::sleep(Duration::from_millis(20));
            continue;
        };
        let port = *port;
        match TcpStream::connect(&addresses[..]) {
            Ok(stream) => break stream,
            Err(_) if exited => return fail(format!("The debug adapter exited before it listened on port {port}.")),
            Err(_) if Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            Err(e) => return fail(format!("Could not connect to the debug adapter on port {port}: {e}")),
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

/// Writes an adapter's stderr (or a socket adapter's stdout) to the log,
/// keeping its last lines in `tail`, on a thread of its own. `open`
/// counts the streams being read; `done` hears when this one ends;
/// `announce` gets the host and port of a `listening at` line.
fn log_lines(
    output: impl Read + Send + 'static,
    tail: &Tail,
    open: &Arc<AtomicUsize>,
    done: Sender<()>,
    mut announce: Option<Sender<(String, u16)>>,
) {
    use std::io::BufRead;
    let (tail, open) = (tail.clone(), Arc::clone(open));
    open.fetch_add(1, Ordering::SeqCst);
    thread::spawn(move || {
        for line in BufReader::new(output).lines() {
            let Ok(line) = line else { break };
            eprintln!("[debug adapter] {line}");
            if let Some(at) = announce.as_ref().and_then(|_| listening_at(&line)) {
                let _ = announce.take().map(|a| a.send(at));
            }
            tail.push(line);
        }
        open.fetch_sub(1, Ordering::SeqCst);
        let _ = done.send(());
    });
}

/// An adapter process.
struct Process {
    stdin: Option<ChildStdin>,
    stdout: Option<std::process::ChildStdout>,
    child: Child,
    stopped: bool,
    tail: Tail,
}

impl Transport for Process {
    fn last_lines(&self) -> Vec<String> {
        self.tail.lines()
    }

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
    fn last_lines(&self) -> Vec<String> {
        self.process.as_ref().map(|p| p.tail.lines()).unwrap_or_default()
    }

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

/// Sends `Flush` after `delay`.
pub fn flush_after(events: &Sender<Event>, delay: Duration) {
    let events = events.clone();
    thread::spawn(move || {
        thread::sleep(delay);
        let _ = events.send(Event::Debug(Incoming::Flush));
    });
}

/// Sends `Late` for request `seq` of `session` after `delay`.
pub fn late_after(events: &Sender<Event>, delay: Duration, session: u32, seq: i64) {
    let events = events.clone();
    thread::spawn(move || {
        thread::sleep(delay);
        let _ = events.send(Event::Debug(Incoming::Late { session, seq }));
    });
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

    /// Starts a port-0 adapter that prints `line` with `{port}` filled
    /// in for a fake adapter listening on `bind`; returns the first event.
    fn announced(bind: &str, line: &str) -> Incoming {
        let listener = TcpListener::bind(bind).unwrap();
        let port = listener.local_addr().unwrap().port();
        thread::spawn(move || {
            let Ok((stream, _)) = listener.accept() else { return };
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let Ok(Some(request)) = read_message(&mut reader) else { return };
            let mut writer = &stream;
            let _ = write_message(&mut writer, &json!({"type": "response", "request_seq": request["seq"], "success": true}));
            let _ = read_message(&mut reader);
        });
        let script = format!("echo 'starting'; echo '{}'; sleep 5", line.replace("{port}", &port.to_string()));
        let (tx, rx) = channel();
        let adapter = Adapter { program: Some("/bin/sh".into()), args: vec!["-c".into(), script], port: Some(0) };
        let mut transport = Processes::default().start(&adapter, Path::new("/"), 5, tx).unwrap();
        transport.send(&json!({"seq": 1, "type": "request", "command": "initialize"})).unwrap();
        let first = next(&rx);
        transport.stop();
        first
    }

    #[test]
    fn port_0_connects_to_the_loopback_address_the_adapter_says_it_listens_at() {
        // As `dlv dap --listen 127.0.0.1:0` prints it, and others.
        for (bind, line) in [
            ("127.0.0.1:0", "DAP server listening at: 127.0.0.1:{port}"),
            ("[::1]:0", "listening at: [::1]:{port}"),
            ("[::1]:0", "listening at: localhost:{port}"),
            ("127.0.0.1:0", "listening at: localhost:{port}"),
        ] {
            match announced(bind, line) {
                Incoming::Message { message, .. } => assert_eq!(message["request_seq"], json!(1), "{line}"),
                other => panic!("{line}: {other:?}"),
            }
        }
    }

    #[test]
    fn port_0_refuses_a_host_that_is_not_this_machine() {
        match announced("127.0.0.1:0", "listening at: 10.1.2.3:{port}") {
            Incoming::Failed { message, .. } => assert!(message.contains("10.1.2.3"), "{message}"),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn the_listening_line_gives_the_host_and_port() {
        let at = |line: &str| listening_at(line);
        assert_eq!(at("DAP server listening at: 127.0.0.1:41235"), Some(("127.0.0.1".into(), 41235)));
        assert_eq!(at("API server listening at: [::1]:5000"), Some(("::1".into(), 5000)));
        assert_eq!(at("listening at: localhost:5000"), Some(("localhost".into(), 5000)));
        assert_eq!(at("listening at: 127.0.0.1:0"), None);
        assert_eq!(at("Type 'help' for list of commands."), None);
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
