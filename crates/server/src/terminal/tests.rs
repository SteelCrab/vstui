//! Terminals running real `/bin/sh` on a pseudo-terminal, with a fixed
//! prompt, `HOME` in a temp folder and no startup files.

use std::collections::HashMap;
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

use tempfile::TempDir;
use vstui_protocol::{Notification, TerminalCreateParams, TerminalExitParams, TerminalInputParams, TerminalResizeParams, TerminalRun};

use super::*;
use crate::Event;
use crate::settings::TerminalSettings;

struct Harness {
    dir: TempDir,
    terminals: Terminals,
    rx: Receiver<Event>,
    settings: TerminalSettings,
    /// Each terminal's rows, as a client that applies the screens has them.
    screens: HashMap<u32, Vec<Vec<TerminalRun>>>,
    exits: Vec<TerminalExitParams>,
    /// Screen notifications seen.
    updates: usize,
}

fn harness() -> Harness {
    let dir = tempfile::tempdir().unwrap();
    let (tx, rx) = channel();
    let mut terminals = Terminals::default();
    terminals.set_events(tx);
    let home = dir.path().display().to_string();
    let env = [("PS1", Some("$ ")), ("HOME", Some(home.as_str())), ("ENV", None)];
    let settings = TerminalSettings {
        shell: "/bin/sh".into(),
        shell_args: Vec::new(),
        cwd: String::new(),
        env: env.iter().map(|(k, v)| (k.to_string(), v.map(String::from))).collect(),
        scrollback: 100,
    };
    Harness { dir, terminals, rx, settings, screens: HashMap::new(), exits: Vec::new(), updates: 0 }
}

fn params(command: Option<&[&str]>) -> TerminalCreateParams {
    TerminalCreateParams {
        cols: 80,
        rows: 24,
        cwd: None,
        name: None,
        command: command.map(|c| c.iter().map(|s| s.to_string()).collect()),
        env: None,
    }
}

impl Harness {
    fn create(&mut self, params: TerminalCreateParams) -> u32 {
        let root = self.dir.path().to_path_buf();
        let id = self.terminals.create(params, &root, &self.settings).expect("the terminal starts").id;
        self.drain();
        id
    }

    fn shell(&mut self) -> u32 {
        let id = self.create(params(None));
        self.until(|h| h.rows(id).first().is_some_and(|r| r.starts_with('$')), "the prompt");
        id
    }

    fn input(&mut self, id: u32, data: &str) {
        self.terminals.input(TerminalInputParams { id, data: data.into() }).unwrap();
    }

    /// Applies the notifications the terminals have.
    fn drain(&mut self) {
        for note in self.terminals.take_notes() {
            match note {
                Notification::TerminalScreen(screen) => {
                    self.updates += 1;
                    let rows = self.screens.entry(screen.id).or_default();
                    rows.resize(screen.rows as usize, Vec::new());
                    for line in screen.lines {
                        rows[line.row as usize] = line.runs;
                    }
                }
                Notification::TerminalExit(exit) => self.exits.push(exit),
                other => panic!("unexpected {other:?}"),
            }
        }
    }

    /// Handles events until `done`, or fails after a few seconds.
    fn until(&mut self, done: impl Fn(&Harness) -> bool, what: &str) {
        self.until_in(Duration::from_secs(10), done, what);
    }

    /// Handles events until `done`, or fails after `time`.
    fn until_in(&mut self, time: Duration, done: impl Fn(&Harness) -> bool, what: &str) {
        let deadline = Instant::now() + time;
        while !done(self) {
            let left = deadline.saturating_duration_since(Instant::now());
            match self.rx.recv_timeout(left) {
                Ok(Event::Terminal(output)) => self.terminals.event(output),
                Ok(_) => {}
                Err(_) => panic!("no {what}; the screen was:\n{}", self.all_text()),
            }
            self.drain();
        }
    }

    fn rows(&self, id: u32) -> Vec<String> {
        self.screens.get(&id).map(|rows| rows.iter().map(|r| r.iter().map(|run| run.text.as_str()).collect()).collect()).unwrap_or_default()
    }

