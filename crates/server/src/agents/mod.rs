//! The AGENTS view runs independent chats or a group of read-only workers
//! and turns their output into `agents/event` notifications.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::Sender;

use vstui_core::document::Document;
use vstui_protocol::{AgentApproval, AgentEvent, AgentOptions, AgentResume, AgentSession, AgentsEventParams, AgentsSendParams, AgentsSendResult};

use crate::Event;
use crate::settings::AgentSettings;
use process::{Format, Handle, Launch};

mod antigravity;
mod claude;
mod codex;
mod images;
mod models;
mod opencode;
mod options;
mod process;
mod rollout;
mod subagents;
mod usage;

pub(crate) use models::models;
pub(crate) use process::{child_command, find_program};
#[cfg(unix)]
pub use process::{NEW_SESSION_FLAG, exec_in_new_session};
// The fakes are `sh` scripts.
#[cfg(all(test, unix))]
mod tests;

fn codex_home(account: Option<&Path>) -> Option<PathBuf> {
    account
        .map(Path::to_path_buf)
        .or_else(|| {
            std::env::var_os("CODEX_HOME")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
        })
        .or_else(|| {
            let home = std::env::var_os("HOME").filter(|v| !v.is_empty());
            #[cfg(windows)]
            let home = home.or_else(|| std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()));
            home.map(|v| PathBuf::from(v).join(".codex"))
        })
}

/// Output of a turn's agent, for the main loop.
#[derive(Debug)]
pub struct Output {
    pub turn: u32,
    pub parsed: Parsed,
}

/// One regular turn per chat, up to the number of panes a layout can show.
pub const MAX_CONCURRENT_CHATS: u32 = 8;

pub struct Agents {
    next_turn: u32,
    /// Window-local chat number to (provider profile, CLI session id).
    sessions: BTreeMap<u32, (Profile, String)>,
    /// Indexed by turn so delayed output or cancellation cannot affect a replacement.
    running: BTreeMap<u32, Running>,
    workers: BTreeMap<u32, Handle>,
    /// The server binary, which starts agents in a new session; see
    /// `process::exec_in_new_session`.
    pub launcher: Option<PathBuf>,
}

#[derive(Clone, PartialEq, Eq)]
struct Profile {
    provider: String,
    home: Option<PathBuf>,
    account_id: Option<String>,
    policy: String,
}

impl Profile {
    fn new(settings: &AgentSettings, account_id: Option<String>, home: Option<PathBuf>, approval: Option<AgentApproval>) -> Self {
        // Never resume a session created under a different approval policy.
        let policy = match approval {
            Some(AgentApproval::Plan) => "plan".into(),
            Some(AgentApproval::Ask) => "ask".into(),
            Some(AgentApproval::Auto) => "auto".into(),
            Some(AgentApproval::Full) => "full".into(),
            None if settings.provider == "codex" => format!("sandbox-{}", settings.codex_sandbox),
            None if settings.provider == "claude" => format!("mode-{}", settings.permission_mode),
            None => "default".into(),
        };
        Self { provider: settings.provider.clone(), home, account_id, policy }
    }

    fn can_resume(&self, resume: &AgentResume) -> Result<bool, String> {
        let saved = &resume.session;
        if saved.provider != self.provider || saved.account_id != self.account_id {
            return Err("The saved session belongs to a different provider or account.".into());
        }
        if resume.fallback.chars().count() > 12_000 {
            return Err("The restored conversation is too long.".into());
        }
        Ok(saved.policy == self.policy && options::valid_id(&saved.id) && self.provider != "custom")
    }

    fn session(&self, id: String) -> AgentSession {
        AgentSession { id, provider: self.provider.clone(), account_id: self.account_id.clone(), policy: self.policy.clone() }
    }
}

/// Retained only until a reopened CLI accepts the turn or rejects the session.
struct Fallback {
    launch: Launch,
    root: PathBuf,
    tx: Sender<Event>,
    prompt: String,
    images: Vec<String>,
    rejected: bool,
}

struct Running {
    chat: u32,
    profile: Profile,
    handle: Handle,
    fallback: Option<Fallback>,
    images: Vec<tempfile::NamedTempFile>,
}

impl Default for Agents {
    fn default() -> Self {
        Self { next_turn: 1, sessions: BTreeMap::new(), running: BTreeMap::new(), workers: BTreeMap::new(), launcher: None }
    }
}

