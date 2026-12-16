//! One turn's agent process: started in the workspace with the prompt on
//! stdin, read on threads, stopped with its whole process group.

use std::cell::Cell;
use std::collections::VecDeque;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStderr, Command, ExitStatus, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::thread;
use std::time::Duration;

use vstui_protocol::AgentEvent;

use super::claude::ClaudeParser;
use super::codex::CodexParser;
use super::{Output, Parsed};
use crate::Event;

/// Lines of stderr an error shows.
const STDERR_LINES: usize = 5;
/// How long a stopped agent gets to exit before it is killed.
const GRACE: Duration = Duration::from_millis(1000);

/// How the agent's stdout reads.
pub enum Format {
    Claude,
    Codex,
    /// Text, shown as it arrives.
    Plain,
}

/// The program to run and how to read it.
pub struct Launch {
    pub program: String,
    pub args: Vec<String>,
    pub format: Format,
    /// What to say when the program is not found.
    pub missing: String,
}

/// A running agent process.
pub struct Handle {
    pid: u32,
    stopped: Arc<AtomicBool>,
}

impl Handle {
    /// Stops the agent and every process it started: they all share its
    /// process group. They get SIGTERM, then SIGKILL after a grace time.
    pub fn stop(&self) {
        if self.stopped.swap(true, Ordering::SeqCst) {
            return;
        }
        let pid = self.pid;
        signal_group(pid, Signal::Term);
        thread::spawn(move || {
            thread::sleep(GRACE);
            signal_group(pid, Signal::Kill);
        });
    }
}

enum Signal {
    Term,
    Kill,
}

#[cfg(unix)]
fn signal_group(pid: u32, signal: Signal) {
    let signal = match signal {
        Signal::Term => libc::SIGTERM,
        Signal::Kill => libc::SIGKILL,
    };
    // SAFETY: kill only sends a signal; a group that is gone gives ESRCH.
    unsafe {
        libc::kill(-(pid as libc::pid_t), signal);
    }
}

#[cfg(not(unix))]
fn signal_group(pid: u32, _signal: Signal) {
    let _ = Command::new("taskkill").args(["/T", "/F", "/PID", &pid.to_string()]).status();
}

/// Starts `launch` in `root` and sends its output as `Event::Agent` for
/// `turn`, ending with `done`. A program that cannot start sends an error
/// and `done` at once.
pub fn start(launch: Launch, root: &Path, prompt: String, turn: u32, tx: Sender<Event>) -> Option<Handle> {
    let send = {
        let tx = tx.clone();
        move |parsed: Parsed| {
            let _ = tx.send(Event::Agent(Output { turn, parsed }));
        }
    };
    let mut command = Command::new(&launch.program);
    command.args(&launch.args).current_dir(root).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(e) => {
            let message = if e.kind() == io::ErrorKind::NotFound { launch.missing } else { format!("{}: {e}", launch.program) };
            send(Parsed::Event(AgentEvent::Error { message }));
            send(Parsed::Event(AgentEvent::Done { ok: false, stopped: false }));
            return None;
        }
    };
    let stopped = Arc::new(AtomicBool::new(false));
    let handle = Handle { pid: child.id(), stopped: Arc::clone(&stopped) };
    if let Some(mut stdin) = child.stdin.take() {
        // A program that does not read its stdin must not block the server.
        thread::spawn(move || {
            let _ = stdin.write_all(prompt.as_bytes());
        });
    }
    let name = Path::new(&launch.program).file_name().map_or(launch.program.clone(), |n| n.to_string_lossy().into_owned());
    let root = root.to_path_buf();
    thread::spawn(move || read_turn(child, launch.format, &root, &name, &stopped, send));
    Some(handle)
}