    fn text(&self, id: u32) -> String {
        self.rows(id).join("\n")
    }

    fn all_text(&self) -> String {
        self.screens.keys().map(|id| format!("[{id}]\n{}", self.text(*id))).collect()
    }

    fn has_row(&self, id: u32, row: &str) -> bool {
        self.rows(id).iter().any(|r| r.trim_end() == row)
    }

    fn exit_of(&self, id: u32) -> Option<Option<i32>> {
        self.exits.iter().find(|e| e.id == id).map(|e| e.code)
    }
}

fn alive(pid: u32) -> bool {
    // SAFETY: signal 0 only checks that the process exists.
    unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
}

#[test]
fn a_shell_runs_what_is_typed() {
    let mut h = harness();
    let id = h.shell();
    h.input(id, "echo hi\r");
    h.until(|h| h.has_row(id, "hi"), "the echo");
    assert!(h.has_row(id, "$ echo hi"), "{}", h.text(id));
}

#[test]
fn the_name_is_the_programs_name_or_the_given_one() {
    let mut h = harness();
    let root = h.dir.path().to_path_buf();
    let created = h.terminals.create(params(None), &root, &h.settings).unwrap();
    assert_eq!(created.name, "sh");
    let named = TerminalCreateParams { name: Some("build".into()), ..params(Some(&["/bin/sh", "-c", "true"])) };
    assert_eq!(h.terminals.create(named, &root, &h.settings).unwrap().name, "build");
}

#[test]
fn resize_changes_the_size_the_program_sees() {
    let mut h = harness();
    let id = h.shell();
    h.input(id, "stty size\r");
    h.until(|h| h.has_row(id, "24 80"), "the first size");
    h.terminals.resize(TerminalResizeParams { id, cols: 100, rows: 30 }).unwrap();
    h.drain();
    assert_eq!(h.rows(id).len(), 30);
    h.input(id, "stty size\r");
    h.until(|h| h.has_row(id, "30 100"), "the new size");
}

#[test]
fn colors_come_as_runs() {
    let mut h = harness();
    let id = h.create(params(Some(&["/bin/sh", "-c", r"printf '\033[31mred\033[0m plain\n'"])));
    h.until(|h| h.text(id).contains("red plain"), "the colored text");
    let rows = &h.screens[&id];
    let red = rows.iter().flatten().find(|r| r.text == "red").expect("a run of the red text");
    assert_eq!(red.fg, Some(1));
}

#[test]
fn a_command_terminal_reports_its_exit_code_and_stays() {
    let mut h = harness();
    let id = h.create(params(Some(&["/bin/sh", "-c", "echo done; exit 3"])));
    h.until(|h| h.exit_of(id).is_some(), "the exit");
    assert_eq!(h.exit_of(id), Some(Some(3)));
    h.until(|h| h.text(id).contains("Terminal will be reused by tasks, press any key to close it."), "the closing line");
    assert!(h.has_row(id, "done"));
    // The line is longer than the terminal: it wraps.
    assert!(h.rows(id).concat().contains("The terminal process \"/bin/sh -c echo done; exit 3\" terminated with exit code: 3."));
}

#[test]
fn a_shell_that_exits_reports_its_code() {
    let mut h = harness();
    let id = h.shell();
    h.input(id, "exit 5\r");
    h.until(|h| h.exit_of(id).is_some(), "the exit");
    assert_eq!(h.exit_of(id), Some(Some(5)));
    assert!(!h.text(id).contains("reused by tasks"));
    assert!(h.terminals.input(TerminalInputParams { id, data: "x".into() }).is_err(), "the terminal is gone");
}

#[test]
fn kill_ends_the_shell_and_forgets_the_terminal() {
    let mut h = harness();
    let id = h.shell();
    let pid = h.terminals.pid(id).unwrap();
    assert!(alive(pid));
    h.terminals.kill(id).unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while alive(pid) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(!alive(pid), "the shell is gone");
    assert!(h.terminals.input(TerminalInputParams { id, data: "x".into() }).is_err());
    assert!(h.terminals.kill(id).is_err());
}

