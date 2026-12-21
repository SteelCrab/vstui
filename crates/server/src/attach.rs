//! Remote-SSH sessions that outlive their connection, as VS Code's remote
//! server does. `--daemon` runs the server on a Unix socket and keeps it
//! (agents, terminals, open files) when the connection drops. `--attach`,
//! the command ssh runs, joins ssh's stdin and stdout to that socket, and
//! starts the daemon first for a new session.
//!
//! The daemon numbers the lines it writes and keeps the recent ones. A
//! client that comes back says how many lines it read and gets the rest, so
//! nothing an agent wrote while the network was down is lost. A daemon with
//! no client for the grace time stops, and stops its agents with it.

use std::collections::VecDeque;
use std::ffi::OsString;
use std::fs::{DirBuilder, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::Shutdown;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use crate::{Event, NEW_SESSION_FLAG, Server, serve};

/// Prints what this binary supports: Remote-SSH asks before it attaches,
/// because an older server ignores flags it does not know.
pub const CAPABILITIES_FLAG: &str = "--capabilities";
/// What `--capabilities` prints.
pub const CAPABILITIES: &str = "attach";
/// `--attach <token> new|<lines read>`: the command ssh runs.
pub const ATTACH_FLAG: &str = "--attach";
/// `--daemon <token>`: the server that outlives the connection.
pub const DAEMON_FLAG: &str = "--daemon";

/// How long a daemon waits for its client to come back. VS Code's server
/// waits the same 3 hours.
const GRACE: Duration = Duration::from_secs(3 * 60 * 60);
/// Tests set a shorter grace time in seconds.
const GRACE_VAR: &str = "VSTUI_RECONNECT_GRACE_SECS";
/// The most bytes of written lines kept for a client that comes back. A
/// client that missed more starts a new session.
const KEEP_BYTES: usize = 32 << 20;
/// How long a new daemon gets to open its socket.
const START_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a client gets to say where it resumes.
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a stopping daemon gets to deliver its last lines.
const FINISH_TIMEOUT: Duration = Duration::from_secs(3);

/// The first line `--attach` writes, before the server's lines.
#[derive(Debug, PartialEq, Eq)]
enum Hello {
    /// Attached: the server's lines follow.
    Ok,
    /// No session to resume: it ended, or it lost lines the client needs.
    Gone,
    /// The session could not start.
    Error(String),
}

impl Hello {
    fn line(&self) -> String {
        let value = match self {
            Hello::Ok => serde_json::json!({"attach": "ok"}),
            Hello::Gone => serde_json::json!({"attach": "gone"}),
            Hello::Error(message) => serde_json::json!({"attach": "error", "message": message}),
        };
        format!("{value}\n")
    }
}

/// A session name: 32 lowercase hex digits from the client. It names the
/// socket, so it is never a path.
fn token(arg: Option<&OsString>) -> io::Result<String> {
    let token = arg.and_then(|a| a.to_str()).unwrap_or_default();
    if token.len() == 32 && token.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        Ok(token.to_string())
    } else {
        Err(io::Error::new(io::ErrorKind::InvalidInput, "the session name must be 32 lowercase hex digits"))
    }
}

/// The folder of the sockets: `$XDG_RUNTIME_DIR/vstui-<uid>`, else
/// `/tmp/vstui-<uid>`. Only this user may use it: anyone who can connect to
/// a socket controls the session.
fn runtime_dir() -> io::Result<PathBuf> {
    let base = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from).filter(|p| p.is_absolute()).unwrap_or_else(|| "/tmp".into());
    // SAFETY: getuid has no preconditions and cannot fail.
    let uid = unsafe { libc::getuid() };
    let dir = base.join(format!("vstui-{uid}"));
    match DirBuilder::new().mode(0o700).create(&dir) {
        Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
        _ => {}
    }
    let meta = std::fs::symlink_metadata(&dir)?;
    if !meta.is_dir() || meta.uid() != uid || meta.mode() & 0o077 != 0 {
        return Err(io::Error::other(format!("{} must be a folder that only you can open", dir.display())));
    }
    Ok(dir)
}

