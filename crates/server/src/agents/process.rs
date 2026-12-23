//! One turn's agent process: started in the workspace with the prompt on
//! stdin, in a session of its own, read on threads, stopped with its whole
//! process group.

use std::cell::Cell;
use std::collections::VecDeque;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::Arc;
#[cfg(unix)]
use std::sync::Mutex;
use std::thread;
#[cfg(unix)]
use std::time::Duration;

use vstui_protocol::AgentEvent;

use super::antigravity::{self, AntigravityParser};
use super::claude::ClaudeParser;
use super::codex::CodexParser;
use super::opencode::OpenCodeParser;
use super::rollout::SessionLog;
use super::{Output, Parsed};
use crate::Event;

/// Lines of stderr an error shows.
const STDERR_LINES: usize = 5;
const STDERR_LINE_BYTES: usize = 16 * 1024;
// Allow a turn's 10 MiB of base64-encoded raster results plus JSON metadata.
const EVENT_LINE_BYTES: usize = 16 * 1024 * 1024;
/// How long a stopped agent gets to exit before it is killed.
#[cfg(unix)]
const GRACE: Duration = Duration::from_millis(1000);

/// How the agent's stdout reads.
pub enum Format {
    Claude,
    Codex,
    Antigravity,
    OpenCode,
    /// Text, shown as it arrives.
    Plain,
}

/// The program to run and how to read it.
pub struct Launch {
    pub program: String,
    pub args: Vec<String>,
    /// Variables for this process only, on top of the server's environment.
    pub env: Vec<(String, String)>,
    pub format: Format,
    /// What to say when the program is not found.
    pub missing: String,
}

/// A running agent process.
pub struct Handle {
    group: Arc<Group>,
    stopped: Arc<AtomicBool>,
}

impl Handle {
    /// Stop the entire Unix process group or Windows job.
    pub fn stop(&self) {
        if self.stopped.swap(true, Ordering::SeqCst) {
            return;
        }
        #[cfg(windows)]
        self.group.job.terminate();
        #[cfg(unix)]
        {
            self.group.signal(Signal::Term);
            let group = Arc::clone(&self.group);
            thread::spawn(move || {
                thread::sleep(GRACE);
                group.signal(Signal::Kill);
            });
        }
    }
}

/// A process tree owned by a single agent turn.
struct Group {
    #[cfg(windows)]
    job: crate::windows::Job,
    #[cfg(unix)]
    pid: u32,
    /// The agent was reaped: its pid, and so the group id, may now belong
    /// to another process, which must not get the signals.
    #[cfg(unix)]
    reaped: Mutex<bool>,
}

#[cfg(windows)]
impl Group {
    fn wait(&self, child: &mut Child) -> io::Result<ExitStatus> {
        let status = child.wait();
        self.job.terminate();
        status
    }
}

#[cfg(unix)]
impl Group {
    fn signal(&self, signal: Signal) {
        let reaped = self.reaped.lock().unwrap_or_else(|e| e.into_inner());
        if !*reaped {
            signal_group(self.pid, signal);
        }
    }

    /// Waits until the agent exits, then reaps it.
    fn wait(&self, child: &mut Child) -> io::Result<ExitStatus> {
        wait_without_reaping(self.pid);
        *self.reaped.lock().unwrap_or_else(|e| e.into_inner()) = true;
        child.wait()
    }
}

#[cfg(unix)]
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
    // Right after the start the launcher may not have made its group yet:
    // then it gets the signal itself.
    unsafe {
        if libc::kill(-(pid as libc::pid_t), signal) != 0 {
            libc::kill(pid as libc::pid_t, signal);
        }
    }
}

/// Returns once the process exited, leaving it a zombie, so its pid is
/// not reused yet.
#[cfg(unix)]
fn wait_without_reaping(pid: u32) {
    loop {
        // SAFETY: waitid writes only into `info`, which lives on this stack.
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let done = unsafe { libc::waitid(libc::P_PID, pid as libc::id_t, &mut info, libc::WEXITED | libc::WNOWAIT) };
        if done == 0 || io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
            return;
        }
    }
}

/// The first argument that makes the server binary a launcher: it starts
/// a new session, then runs the rest of its arguments; see
/// `exec_in_new_session`.
#[cfg(unix)]
pub const NEW_SESSION_FLAG: &str = "--exec-in-new-session";

/// Runs `args` (a program and its arguments) in a new session of its own,
/// in place of this process: it leads its own process group, so stopping
/// reaches its children, and has no controlling terminal, so a tool that
/// opens /dev/tty fails at once instead of writing over the editor. Done
/// in a fresh process: `setsid` after a fork of the server, which has
/// threads, is not safe (macOS kills such children now and then).
#[cfg(unix)]
pub fn exec_in_new_session(args: &[std::ffi::OsString]) -> ! {
    use std::os::unix::process::CommandExt;
    let Some((program, rest)) = args.split_first() else { std::process::exit(2) };
    // SAFETY: setsid changes only this process's session.
    unsafe {
        libc::setsid();
    }
    let error = Command::new(program).args(rest).exec();
    eprintln!("{}: {error}", program.to_string_lossy());
    std::process::exit(126)
}

