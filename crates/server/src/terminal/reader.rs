//! The threads of a terminal. One reads the program's output into the
//! emulator and tells the main loop at most once a frame, so heavy output
//! does not flood the UI; one writes input, so the main loop never waits
//! for a program that does not read; one waits for the program to exit,
//! which the output alone does not tell when a background job keeps the
//! terminal open.

use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;
use std::process::Child;
use std::sync::mpsc::{Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use super::Output;
use super::emulator::Emulator;
use super::pty::Process;
use crate::Event;

/// The shortest time between two screens of a terminal.
pub const FRAME: Duration = Duration::from_millis(16);
/// How long output is still read after the program exited while something
/// else keeps the terminal open (node-pty waits about as long).
const DRAIN: Duration = Duration::from_millis(150);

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
    exited: bool,
}

/// Waits until the master, the waker or the exit watcher has something, or
/// `timeout`. A watcher of `None` is not watched.
fn wait(master: &File, waker: &UnixStream, exit: Option<&UnixStream>, timeout: Option<Duration>) -> io::Result<Ready> {
    let pollfd = |fd| libc::pollfd { fd, events: libc::POLLIN, revents: 0 };
    // poll skips an entry whose fd is negative.
    let mut fds = [pollfd(master.as_raw_fd()), pollfd(waker.as_raw_fd()), pollfd(exit.map_or(-1, |e| e.as_raw_fd()))];
    let ms = timeout.map_or(-1, |t| t.as_millis().min(i32::MAX as u128) as libc::c_int);
    // SAFETY: poll writes only the `revents` of the three entries.
    match unsafe { libc::poll(fds.as_mut_ptr(), 3, ms) } {
        -1 => Err(io::Error::last_os_error()),
        _ => Ok(Ready { output: fds[0].revents != 0, closed: fds[1].revents != 0, exited: fds[2].revents != 0 }),
    }
}

/// The earlier of two optional times.
fn earliest(a: Option<Duration>, b: Option<Duration>) -> Option<Duration> {
    match (a, b) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (a, b) => a.or(b),
    }
}

/// Reads until the program closes the terminal, the program exits (and
/// what it left is read), or the terminal is closed; then reaps the program
/// and reports its exit, unless closed.
pub fn read(mut r: Reader) {
    let send = |output: Output| {
        let _ = r.events.send(Event::Terminal(output));
    };
    // The watcher's end closes when the program exits.
    let (exit, exit_note) = match UnixStream::pair() {
        Ok((exit, note)) => (Some(exit), Some(note)),
        Err(_) => (None, None),
    };
    let process = Arc::clone(&r.process);
    let watcher = thread::spawn(move || {
        process.wait_exit();
        drop(exit_note);
    });
    let mut buf = vec![0u8; 64 * 1024];
    let mut dirty = false;
    let mut last: Option<Instant> = None;
    let mut closed = false;
    // When the program's exit was seen.
    let mut exited: Option<Instant> = None;
    loop {
        let frame = dirty.then(|| last.map_or(Duration::ZERO, |t| FRAME.saturating_sub(t.elapsed())));
        let drain = exited.map(|t| DRAIN.saturating_sub(t.elapsed()));
        let watched = if exited.is_none() { exit.as_ref() } else { None };
        let ready = match wait(&r.master, &r.waker, watched, earliest(frame, drain)) {
            Ok(ready) => ready,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        };
        if ready.closed {
            closed = true;
            break;
        }
        if ready.exited && exited.is_none() {
            exited = Some(Instant::now());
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
        if exited.is_some_and(|t| t.elapsed() >= DRAIN) {
            // Something else, such as a background job, keeps the terminal
            // open. Its group is hung up as closing the terminal does; jobs
            // in groups of their own are left to the hangup of the pty.
            r.process.signal(libc::SIGHUP);
            break;
        }
    }
    // The pty stays open while the writer and the `Terminal` hold their
    // copies of the master; it closes when the terminal is removed.
    drop(r.master);
    // The watcher ends when the program exits; a closed terminal's program
    // was hung up, and is killed if it does not end.
    let _ = watcher.join();
    let code = r.process.reap(&mut r.child).ok().and_then(|status| status.code());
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

#[cfg(test)]
mod tests {
    use std::process::{Command, Stdio};
    use std::sync::mpsc::channel;

    use super::*;

    /// A program that exits while another process keeps the terminal open,
    /// as a shell's background job does: the master reads no end of file
    /// (on Linux it never does), so the exit is noticed by itself.
    #[test]
    fn an_exit_is_noticed_while_the_terminal_stays_open() {
        let (master, slave) = super::super::pty::open(24, 80).unwrap();
        let child = Command::new("/bin/sh").args(["-c", "exit 3"]).stdin(Stdio::null()).stdout(Stdio::null()).spawn().unwrap();
        let (waker, wakee) = UnixStream::pair().unwrap();
        let (events, rx) = channel();
        let (input, _input_rx) = channel();
        let reader = Reader {
            id: 1,
            master,
            waker: wakee,
            emulator: Arc::new(Mutex::new(Emulator::new(24, 80, 10))),
            input,
            events,
            process: Arc::new(Process::new(child.id())),
            child,
            command: None,
        };
        std::thread::spawn(move || read(reader));
        let deadline = Instant::now() + Duration::from_secs(3);
        let code = loop {
            match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(Event::Terminal(Output::Exited { code, .. })) => break code,
                Ok(_) => {}
                Err(_) => panic!("the exit was not reported"),
            }
        };
        assert_eq!(code, Some(3));
        drop((slave, waker));
    }
}