fn grace() -> Duration {
    std::env::var(GRACE_VAR).ok().and_then(|v| v.parse().ok()).map_or(GRACE, Duration::from_secs)
}

/// `--attach`: joins stdin and stdout to the session's daemon. Writes one
/// `Hello` line first, then the server's lines. Never returns.
pub fn attach(args: &[OsString]) -> ! {
    let hello = match relay(args) {
        Ok(hello) => hello,
        Err(e) => Hello::Error(e.to_string()),
    };
    // Reached only when it did not attach.
    let _ = io::stdout().write_all(hello.line().as_bytes());
    let _ = io::stdout().flush();
    std::process::exit(if matches!(hello, Hello::Error(_)) { 1 } else { 0 })
}

/// Attaches and relays until either side closes; returns only the reason it
/// could not attach.
fn relay(args: &[OsString]) -> io::Result<Hello> {
    let token = token(args.first())?;
    let from = match args.get(1).and_then(|a| a.to_str()) {
        Some("new") => None,
        Some(n) => Some(n.parse::<u64>().map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "expected new or a line count"))?),
        None => return Err(io::Error::new(io::ErrorKind::InvalidInput, "expected new or a line count")),
    };
    let dir = runtime_dir()?;
    let socket = dir.join(format!("{token}.sock"));
    let stream = match from {
        None => start(&dir, &token, &socket)?,
        Some(_) => match UnixStream::connect(&socket) {
            Ok(stream) => stream,
            Err(_) => return Ok(Hello::Gone),
        },
    };
    (&stream).write_all(format!("{}\n", from.unwrap_or(0)).as_bytes())?;
    let mut down = BufReader::new(stream.try_clone()?);
    let mut answer = String::new();
    down.read_line(&mut answer)?;
    if answer != "ok\n" {
        return Ok(Hello::Gone);
    }
    let mut stdout = io::stdout().lock();
    stdout.write_all(Hello::Ok.line().as_bytes())?;
    stdout.flush()?;
    // ssh closed stdin: the connection is gone or the client is done.
    // Either way this relay ends, and the daemon waits for the next one.
    let up = stream;
    thread::spawn(move || {
        let _ = io::copy(&mut io::stdin().lock(), &mut &up);
        let _ = up.shutdown(Shutdown::Both);
        std::process::exit(0);
    });
    let mut buf = vec![0; 64 * 1024];
    loop {
        let n = match down.read(&mut buf) {
            Ok(0) | Err(_) => std::process::exit(0),
            Ok(n) => n,
        };
        if stdout.write_all(&buf[..n]).and_then(|()| stdout.flush()).is_err() {
            std::process::exit(0);
        }
    }
}

/// Starts the daemon of a new session and connects to it. Its stderr goes
/// to `<token>.log` next to the socket.
fn start(dir: &Path, token: &str, socket: &Path) -> io::Result<UnixStream> {
    if let Ok(stream) = UnixStream::connect(socket) {
        return Ok(stream);
    }
    // A socket nobody listens on is left from a daemon that crashed.
    match std::fs::remove_file(socket) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    let log = dir.join(format!("{token}.log"));
    let stderr = OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&log)?;
    let exe = std::env::current_exe()?;
    // A session of its own: it lives on when ssh's session ends. No stdio of
    // ssh's: sshd waits for those to close before it ends the connection.
    let mut child = Command::new(&exe)
        .arg(NEW_SESSION_FLAG)
        .arg(&exe)
        .arg(DAEMON_FLAG)
        .arg(token)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(stderr)
        .spawn()?;
    let deadline = Instant::now() + START_TIMEOUT;
    loop {
        match UnixStream::connect(socket) {
            Ok(stream) => return Ok(stream),
            Err(e) => {
                let ended = child.try_wait()?.is_some();
                if ended || Instant::now() >= deadline {
                    let said = std::fs::read_to_string(&log).unwrap_or_default();
                    let said = said.lines().rev().find(|l| !l.trim().is_empty()).map_or_else(|| e.to_string(), str::to_string);
                    return Err(io::Error::other(format!("vstui-server did not start: {said}")));
                }
            }
        }
        thread::sleep(Duration::from_millis(20));
    }
}