/// The program's path: as given when it has a `/`, else the first match
/// on PATH. `None` when there is no such file. Looked up here because the
/// launcher would only find out after it started.
#[cfg(unix)]
pub(crate) fn find_program(program: &str) -> Option<PathBuf> {
    if program.contains('/') {
        let path = PathBuf::from(program);
        return path.is_file().then_some(path);
    }
    std::env::split_paths(&std::env::var_os("PATH")?).map(|dir| dir.join(program)).find(|p| p.is_file())
}

#[cfg(windows)]
pub(crate) fn find_program(program: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    crate::windows::program(program, &std::env::current_dir().ok()?, &path, true)
}

pub(crate) fn child_command(program: &Path, launcher: Option<&Path>) -> Command {
    #[cfg(unix)]
    if let Some(launcher) = launcher {
        let mut command = Command::new(launcher);
        command.arg(NEW_SESSION_FLAG).arg(program);
        return command;
    }
    let mut command = Command::new(program);
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = launcher;
        command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    }
    command
}

/// A selected account must use the CLI's own saved login. Inherited API
/// keys, authentication headers or backend overrides can take precedence.
pub(super) fn select_account(command: &mut Command, format: &Format, home: &Path) {
    let variable = match format {
        Format::Claude => "CLAUDE_CONFIG_DIR",
        Format::Codex => "CODEX_HOME",
        Format::Antigravity | Format::OpenCode | Format::Plain => return,
    };
    for key in [
        "CODEX_API_KEY",
        "CODEX_ACCESS_TOKEN",
        "OPENAI_API_KEY",
        "OPENAI_BASE_URL",
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "ANTHROPIC_BASE_URL",
        "ANTHROPIC_CUSTOM_HEADERS",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
        "CLAUDE_CODE_OAUTH_SCOPES",
        "CLAUDE_CODE_USE_ANTHROPIC_AWS",
        "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
        "CLAUDE_CODE_USE_BEDROCK",
        "CLAUDE_CODE_USE_FOUNDRY",
        "CLAUDE_CODE_USE_MANTLE",
        "CLAUDE_CODE_USE_VERTEX",
    ] {
        command.env_remove(key);
    }
    command.env(variable, home);
}

/// Starts `launch` in `root` and sends its output as `Event::Agent` for
/// `turn`, ending with `done`. A program that cannot start sends an error
/// and `done` at once. With a `launcher` (the server binary), the agent
/// runs in a new session; without one (tests), in a new process group.
pub fn start(
    launch: Launch,
    root: &Path,
    prompt: String,
    turn: u32,
    tx: Sender<Event>,
    launcher: Option<&Path>,
    account_home: Option<&Path>,
) -> Option<Handle> {
    let send = {
        let tx = tx.clone();
        move |parsed: Parsed| {
            let _ = tx.send(Event::Agent(Output { turn, parsed }));
        }
    };
    let fail = |message: String| {
        send(Parsed::Event(AgentEvent::Error { message }));
        send(Parsed::Event(AgentEvent::Done { ok: false, stopped: false }));
    };
    let Some(program) = find_program(&launch.program) else {
        fail(launch.missing);
        return None;
    };
    let mut command = child_command(&program, launcher);
    if let Some(home) = account_home {
        select_account(&mut command, &launch.format, home);
    }
    command.envs(launch.env.iter().map(|(key, value)| (key, value)));
    command.args(&launch.args).current_dir(root).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let log = if matches!(launch.format, Format::Codex) { SessionLog::new(account_home) } else { None };
    #[cfg(windows)]
    let job = match crate::windows::Job::new() {
        Ok(job) => job,
        Err(error) => {
            fail(format!("{}: {error}", launch.program));
            return None;
        }
    };
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            fail(launch.missing);
            return None;
        }
        Err(e) => {
            fail(format!("{}: {e}", launch.program));
            return None;
        }
    };
    let stopped = Arc::new(AtomicBool::new(false));
    #[cfg(windows)]
    let group = {
        use std::os::windows::io::AsHandle;
        if let Err(error) = job.attach(child.as_handle()) && !matches!(child.try_wait(), Ok(Some(_))) {
            let _ = child.kill();
            let _ = child.wait();
            fail(format!("{}: {error}", launch.program));
            return None;
        }
        Arc::new(Group { job })
    };
    #[cfg(unix)]
    let group = Arc::new(Group { pid: child.id(), reaped: Mutex::new(false) });
    let handle = Handle { group: Arc::clone(&group), stopped: Arc::clone(&stopped) };
    if let Some(mut stdin) = child.stdin.take() {
        // A program that does not read its stdin must not block the server.
        let stream_input = matches!(launch.format, Format::Antigravity);
        thread::spawn(move || {
            let prompt = if stream_input { antigravity::input(&prompt) } else { prompt };
            let _ = stdin.write_all(prompt.as_bytes());
        });
    }
    let root = root.to_path_buf();
    thread::spawn(move || read_turn(child, &group, launch, &root, log, &stopped, send));
    Some(handle)
}