impl Agents {
    /// Starts a turn: runs the agent with `prompt`, the active file's
    /// context before it. Worker groups run apart from regular chats.
    pub fn send(
        &mut self,
        root: &Path,
        mut settings: AgentSettings,
        config_dir: Option<&Path>,
        params: AgentsSendParams,
        file: Option<&ActiveFile>,
        tx: Sender<Event>,
    ) -> Result<AgentsSendResult, String> {
        let options = params.options.unwrap_or_default();
        let worker = options.worker == Some(true);
        let chat = params.chat_id.unwrap_or_default();
        let busy = if worker {
            !self.running.is_empty()
        } else {
            !self.workers.is_empty() || self.running.values().any(|run| run.chat == chat)
        };
        if busy {
            return Err("The agent is still working. Stop it first with Escape or Agents: Stop.".into());
        }
        if self.running.len() >= MAX_CONCURRENT_CHATS as usize {
            return Err(format!("Up to {MAX_CONCURRENT_CHATS} chats can run at once."));
        }
        if worker {
            if self.workers.len() >= 4 {
                return Err("Up to four workers can run at once.".into());
            }
            if !matches!(params.provider.as_deref(), Some("codex" | "claude"))
                || options.approval.is_some() || params.images.is_some() || params.chat_id.is_some() || params.buffer_id.is_some() || params.resume.is_some()
            {
                return Err("Workers require an isolated Codex or Claude session without attachments or approval overrides.".into());
            }
            settings.codex_sandbox = "read-only".into();
            settings.permission_mode = "plan".into();
        }
        if options.approval.is_some() && params.provider.is_none() {
            return Err("Approval requires an explicit provider.".into());
        }
        if params.provider.is_none() && settings.provider == "opencode" {
            return Err("Select OpenCode explicitly and confirm this turn.".into());
        }
        if let Some(provider) = params.provider {
            if !matches!(provider.as_str(), "claude" | "codex" | "antigravity" | "opencode" | "custom") {
                return Err("Unknown agent provider.".into());
            }
            settings.provider = provider;
        }
        options::validate(&settings.provider, &options)?;
        let home = params.account_id.as_deref().map(|id| account_home(config_dir, &settings.provider, id)).transpose()?;
        let profile = Profile::new(&settings, params.account_id, home, options.approval);
        let mut session = self.sessions.get(&chat).filter(|(previous, _)| !worker && previous == &profile)
            .map(|(_, id)| id.as_str());
        let mut context = "";
        let mut retry = None;
        if let Some(resume) = &params.resume {
            if profile.can_resume(resume)? {
                session = Some(&resume.session.id);
                retry = Some(&resume.fallback);
            } else {
                session = None;
                context = &resume.fallback;
            }
        }
        let turn = self.next_turn;
        self.next_turn += 1;
        let planning = options.approval == Some(AgentApproval::Plan);
        match launch(&settings, session, &options) {
            Ok(mut command) => {
                let images = params.images.unwrap_or_default();
                let fallback = if let Some(context) = retry {
                    Some(Fallback {
                        launch: launch(&settings, None, &options)?, root: root.to_owned(), tx: tx.clone(),
                        prompt: turn_prompt(file, planning, context, params.prompt.clone()), images: images.clone(), rejected: false,
                    })
                } else {
                    None
                };
                let text = turn_prompt(file, planning, context, params.prompt);
                let (text, files) = images::attach(&mut command, text, images)?;
                if let Some(handle) = process::start(command, root, text, turn, tx, self.launcher.as_deref(), profile.home.as_deref()) {
                    if worker {
                        self.workers.insert(turn, handle);
                    } else {
                        if session.is_none() {
                            self.sessions.remove(&chat);
                        } else if let Some(resume) = params.resume {
                            self.remember(chat, profile.clone(), resume.session.id);
                        }
                        self.running.insert(turn, Running { chat, profile, handle, fallback, images: files });
                    }
                }
            }
            Err(message) => send_failure(&tx, turn, message),
        }
        Ok(AgentsSendResult { turn, context: file.map(ActiveFile::label) })
    }

    /// Stops the requested process group. A new turn can start at once.
    pub fn stop_turn(&mut self, turn: u32) {
        if let Some(run) = self.running.remove(&turn) {
            run.handle.stop();
        } else if let Some(handle) = self.workers.remove(&turn) {
            handle.stop();
        }
    }

