//! A pseudo-terminal and the program on it. The program starts through
//! the server binary as launcher (`exec_in_terminal`): a fresh process
//! that makes a new session with the pseudo-terminal as its controlling
//! terminal, then runs the program. So the program never reaches the
//! editor's own terminal, and nothing unsafe runs after a fork of the
//! server, which has threads.

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command, ExitStatus};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

/// The first argument that makes the server binary a terminal launcher;
/// see `exec_in_terminal`.
pub const TERMINAL_FLAG: &str = "--exec-in-terminal";

/// How long a closed terminal's program gets to exit after SIGHUP before
/// it is killed.
pub const GRACE: Duration = Duration::from_millis(1000);

/// Variables of the editor's own terminal. Programs in vstui's terminal
/// would talk to the wrong terminal with them, or use a wrong size.
const OUTER: &[&str] = &[
    "LINES",
    "COLUMNS",
    "TERM",
    "TERMINFO",
    "COLORTERM",
    "COLORFGBG",
    "TERM_PROGRAM",
    "TERM_PROGRAM_VERSION",
    "TERM_SESSION_ID",
    "TMUX",
    "TMUX_PANE",
    "STY",
    "WINDOWID",
    "VTE_VERSION",
    "WT_SESSION",
    "WT_PROFILE_ID",
    "LC_TERMINAL",
    "LC_TERMINAL_VERSION",
];

/// Prefixes of more such variables.
const OUTER_PREFIXES: &[&str] = &["KITTY_", "WEZTERM_", "ITERM_", "ALACRITTY_", "GHOSTTY_", "KONSOLE_", "HERDR_"];

/// The environment of a terminal's program: `base` (the server's) without
/// the editor terminal's variables, then vstui's terminal variables, then
/// `settings` (`terminal.integrated.env`; `None` removes), then `extra`
/// (the request's).
pub fn environment(
    base: impl Iterator<Item = (OsString, OsString)>,
    settings: &[(String, Option<String>)],
    extra: Option<&BTreeMap<String, Option<String>>>,
) -> Vec<(OsString, OsString)> {
    let outer = |name: &OsStr| {
        let name = name.to_string_lossy();
        OUTER.contains(&name.as_ref()) || OUTER_PREFIXES.iter().any(|p| name.starts_with(p))
    };
    let mut env: BTreeMap<OsString, OsString> = base.filter(|(k, _)| !outer(k)).collect();
    let fixed = [
        ("TERM", "xterm-256color"),
        ("COLORTERM", "truecolor"),
        ("TERM_PROGRAM", "vstui"),
        ("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION")),
    ];
    for (k, v) in fixed {
        env.insert(k.into(), v.into());
    }
    let settings = settings.iter().map(|(k, v)| (k, v));
    for (k, v) in settings.chain(extra.into_iter().flatten()) {
        match v {
            Some(v) => env.insert(k.into(), v.into()),
            None => env.remove(OsStr::new(k)),
        };
    }
    env.into_iter().collect()
}

/// What to run on a new pseudo-terminal.
pub struct Spawn<'a> {
    pub program: &'a Path,
    pub args: &'a [String],
    pub cwd: &'a Path,
    pub env: Vec<(OsString, OsString)>,
    pub rows: u16,
    pub cols: u16,
    /// The server binary; without one (tests), the child makes its new
    /// session itself between fork and exec.
    pub launcher: Option<&'a Path>,
}

/// The parent's side of the pseudo-terminal, and the program.
pub struct Pty {
    pub master: File,
    pub child: Child,
}

pub fn spawn(spawn: Spawn) -> io::Result<Pty> {
    let (master, slave) = open(spawn.rows, spawn.cols)?;
    let mut command = match spawn.launcher {
        Some(launcher) => {
            let mut command = Command::new(launcher);
            command.arg(TERMINAL_FLAG).arg(spawn.program);
            command
        }
        None => {
            let mut command = Command::new(spawn.program);
            // SAFETY: setsid and ioctl are async-signal-safe system calls;
            // nothing else runs between fork and exec.
            unsafe {
                command.pre_exec(|| take_terminal().map_err(|_| io::Error::last_os_error()));
            }
            command
        }
    };
    command.args(spawn.args).current_dir(spawn.cwd).env_clear().envs(spawn.env);
    command.stdin(slave.try_clone()?).stdout(slave.try_clone()?).stderr(slave);
    let child = command.spawn()?;
    // The parent's copies of the slave are closed with `command`: the
    // master then reads the end when the program closes its side.
    drop(command);
    Ok(Pty { master, child })
}

/// Makes a new session whose controlling terminal is stdin.
fn take_terminal() -> Result<(), ()> {
    // SAFETY: setsid changes only this process's session; TIOCSCTTY only
    // makes fd 0, a terminal, the session's controlling terminal.
    unsafe {
        if libc::setsid() == -1 || libc::ioctl(0, libc::TIOCSCTTY as _, 0) == -1 {
            return Err(());
        }
    }
    Ok(())
}

