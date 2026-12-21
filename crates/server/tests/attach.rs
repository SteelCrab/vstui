//! Runs the real server binary as Remote-SSH does: `--attach` relays stdin
//! and stdout to a daemon that keeps the session when the relay dies.
#![cfg(unix)]

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

const DEADLINE: Duration = Duration::from_secs(30);
const TOKEN: &str = "0123456789abcdef0123456789abcdef";

/// One relay: the process ssh would run, and the lines it wrote.
struct Relay {
    child: Child,
    stdin: ChildStdin,
    lines: Receiver<String>,
    /// The server's lines read so far, without the first (hello) line.
    read: u64,
}

impl Relay {
    fn start(env: &Env, from: &str) -> (Relay, Value) {
        let mut child = Command::new(env!("CARGO_BIN_EXE_vstui-server"))
            .args(["--attach", TOKEN, from])
            .current_dir(&env.dir)
            .env("VSTUI_CONFIG_DIR", &env.config)
            .env("HOME", &env.dir)
            .env("XDG_RUNTIME_DIR", &env.runtime)
            .env("VSTUI_RECONNECT_GRACE_SECS", env.grace.to_string())
            .env_remove("XDG_CONFIG_HOME")
            .env("VSTUI_NO_DEFAULT_LANGUAGE_SERVERS", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (send, lines) = channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if send.send(line).is_err() {
                    break;
                }
            }
        });
        let mut relay = Relay { child, stdin, lines, read: 0 };
        let hello = relay.next().expect("a first line");
        relay.read = 0;
        (relay, hello)
    }

    /// The next line, or `None` when the relay closed its output.
    fn next(&mut self) -> Option<Value> {
        let line = self.lines.recv_timeout(DEADLINE).ok()?;
        self.read += 1;
        Some(serde_json::from_str(&line).unwrap_or_else(|e| panic!("{e}: {line}")))
    }

    fn until<T>(&mut self, what: &str, mut pick: impl FnMut(&Value) -> Option<T>) -> T {
        loop {
            let value = self.next().unwrap_or_else(|| panic!("no {what}"));
            if let Some(found) = pick(&value) {
                return found;
            }
        }
    }

    fn call(&mut self, id: u64, method: &str, params: Value) -> Value {
        let line = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        writeln!(self.stdin, "{line}").unwrap();
        self.stdin.flush().unwrap();
        let reply = self.until(&format!("reply to {method}"), |v| (v.get("id") == Some(&json!(id))).then(|| v.clone()));
        reply["result"].clone()
    }

    /// Waits for the relay to exit.
    fn wait(mut self) {
        let deadline = Instant::now() + DEADLINE;
        while self.child.try_wait().unwrap().is_none() {
            assert!(Instant::now() < deadline, "the relay did not exit");
            thread::sleep(Duration::from_millis(20));
        }
    }
}

struct Env {
    _temp: tempfile::TempDir,
    dir: PathBuf,
    config: PathBuf,
    /// Short: a socket path has at most 104 bytes on macOS.
    runtime: PathBuf,
    grace: u64,
}

fn env(grace: u64, agent: &[&str]) -> Env {
    let temp = tempfile::Builder::new().prefix("vt").tempdir_in("/tmp").unwrap();
    let dir = temp.path().join("w");
    let config = temp.path().join("c");
    let runtime = temp.path().join("r");
    for d in [&dir, &config, &runtime] {
        std::fs::create_dir_all(d).unwrap();
    }
    let settings = json!({"agents.provider": "custom", "agents.customCommand": agent});
    std::fs::write(config.join("settings.json"), settings.to_string()).unwrap();
    Env { _temp: temp, dir, config, runtime, grace }
}

fn socket(env: &Env) -> PathBuf {
    // SAFETY: getuid has no preconditions.
    let uid = unsafe { libc::getuid() };
    env.runtime.join(format!("vstui-{uid}")).join(format!("{TOKEN}.sock"))
}

fn wait_until(what: &str, done: impl Fn() -> bool) {
    let deadline = Instant::now() + DEADLINE;
    while !done() {
        assert!(Instant::now() < deadline, "{what}");
        thread::sleep(Duration::from_millis(50));
    }
}

/// The text of `turn` up to its `done` event.
fn agent_text(relay: &mut Relay, turn: u64) -> String {
    let mut text = String::new();
    relay.until("end of the agent's turn", |v| {
        if v["method"] != "agents/event" || v["params"]["turn"] != turn {
            return None;
        }
        let event = &v["params"]["event"];
        match event["type"].as_str() {
            Some("text") => text.push_str(event["text"].as_str().unwrap()),
            Some("done") => return Some(()),
            _ => {}
        }
        None
    });
    text
}

#[test]
fn capabilities_name_attach() {
    let out = Command::new(env!("CARGO_BIN_EXE_vstui-server")).arg("--capabilities").stdin(Stdio::null()).output().unwrap();
    assert_eq!(String::from_utf8(out.stdout).unwrap(), "attach\n");
}

#[test]
fn the_agent_keeps_working_while_the_connection_is_down() {
    let env = env(60, &["sh", "-c", "echo started; sleep 2; echo finished"]);
    let (mut first, hello) = Relay::start(&env, "new");
    assert_eq!(hello, json!({"attach": "ok"}));
    first.call(1, "initialize", json!({}));
    let sent = first.call(2, "agents/send", json!({"prompt": "hi", "bufferId": null}));
    let turn = sent["turn"].as_u64().unwrap();
    // The connection drops: ssh and the relay it ran are gone.
    let read = first.read;
    first.child.kill().unwrap();
    first.wait();
    thread::sleep(Duration::from_secs(3));
    assert!(Path::new(&socket(&env)).exists(), "the daemon waits for the client");

    let (mut second, hello) = Relay::start(&env, &read.to_string());
    assert_eq!(hello, json!({"attach": "ok"}));
    // Every line from where the client stopped, so the turn is whole.
    assert_eq!(agent_text(&mut second, turn), "started\nfinished\n");
    assert_eq!(second.call(3, "shutdown", json!({})), json!({}));
    second.wait();
    wait_until("the daemon removes its socket", || !socket(&env).exists());

    let (third, hello) = Relay::start(&env, "1");
    assert_eq!(hello, json!({"attach": "gone"}), "shutdown ends the session");
    third.wait();
}

#[test]
fn a_session_nobody_comes_back_to_ends_after_the_grace_time() {
    let env = env(1, &["sh", "-c", "sleep 600"]);
    let (mut relay, _) = Relay::start(&env, "new");
    relay.call(1, "initialize", json!({}));
    relay.call(2, "agents/send", json!({"prompt": "hi", "bufferId": null}));
    relay.child.kill().unwrap();
    relay.wait();
    wait_until("the daemon stops", || !socket(&env).exists());
    let (again, hello) = Relay::start(&env, "2");
    assert_eq!(hello, json!({"attach": "gone"}));
    again.wait();
}

#[test]
fn a_new_client_takes_over_from_one_that_still_looks_connected() {
    let env = env(60, &["sh", "-c", "echo hi"]);
    let (mut first, _) = Relay::start(&env, "new");
    first.call(1, "initialize", json!({}));
    let read = first.read;
    // The old relay is still there, as when sshd has not noticed the drop.
    let (mut second, hello) = Relay::start(&env, &read.to_string());
    assert_eq!(hello, json!({"attach": "ok"}));
    assert!(first.next().is_none(), "the old connection was closed");
    first.wait();
    second.call(2, "shutdown", json!({}));
    second.wait();
}
