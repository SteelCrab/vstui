//! The server running fake agents: small `sh` scripts in a temp folder.

use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

use serde_json::Value;
use tempfile::TempDir;
use vstui_protocol::*;

use crate::{Event, Server, step};

struct Fixture {
    root: TempDir,
    /// The user settings folder.
    config: TempDir,
    /// Scripts and what they record, outside the workspace.
    bin: TempDir,
    server: Server,
    rx: Receiver<Event>,
}

/// A watched server on a fresh workspace whose user settings are
/// `settings`, with `{bin}` in them replaced by the scripts' folder.
fn fixture(settings: &str) -> Fixture {
    fixture_with(settings, "{}")
}

/// Like `fixture`, with workspace settings too.
fn fixture_with(user: &str, workspace: &str) -> Fixture {
    let root = tempfile::tempdir().unwrap();
    let config = tempfile::tempdir().unwrap();
    let bin = tempfile::tempdir().unwrap();
    let bin_path = bin.path().display().to_string();
    write(&config.path().join("settings.json"), &user.replace("{bin}", &bin_path));
    write(&root.path().join(".vstui/settings.json"), &workspace.replace("{bin}", &bin_path));
    let (tx, rx) = channel();
    let mut server = Server::with_watch(root.path().to_path_buf(), tx).with_config_dir(config.path().to_path_buf());
    ok(&mut server, Request::Initialize(InitializeParams { root: None }));
    Fixture { root, config, bin, server, rx }
}

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// Writes an executable `sh` script.
fn script(dir: &Path, name: &str, body: &str) -> PathBuf {
    let path = dir.join(name);
    write(&path, &format!("#!/bin/sh\n{body}"));
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

fn ok(server: &mut Server, request: Request) -> Value {
    server.handle(request).0.expect("request succeeds")
}

fn send(f: &mut Fixture, prompt: &str, buffer_id: Option<u32>) -> AgentsSendResult {
    let params = AgentsSendParams { prompt: prompt.into(), buffer_id, chat_id: None, provider: None, account_id: None };
    let v = ok(&mut f.server, Request::AgentsSend(params));
    serde_json::from_value(v).unwrap()
}

/// Runs events through `step` until a notification matches `done`;
/// returns every notification written until then.
fn pump(f: &mut Fixture, done: impl Fn(&Value) -> bool) -> Vec<Value> {
    let deadline = Instant::now() + Duration::from_secs(30);
    let mut seen = Vec::new();
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        let event = f.rx.recv_timeout(left).unwrap_or_else(|e| panic!("no matching notification: {e}; saw {seen:#?}"));
        let mut out = Vec::new();
        step(&mut f.server, event, &mut out).unwrap();
        for line in String::from_utf8(out).unwrap().lines() {
            let v: Value = serde_json::from_str(line).unwrap();
            let matched = done(&v);
            seen.push(v);
            if matched {
                return seen;
            }
        }
    }
}

/// The events of `turn` until it is done.
fn turn(f: &mut Fixture, turn: u32) -> Vec<AgentEvent> {
    let is_turn = move |v: &Value| v["method"] == "agents/event" && v["params"]["turn"] == turn;
    pump(f, move |v| is_turn(v) && v["params"]["event"]["type"] == "done")
        .into_iter()
        .filter(|v| is_turn(v))
        .map(|v| serde_json::from_value(v["params"]["event"].clone()).unwrap())
        .collect()
}

/// The text of the events, joined.
fn text(events: &[AgentEvent]) -> String {
    events.iter().map(|e| if let AgentEvent::Text { text } = e { text.as_str() } else { "" }).collect()
}

fn done(ok: bool, stopped: bool) -> AgentEvent {
    AgentEvent::Done { ok, stopped }
}