/// `--daemon`: runs the server made by `make` for the clients that attach,
/// until `shutdown` or until no client came back for the grace time.
pub fn daemon(args: &[OsString], make: impl FnOnce(Sender<Event>) -> Server) -> io::Result<()> {
    let token = token(args.first())?;
    let dir = runtime_dir()?;
    let socket = dir.join(format!("{token}.sock"));
    let listener = UnixListener::bind(&socket)?;
    let (tx, rx) = mpsc::channel();
    let mut server = make(tx.clone());
    let link = Arc::new(Link::new());
    {
        let link = Arc::clone(&link);
        thread::spawn(move || link.send_lines());
    }
    {
        let link = Arc::clone(&link);
        let tx = tx.clone();
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let link = Arc::clone(&link);
                let tx = tx.clone();
                thread::spawn(move || link.serve_client(stream, tx));
            }
        });
    }
    {
        let link = Arc::clone(&link);
        let grace = grace();
        thread::spawn(move || link.expire(grace, tx));
    }
    let result = serve(&mut server, rx, Lines { link: &link, partial: Vec::new() });
    // No new client: this daemon is ending.
    let _ = std::fs::remove_file(&socket);
    link.finish(FINISH_TIMEOUT);
    drop(server);
    let _ = std::fs::remove_file(dir.join(format!("{token}.log")));
    result
}

/// The lines the server wrote, and the client that gets them.
struct Link {
    state: Mutex<State>,
    /// Signals every change of `state`.
    changed: Condvar,
}

struct State {
    /// How many lines the server wrote.
    written: u64,
    /// The last lines written, up to `KEEP_BYTES`.
    kept: VecDeque<String>,
    bytes: usize,
    client: Option<Client>,
    clients: u64,
    /// Since when no client is attached.
    alone_since: Option<Instant>,
    /// The server stopped: nothing more is written.
    done: bool,
}

impl State {
    /// The number of the first kept line.
    fn first(&self) -> u64 {
        self.written - self.kept.len() as u64
    }

    fn drop_client(&mut self) {
        if let Some(client) = self.client.take() {
            let _ = client.stream.shutdown(Shutdown::Both);
            self.alone_since = Some(Instant::now());
        }
    }
}

struct Client {
    id: u64,
    stream: Arc<UnixStream>,
    /// The number of the next line it gets.
    next: u64,
}

