//! The vstui server: owns files and buffers, answers UI requests.

use std::collections::HashMap;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{Receiver, Sender};

use serde_json::Value;
use vstui_core::document::{DiskChange, Document};
use vstui_protocol::*;

mod agents;
#[cfg(unix)]
pub mod attach;
mod calendar;
mod char_ranges;
mod command_history;
mod commands;
mod debug;
mod diff;
mod documents;
mod files;
mod fs;
mod git;
mod globs;
mod jsonc;
mod keybindings;
mod language;
mod preview;
mod remote;
mod settings;
mod snippets;
mod tasks;
mod terminal;
mod trust;
mod variables;
mod watch;
#[cfg(windows)]
mod windows;
mod workspace;
mod workspace_fs;

use files::FileIndex;
use globs::PathFilter;
use language::{Ask, Languages, Out, Processes};
#[cfg(unix)]
pub use agents::{NEW_SESSION_FLAG, exec_in_new_session};
#[cfg(unix)]
pub use terminal::{TERMINAL_FLAG, exec_in_terminal};
use settings::{Effective, Settings};
use vstui_core::search::Matcher;

/// What the main loop handles, one at a time.
#[derive(Debug)]
pub enum Event {
    /// One line of input: a JSON-RPC request.
    Request(String),
    /// Paths under the workspace changed on disk.
    FsChanged(Vec<PathBuf>),
    /// Something in the repository's git folder changed.
    GitChanged,
    /// Output of the agent's process.
    Agent(agents::Output),
    /// The answer to the request with this id, worked out on a thread.
    Answer(u64, Result<Value, RpcError>),
    /// A language server sent something, or its connection ended.
    Language(language::Incoming),
    /// A terminal's screen changed, or its program ended.
    Terminal(terminal::Output),
    /// A debug adapter sent something, or its connection ended.
    Debug(debug::Incoming),
    /// The input ended.
    Closed,
}

pub struct Server {
    root: PathBuf,
    docs: HashMap<u32, Document>,
    files: FileIndex,
    /// Where watcher events go; `None` means the folder is not watched.
    events: Option<Sender<Event>>,
    watcher: Option<watch::Watching>,
    /// The git repository the root is in.
    repo: Option<git::Repo>,
    /// The `git` command was not found the last time it ran.
    git_missing: bool,
    /// The folder of the user's `settings.json`; `None` means no user
    /// settings (tests).
    config_dir: Option<PathBuf>,
    settings: Settings,
    /// `keybindings.json` as the UI last heard of it.
    keybindings: KeybindingsState,
    /// The settings the server applied last.
    applied: Option<Effective>,
    /// What `files.exclude` hides.
    exclude: Arc<PathFilter>,
    agents: agents::Agents,
    language: Languages,
    terminals: terminal::Terminals,
    debug: debug::Debugger,
    snippets: snippets::Snippets,
    /// The id of the request being handled; a language request answers it
    /// later.
    request_id: u64,
    /// The trusted folders (Workspace Trust).
    trust: trust::Trust,
    /// The home folder, for `~` in `remote.SSH.configFile`.
    home: Option<PathBuf>,
}

/// The error `handle` returns for a request answered later: it is not
/// written as a reply.
const LATER: i32 = i32::MIN;

/// The folder of the user's settings: `$VSTUI_CONFIG_DIR`, else
/// `$XDG_CONFIG_HOME/vstui`, else `$HOME/.config/vstui`. Empty values do
/// not count.
pub fn config_dir_from(
    vstui: Option<std::ffi::OsString>,
    xdg: Option<std::ffi::OsString>,
    home: Option<std::ffi::OsString>,
) -> Option<PathBuf> {
    let set = |v: Option<std::ffi::OsString>| v.filter(|v| !v.is_empty()).map(PathBuf::from);
    set(vstui).or_else(|| set(xdg).map(|d| d.join("vstui"))).or_else(|| set(home).map(|h| h.join(".config").join("vstui")))
}

/// What the main loop does after a request.
#[derive(Debug, PartialEq, Eq)]
pub enum Flow {
    Continue,
    Exit,
}

impl Server {
    pub fn new(root: PathBuf) -> Self {
        let mut server = Self {
            files: FileIndex::new(root.clone()),
            root,
            docs: HashMap::new(),
            events: None,
            watcher: None,
            repo: None,
            git_missing: false,
            config_dir: None,
            settings: Settings::default(),
            keybindings: KeybindingsState::default(),
            applied: None,
            exclude: Arc::new(PathFilter::default()),
            agents: agents::Agents::default(),
            language: Languages::new(Box::new(Processes::default())),
            terminals: terminal::Terminals::default(),
            debug: debug::Debugger::default(),
            snippets: snippets::Snippets::default(),
            request_id: 0,
            trust: trust::Trust::default(),
            home: None,
        };
        server.reload_settings();
        server
    }

    /// Reads user settings from `dir`, which should exist so it can be
    /// watched.
    pub fn with_config_dir(mut self, dir: PathBuf) -> Self {
        self.config_dir = Some(real_path(&dir));
        self.trust = trust::Trust::load(self.config_dir.as_deref());
        self.reload_settings();
        self
    }

    /// Uses `dir` as the home folder, where `~/.ssh/config` is.
    pub fn with_home(mut self, dir: PathBuf) -> Self {
        self.home = Some(dir);
        self
    }

    /// Starts agents through `launcher`, the server binary, in a session of
    /// their own (see `agents::exec_in_new_session`).
    /// Language servers start the same way, and terminals on their
    /// pseudo-terminal.
    pub fn with_agent_launcher(mut self, launcher: PathBuf) -> Self {
        self.language.set_spawner(Box::new(Processes { launcher: Some(launcher.clone()) }));
        self.terminals.launcher = Some(launcher.clone());
        self.debug.set_spawner(Box::new(debug::Processes { launcher: Some(launcher.clone()) }));
        self.agents.launcher = Some(launcher);
        self
    }

    /// Uses vstui's default language servers (rust-analyzer, clangd, …)
    /// for languages the user settings leave out.
    pub fn with_default_language_servers(mut self, on: bool) -> Self {
        self.settings.default_language_servers = on;
        self.reload_settings();
        self
    }

    /// Starts language servers through `spawner`; what they send comes as
    /// events on `events`.
    #[cfg(test)]
    fn with_language(mut self, spawner: Box<dyn language::Spawner>, events: Sender<Event>) -> Self {
        self.language.set_spawner(spawner);
        self.language.set_events(events);
        self
    }

    /// Starts debug adapters through `spawner`; what they send comes as
    /// events on `events`.
    #[cfg(test)]
    fn with_debug(mut self, spawner: Box<dyn debug::Spawner>, events: Sender<Event>) -> Self {
        self.debug.set_spawner(spawner);
        self.debug.set_events(events);
        self
    }

    /// A server that watches its root, from `initialize` on, and sends the
    /// changes to `events`.
    pub fn with_watch(root: PathBuf, events: Sender<Event>) -> Self {
        let mut server = Self::new(root);
        server.language.set_events(events.clone());
        server.terminals.set_events(events.clone());
        server.debug.set_events(events.clone());
        server.events = Some(events);
        server
    }

    /// Handles changed paths: forgets the file list, reloads open buffers
    /// without unsaved changes, and reports buffers with unsaved changes.
    /// A buffer is checked when its file or a folder above it changed.
    pub fn fs_changed(&mut self, paths: &[PathBuf]) -> FsChangedParams {
        self.files.invalidate();
        let paths: Vec<PathBuf> = paths.iter().map(|p| real_path(p)).collect();
        // A buffer keeps the name it was opened by; git and the watcher may
        // spell the same name in another Unicode form (macOS: NFD on disk,
        // NFC from git).
        let changed: Vec<PathBuf> = paths.iter().map(|p| nfc(p)).collect();
        let mut ids: Vec<u32> = self.docs.keys().copied().collect();
        ids.sort_unstable();
        let mut buffers = Vec::new();
        let mut conflicts = Vec::new();
        for id in ids {
            let Some(doc) = self.docs.get_mut(&id) else { continue };
            let path = nfc(doc.path());
            if !changed.iter().any(|p| path.starts_with(p)) {
                continue;
            }
            match doc.check_disk() {
                DiskChange::None => {}
                DiskChange::Reloaded => buffers.push(state(id, doc)),
                DiskChange::Conflict => conflicts.push(id),
            }
        }
        FsChangedParams { paths: paths.iter().map(|p| p.display().to_string()).collect(), buffers, conflicts }
    }

    pub fn handle(&mut self, request: Request) -> (Result<Value, RpcError>, Flow) {
        let flow = if matches!(request, Request::Shutdown(_)) { Flow::Exit } else { Flow::Continue };
        let result = match request {
            Request::Initialize(p) => self.initialize(p).and_then(json),
            Request::FsList(p) => {
                let path = self.resolve(&p.path);
                let rel = real_path(&path).strip_prefix(&self.root).ok().map(Path::to_path_buf);
                fs::list(&path).map_err(|e| io_error(&path, e)).and_then(|entries| {
                    let entries = entries.into_iter().filter(|e| rel.as_ref().is_none_or(|rel| self.shown(&rel.join(&e.name)))).collect();
                    json(FsListResult { entries })
                })
            }
            Request::FilesSearch(p) => json(self.files.search(&p.query, p.limit as usize)),
            Request::WorkspaceSearch(p) => json(self.workspace_search(p)),
            Request::WorkspaceReplace(p) => self.workspace_replace(p).and_then(json),
            Request::DiffCompare(p) => self.compare(p).and_then(json),
            Request::ScmStatus(_) => json(self.scm_status()),
            Request::ScmStage(p) => json(self.scm_action(|repo| repo.stage(&p.paths).map(|_| Vec::new()))),
            Request::ScmUnstage(p) => json(self.scm_action(|repo| repo.unstage(&p.paths).map(|_| Vec::new()))),
            Request::ScmDiscard(p) => json(self.scm_action(|repo| repo.discard(&p.paths))),
            Request::ScmCommit(p) => json(self.scm_action(|repo| repo.commit(&p.message, p.all).map(|_| Vec::new()))),
            Request::ScmInit(_) => json(self.scm_init()),
            Request::SettingsGet(_) => json(self.settings.state()),
            Request::SettingsUpdate(p) => json(self.settings_update(&p)),
            Request::SettingsFile(p) => self.settings_file(p.scope).and_then(json),
            Request::SettingsContribute(p) => json(self.settings_contribute(p.settings)),
            Request::KeybindingsGet(_) => json(self.read_keybindings()),
            Request::KeybindingsFile(_) => self.keybindings_file().and_then(json),
            Request::KeybindingsAdd(p) => json(self.keybindings_add(&p.entries)),
            Request::AgentsModels(p) => self.agents_models(p),
            Request::AgentsSend(p) => self.agents_send(p).and_then(json),
            Request::AgentsStopTurn(p) => {
                self.agents.stop_turn(p.turn);
                json(Empty {})
            }
            Request::AgentsStop(_) => {
                self.agents.stop();
                json(Empty {})
            }
            Request::AgentsNew(_) => {
                self.agents.new_chat();
                json(Empty {})
            }
            Request::RemoteHosts(_) => json(self.remote_hosts()),
            Request::RemoteRecent(_) => json(RemoteRecentResult { folders: remote::recent(self.config_dir.as_deref()) }),
            Request::RemoteAddRecent(p) => remote::add_recent(self.config_dir.as_deref(), p)
                .map_err(|message| RpcError { code: RpcError::SERVER, message })
                .and_then(|folders| json(RemoteRecentResult { folders })),
            Request::RemoteSettings(_) => json(self.remote_settings()),
            Request::CommandHistoryGet(_) => self.command_history(command_history::get).and_then(json),
            Request::CommandHistoryAdd(p) => self.command_history(|dir, limit| command_history::add(dir, &p.command, limit)).and_then(json),
            Request::CommandHistoryClear(_) => self.command_history(|dir, _| command_history::get(dir, 0)).and_then(json),
            Request::BufferOpen(p) => self.open(p).and_then(json),
            Request::BufferCommand(p) => self.doc(p.buffer_id).and_then(|(id, doc)| {
                if doc.read_only && documents::edits_text(&p.command) {
                    return Err(documents::read_only_error());
                }
                commands::apply(doc, p.command);
                json(state(id, doc))
            }),
            Request::BufferFind(p) => self.doc(p.buffer_id).and_then(|(id, doc)| {
                if doc.read_only && documents::find_edits_text(&p.action) {
                    return Err(documents::read_only_error());
                }
                commands::find(doc, p.action);
                json(state(id, doc))
            }),
            Request::BufferCopy(p) => self.doc(p.buffer_id).and_then(|(id, doc)| {
                if doc.read_only && p.cut {
                    return Err(documents::read_only_error());
                }
                let (text, linewise) = doc.copy_text();
                if p.cut {
                    doc.cut();
                }
                json(CopyResult { text, linewise, state: state(id, doc) })
            }),
            Request::BufferSave(p) => self.save(p.buffer_id),
            Request::BufferClose(p) => match self.docs.remove(&p.buffer_id) {
                Some(_) => {
                    self.language.detach(p.buffer_id);
                    json(Empty {})
                }
                None => Err(unknown_buffer(p.buffer_id)),
            },
            Request::BufferText(p) => self.buffer_text(p).and_then(json),
            Request::BufferEdit(p) => self.buffer_edit(p).and_then(json),
            Request::BufferSelect(p) => self.buffer_select(p).and_then(json),
            Request::BufferReveal(p) => self.buffer_reveal(p).and_then(json),
            Request::BufferOpenVirtual(p) => json(self.buffer_open_virtual(p)),
            Request::BufferSetText(p) => self.buffer_set_text(p).and_then(json),
            Request::BufferSetFoldingRanges(p) => self.buffer_set_folding_ranges(p).and_then(json),
            Request::FsStat(p) => workspace_fs::stat(Path::new(&p.path)).and_then(json),
            Request::FsReadFile(p) => workspace_fs::read_file(Path::new(&p.path)).and_then(json),
            Request::FsWriteFile(p) => workspace_fs::write_file(&p).and_then(|_| json(Empty {})),
            Request::FsReadDirectory(p) => workspace_fs::read_directory(Path::new(&p.path)).and_then(json),
            Request::FsCreateDirectory(p) => workspace_fs::create_directory(Path::new(&p.path)).and_then(|_| json(Empty {})),
            Request::FsDelete(p) => workspace_fs::delete(&p).and_then(|_| json(Empty {})),
            Request::FsRename(p) => workspace_fs::rename(&p).and_then(|_| json(Empty {})),
            Request::FilesFind(p) => self.files_find(p).and_then(json),
            Request::Shutdown(_) => {
                self.agents.stop();
                self.language.shutdown();
                self.terminals.shutdown();
                self.debug.shutdown();
                json(Empty {})
            }
            Request::LanguageHover(p) => self.ask(Ask::Hover(p)),
            Request::LanguageLocations(p) => self.ask(Ask::Locations(p)),
            Request::LanguageCompletion(p) => self.ask(Ask::Completion(p)),
            Request::LanguageCompletionResolve(p) => self.ask(Ask::Resolve(p)),
            Request::LanguageCompletionApply(p) => self.ask(Ask::Apply(p)),
            Request::LanguagePrepareRename(p) => self.ask(Ask::PrepareRename(p)),
            Request::LanguageRename(p) => self.ask(Ask::Rename(p)),
            Request::LanguageFormat(p) => {
                let (tab_size, insert_spaces) = self.applied.as_ref().map_or((4, true), |e| (e.tab_size, e.insert_spaces));
                self.ask(Ask::Format { buffer: p.buffer_id, tab_size, insert_spaces })
            }
            Request::LanguageSymbols(p) => self.ask(Ask::Symbols(p)),
            Request::LanguageFoldingRanges(p) => self.ask(Ask::FoldingRanges(p)),
            Request::LanguageRestart(p) => self.ask(Ask::Restart(p)),
            Request::LanguageApplyWorkspaceEdit(p) => self.ask(Ask::WorkspaceEdit(p)),
            Request::LanguageCodeActions(p) => self.ask(Ask::CodeActions(p)),
            Request::LanguageCodeActionApply(p) => self.ask(Ask::CodeActionApply(p)),
            Request::LanguageSignatureHelp(p) => self.ask(Ask::SignatureHelp(p)),
            Request::LanguageDocumentHighlights(p) => self.ask(Ask::DocumentHighlights(p)),
            Request::LanguageWorkspaceSymbols(p) => self.ask(Ask::WorkspaceSymbols(p)),
            Request::LanguageWorkspaceSymbolResolve(p) => self.ask(Ask::WorkspaceSymbolResolve(p)),
            Request::LanguageSelectionRanges(p) => self.ask(Ask::SelectionRanges(p)),
            Request::LanguageFormatRange(params) => {
                let indent = self.applied.as_ref().map_or((4, true), |e| (e.tab_size, e.insert_spaces));
                self.ask(Ask::FormatRange { params, indent })
            }
            Request::LanguageFormatOnType(params) => {
                let indent = self.applied.as_ref().map_or((4, true), |e| (e.tab_size, e.insert_spaces));
                self.ask(Ask::FormatOnType { params, indent })
            }
            Request::BufferSetHighlights(p) => self.buffer_set_highlights(p).and_then(json),
            Request::BufferWordHighlights(p) => self.buffer_word_highlights(p).and_then(json),
            Request::BufferSelectionRanges(p) => self.buffer_selection_ranges(p).and_then(json),
            Request::TerminalCreate(p) => {
                let settings = self.settings.effective().terminal;
                self.terminals.create(p, &self.root, &settings).map_err(server_error).and_then(json)
            }
            Request::TerminalInput(p) => self.terminals.input(p).map_err(server_error).and_then(|_| json(Empty {})),
            Request::TerminalResize(p) => self.terminals.resize(p).map_err(server_error).and_then(|_| json(Empty {})),
            Request::TerminalScroll(p) => self.terminals.scroll(p).map_err(server_error).and_then(|_| json(Empty {})),
            Request::TerminalClear(p) => self.terminals.clear(p.id).map_err(server_error).and_then(|_| json(Empty {})),
            Request::TerminalKill(p) => self.terminals.kill(p.id).map_err(server_error).and_then(|_| json(Empty {})),
            Request::LanguagePosition(p) => self.doc(p.buffer_id).and_then(|(_, doc)| json(language::position_for_extensions(doc, p.at))),
            Request::LanguageDescribeLocations(p) => json(language::describe_locations(&p.locations, &self.docs)),
            Request::LanguageInsertCompletion(p) => {
                let root = self.root.clone();
                self.doc(p.buffer_id)
                .map(|(id, doc)| {
                    language::insert_completion(doc, &p, &root);
                    state(id, doc)
                })
                .and_then(json)
            }
            Request::LanguageSetDiagnostics(p) => {
                self.language.set_external_diagnostics(p, &mut self.docs);
                json(Empty {})
            }
            Request::SnippetsList(p) => {
                let (config_dir, root) = (self.config_dir.clone(), self.root.clone());
                let snippets = &self.snippets;
                self.docs.get(&p.buffer_id).ok_or_else(|| unknown_buffer(p.buffer_id)).and_then(|doc| json(snippets.list(config_dir.as_deref(), &root, doc)))
            }
            Request::SnippetsCompletion(p) => {
                let (config_dir, root) = (self.config_dir.clone(), self.root.clone());
                let snippets = &self.snippets;
                self.docs
                    .get(&p.buffer_id)
                    .ok_or_else(|| unknown_buffer(p.buffer_id))
                    .and_then(|doc| json(snippets.completion(config_dir.as_deref(), &root, doc)))
            }
            Request::SnippetsInsert(p) => {
                let root = self.root.clone();
                self.doc(p.buffer_id)
                    .map(|(id, doc)| {
                        snippets::insert(doc, &p, &root);
                        state(id, doc)
                    })
                    .and_then(json)
            }
            Request::SnippetsContribute(p) => {
                self.snippets.contribute(p.files);
                json(Empty {})
            }
            Request::SnippetsFile(p) => snippets::file(self.config_dir.as_deref(), &self.root, &p.target)
                .map_err(|message| RpcError { code: RpcError::SERVER, message })
                .and_then(|path| json(SnippetsFileResult { path: real_path(&path).display().to_string() })),
            Request::TasksList(_) => json(tasks::list(&self.root)),
            Request::TasksResolve(p) => self.tasks_resolve(p).and_then(json),
            Request::TasksConfigure(p) => tasks::configure(&self.root, &p).map_err(server_error).and_then(json),
            Request::SyntaxHighlight(p) => json(preview::highlight(&p)),
            Request::MarkdownImage(p) => preview::image(&self.root, &p).and_then(json),
            Request::WorkspaceTrust(_) => json(self.current_trust()),
            Request::WorkspaceSetTrust(p) => self.set_trust(p.trusted, p.folder).and_then(json),
            other => self.debug_request(other),
        };
        (result, flow)
    }