    /// Stops every chat and worker, including during server shutdown.
    pub fn stop(&mut self) {
        for handle in std::mem::take(&mut self.workers).into_values() {
            handle.stop();
        }
        for running in std::mem::take(&mut self.running).into_values() {
            running.handle.stop();
        }
    }

    /// Stops all turns and forgets all sessions.
    pub fn new_chat(&mut self) {
        self.stop();
        self.sessions.clear();
    }

    fn remember(&mut self, chat: u32, profile: Profile, id: String) {
        self.sessions.insert(chat, (profile, id));
        // The UI numbers chats in creation order and keeps the most recent 32.
        if self.sessions.len() > 32 {
            self.sessions.pop_first();
        }
    }

    /// Keeps a session id; returns an event to send to the UI.
    pub fn output(&mut self, output: Output) -> Option<AgentsEventParams> {
        let Output { turn, parsed } = output;
        match parsed {
            Parsed::Session(id) => {
                if let Some(run) = self.running.get(&turn).filter(|_| options::valid_id(&id)) {
                    self.remember(run.chat, run.profile.clone(), id);
                }
                None
            }
            Parsed::Event(event) => {
                let mut session = None;
                if let AgentEvent::Done { ok, stopped } = event {
                    self.workers.remove(&turn);
                    if let Some(mut run) = self.running.remove(&turn) {
                        if !ok && !stopped && let Some(fallback) = run.fallback.take().filter(|f| f.rejected) {
                            self.sessions.remove(&run.chat);
                            self.restart(turn, run, fallback);
                            return None;
                        }
                        if ok && !stopped && let Some((profile, id)) = self.sessions.get(&run.chat) {
                            session = Some(profile.session(id.clone()));
                        }
                    }
                } else if let Some(run) = self.running.get_mut(&turn) && let Some(fallback) = &mut run.fallback {
                    match &event {
                        AgentEvent::Usage { .. } | AgentEvent::Quota { .. } => {}
                        AgentEvent::Error { message } if rejected_session(message) => {
                            fallback.rejected = true;
                            return None;
                        }
                        // Never replay work once a reply, tool or other error has appeared.
                        _ => run.fallback = None,
                    }
                }
                Some(AgentsEventParams { turn, event, session })
            }
        }
    }

    /// Keep the same turn for cancellation, the UI transcript and queued requests.
    fn restart(&mut self, turn: u32, mut run: Running, fallback: Fallback) {
        let Fallback { mut launch, root, tx, prompt, images, .. } = fallback;
        let (text, files) = match images::attach(&mut launch, prompt, images) {
            Ok(result) => result,
            Err(message) => return send_failure(&tx, turn, message),
        };
        if let Some(handle) = process::start(launch, &root, text, turn, tx, self.launcher.as_deref(), run.profile.home.as_deref()) {
            run.handle = handle;
            run.images = files;
            self.running.insert(turn, run);
        }
    }
}

fn send_failure(tx: &Sender<Event>, turn: u32, message: String) {
    for event in [AgentEvent::Error { message }, AgentEvent::Done { ok: false, stopped: false }] {
        let _ = tx.send(Event::Agent(Output { turn, parsed: Parsed::Event(event) }));
    }
}

fn rejected_session(message: &str) -> bool {
    let error = message.to_ascii_lowercase();
    let mentions = |terms: &[&str]| terms.iter().any(|term| error.contains(term));
    if mentions(&["authenticat", "unauthorized", "login", "sign in", "permission denied", "rate limit", "network", "timed out"]) {
        return false;
    }
    if mentions(&["failed to resume", "cannot resume", "could not resume", "unable to resume", "resume failed", "resume_target_not_found"]) {
        return true;
    }
    if mentions(&["--resume", "--session", "--conversation", "'resume'"])
        && mentions(&["unexpected argument", "unknown option", "unrecognized", "unknown command"]) {
        return true;
    }
    mentions(&["session", "thread", "conversation", "rollout"]) && mentions(&[
        "not found", "does not exist", "could not find", "cannot find", "no conversation found", "no session found",
        "no rollout found", "no thread found", "unknown session", "unknown thread", "invalid session", "invalid thread",
        "failed to load session", "expired", "deleted",
    ])
}

