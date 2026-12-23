//! The models a provider's CLI offers. Only the CLI knows what its release,
//! login and configuration allow, so no list is kept here and no cache file
//! is read. A query never sends a prompt.

use std::collections::HashSet;
use std::io::{self, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ExitStatus, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::Value;
use vstui_protocol::{AgentEffort, AgentModel, AgentModels, AgentOptions};

use super::options::{claude_effort, claude_fast, effort_name, valid_id, valid_model};
use super::process::{Format, Launch, child_command, find_program, read_lines, select_account};
use crate::language::{kill_group, kill_group_only};
use crate::settings::AgentSettings;

/// How long a CLI gets for its answer. Some start slowly on a remote host.
const LIMIT: Duration = Duration::from_secs(15);
/// How long a CLI gets to end by itself after its answer.
const GRACE: Duration = Duration::from_millis(500);
const MAX_OUTPUT: u64 = 8 * 1024 * 1024;
const MAX_MODELS: usize = 256;

/// What an SDK client sends first. The reply lists the models. No message
/// follows, so the CLI ends without a turn.
const INITIALIZE: &str = concat!(r#"{"type":"control_request","request_id":"models","request":{"subtype":"initialize"}}"#, "\n");

/// The levels a CLI can list, in menu order. Claude Code never lists its
/// Ultracode: the picker offers it where xhigh is.
const EFFORTS: [AgentEffort; 7] = [
    AgentEffort::Low,
    AgentEffort::Medium,
    AgentEffort::High,
    AgentEffort::Xhigh,
    AgentEffort::Max,
    AgentEffort::Ultra,
    AgentEffort::Persistent,
];

/// A question to one CLI. It holds all it needs, so a thread can ask it.
pub struct Query {
    format: Format,
    program: PathBuf,
    /// Not the workspace: opening the picker must not run or read the
    /// configuration of a project.
    folder: PathBuf,
    account: Option<PathBuf>,
    launcher: Option<PathBuf>,
}

impl Query {
    /// Asks the program that runs the chats of `settings.provider`. The
    /// picker does not ask for trust, and the server works in the open
    /// folder: a relative path could name a program of that folder.
    pub(super) fn new(
        settings: &AgentSettings,
        account: Option<PathBuf>,
        home: Option<&Path>,
        launcher: Option<PathBuf>,
    ) -> Result<Self, String> {
        let Launch { program, format, missing, .. } = super::launch(settings, None, &AgentOptions::default())?;
        if matches!(format, Format::Plain) {
            return Err("The custom provider does not support model options.".into());
        }
        let path = Path::new(&program);
        if !path.is_absolute() && path.components().count() > 1 {
            return Err(format!("agents.{}.path must be an absolute path to list the models.", settings.provider));
        }
        let program = installed(&program).ok_or(missing)?;
        let folder = home.filter(|home| home.is_dir()).map_or_else(std::env::temp_dir, Path::to_path_buf);
        Ok(Self { format, program, folder, account, launcher })
    }

    /// Asks the CLI. One that cannot list its models still tells its version.
    pub fn run(&self) -> AgentModels {
        self.run_until(Instant::now() + LIMIT)
    }

    fn run_until(&self, deadline: Instant) -> AgentModels {
        thread::scope(|scope| {
            let release = scope.spawn(|| version(&self.output(&["--version"], deadline)?));
            let models = self.models(deadline);
            AgentModels { version: release.join().ok().flatten(), models }
        })
    }

    fn models(&self, deadline: Instant) -> Vec<AgentModel> {
        let output = |args: &[&str]| self.output(args, deadline).unwrap_or_default();
        let rows: Vec<_> = match self.format {
            Format::Claude => list(&self.initialize(deadline).unwrap_or_default()).iter().filter_map(claude_model).collect(),
            Format::Codex => {
                let reply: Value = serde_json::from_str(&output(&["debug", "models"])).unwrap_or_default();
                list(&reply["models"]).iter().filter_map(codex_model).collect()
            }
            Format::Antigravity => output(&["models"]).lines().filter_map(antigravity_model).collect(),
            Format::OpenCode => output(&["models", "--standalone"]).lines().filter_map(opencode_model).collect(),
            Format::Plain => Vec::new(),
        };
        let mut seen = HashSet::new();
        rows.into_iter().filter(|row| seen.insert(row.id.clone())).take(MAX_MODELS).collect()
    }

    /// The models in Claude's reply to `INITIALIZE`.
    fn initialize(&self, deadline: Instant) -> Option<Value> {
        let base = [
            "--print", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
            "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence",
        ];
        // A release that does not know --safe-mode ends without a reply.
        [&["--safe-mode"][..], &[]].into_iter().find_map(|extra| {
            let mut run = self.start(&[&base[..], extra].concat(), INITIALIZE, deadline).ok()?;
            let reply = run.find_map(|line| initialized(&line));
            // It may still write its own files. Its input is closed, so it ends soon.
            run.ended(deadline.min(Instant::now() + GRACE));
            reply
        })
    }

    /// All the CLI writes, if it ends well in time.
    fn output(&self, args: &[&str], deadline: Instant) -> Option<String> {
        let mut run = self.start(args, "", deadline).ok()?;
        let lines: Vec<_> = run.by_ref().collect();
        run.ended(deadline)?.success().then(|| lines.join("\n"))
    }

    /// Starts the CLI with `input` as its whole input.
    fn start(&self, args: &[&str], input: &str, deadline: Instant) -> io::Result<Run> {
        if Instant::now() >= deadline {
            return Err(io::ErrorKind::TimedOut.into());
        }
        let mut command = child_command(&self.program, self.launcher.as_deref());
        if let Some(account) = &self.account {
            select_account(&mut command, &self.format, account);
        }
        // Opening a menu must not update the CLI.
        match self.format {
            Format::Claude => {
                command.env("DISABLE_AUTOUPDATER", "1").env("DISABLE_TELEMETRY", "1");
            }
            Format::Antigravity => {
                command.env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
            }
            // A value the user set can add models, so it stays.
            Format::OpenCode if std::env::var_os("OPENCODE_CONFIG_CONTENT").is_none() => {
                command.env("OPENCODE_CONFIG_CONTENT", r#"{"update":"disable"}"#);
            }
            Format::OpenCode | Format::Codex | Format::Plain => {}
        }
        command.args(args).env("NO_COLOR", "1").current_dir(&self.folder);
        let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
        let (stdin, stdout) = (child.stdin.take(), child.stdout.take());
        let (tx, lines) = mpsc::channel();
        let run = Run { child, lines, deadline };
        if let Some(stdout) = stdout {
            thread::spawn(move || {
                let mut reader = BufReader::new(stdout.take(MAX_OUTPUT));
                read_lines(&mut reader, MAX_OUTPUT as usize, |line| {
                    let _ = tx.send(line.to_owned());
                });
            });
        }
        if let Some(mut stdin) = stdin {
            // Shorter than a pipe holds, so it does not wait. A CLI that
            // ended without reading it gives no answer.
            let _ = stdin.write_all(input.as_bytes());
        }
        Ok(run)
    }
}

/// The program with this absolute path, or with this name in an absolute
/// folder on PATH.
fn installed(program: &str) -> Option<PathBuf> {
    if Path::new(program).is_absolute() {
        return find_program(program);
    }
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).filter(|dir| dir.is_absolute()).find_map(|dir| find_program(dir.join(program).to_str()?))
}

/// A running CLI, line by line. It is stopped with its children when
/// dropped.
struct Run {
    child: Child,
    lines: Receiver<String>,
    deadline: Instant,
}

impl Iterator for Run {
    type Item = String;

    fn next(&mut self) -> Option<String> {
        self.lines.recv_timeout(self.deadline.saturating_duration_since(Instant::now())).ok()
    }
}

impl Run {
    /// How the CLI ended, if it does so before `until`.
    fn ended(&mut self, until: Instant) -> Option<ExitStatus> {
        loop {
            match self.child.try_wait() {
                Ok(Some(status)) => return Some(status),
                Ok(None) if Instant::now() < until => thread::sleep(Duration::from_millis(10)),
                Ok(None) | Err(_) => return None,
            }
        }
    }
}

impl Drop for Run {
    fn drop(&mut self) {
        let pid = self.child.id();
        if let Ok(None) = self.child.try_wait() {
            kill_group(pid);
            let _ = self.child.wait();
        } else {
            // A child that the CLI left can keep its output open, and with
            // it the thread that reads it.
            kill_group_only(pid);
        }
    }
}

/// `2.1.354` of `2.1.354 (Claude Code)`, `codex-cli 1.2.3` or `opencode v2.4.5`.
fn version(output: &str) -> Option<String> {
    let text = output.trim();
    let text = text.strip_suffix(" (Claude Code)").unwrap_or(text);
    let text = ["codex-cli ", "opencode "].iter().find_map(|name| text.strip_prefix(name)).unwrap_or(text);
    let text = text.strip_prefix('v').unwrap_or(text);
    let number = |part: &str| (1..=6).contains(&part.len()) && part.bytes().all(|byte| byte.is_ascii_digit());
    (text.split('.').count() == 3 && text.split('.').all(number)).then(|| text.to_owned())
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

/// The levels a CLI lists by name or as `{"effort": name}`, in menu order.
fn efforts(levels: &Value) -> Vec<AgentEffort> {
    let listed = |name: &str| list(levels).iter().any(|item| item == name || item["effort"] == name);
    EFFORTS.into_iter().filter(|&level| listed(effort_name(level))).collect()
}

/// The level `name` stands for, when it is one of `efforts`.
fn level(name: &Value, efforts: &[AgentEffort]) -> Option<AgentEffort> {
    efforts.iter().copied().find(|&level| name == effort_name(level))
}

/// A model without options.
fn model(id: &str) -> AgentModel {
    AgentModel { id: id.into(), resolved: None, name: None, efforts: Some(Vec::new()), default_effort: None, fast: false, context_window: None }
}

/// The models in the reply to `INITIALIZE`: `None` for any other line,
/// `Null` when the CLI refused.
fn initialized(line: &str) -> Option<Value> {
    let mut event: Value = serde_json::from_str(line).ok()?;
    if event["type"] != "control_response" || event["response"]["request_id"] != "models" {
        return None;
    }
    Some(event.pointer_mut("/response/response/models").map(Value::take).unwrap_or_default())
}

fn claude_model(entry: &Value) -> Option<AgentModel> {
    let text = |key: &str| entry[key].as_str().filter(|id| valid_model("claude", id));
    let value = text("value")?;
    let resolved = text("resolvedModel").filter(|&id| id != value && id != "default");
    let levels = match (&entry["supportsEffort"], &entry["supportedEffortLevels"]) {
        (Value::Bool(false), _) => Some(Vec::new()),
        (_, levels @ Value::Array(_)) => Some(efforts(levels)),
        (Value::Bool(true), _) => Some(EFFORTS.to_vec()),
        _ => None,
    };
    let efforts = levels.map(|mut levels| {
        levels.retain(|&level| claude_effort(resolved.or(Some(value)), level));
        levels
    });
    Some(AgentModel {
        // Not a model: the CLI picks one when it gets no --model.
        id: if value == "default" { String::new() } else { value.into() },
        resolved: resolved.map(str::to_owned),
        name: None,
        default_effort: level(&entry["defaultEffort"], efforts.as_deref().unwrap_or_default()),
        efforts,
        fast: claude_fast(value) && entry["supportsFastMode"] == true,
        context_window: None,
    })
}

fn codex_model(entry: &Value) -> Option<AgentModel> {
    let id = entry["slug"].as_str().filter(|id| valid_id(id))?;
    if entry["visibility"] != "list" {
        return None;
    }
    let efforts = efforts(&entry["supported_reasoning_levels"]);
    let mut tiers = ["service_tiers", "additional_speed_tiers"].into_iter().flat_map(|key| list(&entry[key]));
    Some(AgentModel {
        default_effort: level(&entry["default_reasoning_level"], &efforts),
        efforts: Some(efforts),
        fast: tiers.any(|tier| matches!(tier.as_str().or_else(|| tier["id"].as_str()), Some("fast" | "priority"))),
        context_window: entry["context_window"].as_u64().and_then(|size| u32::try_from(size).ok()).filter(|&size| size > 0),
        ..model(id)
    })
}

/// `slug<Tab>Display Name`. A line without a name is not a model.
fn antigravity_model(line: &str) -> Option<AgentModel> {
    let mut columns = line.split('\t').take_while(|text| valid_model("antigravity", text));
    let (id, name) = (columns.next()?, columns.next()?);
    Some(AgentModel { name: Some(name.into()), ..model(id) })
}

/// `provider/model`.
fn opencode_model(line: &str) -> Option<AgentModel> {
    let id = line.split('\t').next()?;
    valid_model("opencode", id).then(|| model(id))
}

// The fakes are `sh` scripts.
#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::agents::tests::script;
    use serde_json::json;
    use tempfile::TempDir;

    type Outcome = Result<(), Box<dyn std::error::Error>>;

    /// A query to a script that answers `--version` with `release` and runs
    /// `body` for anything else, in a folder where it can leave notes.
    fn query(format: Format, release: &str, body: &str) -> io::Result<(TempDir, Query)> {
        let dir = tempfile::tempdir()?;
        let folder = dir.path().to_path_buf();
        let program = script(&folder, "cli", &format!("if [ \"$1\" = --version ]; then echo '{release}'; exit; fi\n{body}"));
        Ok((dir, Query { format, program, folder, account: None, launcher: None }))
    }

    /// Prints `line` as it is.
    fn print(line: &Value) -> String {
        format!("cat <<'JSON'\n{line}\nJSON\n")
    }

    fn rows(query: &Query) -> serde_json::Result<Value> {
        serde_json::to_value(query.run().models)
    }

    fn reply(models: Value) -> Value {
        json!({"type": "control_response", "response": {"subtype": "success", "request_id": "models", "response": {
            "models": models, "account": {"email": "private"}, "commands": ["private"]}}})
    }

    #[test]
    fn claude_lists_its_models_without_a_turn_and_keeps_the_rest_private() -> Outcome {
        let other = json!({"type": "control_response", "response": {"request_id": "other", "response": {"models": [{"value": "wrong"}]}}});
        let models = reply(json!([
            {"value": "default", "resolvedModel": "claude-opus-5-6", "displayName": "private", "supportsEffort": true},
            {"value": "opus", "resolvedModel": "claude-opus-5-6", "supportsEffort": true,
             "supportedEffortLevels": ["max", "low", "ultra", "new"], "defaultEffort": "low", "supportsFastMode": true},
            {"value": "opus[1m]", "resolvedModel": "claude-opus-5-6[1m]", "supportsFastMode": true},
            {"value": "claude-opus-4-6", "resolvedModel": "claude-opus-4-6", "supportsEffort": true, "defaultEffort": "xhigh"},
            {"value": "haiku", "resolvedModel": 5, "supportsEffort": false, "supportsFastMode": true},
            {"value": "opus", "resolvedModel": "claude-second"},
            {"value": "--bad"}, {"value": 7}, "text", null
        ]));
        // This CLI does not end by itself. The answer must not wait for it.
        let body = format!("cat > input\nprintf '%s\\n' \"$@\" > args\necho noise\n{}{}sleep 60\n", print(&other), print(&models));
        let (dir, query) = query(Format::Claude, "2.1.354 (Claude Code)", &body)?;
        let start = Instant::now();
        let answer = query.run();
        assert!(start.elapsed() < Duration::from_secs(10), "waited for the CLI to end");
        assert_eq!(answer.version.as_deref(), Some("2.1.354"));
        assert_eq!(
            serde_json::to_value(answer.models)?,
            json!([
                {"id": "", "resolved": "claude-opus-5-6", "efforts": ["low", "medium", "high", "xhigh", "max"], "fast": false},
                {"id": "opus", "resolved": "claude-opus-5-6", "efforts": ["low", "max"], "defaultEffort": "low", "fast": true},
                {"id": "opus[1m]", "resolved": "claude-opus-5-6[1m]", "fast": true},
                {"id": "claude-opus-4-6", "efforts": ["low", "medium", "high", "max"], "fast": false},
                {"id": "haiku", "efforts": [], "fast": false}
            ])
        );
        let input = std::fs::read_to_string(dir.path().join("input"))?;
        let request: Value = serde_json::from_str(&input)?;
        assert_eq!(request["request"], json!({"subtype": "initialize"}));
        let args = std::fs::read_to_string(dir.path().join("args"))?;
        for flag in ["--print", "--safe-mode", "--strict-mcp-config", "--no-session-persistence"] {
            assert!(args.lines().any(|arg| arg == flag), "{flag} is missing");
        }
        Ok(())
    }

    #[test]
    fn an_older_claude_is_asked_again_without_safe_mode() -> Outcome {
        let body = format!(
            "for arg in \"$@\"; do [ \"$arg\" = --safe-mode ] && exit 1; done\ncat >/dev/null\n{}",
            print(&reply(json!([{"value": "sonnet"}])))
        );
        let (_dir, query) = query(Format::Claude, "2.1.100 (Claude Code)", &body)?;
        assert_eq!(rows(&query)?, json!([{"id": "sonnet", "fast": false}]));
        Ok(())
    }

    #[test]
    fn a_refused_or_malformed_claude_reply_lists_nothing() -> Outcome {
        for line in [
            json!({"type": "control_response", "response": {"subtype": "error", "request_id": "models", "error": "no"}}),
            json!({"type": "control_response", "response": {"request_id": "models", "response": "text"}}),
            reply(json!("text")),
        ] {
            let (_dir, query) = query(Format::Claude, "2.1.354 (Claude Code)", &format!("echo asked >> asked\n{}", print(&line)))?;
            let answer = query.run();
            assert_eq!(answer, AgentModels { version: Some("2.1.354".into()), models: Vec::new() }, "{line}");
            assert_eq!(std::fs::read_to_string(query.folder.join("asked"))?, "asked\n");
        }
        Ok(())
    }

    #[test]
    fn codex_lists_only_public_picker_metadata() -> Outcome {
        let models = json!({"models": [
            {"slug": "hidden", "visibility": "hide"},
            {"slug": "--bad", "visibility": "list"},
            {"slug": "host-alpha", "visibility": "list", "base_instructions": "private",
             "supported_reasoning_levels": ["high", {"effort": "low"}, "new"], "default_reasoning_level": "high",
             "context_window": 128000, "additional_speed_tiers": [{"id": "priority"}]},
            {"slug": "host-alpha", "visibility": "list"},
            {"slug": "host-beta", "visibility": "list", "default_reasoning_level": "high", "context_window": -1}
        ]});
        let body = format!("[ \"$*\" = 'debug models' ] || exit 1\n{}", print(&models));
        let (_dir, query) = query(Format::Codex, "codex-cli 0.150.1", &body)?;
        assert_eq!(
            serde_json::to_value(query.run())?,
            json!({"version": "0.150.1", "models": [
                {"id": "host-alpha", "efforts": ["low", "high"], "defaultEffort": "high", "fast": true, "contextWindow": 128000},
                {"id": "host-beta", "efforts": [], "fast": false}
            ]})
        );
        Ok(())
    }

    #[test]
    fn antigravity_and_opencode_list_one_model_per_line() -> Outcome {
        let body = "[ \"$*\" = models ] || exit 1\n\
                    printf 'Models:\\ngemini-3-pro\\tGemini 3 Pro (High)\\tnew\\n--bad\\tBad\\nplain\\ngemini-3-pro\\tAgain\\n'\n";
        let (_dir, agy) = query(Format::Antigravity, "1.4.2", body)?;
        assert_eq!(
            serde_json::to_value(agy.run())?,
            json!({"version": "1.4.2", "models": [{"id": "gemini-3-pro", "name": "Gemini 3 Pro (High)", "efforts": [], "fast": false}]})
        );
        let body = "[ \"$*\" = 'models --standalone' ] || exit 1\n\
                    printf 'zen/big-pickle\\nno-provider\\nlocal/a/b#high\\n%s/x\\n' \"$NO_COLOR\"\n";
        let (_dir, opencode) = query(Format::OpenCode, "opencode v2.4.5", body)?;
        let ids: Vec<_> = opencode.run().models.into_iter().map(|row| row.id).collect();
        assert_eq!(ids, ["zen/big-pickle", "local/a/b#high", "1/x"]);
        Ok(())
    }

    #[test]
    fn a_selected_account_answers_for_itself() -> Outcome {
        let body = "printf '{\"models\":[{\"slug\":\"%s\",\"visibility\":\"list\"}]}' \"$(basename \"$CODEX_HOME\")\"\n";
        let (dir, mut query) = query(Format::Codex, "codex-cli 0.150.1", body)?;
        query.account = Some(dir.path().join("second"));
        assert_eq!(rows(&query)?, json!([{"id": "second", "efforts": [], "fast": false}]));
        Ok(())
    }

    #[test]
    fn a_cli_that_fails_lists_nothing_but_keeps_its_version() -> Outcome {
        let body = "printf '{\"models\":[{\"slug\":\"partial\",\"visibility\":\"list\"}]}'\nexit 1\n";
        let (_dir, query) = query(Format::Codex, "codex-cli 0.150.1", body)?;
        assert_eq!(query.run(), AgentModels { version: Some("0.150.1".into()), models: Vec::new() });
        Ok(())
    }

    fn hang(format: Format) -> Outcome {
        let (dir, query) = query(format, "2.4.5", "sleep 60 &\necho $! > child\nwait\n")?;
        // Long enough for the script to start on a busy machine.
        let answer = query.run_until(Instant::now() + Duration::from_secs(2));
        assert_eq!(answer.models, Vec::new());
        child_is_stopped(dir.path())
    }

    /// Waits until the process whose id a script wrote to `child` is gone.
    fn child_is_stopped(folder: &Path) -> Outcome {
        let pid: libc::pid_t = std::fs::read_to_string(folder.join("child"))?.trim().parse()?;
        let deadline = Instant::now() + Duration::from_secs(10);
        // SAFETY: signal 0 only checks whether the process exists.
        while unsafe { libc::kill(pid, 0) } == 0 {
            assert!(Instant::now() < deadline, "a child of the CLI is still running");
            thread::sleep(Duration::from_millis(10));
        }
        Ok(())
    }

    #[test]
    fn a_list_that_hangs_is_stopped_with_its_children() -> Outcome {
        hang(Format::OpenCode)
    }

    #[test]
    fn a_claude_that_hangs_is_stopped_with_its_children() -> Outcome {
        hang(Format::Claude)
    }

    #[test]
    fn what_a_cli_leaves_running_is_stopped() -> Outcome {
        // The helper keeps the output open after the CLI ended.
        let (dir, query) = query(Format::OpenCode, "2.4.5", "sleep 60 &\necho $! > child\necho zen/big-pickle\n")?;
        let answer = query.run_until(Instant::now() + Duration::from_secs(2));
        assert_eq!(answer.models, [model("zen/big-pickle")]);
        child_is_stopped(dir.path())
    }

    #[test]
    fn versions_are_read_from_the_known_forms_only() {
        for (output, expected) in [
            ("2.1.354 (Claude Code)\n", Some("2.1.354")),
            ("codex-cli 0.150.1", Some("0.150.1")),
            ("opencode v2.4.5", Some("2.4.5")),
            ("1.4.2", Some("1.4.2")),
            ("1.4", None),
            ("1.4.2-beta", None),
            ("1.4.2\nnotice", None),
            ("other 1.4.2", None),
            ("1..2", None),
            ("", None),
        ] {
            assert_eq!(version(output).as_deref(), expected, "{output:?}");
        }
    }
}