    /// A language request: its answer now, or `LATER`.
    fn ask(&mut self, ask: Ask) -> Result<Value, RpcError> {
        let later = RpcError { code: LATER, message: "answered later".into() };
        self.language.ask(self.request_id, ask, &mut self.docs).unwrap_or(Err(later))
    }

    /// Saves a buffer; with `editor.formatOnSave`, after a language server
    /// formats it, and the reply comes then.
    fn save(&mut self, id: u32) -> Result<Value, RpcError> {
        let applied = self.applied.clone();
        let Some(doc) = self.docs.get(&id) else { return Err(unknown_buffer(id)) };
        if doc.is_virtual() {
            let message = format!("{} has no file. Copy its text into a file to keep it.", doc.path().display());
            return Err(RpcError { code: RpcError::SERVER, message });
        }
        if let Some(e) = applied.as_ref().filter(|e| e.format_on_save) {
            return self.ask(Ask::Save { buffer: id, settings: Box::new(e.clone()) });
        }
        let (trim, final_newline) = applied.as_ref().map_or((false, false), |e| (e.trim_trailing_whitespace, e.insert_final_newline));
        let (id, doc) = self.doc(id)?;
        save_document(doc, trim, final_newline)?;
        let result = json(state(id, doc));
        self.language.saved(id, &self.docs);
        result
    }

    fn initialize(&mut self, params: InitializeParams) -> Result<InitializeResult, RpcError> {
        let root = params.root.map(PathBuf::from).unwrap_or_else(|| self.root.clone());
        self.root = root.canonicalize().map_err(|e| io_error(&root, e))?;
        self.language.set_root(self.root.clone());
        self.files.set_root(self.root.clone());
        self.find_repo();
        self.reload_settings();
        self.debug.open_workspace(&self.root, self.config_dir.as_deref());
        if let Some(events) = &self.events {
            let git_dir = self.repo.as_ref().map(|r| r.git_dir.clone());
            let extra = self.config_dir.iter().cloned().collect();
            self.watcher = Some(watch::start(self.root.clone(), git_dir, extra, events.clone()));
        }
        Ok(InitializeResult {
            root: self.root.display().to_string(),
            server_version: env!("CARGO_PKG_VERSION").into(),
            max_concurrent_chats: Some(agents::MAX_CONCURRENT_CHATS),
            agent_resume: Some(true),
        })
    }

    fn workspace_search(&mut self, params: WorkspaceSearchParams) -> WorkspaceSearchResult {
        let failed = |error: String| WorkspaceSearchResult { files: Vec::new(), match_count: 0, truncated: false, error: Some(error) };
        if params.query.text.is_empty() {
            return WorkspaceSearchResult { files: Vec::new(), match_count: 0, truncated: false, error: None };
        }
        let matcher = match Matcher::new(&commands::query_of(params.query)) {
            Ok(m) => m,
            Err(e) => return failed(e),
        };
        let filter = match PathFilter::new(&params.include, &params.exclude) {
            Ok(f) => f,
            Err(e) => return failed(e),
        };
        let open: HashMap<String, String> =
            self.open_by_rel().into_iter().map(|(rel, id)| (rel, self.docs[&id].buffer().text().to_string())).collect();
        let files: Vec<&str> = self.files.files().iter().map(String::as_str).filter(|f| filter.allows(f)).collect();
        workspace::search(&self.root, &files, &open, &matcher)
    }

    /// Replaces every match in the workspace. An open buffer is edited as
    /// one undo step and left unsaved; a closed file is rewritten.
    fn workspace_replace(&mut self, params: WorkspaceReplaceParams) -> Result<WorkspaceReplaceResult, RpcError> {
        let bad = |message: String| RpcError { code: RpcError::SERVER, message };
        let matcher = Matcher::new(&commands::query_of(params.query)).map_err(bad)?;
        let filter = PathFilter::new(&params.include, &params.exclude).map_err(bad)?;
        let open = self.open_by_rel();
        let files: Vec<String> = self.files.files().iter().filter(|f| filter.allows(f)).cloned().collect();
        let mut result = WorkspaceReplaceResult { replaced: 0, files: 0, buffers: Vec::new(), errors: Vec::new() };
        for rel in files {
            let count = match open.get(&rel).and_then(|id| self.docs.get_mut(id).map(|doc| (*id, doc))) {
                Some((id, doc)) => {
                    let all = matcher.replacements(doc.buffer().text(), &params.replacement);
                    let count = all.len();
                    if count > 0 {
                        doc.edit(|b| {
                            b.replace_ranges(all);
                            b.collapse_to_primary();
                        });
                        result.buffers.push(state(id, doc));
                    }
                    count
                }
                None => match workspace::replace_file(&self.root.join(&rel), &matcher, &params.replacement) {
                    Ok(count) => count,
                    Err(e) => {
                        result.errors.push(format!("{rel}: {e}"));
                        0
                    }
                },
            };
            if count > 0 {
                result.replaced += count as u32;
                result.files += 1;
            }
        }
        Ok(result)
    }

    /// Looks for the repository the root is in.
    fn find_repo(&mut self) {
        (self.repo, self.git_missing) = match git::discover(&self.root) {
            git::Found::Repo(repo) => (Some(repo), false),
            git::Found::NoRepo => (None, false),
            git::Found::NoGit => (None, true),
        };
    }

    /// The repository, looked for again while there is none: a `git init`
    /// in a terminal makes one.
    fn repo(&mut self) -> Option<&git::Repo> {
        if self.repo.is_none() {
            self.find_repo();
        }
        self.repo.as_ref()
    }

    fn scm_status(&mut self) -> ScmStatus {
        let status = match self.repo() {
            Some(repo) => repo.status(),
            None => return ScmStatus { repo: None, git_missing: self.git_missing },
        };
        match status {
            Ok(repo) => ScmStatus { repo: Some(repo), git_missing: false },
            // The repository is gone or broken; look for it again next time.
            Err(_) => {
                self.repo = None;
                ScmStatus { repo: None, git_missing: self.git_missing }
            }
        }
    }

    /// Runs a source control action, then reads the status. `act` returns
    /// the absolute paths it changed on disk: open buffers of those reload.
    /// Every buffer's gutter base is read again.
    fn scm_action(&mut self, act: impl FnOnce(&git::Repo) -> Result<Vec<PathBuf>, String>) -> ScmResult {
        let outcome = match self.repo() {
            Some(repo) => act(repo),
            None => Err("No git repository.".to_string()),
        };
        let (error, paths) = match outcome {
            Ok(paths) => (None, paths),
            Err(e) => (Some(e), Vec::new()),
        };
        let (mut buffers, conflicts) = match paths.is_empty() {
            true => (Vec::new(), Vec::new()),
            false => {
                let changed = self.fs_changed(&paths);
                (changed.buffers, changed.conflicts)
            }
        };
        for state in self.refresh_bases() {
            // A buffer can reload and get a new base: the later state wins.
            buffers.retain(|b| b.buffer_id != state.buffer_id);
            buffers.push(state);
        }
        ScmResult { status: self.scm_status(), error, buffers, conflicts }
    }

    fn scm_init(&mut self) -> ScmResult {
        let error = git::init(&self.root).err();
        self.find_repo();
        let buffers = self.refresh_bases();
        ScmResult { status: self.scm_status(), error, buffers, conflicts: Vec::new() }
    }

    /// Git's folder changed (outside or by an action): reads every gutter
    /// base again and returns the buffers whose marks may have changed.
    pub fn git_changed(&mut self) -> ScmChangedParams {
        if self.repo.is_none() {
            self.find_repo();
        }
        ScmChangedParams { buffers: self.refresh_bases() }
    }

    /// Reads the staged text of every open buffer; returns the states of
    /// buffers whose base changed, by id.
    fn refresh_bases(&mut self) -> Vec<BufferState> {
        let mut ids: Vec<u32> = self.docs.keys().copied().collect();
        ids.sort_unstable();
        let mut states = Vec::new();
        for id in ids {
            let base = self.docs.get(&id).and_then(|doc| staged_text(self.repo.as_ref(), doc.path()));
            let Some(doc) = self.docs.get_mut(&id) else { continue };
            if doc.set_diff_base(base.as_deref()) {
                states.push(state(id, doc));
            }
        }
        states
    }

    /// Open buffers by their path relative to the workspace, written as
    /// the file list writes it.
    fn open_by_rel(&self) -> HashMap<String, u32> {
        let root = real_path(&self.root);
        self.docs
            .iter()
            .filter_map(|(&id, doc)| {
                let rel = doc.path().strip_prefix(&root).ok()?;
                Some((rel.to_string_lossy().replace('\\', "/"), id))
            })
            .collect()
    }

    fn open(&mut self, params: OpenParams) -> Result<BufferState, RpcError> {
        // Watcher events name real paths, so a buffer keeps its file's real path.
        let path = real_path(&self.resolve(&params.path));
        if let Some((&id, doc)) = self.docs.iter().find(|(_, d)| d.path() == path) {
            return Ok(state(id, doc));
        }
        let mut doc = Document::open(&path).map_err(|e| io_error(&path, e))?;
        if let Some(e) = &self.applied {
            doc.set_indent(e.tab_size, e.insert_spaces);
            configure_folding(&mut doc, e.folding);
        }
        doc.resize(params.width as usize, params.height as usize);
        doc.set_diff_base(staged_text(self.repo.as_ref(), &path).as_deref());
        let id = self.language.new_buffer_id();
        doc.set_language_id(self.language.language_id(&path));
        self.language.attach(id, &mut doc);
        let result = state(id, &doc);
        self.docs.insert(id, doc);
        Ok(result)
    }

    /// The path of a settings file; `None` for user settings without a
    /// folder for them.
    fn settings_path(&self, scope: SettingsScope) -> Option<PathBuf> {
        match scope {
            SettingsScope::User => self.config_dir.as_ref().map(|d| d.join("settings.json")),
            SettingsScope::Workspace => Some(self.workspace_files().0),
        }
    }

    /// The workspace settings file that workspace changes go to, and the
    /// `.vscode/settings.json` under it when both files exist. Changes go
    /// to `.vscode/settings.json` when it exists and `.vstui/settings.json`
    /// does not; else to `.vstui/settings.json`.
    fn workspace_files(&self) -> (PathBuf, Option<PathBuf>) {
        let vstui = self.root.join(".vstui").join("settings.json");
        let vscode = self.root.join(".vscode").join("settings.json");
        match (vstui.is_file(), vscode.is_file()) {
            (false, true) => (vscode, None),
            (true, true) => (vstui, Some(vscode)),
            _ => (vstui, None),
        }
    }

    /// The path of `keybindings.json`, next to the user `settings.json`.
    fn keybindings_path(&self) -> Option<PathBuf> {
        self.config_dir.as_ref().map(|d| d.join("keybindings.json"))
    }

    /// Reads `keybindings.json`; nothing without a user settings folder.
    fn read_keybindings(&mut self) -> KeybindingsState {
        self.keybindings = self.keybindings_path().map(|p| keybindings::read(&p)).unwrap_or_default();
        self.keybindings.clone()
    }

    /// The path of `keybindings.json`, which is created when missing.
    fn keybindings_file(&self) -> Result<SettingsFileResult, RpcError> {
        let bad = |message: String| RpcError { code: RpcError::SERVER, message };
        let path = self.keybindings_path().ok_or_else(|| bad("There is no user settings folder.".into()))?;
        if !path.exists() {
            write_file(&path, keybindings::TEMPLATE).map_err(bad)?;
        }
        Ok(SettingsFileResult { path: real_path(&path).display().to_string() })
    }

    /// Adds entries at the end of `keybindings.json`, then reads it again.
    /// A file that does not parse is not written.
    fn keybindings_add(&mut self, entries: &[KeybindingEntry]) -> KeybindingsResult {
        let error = self.write_keybindings(entries).err();
        KeybindingsResult { state: self.read_keybindings(), error }
    }

    fn write_keybindings(&self, entries: &[KeybindingEntry]) -> Result<(), String> {
        let path = self.keybindings_path().ok_or("There is no user settings folder.")?;
        let text = match std::fs::read_to_string(&path) {
            Ok(text) => text,
            Err(e) if e.kind() == io::ErrorKind::NotFound => String::new(),
            Err(e) => return Err(format!("{}: {e}", path.display())),
        };
        let edited = keybindings::add(&text, entries).map_err(|_| format!("Fix the errors in {} first.", real_path(&path).display()))?;
        write_file(&path, &edited)
    }

    /// Reads `keybindings.json` again when one of `paths` is it or a folder
    /// above it. `None` when it did not change.
    pub fn keybindings_changed(&mut self, paths: &[PathBuf]) -> Option<KeybindingsState> {
        let file = nfc(&real_path(&self.keybindings_path()?));
        if !paths.iter().map(|p| nfc(&real_path(p))).any(|p| file.starts_with(&p)) {
            return None;
        }
        let before = self.keybindings.clone();
        let state = self.read_keybindings();
        (state != before).then_some(state)
    }