/// Reads the agent's output until it exits, then sends what the exit says
/// and `done`. Once stopped, its output is no longer shown.
fn read_turn(mut child: Child, format: Format, root: &Path, name: &str, stopped: &AtomicBool, send: impl Fn(Parsed)) {
    let stderr = child.stderr.take().map(|e| thread::spawn(move || tail(e)));
    let failed = Cell::new(false);
    let mut forward = |parsed: Parsed| {
        if matches!(parsed, Parsed::Event(_)) && stopped.load(Ordering::SeqCst) {
            return;
        }
        if matches!(parsed, Parsed::Event(AgentEvent::Error { .. })) {
            failed.set(true);
        }
        send(parsed);
    };
    if let Some(stdout) = child.stdout.take() {
        let mut reader = BufReader::new(stdout);
        match format {
            Format::Plain => read_plain(&mut reader, &mut forward),
            Format::Claude => {
                let mut parser = ClaudeParser::new(root.to_path_buf());
                read_lines(&mut reader, |line| parser.line(line).into_iter().for_each(&mut forward));
            }
            Format::Codex => {
                let mut parser = CodexParser::new(root.to_path_buf());
                read_lines(&mut reader, |line| parser.line(line).into_iter().for_each(&mut forward));
            }
        }
    }
    let status = child.wait();
    let tail = stderr.and_then(|t| t.join().ok()).unwrap_or_default();
    if stopped.load(Ordering::SeqCst) {
        return send(Parsed::Event(AgentEvent::Done { ok: false, stopped: true }));
    }
    let ok = match status {
        Ok(status) if status.success() => !failed.get(),
        Ok(status) => {
            // The agent's own error says more than its exit.
            if !failed.get() {
                forward(Parsed::Event(AgentEvent::Error { message: exit_message(name, status, &tail) }));
            }
            false
        }
        Err(e) => {
            forward(Parsed::Event(AgentEvent::Error { message: format!("{name}: {e}") }));
            false
        }
    };
    send(Parsed::Event(AgentEvent::Done { ok, stopped: false }));
}

/// Sends text as it arrives. A char split between reads waits for its
/// other bytes.
fn read_plain(reader: &mut impl Read, forward: &mut impl FnMut(Parsed)) {
    let mut buf = [0u8; 4096];
    let mut pending: Vec<u8> = Vec::new();
    loop {
        let n = match reader.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        pending.extend_from_slice(&buf[..n]);
        let valid = match std::str::from_utf8(&pending) {
            Ok(_) => pending.len(),
            // Bytes that can never be valid are shown as they are.
            Err(e) if e.error_len().is_some() => pending.len(),
            Err(e) => e.valid_up_to(),
        };
        let text = String::from_utf8_lossy(&pending[..valid]).into_owned();
        pending.drain(..valid);
        if !text.is_empty() {
            forward(Parsed::Event(AgentEvent::Text { text }));
        }
    }
    if !pending.is_empty() {
        forward(Parsed::Event(AgentEvent::Text { text: String::from_utf8_lossy(&pending).into_owned() }));
    }
}

fn read_lines(reader: &mut impl BufRead, mut line: impl FnMut(&str)) {
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf) {
            Ok(0) | Err(_) => break,
            Ok(_) => line(String::from_utf8_lossy(&buf).trim_end()),
        }
    }
}

/// The last lines of stderr that are not blank.
fn tail(stderr: ChildStderr) -> Vec<String> {
    let mut lines = VecDeque::new();
    read_lines(&mut BufReader::new(stderr), |line| {
        if line.trim().is_empty() {
            return;
        }
        if lines.len() == STDERR_LINES {
            lines.pop_front();
        }
        lines.push_back(line.to_string());
    });
    lines.into()
}

/// `claude exited with code 1.` and the last lines of stderr.
fn exit_message(name: &str, status: ExitStatus, tail: &[String]) -> String {
    let how = match status.code() {
        Some(code) => format!("{name} exited with code {code}."),
        None => format!("{name} was ended by a signal."),
    };
    std::iter::once(how).chain(tail.iter().cloned()).collect::<Vec<_>>().join("\n")
}
