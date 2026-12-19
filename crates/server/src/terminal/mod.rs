//! The integrated terminal: shells and commands on pseudo-terminals of the
//! server's machine, their screens sent as `terminal/screen`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
#[cfg(unix)]
use std::{
    ffi::OsString,
    fs::File,
    os::unix::{fs::PermissionsExt, net::UnixStream},
    sync::mpsc::channel,
    thread,
    time::{Duration, Instant},
};

use vstui_protocol::{
    Notification, TerminalCreateParams, TerminalCreateResult, TerminalExitParams, TerminalInputParams, TerminalOutputParams,
    TerminalResizeParams, TerminalScrollParams,
};

use crate::Event;
use crate::settings::TerminalSettings;
use emulator::Emulator;
#[cfg(unix)]
use pty::Process;
use reader::lock;

mod emulator;
mod environment;
#[cfg(windows)]
mod conpty;
#[cfg(unix)]
mod pty;
mod reader;
#[cfg(all(test, unix))]
mod tests;

#[cfg(unix)]
pub use pty::{TERMINAL_FLAG, exec_in_terminal};

/// What a terminal's reading thread tells the main loop.
#[derive(Debug)]
pub enum Output {
    /// The screen changed; at most one a frame.
    Changed(u32),
    /// The program ended; `code` is none when a signal ended it.
    Exited { id: u32, code: Option<i32> },
    /// Output of a tapped terminal, before `Exited`.
    Data { id: u32, data: String },
}

/// Dropping a terminal hangs up the Unix PTY or terminates the Windows job.
struct Terminal {
    emulator: Arc<Mutex<Emulator>>,
    input: Sender<Vec<u8>>,
    /// For resizing.
    #[cfg(unix)]
    master: File,
    #[cfg(unix)]
    process: Arc<Process>,
    #[cfg(windows)]
    console: conpty::Console,
    /// Its other end wakes the reading thread when this one drops.
    #[cfg(unix)]
    _waker: UnixStream,
    /// Runs a command, not a shell: it stays after the command ends.
    command: bool,
    /// Its exit was sent.
    exit_sent: bool,
}

#[cfg(unix)]
impl Drop for Terminal {
    fn drop(&mut self) {
        self.process.hang_up();
    }
}

#[derive(Default)]
pub struct Terminals {
    terminals: HashMap<u32, Terminal>,
    next_id: u32,
    events: Option<Sender<Event>>,
    /// The server binary, which starts programs on their terminal; see
    /// `pty::exec_in_terminal`.
    pub launcher: Option<PathBuf>,
    /// Notifications for the UI, taken by the main loop.
    notes: Vec<Notification>,
}

impl Terminals {
    pub fn set_events(&mut self, events: Sender<Event>) {
        self.events = Some(events);
    }