    /// Reads both settings files and applies what changed: indentation
    /// to open buffers, `files.exclude` to the explorer and the file list.
    /// Returns the buffers drawn again.
    fn reload_settings(&mut self) -> Vec<BufferState> {
        self.settings.user = self.settings_path(SettingsScope::User).map(|p| self.settings.read(SettingsScope::User, &p));
        let (workspace, base) = self.workspace_files();
        self.settings.workspace = self.settings.read(SettingsScope::Workspace, &workspace);
        self.settings.workspace_base = base.map(|p| self.settings.read(SettingsScope::Workspace, &p));
        let effective = self.settings.effective();
        let mut states = Vec::new();
        if self.applied.as_ref().is_none_or(|a| a.exclude != effective.exclude) {
            // Every pattern was checked when the file was read.
            self.exclude = Arc::new(PathFilter::excluding(&effective.exclude).unwrap_or_default());
            self.files.set_exclude(Arc::clone(&self.exclude));
        }
        let mut ids: Vec<u32> = self.docs.keys().copied().collect();
        ids.sort_unstable();
        for id in ids {
            let Some(doc) = self.docs.get_mut(&id) else { continue };
            let indent = doc.set_indent(effective.tab_size, effective.insert_spaces);
            if configure_folding(doc, effective.folding) || indent {
                states.push(state(id, doc));
            }
        }
        if self.language.configure(&effective, self.settings_path(SettingsScope::User)) {
            for id in self.language.relabel(&mut self.docs) {
                states.retain(|s| s.buffer_id != id);
                states.push(state(id, &self.docs[&id]));
            }
        }
        self.applied = Some(effective);
        self.apply_trust();
        states
    }

    /// The workspace's trust, from `security.workspace.trust.enabled` and
    /// the trusted folders.
    fn trust_state(&self) -> TrustState {
        let enabled = self.applied.as_ref().is_none_or(|a| a.trust_enabled);
        let trusted_by = self.trust.trusted_by(&self.root).filter(|_| enabled).map(|f| f.display().to_string());
        TrustState { enabled, trusted: !enabled || trusted_by.is_some(), folder: self.root.display().to_string(), trusted_by }
    }

    /// Lets language servers run, or stops them, as the trust says.
    fn apply_trust(&mut self) {
        let state = self.trust_state();
        self.language.set_trust(state, self.trust.folders().to_vec(), &mut self.docs);
    }

    /// A task's command. Tasks run programs of the folder, so an untrusted
    /// folder runs none.
    fn tasks_resolve(&mut self, p: TasksResolveParams) -> Result<TasksResolveResult, RpcError> {
        if !self.current_trust().trusted {
            return Err(server_error(tasks::RESTRICTED.to_string()));
        }
        let editor = p.buffer_id.and_then(|id| self.docs.get(&id)).filter(|d| !d.is_virtual());
        let ctx = variables::VarContext {
            workspace_folder: self.root.clone(),
            file: editor.map(|d| d.path().to_path_buf()),
            line: editor.map(|d| d.buffer().text().char_to_line(d.buffer().primary().head) as u32 + 1),
            selected_text: editor.map(|d| {
                let s = d.buffer().primary();
                d.buffer().text().slice(s.start()..s.end()).to_string()
            }),
            env: std::env::vars().collect(),
            cwd: std::env::current_dir().unwrap_or_else(|_| self.root.clone()),
            home: self.home.clone().or_else(|| std::env::var_os("HOME").map(PathBuf::from)),
            settings: self.settings.state().effective.into_iter().filter_map(|(k, v)| Some((k, serde_json::to_value(v).ok()?))).collect(),
            inputs: p.inputs,
            commands: Default::default(),
        };
        let shell = tasks::shell(&self.settings.effective().terminal.shell);
        tasks::resolve(&self.root, &p.label, &ctx, &shell).map_err(server_error)
    }

    /// The trust as the list says now: another window may have changed it.
    fn current_trust(&mut self) -> TrustState {
        self.trust.reload();
        self.apply_trust();
        self.trust_state()
    }

    /// Trusts the workspace folder, or stops trusting it (or, named in
    /// `folder`, a listed folder above it), for good.
    fn set_trust(&mut self, trusted: bool, folder: Option<String>) -> Result<TrustState, RpcError> {
        let file = self.config_dir.as_ref().map_or_else(|| self.root.clone(), |d| d.join(trust::FILE_NAME));
        let target = match folder {
            Some(folder) if !trusted && Path::new(&folder).is_absolute() && self.root.starts_with(&folder) => PathBuf::from(folder),
            Some(folder) => {
                return Err(RpcError {
                    code: RpcError::SERVER,
                    message: format!("{folder} is not the workspace folder or a folder above it."),
                });
            }
            None => self.root.clone(),
        };
        self.trust.set(&target, trusted).map_err(|e| io_error(&file, e))?;
        self.apply_trust();
        Ok(self.trust_state())
    }

    /// Takes the settings extensions contribute and reads the files again,
    /// so values of the new keys count.
    fn settings_contribute(&mut self, contributed: Vec<SettingSchema>) -> SettingsResult {
        self.settings.contribute(contributed);
        let buffers = self.reload_settings();
        SettingsResult { state: self.settings.state(), error: None, buffers }
    }

    /// Writes one setting to its file, then reads the settings again.
    fn settings_update(&mut self, params: &SettingsUpdateParams) -> SettingsResult {
        let error = self.write_setting(params).err();
        let buffers = self.reload_settings();
        SettingsResult { state: self.settings.state(), error, buffers }
    }

    /// Changes only the member of `key`; comments and other members stay.
    /// A file that does not parse is not written.
    fn write_setting(&self, params: &SettingsUpdateParams) -> Result<(), String> {
        let setting = self.settings.find(&params.key).ok_or_else(|| format!("Unknown setting {}.", params.key))?;
        settings::allowed_in(&setting, params.scope)?;
        let path = self.settings_path(params.scope).ok_or("There is no user settings folder.")?;
        let text = match std::fs::read_to_string(&path) {
            Ok(text) => text,
            Err(e) if e.kind() == io::ErrorKind::NotFound => String::new(),
            Err(e) => return Err(format!("{}: {e}", path.display())),
        };
        let edited = match &params.value {
            Some(value) => {
                let value = serde_json::to_value(value).map_err(|e| e.to_string())?;
                settings::validate(&setting, &value)?;
                jsonc::set(&text, &params.key, &value)
            }
            None => jsonc::remove(&text, &params.key),
        };
        let edited = edited.map_err(|_| format!("Fix the errors in {} first.", path.display()))?;
        if edited == text {
            return Ok(());
        }
        write_file(&path, &edited)
    }

    /// The path of a settings file, which is created when missing.
    fn settings_file(&self, scope: SettingsScope) -> Result<SettingsFileResult, RpcError> {
        let bad = |message: String| RpcError { code: RpcError::SERVER, message };
        let path = self.settings_path(scope).ok_or_else(|| bad("There is no user settings folder.".into()))?;
        if !path.exists() {
            write_file(&path, "{\n}\n").map_err(bad)?;
        }
        Ok(SettingsFileResult { path: real_path(&path).display().to_string() })
    }

    /// Reads the settings again when one of `paths` is a settings file or
    /// a folder above one. `None` when nothing that applies changed.
    pub fn settings_changed(&mut self, paths: &[PathBuf]) -> Option<SettingsChangedParams> {
        let workspace = [".vstui", ".vscode"].map(|dir| self.root.join(dir).join("settings.json"));
        let files: Vec<PathBuf> =
            self.settings_path(SettingsScope::User).into_iter().chain(workspace).map(|p| nfc(&real_path(&p))).collect();
        if !paths.iter().map(|p| nfc(&real_path(p))).any(|p| files.iter().any(|f| f.starts_with(&p))) {
            return None;
        }
        self.language.settings_changed();
        let before = self.settings.state();
        let buffers = self.reload_settings();
        let state = self.settings.state();
        if state == before && buffers.is_empty() {
            return None;
        }
        Some(SettingsChangedParams { state, buffers })
    }

    /// The `remote.SSH.*` settings, read again from the user settings file:
    /// a window on a remote host never watches this machine's settings.
    fn remote_settings(&self) -> RemoteSshSettings {
        let user = self.settings_path(SettingsScope::User).map(|p| settings::read_layer(SettingsScope::User, &p));
        settings::remote(user.as_ref())
    }

    /// Runs `change` on the command history, in the user settings folder,
    /// with its limit: `workbench.commandPalette.history` of the user
    /// settings, read fresh. A remote window's settings never set it.
    fn command_history(&self, change: impl FnOnce(Option<&Path>, u32) -> Result<Vec<String>, String>) -> Result<CommandHistory, RpcError> {
        let user = self.settings_path(SettingsScope::User).map(|p| settings::read_layer(SettingsScope::User, &p));
        let limit = settings::command_history_limit(user.as_ref());
        let commands = change(self.config_dir.as_deref(), limit).map_err(|message| RpcError { code: RpcError::SERVER, message })?;
        Ok(CommandHistory { commands, limit })
    }

    /// The hosts of the SSH config file that `remote.SSH.configFile` names.
    fn remote_hosts(&self) -> RemoteHostsResult {
        let home = self.home.as_deref();
        match remote::config_path(&self.remote_settings().config_file, home) {
            Some(config) => RemoteHostsResult {
                hosts: remote::hosts(&config, home.unwrap_or(Path::new("/"))),
                config_file: config.display().to_string(),
            },
            None => RemoteHostsResult { hosts: Vec::new(), config_file: String::new() },
        }
    }

    /// Starts an agent turn in the workspace. The active buffer's file goes
    /// with the prompt when `agents.includeActiveFile` is on.
    fn agents_send(&mut self, params: AgentsSendParams) -> Result<AgentsSendResult, RpcError> {
        let bad = |message: String| RpcError { code: RpcError::SERVER, message };
        let events = self.events.clone().ok_or_else(|| bad("This server cannot run agents.".into()))?;
        let settings = self.settings.effective().agents;
        let doc = params.buffer_id.filter(|_| settings.include_active_file).and_then(|id| self.docs.get(&id));
        let file = doc.map(|doc| agents::ActiveFile::of(&real_path(&self.root), doc));
        self.agents.send(&self.root, settings, self.config_dir.as_deref(), params, file.as_ref(), &mut self.files, events).map_err(bad)
    }

    /// Asks a provider's CLI for its models. The answer comes later: a CLI
    /// takes a while to start, and other requests must not wait for it.
    fn agents_models(&self, params: AgentModelsParams) -> Result<Value, RpcError> {
        let events = self.events.clone().ok_or_else(|| server_error("This server cannot run agents.".into()))?;
        let settings = self.settings.effective().agents;
        let query = self.agents.models(settings, self.config_dir.as_deref(), self.home.as_deref(), params).map_err(server_error)?;
        let id = self.request_id;
        std::thread::spawn(move || events.send(Event::Answer(id, json(query.run()))));
        Err(RpcError { code: LATER, message: "answered later".into() })
    }

    /// Whether the explorer shows `rel`, a path in the workspace:
    /// `files.exclude` does not match it.
    fn shown(&self, rel: &Path) -> bool {
        self.exclude.allows(&rel.to_string_lossy().replace('\\', "/"))
    }

    fn doc(&mut self, id: u32) -> Result<(u32, &mut Document), RpcError> {
        self.docs.get_mut(&id).map(|d| (id, d)).ok_or_else(|| unknown_buffer(id))
    }

    fn resolve(&self, path: &str) -> PathBuf {
        let path = Path::new(path);
        if path.is_absolute() { path.to_path_buf() } else { self.root.join(path) }
    }
}

/// Cleans a document up as the settings say, then writes it.
fn save_document(doc: &mut Document, trim: bool, final_newline: bool) -> Result<(), RpcError> {
    doc.clean_up_for_save(trim, final_newline);
    doc.save().map_err(|e| io_error(doc.path(), e))
}

/// Writes `text` to `path`, creating its folder.
fn write_file(path: &Path, text: &str) -> Result<(), String> {
    let folder = path.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(folder).and_then(|_| std::fs::write(path, text)).map_err(|e| format!("{}: {e}", path.display()))
}

