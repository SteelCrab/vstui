//! How vstui talks to a language server: messages over a connection that
//! a `Spawner` makes. Real servers are child processes; tests use fakes.

use std::io::{self, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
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
    /// A request the UI waits on is still unanswered at its time limit.
    Timeout {
        conn: u32,
        request: i64,
    },
    /// A UI request that waited for a starting server reached its time
    /// limit.
    Waited {
        ui: u64,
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
        Ok(Box::new(Process { stdin: child.stdin.take(), child, stopped: false }))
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
    stopped: bool,
}

impl Transport for Process {
    fn send(&mut self, message: &Value) -> io::Result<()> {
        match &mut self.stdin {
            Some(stdin) => write_message(stdin, message),
            None => Err(io::Error::new(io::ErrorKind::BrokenPipe, "the connection is closed")),
        }
    }

    /// Processes the server started stay in its group after it exits;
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

/// Kills the server and every process it started: they share its group.
#[cfg(unix)]
pub fn kill_group(pid: u32) {
    // SAFETY: kill only sends a signal. The child is not reaped yet, so its
    // pid, and the group id, still belong to it.
    unsafe {
        if libc::kill(-(pid as libc::pid_t), libc::SIGKILL) != 0 {
            libc::kill(pid as libc::pid_t, libc::SIGKILL);
        }
    }
}

/// Kills what is left of an exited server's group. A pid is not given to
/// a new process while a group with its number has members, so this
/// reaches only the server's own children.
#[cfg(unix)]
pub fn kill_group_only(pid: u32) {
    // SAFETY: kill only sends a signal.
    unsafe {
        libc::kill(-(pid as libc::pid_t), libc::SIGKILL);
    }
}

#[cfg(not(unix))]
pub fn kill_group_only(_pid: u32) {}

#[cfg(not(unix))]
pub fn kill_group(pid: u32) {
    let _ = Command::new("taskkill").args(["/T", "/F", "/PID", &pid.to_string()]).status();
}

/// Share one timer across requests. Typing in a call can generate a
/// signature request per character, each with a multi-second deadline.
pub fn deadlines(events: Sender<Event>) -> Sender<(Instant, Incoming)> {
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut pending = std::collections::BTreeMap::<Instant, Vec<Incoming>>::new();
        loop {
            let next = match pending.first_key_value() {
                None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
                Some((&at, _)) if at <= Instant::now() => Err(RecvTimeoutError::Timeout),
                Some((&at, _)) => rx.recv_timeout(at.saturating_duration_since(Instant::now())),
            };
            match next {
                Ok((at, incoming)) => pending.entry(at).or_default().push(incoming),
                Err(RecvTimeoutError::Disconnected) => break,
                Err(RecvTimeoutError::Timeout) => {
                    if let Some((_, due)) = pending.pop_first() {
                        for incoming in due {
                            if events.send(Event::Language(incoming)).is_err() {
                                return;
                            }
                        }
                    }
                }
            }
        }
    });
    tx
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn a_new_earlier_deadline_and_equal_deadlines_are_not_lost() -> Result<(), Box<dyn std::error::Error>> {
        let (events, rx) = mpsc::channel();
        let timer = deadlines(events);
        let now = Instant::now();
        timer.send((now + Duration::from_secs(30), Incoming::Waited { ui: 3 }))?;
        for ui in [1, 2] {
            timer.send((now + Duration::from_millis(10), Incoming::Waited { ui }))?;
        }
        for expected in [1, 2] {
            let event = rx.recv_timeout(Duration::from_secs(2))?;
            assert!(matches!(event, Event::Language(Incoming::Waited { ui }) if ui == expected));
        }
        drop(timer);
        assert!(matches!(rx.recv_timeout(Duration::from_secs(2)), Err(RecvTimeoutError::Disconnected)));
        Ok(())
    }

    fn alive(pid: i32) -> bool {
        // SAFETY: signal 0 only checks that the process exists.
        unsafe { libc::kill(pid, 0) == 0 }
    }

    #[test]
    fn the_children_of_a_server_that_exits_are_killed() {
        let dir = tempfile::tempdir().unwrap();
        let pid_file = dir.path().join("pid");
        let script = format!("sleep 30 </dev/null >/dev/null 2>&1 & echo $! > '{}'; exit 0", pid_file.display());
        let (tx, rx) = std::sync::mpsc::channel();
        let mut transport = Processes::default().spawn(Path::new("/bin/sh"), &["-c".into(), script], dir.path(), 1, tx).unwrap();
        loop {
            match rx.recv_timeout(Duration::from_secs(30)).unwrap() {
                Event::Language(Incoming::Closed { .. }) => break,
                _ => continue,
            }
        }
        let child: i32 = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();
        transport.stop();
        // The child sleeps 30 s: it is still there after 10 s unless killed.
        let deadline = Instant::now() + Duration::from_secs(10);
        while alive(child) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        let left = alive(child);
        if left {
            // SAFETY: the test started this process.
            unsafe { libc::kill(child, libc::SIGKILL) };
        }
        assert!(!left, "the server's child is still running");
    }
}