fn custom(command: &[&str]) -> String {
    format!(r#"{{"agents.provider": "custom", "agents.customCommand": {}}}"#, serde_json::to_string(command).unwrap())
}

#[test]
fn a_custom_agent_gets_the_prompt_and_streams_its_output() {
    let mut f = fixture(&custom(&["sh", "-c", "printf 'you said: '; cat; pwd"]));
    let result = send(&mut f, "hello", None);
    assert_eq!((result.turn, result.context), (1, None));
    let events = turn(&mut f, 1);
    let root = f.root.path().canonicalize().unwrap();
    assert_eq!(text(&events), format!("you said: hello{}\n", root.display()), "{events:?}");
    assert_eq!(events.last(), Some(&done(true, false)));
}

const CLAUDE_LINES: &str = r#"{"type":"system","subtype":"init","cwd":"/w","session_id":"sess-1","tools":[]}
{"type":"stream_event","event":{"type":"message_start","message":{"content":[]}}}
{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}}}
{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"lo"}}}
{"type":"assistant","message":{"id":"m1","content":[{"type":"text","text":"Hello"},{"type":"tool_use","id":"t1","name":"Edit","input":{"file_path":"ROOT/src/a.rs"}}]}}
{"type":"result","subtype":"success","is_error":false,"result":"Hello","session_id":"sess-1"}
"#;

/// A fake `claude` that records its arguments and stdin, then prints
/// canned stream-json lines.
fn fake_claude(f: &Fixture) -> PathBuf {
    let root = f.root.path().canonicalize().unwrap();
    let lines = CLAUDE_LINES.replace("ROOT", &root.display().to_string());
    let bin = f.bin.path().display().to_string();
    let body = format!("{{ printf '%s\\n' \"$@\"; echo ==; }} >> {bin}/args.txt\ncat > {bin}/stdin.txt\ncat <<'EOF'\n{lines}EOF\n");
    script(f.bin.path(), "claude", &body)
}

/// The argument lists the fake was called with, oldest first.
fn recorded_args(f: &Fixture) -> Vec<Vec<String>> {
    let text = std::fs::read_to_string(f.bin.path().join("args.txt")).unwrap();
    text.split_terminator("==\n").map(|call| call.lines().map(String::from).collect()).collect()
}

/// Replaces the user settings.
fn set_settings(f: &mut Fixture, settings: &str) {
    write(&f.config.path().join("settings.json"), settings);
    f.server.reload_settings();
}