impl Link {
    fn new() -> Link {
        let state = State {
            written: 0,
            kept: VecDeque::new(),
            bytes: 0,
            client: None,
            clients: 0,
            alone_since: Some(Instant::now()),
            done: false,
        };
        Link { state: Mutex::new(state), changed: Condvar::new() }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Adds a line the server wrote.
    fn push(&self, line: String) {
        let mut s = self.lock();
        s.bytes += line.len() + 1;
        s.kept.push_back(line);
        s.written += 1;
        while s.bytes > KEEP_BYTES && s.kept.len() > 1 {
            let old = s.kept.pop_front().expect("more than one line is kept");
            s.bytes -= old.len() + 1;
        }
        // A client this far behind can never get the lines it missed.
        let first = s.first();
        if s.client.as_ref().is_some_and(|c| c.next < first) {
            s.drop_client();
        }
        self.changed.notify_all();
    }

    /// Reads where the client resumes, attaches it, then passes its requests
    /// to the server until it disconnects.
    fn serve_client(&self, stream: UnixStream, tx: Sender<Event>) {
        let Ok(read) = stream.try_clone() else { return };
        let mut reader = BufReader::new(read);
        let mut line = String::new();
        let _ = stream.set_read_timeout(Some(HANDSHAKE_TIMEOUT));
        if reader.read_line(&mut line).is_err() {
            return;
        }
        let _ = stream.set_read_timeout(None);
        let Ok(from) = line.trim().parse::<u64>() else { return };
        let Some(id) = self.attach(stream, from) else { return };
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                // A line cut off by the end of the connection is dropped.
                Ok(_) if buf.last() == Some(&b'\n') => {
                    buf.pop();
                    if tx.send(Event::Request(String::from_utf8_lossy(&buf).into_owned())).is_err() {
                        break;
                    }
                }
                _ => break,
            }
        }
        let mut s = self.lock();
        if s.client.as_ref().is_some_and(|c| c.id == id) {
            s.drop_client();
            self.changed.notify_all();
        }
    }

    /// Makes `stream` the client, in place of any other, from line `from`.
    /// Answers `ok`, or `gone` when those lines are no longer kept.
    fn attach(&self, stream: UnixStream, from: u64) -> Option<u64> {
        let mut s = self.lock();
        if s.done || from < s.first() || from > s.written {
            let _ = (&stream).write_all(b"gone\n");
            return None;
        }
        // The old connection may still look alive: the network dropped
        // without a word. Closing it lets a write blocked on it fail.
        s.drop_client();
        (&stream).write_all(b"ok\n").ok()?;
        s.clients += 1;
        let id = s.clients;
        s.client = Some(Client { id, stream: Arc::new(stream), next: from });
        s.alone_since = None;
        self.changed.notify_all();
        Some(id)
    }

    /// Writes the lines to the client in order, outside the lock, so a
    /// stalled connection never blocks the server. Ends after `finish`.
    fn send_lines(&self) {
        let mut batch = Vec::new();
        loop {
            let (id, stream, count) = {
                let mut s = self.lock();
                loop {
                    if let Some(c) = s.client.as_ref().filter(|c| c.next < s.written) {
                        batch.clear();
                        let mut count = 0;
                        for line in s.kept.range((c.next - s.first()) as usize..) {
                            batch.extend_from_slice(line.as_bytes());
                            batch.push(b'\n');
                            count += 1;
                            if batch.len() >= 1 << 20 {
                                break;
                            }
                        }
                        break (c.id, Arc::clone(&c.stream), count);
                    }
                    if s.done {
                        return;
                    }
                    s = self.changed.wait(s).unwrap_or_else(|e| e.into_inner());
                }
            };
            let sent = (&*stream).write_all(&batch).is_ok();
            let mut s = self.lock();
            if s.client.as_ref().is_some_and(|c| c.id == id) {
                if sent {
                    s.client.as_mut().expect("checked above").next += count;
                } else {
                    s.drop_client();
                }
                self.changed.notify_all();
            }
        }
    }

    /// Sends `Event::Closed` once no client was attached for `grace`.
    fn expire(&self, grace: Duration, tx: Sender<Event>) {
        let mut s = self.lock();
        loop {
            if s.done {
                return;
            }
            s = match s.alone_since {
                Some(since) if since.elapsed() >= grace => {
                    drop(s);
                    eprintln!("no client for {grace:?}: stopping");
                    let _ = tx.send(Event::Closed);
                    return;
                }
                Some(since) => self.changed.wait_timeout(s, grace - since.elapsed()).unwrap_or_else(|e| e.into_inner()).0,
                None => self.changed.wait(s).unwrap_or_else(|e| e.into_inner()),
            };
        }
    }

    /// Stops: gives the client up to `wait` to get the last lines, such as
    /// the reply to `shutdown`, then closes its connection.
    fn finish(&self, wait: Duration) {
        let deadline = Instant::now() + wait;
        let mut s = self.lock();
        s.done = true;
        self.changed.notify_all();
        while s.client.as_ref().is_some_and(|c| c.next < s.written) {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            s = self.changed.wait_timeout(s, left).unwrap_or_else(|e| e.into_inner()).0;
        }
        s.drop_client();
    }
}

/// The server's output: each complete line goes to the link.
struct Lines<'a> {
    link: &'a Link,
    partial: Vec<u8>,
}

