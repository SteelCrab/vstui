//! The threads of a terminal. One reads the program's output into the
//! emulator and tells the main loop at most once a frame, so heavy output
//! does not flood the UI; one writes input, so the main loop never waits
//! for a program that does not read.

use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;
use std::process::Child;
use std::sync::mpsc::{Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::Output;
use super::emulator::Emulator;
use super::pty::Process;
use crate::Event;

/// The shortest time between two screens of a terminal.
pub const FRAME: Duration = Duration::from_millis(16);

/// What the reading thread works with.
pub struct Reader {
    pub id: u32,
    pub master: File,
    /// Ends (reads end of file) when the terminal is closed.
    pub waker: UnixStream,
    pub emulator: Arc<Mutex<Emulator>>,
    /// Where answers to the program's questions go.
    pub input: Sender<Vec<u8>>,
    pub events: Sender<Event>,
    pub child: Child,
    pub process: Arc<Process>,
    /// For a command terminal: its command line, for the closing message.
    pub command: Option<String>,
}

/// What `poll` saw.
struct Ready {
    output: bool,
    closed: bool,
}

/// Waits until the master or the waker has something, or `timeout`.
fn wait(master: &File, waker: &UnixStream, timeout: Option<Duration>) -> io::Result<Ready> {
    let mut fds = [
        libc::pollfd { fd: master.as_raw_fd(), events: libc::POLLIN, revents: 0 },
        libc::pollfd { fd: waker.as_raw_fd(), events: libc::POLLIN, revents: 0 },
    ];
    let ms = timeout.map_or(-1, |t| t.as_millis().min(i32::MAX as u128) as libc::c_int);
    // SAFETY: poll writes only the `revents` of the two entries.
    match unsafe { libc::poll(fds.as_mut_ptr(), 2, ms) } {
        -1 => Err(io::Error::last_os_error()),
        _ => Ok(Ready { output: fds[0].revents != 0, closed: fds[1].revents != 0 }),
    }
}

/// Reads until the program closes the terminal or the terminal is closed;
/// then reaps the program and reports its exit, unless closed.
pub fn read(mut r: Reader) {
    let send = |output: Output| {
        let _ = r.events.send(Event::Terminal(output));
    };
    let mut buf = vec![0u8; 64 * 1024];
    let mut dirty = false;
    let mut last: Option<Instant> = None;
    let mut closed = false;
    loop {
        let timeout = dirty.then(|| last.map_or(Duration::ZERO, |t| FRAME.saturating_sub(t.elapsed())));
        let ready = match wait(&r.master, &r.waker, timeout) {
            Ok(ready) => ready,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        };
        if ready.closed {
            closed = true;
            break;
        }
        if ready.output {
            match (&r.master).read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let replies = lock(&r.emulator).process(&buf[..n]);
                    if !replies.is_empty() {
                        let _ = r.input.send(replies);
                    }
                    dirty = true;
                }
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                // EIO: every slave fd is closed.
                Err(_) => break,
            }
        }
        if dirty && last.is_none_or(|t| t.elapsed() >= FRAME) {
            send(Output::Changed(r.id));
            last = Some(Instant::now());
            dirty = false;
        }
    }
    // The master closes here, which hangs up what still uses the terminal.
    drop(r.master);
    let code = r.process.wait(&mut r.child).ok().and_then(|status| status.code());
    if closed {
        return;
    }
    if let Some(command) = &r.command {
        lock(&r.emulator).process(closing_message(command, code).as_bytes());
    }
    send(Output::Changed(r.id));
    send(Output::Exited { id: r.id, code });
}

/// The lines VS Code shows after a task's command ends.
fn closing_message(command: &str, code: Option<i32>) -> String {
    let star = "\x1b[0m\x1b[7m * \x1b[0m ";
    let ended = match code {
        Some(0) => String::new(),
        Some(code) => format!("{star}The terminal process \"{command}\" terminated with exit code: {code}.\r\n"),
        None => format!("{star}The terminal process \"{command}\" was terminated by a signal.\r\n"),
    };
    format!("\r\n{ended}{star}Terminal will be reused by tasks, press any key to close it.\r\n")
}

/// Writes input to the program until the terminal is closed.
pub fn write(master: File, input: Receiver<Vec<u8>>) {
    for bytes in input {
        if (&master).write_all(&bytes).is_err() {
            return;
        }
    }
}

pub fn lock(emulator: &Mutex<Emulator>) -> std::sync::MutexGuard<'_, Emulator> {
    emulator.lock().unwrap_or_else(|e| e.into_inner())
}