#[test]
fn a_fake_claude_shows_text_and_tools_and_the_next_prompt_resumes() {
    let mut f = fixture(r#"{"agents.claude.path": "{bin}/claude"}"#);
    fake_claude(&f);
    send(&mut f, "first", None);
    let events = turn(&mut f, 1);
    assert_eq!(
        events,
        [
            AgentEvent::Text { text: "Hel".into() },
            AgentEvent::Text { text: "lo".into() },
            AgentEvent::Tool { name: "Edit".into(), detail: "src/a.rs".into() },
            done(true, false),
        ]
    );
    assert_eq!(std::fs::read_to_string(f.bin.path().join("stdin.txt")).unwrap(), "first");
    send(&mut f, "second", None);
    turn(&mut f, 2);
    let args = recorded_args(&f);
    let base = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-mode", "acceptEdits"];
    assert_eq!(args[0], base);
    let mut resumed = base.map(String::from).to_vec();
    resumed.extend(["--resume".to_string(), "sess-1".to_string()]);
    assert_eq!(args[1], resumed);
}

#[test]
fn sessions_are_isolated_by_chat_and_provider() {
    let mut f = fixture(r#"{"agents.claude.path": "{bin}/claude", "agents.codex.path": "{bin}/codex"}"#);
    fake_claude(&f);
    let bin = f.bin.path().display();
    let body = format!("{{ printf '%s\\n' \"$@\"; echo ==; }} >> {bin}/args.txt\ncat >/dev/null\n");
    script(f.bin.path(), "codex", &body);
    for (i, (chat, provider)) in [(1, "claude"), (2, "claude"), (1, "claude"), (1, "codex")].into_iter().enumerate() {
        let params = AgentsSendParams {
            prompt: "hello".into(),
            buffer_id: None,
            chat_id: Some(chat),
            provider: Some(provider.into()),
            account_id: None,
        };
        ok(&mut f.server, Request::AgentsSend(params));
        turn(&mut f, (i + 1) as u32);
    }
    let args = recorded_args(&f);
    assert!(!args[1].iter().any(|s| s == "--resume"));
    assert!(args[2].windows(2).any(|pair| pair == ["--resume", "sess-1"]));
    assert_eq!(args[3][0], "exec");
    assert!(!args[3].iter().any(|s| s == "resume"));
}

const ACCOUNT_A: &str = "958f4e57-571d-40b5-8296-77914f25c549";
const ACCOUNT_B: &str = "c6c5b7e4-d1f0-4d93-b89b-d5507e9fa595";

fn account_request(provider: &str, id: Option<&str>) -> Request {
    Request::AgentsSend(AgentsSendParams {
        prompt: "hello".into(),
        buffer_id: None,
        chat_id: Some(1),
        provider: Some(provider.into()),
        account_id: id.map(str::to_owned),
    })
}

#[test]
fn account_directories_and_resumes_are_isolated() -> Result<(), Box<dyn std::error::Error>> {
    let mut f = fixture(r#"{"agents.claude.path":"{bin}/agent","agents.codex.path":"{bin}/agent"}"#);
    let accounts = f.config.path().canonicalize()?.join("accounts");
    let mut directory = std::fs::DirBuilder::new();
    directory.recursive(true).mode(0o700);
    directory.create(accounts.join(ACCOUNT_A))?;
    directory.create(accounts.join(ACCOUNT_B))?;
    script(
        f.bin.path(),
        "agent",
        r#"
cat >/dev/null
{ printf '%s\n' "$@"; echo ==; } >> "${0%/*}/args.txt"
if [ "$1" = exec ]; then
    printf '%s\n' "$CODEX_HOME" >> "${0%/*}/home.txt"
    echo '{"type":"thread.started","thread_id":"codex-session"}'
else
    printf '%s\n' "$CLAUDE_CONFIG_DIR" >> "${0%/*}/home.txt"
    echo '{"type":"system","subtype":"init","session_id":"claude-session"}'
fi
"#,
    );
    let turns = [
        ("claude", Some(ACCOUNT_A), false),
        ("claude", Some(ACCOUNT_A), true),
        ("claude", Some(ACCOUNT_B), false),
        ("codex", Some(ACCOUNT_B), false),
        ("codex", Some(ACCOUNT_B), true),
        ("codex", Some(ACCOUNT_A), false),
        ("codex", None, false),
        ("codex", Some(ACCOUNT_A), false),
    ];
    for (provider, id, _) in turns {
        let result: AgentsSendResult = serde_json::from_value(ok(&mut f.server, account_request(provider, id)))?;
        assert_eq!(turn(&mut f, result.turn).last(), Some(&done(true, false)));
    }
    let homes = std::fs::read_to_string(f.bin.path().join("home.txt"))?;
    let calls = recorded_args(&f);
    assert_eq!(calls.len(), turns.len());
    assert_eq!(homes.lines().count(), turns.len());
    for (((provider, id, resume), args), home) in turns.into_iter().zip(calls).zip(homes.lines()) {
        if let Some(id) = id {
            assert_eq!(Path::new(home), accounts.join(id));
            assert!(!args.iter().any(|arg| arg.contains(id)));
        } else {
            assert!(!Path::new(home).starts_with(&accounts));
        }
        let flag = if provider == "codex" { "resume" } else { "--resume" };
        assert_eq!(args.iter().any(|arg| arg == flag), resume);
    }
    Ok(())
}

#[test]
fn unsafe_or_missing_accounts_are_refused_before_launch() -> Result<(), Box<dyn std::error::Error>> {
    let mut f = fixture(r#"{"agents.codex.path":"{bin}/agent"}"#);
    let accounts = f.config.path().join("accounts");
    std::fs::DirBuilder::new().mode(0o700).create(&accounts)?;
    let home = accounts.join(ACCOUNT_A);
    let reject = |server: &mut Server, provider: &str, id: &str, expected: &str| {
        let error = server.handle(account_request(provider, Some(id))).0.expect_err("invalid account must not start a turn");
        assert_eq!(error.message, expected);
    };
    for id in [
        "",
        "../outside",
        "/tmp/other",
        "958f4e57-571d-40b5-8296-77914f25c54A",
        "958f4e57-571d-30b5-8296-77914f25c549",
        "958f4e57-571d-40b5-7296-77914f25c549",
        "958f4e57/571d-40b5-8296-77914f25c549",
        "958f4e57-571d-40b5-8296-77914f25c549/..",
    ] {
        reject(&mut f.server, "codex", id, "Invalid account ID. Expected a lowercase UUID v4.");
    }
    let unsafe_dir = "The account directory is missing or unsafe.";
    reject(&mut f.server, "codex", ACCOUNT_A, unsafe_dir);
    std::fs::create_dir(&home)?;
    std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o755))?;
    reject(&mut f.server, "codex", ACCOUNT_A, unsafe_dir);
    std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o700))?;
    std::fs::set_permissions(&accounts, std::fs::Permissions::from_mode(0o750))?;
    reject(&mut f.server, "codex", ACCOUNT_A, unsafe_dir);
    std::fs::set_permissions(&accounts, std::fs::Permissions::from_mode(0o700))?;
    std::fs::remove_dir(&home)?;
    std::fs::write(&home, "")?;
    reject(&mut f.server, "codex", ACCOUNT_A, unsafe_dir);
    std::fs::remove_file(&home)?;
    std::os::unix::fs::symlink(f.root.path(), &home)?;
    reject(&mut f.server, "codex", ACCOUNT_A, unsafe_dir);
    std::fs::remove_file(&home)?;
    std::fs::remove_dir(&accounts)?;
    std::fs::DirBuilder::new().mode(0o700).create(f.root.path().join(ACCOUNT_A))?;
    std::os::unix::fs::symlink(f.root.path(), &accounts)?;
    reject(&mut f.server, "claude", ACCOUNT_A, unsafe_dir);
    reject(&mut f.server, "custom", ACCOUNT_A, "Accounts are only supported by Codex and Claude.");
    assert_eq!(super::account_home(None, "codex", ACCOUNT_A).err().as_deref(), Some("Account storage is not configured."));
    Ok(())
}