    /// Starts the shell, or the request's command, on a new terminal.
    pub fn create(
        &mut self,
        params: TerminalCreateParams,
        root: &Path,
        settings: &TerminalSettings,
    ) -> Result<TerminalCreateResult, String> {
        let events = self.events.clone().ok_or("This server cannot run terminals.")?;
        let (program, args, missing) = match &params.command {
            Some(command) => {
                let (program, args) = command.split_first().ok_or("The terminal's command is empty.")?;
                (program.clone(), args.to_vec(), format!("{program} was not found."))
            }
            None => {
                let shell = crate::tasks::shell(&settings.shell);
                let missing = format!("{shell} was not found. Change terminal.integrated.shell.");
                (shell, settings.shell_args.clone(), missing)
            }
        };
        let cwd = working_folder(params.cwd.as_deref().unwrap_or(&settings.cwd), root)?;
        let env = environment::environment(std::env::vars_os(), &settings.env, params.env.as_ref());
        #[cfg(windows)]
        let path = crate::windows::terminal_program(&program, &cwd, &env).ok_or(missing)?;
        #[cfg(unix)]
        let path = find_program(&program, &cwd, &env).ok_or(missing)?;
        let name = params.name.clone().unwrap_or_else(|| file_name(&program));
        let (rows, cols) = (cells(params.rows), cells(params.cols));
        let id = self.next_id + 1;
        let emulator = Arc::new(Mutex::new(Emulator::new(rows, cols, settings.scrollback)));
        let command = params.command.as_ref().map(|c| c.join(" "));
        #[cfg(windows)]
        let terminal = {
            let spawn = conpty::Spawn { program: &path, args: &args, cwd: &cwd, env, rows, cols };
            conpty::start(spawn, id, emulator, events, command, params.tap.unwrap_or(false)).map_err(|e| format!("{program}: {e}"))?
        };
        #[cfg(unix)]
        let terminal = {
            let spawn = pty::Spawn { program: &path, args: &args, cwd: &cwd, env, rows, cols, launcher: self.launcher.as_deref() };
            let pty = pty::spawn(spawn).map_err(|e| format!("{program}: {e}"))?;
            let io = |e: std::io::Error| format!("{program}: {e}");
            let (waker, wakee) = UnixStream::pair().map_err(io)?;
            let (writer, resizer) = (pty.master.try_clone().map_err(io)?, pty.master.try_clone().map_err(io)?);
            let process = Arc::new(Process::new(pty.child.id()));
            let (input, input_rx) = channel();
            let reader = reader::Reader {
                id,
                master: pty.master,
                waker: wakee,
                emulator: Arc::clone(&emulator),
                input: input.clone(),
                events,
                child: pty.child,
                process: Arc::clone(&process),
                command,
                tap: params.tap.unwrap_or(false),
            };
            thread::spawn(move || reader::read(reader));
            thread::spawn(move || reader::write(writer, input_rx));
            Terminal { emulator, input, master: resizer, process, _waker: waker, command: params.command.is_some(), exit_sent: false }
        };
        self.next_id = id;
        self.terminals.insert(id, terminal);
        self.send_screen(id);
        Ok(TerminalCreateResult { id, name })
    }

    /// Sends text to the program, and shows the live screen again.
    pub fn input(&mut self, params: TerminalInputParams) -> Result<(), String> {
        let terminal = self.get(params.id)?;
        lock(&terminal.emulator).show_live();
        let _ = terminal.input.send(params.data.into_bytes());
        self.send_screen(params.id);
        Ok(())
    }

    pub fn resize(&mut self, params: TerminalResizeParams) -> Result<(), String> {
        let terminal = self.get(params.id)?;
        let (rows, cols) = (cells(params.rows), cells(params.cols));
        #[cfg(windows)]
        terminal.console.resize(rows, cols)?;
        lock(&terminal.emulator).resize(rows, cols);
        // A program that ended has no terminal size to change.
        #[cfg(unix)]
        let _ = pty::set_size(&terminal.master, rows, cols);
        self.send_screen(params.id);
        Ok(())
    }

    pub fn scroll(&mut self, params: TerminalScrollParams) -> Result<(), String> {
        lock(&self.get(params.id)?.emulator).scroll(params.lines);
        self.send_screen(params.id);
        Ok(())
    }

    pub fn clear(&mut self, id: u32) -> Result<(), String> {
        lock(&self.get(id)?.emulator).clear();
        self.send_screen(id);
        Ok(())
    }

    /// Closes a terminal: its program is hung up. A program that had not
    /// ended reports its exit now, with no code: who waits for it (a task,
    /// say) learns that it ended, whoever closed it.
    pub fn kill(&mut self, id: u32) -> Result<(), String> {
        let terminal = self.terminals.remove(&id).ok_or_else(|| unknown(id))?;
        if !terminal.exit_sent {
            self.notes.push(Notification::TerminalExit(TerminalExitParams { id, code: None }));
        }
        Ok(())
    }