impl Drop for Agents {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Only an existing account created under user settings can be selected.
/// Never accept a path or follow an accounts/ or profile symlink from RPC.
fn account_home(config_dir: Option<&Path>, provider: &str, id: &str) -> Result<PathBuf, String> {
    if !matches!(provider, "codex" | "claude") {
        return Err("Accounts are only supported by Codex and Claude.".into());
    }
    let uuid_v4 = id.len() == 36
        && id.bytes().enumerate().all(|(i, byte)| match i {
            8 | 13 | 18 | 23 => byte == b'-',
            14 => byte == b'4',
            19 => matches!(byte, b'8' | b'9' | b'a' | b'b'),
            _ => matches!(byte, b'0'..=b'9' | b'a'..=b'f'),
        });
    if !uuid_v4 {
        return Err("Invalid account ID. Expected a lowercase UUID v4.".into());
    }
    let config = config_dir.ok_or("Account storage is not configured.")?;
    let accounts = config.join("accounts");
    let home = accounts.join(id);
    for path in [&accounts, &home] {
        if !path.symlink_metadata().is_ok_and(|info| private_directory(&info)) {
            return Err("The account directory is missing or unsafe.".into());
        }
    }
    Ok(home)
}

fn private_directory(info: &std::fs::Metadata) -> bool {
    if !info.is_dir() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // SAFETY: getuid takes no arguments and always returns the real user ID.
        let uid = unsafe { libc::getuid() };
        if info.uid() != uid || info.mode() & 0o077 != 0 {
            return false;
        }
    }
    true
}

fn turn_prompt(file: Option<&ActiveFile>, planning: bool, context: &str, prompt: String) -> String {
    let mut text = if context.is_empty() { prompt } else { format!("{context}{prompt}") };
    if let Some(file) = file {
        text = format!("{}\n\n{text}", file.preamble());
    }
    if planning {
        text = format!(
            "Plan mode. Inspect relevant files as needed. Do not implement changes, write files, delegate, or take external actions. \
             Respond in the user's language with a concise plan, assumptions and verification steps. \
             If a decision is needed, end with one question ending in ? followed immediately by 2 to 8 numbered choices, \
             one per line (1. ... then 2. ...). Wait for the user's decision.\n\n{text}"
        );
    }
    text
}

/// The program for the provider in the settings, or why there is none.
fn launch(settings: &AgentSettings, session: Option<&str>, choices: &AgentOptions) -> Result<Launch, String> {
    let owned = |args: &[&str]| args.iter().map(|a| a.to_string()).collect::<Vec<_>>();
    match settings.provider.as_str() {
        "codex" => {
            let path = program_path(&settings.codex_path, "agents.codex.path", "Codex")?;
            let mut args = options::codex_args(choices, session, &settings.codex_sandbox);
            if choices.worker == Some(true) {
                let stdin = args.len() - 1;
                args.splice(stdin..stdin, ["-c".into(), "approval_policy=\"never\"".into()]);
            }
            let missing = format!("{path} was not found. Install Codex, or change agents.codex.path or agents.provider.");
            Ok(Launch { program: path, args, format: Format::Codex, missing })
        }
        "antigravity" | "opencode" => {
            let (name, path, format, mut args, resume) = if settings.provider == "antigravity" {
                // An omitted agentMode can enable automatic approval in headless mode.
                let args = owned(&[
                    "--input-format", "stream-json", "--output-format", "stream-json",
                    "--disable-slash-commands", "--no-server", "--settings", r#"{"agentMode":""}"#,
                ]);
                ("Antigravity CLI", &settings.antigravity_path, Format::Antigravity, args, "--conversation")
            } else {
                let args = owned(&["run", "--format", "json", "--standalone"]);
                ("OpenCode", &settings.opencode_path, Format::OpenCode, args, "--session")
            };
            let key = format!("agents.{}.path", settings.provider);
            let program = program_path(path, &key, name)?;
            if let Some(model) = &choices.model {
                args.extend(["--model".into(), model.clone()]);
            }
            if let Some(id) = session {
                args.extend([resume.to_owned(), id.to_owned()]);
            }
            let missing = format!("{program} was not found. Install {name}, or change {key} or agents.provider.");
            Ok(Launch { program, args, format, missing })
        }
        "custom" => {
            let (program, args) =
                settings.custom_command.split_first().ok_or("agents.customCommand is empty. Set it to a program and its arguments.")?;
            let missing = format!("{program} was not found. Change agents.customCommand.");
            Ok(Launch { program: program.clone(), args: args.to_vec(), format: Format::Plain, missing })
        }
        "claude" => {
            let mut args = owned(&["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"]);
            options::claude_args(&mut args, choices, &settings.permission_mode);
            if let Some(id) = session {
                args.extend(["--resume".to_string(), id.to_string()]);
            }
            if choices.worker == Some(true) || choices.approval == Some(AgentApproval::Plan) {
                args.extend(["--strict-mcp-config".into(), "--tools".into(), "Read,Glob,Grep".into()]);
            }
            let path = program_path(&settings.claude_path, "agents.claude.path", "Claude Code")?;
            let missing = format!("{path} was not found. Install Claude Code, or change agents.claude.path or agents.provider.");
            Ok(Launch { program: path, args, format: Format::Claude, missing })
        }
        _ => Err("Unknown agent provider.".into()),
    }
}