/// Reads the agent's output until it exits, then sends what the exit says
/// and `done`. Once stopped, its output is no longer shown.
fn read_turn(mut child: Child, group: &Group, launch: Launch, root: &Path, log: Option<SessionLog>, stopped: &AtomicBool, send: impl Fn(Parsed)) {
    let name = Path::new(&launch.program).file_name().and_then(|n| n.to_str()).unwrap_or(&launch.program);
    let mut codex = None;
    let mut missing_response = false;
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
        match launch.format {
            Format::Plain => read_plain(&mut reader, &mut forward),
            Format::Claude => {
                let mut parser = ClaudeParser::new(root.to_path_buf());
                read_lines(&mut reader, EVENT_LINE_BYTES, |line| parser.line(line).into_iter().for_each(&mut forward));
            }
            Format::Codex => {
                let mut parser = CodexParser::new(root.to_path_buf());
                read_lines(&mut reader, EVENT_LINE_BYTES, |line| parser.line(line).into_iter().for_each(&mut forward));
                codex = Some(parser);
            }
            Format::Antigravity => {
                let mut parser = AntigravityParser::default();
                read_lines(&mut reader, EVENT_LINE_BYTES, |line| parser.line(line).into_iter().for_each(&mut forward));
                missing_response = !parser.complete;
            }
            Format::OpenCode => {
                let mut parser = OpenCodeParser::default();
                read_lines(&mut reader, EVENT_LINE_BYTES, |line| parser.line(line).into_iter().for_each(&mut forward));
                missing_response = !parser.answered;
            }
        }
    }
    let status = group.wait(&mut child);
    let tail = stderr.and_then(|t| t.join().ok()).unwrap_or_default();
    if stopped.load(Ordering::SeqCst) {
        return send(Parsed::Event(AgentEvent::Done { ok: false, stopped: true }));
    }
    let ok = match status {
        Ok(status) if status.success() && missing_response && !failed.get() => {
            // Antigravity explains on stderr when headless mode refused a tool.
            let message = std::iter::once(format!("{name} did not return a complete response."))
                .chain(tail.iter().cloned()).collect::<Vec<_>>().join("\n");
            forward(Parsed::Event(AgentEvent::Error { message }));
            false
        }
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
    if let Some(usage) = codex.and_then(|parser| parser.finish(log.as_ref().filter(|_| ok))) {
        forward(usage);
    }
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

pub(super) fn read_lines(reader: &mut impl BufRead, limit: usize, mut line: impl FnMut(&str)) {
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match reader.take((limit + 1) as u64).read_until(b'\n', &mut buf) {
            Ok(0) | Err(_) => break,
            // Never parse a partial event or its unbounded tail as a new event.
            Ok(n) if n > limit && !buf.ends_with(b"\n") => {
                if reader.skip_until(b'\n').is_err() {
                    break;
                }
            }
            Ok(_) => line(String::from_utf8_lossy(&buf).trim_end()),
        }
    }
}

/// The last lines of stderr that are not blank.
fn tail(stderr: ChildStderr) -> Vec<String> {
    let mut lines = VecDeque::new();
    read_lines(&mut BufReader::new(stderr), STDERR_LINE_BYTES, |line| {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oversized_events_are_drained_without_parsing_their_tail_or_losing_the_next_line() {
        let mut input = BufReader::with_capacity(3, &b"12345678\n123456789{\"ok\":1}\nnext\nlast"[..]);
        let mut events = Vec::new();
        read_lines(&mut input, 8, |s| events.push(s.to_owned()));
        assert_eq!(events, ["12345678", "next", "last"]);
    }

    #[test]
    fn selected_profiles_override_inherited_authentication_only_in_the_child() {
        for (format, variable) in [(Format::Claude, "CLAUDE_CONFIG_DIR"), (Format::Codex, "CODEX_HOME")] {
            let mut command = Command::new("fake-agent");
            let overrides = [
                "OPENAI_API_KEY",
                "CODEX_API_KEY",
                "CODEX_ACCESS_TOKEN",
                "ANTHROPIC_API_KEY",
                "ANTHROPIC_AUTH_TOKEN",
                "CLAUDE_CODE_OAUTH_TOKEN",
                "CLAUDE_CODE_USE_VERTEX",
            ];
            for key in overrides {
                command.env(key, "inherited");
            }
            command.env(variable, "default").env("LANG", "C");
            let home = Path::new("/provider/account");
            select_account(&mut command, &format, home);
            let env = command.get_envs().collect::<std::collections::BTreeMap<_, _>>();
            for key in overrides {
                assert_eq!(env[std::ffi::OsStr::new(key)], None);
            }
            assert_eq!(env[std::ffi::OsStr::new(variable)], Some(home.as_os_str()));
            assert_eq!(env[std::ffi::OsStr::new("LANG")], Some(std::ffi::OsStr::new("C")));
        }
    }
}