impl Write for Lines<'_> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.partial.extend_from_slice(buf);
        while let Some(end) = self.partial.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = self.partial.drain(..=end).collect();
            self.link.push(String::from_utf8_lossy(&line[..end]).into_owned());
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Reads `n` lines from `stream`.
    fn read_lines(stream: &UnixStream, n: usize) -> Vec<String> {
        // macOS refuses the option once the other end is closed.
        let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
        let mut reader = BufReader::new(stream);
        (0..n)
            .map(|_| {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                line
            })
            .collect()
    }

    /// A link with its sender thread and a client attached from `from`.
    fn attach(link: &Arc<Link>, from: u64) -> (Option<u64>, UnixStream) {
        let (ours, theirs) = UnixStream::pair().unwrap();
        (link.attach(theirs, from), ours)
    }

    fn running() -> Arc<Link> {
        let link = Arc::new(Link::new());
        let sender = Arc::clone(&link);
        thread::spawn(move || sender.send_lines());
        link
    }

    #[test]
    fn a_client_gets_the_lines_written_before_and_after_it_attached() {
        let link = running();
        link.push("one".into());
        let (id, stream) = attach(&link, 0);
        assert!(id.is_some());
        link.push("two".into());
        assert_eq!(read_lines(&stream, 3), ["ok\n", "one\n", "two\n"]);
    }

    #[test]
    fn a_client_that_comes_back_gets_only_the_lines_it_missed() {
        let link = running();
        let (_, first) = attach(&link, 0);
        link.push("one".into());
        assert_eq!(read_lines(&first, 2), ["ok\n", "one\n"]);
        // The connection drops; the server goes on writing.
        link.push("two".into());
        link.push("three".into());
        let (id, second) = attach(&link, 1);
        assert!(id.is_some());
        assert_eq!(read_lines(&second, 3), ["ok\n", "two\n", "three\n"]);
        // The old connection was closed for the new one.
        let mut rest = String::new();
        BufReader::new(&first).read_to_string(&mut rest).unwrap();
        assert!(!rest.contains("ok"), "{rest}");
    }

    #[test]
    fn lines_no_longer_kept_mean_the_session_is_gone() {
        let link = Arc::new(Link::new());
        let line = "x".repeat(KEEP_BYTES / 2);
        for _ in 0..3 {
            link.push(line.clone());
        }
        let first = link.lock().first();
        assert!(first > 0);
        let (id, stream) = attach(&link, first - 1);
        assert_eq!(id, None);
        assert_eq!(read_lines(&stream, 1), ["gone\n"]);
        let (id, _) = attach(&link, 4);
        assert_eq!(id, None, "a client cannot have read lines not written yet");
        assert!(attach(&link, first).0.is_some());
    }

    #[test]
    fn a_session_without_a_client_for_the_grace_time_ends() {
        let link = Arc::new(Link::new());
        let (tx, rx) = mpsc::channel();
        let watcher = Arc::clone(&link);
        thread::spawn(move || watcher.expire(Duration::from_millis(300), tx));
        let (_, stream) = attach(&link, 0);
        assert!(rx.recv_timeout(Duration::from_millis(600)).is_err(), "a client is attached");
        // The client goes away: the grace time starts.
        let mut s = link.lock();
        s.drop_client();
        link.changed.notify_all();
        drop(s);
        drop(stream);
        assert!(matches!(rx.recv_timeout(Duration::from_secs(5)), Ok(Event::Closed)));
    }

    #[test]
    fn finish_delivers_the_last_lines_then_closes() {
        let link = running();
        let (_, stream) = attach(&link, 0);
        link.push("bye".into());
        link.finish(Duration::from_secs(5));
        let mut all = String::new();
        BufReader::new(&stream).read_to_string(&mut all).unwrap();
        assert_eq!(all, "ok\nbye\n");
    }

    #[test]
    fn the_writer_splits_output_into_lines() {
        let link = Link::new();
        let mut lines = Lines { link: &link, partial: Vec::new() };
        lines.write_all(b"a\nb").unwrap();
        lines.write_all(b"c\n").unwrap();
        let s = link.lock();
        assert_eq!(s.kept, ["a", "bc"]);
        assert_eq!(s.written, 2);
    }

    #[test]
    fn a_session_name_is_never_a_path() {
        assert!(token(Some(&"0123456789abcdef0123456789abcdef".into())).is_ok());
        for bad in ["../../etc/passwd", "0123456789ABCDEF0123456789ABCDEF", "abc", ""] {
            assert!(token(Some(&bad.into())).is_err(), "{bad}");
        }
        assert!(token(None).is_err());
    }
}