/// Writes `text` to `path` whole or not at all: to a new file next to it,
/// then renamed over it. A reader, such as another vstui with the same
/// user settings folder, never sees half of it.
fn write_file_atomic(path: &Path, text: &str) -> Result<(), String> {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let folder = path.parent().unwrap_or(Path::new("."));
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let temp = folder.join(format!(".{name}.{}.{}.tmp", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    let written = std::fs::create_dir_all(folder).and_then(|_| std::fs::write(&temp, text)).and_then(|_| std::fs::rename(&temp, path));
    if let Err(e) = written {
        // The rename failed or the write did: the half-made file goes.
        let _ = std::fs::remove_file(&temp);
        return Err(format!("{}: {e}", path.display()));
    }
    Ok(())
}

/// `path` with symlinks resolved. A file that does not exist yet gets its
/// folder resolved; a missing folder leaves the path as it is.
fn real_path(path: &Path) -> PathBuf {
    if let Ok(real) = path.canonicalize() {
        return real;
    }
    match (path.parent(), path.file_name()) {
        (Some(parent), Some(name)) => parent.canonicalize().map_or_else(|_| path.to_path_buf(), |p| p.join(name)),
        _ => path.to_path_buf(),
    }
}

/// `path` in Unicode NFC, for comparing names; a name that is not UTF-8
/// stays as it is.
fn nfc(path: &Path) -> PathBuf {
    use unicode_normalization::UnicodeNormalization;
    path.to_str().map_or_else(|| path.to_path_buf(), |s| PathBuf::from(s.nfc().collect::<String>()))
}

/// The staged text of the file at `path`, the base of its gutter marks.
fn staged_text(repo: Option<&git::Repo>, path: &Path) -> Option<String> {
    let repo = repo?;
    let rel = path.strip_prefix(&repo.root).ok()?;
    repo.staged_text(&rel.to_string_lossy().replace('\\', "/"))
}

/// Numbers the states, in the order the server makes them.
static STATE_SEQ: AtomicU32 = AtomicU32::new(1);

/// Applies the folding settings to a document; whether they changed it.
fn configure_folding(doc: &mut Document, folding: settings::FoldingSettings) -> bool {
    doc.configure_folding(folding.enabled, folding.indentation_only, folding.max_regions)
}

fn state(id: u32, doc: &Document) -> BufferState {
    let buffer = doc.buffer();
    let head = buffer.primary().head;
    let frame = doc.frame();
    BufferState {
        buffer_id: id,
        seq: STATE_SEQ.fetch_add(1, Ordering::Relaxed),
        path: doc.path().display().to_string(),
        language: doc.language_id().map(String::from),
        dirty: buffer.is_dirty(),
        version: doc.version(),
        is_virtual: doc.is_virtual(),
        read_only: doc.read_only,
        cursor_line: buffer.text().char_to_line(head) as u32 + 1,
        cursor_col: buffer.col_at(head) as u32 + 1,
        selection: Some(char_ranges::of_chars(buffer.text(), buffer.primary().start()..buffer.primary().end())),
        cursor_count: buffer.selections().len() as u32,
        find: doc.find_status().map(|f| FindStatus { match_count: f.count as u32, current: f.current.map(|c| c as u32), error: f.error }),
        problem: doc.problem_at_cursor().map(String::from),
        snippet: doc.snippet_state().map(|s| SnippetMode {
            stop: s.stop as u32,
            has_prev: s.has_prev,
            has_next: s.has_next,
            choices: s.choices,
        }),
        frame: Frame {
            top: frame.top as u32,
            left: frame.left as u32,
            line_count: frame.line_count as u32,
            lines: frame
                .lines
                .into_iter()
                .map(|l| RenderLine {
                    number: l.number as u32,
                    text: l.text,
                    spans: l
                        .spans
                        .into_iter()
                        .map(|s| StyleSpan { start: s.start as u32, end: s.end as u32, style: s.style.to_string() })
                        .collect(),
                    selections: cell_ranges(l.selections),
                    matches: cell_ranges(l.matches),
                    change: l.change.map(line_change),
                    marks: l
                        .marks
                        .into_iter()
                        .map(|(start, end, severity)| ProblemMark { start: start as u32, end: end as u32, severity: severity_of(severity) })
                        .collect(),
                    fold: l.fold.map(|mark| match mark {
                        vstui_core::folding::FoldMark::Expanded => FoldMark::Expanded,
                        vstui_core::folding::FoldMark::Collapsed => FoldMark::Collapsed,
                    }),
                    highlights: l
                        .highlights
                        .into_iter()
                        .map(|(start, end, kind)| HighlightMark { start: start as u32, end: end as u32, kind: char_ranges::kind_of(kind) })
                        .collect(),
                })
                .collect(),
            cursors: frame
                .cursors
                .into_iter()
                .map(|c| CursorCell { row: c.row as u32, col: c.col as u32, primary: c.primary })
                .collect(),
        },
    }
}

fn line_change(change: vstui_core::diff::LineChange) -> LineChange {
    use vstui_core::diff::LineChange as Core;
    match change {
        Core::Added => LineChange::Added,
        Core::Modified => LineChange::Modified,
        Core::RemovedBelow => LineChange::RemovedBelow,
        Core::RemovedAbove => LineChange::RemovedAbove,
    }
}

fn severity_of(severity: vstui_core::diagnostic::Severity) -> ProblemSeverity {
    use vstui_core::diagnostic::Severity as Core;
    match severity {
        Core::Error => ProblemSeverity::Error,
        Core::Warning => ProblemSeverity::Warning,
        Core::Info => ProblemSeverity::Info,
        Core::Hint => ProblemSeverity::Hint,
    }
}

fn cell_ranges(ranges: Vec<(usize, usize)>) -> Vec<CellRange> {
    ranges.into_iter().map(|(a, b)| CellRange { start: a as u32, end: b as u32 }).collect()
}

fn json(value: impl serde::Serialize) -> Result<Value, RpcError> {
    serde_json::to_value(value).map_err(|e| RpcError { code: RpcError::SERVER, message: e.to_string() })
}

fn io_error(path: &Path, e: io::Error) -> RpcError {
    RpcError { code: RpcError::SERVER, message: format!("{}: {e}", path.display()) }
}

fn server_error(message: String) -> RpcError {
    RpcError { code: RpcError::SERVER, message }
}

fn unknown_buffer(id: u32) -> RpcError {
    RpcError { code: RpcError::SERVER, message: format!("no open buffer with id {id}") }
}

/// Reads one JSON request per line and writes one response per line until
/// `shutdown` or end of input. Nothing is watched.
pub fn run(server: &mut Server, input: impl BufRead, mut output: impl Write) -> io::Result<()> {
    for line in input.lines() {
        if step(server, Event::Request(line?), &mut output)? == Flow::Exit {
            break;
        }
    }
    Ok(())
}

/// Sends each input line as `Event::Request`, then `Event::Closed`.
pub fn read_requests(input: impl BufRead, tx: Sender<Event>) {
    for line in input.lines() {
        let Ok(line) = line else { break };
        if tx.send(Event::Request(line)).is_err() {
            return;
        }
    }
    let _ = tx.send(Event::Closed);
}

/// Handles events in order: answers requests and sends a notification for
/// each file change. Stops after `shutdown` or when the input closes.
pub fn serve(server: &mut Server, events: Receiver<Event>, mut output: impl Write) -> io::Result<()> {
    for event in events {
        if step(server, event, &mut output)? == Flow::Exit {
            break;
        }
    }
    Ok(())
}

/// Handles one event and writes what it produces.
fn step(server: &mut Server, event: Event, output: &mut impl Write) -> io::Result<Flow> {
    let (lines, flow) = match event {
        Event::Request(line) if line.trim().is_empty() => return Ok(Flow::Continue),
        Event::Request(line) => {
            let (reply, flow) = reply_to(server, &line);
            (reply.into_iter().collect(), flow)
        }
        Event::FsChanged(paths) => {
            let mut lines = Vec::new();
            let settings = server.settings_changed(&paths);
            let keybindings = server.keybindings_changed(&paths);
            // Every path is checked against the open buffers (the user
            // settings file may be open in a tab), but the client hears only
            // of paths in the workspace.
            server.language.files_changed(&paths);
            let mut changed = server.fs_changed(&paths);
            let root = real_path(&server.root);
            changed.paths.retain(|p| Path::new(p).starts_with(&root));
            if !changed.paths.is_empty() || !changed.buffers.is_empty() || !changed.conflicts.is_empty() {
                lines.push(notification(Notification::FsChanged(changed)));
            }
            if let Some(settings) = settings {
                lines.push(notification(Notification::SettingsChanged(settings)));
            }
            if let Some(keybindings) = keybindings {
                lines.push(notification(Notification::KeybindingsChanged(keybindings)));
            }
            (lines, Flow::Continue)
        }
        Event::GitChanged => (vec![notification(Notification::ScmChanged(server.git_changed()))], Flow::Continue),
        Event::Agent(output) => {
            let event = server.agents.output(output);
            (event.map(|e| notification(Notification::AgentsEvent(e))).into_iter().collect(), Flow::Continue)
        }
        Event::Answer(id, result) => (vec![reply(id, result)], Flow::Continue),
        Event::Language(incoming) => {
            server.language.event(incoming, &mut server.docs);
            (Vec::new(), Flow::Continue)
        }
        Event::Terminal(output) => {
            server.terminals.event(output);
            (Vec::new(), Flow::Continue)
        }
        Event::Debug(incoming) => {
            server.debug_event(incoming);
            (Vec::new(), Flow::Continue)
        }
        Event::Closed => return Ok(Flow::Exit),
    };
    // Files an edit opened get their gutter base.
    for id in server.language.take_opened() {
        let base = server.docs.get(&id).and_then(|doc| staged_text(server.repo.as_ref(), doc.path()));
        if let Some(doc) = server.docs.get_mut(&id) {
            doc.set_diff_base(base.as_deref());
        }
    }
    // Servers hear of every change before anything else is asked of them.
    server.language.sync(&server.docs);
    let mut lines = lines;
    let outs = server.language.take_outbox().into_iter().chain(server.debug_outbox());
    for out in outs {
        lines.push(match out {
            Out::Reply(id, result) => reply(id, result),
            Out::Note(note) => notification(note),
        });
    }
    lines.extend(server.terminals.take_notes().into_iter().map(notification));
    for line in lines {
        writeln!(output, "{line}")?;
    }
    output.flush()?;
    Ok(flow)
}

fn notification(notification: Notification) -> String {
    let mut value = serde_json::to_value(notification).expect("notifications serialize");
    value["jsonrpc"] = Value::from("2.0");
    value.to_string()
}

/// The reply to a request line; `None` when it is answered later.
fn reply_to(server: &mut Server, line: &str) -> (Option<String>, Flow) {
    let value: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(e) => return (Some(error_reply(None, RpcError::PARSE, e.to_string())), Flow::Continue),
    };
    let id = value.get("id").and_then(Value::as_u64);
    let incoming: Incoming = match serde_json::from_value(value) {
        Ok(m) => m,
        Err(e) => return (Some(error_reply(id, RpcError::INVALID_REQUEST, e.to_string())), Flow::Continue),
    };
    server.request_id = incoming.id;
    let (result, flow) = server.handle(incoming.request);
    let answer = match result {
        Err(RpcError { code: LATER, .. }) => None,
        result => Some(reply(incoming.id, result)),
    };
    (answer, flow)
}

/// The line that answers the request with this id.
fn reply(id: u64, result: Result<Value, RpcError>) -> String {
    match result {
        Ok(result) => serde_json::to_string(&Response { jsonrpc: "2.0", id, result }),
        Err(error) => serde_json::to_string(&ErrorResponse { jsonrpc: "2.0", id: Some(id), error }),
    }
    .expect("JSON values serialize")
}

fn error_reply(id: Option<u64>, code: i32, message: String) -> String {
    serde_json::to_string(&ErrorResponse { jsonrpc: "2.0", id, error: RpcError { code, message } }).expect("errors serialize")
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn setup() -> (TempDir, Server) {
        let dir = tempfile::tempdir().unwrap();
        let server = Server::new(dir.path().to_path_buf());
        (dir, server)
    }

    fn ok(server: &mut Server, request: Request) -> Value {
        server.handle(request).0.expect("request succeeds")
    }

    fn open(server: &mut Server, path: &Path) -> BufferState {
        let v = ok(server, Request::BufferOpen(OpenParams { path: path.display().to_string(), width: 40, height: 10 }));
        serde_json::from_value(v).unwrap()
    }

    fn command(server: &mut Server, id: u32, command: EditorCommand) -> BufferState {
        let v = ok(server, Request::BufferCommand(CommandParams { buffer_id: id, command }));
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn initialize_reports_root() {
        let (dir, mut server) = setup();
        let v = ok(&mut server, Request::Initialize(InitializeParams { root: None }));
        let result: InitializeResult = serde_json::from_value(v).unwrap();
        assert_eq!(PathBuf::from(result.root), dir.path().canonicalize().unwrap());
        assert_eq!(result.max_concurrent_chats, Some(agents::MAX_CONCURRENT_CHATS));
    }

    #[test]
    fn initialize_can_switch_root() {
        let (_dir, mut server) = setup();
        let other = tempfile::tempdir().unwrap();
        let v = ok(&mut server, Request::Initialize(InitializeParams { root: Some(other.path().display().to_string()) }));
        let result: InitializeResult = serde_json::from_value(v).unwrap();
        assert_eq!(PathBuf::from(result.root), other.path().canonicalize().unwrap());
    }

    #[test]
    fn fs_list_puts_folders_first_and_hides_git() {
        let (dir, mut server) = setup();
        std::fs::create_dir(dir.path().join(".git")).unwrap();
        std::fs::create_dir(dir.path().join("src")).unwrap();
        std::fs::write(dir.path().join("b.txt"), "").unwrap();
        std::fs::write(dir.path().join("A.md"), "").unwrap();
        let v = ok(&mut server, Request::FsList(FsListParams { path: dir.path().display().to_string() }));
        let result: FsListResult = serde_json::from_value(v).unwrap();
        let names: Vec<(&str, bool)> = result.entries.iter().map(|e| (e.name.as_str(), e.is_dir)).collect();
        assert_eq!(names, vec![("src", true), ("A.md", false), ("b.txt", false)]);
    }

    #[test]
    fn files_search_uses_the_initialized_root() {
        let (_dir, mut server) = setup();
        let other = tempfile::tempdir().unwrap();
        std::fs::create_dir(other.path().join("src")).unwrap();
        std::fs::write(other.path().join("src/lib.rs"), "").unwrap();
        ok(&mut server, Request::Initialize(InitializeParams { root: Some(other.path().display().to_string()) }));
        let v = ok(&mut server, Request::FilesSearch(FilesSearchParams { query: "lib".into(), limit: 10 }));
        let result: FilesSearchResult = serde_json::from_value(v).unwrap();
        assert_eq!(result.items, [FileMatch { path: "src/lib.rs".into(), indices: vec![4, 5, 6] }]);
    }

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    #[test]
    fn fs_changed_reloads_clean_buffer() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        write(&path, "one");
        let id = open(&mut server, &path).buffer_id;
        write(&path, "two");
        let changed = server.fs_changed(std::slice::from_ref(&path));
        assert_eq!(changed.paths, [path.canonicalize().unwrap().display().to_string()]);
        assert_eq!(changed.buffers.len(), 1);
        assert_eq!((changed.buffers[0].buffer_id, changed.buffers[0].frame.lines[0].text.as_str()), (id, "two"));
        assert!(!changed.buffers[0].dirty);
        assert!(changed.conflicts.is_empty());
    }

    #[test]
    fn markdown_preview_highlights_fenced_code_and_reads_images_of_the_workspace_only() {
        let (dir, mut server) = setup();
        let v = ok(&mut server, Request::SyntaxHighlight(HighlightParams { language: "rust".into(), text: "fn main() {}".into() }));
        let result: HighlightResult = serde_json::from_value(v).unwrap();
        assert!(result.lines[0].iter().any(|s| s.style == "keyword"), "{result:?}");
        // An image of the workspace, for a document in another of its folders.
        write(&dir.path().join("img/a.png"), "png");
        let document = dir.path().join("docs/README.md").display().to_string();
        let image = |path: &Path| PreviewImageParams { path: path.display().to_string(), document: document.clone() };
        let v = ok(&mut server, Request::MarkdownImage(image(&dir.path().join("img/a.png"))));
        let result: PreviewImageResult = serde_json::from_value(v).unwrap();
        assert_eq!(result.data, "cG5n");
        let other = tempfile::tempdir().unwrap();
        write(&other.path().join("b.png"), "secret");
        let refused = server.handle(Request::MarkdownImage(image(&other.path().join("b.png")))).0.unwrap_err();
        assert!(refused.message.contains("outside the workspace"), "{}", refused.message);
    }

    #[test]
    fn fs_changed_on_a_parent_folder_checks_the_buffer() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        write(&path, "one");
        open(&mut server, &path);
        write(&path, "two");
        assert_eq!(server.fs_changed(&[dir.path().to_path_buf()]).buffers.len(), 1);
    }

    #[test]
    fn fs_changed_reports_dirty_buffer_as_conflict() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        write(&path, "one");
        let id = open(&mut server, &path).buffer_id;
        command(&mut server, id, EditorCommand::Insert { text: "x".into() });
        write(&path, "two");
        let changed = server.fs_changed(std::slice::from_ref(&path));
        assert_eq!(changed.conflicts, [id]);
        assert!(changed.buffers.is_empty());
        let state = command(&mut server, id, EditorCommand::Move { motion: MotionKind::Left, extend: false });
        assert_eq!(state.frame.lines[0].text, "xone");
    }

    #[test]
    fn own_save_is_not_a_change() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        write(&path, "one");
        let id = open(&mut server, &path).buffer_id;
        command(&mut server, id, EditorCommand::Insert { text: "x".into() });
        ok(&mut server, Request::BufferSave(BufferRef { buffer_id: id }));
        let changed = server.fs_changed(std::slice::from_ref(&path));
        assert!(changed.buffers.is_empty() && changed.conflicts.is_empty());
    }

    #[test]
    fn typing_right_after_own_save_is_not_a_conflict() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        write(&path, "one");
        let id = open(&mut server, &path).buffer_id;
        command(&mut server, id, EditorCommand::Insert { text: "x".into() });
        ok(&mut server, Request::BufferSave(BufferRef { buffer_id: id }));
        command(&mut server, id, EditorCommand::Insert { text: "y".into() });
        let changed = server.fs_changed(std::slice::from_ref(&path));
        assert!(changed.conflicts.is_empty(), "the save's own event is not an outside change");
    }

    #[test]
    fn a_conflict_is_reported_once_per_outside_change() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        write(&path, "one");
        let id = open(&mut server, &path).buffer_id;
        command(&mut server, id, EditorCommand::Insert { text: "x".into() });
        write(&path, "two");
        assert_eq!(server.fs_changed(std::slice::from_ref(&path)).conflicts, [id]);
        assert!(server.fs_changed(&[dir.path().to_path_buf()]).conflicts.is_empty());
        write(&path, "three");
        assert_eq!(server.fs_changed(std::slice::from_ref(&path)).conflicts, [id]);
    }

    #[test]
    fn mixed_line_endings_on_disk_are_not_a_change() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        write(&path, "a\r\nb\nc\n");
        let id = open(&mut server, &path).buffer_id;
        let changed = server.fs_changed(std::slice::from_ref(&path));
        assert!(changed.buffers.is_empty() && changed.conflicts.is_empty());
        command(&mut server, id, EditorCommand::Insert { text: "x".into() });
        assert!(server.fs_changed(std::slice::from_ref(&path)).conflicts.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn file_opened_through_a_symlink_follows_outside_changes() {
        let (dir, mut server) = setup();
        let real = dir.path().join("real");
        std::fs::create_dir(&real).unwrap();
        write(&real.join("a.txt"), "one");
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        open(&mut server, &link.join("a.txt"));
        write(&real.join("a.txt"), "two");
        let changed = server.fs_changed(&[real.canonicalize().unwrap().join("a.txt")]);
        assert_eq!(changed.buffers.len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn one_file_under_two_paths_is_one_buffer() {
        let (dir, mut server) = setup();
        let real = dir.path().join("real");
        std::fs::create_dir(&real).unwrap();
        write(&real.join("a.txt"), "one");
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let a = open(&mut server, &link.join("a.txt")).buffer_id;
        let b = open(&mut server, &real.join("a.txt")).buffer_id;
        assert_eq!(a, b);
    }

    #[test]
    fn deleted_file_is_left_alone() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        write(&path, "one");
        open(&mut server, &path);
        std::fs::remove_file(&path).unwrap();
        let changed = server.fs_changed(std::slice::from_ref(&path));
        assert!(changed.buffers.is_empty() && changed.conflicts.is_empty());
    }

    #[test]
    fn fs_changed_invalidates_file_index() {
        let (dir, mut server) = setup();
        let search = |server: &mut Server| -> u32 {
            let v = ok(server, Request::FilesSearch(FilesSearchParams { query: String::new(), limit: 10 }));
            serde_json::from_value::<FilesSearchResult>(v).unwrap().total
        };
        assert_eq!(search(&mut server), 0);
        let path = dir.path().join("new.txt");
        write(&path, "");
        server.fs_changed(&[path]);
        assert_eq!(search(&mut server), 1);
    }

    #[test]
    fn serve_writes_notifications_between_replies() {
        let (dir, mut server) = setup();
        let (tx, rx) = std::sync::mpsc::channel();
        tx.send(Event::FsChanged(vec![dir.path().join("x")])).unwrap();
        tx.send(Event::Request(r#"{"jsonrpc":"2.0","id":1,"method":"shutdown","params":{}}"#.into())).unwrap();
        let mut out = Vec::new();
        serve(&mut server, rx, &mut out).unwrap();
        let lines: Vec<Value> = String::from_utf8(out).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0]["jsonrpc"], "2.0");
        assert_eq!(lines[0]["method"], "fs/changed");
        assert!(lines[0].get("id").is_none());
        assert_eq!(lines[0]["params"]["paths"][0], dir.path().canonicalize().unwrap().join("x").display().to_string());
        assert_eq!(lines[1]["id"], 1);
    }

    #[test]
    fn serve_stops_when_input_closes() {
        let (_dir, mut server) = setup();
        let (tx, rx) = std::sync::mpsc::channel();
        let _watcher_side = tx.clone();
        tx.send(Event::Closed).unwrap();
        serve(&mut server, rx, Vec::new()).unwrap();
    }

    #[test]
    fn initialize_starts_watching_the_root() {
        let dir = tempfile::tempdir().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let mut server = Server::with_watch(dir.path().to_path_buf(), tx);
        ok(&mut server, Request::Initialize(InitializeParams { root: None }));
        std::thread::sleep(std::time::Duration::from_millis(200));
        write(&dir.path().join("new.txt"), "x");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        loop {
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            match rx.recv_timeout(left) {
                Ok(Event::FsChanged(paths)) if paths.iter().any(|p| p.ends_with("new.txt")) => break,
                Ok(_) => continue,
                Err(e) => panic!("no change event for new.txt: {e}"),
            }
        }
    }

    #[test]
    fn terminal_requests_reach_the_shell_and_screens_follow_the_reply() {
        let dir = tempfile::tempdir().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let mut server = Server::with_watch(dir.path().to_path_buf(), tx);
        let request = |id: u64, method: &str, params: Value| {
            Event::Request(serde_json::json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}).to_string())
        };
        let mut out = Vec::new();
        let command = ["/bin/sh", "-c", "read line; echo got $line"];
        step(&mut server, request(1, "terminal/create", serde_json::json!({"cols": 40, "rows": 5, "command": command})), &mut out).unwrap();
        let lines: Vec<Value> =
            String::from_utf8(std::mem::take(&mut out)).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(lines[0]["id"], 1, "the reply comes before the first screen");
        let id = lines[0]["result"]["id"].clone();
        assert_eq!(lines[1]["method"], "terminal/screen");
        step(&mut server, request(2, "terminal/input", serde_json::json!({"id": id, "data": "hi\r"})), &mut out).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        let mut exit = None;
        while exit.is_none() {
            let event = rx.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now())).expect("the command ends");
            step(&mut server, event, &mut out).unwrap();
            let text = String::from_utf8(out.clone()).unwrap();
            exit = text.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()).find(|v| v["method"] == "terminal/exit");
        }
        assert_eq!(exit.unwrap()["params"], serde_json::json!({"id": id, "code": 0}));
        assert!(String::from_utf8(out).unwrap().contains("got hi"));
        let (result, _) = server.handle(Request::Shutdown(Empty {}));
        assert!(result.is_ok());
    }

    #[test]
    fn open_returns_first_screen() {
        let (dir, mut server) = setup();
        let path = dir.path().join("main.rs");
        std::fs::write(&path, "fn main() {}\n").unwrap();
        let state = open(&mut server, &path);
        assert_eq!(state.language.as_deref(), Some("rust"));
        assert_eq!(state.frame.lines[0].text, "fn main() {}");
        assert_eq!(state.frame.line_count, 2);
        assert!(state.frame.lines[0].spans.iter().any(|s| s.style == "keyword"));
        assert_eq!((state.cursor_line, state.cursor_col), (1, 1));
    }

    #[test]
    fn opening_the_same_file_twice_reuses_the_buffer() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        let first = open(&mut server, &path);
        let second = open(&mut server, &path);
        assert_eq!(first.buffer_id, second.buffer_id);
    }

    #[test]
    fn relative_path_is_resolved_against_root() {
        let (dir, mut server) = setup();
        std::fs::write(dir.path().join("rel.txt"), "hello").unwrap();
        let v = ok(&mut server, Request::BufferOpen(OpenParams { path: "rel.txt".into(), width: 40, height: 10 }));
        let state: BufferState = serde_json::from_value(v).unwrap();
        assert_eq!(state.frame.lines[0].text, "hello");
    }

    #[test]
    fn commands_edit_and_save_writes_file() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        std::fs::write(&path, "world").unwrap();
        let id = open(&mut server, &path).buffer_id;
        let state = command(&mut server, id, EditorCommand::Insert { text: "hello ".into() });
        assert!(state.dirty);
        assert_eq!(state.cursor_col, 7);
        let v = ok(&mut server, Request::BufferSave(BufferRef { buffer_id: id }));
        let saved: BufferState = serde_json::from_value(v).unwrap();
        assert!(!saved.dirty);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "hello world");
    }

    #[test]
    fn pasted_crlf_becomes_lf() {
        let (dir, mut server) = setup();
        let id = open(&mut server, &dir.path().join("p.txt")).buffer_id;
        let state = command(&mut server, id, EditorCommand::Insert { text: "a\r\nb".into() });
        assert_eq!(state.frame.lines.len(), 2);
        assert_eq!(state.frame.lines[1].text, "b");
    }

    #[test]
    fn copy_returns_text_and_cut_removes_it() {
        let (dir, mut server) = setup();
        let path = dir.path().join("c.txt");
        std::fs::write(&path, "one\ntwo\n").unwrap();
        let id = open(&mut server, &path).buffer_id;
        let v = ok(&mut server, Request::BufferCopy(CopyParams { buffer_id: id, cut: false }));
        let copied: CopyResult = serde_json::from_value(v).unwrap();
        assert_eq!((copied.text.as_str(), copied.linewise), ("one\n", true));
        assert_eq!(copied.state.frame.lines[0].text, "one");
        assert!(!copied.state.dirty);

        let v = ok(&mut server, Request::BufferCopy(CopyParams { buffer_id: id, cut: true }));
        let cut: CopyResult = serde_json::from_value(v).unwrap();
        assert_eq!(cut.text, "one\n");
        assert_eq!(cut.state.frame.lines[0].text, "two");
        assert!(cut.state.dirty);
    }

    #[test]
    fn paste_command_spreads_over_cursors() {
        let (dir, mut server) = setup();
        let path = dir.path().join("p.txt");
        std::fs::write(&path, "a\nb\n").unwrap();
        let id = open(&mut server, &path).buffer_id;
        command(&mut server, id, EditorCommand::AddCursorBelow);
        let state = command(&mut server, id, EditorCommand::Paste { text: "1\r\n2".into(), linewise: false });
        let texts: Vec<&str> = state.frame.lines.iter().map(|l| l.text.as_str()).collect();
        assert_eq!(texts[..2], ["1a", "2b"]);
    }

    fn find(server: &mut Server, id: u32, action: FindAction) -> BufferState {
        let v = ok(server, Request::BufferFind(FindParams { buffer_id: id, action }));
        serde_json::from_value(v).unwrap()
    }

    fn query(text: &str) -> FindQuery {
        FindQuery { text: text.into(), regex: false, case_sensitive: false, whole_word: false }
    }

    fn open_text(server: &mut Server, dir: &TempDir, text: &str) -> u32 {
        let path = dir.path().join("f.txt");
        std::fs::write(&path, text).unwrap();
        open(server, &path).buffer_id
    }

    #[test]
    fn find_search_reports_count_and_selects() {
        let (dir, mut server) = setup();
        let id = open_text(&mut server, &dir, "ab ab");
        let state = find(&mut server, id, FindAction::Search { query: query("ab") });
        assert_eq!(state.find, Some(FindStatus { match_count: 2, current: Some(1), error: None }));
        assert_eq!(state.frame.lines[0].matches, [CellRange { start: 0, end: 2 }, CellRange { start: 3, end: 5 }]);
        let state = find(&mut server, id, FindAction::Next);
        assert_eq!(state.find.unwrap().current, Some(2));
        let state = find(&mut server, id, FindAction::Previous);
        assert_eq!(state.find.unwrap().current, Some(1));
    }

    #[test]
    fn find_replace_edits_buffer() {
        let (dir, mut server) = setup();
        let id = open_text(&mut server, &dir, "ab ab ab");
        find(&mut server, id, FindAction::Search { query: query("ab") });
        let state = find(&mut server, id, FindAction::Replace { replacement: "X".into() });
        assert_eq!(state.frame.lines[0].text, "X ab ab");
        let state = find(&mut server, id, FindAction::ReplaceAll { replacement: "Y".into() });
        assert_eq!(state.frame.lines[0].text, "X Y Y");
        assert!(state.dirty);
        assert_eq!(state.find.unwrap().match_count, 0);
    }

    #[test]
    fn find_select_all_adds_cursors() {
        let (dir, mut server) = setup();
        let id = open_text(&mut server, &dir, "ab ab ab");
        find(&mut server, id, FindAction::Search { query: query("ab") });
        assert_eq!(find(&mut server, id, FindAction::SelectAll).cursor_count, 3);
    }

    #[test]
    fn find_bad_regex_reports_error() {
        let (dir, mut server) = setup();
        let id = open_text(&mut server, &dir, "(ab");
        let state = find(&mut server, id, FindAction::Search { query: FindQuery { regex: true, ..query("(") } });
        let status = state.find.unwrap();
        assert_eq!(status.match_count, 0);
        assert!(status.error.is_some());
    }

    #[test]
    fn find_close_clears_status() {
        let (dir, mut server) = setup();
        let id = open_text(&mut server, &dir, "ab");
        find(&mut server, id, FindAction::Search { query: query("ab") });
        let state = find(&mut server, id, FindAction::Close);
        assert_eq!(state.find, None);
        assert!(state.frame.lines[0].matches.is_empty());
    }

    #[test]
    fn find_status_is_left_out_of_json_without_a_query() {
        let (dir, mut server) = setup();
        let path = dir.path().join("f.txt");
        let v = ok(&mut server, Request::BufferOpen(OpenParams { path: path.display().to_string(), width: 40, height: 10 }));
        assert!(v.get("find").is_none(), "{v}");
    }

    #[test]
    fn click_is_relative_to_view_top() {
        let (dir, mut server) = setup();
        let path = dir.path().join("l.txt");
        std::fs::write(&path, (0..30).map(|i| format!("{i}\n")).collect::<String>()).unwrap();
        let id = open(&mut server, &path).buffer_id;
        command(&mut server, id, EditorCommand::Scroll { lines: 5 });
        let state = command(&mut server, id, EditorCommand::Click { row: 2, col: 0, extend: false });
        assert_eq!(state.cursor_line, 8);
    }

    #[test]
    fn folding_commands_hide_lines_and_clicks_map_past_them() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.rs");
        std::fs::write(&path, "fn a() {\n    b();\n    c();\n}\nfn d() {}\n").unwrap();
        let id = open(&mut server, &path).buffer_id;
        let numbers = |s: &BufferState| s.frame.lines.iter().map(|l| l.number).collect::<Vec<_>>();
        let state = command(&mut server, id, EditorCommand::Folding { command: FoldingCommand::Fold });
        assert_eq!(numbers(&state), [1, 4, 5, 6]);
        assert_eq!(state.frame.lines[0].fold, Some(FoldMark::Collapsed));
        let state = command(&mut server, id, EditorCommand::Click { row: 1, col: 0, extend: false });
        assert_eq!(state.cursor_line, 4, "row 1 shows line 4");
        let state = command(&mut server, id, EditorCommand::Folding { command: FoldingCommand::ToggleLine { line: 1 } });
        assert_eq!(numbers(&state), [1, 2, 3, 4, 5, 6]);
        assert_eq!(state.frame.lines[0].fold, Some(FoldMark::Expanded));
        let copy = ok(&mut server, Request::BufferCopy(CopyParams { buffer_id: id, cut: false }));
        assert_eq!(copy["text"], "}\n");
    }

    #[test]
    fn provided_folding_ranges_need_the_current_version() {
        let (dir, mut server) = setup();
        let path = dir.path().join("a.txt");
        std::fs::write(&path, "a\nb\nc\nd\n").unwrap();
        let state = open(&mut server, &path);
        let range = FoldingRangeItem { start_line: 1, end_line: 3, kind: None };
        let set = |server: &mut Server, version| {
            let params = SetFoldingRangesParams { buffer_id: state.buffer_id, version, ranges: Some(vec![range.clone()]) };
            serde_json::from_value::<BufferState>(ok(server, Request::BufferSetFoldingRanges(params))).unwrap()
        };
        let stale = set(&mut server, state.version + 1);
        assert!(stale.frame.lines.iter().all(|l| l.fold.is_none()));
        let fresh = set(&mut server, state.version);
        assert_eq!(fresh.frame.lines[1].fold, Some(FoldMark::Expanded));
    }

    #[test]
    fn the_folding_setting_turns_folding_off() {
        let (root, _config, mut server) = with_settings();
        let path = root.path().join("a.rs");
        std::fs::write(&path, "fn a() {\n    b();\n}\n").unwrap();
        let id = open(&mut server, &path).buffer_id;
        command(&mut server, id, EditorCommand::Folding { command: FoldingCommand::FoldAll });
        let result = update(&mut server, SettingsScope::User, "editor.folding", Some(SettingValue::Bool(false)));
        let state = result.buffers.iter().find(|b| b.buffer_id == id).expect("the buffer is drawn again");
        assert_eq!(state.frame.lines.len(), 4);
        assert!(state.frame.lines.iter().all(|l| l.fold.is_none()));
    }

    #[test]
    fn page_down_moves_by_view_height() {
        let (dir, mut server) = setup();
        let path = dir.path().join("l.txt");
        std::fs::write(&path, "x\n".repeat(40)).unwrap();
        let id = open(&mut server, &path).buffer_id;
        let state = command(&mut server, id, EditorCommand::Move { motion: MotionKind::PageDown, extend: false });
        assert_eq!(state.cursor_line, 10);
    }

    #[test]
    fn resize_changes_visible_line_count() {
        let (dir, mut server) = setup();
        let path = dir.path().join("l.txt");
        std::fs::write(&path, "x\n".repeat(40)).unwrap();
        let id = open(&mut server, &path).buffer_id;
        let state = command(&mut server, id, EditorCommand::Resize { width: 40, height: 3 });
        assert_eq!(state.frame.lines.len(), 3);
    }

    #[test]
    fn unknown_buffer_is_an_error() {
        let (_dir, mut server) = setup();
        let err = server.handle(Request::BufferSave(BufferRef { buffer_id: 99 })).0.unwrap_err();
        assert_eq!(err.code, RpcError::SERVER);
    }

    #[test]
    fn close_forgets_buffer() {
        let (dir, mut server) = setup();
        let id = open(&mut server, &dir.path().join("a.txt")).buffer_id;
        ok(&mut server, Request::BufferClose(BufferRef { buffer_id: id }));
        assert!(server.handle(Request::BufferSave(BufferRef { buffer_id: id })).0.is_err());
    }

    #[test]
    fn shutdown_ends_loop() {
        let (_dir, mut server) = setup();
        assert_eq!(server.handle(Request::Shutdown(Empty {})).1, Flow::Exit);
    }

    #[test]
    fn run_answers_each_line_and_reports_bad_json() {
        let (_dir, mut server) = setup();
        let input = concat!(
            "this is not json\n",
            r#"{"jsonrpc":"2.0","id":4,"method":"nope","params":{}}"#,
            "\n",
            r#"{"jsonrpc":"2.0","id":5,"method":"shutdown","params":{}}"#,
            "\n",
            r#"{"jsonrpc":"2.0","id":6,"method":"shutdown","params":{}}"#,
            "\n",
        );
        let mut out = Vec::new();
        run(&mut server, input.as_bytes(), &mut out).unwrap();
        let replies: Vec<Value> = String::from_utf8(out).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(replies.len(), 3, "stops after shutdown: {replies:?}");
        assert_eq!(replies[0]["error"]["code"], RpcError::PARSE);
        assert_eq!(replies[0]["id"], Value::Null);
        assert_eq!(replies[1]["id"], 4);
        assert_eq!(replies[1]["error"]["code"], RpcError::INVALID_REQUEST);
        assert_eq!(replies[2]["id"], 5);
        assert_eq!(replies[2]["result"], serde_json::json!({}));
    }

    fn files_in(dir: &TempDir, files: &[(&str, &str)]) {
        for (name, text) in files {
            let path = dir.path().join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
    }

    fn search_with(server: &mut Server, query: FindQuery, include: &str, exclude: &str) -> WorkspaceSearchResult {
        let params = WorkspaceSearchParams { query, include: include.into(), exclude: exclude.into() };
        serde_json::from_value(ok(server, Request::WorkspaceSearch(params))).unwrap()
    }

    fn search(server: &mut Server, text: &str, include: &str, exclude: &str) -> WorkspaceSearchResult {
        search_with(server, query(text), include, exclude)
    }

    fn replace(server: &mut Server, text: &str, replacement: &str) -> WorkspaceReplaceResult {
        let params =
            WorkspaceReplaceParams { query: query(text), replacement: replacement.into(), include: "".into(), exclude: "".into() };
        serde_json::from_value(ok(server, Request::WorkspaceReplace(params))).unwrap()
    }

    fn paths(result: &WorkspaceSearchResult) -> Vec<&str> {
        result.files.iter().map(|f| f.path.as_str()).collect()
    }

    fn read(dir: &TempDir, name: &str) -> String {
        std::fs::read_to_string(dir.path().join(name)).unwrap()
    }

    #[test]
    fn workspace_search_finds_matches_sorted_by_path() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("b.txt", "x\n"), ("a.rs", "fn main() {}\nlet x = 1;\n")]);
        let result = search(&mut server, "x", "", "");
        assert_eq!(paths(&result), ["a.rs", "b.txt"]);
        assert_eq!((result.match_count, result.truncated, result.error.as_deref()), (2, false, None));
        let hit = LineMatch { line: 1, start: 4, end: 5, preview: "let x = 1;".into(), preview_start: 0 };
        assert_eq!(result.files[0].matches, [hit]);
    }

    #[test]
    fn workspace_search_honors_gitignore_and_globs() {
        let (dir, mut server) = setup();
        files_in(&dir, &[(".gitignore", "out/\n"), ("out/x.txt", "x"), ("a.rs", "x"), ("src/b.txt", "x")]);
        assert_eq!(paths(&search(&mut server, "x", "", "")), ["a.rs", "src/b.txt"]);
        assert_eq!(paths(&search(&mut server, "x", "*.rs", "")), ["a.rs"]);
        assert_eq!(paths(&search(&mut server, "x", "", "src")), ["a.rs"]);
    }

    #[test]
    fn workspace_search_uses_unsaved_buffer_text() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("a.rs", "fn main() {}\n")]);
        let id = open(&mut server, &dir.path().join("a.rs")).buffer_id;
        command(&mut server, id, EditorCommand::Insert { text: "zz".into() });
        assert_eq!(paths(&search(&mut server, "zz", "", "")), ["a.rs"]);
    }

    #[test]
    fn workspace_search_skips_large_and_binary_files() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("bin.dat", "x\0x"), ("ok.txt", "x")]);
        std::fs::write(dir.path().join("big.txt"), "x".repeat(11 * 1024 * 1024)).unwrap();
        assert_eq!(paths(&search(&mut server, "x", "", "")), ["ok.txt"]);
    }

    #[test]
    fn workspace_search_bad_regex_reports_error() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("a.txt", "(")]);
        let result = search_with(&mut server, FindQuery { regex: true, ..query("(") }, "", "");
        assert!(result.error.unwrap().contains("unclosed group"));
        assert!(result.files.is_empty());
    }

    #[test]
    fn workspace_search_bad_glob_reports_error() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("a.txt", "x")]);
        let result = search(&mut server, "x", "a[", "");
        assert!(result.error.is_some());
        assert!(result.files.is_empty());
    }

    #[test]
    fn workspace_search_truncates() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("many.txt", &"x\n".repeat(10_001))]);
        let result = search(&mut server, "x", "", "");
        assert_eq!((result.match_count, result.truncated), (10_000, true));
        assert_eq!(result.files[0].matches.len(), 10_000);
    }

    #[test]
    fn workspace_replace_edits_open_buffers_and_writes_closed_files() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("a.rs", "let x = 1;\n"), ("b.txt", "x\n")]);
        let id = open(&mut server, &dir.path().join("a.rs")).buffer_id;
        let result = replace(&mut server, "x", "y");
        assert_eq!((result.replaced, result.files), (2, 2));
        assert!(result.errors.is_empty(), "{:?}", result.errors);
        assert_eq!(result.buffers.len(), 1);
        assert_eq!(result.buffers[0].frame.lines[0].text, "let y = 1;");
        assert!(result.buffers[0].dirty);
        assert_eq!(read(&dir, "a.rs"), "let x = 1;\n");
        assert_eq!(read(&dir, "b.txt"), "y\n");
        let undone = command(&mut server, id, EditorCommand::Undo);
        assert_eq!(undone.frame.lines[0].text, "let x = 1;");
        assert!(!undone.dirty);
    }

    #[test]
    fn workspace_replace_keeps_crlf() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("c.txt", "x\r\ny\r\n")]);
        replace(&mut server, "x", "z");
        assert_eq!(read(&dir, "c.txt"), "z\r\ny\r\n");
    }

    fn replace_with(server: &mut Server, query: FindQuery, replacement: &str) -> WorkspaceReplaceResult {
        let params = WorkspaceReplaceParams { query, replacement: replacement.into(), include: "".into(), exclude: "".into() };
        serde_json::from_value(ok(server, Request::WorkspaceReplace(params))).unwrap()
    }

    #[test]
    fn workspace_replace_regex_keeps_crlf() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("c.txt", "a=1\r\nb=2\r\n")]);
        let result = replace_with(&mut server, FindQuery { regex: true, ..query("=(.*)") }, "= $1;");
        assert_eq!(result.replaced, 2);
        assert_eq!(read(&dir, "c.txt"), "a= 1;\r\nb= 2;\r\n");
    }

    #[test]
    fn workspace_search_dollar_in_crlf() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("c.txt", "tail x\r\n")]);
        let result = search_with(&mut server, FindQuery { regex: true, ..query("x$") }, "", "");
        assert_eq!(result.match_count, 1);
        assert_eq!(result.files[0].matches[0].preview, "tail x");
    }

    #[test]
    fn select_command_selects_in_line() {
        let (dir, mut server) = setup();
        files_in(&dir, &[("a.rs", "fn main() {}\nlet x = 1;\n")]);
        let id = open(&mut server, &dir.path().join("a.rs")).buffer_id;
        let state = command(&mut server, id, EditorCommand::Select { line: 1, start: 4, end: 5 });
        assert_eq!((state.cursor_line, state.cursor_col), (2, 6));
    }

    // Source control.

    use crate::git::testing::{git, repo, repo_with};
    use vstui_protocol::ChangeKind::*;

    fn server_in(dir: &TempDir) -> Server {
        let mut server = Server::new(dir.path().canonicalize().unwrap());
        ok(&mut server, Request::Initialize(InitializeParams { root: None }));
        server
    }

    fn marks(state: &BufferState) -> Vec<Option<LineChange>> {
        state.frame.lines.iter().map(|l| l.change).collect()
    }

    fn scm(server: &mut Server, request: Request) -> ScmResult {
        serde_json::from_value(ok(server, request)).unwrap()
    }

    fn scm_status(server: &mut Server) -> ScmStatus {
        serde_json::from_value(ok(server, Request::ScmStatus(Empty {}))).unwrap()
    }

    fn scm_paths(list: &[&str]) -> ScmPaths {
        ScmPaths { paths: list.iter().map(|s| s.to_string()).collect() }
    }

    fn listed(changes: &[ScmChange]) -> Vec<(&str, ChangeKind)> {
        changes.iter().map(|c| (c.path.as_str(), c.kind)).collect()
    }

    fn commit(server: &mut Server, message: &str, all: bool) -> ScmResult {
        scm(server, Request::ScmCommit(ScmCommitParams { message: message.into(), all }))
    }

    #[test]
    fn scm_status_without_repo() {
        let (_dir, mut server) = setup();
        let status = scm_status(&mut server);
        assert!(status.repo.is_none());
        assert!(!status.git_missing);
        let result = scm(&mut server, Request::ScmStage(scm_paths(&["a.txt"])));
        assert_eq!(result.error.as_deref(), Some("No git repository."));
    }

    #[test]
    fn scm_stage_unstage_commit_roundtrip() {
        let dir = repo_with(&[("a.txt", "a\n")]);
        let mut server = server_in(&dir);
        write(&dir.path().join("a.txt"), "b\n");
        write(&dir.path().join("new.txt"), "n\n");
        let repo = scm_status(&mut server).repo.unwrap();
        assert_eq!(listed(&repo.changes), vec![("a.txt", Modified), ("new.txt", Untracked)]);
        assert_eq!(repo.branch, "main");

        let result = scm(&mut server, Request::ScmStage(scm_paths(&["a.txt"])));
        assert_eq!(result.error, None);
        let repo = result.status.repo.unwrap();
        assert_eq!(listed(&repo.staged), vec![("a.txt", Modified)]);
        assert_eq!(listed(&repo.changes), vec![("new.txt", Untracked)]);

        let result = scm(&mut server, Request::ScmUnstage(scm_paths(&["a.txt"])));
        assert!(result.status.repo.unwrap().staged.is_empty());

        scm(&mut server, Request::ScmStage(scm_paths(&["a.txt"])));
        let result = commit(&mut server, "msg", false);
        assert_eq!(result.error, None);
        let repo = result.status.repo.unwrap();
        assert!(repo.staged.is_empty());
        assert_eq!(listed(&repo.changes), vec![("new.txt", Untracked)]);
        assert_eq!(git(dir.path(), &["log", "-1", "--format=%s"]).trim(), "msg");
    }

    #[test]
    fn scm_commit_all_stages_changes_first() {
        let dir = repo_with(&[("a.txt", "a\n")]);
        let mut server = server_in(&dir);
        write(&dir.path().join("a.txt"), "b\n");
        write(&dir.path().join("new.txt"), "n\n");
        let result = commit(&mut server, "all", true);
        assert_eq!(result.error, None);
        let repo = result.status.repo.unwrap();
        assert!(repo.staged.is_empty() && repo.changes.is_empty(), "{repo:?}");
        let files = git(dir.path(), &["show", "--name-only", "--format=", "HEAD"]);
        assert_eq!(files.lines().collect::<Vec<_>>(), vec!["a.txt", "new.txt"]);
    }

    #[test]
    fn scm_commit_error_is_reported() {
        let dir = repo_with(&[("a.txt", "a\n")]);
        let mut server = server_in(&dir);
        let result = commit(&mut server, "nothing", false);
        assert!(result.error.is_some());
        assert_eq!(git(dir.path(), &["log", "-1", "--format=%s"]).trim(), "init");
    }

    #[test]
    fn scm_unborn_branch() {
        let dir = repo();
        write(&dir.path().join("a.txt"), "a\n");
        let mut server = server_in(&dir);
        let repo = scm_status(&mut server).repo.unwrap();
        assert_eq!(repo.branch, "main");
        assert_eq!(listed(&repo.changes), vec![("a.txt", Untracked)]);

        let result = scm(&mut server, Request::ScmStage(scm_paths(&["a.txt"])));
        assert_eq!(listed(&result.status.repo.unwrap().staged), vec![("a.txt", Added)]);
        let result = scm(&mut server, Request::ScmUnstage(scm_paths(&["a.txt"])));
        assert_eq!(result.error, None);
        let repo = result.status.repo.unwrap();
        assert!(repo.staged.is_empty());
        assert_eq!(listed(&repo.changes), vec![("a.txt", Untracked)]);

        scm(&mut server, Request::ScmStage(scm_paths(&["a.txt"])));
        let result = commit(&mut server, "first", false);
        assert_eq!(result.error, None);
        assert!(result.status.repo.unwrap().staged.is_empty());
    }

    #[test]
    fn scm_odd_names() {
        use unicode_normalization::UnicodeNormalization;
        let korean: String = "한글.txt".nfd().collect();
        let names = ["a b.txt", "*.rs", "b.rs", "-x", korean.as_str()];
        let files: Vec<(&str, &str)> = names.iter().map(|n| (*n, "1\n")).collect();
        let dir = repo_with(&files);
        for name in names {
            write(&dir.path().join(name), "2\n");
        }
        let mut server = server_in(&dir);
        let repo = scm_status(&mut server).repo.unwrap();
        assert_eq!(repo.changes.len(), 5, "{:?}", repo.changes);
        let reported = repo.changes.iter().find(|c| c.path.ends_with(".txt") && c.path != "a b.txt").unwrap().path.clone();

        let result = scm(&mut server, Request::ScmStage(scm_paths(&["*.rs"])));
        assert_eq!(listed(&result.status.repo.unwrap().staged), vec![("*.rs", Modified)]);

        let result = scm(&mut server, Request::ScmDiscard(scm_paths(&["-x"])));
        assert_eq!(result.error, None);
        assert_eq!(std::fs::read_to_string(dir.path().join("-x")).unwrap(), "1\n");
        assert_eq!(std::fs::read_to_string(dir.path().join("b.rs")).unwrap(), "2\n");

        scm(&mut server, Request::ScmStage(scm_paths(&[&reported])));
        let result = scm(&mut server, Request::ScmUnstage(scm_paths(&["*.rs"])));
        assert_eq!(listed(&result.status.repo.unwrap().staged), vec![(reported.as_str(), Modified)]);
    }

    #[test]
    fn scm_unstage_rename_restores_both_paths() {
        let dir = repo_with(&[("a.txt", "a\n")]);
        git(dir.path(), &["mv", "a.txt", "b.txt"]);
        let mut server = server_in(&dir);
        let repo = scm_status(&mut server).repo.unwrap();
        assert_eq!(repo.staged.len(), 1);
        assert_eq!((repo.staged[0].kind, repo.staged[0].orig_path.as_deref()), (Renamed, Some("a.txt")));
        let result = scm(&mut server, Request::ScmUnstage(scm_paths(&["b.txt", "a.txt"])));
        let repo = result.status.repo.unwrap();
        assert!(repo.staged.is_empty());
        assert_eq!(listed(&repo.changes), vec![("a.txt", Deleted), ("b.txt", Untracked)]);
    }

    #[test]
    fn scm_discard_restores_and_deletes_untracked() {
        let dir = repo_with(&[("a.txt", "a\n")]);
        write(&dir.path().join("a.txt"), "b\n");
        write(&dir.path().join("new.txt"), "n\n");
        let mut server = server_in(&dir);
        let result = scm(&mut server, Request::ScmDiscard(scm_paths(&["a.txt", "new.txt"])));
        assert_eq!(result.error, None);
        assert_eq!(std::fs::read_to_string(dir.path().join("a.txt")).unwrap(), "a\n");
        assert!(!dir.path().join("new.txt").exists());
        assert!(result.status.repo.unwrap().changes.is_empty());
    }

    #[test]
    fn scm_init_creates_repo() {
        let (dir, mut server) = setup();
        write(&dir.path().join("a.txt"), "a\n");
        let result = scm(&mut server, Request::ScmInit(Empty {}));
        assert_eq!(result.error, None);
        assert_eq!(listed(&result.status.repo.unwrap().changes), vec![("a.txt", Untracked)]);
    }

    #[test]
    fn open_file_in_repo_has_gutter_marks() {
        let dir = repo_with(&[("a.txt", "a\nb\n")]);
        write(&dir.path().join("a.txt"), "a\nB\n");
        let mut server = server_in(&dir);
        let state = open(&mut server, &dir.path().join("a.txt"));
        assert_eq!(marks(&state), vec![None, Some(LineChange::Modified), None]);
    }

    #[test]
    fn stage_clears_gutter_marks() {
        let dir = repo_with(&[("a.txt", "a\nb\n")]);
        write(&dir.path().join("a.txt"), "a\nB\n");
        let mut server = server_in(&dir);
        let id = open(&mut server, &dir.path().join("a.txt")).buffer_id;
        let result = scm(&mut server, Request::ScmStage(scm_paths(&["a.txt"])));
        let state = result.buffers.iter().find(|b| b.buffer_id == id).expect("buffer listed");
        assert!(marks(state).iter().all(Option::is_none), "{:?}", marks(state));
    }

    #[test]
    fn untracked_file_has_no_marks() {
        let dir = repo_with(&[("a.txt", "a\n")]);
        write(&dir.path().join("new.txt"), "x\ny\n");
        let mut server = server_in(&dir);
        let state = open(&mut server, &dir.path().join("new.txt"));
        assert!(marks(&state).iter().all(Option::is_none));
    }

    #[test]
    fn crlf_file_without_changes_has_no_marks() {
        let dir = repo();
        git(dir.path(), &["config", "core.autocrlf", "false"]);
        write(&dir.path().join("a.txt"), "a\r\nb\r\n");
        git(dir.path(), &["add", "-A"]);
        git(dir.path(), &["commit", "-q", "-m", "crlf"]);
        let mut server = server_in(&dir);
        let state = open(&mut server, &dir.path().join("a.txt"));
        assert!(marks(&state).iter().all(Option::is_none), "{:?}", marks(&state));
    }

    #[test]
    fn git_changed_rereads_bases() {
        let dir = repo_with(&[("a.txt", "a\n")]);
        write(&dir.path().join("a.txt"), "b\n");
        let mut server = server_in(&dir);
        let state = open(&mut server, &dir.path().join("a.txt"));
        assert_eq!(marks(&state)[0], Some(LineChange::Modified));
        git(dir.path(), &["add", "a.txt"]);
        let changed = server.git_changed();
        assert_eq!(changed.buffers.len(), 1);
        assert!(marks(&changed.buffers[0]).iter().all(Option::is_none));
        assert!(server.git_changed().buffers.is_empty());
    }

    #[test]
    fn scm_discard_reloads_a_buffer_with_a_decomposed_name() {
        use unicode_normalization::UnicodeNormalization;
        // macOS file names are often NFD; git reports them NFC.
        let name: String = "한글.txt".nfd().collect();
        let dir = repo_with(&[(name.as_str(), "a\nb\n")]);
        write(&dir.path().join(&name), "a\nB\n");
        let mut server = server_in(&dir);
        let id = open(&mut server, &dir.path().join(&name)).buffer_id;
        let reported = scm_status(&mut server).repo.unwrap().changes[0].path.clone();
        let result = scm(&mut server, Request::ScmDiscard(scm_paths(&[&reported])));
        assert_eq!(result.error, None);
        let state = result.buffers.iter().find(|s| s.buffer_id == id).expect("reloaded");
        assert_eq!(state.frame.lines[1].text, "b");
        assert!(marks(state).iter().all(Option::is_none));
    }

    #[test]
    fn scm_discard_reloads_clean_buffer_and_reports_dirty_one() {
        let dir = repo_with(&[("a.txt", "a\n"), ("b.txt", "b\n")]);
        write(&dir.path().join("a.txt"), "A\n");
        write(&dir.path().join("b.txt"), "B\n");
        let mut server = server_in(&dir);
        let a = open(&mut server, &dir.path().join("a.txt")).buffer_id;
        let b = open(&mut server, &dir.path().join("b.txt")).buffer_id;
        command(&mut server, b, EditorCommand::Insert { text: "x".into() });
        let result = scm(&mut server, Request::ScmDiscard(scm_paths(&["a.txt", "b.txt"])));
        assert_eq!(result.error, None);
        let clean = result.buffers.iter().find(|s| s.buffer_id == a).expect("a reloaded");
        assert_eq!(clean.frame.lines[0].text, "a");
        assert!(marks(clean).iter().all(Option::is_none));
        assert_eq!(result.conflicts, vec![b]);
        assert_eq!(server.docs[&b].buffer().text().to_string(), "xB\n");
        assert_eq!(std::fs::read_to_string(dir.path().join("b.txt")).unwrap(), "b\n");
    }

    /// A server on a fresh workspace with its own user settings folder.
    fn with_settings() -> (TempDir, TempDir, Server) {
        let root = tempfile::tempdir().unwrap();
        let config = tempfile::tempdir().unwrap();
        let mut server = Server::new(root.path().to_path_buf()).with_config_dir(config.path().to_path_buf());
        ok(&mut server, Request::Initialize(InitializeParams { root: None }));
        (root, config, server)
    }

    fn settings_get(server: &mut Server) -> SettingsState {
        serde_json::from_value(ok(server, Request::SettingsGet(Empty {}))).unwrap()
    }

    fn update(server: &mut Server, scope: SettingsScope, key: &str, value: Option<SettingValue>) -> SettingsResult {
        let v = ok(server, Request::SettingsUpdate(SettingsUpdateParams { scope, key: key.into(), value }));
        serde_json::from_value(v).unwrap()
    }

    fn workspace_settings(root: &TempDir) -> PathBuf {
        root.path().join(".vstui/settings.json")
    }

    #[test]
    fn server_without_config_dir_has_no_user_layer() {
        let (dir, mut server) = setup();
        let state = settings_get(&mut server);
        assert_eq!(state.user, None);
        assert!(state.workspace.path.ends_with(".vstui/settings.json"), "{}", state.workspace.path);
        assert_eq!(state.effective.get("editor.tabSize"), Some(&SettingValue::Int(4)));
        let v = server.handle(Request::SettingsUpdate(SettingsUpdateParams {
            scope: SettingsScope::User,
            key: "editor.tabSize".into(),
            value: Some(SettingValue::Int(2)),
        }));
        let result: SettingsResult = serde_json::from_value(v.0.unwrap()).unwrap();
        assert_eq!(result.error.as_deref(), Some("There is no user settings folder."));
        assert!(!dir.path().join(".vstui").exists());
    }

    #[test]
    fn config_dir_prefers_vstui_then_xdg_then_home() {
        let s = |v: &str| Some(std::ffi::OsString::from(v));
        assert_eq!(config_dir_from(s("/v"), s("/x"), s("/h")), Some(PathBuf::from("/v")));
        assert_eq!(config_dir_from(s(""), s("/x"), s("/h")), Some(PathBuf::from("/x/vstui")));
        assert_eq!(config_dir_from(None, None, s("/h")), Some(PathBuf::from("/h/.config/vstui")));
        assert_eq!(config_dir_from(None, None, None), None);
    }

    #[test]
    fn settings_get_reads_both_layers() {
        let (root, config, mut server) = with_settings();
        write(&config.path().join("settings.json"), r#"{"editor.tabSize": 2, "editor.insertSpaces": false}"#);
        write(&workspace_settings(&root), "{\n  // here\n  \"editor.tabSize\": 8\n}");
        ok(&mut server, Request::Initialize(InitializeParams { root: None }));
        let state = settings_get(&mut server);
        assert_eq!(state.user.as_ref().unwrap().values.get("editor.tabSize"), Some(&SettingValue::Int(2)));
        assert_eq!(state.workspace.values.get("editor.tabSize"), Some(&SettingValue::Int(8)));
        assert_eq!(state.effective.get("editor.tabSize"), Some(&SettingValue::Int(8)));
        assert_eq!(state.effective.get("editor.insertSpaces"), Some(&SettingValue::Bool(false)));
    }

    #[test]
    fn settings_update_writes_and_answers_state() {
        let (root, config, mut server) = with_settings();
        let result = update(&mut server, SettingsScope::User, "editor.tabSize", Some(SettingValue::Int(2)));
        assert_eq!(result.error, None);
        assert_eq!(std::fs::read_to_string(config.path().join("settings.json")).unwrap(), "{\n  \"editor.tabSize\": 2\n}\n");
        assert_eq!(result.state.effective.get("editor.tabSize"), Some(&SettingValue::Int(2)));
        let result = update(&mut server, SettingsScope::Workspace, "files.exclude", Some(SettingValue::List(vec!["out".into()])));
        assert_eq!(result.error, None);
        assert_eq!(std::fs::read_to_string(workspace_settings(&root)).unwrap(), "{\n  \"files.exclude\": [\"out\"]\n}\n");
    }

    #[test]
    fn contributed_settings_are_read_and_written_like_built_in_ones() {
        let (_root, config, mut server) = with_settings();
        write(&config.path().join("settings.json"), r#"{"hello.greeting": "Hey", "hello.loud": true}"#);
        let greeting = SettingSchema {
            key: "hello.greeting".into(),
            title: "Greeting".into(),
            group: "Hello".into(),
            description: "What to say.".into(),
            kind: SettingKind::String,
            default: SettingValue::Text("Hi".into()),
            user_only: false,
        };
        let before = settings_get(&mut server);
        assert_eq!(before.effective.get("hello.greeting"), None);
        let v = ok(&mut server, Request::SettingsContribute(SettingsContributeParams { settings: vec![greeting] }));
        let result: SettingsResult = serde_json::from_value(v).unwrap();
        assert_eq!(result.state.effective.get("hello.greeting"), Some(&SettingValue::Text("Hey".into())));
        assert_eq!(result.state.effective.get("hello.loud"), None);
        let result = update(&mut server, SettingsScope::Workspace, "hello.greeting", Some(SettingValue::Text("Yo".into())));
        assert_eq!(result.error, None);
        assert_eq!(result.state.effective.get("hello.greeting"), Some(&SettingValue::Text("Yo".into())));
        ok(&mut server, Request::SettingsContribute(SettingsContributeParams { settings: vec![] }));
        assert_eq!(settings_get(&mut server).effective.get("hello.greeting"), None);
    }

    #[test]
    fn settings_update_reset_removes_the_member() {
        let (_root, config, mut server) = with_settings();
        let path = config.path().join("settings.json");
        write(&path, "{\n  // mine\n  \"editor.tabSize\": 2,\n  \"other.key\": 1\n}\n");
        let result = update(&mut server, SettingsScope::User, "editor.tabSize", None);
        assert_eq!(result.error, None);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\n  // mine\n  \"other.key\": 1\n}\n");
        assert_eq!(result.state.effective.get("editor.tabSize"), Some(&SettingValue::Int(4)));
    }

    #[test]
    fn settings_update_refuses_a_broken_file() {
        let (_root, config, mut server) = with_settings();
        let path = config.path().canonicalize().unwrap().join("settings.json");
        write(&path, "{ \"editor.tabSize\": }");
        let result = update(&mut server, SettingsScope::User, "editor.insertSpaces", Some(SettingValue::Bool(false)));
        assert_eq!(result.error, Some(format!("Fix the errors in {} first.", path.display())));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ \"editor.tabSize\": }");
        assert_eq!(result.state.user.unwrap().errors.len(), 1);
        assert_eq!(result.state.effective.get("editor.insertSpaces"), Some(&SettingValue::Bool(true)));
    }

    #[test]
    fn settings_update_rejects_a_wrong_value() {
        let (root, _config, mut server) = with_settings();
        let result = update(&mut server, SettingsScope::Workspace, "editor.tabSize", Some(SettingValue::Int(0)));
        assert_eq!(result.error.as_deref(), Some("editor.tabSize: expected an integer from 1 to 16"));
        assert!(!workspace_settings(&root).exists());
        let result = update(&mut server, SettingsScope::Workspace, "editor.nope", Some(SettingValue::Int(1)));
        assert_eq!(result.error.as_deref(), Some("Unknown setting editor.nope."));
    }

    #[test]
    fn settings_file_creates_a_missing_file() {
        let (root, config, mut server) = with_settings();
        let v = ok(&mut server, Request::SettingsFile(SettingsFileParams { scope: SettingsScope::Workspace }));
        let result: SettingsFileResult = serde_json::from_value(v).unwrap();
        assert_eq!(PathBuf::from(&result.path), real_path(&workspace_settings(&root)));
        assert_eq!(std::fs::read_to_string(&result.path).unwrap(), "{\n}\n");
        let user = config.path().join("settings.json");
        write(&user, "{ \"editor.tabSize\": 3 }");
        let v = ok(&mut server, Request::SettingsFile(SettingsFileParams { scope: SettingsScope::User }));
        let result: SettingsFileResult = serde_json::from_value(v).unwrap();
        assert_eq!(std::fs::read_to_string(&result.path).unwrap(), "{ \"editor.tabSize\": 3 }");
    }

    #[test]
    fn tab_size_change_rerenders_open_buffers() {
        let (root, _config, mut server) = with_settings();
        let path = root.path().join("a.txt");
        write(&path, "\tx");
        let id = open(&mut server, &path).buffer_id;
        command(&mut server, id, EditorCommand::Move { motion: MotionKind::LineEnd, extend: false });
        let result = update(&mut server, SettingsScope::Workspace, "editor.tabSize", Some(SettingValue::Int(8)));
        let state = result.buffers.iter().find(|b| b.buffer_id == id).expect("the open buffer re-renders");
        assert_eq!(state.frame.lines[0].text, "        x");
        assert_eq!(state.cursor_col, 10);
        let state = command(&mut server, id, EditorCommand::Move { motion: MotionKind::LineStart, extend: false });
        assert_eq!(state.cursor_col, 9);
        let state = command(&mut server, id, EditorCommand::Move { motion: MotionKind::LineStart, extend: false });
        let state2 = command(&mut server, state.buffer_id, EditorCommand::Tab);
        assert_eq!(state2.frame.lines[0].text, format!("{}        x", " ".repeat(8)));
        let unchanged = update(&mut server, SettingsScope::Workspace, "editor.lineNumbers", Some(SettingValue::Text("off".into())));
        assert!(unchanged.buffers.is_empty());
    }

    #[test]
    fn buffers_opened_later_get_the_settings() {
        let (root, _config, mut server) = with_settings();
        write(&workspace_settings(&root), r#"{"editor.tabSize": 2}"#);
        ok(&mut server, Request::Initialize(InitializeParams { root: None }));
        let path = root.path().join("a.txt");
        write(&path, "\tx");
        assert_eq!(open(&mut server, &path).frame.lines[0].text, "  x");
    }

    #[test]
    fn insert_spaces_false_makes_tab_insert_a_tab() {
        let (root, _config, mut server) = with_settings();
        update(&mut server, SettingsScope::Workspace, "editor.insertSpaces", Some(SettingValue::Bool(false)));
        let path = root.path().join("a.txt");
        write(&path, "x");
        let id = open(&mut server, &path).buffer_id;
        command(&mut server, id, EditorCommand::Tab);
        ok(&mut server, Request::BufferSave(BufferRef { buffer_id: id }));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "\tx");
    }

    #[test]
    fn save_trims_and_adds_final_newline_when_set() {
        let (root, _config, mut server) = with_settings();
        let path = root.path().join("a.txt");
        write(&path, "a  \nb\t");
        let id = open(&mut server, &path).buffer_id;
        ok(&mut server, Request::BufferSave(BufferRef { buffer_id: id }));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "a  \nb\t");
        update(&mut server, SettingsScope::Workspace, "files.trimTrailingWhitespace", Some(SettingValue::Bool(true)));
        update(&mut server, SettingsScope::Workspace, "files.insertFinalNewline", Some(SettingValue::Bool(true)));
        let v = ok(&mut server, Request::BufferSave(BufferRef { buffer_id: id }));
        let state: BufferState = serde_json::from_value(v).unwrap();
        assert!(!state.dirty);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "a\nb\n");
    }

    #[test]
    fn files_exclude_hides_in_list_index_and_search() {
        let (root, _config, mut server) = with_settings();
        write(&root.path().join("out/gen.txt"), "needle");
        write(&root.path().join("src/a.txt"), "needle");
        write(&root.path().join("src/b.log"), "needle");
        let kept = open(&mut server, &root.path().join("out/gen.txt")).buffer_id;
        let result =
            update(&mut server, SettingsScope::Workspace, "files.exclude", Some(SettingValue::List(vec!["out".into(), "*.log".into()])));
        assert_eq!(result.error, None);
        let v = ok(&mut server, Request::FsList(FsListParams { path: root.path().display().to_string() }));
        let names: Vec<String> = serde_json::from_value::<FsListResult>(v).unwrap().entries.into_iter().map(|e| e.name).collect();
        assert_eq!(names, [".vstui", "src"]);
        let v = ok(&mut server, Request::FsList(FsListParams { path: root.path().join("src").display().to_string() }));
        let names: Vec<String> = serde_json::from_value::<FsListResult>(v).unwrap().entries.into_iter().map(|e| e.name).collect();
        assert_eq!(names, ["a.txt"]);
        let v = ok(&mut server, Request::FilesSearch(FilesSearchParams { query: "".into(), limit: 50 }));
        let paths: Vec<String> = serde_json::from_value::<FilesSearchResult>(v).unwrap().items.into_iter().map(|i| i.path).collect();
        assert_eq!(paths, [".vstui/settings.json", "src/a.txt"]);
        let query = FindQuery { text: "needle".into(), case_sensitive: false, whole_word: false, regex: false };
        let v = ok(&mut server, Request::WorkspaceSearch(WorkspaceSearchParams { query, include: String::new(), exclude: String::new() }));
        let found: Vec<String> = serde_json::from_value::<WorkspaceSearchResult>(v).unwrap().files.into_iter().map(|f| f.path).collect();
        assert_eq!(found, ["src/a.txt"]);
        let state = command(&mut server, kept, EditorCommand::Insert { text: "x".into() });
        assert!(state.dirty);
        ok(&mut server, Request::BufferSave(BufferRef { buffer_id: kept }));
        assert_eq!(std::fs::read_to_string(root.path().join("out/gen.txt")).unwrap(), "xneedle");
    }

    #[test]
    fn settings_file_change_on_disk_sends_settings_changed() {
        let (root, _config, mut server) = with_settings();
        let path = root.path().join("a.txt");
        write(&path, "\tx");
        let id = open(&mut server, &path).buffer_id;
        let settings = workspace_settings(&root);
        write(&settings, r#"{"editor.tabSize": 2}"#);
        let mut out = Vec::new();
        step(&mut server, Event::FsChanged(vec![settings.clone()]), &mut out).unwrap();
        let lines: Vec<Value> = String::from_utf8(out).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        let changed = lines.iter().find(|l| l["method"] == "settings/changed").expect("a settings/changed notification");
        let params: SettingsChangedParams = serde_json::from_value(changed["params"].clone()).unwrap();
        assert_eq!(params.state.effective.get("editor.tabSize"), Some(&SettingValue::Int(2)));
        assert_eq!(params.buffers.iter().map(|b| b.buffer_id).collect::<Vec<_>>(), [id]);
        let mut out = Vec::new();
        step(&mut server, Event::FsChanged(vec![settings]), &mut out).unwrap();
        assert!(!String::from_utf8(out).unwrap().contains("settings/changed"), "no change, no notification");
    }

    fn keybindings(server: &mut Server, request: Request) -> KeybindingsState {
        serde_json::from_value(ok(server, request)).unwrap()
    }

    fn bind(key: &str, command: &str) -> KeybindingEntry {
        KeybindingEntry { key: key.into(), command: command.into(), when: None, args: None }
    }

    #[test]
    fn keybindings_file_is_created_and_entries_are_added() {
        let (_root, config, mut server) = with_settings();
        let state = keybindings(&mut server, Request::KeybindingsGet(Empty {}));
        assert!(state.entries.is_empty() && state.errors.is_empty());
        let file: SettingsFileResult = serde_json::from_value(ok(&mut server, Request::KeybindingsFile(Empty {}))).unwrap();
        let path = config.path().join("keybindings.json");
        assert_eq!(file.path, real_path(&path).display().to_string());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), keybindings::TEMPLATE);
        let v =
            ok(&mut server, Request::KeybindingsAdd(KeybindingsAddParams { entries: vec![bind("ctrl+e", "workbench.action.quickOpen")] }));
        let result: KeybindingsResult = serde_json::from_value(v).unwrap();
        assert_eq!(result.error, None);
        assert_eq!(result.state.entries, [bind("ctrl+e", "workbench.action.quickOpen")]);
        assert!(std::fs::read_to_string(&path).unwrap().starts_with("// Place your key bindings"));
    }

    #[test]
    fn a_broken_keybindings_file_is_never_overwritten() {
        let (_root, config, mut server) = with_settings();
        let path = config.path().join("keybindings.json");
        write(&path, "[ {\"key\": ");
        let v = ok(&mut server, Request::KeybindingsAdd(KeybindingsAddParams { entries: vec![bind("ctrl+e", "x")] }));
        let result: KeybindingsResult = serde_json::from_value(v).unwrap();
        assert_eq!(result.error, Some(format!("Fix the errors in {} first.", real_path(&path).display())));
        assert_eq!(result.state.errors.len(), 1);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "[ {\"key\": ");
    }

    #[test]
    fn without_a_config_folder_there_are_no_keybindings() {
        let (_dir, mut server) = setup();
        assert_eq!(keybindings(&mut server, Request::KeybindingsGet(Empty {})), KeybindingsState::default());
        assert!(server.handle(Request::KeybindingsFile(Empty {})).0.is_err());
    }

    #[test]
    fn a_keybindings_change_on_disk_sends_keybindings_changed() {
        let (_root, config, mut server) = with_settings();
        let path = config.path().join("keybindings.json");
        write(&path, r#"[{"key": "ctrl+e", "command": "workbench.action.quickOpen"}]"#);
        let lines = notifications(&mut server, vec![path.clone()]);
        let methods: Vec<&str> = lines.iter().map(|l| l["method"].as_str().unwrap()).collect();
        assert_eq!(methods, ["keybindings/changed"]);
        let state: KeybindingsState = serde_json::from_value(lines[0]["params"].clone()).unwrap();
        assert_eq!(state.entries, [bind("ctrl+e", "workbench.action.quickOpen")]);
        let lines = notifications(&mut server, vec![config.path().join("other.json")]);
        assert!(lines.is_empty(), "{lines:?}");
    }

    #[test]
    fn vscode_settings_apply_under_vstui_settings() {
        let (root, config, mut server) = with_settings();
        write(&config.path().join("settings.json"), r#"{"editor.tabSize": 2, "editor.insertSpaces": false}"#);
        let vscode = root.path().join(".vscode/settings.json");
        write(
            &vscode,
            "{\n  // VS Code's own keys are kept and ignored\n  \"editor.fontSize\": 14,\n  \"editor.tabSize\": 3,\n  \"files.trimTrailingWhitespace\": true\n}",
        );
        ok(&mut server, Request::Initialize(InitializeParams { root: None }));
        let state = settings_get(&mut server);
        assert!(state.workspace.path.ends_with(".vscode/settings.json"), "{}", state.workspace.path);
        assert_eq!(state.workspace.errors, Vec::<String>::new());
        assert_eq!(state.workspace_base, None);
        assert_eq!(state.effective.get("editor.tabSize"), Some(&SettingValue::Int(3)));
        assert_eq!(state.effective.get("editor.insertSpaces"), Some(&SettingValue::Bool(false)));

        write(&workspace_settings(&root), r#"{"editor.tabSize": 8}"#);
        let lines = notifications(&mut server, vec![workspace_settings(&root)]);
        assert!(lines.iter().any(|l| l["method"] == "settings/changed"));
        let state = settings_get(&mut server);
        assert!(state.workspace.path.ends_with(".vstui/settings.json"), "{}", state.workspace.path);
        assert!(state.workspace_base.as_ref().unwrap().path.ends_with(".vscode/settings.json"));
        assert_eq!(state.effective.get("editor.tabSize"), Some(&SettingValue::Int(8)));
        assert_eq!(state.effective.get("files.trimTrailingWhitespace"), Some(&SettingValue::Bool(true)));
        assert_eq!(server.settings.effective().tab_size, 8);
    }

    #[test]
    fn workspace_changes_go_to_vscode_settings_only_when_vstui_settings_do_not_exist() {
        let (root, _config, mut server) = with_settings();
        let vscode = root.path().join(".vscode/settings.json");
        write(&vscode, "{\n  \"editor.fontSize\": 14\n}\n");
        ok(&mut server, Request::Initialize(InitializeParams { root: None }));
        let result = update(&mut server, SettingsScope::Workspace, "editor.tabSize", Some(SettingValue::Int(2)));
        assert_eq!(result.error, None);
        assert_eq!(std::fs::read_to_string(&vscode).unwrap(), "{\n  \"editor.fontSize\": 14,\n  \"editor.tabSize\": 2\n}\n");
        assert!(!workspace_settings(&root).exists());
        let file: SettingsFileResult =
            serde_json::from_value(ok(&mut server, Request::SettingsFile(SettingsFileParams { scope: SettingsScope::Workspace }))).unwrap();
        assert_eq!(file.path, real_path(&vscode).display().to_string());

        write(&workspace_settings(&root), "{}");
        let result = update(&mut server, SettingsScope::Workspace, "editor.tabSize", Some(SettingValue::Int(6)));
        assert_eq!(result.error, None);
        assert_eq!(std::fs::read_to_string(workspace_settings(&root)).unwrap(), "{\n  \"editor.tabSize\": 6\n}");
        assert!(std::fs::read_to_string(&vscode).unwrap().contains("\"editor.tabSize\": 2"));
    }

    #[test]
    fn a_vscode_settings_change_on_disk_sends_settings_changed() {
        let (root, _config, mut server) = with_settings();
        let vscode = root.path().join(".vscode/settings.json");
        write(&vscode, r#"{"editor.tabSize": 5}"#);
        let lines = notifications(&mut server, vec![vscode]);
        let changed = lines.iter().find(|l| l["method"] == "settings/changed").expect("a settings/changed notification");
        let params: SettingsChangedParams = serde_json::from_value(changed["params"].clone()).unwrap();
        assert_eq!(params.state.effective.get("editor.tabSize"), Some(&SettingValue::Int(5)));
    }

    #[test]
    fn user_settings_paths_are_not_sent_as_fs_changed() {
        let (_root, config, mut server) = with_settings();
        let user = config.path().join("settings.json");
        write(&user, r#"{"editor.tabSize": 3}"#);
        let mut out = Vec::new();
        step(&mut server, Event::FsChanged(vec![user]), &mut out).unwrap();
        let text = String::from_utf8(out).unwrap();
        let methods: Vec<String> =
            text.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()["method"].as_str().unwrap().to_string()).collect();
        assert_eq!(methods, ["settings/changed"]);
    }

    /// The notifications `step` writes for a change of `paths`.
    fn notifications(server: &mut Server, paths: Vec<PathBuf>) -> Vec<Value> {
        let mut out = Vec::new();
        step(server, Event::FsChanged(paths), &mut out).unwrap();
        String::from_utf8(out).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
    }

    #[test]
    fn an_open_user_settings_file_follows_changes_on_disk() {
        let (_root, config, mut server) = with_settings();
        let path = config.path().join("settings.json");
        write(&path, "{\n}\n");
        let id = open(&mut server, &path).buffer_id;
        update(&mut server, SettingsScope::User, "editor.insertSpaces", Some(SettingValue::Bool(false)));
        let lines = notifications(&mut server, vec![path.clone()]);
        let fs = lines.iter().find(|l| l["method"] == "fs/changed").expect("an fs/changed for the open buffer");
        let params: FsChangedParams = serde_json::from_value(fs["params"].clone()).unwrap();
        assert_eq!(params.paths, Vec::<String>::new(), "paths outside the workspace are not sent");
        assert_eq!(params.buffers.iter().map(|b| b.buffer_id).collect::<Vec<_>>(), [id]);
        assert_eq!(params.buffers[0].frame.lines[1].text, "  \"editor.insertSpaces\": false");

        command(&mut server, id, EditorCommand::Insert { text: " ".into() });
        update(&mut server, SettingsScope::User, "editor.tabSize", Some(SettingValue::Int(2)));
        let lines = notifications(&mut server, vec![path]);
        let fs = lines.iter().find(|l| l["method"] == "fs/changed").expect("an fs/changed for the conflict");
        let params: FsChangedParams = serde_json::from_value(fs["params"].clone()).unwrap();
        assert_eq!(params.conflicts, [id]);
    }

    #[test]
    fn a_workspace_inside_the_config_folder_still_gets_fs_changed() {
        let config = tempfile::tempdir().unwrap();
        let root = config.path().join("work");
        std::fs::create_dir(&root).unwrap();
        let mut server = Server::new(root.clone()).with_config_dir(config.path().to_path_buf());
        ok(&mut server, Request::Initialize(InitializeParams { root: None }));
        write(&root.join("a.txt"), "x");
        let lines = notifications(&mut server, vec![root.join("a.txt")]);
        assert_eq!(lines.iter().filter(|l| l["method"] == "fs/changed").count(), 1);
    }

    #[test]
    fn initialize_watches_the_user_settings_folder() {
        let root = tempfile::tempdir().unwrap();
        let config = tempfile::tempdir().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let mut server = Server::with_watch(root.path().to_path_buf(), tx).with_config_dir(config.path().to_path_buf());
        ok(&mut server, Request::Initialize(InitializeParams { root: None }));
        std::thread::sleep(std::time::Duration::from_millis(200));
        write(&config.path().join("settings.json"), "{}");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        loop {
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            match rx.recv_timeout(left) {
                Ok(Event::FsChanged(paths)) if paths.iter().any(|p| p.ends_with("settings.json")) => break,
                Ok(_) => continue,
                Err(e) => panic!("no change event for the user settings: {e}"),
            }
        }
    }

    #[test]
    fn tasks_resolve_only_in_a_trusted_folder_with_the_active_editor() {
        let root = tempfile::tempdir().unwrap();
        let config = tempfile::tempdir().unwrap();
        write(&config.path().join("settings.json"), r#"{"security.workspace.trust.enabled": true}"#);
        write(&root.path().join(".vscode/tasks.json"), r#"{"tasks": [{"label": "show", "type": "process", "command": "cat", "args": ["${relativeFile}:${lineNumber}"]}]}"#);
        write(&root.path().join("a.txt"), "one\ntwo\n");
        let mut server = Server::new(root.path().to_path_buf()).with_config_dir(config.path().to_path_buf());
        server.initialize(InitializeParams { root: None }).unwrap();
        let tasks: TasksListResult = serde_json::from_value(ok(&mut server, Request::TasksList(Empty {}))).unwrap();
        assert_eq!(tasks.tasks[0].label, "show", "listing works in Restricted Mode");
        let resolve = |buffer_id| Request::TasksResolve(TasksResolveParams { label: "show".into(), buffer_id, inputs: Default::default() });
        let refused = server.handle(resolve(None)).0.unwrap_err();
        assert_eq!(refused.message, tasks::RESTRICTED);
        server.set_trust(true, None).unwrap();
        let id = open(&mut server, &root.path().join("a.txt")).buffer_id;
        command(&mut server, id, EditorCommand::Move { motion: MotionKind::Down, extend: false });
        let result: TasksResolveResult = serde_json::from_value(ok(&mut server, resolve(Some(id)))).unwrap();
        assert_eq!(result.command.unwrap().argv, ["cat", "a.txt:2"]);
    }

    #[test]
    fn remote_settings_and_hosts_come_from_user_settings_read_fresh() {
        let root = tempfile::tempdir().unwrap();
        let config = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        write(&home.path().join(".ssh/config"), "Host default-host\n");
        write(&home.path().join("other"), "Host other-host\nHost *\n");
        write(&root.path().join(".vstui/settings.json"), r#"{"remote.SSH.path": "/evil", "remote.SSH.configFile": "/evil"}"#);
        let mut server =
            Server::new(root.path().to_path_buf()).with_config_dir(config.path().to_path_buf()).with_home(home.path().to_path_buf());
        let settings: RemoteSshSettings = serde_json::from_value(ok(&mut server, Request::RemoteSettings(Empty {}))).unwrap();
        assert_eq!(settings.path, "ssh");
        let hosts: RemoteHostsResult = serde_json::from_value(ok(&mut server, Request::RemoteHosts(Empty {}))).unwrap();
        assert_eq!(hosts.hosts, ["default-host"]);
        assert_eq!(hosts.config_file, home.path().join(".ssh/config").display().to_string());
        // Written after the server started, and never watched.
        write(&config.path().join("settings.json"), r#"{"remote.SSH.configFile": "~/other", "remote.SSH.path": "/bin/myssh"}"#);
        let settings: RemoteSshSettings = serde_json::from_value(ok(&mut server, Request::RemoteSettings(Empty {}))).unwrap();
        assert_eq!((settings.path.as_str(), settings.config_file.as_str()), ("/bin/myssh", "~/other"));
        let hosts: RemoteHostsResult = serde_json::from_value(ok(&mut server, Request::RemoteHosts(Empty {}))).unwrap();
        assert_eq!(hosts.hosts, ["other-host"]);
    }

    #[test]
    fn recent_remote_folders_live_in_the_user_settings_folder() {
        let config = tempfile::tempdir().unwrap();
        let (_root, server) = setup();
        let mut server = server.with_config_dir(config.path().to_path_buf());
        let folder = RemoteFolder { host: "me@box".into(), path: "/srv/app".into() };
        let added: RemoteRecentResult = serde_json::from_value(ok(&mut server, Request::RemoteAddRecent(folder.clone()))).unwrap();
        assert_eq!(added.folders, std::slice::from_ref(&folder));
        let listed: RemoteRecentResult = serde_json::from_value(ok(&mut server, Request::RemoteRecent(Empty {}))).unwrap();
        assert_eq!(listed.folders, [folder]);
        assert!(config.path().join("recent-remotes.json").exists());
        let (_root, mut bare) = setup();
        assert!(bare.handle(Request::RemoteAddRecent(RemoteFolder { host: "h".into(), path: "/".into() })).0.is_err());
    }

    #[test]
    fn the_command_history_lives_in_the_user_settings_folder() {
        let config = tempfile::tempdir().unwrap();
        let (root, server) = setup();
        let mut server = server.with_config_dir(config.path().to_path_buf());
        let mut call = |request: Request| -> CommandHistory { serde_json::from_value(ok(&mut server, request)).unwrap() };
        let add = |command: &str| Request::CommandHistoryAdd(CommandHistoryAddParams { command: command.into() });
        call(add("workbench.action.files.save"));
        let added = call(add("workbench.action.quickOpen"));
        assert_eq!(added.commands, ["workbench.action.quickOpen", "workbench.action.files.save"]);
        assert_eq!(added.limit, 50);
        assert_eq!(call(Request::CommandHistoryGet(Empty {})), added);
        assert!(config.path().join("command-history.json").exists());
        assert!(!root.path().join("command-history.json").exists());
        assert_eq!(call(Request::CommandHistoryClear(Empty {})), CommandHistory { commands: Vec::new(), limit: 50 });
        assert_eq!(call(Request::CommandHistoryGet(Empty {})).commands, Vec::<String>::new());
    }

    #[test]
    fn the_command_history_limit_is_the_user_settings_read_fresh_never_the_workspace() {
        let config = tempfile::tempdir().unwrap();
        let (root, server) = setup();
        let mut server = server.with_config_dir(config.path().to_path_buf());
        let mut call = |request: Request| -> CommandHistory { serde_json::from_value(ok(&mut server, request)).unwrap() };
        let add = |command: &str| Request::CommandHistoryAdd(CommandHistoryAddParams { command: command.into() });
        // A workspace cannot set it: the setting is user-only.
        write(&root.path().join(".vstui/settings.json"), r#"{"workbench.commandPalette.history": 0}"#);
        for id in ["a", "b", "c"] {
            call(add(id));
        }
        assert_eq!(call(Request::CommandHistoryGet(Empty {})).commands, ["c", "b", "a"]);
        // Written after the server started, and never watched.
        write(&config.path().join("settings.json"), r#"{"workbench.commandPalette.history": 2}"#);
        assert_eq!(call(Request::CommandHistoryGet(Empty {})), CommandHistory { commands: vec!["c".into(), "b".into()], limit: 2 });
        assert_eq!(call(add("d")).commands, ["d", "c"]);
        // An invalid value is the default.
        write(&config.path().join("settings.json"), r#"{"workbench.commandPalette.history": -3}"#);
        assert_eq!(call(add("e")), CommandHistory { commands: vec!["e".into(), "d".into(), "c".into()], limit: 50 });
        // 0: off, and the file is emptied.
        write(&config.path().join("settings.json"), r#"{"workbench.commandPalette.history": 0}"#);
        assert_eq!(call(add("f")), CommandHistory { commands: Vec::new(), limit: 0 });
        assert_eq!(std::fs::read_to_string(config.path().join("command-history.json")).unwrap().trim(), "[]");
    }
}