/// The program a path setting names; an error naming the setting when it
/// is empty.
fn program_path(path: &str, key: &str, name: &str) -> Result<String, String> {
    match path.trim() {
        "" => Err(format!("{key} is empty. Set it to the {name} program.")),
        _ => Ok(path.to_string()),
    }
}

/// The editor's active file, told to the agent before the prompt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActiveFile {
    /// Relative to the workspace when inside it.
    pub path: String,
    /// 1-based line of the cursor.
    pub line: usize,
    /// The selected text and its first and last 1-based lines.
    pub selection: Option<(String, usize, usize)>,
}

impl ActiveFile {
    /// The file, cursor and primary selection of `doc`.
    pub fn of(root: &Path, doc: &Document) -> Self {
        let buffer = doc.buffer();
        let text = buffer.text();
        let primary = buffer.primary();
        let line_of = |pos: usize| text.char_to_line(pos) + 1;
        let selection = (!primary.is_empty()).then(|| {
            let (start, end) = (primary.start(), primary.end());
            // A selection that ends at the start of a line does not take it.
            let last = line_of(end.saturating_sub(1).max(start));
            (text.slice(start..end).to_string(), line_of(start), last)
        });
        let path = shown_path(root, &doc.path().to_string_lossy());
        Self { path, line: line_of(primary.head), selection }
    }

    /// `src/main.rs:12`, and ` (selection)` when text is selected.
    pub fn label(&self) -> String {
        let selected = if self.selection.is_some() { " (selection)" } else { "" };
        format!("{}:{}{selected}", self.path, self.line)
    }

    /// The lines that go before the prompt.
    fn preamble(&self) -> String {
        let mut out = format!("The active file in the editor is {}, with the cursor on line {}.", self.path, self.line);
        if let Some((text, first, last)) = &self.selection {
            let lines = if first == last { format!("line {first}") } else { format!("lines {first} to {last}") };
            let fence = "`".repeat(longest_backtick_run(text).max(2) + 1);
            let newline = if text.ends_with('\n') { "" } else { "\n" };
            out.push_str(&format!("\nThe selected text, on {lines}:\n{fence}\n{text}{newline}{fence}"));
        }
        out
    }
}

fn longest_backtick_run(text: &str) -> usize {
    text.split(|c| c != '`').map(str::len).max().unwrap_or(0)
}

/// What one line of an agent's output gives.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Parsed {
    /// The id that continues the conversation in the next turn.
    Session(String),
    Event(AgentEvent),
}

/// Starts a new paragraph when a message follows text with no tool line
/// between them, so two messages do not run together.
#[derive(Debug, Default)]
struct Paragraphs {
    /// Text was shown since the last tool line.
    after_text: bool,
    /// A new message started and has shown no text yet.
    fresh: bool,
}

impl Paragraphs {
    fn new_message(&mut self) {
        self.fresh = true;
    }

    fn tool(&mut self) {
        self.after_text = false;
    }

    /// The event for `text`, with a paragraph break when it starts a new
    /// message after text. Empty text gives nothing.
    fn add(&mut self, text: &str) -> Option<Parsed> {
        if text.is_empty() {
            return None;
        }
        let text = if self.fresh && self.after_text { format!("\n\n{text}") } else { text.to_string() };
        self.fresh = false;
        self.after_text = true;
        Some(Parsed::Event(AgentEvent::Text { text }))
    }
}

/// `path` relative to the workspace when it is inside it.
fn shown_path(root: &Path, path: &str) -> String {
    match Path::new(path).strip_prefix(root) {
        Ok(rel) if !rel.as_os_str().is_empty() => rel.to_string_lossy().into_owned(),
        _ => path.to_string(),
    }
}
