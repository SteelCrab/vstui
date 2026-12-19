//! Windows pseudoconsole. Keep the pipe reader alive while closing ConPTY:
//! ClosePseudoConsole can wait for its final output to be consumed.
use std::ffi::OsString;
use std::io::{self, Read};
use std::os::windows::io::BorrowedHandle;
use std::path::Path;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel, sync_channel};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Instant;

use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};

use super::{Emulator, Event, Output, Terminal, lock, reader};
use crate::windows::Job;

pub(super) struct Spawn<'a> {
    pub program: &'a Path,
    pub args: &'a [String],
    pub cwd: &'a Path,
    pub env: Vec<(OsString, OsString)>,
    pub rows: u16,
    pub cols: u16,
}

pub(super) struct Console {
    master: Arc<Mutex<Option<Box<dyn MasterPty + Send>>>>,
    job: Arc<Job>,
}

fn size(rows: u16, cols: u16) -> PtySize {
    PtySize { rows, cols, ..PtySize::default() }
}

impl Console {
    pub fn resize(&self, rows: u16, cols: u16) -> Result<(), String> {
        let guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(master) = guard.as_ref() {
            master.resize(size(rows, cols)).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

impl Drop for Console {
    fn drop(&mut self) {
        self.job.terminate();
    }
}

pub(super) fn start(
    spawn: Spawn<'_>,
    id: u32,
    emulator: Arc<Mutex<Emulator>>,
    events: Sender<Event>,
    command: Option<String>,
    tap: bool,
) -> Result<Terminal, String> {
    let mut cmd = CommandBuilder::new(spawn.program);
    cmd.args(spawn.args);
    cmd.cwd(spawn.cwd);
    cmd.env_clear();
    for (key, value) in spawn.env {
        if key.is_empty() || key.as_encoded_bytes().contains(&0) || value.as_encoded_bytes().contains(&0) {
            return Err("Invalid terminal environment".into());
        }
        cmd.env(key, value);
    }
    let pair = native_pty_system().openpty(size(spawn.rows, spawn.cols)).map_err(|e| e.to_string())?;
    let mut output = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let job = Arc::new(Job::new().map_err(|e| e.to_string())?);
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);
    let attached = child.as_raw_handle().ok_or_else(|| io::Error::other("ConPTY process handle unavailable")).and_then(|raw| {
        // SAFETY: child owns this process handle until it is waited on below.
        job.attach(unsafe { BorrowedHandle::borrow_raw(raw) })
    });
    if let Err(error) = attached
        && !matches!(child.try_wait(), Ok(Some(_)))
    {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error.to_string());
    }

    let master = Arc::new(Mutex::new(Some(pair.master)));
    let console = Console { master: Arc::clone(&master), job: Arc::clone(&job) };
    let (input, keystrokes) = channel();
    thread::spawn(move || reader::write(writer, keystrokes));
    let (chunks, bytes) = sync_channel(4);
    thread::spawn(move || {
        let mut buf = [0; 16384];
        loop {
            match output.read(&mut buf) {
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if chunks.send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
            }
        }
    });
    let waiter = thread::spawn(move || {
        let code = child.wait().ok().map(|status| status.exit_code() as i32);
        job.terminate();
        let pty = master.lock().unwrap_or_else(|e| e.into_inner()).take();
        drop(pty);
        code
    });
    let terminal =
        Terminal { emulator: Arc::clone(&emulator), input: input.clone(), console, command: command.is_some(), exit_sent: false };
    thread::spawn(move || {
        let send = |output| {
            let _ = events.send(Event::Terminal(output));
        };
        read_frames(bytes, &emulator, &input, tap, |data, all| {
            if !data.is_empty() {
                send(Output::Data { id, data: reader::take_text(data, all) });
            }
            send(Output::Changed(id));
        });
        let code = waiter.join().ok().flatten();
        if let Some(command) = command {
            lock(&emulator).process(reader::closing_message(&command, code).as_bytes());
            send(Output::Changed(id));
        }
        send(Output::Exited { id, code });
    });
    Ok(terminal)
}

/// A blocking ReadFile must not hold up the last frame of a burst of output.
fn read_frames(
    bytes: Receiver<Vec<u8>>,
    emulator: &Mutex<Emulator>,
    input: &Sender<Vec<u8>>,
    tap: bool,
    mut show: impl FnMut(&mut Vec<u8>, bool),
) {
    let mut last = Instant::now();
    let mut frame = Vec::new();
    let mut dirty = false;
    loop {
        let next = if dirty {
            bytes.recv_timeout(reader::FRAME.saturating_sub(last.elapsed()))
        } else {
            bytes.recv().map_err(|_| RecvTimeoutError::Disconnected)
        };
        match next {
            Ok(data) => {
                let replies = lock(emulator).process(&data);
                if !replies.is_empty() {
                    let _ = input.send(replies);
                }
                if tap {
                    frame.extend_from_slice(&data);
                }
                dirty = true;
                if last.elapsed() < reader::FRAME && frame.len() < 65536 {
                    continue;
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => {
                if dirty || !frame.is_empty() {
                    show(&mut frame, true);
                }
                break;
            }
        }
        show(&mut frame, false);
        last = Instant::now();
        dirty = false;
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::settings::TerminalSettings;
    use crate::terminal::Terminals;
    use vstui_protocol::{Notification, TerminalCreateParams, TerminalInputParams, TerminalResizeParams};

    #[test]
    fn conpty_runs_cmd_resizes_and_drains_output_before_shell_exit() -> Result<(), Box<dyn std::error::Error>> {
        let root = tempfile::tempdir()?;
        let (tx, rx) = channel();
        let mut terminals = Terminals::default();
        terminals.set_events(tx);
        let settings = TerminalSettings { shell: "cmd".into(), shell_args: vec!["/d".into(), "/q".into()], ..Default::default() };
        let params = TerminalCreateParams { cols: 80, rows: 24, cwd: None, name: None, command: None, env: None, tap: Some(true) };
        let id = terminals.create(params, root.path(), &settings)?.id;
        terminals.resize(TerminalResizeParams { id, cols: 92, rows: 30 })?;
        terminals.input(TerminalInputParams { id, data: "echo vstui-win-pty\rexit 7\r".into() })?;
        let mut output = String::new();
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            if let Event::Terminal(event) = rx.recv_timeout(deadline.saturating_duration_since(Instant::now()))? {
                terminals.event(event);
            }
            for note in terminals.take_notes() {
                match note {
                    Notification::TerminalOutput(text) => output.push_str(&text.data),
                    Notification::TerminalExit(exit) => {
                        assert_eq!((exit.id, exit.code), (id, Some(7)));
                        assert!(output.contains("vstui-win-pty"));
                        assert!(terminals.clear(id).is_err());
                        return Ok(());
                    }
                    _ => {}
                }
            }
        }
    }
}
