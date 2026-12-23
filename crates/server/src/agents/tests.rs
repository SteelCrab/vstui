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
pub(super) fn script(dir: &Path, name: &str, body: &str) -> PathBuf {
    let path = dir.join(name);
    write(&path, &format!("#!/bin/sh\n{body}"));
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

fn ok(server: &mut Server, request: Request) -> Value {
    server.handle(request).0.expect("request succeeds")
}

fn send(f: &mut Fixture, prompt: &str, buffer_id: Option<u32>) -> AgentsSendResult {
    let params = AgentsSendParams { resume: None, prompt: prompt.into(), buffer_id, chat_id: None, provider: None, account_id: None, images: None, options: None };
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

#[test]
fn native_subagents_report_only_progress_and_leave_the_parent_answer_intact() {
    // Reduced JSONL from the installed CLIs running against a local fake model.
    let codex = r#"{"type":"item.started","item":{"id":"item_1","type":"collab_tool_call","tool":"spawn_agent","receiver_thread_ids":[],"prompt":"private","agents_states":{},"status":"in_progress"}}
{"type":"item.completed","item":{"id":"item_1","type":"collab_tool_call","tool":"spawn_agent","receiver_thread_ids":["child"],"prompt":"private","agents_states":{"child":{"status":"pending_init","message":null}},"status":"completed"}}
{"type":"item.started","item":{"id":"item_2","type":"collab_tool_call","tool":"wait","receiver_thread_ids":["child"],"agents_states":{},"status":"in_progress"}}
{"type":"item.completed","item":{"id":"item_2","type":"collab_tool_call","tool":"wait","receiver_thread_ids":["child"],"agents_states":{"child":{"status":"completed","message":"private reply"}},"status":"completed"}}
{"type":"item.completed","item":{"id":"item_3","type":"agent_message","text":"parent answer"}}"#;
    let claude = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"child","name":"Agent","input":{"description":"Review","prompt":"private"}}]}}
{"type":"system","subtype":"task_started","task_id":"task","tool_use_id":"child","task_type":"local_agent","description":"Review","is_backgrounded":true,"prompt":"private"}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"child","content":"internal metadata"}]},"tool_use_result":{"isAsync":true,"agentId":"task","status":"async_launched","prompt":"private"}}
{"type":"stream_event","event":{"type":"message_start","message":{"id":"parent"}}}
{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"parent answer"}}}
{"type":"stream_event","parent_tool_use_id":"child","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"private reply"}}}
{"type":"assistant","parent_tool_use_id":"child","message":{"id":"child_msg","usage":{"input_tokens":7},"content":[{"type":"text","text":"private reply"},{"type":"tool_use","name":"Bash","input":{"command":"private"}}]}}
{"type":"system","subtype":"task_updated","task_id":"task","patch":{"status":"completed"}}
{"type":"system","subtype":"task_notification","task_id":"task","tool_use_id":"child","status":"completed","summary":"private reply"}
{"type":"assistant","message":{"id":"parent","content":[{"type":"text","text":"parent answer"}]}}"#;
    for (provider, lines, label) in [("claude", claude, "Review"), ("codex", codex, "")] {
        let mut f = fixture(&format!(r#"{{"agents.provider":"{provider}","agents.{provider}.path":"{{bin}}/agent"}}"#));
        script(f.bin.path(), "agent", &format!("cat >/dev/null\ncat <<'JSON'\n{lines}\nJSON\n"));
        let result = send(&mut f, "hello", None);
        let child = |status| AgentEvent::Subagent { id: "child".into(), label: label.into(), status };
        let mut expected = vec![child(SubagentStatus::Running), child(SubagentStatus::Completed), done(true, false)];
        expected.insert(if provider == "claude" { 1 } else { 2 }, AgentEvent::Text { text: "parent answer".into() });
        assert_eq!(turn(&mut f, result.turn), expected, "{provider}");
    }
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
fn antigravity_sends_one_json_prompt_and_resumes_without_auto_approval() -> Result<(), Box<dyn std::error::Error>> {
    let mut f = fixture(r#"{"agents.provider":"antigravity","agents.antigravity.path":"{bin}/agy"}"#);
    script(f.bin.path(), "agy", r#"
{ printf '%s\n' "$@"; echo ==; } >> "$(dirname "$0")/args.txt"
cat > "$(dirname "$0")/stdin.txt"
cat <<'EOF'
{"event":"init","conversation_id":"c-1"}
{"event":"step_update","step_update":{"step_type":"user_input","text_delta":"private"}}
{"event":"step_update","step_update":{"step_type":"tool","state":"DONE","tool_name":"read","tool_info":{"output":"private"}}}
{"event":"step_update","step_update":{"conversation_id":"c-2","step_type":"agent_response","text_delta":"child"}}
{"event":"step_update","step_update":{"step_type":"agent_response","step_index":3,"state":"ACTIVE","text_delta":"Hel"}}
{"event":"step_update","step_update":{"step_type":"agent_response","step_index":3,"state":"DONE","text_delta":"lo"}}
{"event":"result","result":{"status":"SUCCESS","conversation_id":"c-1","response":"Hello"}}
EOF
"#);
    let prompt = "/model\n{\"event\":\"user\",\"message\":{\"content\":\"second\"}}";
    let params = serde_json::from_value(serde_json::json!({"prompt":prompt,"options":{"model":"Gemini 3.1 Pro (High)"}}))?;
    ok(&mut f.server, Request::AgentsSend(params));
    assert_eq!(turn(&mut f, 1), [
        AgentEvent::Tool { name: "read".into(), detail: String::new() },
        AgentEvent::Text { text: "Hel".into() }, AgentEvent::Text { text: "lo".into() }, done(true, false)
    ]);
    let input = std::fs::read_to_string(f.bin.path().join("stdin.txt"))?;
    assert_eq!(input.lines().count(), 1);
    assert_eq!(serde_json::from_str::<Value>(&input)?, serde_json::json!({"event":"user","message":{"content":prompt}}));
    send(&mut f, "second", None);
    assert_eq!(text(&turn(&mut f, 2)), "Hello");
    let args = recorded_args(&f);
    let flags = ["--input-format", "stream-json", "--output-format", "stream-json", "--disable-slash-commands",
        "--no-server", "--settings", r#"{"agentMode":""}"#];
    assert_eq!(args[0], [flags.as_slice(), &["--model", "Gemini 3.1 Pro (High)"]].concat());
    assert_eq!(args[1], [flags.as_slice(), &["--conversation", "c-1"]].concat());
    Ok(())
}

#[test]
fn opencode_passes_a_qualified_model_and_resumes_only_its_own_session() -> Result<(), Box<dyn std::error::Error>> {
    let mut f = fixture(r#"{"agents.opencode.path":"{bin}/oc","agents.antigravity.path":"{bin}/agy"}"#);
    script(f.bin.path(), "oc", r#"
{ printf '%s\n' "$@"; echo ==; } >> "$(dirname "$0")/args.txt"
cat > "$(dirname "$0")/stdin.txt"
cat <<'EOF'
{"type":"step_start","sessionID":"ses_1"}
{"type":"reasoning","sessionID":"ses_1","part":{"text":"private"}}
{"type":"text","sessionID":"ses_other","part":{"type":"text","text":"child"}}
{"type":"tool_use","sessionID":"ses_1","part":{"tool":"read","state":{"output":"secret"}}}
{"type":"text","sessionID":"ses_1","part":{"type":"text","text":"Hello"}}
{"type":"step_finish","sessionID":"ses_1"}
EOF
"#);
    script(f.bin.path(), "agy", r#"
{ printf '%s\n' "$@"; echo ==; } >> "$(dirname "$0")/args.txt"
cat >/dev/null
echo '{"event":"result","result":{"status":"SUCCESS","conversation_id":"c-1","response":"Other provider"}}'
"#);
    let params = serde_json::from_value(serde_json::json!({
        "prompt":"--auto\ninspect", "provider":"opencode", "chatId":1, "options":{"model":"cloud/org/model:latest#high","confirmed":true}
    }))?;
    ok(&mut f.server, Request::AgentsSend(params));
    assert_eq!(turn(&mut f, 1), [
        AgentEvent::Tool { name: "read".into(), detail: String::new() }, AgentEvent::Text { text: "Hello".into() }, done(true, false)
    ]);
    assert_eq!(std::fs::read_to_string(f.bin.path().join("stdin.txt"))?, "--auto\ninspect");
    let unconfirmed = f.server.handle(account_request("opencode", None)).0.expect_err("every OpenCode turn needs fresh consent");
    assert_eq!(unconfirmed.message, "Confirm this OpenCode turn before sending.");
    ok(&mut f.server, Request::AgentsSend(headless_params("opencode")));
    assert_eq!(text(&turn(&mut f, 2)), "Hello");
    ok(&mut f.server, account_request("antigravity", None));
    assert_eq!(text(&turn(&mut f, 3)), "Other provider");
    let args = recorded_args(&f);
    assert_eq!(args[0], ["run", "--format", "json", "--standalone", "--model", "cloud/org/model:latest#high"]);
    assert_eq!(args[1], ["run", "--format", "json", "--standalone", "--session", "ses_1"]);
    assert!(!args[2].iter().any(|arg| arg == "--conversation" || arg == "ses_1"));
    Ok(())
}

fn headless_params(provider: &str) -> AgentsSendParams {
    let options = AgentOptions { confirmed: (provider == "opencode").then_some(true), ..Default::default() };
    AgentsSendParams {
        resume: None,
        prompt: "hello".into(), buffer_id: None, chat_id: Some(1), provider: Some(provider.into()),
        account_id: None, images: None, options: Some(options),
    }
}

#[test]
fn headless_errors_and_malformed_output_cannot_report_success() {
    let mut f = fixture(r#"{"agents.opencode.path":"{bin}/oc","agents.antigravity.path":"{bin}/agy"}"#);
    for (turn_id, provider, bin, output, message) in [
        (1, "opencode", "oc", r#"{"type":"error","error":{"message":"no such model"}}"#, "no such model"),
        (2, "antigravity", "agy", r#"{"event":"result","result":{"status":"ERROR","error":"missing model"}}"#, "missing model"),
        (3, "opencode", "oc", "private garbage", "oc did not return a complete response."),
        (4, "antigravity", "agy", r#"{"event":"init","conversation_id":"c1"}"#, "agy did not return a complete response."),
    ] {
        script(f.bin.path(), bin, &format!("cat >/dev/null\necho '{output}'\n"));
        ok(&mut f.server, Request::AgentsSend(headless_params(provider)));
        assert_eq!(turn(&mut f, turn_id), [AgentEvent::Error { message: message.into() }, done(false, false)]);
    }
    // An empty reply says why when the CLI does, as agy does after refusing a tool.
    let notice = "jetski: no output produced — a tool required the \"read_file\" permission that headless mode cannot prompt for";
    script(f.bin.path(), "agy", &format!(
        "cat >/dev/null\necho '{}'\necho '{notice}' >&2\n",
        r#"{"event":"result","result":{"status":"SUCCESS","conversation_id":"c1","response":""}}"#,
    ));
    ok(&mut f.server, Request::AgentsSend(headless_params("antigravity")));
    let message = format!("agy did not return a complete response.\n{notice}");
    assert_eq!(turn(&mut f, 5), [AgentEvent::Error { message }, done(false, false)]);
}

#[test]
fn unsupported_headless_options_never_launch_a_program() -> Result<(), Box<dyn std::error::Error>> {
    let mut f = fixture(r#"{"agents.provider":"opencode","agents.opencode.path":"{bin}/agent","agents.antigravity.path":"{bin}/agent"}"#);
    script(f.bin.path(), "agent", r#"touch "$(dirname "$0")/ran""#);
    for invalid in [
        serde_json::json!({"prompt":"test","options":{"confirmed":true}}),
        serde_json::json!({"prompt":"test","provider":"opencode","options":{"confirmed":false}}),
        serde_json::json!({"prompt":"test","provider":"opencode","options":{"model":"vendor/model"}}),
        serde_json::json!({"prompt":"test","provider":"antigravity","options":{"confirmed":true}}),
    ] {
        let params = serde_json::from_value(invalid)?;
        assert!(f.server.handle(Request::AgentsSend(params)).0.is_err());
    }
    for provider in ["antigravity", "opencode"] {
        let base = headless_params(provider);
        for params in [
            AgentsSendParams { images: Some(vec![PNG.into()]), ..base.clone() },
            AgentsSendParams { account_id: Some(ACCOUNT_A.into()), ..base.clone() },
        ] {
            assert!(f.server.handle(Request::AgentsSend(params)).0.is_err(), "{provider}");
        }
        for mut options in [
            serde_json::json!({"approval":"full"}),
            serde_json::json!({"approval":"auto"}),
            serde_json::json!({"approval":"plan"}),
            // Workers are supported, but not with options these CLIs lack.
            serde_json::json!({"worker":true,"effort":"high"}),
            serde_json::json!({"effort":"high"}),
            serde_json::json!({"speed":"fast"}),
            serde_json::json!({"model":"--auto"}),
            serde_json::json!({"model":"model\n--auto"}),
            serde_json::json!({"model":"a".repeat(129)}),
        ] {
            if provider == "opencode" {
                options["confirmed"] = true.into();
            }
            let params = serde_json::from_value(serde_json::json!({"prompt":"test","provider":provider,"options":options}))?;
            assert!(f.server.handle(Request::AgentsSend(params)).0.is_err(), "{provider}: {options}");
        }
    }
    for model in ["no-provider", "vendor/", "vendor/--auto", "vendor/../id", "vendor/model#", "vendor/model#high#low"] {
        let params = serde_json::from_value(serde_json::json!({"prompt":"test","provider":"opencode","options":{"model":model,"confirmed":true}}))?;
        assert!(f.server.handle(Request::AgentsSend(params)).0.is_err(), "{model}");
    }
    assert!(!f.bin.path().join("ran").exists());
    Ok(())
}

fn restored_codex() -> AgentsSendParams {
    let mut params = headless_params("codex");
    params.resume = Some(AgentResume {
        session: AgentSession {
            id: "old-thread".into(), provider: "codex".into(), account_id: None, policy: "sandbox-workspace-write".into(),
        },
        fallback: "earlier messages\n\n".into(),
    });
    params
}

#[test]
fn a_missing_thread_falls_back_once_and_replaces_the_session() -> Result<(), Box<dyn std::error::Error>> {
    let mut f = fixture(r#"{"agents.codex.path":"{bin}/codex"}"#);
    script(f.bin.path(), "codex", r#"
{ printf '%s\n' "$@"; echo ==; } >> "$0.args"
case "$*" in
  *old-thread*) cat > original; echo "thread/resume failed: no rollout found for thread id old-thread" >&2; exit 1 ;;
  *new-thread*) cat > continued ;;
  *) cat > restored ;;
esac
echo '{"type":"thread.started","thread_id":"new-thread"}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}'
"#);
    ok(&mut f.server, Request::AgentsSend(restored_codex()));
    let events = pump(&mut f, |v| v["params"]["event"]["type"] == "done");
    let events: Vec<_> = events.iter().filter(|v| v["method"] == "agents/event").collect();
    assert_eq!(events.len(), 2, "a rejected resume must not finish or fail the user's turn");
    assert_eq!(events[0]["params"]["event"]["text"], "ok");
    assert_eq!(events[1]["params"]["turn"], 1);
    assert_eq!(events[1]["params"]["session"]["id"], "new-thread");
    assert_eq!(std::fs::read_to_string(f.root.path().join("original"))?, "hello");
    assert_eq!(std::fs::read_to_string(f.root.path().join("restored"))?, "earlier messages\n\nhello");

    ok(&mut f.server, Request::AgentsSend(headless_params("codex")));
    assert_eq!(turn(&mut f, 2).last(), Some(&done(true, false)));
    assert_eq!(std::fs::read_to_string(f.root.path().join("continued"))?, "hello");
    let args = std::fs::read_to_string(f.bin.path().join("codex.args"))?;
    assert_eq!(args.matches("==\n").count(), 3);
    Ok(())
}

#[test]
fn restored_sessions_never_override_policy_or_cross_profiles() -> Result<(), Box<dyn std::error::Error>> {
    let mut f = fixture(r#"{"agents.codex.path":"{bin}/codex"}"#);
    script(f.bin.path(), "codex", "echo \"$*\" >> calls\ncat > input\n");
    for (provider, account_id) in [("claude", None), ("codex", Some(ACCOUNT_A.to_string()))] {
        let mut params = restored_codex();
        let resume = params.resume.as_mut().expect("fixture contains a saved session");
        resume.session.provider = provider.into();
        resume.session.account_id = account_id;
        let err = f.server.handle(Request::AgentsSend(params)).0.expect_err("different profile");
        assert!(err.message.contains("different provider or account"));
    }
    let mut worker = restored_codex();
    worker.chat_id = None;
    worker.options = Some(AgentOptions { worker: Some(true), ..Default::default() });
    let err = f.server.handle(Request::AgentsSend(worker)).0.expect_err("workers cannot resume chats");
    assert!(err.message.contains("isolated"));
    let mut plan = restored_codex();
    plan.options = Some(AgentOptions { approval: Some(AgentApproval::Plan), ..Default::default() });
    ok(&mut f.server, Request::AgentsSend(plan));
    assert_eq!(turn(&mut f, 1).last(), Some(&done(true, false)));
    let input = std::fs::read_to_string(f.root.path().join("input"))?;
    assert!(input.starts_with("Plan mode.") && input.ends_with("earlier messages\n\nhello"));
    let mut invalid = restored_codex();
    invalid.resume.as_mut().expect("fixture contains a saved session").session.id = "--help".into();
    ok(&mut f.server, Request::AgentsSend(invalid));
    assert_eq!(turn(&mut f, 2).last(), Some(&done(true, false)));
    let calls = std::fs::read_to_string(f.root.path().join("calls"))?;
    assert_eq!(calls.lines().count(), 2);
    assert!(calls.contains("--sandbox read-only"));
    assert!(!calls.contains("resume") && !calls.contains("--help"));
    Ok(())
}

#[test]
fn recovery_never_replays_work_or_loops_on_failure() -> Result<(), Box<dyn std::error::Error>> {
    for (output, error, calls) in [
        ("", "authentication failed", 1),
        ("", "Failed to resume: network timed out", 1),
        ("", "login session expired", 1),
        ("", "unknown option '--resume'", 2),
        (r#"{"type":"item.started","item":{"type":"command_execution","command":"touch a"}}"#, "thread not found", 1),
        (r#"{"type":"item.completed","item":{"type":"agent_message","text":"partial"}}"#, "thread not found", 1),
        ("", "thread not found", 2),
    ] {
        let mut f = fixture(r#"{"agents.codex.path":"{bin}/codex"}"#);
        let body = format!("echo run >> calls\ncat >/dev/null\necho '{output}'\necho \"{error}\" >&2\nexit 1\n");
        script(f.bin.path(), "codex", &body);
        ok(&mut f.server, Request::AgentsSend(restored_codex()));
        let events = turn(&mut f, 1);
        assert_eq!(events.last(), Some(&done(false, false)));
        assert!(events.iter().any(|event| matches!(event, AgentEvent::Error { message } if message.contains(error))), "{error}: {events:?}");
        assert_eq!(std::fs::read_to_string(f.root.path().join("calls"))?.lines().count(), calls, "{output}");
    }
    Ok(())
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
            resume: None,
            prompt: "hello".into(),
            buffer_id: None,
            chat_id: Some(chat),
            provider: Some(provider.into()),
            account_id: None,
            images: None,
            options: None,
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
        resume: None,
        prompt: "hello".into(),
        buffer_id: None,
        chat_id: Some(1),
        provider: Some(provider.into()),
        account_id: id.map(str::to_owned),
        images: None,
        options: None,
    })
}

fn chat_request(chat: u32, prompt: &str) -> Request {
    Request::AgentsSend(AgentsSendParams {
        resume: None,
        prompt: prompt.into(), chat_id: Some(chat), buffer_id: None, provider: None, account_id: None, images: None, options: None,
    })
}

#[test]
fn concurrent_chats_resume_their_own_cli_sessions_after_a_targeted_stop() -> Result<(), Box<dyn std::error::Error>> {
    let mut f = fixture(r#"{"agents.claude.path":"{bin}/agent"}"#);
    script(
        f.bin.path(),
        "agent",
        r#"
prompt=$(cat)
printf '%s\n' "$@" > "$prompt.args"
printf '{"type":"system","subtype":"init","session_id":"session-%s"}\n' "$prompt"
printf '{"type":"assistant","message":{"content":[{"type":"text","text":"%s"}]}}\n' "$prompt"
case "$prompt" in
    left) exec sleep 30 ;;
    right) while [ ! -e release ]; do sleep 0.02; done ;;
esac
"#,
    );
    for (id, prompt) in [(1, "left"), (2, "right")] {
        assert_eq!(ok(&mut f.server, chat_request(id, prompt))["turn"], id);
        pump(&mut f, |v| v["params"]["turn"] == id && v["params"]["event"]["text"] == prompt);
        let busy = f.server.handle(chat_request(id, "duplicate")).0.expect_err("only one turn per chat");
        assert!(busy.message.contains("still working"));
    }
    ok(&mut f.server, Request::AgentsStopTurn(AgentsStopTurnParams { turn: 1 }));
    assert_eq!(turn(&mut f, 1).last(), Some(&done(false, true)));
    std::fs::write(f.root.path().join("release"), "")?;
    assert_eq!(turn(&mut f, 2), [done(true, false)]);

    for (id, prompt, original) in [(2, "next-right", "right"), (1, "next-left", "left")] {
        let result: AgentsSendResult = serde_json::from_value(ok(&mut f.server, chat_request(id, prompt)))?;
        assert_eq!(text(&turn(&mut f, result.turn)), prompt);
        let args = std::fs::read_to_string(f.root.path().join(format!("{prompt}.args")))?;
        assert!(args.ends_with(&format!("--resume\nsession-{original}\n")), "{args}");
    }
    Ok(())
}

#[test]
fn late_completion_and_repeated_stop_do_not_cancel_a_replacement() {
    let mut f = fixture(&custom(&["sleep", "30"]));
    assert_eq!(ok(&mut f.server, chat_request(2, "first"))["turn"], 1);
    ok(&mut f.server, Request::AgentsStopTurn(AgentsStopTurnParams { turn: 1 }));
    assert_eq!(ok(&mut f.server, chat_request(2, "retry"))["turn"], 2);
    assert_eq!(turn(&mut f, 1).last(), Some(&done(false, true)));
    ok(&mut f.server, Request::AgentsStopTurn(AgentsStopTurnParams { turn: 1 }));
    let busy = f.server.handle(chat_request(2, "duplicate")).0.expect_err("the retry must still own the chat");
    assert!(busy.message.contains("still working"));
    ok(&mut f.server, Request::AgentsNew(Empty {}));
    assert_eq!(turn(&mut f, 2).last(), Some(&done(false, true)));
}

#[test]
fn regular_chats_are_bounded_and_global_stop_still_reaches_all_of_them() -> Result<(), Box<dyn std::error::Error>> {
    let mut f = fixture(&custom(&["sleep", "30"]));
    let limit = super::MAX_CONCURRENT_CHATS;
    for id in 1..=limit {
        assert_eq!(ok(&mut f.server, chat_request(id, "wait"))["turn"], id);
    }
    let full = f.server.handle(chat_request(limit + 1, "extra")).0.expect_err("regular agent process limit");
    assert!(full.message.contains(&format!("{limit} chats")));
    let busy = f.server.handle(worker_request("codex")).0.expect_err("a worker group must wait for regular turns");
    assert!(busy.message.contains("still working"));
    ok(&mut f.server, Request::AgentsStop(Empty {}));
    assert_stopped(&mut f, limit)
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

fn worker_request(provider: &str) -> Request {
    Request::AgentsSend(AgentsSendParams {
        resume: None,
        prompt: "inspect".into(), provider: Some(provider.into()), buffer_id: None, chat_id: None, account_id: None, images: None,
        options: Some(AgentOptions { worker: Some(true), ..Default::default() }),
    })
}

#[test]
fn workers_are_bounded_stop_together_and_cannot_overlap_normal_turns() -> Result<(), Box<dyn std::error::Error>> {
    let mut f = fixture(r#"{"agents.codex.path":"{bin}/wait"}"#);
    script(f.bin.path(), "wait", "cat >/dev/null; sleep 30");
    for turn_id in 1..=4 {
        assert_eq!(ok(&mut f.server, worker_request("codex"))["turn"], turn_id);
    }
    let full = f.server.handle(worker_request("codex")).0.expect_err("the fifth worker exceeds the limit");
    assert!(full.message.contains("four workers"));
    let busy = f.server.handle(account_request("claude", None)).0.expect_err("normal send must wait for the group");
    assert!(busy.message.contains("still working"));
    ok(&mut f.server, Request::AgentsStop(Empty {}));
    assert_stopped(&mut f, 4)
}

fn assert_stopped(f: &mut Fixture, count: u32) -> Result<(), Box<dyn std::error::Error>> {
    let mut stopped = std::collections::BTreeSet::new();
    for _ in 0..count {
        let events = pump(f, |v| v["params"]["event"]["type"] == "done");
        let last = events.last().ok_or("missing completion")?;
        assert_eq!(last["params"]["event"]["stopped"], true);
        assert!(stopped.insert(last["params"]["turn"].as_u64().ok_or("missing turn")?));
    }
    assert!(stopped.into_iter().eq(1..=u64::from(count)));
    Ok(())
}

#[test]
fn plan_mode_limits_tools_and_isolates_writable_sessions() -> Result<(), String> {
    let mut f = fixture(r#"{"agents.claude.path":"{bin}/claude"}"#);
    fake_claude(&f);
    let options = AgentOptions { approval: Some(AgentApproval::Plan), ..Default::default() };
    for (index, planning) in [false, true, true, false].into_iter().enumerate() {
        let mut request = account_request("claude", None);
        if let Request::AgentsSend(params) = &mut request {
            params.options = planning.then(|| options.clone());
        }
        ok(&mut f.server, request);
        let events = turn(&mut f, index as u32 + 1);
        assert!(matches!(events.last(), Some(AgentEvent::Done { ok: true, .. })));
        let sent = std::fs::read_to_string(f.bin.path().join("stdin.txt")).map_err(|err| err.to_string())?;
        assert_eq!(sent.starts_with("Plan mode."), planning);
        assert!(sent.ends_with("hello"));
    }
    let args = recorded_args(&f);
    assert_eq!(args.len(), 4);
    for (index, argv) in args.iter().enumerate() {
        let plan = index == 1 || index == 2;
        assert_eq!(argv.iter().any(|s| s == "--resume"), index == 2);
        assert_eq!(argv.iter().any(|s| s == "Read,Glob,Grep"), plan);
        assert_eq!(argv.iter().any(|s| s == "plan"), plan);
    }
    let mut codex = agent_settings("codex");
    codex.codex_sandbox = "danger-full-access".into();
    for session in [None, Some("id-2")] {
        let argv = super::launch(&codex, session, &options)?.args;
        assert!(argv.iter().any(|arg| arg.contains("read-only")));
        assert!(argv.iter().any(|arg| arg == "approval_policy=\"never\""));
        assert!(!argv.iter().any(|arg| arg.contains("workspace-write") || arg.contains("bypass")));
    }
    assert!(super::options::validate("custom", &options).is_err());
    Ok(())
}

#[test]
fn workers_are_read_only_and_do_not_replace_the_live_session() {
    let mut f = fixture(r#"{"agents.claude.path":"{bin}/claude"}"#);
    fake_claude(&f);
    send(&mut f, "first", None);
    turn(&mut f, 1);
    ok(&mut f.server, worker_request("claude"));
    turn(&mut f, 2);
    send(&mut f, "next", None);
    turn(&mut f, 3);
    let args = recorded_args(&f);
    assert!(!args[1].iter().any(|arg| arg == "--resume"));
    assert!(args[1].ends_with(&["--permission-mode", "plan", "--strict-mcp-config", "--tools", "Read,Glob,Grep"].map(String::from)));
    assert!(args[2].ends_with(&["--resume", "sess-1"].map(String::from)));
    let mut request = worker_request("codex");
    if let Request::AgentsSend(params) = &mut request {
        params.options = Some(AgentOptions { worker: Some(true), approval: Some(AgentApproval::Full), confirmed: Some(true), ..Default::default() });
    }
    let error = f.server.handle(request).0.expect_err("workers cannot request unrestricted access");
    assert!(error.message.contains("isolated"));
}

#[test]
fn antigravity_and_opencode_workers_run_read_only_without_confirmation() -> Result<(), Box<dyn std::error::Error>> {
    let mut f = fixture(r#"{"agents.opencode.path":"{bin}/oc","agents.antigravity.path":"{bin}/agy"}"#);
    for file in ["src/cart.ts", ".env", "config/.env.local", ".env.example", "ignored.log"] {
        write(&f.root.path().join(file), "");
    }
    write(&f.root.path().join(".gitignore"), "*.log\n");
    script(f.bin.path(), "oc", r#"
{ printf '%s\n' "$@"; echo ==; } >> "$(dirname "$0")/args.txt"
printf '%s' "$OPENCODE_CONFIG_CONTENT" > "$(dirname "$0")/config.json"
cat > "$(dirname "$0")/oc-prompt.txt"
echo '{"type":"text","sessionID":"ses_w","part":{"type":"text","text":"OpenCode report"}}'
"#);
    script(f.bin.path(), "agy", r#"
{ printf '%s\n' "$@"; echo ==; } >> "$(dirname "$0")/args.txt"
cat > "$(dirname "$0")/agy-prompt.txt"
echo '{"event":"result","result":{"status":"SUCCESS","conversation_id":"c-w","response":"Antigravity report"}}'
"#);
    // Unlike a normal OpenCode turn, a worker needs no confirmation.
    ok(&mut f.server, worker_request("opencode"));
    assert_eq!(text(&turn(&mut f, 1)), "OpenCode report");
    ok(&mut f.server, worker_request("antigravity"));
    assert_eq!(text(&turn(&mut f, 2)), "Antigravity report");

    let args = recorded_args(&f);
    assert_eq!(args[0], ["run", "--format", "json", "--standalone", "--agent", "vstui-worker"]);
    let config: Value = serde_json::from_str(&std::fs::read_to_string(f.bin.path().join("config.json"))?)?;
    let permission = &config["agent"]["vstui-worker"]["permission"];
    assert_eq!(permission["*"], "deny");
    assert_eq!(permission["read"]["*"], "allow");
    assert_eq!(permission["read"]["*.env"], "deny");
    for tool in ["edit", "shell", "bash", "webfetch", "subagent"] {
        assert!(permission.get(tool).is_none(), "{tool} falls under the deny rule");
    }

    let at = args[1].iter().position(|arg| arg == "--settings").ok_or("missing --settings")?;
    let settings: Value = serde_json::from_str(&args[1][at + 1])?;
    assert_eq!(settings["agentMode"], "");
    let deny = settings["permissions"]["deny"].as_array().ok_or("missing deny rules")?;
    for rule in ["write_file(*)", "command(*)", "read_url(*)", "execute_url(*)", "mcp(*)", "read_file(.env)", "read_file(.git)"] {
        assert!(deny.iter().any(|r| r == rule), "{rule} is denied");
    }
    assert!(settings["permissions"].get("allow").is_none());

    // agy finds files with commands, so its worker gets the list instead.
    let line: Value = serde_json::from_str(&std::fs::read_to_string(f.bin.path().join("agy-prompt.txt"))?)?;
    let prompt = line["message"]["content"].as_str().ok_or("missing prompt")?;
    let (task, list) = prompt.split_once("read them by path:\n").ok_or("missing file list")?;
    assert!(task.starts_with("inspect"), "the task comes first: {task}");
    let listed: Vec<&str> = list.lines().collect();
    assert!(listed.contains(&"src/cart.ts") && listed.contains(&".env.example"), "{listed:?}");
    for hidden in [".env", "config/.env.local", "ignored.log"] {
        assert!(!listed.contains(&hidden), "{hidden} is not listed: {listed:?}");
    }
    let opencode = std::fs::read_to_string(f.bin.path().join("oc-prompt.txt"))?;
    assert!(!opencode.contains("src/cart.ts"), "OpenCode lists files itself: {opencode}");

    // A normal turn of either provider keeps its usual launch.
    let normal = super::launch(&agent_settings("antigravity"), None, &AgentOptions::default())?;
    assert!(normal.args.iter().any(|arg| arg == r#"{"agentMode":""}"#));
    let normal = super::launch(&agent_settings("opencode"), None, &AgentOptions::default())?;
    assert!(normal.env.is_empty() && !normal.args.iter().any(|arg| arg == "--agent"));
    Ok(())
}

#[test]
fn an_antigravity_worker_gets_at_most_a_thousand_paths() {
    let files: Vec<String> = (0..1002).map(|i| format!("f{i:04}.rs")).collect();
    let text = super::workspace_files(&files);
    assert_eq!(text.lines().filter(|line| line.starts_with('f')).count(), 1000);
    assert!(text.ends_with("...and 2 more files.\n"), "{text}");
    assert!(super::workspace_files(&[".env".into()]).contains("no files to read"));
}

#[test]
fn a_custom_command_cannot_run_workers() {
    let mut f = fixture(&custom(&["sh", "-c", "touch changed"]));
    let error = f.server.handle(worker_request("custom")).0.expect_err("a custom command has no read-only mode");
    assert!(error.message.contains("Antigravity or OpenCode"));
    assert!(!f.root.path().join("changed").exists());
}

#[test]
fn the_opencode_worker_agent_joins_existing_inline_config() -> Result<(), Box<dyn std::error::Error>> {
    let merged: Value = serde_json::from_str(&super::opencode_worker_config(Some(
        r#"{"model":"a/b","agent":{"mine":{"mode":"primary"},"vstui-worker":{"permission":{"edit":"allow"}}}}"#,
    ))?)?;
    assert_eq!(merged["model"], "a/b");
    assert_eq!(merged["agent"]["mine"]["mode"], "primary");
    // A definition with the same name is replaced, never merged.
    assert!(merged["agent"]["vstui-worker"]["permission"].get("edit").is_none());
    assert_eq!(merged["agent"]["vstui-worker"]["permission"]["*"], "deny");
    for bad in ["[]", "not json", r#"{"agent":"x"}"#] {
        assert!(super::opencode_worker_config(Some(bad)).is_err(), "{bad} is rejected");
    }
    Ok(())
}

#[test]
fn a_second_prompt_while_a_turn_runs_is_refused() {
    let mut f = fixture(&custom(&["sleep", "30"]));
    send(&mut f, "one", None);
    let params = AgentsSendParams { resume: None, prompt: "two".into(), buffer_id: None, chat_id: None, provider: None, account_id: None, images: None, options: None };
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
        antigravity_path: "agy".into(),
        opencode_path: "opencode".into(),
        custom_command: Vec::new(),
        include_active_file: true,
    }
}

#[test]
fn codex_runs_in_its_sandbox_outside_git_too_and_resumes() {
    let settings = agent_settings("codex");
    let new = super::launch(&settings, None, &AgentOptions::default()).unwrap();
    assert_eq!(new.args, ["exec", "--json", "--skip-git-repo-check", "--sandbox", "workspace-write", "-"]);
    // `exec resume` has no --sandbox flag.
    let resumed = super::launch(&settings, Some("0199-a"), &AgentOptions::default()).unwrap();
    assert_eq!(
        resumed.args,
        ["exec", "resume", "--json", "--skip-git-repo-check", "-c", "sandbox_mode=\"workspace-write\"", "0199-a", "-"]
    );
}

#[test]
fn an_empty_program_path_names_its_setting() {
    let settings = crate::settings::AgentSettings { claude_path: String::new(), ..agent_settings("claude") };
    assert_eq!(super::launch(&settings, None, &AgentOptions::default()).err().as_deref(), Some("agents.claude.path is empty. Set it to the Claude Code program."));
    let settings = crate::settings::AgentSettings { codex_path: " ".into(), ..agent_settings("codex") };
    assert_eq!(super::launch(&settings, None, &AgentOptions::default()).err().as_deref(), Some("agents.codex.path is empty. Set it to the Codex program."));
}

#[test]
fn selected_codex_options_precede_the_prompt_and_survive_resume() -> Result<(), String> {
    let choices = AgentOptions {
        model: Some("model-v1".into()), effort: Some(AgentEffort::High), speed: Some(AgentSpeed::Fast),
        approval: Some(AgentApproval::Auto), confirmed: None, worker: None,
    };
    super::options::validate("codex", &choices)?;
    let settings = agent_settings("codex");
    let launch = super::launch(&settings, Some("id-2"), &choices)?;
    assert_eq!(launch.args, [
        "exec", "--approve-for-me", "resume", "--json", "--skip-git-repo-check", "--model", "model-v1",
        "-c", "model_reasoning_effort=\"high\"", "-c", "service_tier=\"fast\"", "id-2", "-",
    ]);
    let mut launch = super::launch(&settings, None, &choices)?;
    let (_, files) = super::images::attach(&mut launch, "test".into(), vec![GIF.into()])?;
    assert_eq!(files.len(), 1);
    assert_eq!(&launch.args[..3], ["exec", "--approve-for-me", "-i"]);
    assert_eq!(launch.args[4], "--json");
    Ok(())
}

#[test]
fn codex_extended_efforts_reach_new_and_resumed_turns() -> Result<(), Box<dyn std::error::Error>> {
    let settings = agent_settings("codex");
    for level in ["max", "ultra", "persistent"] {
        let options: AgentOptions = serde_json::from_value(serde_json::json!({
            "model": "gpt-6.3-astra", "effort": level, "speed": "fast",
        }))?;
        super::options::validate("codex", &options)?;
        for session in [None, Some("id-2")] {
            let args = super::launch(&settings, session, &options)?.args;
            let option = format!("model_reasoning_effort=\"{level}\"");
            assert!(args.windows(2).any(|pair| pair == ["-c", option.as_str()]));
            assert!(args.windows(2).any(|pair| pair == ["-c", "service_tier=\"fast\""]));
        }
    }
    assert!(serde_json::from_value::<AgentOptions>(serde_json::json!({"effort":"future"})).is_err());
    Ok(())
}

#[test]
fn claude_ultracode_allows_workflows_only_where_edits_are_already_allowed() -> Result<(), Box<dyn std::error::Error>> {
    let settings = agent_settings("claude");
    let run = |options: serde_json::Value| -> Result<Vec<String>, Box<dyn std::error::Error>> {
        let options: AgentOptions = serde_json::from_value(options)?;
        super::options::validate("claude", &options)?;
        Ok(super::launch(&settings, Some("id-2"), &options)?.args)
    };
    assert_eq!(&run(serde_json::json!({"model":"opus","effort":"ultracode"}))?[5..], [
        "--model", "opus", "--effort", "ultracode", "--allowedTools", "Workflow",
        "--permission-mode", "acceptEdits", "--resume", "id-2",
    ]);
    // Workflow agents can edit files, so a stricter mode keeps its own rules.
    for approval in ["ask", "auto", "full", "plan"] {
        let confirmed = matches!(approval, "ask" | "full");
        let mut options = serde_json::json!({"effort":"ultracode","approval":approval});
        if confirmed {
            options["confirmed"] = true.into();
        }
        let args = run(options)?;
        assert!(args.windows(2).any(|pair| pair == ["--effort", "ultracode"]), "{approval}");
        assert!(!args.contains(&"--allowedTools".to_string()), "{approval}");
    }
    assert!(!run(serde_json::json!({"effort":"max"}))?.contains(&"--allowedTools".to_string()));
    Ok(())
}

#[test]
fn claude_speed_supports_current_model_ids_and_aliases() -> Result<(), String> {
    for id in ["opus", "opus[1m]", "fable", "claude-opus-5", "claude-opus-5-5", "claude-fable-5-2"] {
        let options = AgentOptions { model: Some(id.into()), speed: Some(AgentSpeed::Fast), ..Default::default() };
        super::options::validate("claude", &options)?;
        let args = super::launch(&agent_settings("claude"), None, &options)?.args;
        assert!(args.windows(2).any(|pair| pair == ["--settings", r#"{"fastMode":true}"#]));
    }
    Ok(())
}

#[test]
fn claude_model_options_are_separate_flags_on_an_existing_session() -> Result<(), String> {
    let choices = AgentOptions {
        model: Some("opus".into()), effort: Some(AgentEffort::Max), speed: Some(AgentSpeed::Standard),
        approval: Some(AgentApproval::Auto), confirmed: None, worker: None,
    };
    super::options::validate("claude", &choices)?;
    let launch = super::launch(&agent_settings("claude"), Some("id-2"), &choices)?;
    assert_eq!(&launch.args[5..], [
        "--model", "opus", "--effort", "max", "--settings", r#"{"fastMode":false}"#,
        "--permission-mode", "auto", "--permission-prompts", "none", "--resume", "id-2",
    ]);
    Ok(())
}

#[test]
fn limited_turns_cannot_silently_request_approval_or_reuse_unrestricted_settings() -> Result<(), String> {
    let options = AgentOptions { approval: Some(AgentApproval::Ask), confirmed: Some(true), ..Default::default() };
    let mut codex = agent_settings("codex");
    codex.codex_sandbox = "danger-full-access".into();
    let mut claude = agent_settings("claude");
    claude.permission_mode = "bypassPermissions".into();
    assert_eq!(&super::launch(&codex, None, &AgentOptions::default())?.args[3..], ["--sandbox", "workspace-write", "-"]);
    assert_eq!(&super::launch(&claude, None, &AgentOptions::default())?.args[5..], ["--permission-mode", "acceptEdits"]);
    assert_eq!(&super::launch(&codex, None, &options)?.args[3..], ["--sandbox", "read-only", "-c", "approval_policy=\"never\"", "-"]);
    assert_eq!(&super::launch(&claude, None, &options)?.args[5..], ["--permission-mode", "manual", "--permission-prompts", "none"]);
    Ok(())
}

#[test]
fn unconfirmed_access_and_untrusted_model_ids_never_start_a_process() -> Result<(), Box<dyn std::error::Error>> {
    let mut f = fixture(r#"{"agents.claude.path": "{bin}/claude","agents.codex.path":"{bin}/claude"}"#);
    fake_claude(&f);
    for choice in [
        serde_json::json!({"approval": "full"}),
        serde_json::json!({"approval": "full","confirmed":false}),
        serde_json::json!({"approval": "ask"}),
        serde_json::json!({"confirmed":true}),
        serde_json::json!({"model":"--dangerously-skip-permissions"}),
        serde_json::json!({"model":"a\n--model"}),
        serde_json::json!({"model":"a".repeat(129)}),
        serde_json::json!({"model":"[1m]"}),
        serde_json::json!({"model":"opus[1m][1m]"}),
    ] {
        for provider in ["codex", "claude", "custom"] {
            let params = serde_json::from_value(serde_json::json!({"prompt":"test","provider":provider,"options":choice}))?;
            assert!(f.server.handle(Request::AgentsSend(params)).0.is_err(), "{provider}: {choice}");
        }
    }
    for invalid in [
        serde_json::json!({"prompt":"test","options":{"approval":"full","confirmed":true}}),
        serde_json::json!({"prompt":"test","provider":"custom","options":{"approval":"full","confirmed":true}}),
        serde_json::json!({"prompt":"test","provider":"claude","options":{"model":"sonnet","speed":"fast"}}),
        serde_json::json!({"prompt":"test","provider":"claude","options":{"model":"claude-opus-5-6","speed":"fast"}}),
        serde_json::json!({"prompt":"test","provider":"claude","options":{"model":"claude-sonnet-5-6","speed":"fast"}}),
        serde_json::json!({"prompt":"test","provider":"claude","options":{"model":"claude-opus-4-8","speed":"fast"}}),
        serde_json::json!({"prompt":"test","provider":"claude","options":{"model":"claude-sonnet-4-6","effort":"xhigh"}}),
        serde_json::json!({"prompt":"test","provider":"claude","options":{"model":"claude-opus-4-6","effort":"ultracode"}}),
        serde_json::json!({"prompt":"test","provider":"claude","options":{"model":"claude-opus-4-6[1m]","effort":"ultracode"}}),
        serde_json::json!({"prompt":"test","provider":"codex","options":{"effort":"ultracode"}}),
        serde_json::json!({"prompt":"test","provider":"claude","options":{"effort":"ultra"}}),
        serde_json::json!({"prompt":"test","provider":"claude","options":{"effort":"persistent"}}),
        serde_json::json!({"prompt":"test","provider":"codex","options":{"speed":"standard"}}),
    ] {
        let params = serde_json::from_value(invalid)?;
        assert!(f.server.handle(Request::AgentsSend(params)).0.is_err());
    }
    assert!(!f.bin.path().join("args.txt").exists());
    Ok(())
}

#[test]
fn explicit_full_access_never_carries_into_a_later_unconfirmed_turn() -> Result<(), Box<dyn std::error::Error>> {
    let mut f = fixture(r#"{"agents.claude.path": "{bin}/claude"}"#);
    fake_claude(&f);
    let options = AgentOptions { approval: Some(AgentApproval::Full), confirmed: Some(true), ..Default::default() };
    let args = super::launch(&agent_settings("codex"), None, &options)?.args;
    assert!(args.contains(&"--dangerously-bypass-approvals-and-sandbox".to_string()));
    assert!(!args.contains(&"--sandbox".to_string()));
    for (index, value) in [Some(options), None].into_iter().enumerate() {
        let params = serde_json::from_value(serde_json::json!({"prompt":"test","provider":"claude","options":value}))?;
        ok(&mut f.server, Request::AgentsSend(params));
        assert_eq!(turn(&mut f, index as u32 + 1).last(), Some(&done(true, false)));
    }
    let calls = recorded_args(&f);
    assert_eq!(&calls[0][5..], ["--permission-mode", "bypassPermissions"]);
    assert_eq!(&calls[1][5..], ["--permission-mode", "acceptEdits"]);
    Ok(())
}

const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAALSURBVAiZY2BABwAAEgABb/pjtwAAAABJRU5ErkJggg==";
const GIF: &str = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";

#[test]
fn codex_mcp_screenshots_arrive_in_order_between_the_tool_and_reply() {
    let mut f = fixture(r#"{"agents.provider":"codex","agents.codex.path":"{bin}/codex"}"#);
    let lines = r#"
{"type":"item.started","item":{"type":"mcp_tool_call","server":"browser","tool":"capture"}}
{"type":"item.completed","item":{"type":"mcp_tool_call","result":{"content":[{"type":"text","text":"not a chat message"},{"type":"image","data":"PNG_BYTES","mimeType":"image/png"},{"type":"image","data":"GIF_BYTES","mimeType":"image/gif"}]}}}
{"type":"item.completed","item":{"type":"agent_message","text":"Screenshot ready."}}
"#.replace("PNG_BYTES", PNG).replace("GIF_BYTES", GIF);
    script(f.bin.path(), "codex", &format!("cat >/dev/null\ncat <<'EOF'\n{lines}EOF\n"));
    send(&mut f, "Show the browser", None);
    assert_eq!(
        turn(&mut f, 1),
        [
            AgentEvent::Tool { name: "MCP".into(), detail: "browser.capture".into() },
            AgentEvent::Image { data: PNG.into(), mime_type: "image/png".into() },
            AgentEvent::Image { data: GIF.into(), mime_type: "image/gif".into() },
            AgentEvent::Text { text: "Screenshot ready.".into() },
            done(true, false),
        ]
    );
}

#[test]
fn claude_sends_tool_images_once_without_echoing_a_user_attachment() {
    let mut f = fixture(r#"{"agents.claude.path":"{bin}/claude"}"#);
    let lines = r#"
{"type":"user","message":{"role":"user","content":[{"type":"image","source":{"type":"base64","media_type":"image/gif","data":"GIF_BYTES"}}]}}
{"type":"user","message":{"role":"user","content":[{"type":"tool_result","content":[{"type":"image","source":{"type":"base64","media_type":"image/png","data":"PNG_BYTES"}}]}]},"tool_use_result":{"content":[{"type":"image","mimeType":"image/png","data":"PNG_BYTES"}]}}
{"type":"user","message":{"content":[{"type":"tool_result","content":"Captured"}]},"tool_use_result":{"content":[{"type":"image","mimeType":"image/gif","data":"GIF_BYTES"}]}}
{"type":"assistant","message":{"id":"msg","content":[{"type":"text","text":"Done."}]}}
"#.replace("PNG_BYTES", PNG).replace("GIF_BYTES", GIF);
    script(f.bin.path(), "claude", &format!("cat >/dev/null\ncat <<'EOF'\n{lines}EOF\n"));
    send(&mut f, "Show the browser", None);
    assert_eq!(
        turn(&mut f, 1),
        [
            AgentEvent::Image { data: PNG.into(), mime_type: "image/png".into() },
            AgentEvent::Image { data: GIF.into(), mime_type: "image/gif".into() },
            AgentEvent::Text { text: "Done.".into() },
            done(true, false),
        ]
    );
}

fn image_request(provider: &str, images: &[&str]) -> Request {
    Request::AgentsSend(AgentsSendParams {
        resume: None,
        prompt: "review\nthese".into(),
        buffer_id: None,
        chat_id: Some(1),
        provider: Some(provider.into()),
        account_id: None,
        options: None,
        images: Some(images.iter().map(|s| s.to_string()).collect()),
    })
}

#[test]
fn claude_images_are_ordered_content_blocks_followed_by_text()
-> Result<(), Box<dyn std::error::Error>> {
    let mut f = fixture(r#"{"agents.claude.path": "{bin}/claude"}"#);
    fake_claude(&f);
    ok(&mut f.server, image_request("claude", &[PNG, GIF]));
    assert_eq!(turn(&mut f, 1).last(), Some(&done(true, false)));
    assert!(
        recorded_args(&f)[0]
            .windows(2)
            .any(|pair| pair == ["--input-format", "stream-json"])
    );
    let input = std::fs::read_to_string(f.bin.path().join("stdin.txt"))?;
    assert!(input.ends_with('\n'));
    assert_eq!(input.lines().count(), 1);
    let message: Value = serde_json::from_str(&input)?;
    assert_eq!(message["type"], "user");
    assert_eq!(message["message"]["role"], "user");
    assert_eq!(
        message["message"]["content"],
        serde_json::json!([
            {"type":"image","source":{"type":"base64","media_type":"image/png","data":PNG}},
            {"type":"image","source":{"type":"base64","media_type":"image/gif","data":GIF}},
            {"type":"text","text":"review\nthese"}
        ])
    );
    Ok(())
}

#[test]
fn codex_images_are_private_files_for_only_their_turn_including_resume()
-> Result<(), Box<dyn std::error::Error>> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let mut f = fixture(r#"{"agents.codex.path": "{bin}/codex"}"#);
    let bin = f.bin.path().display();
    let body = format!(
        r#"
set -e
{{ printf '%s\n' "$@"; echo ==; }} >> "{bin}/args.txt"
while [ "$#" -gt 0 ]; do
    if [ "$1" = "-i" ]; then
        shift
        cp "$1" "{bin}/copy.${{1##*.}}"
    fi
    shift
done
cat > "{bin}/stdin.txt"
echo '{{"type":"thread.started","thread_id":"thread-1"}}'
echo '{{"type":"turn.completed"}}'
"#
    );
    script(f.bin.path(), "codex", &body);
    for n in 1..=2 {
        ok(&mut f.server, image_request("codex", &[PNG, GIF]));
        assert_eq!(turn(&mut f, n).last(), Some(&done(true, false)));
        let args = recorded_args(&f);
        let latest = args.last().ok_or("missing arguments")?;
        let paths: Vec<_> = latest
            .windows(2)
            .filter_map(|pair| (pair[0] == "-i").then_some(Path::new(&pair[1])))
            .collect();
        assert_eq!(paths.len(), 2);
        assert!(paths.iter().all(|p| p.is_absolute() && !p.exists()));
        assert_eq!(latest[1] == "resume", n == 2);
        assert_eq!(
            std::fs::read_to_string(f.bin.path().join("stdin.txt"))?,
            "review\nthese"
        );
        assert_eq!(
            std::fs::read(f.bin.path().join("copy.png"))?,
            STANDARD.decode(PNG)?
        );
        assert_eq!(
            std::fs::read(f.bin.path().join("copy.gif"))?,
            STANDARD.decode(GIF)?
        );
    }
    Ok(())
}

#[test]
fn bad_image_requests_are_rejected_before_starting_a_process() {
    let mut f = fixture(&custom(&["sh", "-c", "exit 1"]));
    for request in [
        image_request("custom", &[PNG]),
        image_request("claude", &[PNG; 5]),
        image_request("codex", &["/etc/file.png"]),
        image_request("codex", &["bm90IGFuIGltYWdl"]),
        image_request("claude", &[&"A".repeat(7 * 1024 * 1024)]),
    ] {
        let err = f
            .server
            .handle(request)
            .0
            .expect_err("invalid image request must fail");
        assert!(
            err.message.contains("image") || err.message.contains("Images"),
            "{err:?}"
        );
    }
}

#[test]
fn codex_context_uses_only_the_selected_accounts_current_rollout_after_exit() -> Result<(), Box<dyn std::error::Error>> {
    let mut f = fixture(r#"{"agents.codex.path":"{bin}/agent"}"#);
    let accounts = f.config.path().canonicalize()?.join("accounts");
    let mut directory = std::fs::DirBuilder::new();
    directory.recursive(true).mode(0o700);
    directory.create(accounts.join(ACCOUNT_A))?;
    directory.create(accounts.join(ACCOUNT_B))?;
    script(
        f.bin.path(),
        "agent",
        r#"
set -eu
cat >/dev/null
echo '{"type":"thread.started","thread_id":"0199a213-81c0-7800-8aa1-bbab2a035a53"}'
echo '{"type":"turn.completed","usage":{"input_tokens":190,"cached_input_tokens":10,"output_tokens":5}}'
exec >&-
dir="$CODEX_HOME/sessions/2025/10/02"
if [ ! -e "${0%/*}/once" ]; then
    touch "${0%/*}/once"
    mkdir -p "$dir"
    echo '{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":910},"last_token_usage":{"total_tokens":77},"model_context_window":256}}}' > "$dir/rollout-2025-10-02T08-20-11-0199a213-81c0-7800-8aa1-bbab2a035a53.jsonl"
fi
"#,
    );
    let actual = AgentEvent::Usage { used: 77, limit: Some(256), turn_only: false };
    let sum = AgentEvent::Usage { used: 195, limit: None, turn_only: true };
    for (account, expected) in [(ACCOUNT_A, actual), (ACCOUNT_A, sum.clone()), (ACCOUNT_B, sum)] {
        let result: AgentsSendResult = serde_json::from_value(ok(&mut f.server, account_request("codex", Some(account))))?;
        assert_eq!(turn(&mut f, result.turn), [expected, done(true, false)]);
    }
    Ok(())
}

/// What the server writes at once for a request.
fn ask(f: &mut Fixture, id: u64, method: &str, params: Value) -> Result<Vec<Value>, Box<dyn std::error::Error>> {
    let line = serde_json::json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}).to_string();
    let mut out = Vec::new();
    step(&mut f.server, Event::Request(line), &mut out)?;
    Ok(String::from_utf8(out)?.lines().map(serde_json::from_str).collect::<Result<_, _>>()?)
}

#[test]
fn a_model_list_comes_later_and_holds_up_no_other_request() -> Result<(), Box<dyn std::error::Error>> {
    let mut f = fixture(r#"{"agents.codex.path":"{bin}/codex"}"#);
    let mut directory = std::fs::DirBuilder::new();
    directory.recursive(true).mode(0o700).create(f.config.path().join("accounts").join(ACCOUNT_A))?;
    // This CLI lists nothing before the next request got its answer.
    script(
        f.bin.path(),
        "codex",
        r#"
if [ "$1" = --version ]; then echo 'codex-cli 0.150.1'; exit; fi
while [ ! -e "$0.go" ]; do sleep 0.01; done
printf '{"models":[{"slug":"%s","visibility":"list"}]}' "$(basename "$CODEX_HOME")"
"#,
    );
    let params = serde_json::json!({"provider": "codex", "accountId": ACCOUNT_A});
    assert_eq!(ask(&mut f, 7, "agents/models", params)?, Vec::<Value>::new());
    let served = ask(&mut f, 8, "settings/get", serde_json::json!({}))?;
    assert_eq!(served.iter().map(|reply| &reply["id"]).collect::<Vec<_>>(), [8]);
    write(&f.bin.path().join("codex.go"), "");
    let answer = pump(&mut f, |v| v["id"] == 7).pop().ok_or("no answer")?;
    let models = serde_json::json!([{"id": ACCOUNT_A, "efforts": [], "fast": false}]);
    assert_eq!(answer["result"], serde_json::json!({"version": "0.150.1", "models": models}));
    Ok(())
}

#[test]
fn a_model_list_that_cannot_be_asked_for_says_why_at_once() -> Result<(), Box<dyn std::error::Error>> {
    let mut f = fixture(r#"{"agents.claude.path":"{bin}/none","agents.codex.path":"","agents.antigravity.path":"{bin}/agy"}"#);
    script(f.bin.path(), "agy", "touch \"$0.ran\"\n");
    for (params, reason) in [
        (serde_json::json!({"provider": "other"}), "Unknown agent provider."),
        (serde_json::json!({"provider": "custom"}), "agents.customCommand"),
        (serde_json::json!({"provider": "claude"}), "Install Claude Code"),
        (serde_json::json!({"provider": "codex"}), "agents.codex.path is empty."),
        (serde_json::json!({"provider": "claude", "accountId": "../other"}), "Invalid account ID."),
        (serde_json::json!({"provider": "codex", "accountId": ACCOUNT_A}), "account directory is missing"),
        (serde_json::json!({"provider": "antigravity", "accountId": ACCOUNT_A}), "Accounts are only supported"),
        // What an older window sends.
        (serde_json::json!({}), "missing field `provider`"),
    ] {
        let replies = ask(&mut f, 3, "agents/models", params.clone())?;
        let message = replies[0]["error"]["message"].as_str().ok_or("not refused")?;
        assert!(message.contains(reason), "{params}: {message}");
    }
    assert!(!f.bin.path().join("agy.ran").exists());
    Ok(())
}