/// Runs `args` (a program and its arguments) in place of this process, in
/// a new session with stdin, a pseudo-terminal, as controlling terminal.
pub fn exec_in_terminal(args: &[OsString]) -> ! {
    let Some((program, rest)) = args.split_first() else { std::process::exit(2) };
    if take_terminal().is_err() {
        eprintln!("vstui: cannot make the terminal: {}", io::Error::last_os_error());
        std::process::exit(126);
    }
    let error = Command::new(program).args(rest).exec();
    eprintln!("{}: {error}", program.to_string_lossy());
    std::process::exit(126)
}

fn winsize(rows: u16, cols: u16) -> libc::winsize {
    libc::winsize { ws_row: rows, ws_col: cols, ws_xpixel: 0, ws_ypixel: 0 }
}

/// Opens a pseudo-terminal of the size; returns its master and slave.
pub(super) fn open(rows: u16, cols: u16) -> io::Result<(File, File)> {
    let (mut master, mut slave) = (-1, -1);
    let mut size = winsize(rows, cols);
    // SAFETY: openpty writes the two fds; the name and terminal settings
    // are not asked for. The size is a raw pointer because it is `*mut` on
    // macOS and `*const` on Linux.
    if unsafe { libc::openpty(&mut master, &mut slave, std::ptr::null_mut(), std::ptr::null_mut(), &raw mut size) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: openpty opened both fds, and nothing else owns them.
    let (master, slave) = unsafe { (File::from_raw_fd(master), File::from_raw_fd(slave)) };
    for file in [&master, &slave] {
        // SAFETY: only the fd's close-on-exec flag changes, so other
        // programs the server starts do not get it.
        if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) } == -1 {
            return Err(io::Error::last_os_error());
        }
    }
    utf8_input(&slave);
    Ok((master, slave))
}

/// Erasing in the line editor of the terminal removes whole UTF-8 chars.
fn utf8_input(slave: &File) {
    // SAFETY: tcgetattr writes only into `attrs`, which tcsetattr reads.
    unsafe {
        let mut attrs: libc::termios = std::mem::zeroed();
        if libc::tcgetattr(slave.as_raw_fd(), &mut attrs) == 0 {
            attrs.c_iflag |= libc::IUTF8;
            libc::tcsetattr(slave.as_raw_fd(), libc::TCSANOW, &attrs);
        }
    }
}

/// Tells the program its terminal's new size (it gets SIGWINCH).
pub fn set_size(master: &File, rows: u16, cols: u16) -> io::Result<()> {
    let size = winsize(rows, cols);
    // SAFETY: TIOCSWINSZ reads the size from `size`.
    match unsafe { libc::ioctl(master.as_raw_fd(), libc::TIOCSWINSZ as _, &size) } {
        -1 => Err(io::Error::last_os_error()),
        _ => Ok(()),
    }
}

/// The program, which leads its own process group.
pub struct Process {
    pub pid: u32,
    /// The program was reaped: its pid may now belong to another process,
    /// which must not get signals.
    reaped: Mutex<bool>,
}

impl Process {
    pub fn new(pid: u32) -> Self {
        Self { pid, reaped: Mutex::new(false) }
    }

    /// Hangs up the program's process group (SIGHUP, as closing a
    /// terminal window does), and kills it after a grace time.
    pub fn hang_up(self: &std::sync::Arc<Self>) {
        if *self.reaped.lock().unwrap_or_else(|e| e.into_inner()) {
            return;
        }
        self.signal(libc::SIGHUP);
        let process = std::sync::Arc::clone(self);
        thread::spawn(move || {
            thread::sleep(GRACE);
            process.signal(libc::SIGKILL);
        });
    }

    /// Sends a signal to the program's process group, unless the program
    /// was reaped.
    pub fn signal(&self, signal: libc::c_int) {
        let reaped = self.reaped.lock().unwrap_or_else(|e| e.into_inner());
        if *reaped {
            return;
        }
        // SAFETY: kill only sends a signal; a group that is gone gives
        // ESRCH. Right after the start the launcher may not lead its group
        // yet: then it gets the signal itself.
        unsafe {
            if libc::kill(-(self.pid as libc::pid_t), signal) != 0 {
                libc::kill(self.pid as libc::pid_t, signal);
            }
        }
    }

    /// The program was reaped.
    pub fn reaped(&self) -> bool {
        *self.reaped.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Waits until the program exits, without reaping it.
    pub fn wait_exit(&self) {
        loop {
            // SAFETY: waitid writes only into `info`, which lives on this
            // stack. WNOWAIT leaves the program a zombie, so its pid is not
            // reused before `reaped` is set.
            let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
            let done = unsafe { libc::waitid(libc::P_PID, self.pid as libc::id_t, &mut info, libc::WEXITED | libc::WNOWAIT) };
            if done == 0 || io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
                return;
            }
        }
    }

    /// Reaps the program, once `wait_exit` returned.
    pub fn reap(&self, child: &mut Child) -> io::Result<ExitStatus> {
        *self.reaped.lock().unwrap_or_else(|e| e.into_inner()) = true;
        child.wait()
    }
}
