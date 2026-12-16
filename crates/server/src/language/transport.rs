//! How vstui talks to a language server: messages over a connection that
//! a `Spawner` makes. Real servers are child processes; tests use fakes.

use std::io::{self, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::Sender;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::Value;

use super::framing::{read_message, write_message};
use crate::Event;

/// What comes from language server connections, for the main loop.
#[derive(Debug)]
pub enum Incoming {
    Message {
        conn: u32,
        message: Value,
    },
    /// The connection closed: the server exited or crashed.
    Closed {
        conn: u32,
    },
    /// A request that must not wait long (formatting before a save) is
    /// still unanswered.
    Timeout {
        conn: u32,
        request: i64,
    },
}

/// One connection to a server.
pub trait Transport: Send {
    fn send(&mut self, message: &Value) -> io::Result<()>;
    /// Closes the connection and makes sure the server ends: it gets a
    /// short time to exit, then it is killed.
    fn stop(&mut self);
}

/// Starts language servers.
pub trait Spawner: Send {
    /// The program's path: as given when it has a `/`, else found on PATH.
    fn find(&self, program: &str) -> Option<PathBuf>;
    /// Starts `program` in `root`. What it sends, and its end, come as
    /// `Event::Language` for `conn`.
    fn spawn(&self, program: &Path, args: &[String], root: &Path, conn: u32, events: Sender<Event>) -> io::Result<Box<dyn Transport>>;
}

/// Reads messages until the connection ends, then sends `Closed`. A
/// message that is not JSON is skipped.
pub fn read_loop(reader: impl Read, conn: u32, name: &str, events: &Sender<Event>) {
    let mut reader = BufReader::new(reader);
    loop {
        match read_message(&mut reader) {
            Ok(Some(message)) => {
                if events.send(Event::Language(Incoming::Message { conn, message })).is_err() {
                    return;
                }
            }
            Ok(None) => break,
            Err(e) if e.kind() == io::ErrorKind::InvalidData => eprintln!("[{name}] bad message: {e}"),
            Err(_) => break,
        }
    }
    let _ = events.send(Event::Language(Incoming::Closed { conn }));
}

/// Language servers as child processes. With a `launcher` (the server
/// binary) each runs in a session of its own, without the editor's
/// terminal; without one (tests), in a process group of its own.
#[derive(Default)]
pub struct Processes {
    pub launcher: Option<PathBuf>,
}

impl Spawner for Processes {
    fn find(&self, program: &str) -> Option<PathBuf> {
        crate::agents::find_program(program)
    }

    fn spawn(&self, program: &Path, args: &[String], root: &Path, conn: u32, events: Sender<Event>) -> io::Result<Box<dyn Transport>> {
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
        command.args(args).current_dir(root).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = command.spawn()?;
        let name = program.file_name().map_or_else(|| program.display().to_string(), |n| n.to_string_lossy().into_owned());
        if let Some(stdout) = child.stdout.take() {
            let (name, events) = (name.clone(), events.clone());
            thread::spawn(move || read_loop(stdout, conn, &name, &events));
        }
        if let Some(stderr) = child.stderr.take() {
            let name = name.clone();
            thread::spawn(move || log_lines(stderr, &name));
        }
        Ok(Box::new(Process { stdin: child.stdin.take(), child }))
    }
}

/// Writes a server's stderr to the log, a line at a time.
fn log_lines(stderr: impl Read, name: &str) {
    use std::io::BufRead;
    for line in BufReader::new(stderr).lines() {
        let Ok(line) = line else { break };
        eprintln!("[{name}] {line}");
    }
}

/// How long a stopped server gets to exit.
const GRACE: Duration = Duration::from_millis(1000);

struct Process {
    stdin: Option<ChildStdin>,
    child: Child,
}

impl Transport for Process {
    fn send(&mut self, message: &Value) -> io::Result<()> {
        match &mut self.stdin {
            Some(stdin) => write_message(stdin, message),
            None => Err(io::Error::new(io::ErrorKind::BrokenPipe, "the connection is closed")),
        }
    }

    fn stop(&mut self) {
        self.stdin = None;
        let deadline = Instant::now() + GRACE;
        while Instant::now() < deadline {
            match self.child.try_wait() {
                Ok(Some(_)) | Err(_) => return,
                Ok(None) => thread::sleep(Duration::from_millis(10)),
            }
        }
        kill_group(self.child.id());
        let _ = self.child.wait();
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        if matches!(self.child.try_wait(), Ok(None)) {
            self.stop();
        }
    }
}

/// Kills the server and every process it started: they share its group.
#[cfg(unix)]
fn kill_group(pid: u32) {
    // SAFETY: kill only sends a signal. The child is not reaped yet, so its
    // pid, and the group id, still belong to it.
    unsafe {
        if libc::kill(-(pid as libc::pid_t), libc::SIGKILL) != 0 {
            libc::kill(pid as libc::pid_t, libc::SIGKILL);
        }
    }
}

#[cfg(not(unix))]
fn kill_group(pid: u32) {
    let _ = Command::new("taskkill").args(["/T", "/F", "/PID", &pid.to_string()]).status();
}

/// Sends `Timeout` for `request` after `after`.
pub fn timeout(events: &Sender<Event>, conn: u32, request: i64, after: Duration) {
    let events = events.clone();
    thread::spawn(move || {
        thread::sleep(after);
        let _ = events.send(Event::Language(Incoming::Timeout { conn, request }));
    });
}