#[test]
fn shutdown_ends_every_shell() {
    let mut h = harness();
    let ids = [h.shell(), h.shell()];
    let pids: Vec<u32> = ids.iter().map(|id| h.terminals.pid(*id).unwrap()).collect();
    h.terminals.shutdown();
    let deadline = Instant::now() + Duration::from_secs(5);
    while pids.iter().any(|p| alive(*p)) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(pids.iter().all(|p| !alive(*p)));
}

#[test]
fn a_shell_that_exits_with_a_background_job_reports_its_exit() {
    let mut h = harness();
    let id = h.shell();
    // The job keeps the terminal open; on Linux the master then never reads
    // end of file.
    h.input(id, "sleep 30 & echo job=$! ; exit 6\r");
    let job_row = |h: &Harness| h.rows(id).into_iter().find(|r| r.starts_with("job="));
    h.until(|h| job_row(h).is_some(), "the job's pid");
    let job: u32 = job_row(&h).unwrap()["job=".len()..].trim_end().parse().unwrap();
    let start = Instant::now();
    h.until_in(Duration::from_secs(5), |h| h.exit_of(id).is_some(), "the exit");
    let took = start.elapsed();
    // SAFETY: only the job this test started gets the signal.
    unsafe { libc::kill(job as libc::pid_t, libc::SIGKILL) };
    assert!(took < Duration::from_secs(2), "the exit took {took:?}");
    assert_eq!(h.exit_of(id), Some(Some(6)));
}

#[test]
fn shutdown_kills_programs_that_ignore_hangup() {
    let mut h = harness();
    let id = h.create(params(Some(&["/bin/sh", "-c", "trap '' HUP; echo ready; exec sleep 778"])));
    h.until(|h| h.has_row(id, "ready"), "the trap");
    let pid = h.terminals.pid(id).unwrap();
    h.terminals.shutdown();
    // Quitting ends the server right after: the program must be dead by now
    // (the reading thread reaps it at once).
    let deadline = Instant::now() + Duration::from_millis(300);
    while alive(pid) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    let left = alive(pid);
    // SAFETY: only the program this test started gets the signal.
    unsafe { libc::kill(pid as libc::pid_t, libc::SIGKILL) };
    assert!(!left, "the program still runs after shutdown");
}

#[test]
fn heavy_output_sends_few_screens() {
    let mut h = harness();
    let script = "i=0; while [ $i -lt 3000 ]; do echo line $i; i=$((i+1)); done";
    let start = Instant::now();
    let id = h.create(params(Some(&["/bin/sh", "-c", script])));
    h.until(|h| h.exit_of(id).is_some(), "the end of the output");
    h.until(|h| h.has_row(id, "line 2999"), "the last line");
    let ms = start.elapsed().as_millis() as usize;
    // At most one screen per frame of 16 ms, plus the first and the last.
    assert!(h.updates <= ms / 16 + 4, "{} screens in {ms} ms", h.updates);
    assert!(h.updates < 3000 / 4, "{} screens", h.updates);
}

#[test]
fn the_environment_names_the_terminal() {
    let mut h = harness();
    h.settings.env.push(("FOO".into(), Some("bar".into())));
    let script = r#"echo "[$TERM $COLORTERM $TERM_PROGRAM $FOO ${ENV-unset}]""#;
    let mut p = params(Some(&["/bin/sh", "-c", script]));
    p.env = Some([("EXTRA".to_string(), "x".to_string())].into());
    let id = h.create(p);
    h.until(|h| h.text(id).contains(']'), "the echo");
    assert!(h.text(id).contains("[xterm-256color truecolor vstui bar unset]"), "{}", h.text(id));
}

#[test]
fn environment_drops_the_outer_terminals_variables() {
    let base =
        [("PATH", "/bin"), ("TMUX", "/tmp/t,1,0"), ("LINES", "40"), ("COLUMNS", "100"), ("KITTY_WINDOW_ID", "1"), ("TERM", "screen")];
    let base = base.iter().map(|(k, v)| (k.into(), v.into()));
    let settings = [("A".to_string(), Some("1".to_string())), ("PATH".to_string(), None)];
    let extra = [("B".to_string(), "2".to_string())].into();
    let env: Vec<(String, String)> = pty::environment(base, &settings, Some(&extra))
        .into_iter()
        .map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned()))
        .collect();
    let names: Vec<&str> = env.iter().map(|(k, _)| k.as_str()).collect();
    assert_eq!(names, ["A", "B", "COLORTERM", "TERM", "TERM_PROGRAM", "TERM_PROGRAM_VERSION"]);
    assert!(env.contains(&("TERM".into(), "xterm-256color".into())));
}