    /// Closes every terminal, as quitting does: their programs are hung up,
    /// and those still running after the grace time are killed, before the
    /// server (and the threads that would kill them later) ends.
    #[cfg(unix)]
    pub fn shutdown(&mut self) {
        // Dropping each terminal hangs its program up.
        let processes: Vec<Arc<Process>> = self.terminals.drain().map(|(_, t)| Arc::clone(&t.process)).collect();
        let deadline = Instant::now() + pty::GRACE;
        while processes.iter().any(|p| !p.reaped()) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        for process in &processes {
            process.signal(libc::SIGKILL);
        }
    }

    #[cfg(windows)]
    pub fn shutdown(&mut self) {
        self.terminals.clear();
    }

    /// Handles what a reading thread sent.
    pub fn event(&mut self, output: Output) {
        match output {
            Output::Changed(id) => self.send_screen(id),
            Output::Data { id, data } => {
                if self.terminals.contains_key(&id) {
                    self.notes.push(Notification::TerminalOutput(TerminalOutputParams { id, data }));
                }
            }
            Output::Exited { id, code } => {
                let Some(terminal) = self.terminals.get_mut(&id) else { return };
                terminal.exit_sent = true;
                let command = terminal.command;
                self.notes.push(Notification::TerminalExit(TerminalExitParams { id, code }));
                // A shell's terminal closes with it; a command's stays.
                if !command {
                    self.terminals.remove(&id);
                }
            }
        }
    }

    pub fn take_notes(&mut self) -> Vec<Notification> {
        std::mem::take(&mut self.notes)
    }

    #[cfg(all(test, unix))]
    pub fn pid(&self, id: u32) -> Option<u32> {
        self.terminals.get(&id).map(|t| t.process.pid)
    }

    fn get(&self, id: u32) -> Result<&Terminal, String> {
        self.terminals.get(&id).ok_or_else(|| unknown(id))
    }

    /// Notes the rows of a terminal that changed since it was last sent.
    fn send_screen(&mut self, id: u32) {
        let Some(terminal) = self.terminals.get(&id) else { return };
        if let Some(screen) = lock(&terminal.emulator).update(id) {
            self.notes.push(Notification::TerminalScreen(screen));
        }
    }
}

fn unknown(id: u32) -> String {
    format!("There is no terminal {id}.")
}

/// The folder a terminal starts in: `cwd` against the workspace, or the
/// workspace when empty.
fn working_folder(cwd: &str, root: &Path) -> Result<PathBuf, String> {
    let path = if cwd.trim().is_empty() { root.to_path_buf() } else { root.join(cwd.trim()) };
    match path.is_dir() {
        true => Ok(path),
        false => Err(format!("The terminal's starting folder {} does not exist.", path.display())),
    }
}

/// The program the terminal runs, as its shell would find it (VS Code
/// does the same): a path with a slash from the terminal's folder, a bare
/// name on the terminal's own PATH.
#[cfg(unix)]
fn find_program(program: &str, cwd: &Path, env: &[(OsString, OsString)]) -> Option<PathBuf> {
    let runnable = |path: PathBuf| {
        let mode = std::fs::metadata(&path).ok().filter(|m| m.is_file())?.permissions().mode();
        (mode & 0o111 != 0).then_some(path)
    };
    if program.contains('/') {
        return runnable(cwd.join(program));
    }
    let path = env.iter().find(|(k, _)| k == "PATH").map(|(_, v)| v.as_os_str())?;
    std::env::split_paths(path).filter(|dir| !dir.as_os_str().is_empty()).find_map(|dir| runnable(dir.join(program)))
}

fn file_name(program: &str) -> String {
    Path::new(program).file_name().map_or_else(|| program.to_string(), |n| n.to_string_lossy().into_owned())
}

/// A count of rows or columns the terminal can have.
fn cells(n: u32) -> u16 {
    n.clamp(1, 1000) as u16
}