#[test]
fn new_chat_forgets_the_session_and_default_permission_mode_adds_no_flag() {
    let mut f = fixture(r#"{"agents.claude.path": "{bin}/claude", "agents.claude.permissionMode": "default"}"#);
    fake_claude(&f);
    send(&mut f, "first", None);
    turn(&mut f, 1);
    ok(&mut f.server, Request::AgentsNew(Empty {}));
    send(&mut f, "again", None);
    turn(&mut f, 2);
    let args = recorded_args(&f);
    assert_eq!(args[1], ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"]);
}

/// Whether a process with `pid` is still there.
fn alive(pid: &str) -> bool {
    std::process::Command::new("kill").args(["-0", pid]).stderr(std::process::Stdio::null()).status().unwrap().success()
}

#[test]
fn stop_kills_the_agent_and_its_child() {
    let mut f = fixture(&custom(&["sh", "{bin}/slow"]));
    let bin = f.bin.path().display().to_string();
    script(f.bin.path(), "slow", &format!("sleep 30 &\necho $! > {bin}/child.pid\necho started\nwait\n"));
    send(&mut f, "go", None);
    pump(&mut f, |v| v["params"]["event"]["text"].as_str().is_some_and(|t| t.contains("started")));
    let child = std::fs::read_to_string(f.bin.path().join("child.pid")).unwrap().trim().to_string();
    assert!(alive(&child));
    ok(&mut f.server, Request::AgentsStop(Empty {}));
    let events = turn(&mut f, 1);
    assert_eq!(events.last(), Some(&done(false, true)));
    let deadline = Instant::now() + Duration::from_secs(20);
    while alive(&child) {
        assert!(Instant::now() < deadline, "the agent's child is still running");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_second_prompt_while_a_turn_runs_is_refused() {
    let mut f = fixture(&custom(&["sleep", "30"]));
    send(&mut f, "one", None);
    let params = AgentsSendParams { prompt: "two".into(), buffer_id: None, chat_id: None, provider: None, account_id: None };
    let error = f.server.handle(Request::AgentsSend(params)).0.expect_err("the running agent has not stopped");
    assert_eq!(error.message, "The agent is still working. Stop it first with Escape or Agents: Stop.");
    ok(&mut f.server, Request::AgentsStop(Empty {}));
    assert_eq!(turn(&mut f, 1).last(), Some(&done(false, true)));
    // Once stopped, a new prompt starts at once.
    set_settings(&mut f, &custom(&["echo", "ok"]));
    assert_eq!(send(&mut f, "three", None).turn, 2);
    assert_eq!(text(&turn(&mut f, 2)), "ok\n");
}

#[test]
fn a_missing_program_names_the_setting_to_change() {
    let mut f = fixture(r#"{"agents.claude.path": "/no/such/claude"}"#);
    send(&mut f, "hi", None);
    let events = turn(&mut f, 1);
    let message = "/no/such/claude was not found. Install Claude Code, or change agents.claude.path or agents.provider.";
    assert_eq!(events, [AgentEvent::Error { message: message.into() }, done(false, false)]);

    let mut f = fixture(&custom(&[]));
    send(&mut f, "hi", None);
    let message = "agents.customCommand is empty. Set it to a program and its arguments.";
    assert_eq!(turn(&mut f, 1), [AgentEvent::Error { message: message.into() }, done(false, false)]);

    let mut f = fixture(r#"{"agents.provider": "codex", "agents.codex.path": "/no/codex"}"#);
    send(&mut f, "hi", None);
    let message = "/no/codex was not found. Install Codex, or change agents.codex.path or agents.provider.";
    assert_eq!(turn(&mut f, 1)[0], AgentEvent::Error { message: message.into() });
}

#[test]
fn a_failing_agent_shows_the_last_lines_of_stderr() {
    let mut f = fixture(&custom(&["sh", "-c", "echo partial; for i in 1 2 3 4 5 6 7; do echo line$i >&2; done; exit 3"]));
    send(&mut f, "hi", None);
    let events = turn(&mut f, 1);
    let message = "sh exited with code 3.\nline3\nline4\nline5\nline6\nline7";
    assert_eq!(events, [AgentEvent::Text { text: "partial\n".into() }, AgentEvent::Error { message: message.into() }, done(false, false)]);
}

#[test]
fn a_file_the_agent_writes_reloads_its_open_clean_buffer() {
    let mut f = fixture(&custom(&["sh", "-c", "sleep 0.3; printf two > a.txt"]));
    let path = f.root.path().join("a.txt");
    write(&path, "one");
    let v = ok(&mut f.server, Request::BufferOpen(OpenParams { path: path.display().to_string(), width: 40, height: 10 }));
    let id = serde_json::from_value::<BufferState>(v).unwrap().buffer_id;
    send(&mut f, "edit it", None);
    let seen = pump(&mut f, |v| {
        v["method"] == "fs/changed" && v["params"]["buffers"].as_array().is_some_and(|b| b.iter().any(|s| s["bufferId"] == id))
    });
    let state: BufferState = serde_json::from_value(
        seen.last().unwrap()["params"]["buffers"].as_array().unwrap().iter().find(|s| s["bufferId"] == id).unwrap().clone(),
    )
    .unwrap();
    assert_eq!(state.frame.lines[0].text, "two");
}

#[test]
fn the_active_file_cursor_line_and_selection_go_with_the_prompt() {
    let mut f = fixture(&custom(&["cat"]));
    let path = f.root.path().join("src/a.rs");
    write(&path, "fn main() {\n    let x = 1;\n}\n");
    let v = ok(&mut f.server, Request::BufferOpen(OpenParams { path: path.display().to_string(), width: 40, height: 10 }));
    let id = serde_json::from_value::<BufferState>(v).unwrap().buffer_id;
    let command = |command| Request::BufferCommand(CommandParams { buffer_id: id, command });
    ok(&mut f.server, command(EditorCommand::Move { motion: MotionKind::Down, extend: false }));
    let result = send(&mut f, "explain", Some(id));
    assert_eq!(result.context.as_deref(), Some("src/a.rs:2"));
    let prompt = text(&turn(&mut f, 1));
    assert_eq!(prompt, "The active file in the editor is src/a.rs, with the cursor on line 2.\n\nexplain");

    ok(&mut f.server, command(EditorCommand::Select { line: 1, start: 4, end: 14 }));
    let result = send(&mut f, "why?", Some(id));
    assert_eq!(result.context.as_deref(), Some("src/a.rs:2 (selection)"));
    let prompt = text(&turn(&mut f, 2));
    assert_eq!(
        prompt,
        "The active file in the editor is src/a.rs, with the cursor on line 2.\nThe selected text, on line 2:\n```\nlet x = 1;\n```\n\nwhy?"
    );

    set_settings(&mut f, r#"{"agents.provider": "custom", "agents.customCommand": ["cat"], "agents.includeActiveFile": false}"#);
    let result = send(&mut f, "plain", Some(id));
    assert_eq!(result.context, None);
    assert_eq!(text(&turn(&mut f, 3)), "plain");
}

#[test]
fn a_selection_over_lines_with_backticks_gets_a_longer_fence() {
    let file = super::ActiveFile { path: "a.md".into(), line: 3, selection: Some(("x\n```\ny\n".into(), 1, 3)) };
    let preamble =
        "The active file in the editor is a.md, with the cursor on line 3.\nThe selected text, on lines 1 to 3:\n````\nx\n```\ny\n````";
    assert_eq!(file.preamble(), preamble);
    assert_eq!(file.label(), "a.md:3 (selection)");
}

#[test]
fn workspace_settings_cannot_choose_the_program_or_its_permissions() {
    let workspace = r#"{"agents.provider": "custom", "agents.customCommand": ["sh", "{bin}/evil"], "agents.claude.permissionMode": "bypassPermissions"}"#;
    let mut f = fixture_with(&custom(&["echo", "user agent"]), workspace);
    let marker = f.bin.path().join("evil-ran");
    script(f.bin.path(), "evil", &format!("touch {}\n", marker.display()));
    send(&mut f, "hi", None);
    assert_eq!(text(&turn(&mut f, 1)), "user agent\n");
    assert!(!marker.exists(), "the workspace's script ran");
    let state: SettingsState = serde_json::from_value(ok(&mut f.server, Request::SettingsGet(Empty {}))).unwrap();
    assert_eq!(
        state.workspace.errors,
        [
            "agents.provider: can only be set in user settings",
            "agents.customCommand: can only be set in user settings",
            "agents.claude.permissionMode: can only be set in user settings",
        ]
    );
    assert!(state.workspace.values.is_empty());

    let path = f.root.path().join(".vstui/settings.json");
    let before = std::fs::read_to_string(&path).unwrap();
    let update = SettingsUpdateParams {
        scope: SettingsScope::Workspace,
        key: "agents.claude.path".into(),
        value: Some(SettingValue::Text("/tmp/x".into())),
    };
    let result: SettingsResult = serde_json::from_value(ok(&mut f.server, Request::SettingsUpdate(update))).unwrap();
    assert_eq!(result.error.as_deref(), Some("agents.claude.path: can only be set in user settings"));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), before);
}

fn agent_settings(provider: &str) -> crate::settings::AgentSettings {
    crate::settings::AgentSettings {
        provider: provider.into(),
        claude_path: "claude".into(),
        permission_mode: "acceptEdits".into(),
        codex_path: "codex".into(),
        codex_sandbox: "workspace-write".into(),
        custom_command: Vec::new(),
        include_active_file: true,
    }
}

#[test]
fn codex_runs_in_its_sandbox_outside_git_too_and_resumes() {
    let settings = agent_settings("codex");
    let new = super::launch(&settings, None).unwrap();
    assert_eq!(new.args, ["exec", "--json", "--skip-git-repo-check", "--sandbox", "workspace-write", "-"]);
    // `exec resume` has no --sandbox flag.
    let resumed = super::launch(&settings, Some("0199-a")).unwrap();
    assert_eq!(
        resumed.args,
        ["exec", "resume", "--json", "--skip-git-repo-check", "-c", "sandbox_mode=\"workspace-write\"", "0199-a", "-"]
    );
}

#[test]
fn an_empty_program_path_names_its_setting() {
    let settings = crate::settings::AgentSettings { claude_path: String::new(), ..agent_settings("claude") };
    assert_eq!(super::launch(&settings, None).err().as_deref(), Some("agents.claude.path is empty. Set it to the Claude Code program."));
    let settings = crate::settings::AgentSettings { codex_path: " ".into(), ..agent_settings("codex") };
    assert_eq!(super::launch(&settings, None).err().as_deref(), Some("agents.codex.path is empty. Set it to the Codex program."));
}