#[test]
fn the_shell_has_the_pty_as_controlling_terminal() {
    let mut h = harness();
    let id = h.create(params(Some(&["/bin/sh", "-c", "echo via-tty > /dev/tty"])));
    h.until(|h| h.exit_of(id).is_some(), "the exit");
    h.until(|h| h.has_row(id, "via-tty"), "the text written to /dev/tty");
    assert_eq!(h.exit_of(id), Some(Some(0)));
}

#[test]
fn cwd_comes_from_the_request_the_setting_or_the_workspace() {
    let mut h = harness();
    let root = h.dir.path().canonicalize().unwrap();
    std::fs::create_dir_all(root.join("sub/deeper")).unwrap();
    let pwd = |h: &mut Harness, cwd: Option<&str>| {
        let id = h.create(TerminalCreateParams { cwd: cwd.map(String::from), ..params(Some(&["/bin/sh", "-c", "pwd -P"])) });
        h.until(|h| h.exit_of(id).is_some(), "the exit");
        h.until(|h| h.text(id).contains('/'), "the folder");
        h.rows(id)[0].trim_end().to_string()
    };
    assert_eq!(pwd(&mut h, None), root.display().to_string());
    h.settings.cwd = "sub".into();
    assert_eq!(pwd(&mut h, None), root.join("sub").display().to_string());
    assert_eq!(pwd(&mut h, Some("sub/deeper")), root.join("sub/deeper").display().to_string());
    let dir = root.clone();
    let err = h.terminals.create(TerminalCreateParams { cwd: Some("nope".into()), ..params(None) }, &dir, &h.settings).unwrap_err();
    assert!(err.contains("does not exist"), "{err}");
}

#[test]
fn a_missing_shell_says_which_setting_to_change() {
    let mut h = harness();
    h.settings.shell = "/no/such/shell".into();
    let root = h.dir.path().to_path_buf();
    let err = h.terminals.create(params(None), &root, &h.settings).unwrap_err();
    assert_eq!(err, "/no/such/shell was not found. Change terminal.integrated.shell.");
    let err = h.terminals.create(params(Some(&["/no/such/tool"])), &root, &h.settings).unwrap_err();
    assert_eq!(err, "/no/such/tool was not found.");
}

#[test]
fn clear_and_scroll_change_the_screen() {
    let mut h = harness();
    let id = h.shell();
    h.input(id, "echo one\r");
    h.until(|h| h.has_row(id, "one"), "the echo");
    h.terminals.clear(id).unwrap();
    h.drain();
    assert!(!h.text(id).contains("one"), "{}", h.text(id));
    assert!(h.rows(id)[0].starts_with("$"));
    h.input(id, "i=1; while [ $i -le 40 ]; do echo l$i; i=$((i+1)); done\r");
    h.until(|h| h.has_row(id, "l40"), "the last line");
    let live = h.rows(id);
    h.terminals.scroll(vstui_protocol::TerminalScrollParams { id, lines: -5 }).unwrap();
    h.drain();
    // Five lines back: what was the top row is now the sixth.
    let back = h.rows(id);
    assert_ne!(back, live);
    assert_eq!(back[5], live[0], "{}", h.text(id));
    h.terminals.scroll(vstui_protocol::TerminalScrollParams { id, lines: 5 }).unwrap();
    h.drain();
    assert_eq!(h.rows(id), live);
}

#[test]
fn unknown_terminals_are_errors() {
    let mut h = harness();
    assert!(h.terminals.input(TerminalInputParams { id: 9, data: "x".into() }).is_err());
    assert!(h.terminals.resize(TerminalResizeParams { id: 9, cols: 1, rows: 1 }).is_err());
    assert!(h.terminals.clear(9).is_err());
}
