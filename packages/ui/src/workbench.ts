// The whole window: layout, open tabs, focus and key routing.

import { BoxRenderable, type CliRenderer, type KeyEvent, type PasteEvent } from "@opentui/core"
import type {
  AgentModels,
  AgentsEventParams,
  BufferState,
  EditorCommand,
  FindAction,
  FsChangedParams,
  KeybindingsState,
  RemoteFolder,
  ScmChange,
  ScmResult,
  ScmStatus,
  SettingsLayer,
  SettingsScope,
  SettingsState,
  SettingValue,
} from "@vstui/protocol"
import { existsSync, lstatSync, mkdirSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { AgentsView, clean, type AgentsIntent } from "./agents-view"
import { releaseLabels, type AppRelease } from "./app-updates"
import { MAX_THEME_RESPONSE, themePrompt, themeResponse, type GeneratedTheme } from "./agent-theme"
import { projectColor } from "./project-icons"
import { iconPrompt, iconResponse, iconSlots, iconText, type IconSlot } from "./agent-icons"
import { runComputerUse } from "./computer-use"
import { ModelUsageReader, type ModelUsage } from "./model-usage"
import { ClaudeUsage, readClaudeUsage } from "./claude-usage"
import { readProviderCatalog } from "./provider-models"
import { installedVersion, providerCommands, providerProgram } from "./provider-cli"
import type { ProviderUpdates } from "./provider-updates"
import { builtinProviders, isAgentProvider, supportsAgentOptions, supportsWorkers, type BuiltinProvider } from "./agent-providers"
import { antigravityProgram, readAntigravityUsage } from "./antigravity-usage"
import { DetailSidebar } from "./detail-sidebar"
import { UsageDetails } from "./usage-details"
import { setWorkspaceFont, workspaceFonts } from "./workspace-graphic"
import { parseAppearance } from "./workspace-layout"
import { pickMenu, type Item as MenuItem } from "./menu-host"
import { WorkspaceSettings } from "./workspace-settings"
import { ArcadeView } from "./arcade/view"
import { activeUsage, confirmProviderUpdate, providerName as usageProviderName, showAccounts, signInCommand } from "./accounts-ui"
import { ProviderAccounts } from "./provider-accounts"
import { Projects, projectPath, type Project } from "./projects"
import { Onboarding } from "./onboarding"
import { ReferenceSearch, referenceQuery, type SkillEnvironment } from "./chat-references"
import { projectTabs } from "./project-tabs"
import { showProjectFolders, showProjects, type ProjectHost } from "./projects-ui"
import { themeSwatch } from "./theme-swatch"
import { themePresets, themeVariants } from "./theme-presets"
import { ChatTabs } from "./chat-tabs"
import { APPEARANCE_KEY, appearance, defaults as chatDefaults } from "./chat-appearance"
import { ChatImages, imageMenu } from "./chat-images"
import { ChatFiles } from "./chat-files"
import { finishQuestion, type ChatQuestion } from "./chat-question"
import { slashItems } from "./slash-commands"
import type { AgentOptions } from "@vstui/protocol"
import { AgentTeam, readOnlyTeam, teamPlan } from "./agent-team"
import { chatContext, restoreChatContext } from "./chat-context"
import { ChatVoice } from "./chat-voice"
import { committedKey, inputSourceKey, switchInputSource } from "./input-source"
import { approvalMenu, confirmAgentOptions, customModel, modelChoices, savedAgentOptions } from "./model-options"
import { ComposerMenu } from "./composer-menu"
import { ModelPicker } from "./model-picker"
import { ChatHistory, savedSession } from "./chat-history"
import { readPullRequest, reportedPullRequest, type ReadPullRequest } from "./pull-request"
import { nextQueuedChat, previewMessage, type ChatRequest, type QueuedMessage } from "./chat-queue"
import { isChatTitle } from "./chat-title"
import { ChatLayout } from "./chat-layout"
import { ChatPanes } from "./chat-panes"
import type { SavedLayout } from "./saved-layouts"
import { dropTab, parentSplit, resizeSplit, type SplitDirection } from "./split-tree"
import { Chat, Conversations, ProjectHeader, UsageBar, WorkspaceNav, tabTitle, type WorkspaceAction } from "./agent-workspace"
import { isChatNewline } from "./line-input"
import {
  userTheme,
  userThemes,
  themeTemplate,
  workspaceThemes,
  extensionThemes,
  fallbackTheme,
  findTheme,
  loadTheme,
  themeItems,
  themeSettingName,
  themeSettingValue,
  type LoadedTheme,
  type ThemeInfo,
} from "./color-theme"
import { CommandHistory } from "./command-history"
import { COMMANDS, commandById, commandItems, commandSpec, localTitle, type Action, type Command } from "./commands"
import type { DebugIntent } from "./debug-commands"
import { DebugUi } from "./debug-ui"
import { DebugToolbar, DebugView } from "./debug-view"
import { ExtensionsModel, ExtensionsView, type ExtensionsIntent } from "./extensions-view"
import { processLauncher, type HostLauncher } from "./extensions/client"
import type { ExtensionInfo } from "./extensions/protocol"
import { ExtensionsService, type PickRequest, type WorkbenchPort } from "./extensions/service"
import { extensionsDir } from "./extensions/store"
import { hostError, remotePathError, type LaunchTarget } from "./cli"
import { availableLocales, currentLocale, ENGLISH, localeName, LOCALES, plural, t, upper } from "./l10n"
import { argvPath, readArgvLocale, resolveLocale, SYSTEM_LOCALE, writeArgvLocale } from "./locale"
import { EditorGroup } from "./editor-group"
import { EditorView } from "./editor-view"
import { FileTree } from "./file-tree"
import { FIND_WIDTH, FindModel, FindWidget, type FindIntent } from "./find-widget"
import { compileBindings, defaultBindings, KeyResolver, keyLabelOf, type Binding } from "./keybindings"
import {
  editorAction,
  explorerAction,
  type EditorAction,
  type ExplorerAction,
  type GlobalAction,
  type KeyInput,
  type BreadcrumbsCommand,
  type LanguageCommand,
  type MarkdownCommand,
  type OutlineCommand,
  type TerminalCommand,
} from "./keymap"
import { chordLabel, chordOf, sameChord } from "./keys"
import type { WorkspaceSymbolSet } from "./language-providers"
import { LanguageUi } from "./language"
import { languageName } from "./languages"
import { markdownProvider, readMarkdownText } from "./markdown-language"
import { clipboardPng, isArtworkPath, type InlinePicture } from "./chat-artwork"
import { pasteShortcut, workspaceClipboard, type Clipboard } from "./workspace-clipboard"
import { ChatRemoteImages } from "./chat-remote-images"
import { isMarkdownPath, lineFragment, resolveLink, slugMatches } from "./markdown-links"
import { diffTitle, type DiffCommand, type DiffTab } from "./diff-editor"
import { DiffView } from "./diff-view"
import { DOUBLE_CLICK_MS, MarkdownPreview, PreviewView } from "./markdown-preview"
import { lineForRow, markdownHeadings } from "./markdown-render"
import { WorkspaceMarkdown } from "./workspace-markdown"
import { MarkdownUi } from "./markdown-ui"
import { openWithSystem } from "./open-external"
import { PanelView, type PanelEvents } from "./panel"
import {
  ActivityBar,
  ExplorerView,
  iconSet,
  nerdIcons,
  PlaceholderView,
  SIDEBAR_WIDTH,
  StatusBar,
  TabBar,
  viewTitle,
  type ActivityTile,
  hiddenViews,
  viewName,
  type Icons,
  type SidebarView,
  type StatusMessage,
} from "./panels"
import { fileItem, filterItems, PICKER_WIDTH, PickerModel, PickerView, symbolItem, type PickerIntent, type PickerItem, type Prompt } from "./picker"
import type { SymbolItem } from "@vstui/protocol"
import { machineStatus, RemoteModel, RemoteView, type RemoteIntent } from "./remote-view"
import { BreadcrumbsBar, breadcrumbSegments, type BreadcrumbsPathSetting } from "./breadcrumbs"
import { FoldingRangeSource } from "./folding-ranges"
import { OutlineModel, symbolIcon } from "./outline"
import { DocumentSymbols, plainName, symbolPath } from "./symbols"
import type { RpcClient } from "./rpc"
import {
  badgeCount,
  branchLabel,
  decorations,
  discardQuestion,
  ScmModel,
  ScmView,
  type ScmAction,
  type ScmIntent,
} from "./scm-view"
import { replaceQuestion, SearchModel, SearchView, type SearchIntent } from "./search-view"
import { SettingsModel, SettingsView, type SettingsIntent } from "./settings-view"
import { applyTheme, color, currentTheme, theme } from "./theme"
import { bindingFilter, contextKeys, keybindingErrors, KeyRecorder, recordedEntries, shortcutItems } from "./workbench-keys"
import { TerminalUi } from "./terminal-ui"
import { bindTerminalSelection, drawTerminalScreen } from "./terminal"
import { SnippetsUi } from "./snippets-ui"
import type { TaskTerminal, TaskTerminalSpec } from "./task-runner"
import { TasksUi } from "./tasks-ui"
import { WorkspaceTrust } from "./trust"

export type { Clipboard } from "./workspace-clipboard"

export type WorkbenchOptions = {
  onQuit: () => void
  updates?: { readonly release?: AppRelease; setAutomatic(enabled: boolean): void; runNow(): void }
  readPullRequest?: ReadPullRequest
  providerUpdates?: ProviderUpdates
  projectChats?: Map<string, Conversations>
  maxConcurrentChats?: number
  agentResume?: boolean
  /** Only the local launcher provides this path. Never take it from the remote server. */
  remoteConfigDir?: string
  onboarding?: Onboarding
  skillEnv?: SkillEnvironment
  initialChatId?: string
  projectTab?: "active" | "new"
  switchInputSource?: typeof switchInputSource
  /** Override the UI's local clipboard and terminal fallback. */
  clipboard?: Clipboard
  /** Activity bar icons; see `iconSet`. */
  icons?: Icons
  /** Where extensions live and how their host starts; `false` runs none.
   * By default: `VSTUI_EXTENSIONS_DIR` or ~/.vstui/extensions, and a host
   * process that logs to the temp folder. */
  extensions?: { dir: string; launcher: HostLauncher } | false
  /** Asks the app to show another folder in this terminal: one on a remote
   * host, or the local folder. Unsaved changes were saved or dropped first. */
  onSwitch?: (target: LaunchTarget) => void
  /** While the remote connection is being restored: tries now. */
  onReconnectNow?: () => void
  /** The folder this window shows on a remote host; absent for a local window. */
  remote?: RemoteFolder | null
  /** The server on this machine: SSH hosts, recent remote folders. By
   * default the window's own server. */
  local?: RpcClient
  /** Runs tasks' programs. By default each runs in a terminal of the panel. */
  taskTerminal?: TaskTerminal
  /** Opens a web or mail link the user chose to open from a Markdown
   * preview; false when it could not. By default the system's opener. */
  openExternal?: (url: string) => boolean
  /** Asks the app to show this folder again in a new window in the display
   * language `locale`, with `open`'s files (Configure Display Language).
   * Unsaved changes were saved or dropped first. */
  onRestart?: (locale: string, open: OpenEditors) => void
  /** The argv.json Configure Display Language writes; see `argvPath`. */
  argvFile?: string
}

/** The files a window opens at start, in tab order, and the active one. */
export type OpenEditors = { files: string[]; active: string | null; home?: boolean; diff?: { original: string; modified: string } }

/** A question the picker asks, and what its answer is for. */
type Asking =
  | { kind: "host" }
  | { kind: "projectFolder"; accept: (item: PickerItem) => Promise<void> }
  | { kind: "folder"; host: string }
  /** Unsaved changes before the window closes; `done(true)` goes on. */
  | { kind: "leave"; done: (go: boolean) => void }
  | { kind: "disconnected" }
  | { kind: "remoteMenu" }
  /** Preferences: Color Theme; closing without an answer goes back to `previous`. */
  | { kind: "theme"; previous: LoadedTheme; presets?: ThemeInfo[] }
  | { kind: "design"; previous: LoadedTheme; design: GeneratedDesign }
  /** Preferences: Open Keyboard Shortcuts. */
  | { kind: "shortcuts" }
  /** The keys for the shortcuts row `row`, as they are pressed. */
  | { kind: "record"; row: string; recorder: KeyRecorder }
  /** Terminal: Rename; an empty name gives the terminal its own back. */
  | { kind: "renameTerminal"; id: number }
  /** A link of a Markdown preview to a web site or a mail address. */
  | { kind: "openExternal"; url: string }
  /** Configure Display Language: which language. */
  | { kind: "locale"; system: string }
  /** Restart now to show the display language `locale`? */
  | { kind: "restart"; locale: string }
  /** Clear Command History: clear it? */
  | { kind: "clearHistory" }

/** A picker item that is a fixed choice. */
const choice = (id: string, label: string, detail?: string): PickerItem => ({ id, label, labelMatches: [], detail })

type Focus = "editor" | "chat" | "git" | "sidebar" | "find" | "panel" | "breadcrumbs"

/** A command for `Workbench.runInTerminal`, as tasks run them. */
export type { TaskTerminalSpec }
/** A place to go back to: a line and char of a file. */
type Location = { path: string; line: number; col: number }
type GeneratedIcon = { slot: IconSlot; rows: string[] }
type GeneratedDesign = GeneratedIcon | { theme: GeneratedTheme }
type Confirm =
  | { kind: "close"; bufferId: number }
  | { kind: "quit" }
  | { kind: "replaceAll" }
  | { kind: "discard"; paths: string[] }
  | { kind: "commitAll" }
  | { kind: "uninstall"; id: string }

/** Typing in the search view searches after this long without a key. */
export const SEARCH_DELAY_MS = 250
/** The source control status is read again this long after the last file
 * or git change. */
export const SCM_DELAY_MS = 300
/** Typing in the extensions view searches the marketplace after this long. */
export const EXTENSIONS_SEARCH_DELAY_MS = 400

/** Commands extensions may run that are not in the registry. */
const SPECIAL_COMMANDS = ["setContext", "vscode.open", "vscode.diff", "workbench.extensions.installExtension", "workbench.action.reloadWindow"]

/** The theme `workbench.colorTheme` names when it names none that exists. */
const DEFAULT_THEME = "Dark Modern"

/** A task that runs this long waits on a server that stopped answering:
 * Ctrl+Q then quits without waiting for it. */
export const STALL_MS = 1000

/** Which editor group: the main one, or the side one of Open Preview to the Side. */
type GroupName = "main" | "side"

export class Workbench {
  /** The open buffers. Their tabs are in the main editor group. */
  private tabs: BufferState[] = []
  /** Each buffer's version when the question about unsaved changes was
   * last answered yes: edits after it are asked about again. */
  private leftAt: Map<number, number> | null = null
  /** The editor groups. The side group shows Markdown previews. */
  private readonly main = new EditorGroup()
  private side: EditorGroup | null = null
  /** The group the editor focus is in. */
  private activeGroup: GroupName = "main"
  private readonly markdown: MarkdownUi
  private readonly workspaceMarkdown: WorkspaceMarkdown
  private readonly content: BoxRenderable
  /** The main group's preview, shown when a preview is its active tab. */
  private readonly mainPreview: PreviewView
  private readonly diffView: DiffView
  private selectedForCompare: string | null = null
  private readonly sideColumn: BoxRenderable
  private readonly sideTabBar: TabBar
  private readonly sidePreview: PreviewView
  /** The text area of each group's preview view, once drawn. */
  private readonly previewSize: Record<GroupName, { width: number; height: number } | null> = { main: null, side: null }
  /** Whether the terminal drew images when the previews were laid out. */
  private previewImages = false
  /** The buffer of the active text editor when unlocked previews last
   * followed it; they follow again when another one becomes active. */
  private followed: number | null = null
  private focus: Focus = "chat"
  /** Only an explicit restore of an editor group can request the embedded editor. */
  private editorGroup = false
  private sidebarOpen = true
  private sidebarView: SidebarView = "explorer"
  private message: StatusMessage | null = null
  /** The message that a chord waits for its second key, while it shows. */
  private chordNote: StatusMessage | null = null
  private confirm: Confirm | null = null
  /** Tasks run one after another; see `run`. */
  private queue: Promise<void> = Promise.resolve()
  private textSize = { width: 80, height: 24 }
  /** The last copy. Ctrl+V pastes it; it remembers whether it was whole lines. */
  private clip: { text: string; linewise: boolean } | null = null
  private readonly clipboard: Clipboard

  private readonly tree: FileTree
  private readonly activity: ActivityBar
  private chatBrowser?: ExplorerView | SearchView
  private readonly explorer: ExplorerView
  /** Shows the views that later stages build. */
  private readonly placeholder: PlaceholderView
  private readonly searchModel = new SearchModel()
  private readonly searchView: SearchView
  private searchTimer: ReturnType<typeof setTimeout> | null = null
  private readonly scmModel = new ScmModel()
  private readonly scmView: ScmView
  private scmTimer: ReturnType<typeof setTimeout> | null = null
  /** The status the explorer's decorations come from. */
  private decorated: ScmStatus | null = null
  private readonly sessions: Conversations
  private readonly reusedChats: boolean
  private chatHistory?: ChatHistory
  private openedChatStorage = false
  private projects?: Projects
  private project?: Project
  private accounts?: ProviderAccounts
  private usageItems: ModelUsage[] = []
  private usageRequest = 0
  private readonly claudeUsage = new ClaudeUsage()
  private quotaExpiry?: ReturnType<typeof setTimeout>
  private antigravity?: { items: ModelUsage[]; expires: number }
  private readonly navigation: BoxRenderable
  private readonly dockArea: BoxRenderable
  private readonly workspaceNav: WorkspaceNav
  private readonly workspaceHeader: BoxRenderable
  private readonly projectHeader: ProjectHeader
  private readonly usageBar: UsageBar
  private readonly usageDetails: UsageDetails
  private readonly workspaceSettings: WorkspaceSettings
  private readonly arcade: ArcadeView
  private readonly settingsBackdrop: BoxRenderable
  private readonly details: DetailSidebar
  private sidebarPreference?: boolean
  private get detailsOpen(): boolean {
    return this.sidebarPreference ?? (this.renderer.width >= 108 && this.renderer.height >= 24)
  }
  private set detailsOpen(open: boolean) {
    this.sidebarPreference = open
  }
  private detailsFocused = false
  private recentProjects: (Project & { chatCount: number; choosing?: boolean })[] = []
  private usageReader: ModelUsageReader | null = null
  private team?: AgentTeam
  private reviewingQueue?: Chat
  private readonly sendAfterStop = new WeakMap<Chat, QueuedMessage>()
  private readonly interrupted = new WeakSet<Chat>()
  private compacting?: { turn: number; text: string; failed: boolean }
  private generating: { turn: number; slot: IconSlot | "theme"; text: string } | null = null
  private readonly generated = new WeakMap<Chat, GeneratedDesign>()
  private get appearance() {
    return appearance(this.settingsModel.state?.effective[APPEARANCE_KEY], this.renderer)
  }
  private readonly composerOverlay: BoxRenderable
  private readonly composerMenu: ComposerMenu
  private readonly modelPicker: ModelPicker
  private remoteModels: AgentModels = { codex: [] }
  private composerSource: WorkspaceAction = "modelOptions"
  private slashChat?: Chat
  private referenceSearch?: ReferenceSearch
  private readonly panes: ChatPanes
  private readonly chatTabs: ChatTabs
  private readonly layout: ChatLayout
  private readonly git: ScmView
  private readonly workspace: BoxRenderable
  private readonly workbench: BoxRenderable
  private reviewing = false

  private get agentsModel(): Chat {
    return this.sessions.active
  }

  private get atHome(): boolean {
    return this.focus === "chat" || this.focus === "git" || (this.focus === "sidebar" && !!this.chatBrowser)
      || (this.terminalFromChat && this.terminalFocused())
  }

  private readonly agentsView: AgentsView
  /** Redraws the "Working…" seconds while a turn runs. */
  private agentsTimer: ReturnType<typeof setInterval> | null = null
  private readonly settingsModel = new SettingsModel()
  private readonly settingsView: SettingsView
  /** Errors in the settings files already shown in the status bar. */
  private settingsErrors = new Set<string>()
  /** `workbench.sideBar.width`. */
  private sidebarWidth = SIDEBAR_WIDTH
  /** `files.exclude`, to see when the explorer must list again. */
  private exclude = ""
  private readonly icons: Icons
  private readonly tabBar: TabBar
  private readonly editor: EditorView
  private readonly status: StatusBar
  private readonly findModel = new FindModel()
  private readonly findWidget: FindWidget
  private readonly picker = new PickerModel()
  private readonly pickerView: PickerView
  /** What accepting an item of a list in the picker does. */
  private pickList: ((index: number) => Promise<void>) | null = null
  /** Where a context menu opens: the cell the user right clicked. */
  private pickAt?: { x: number; y: number }
  private workspaceResults: WorkspaceSymbolSet | null = null
  private workspaceTimer: ReturnType<typeof setTimeout> | null = null
  private workspaceSeq = 0
  /** The symbols the picker's `@` mode lists. */
  private pickedSymbols: SymbolItem[] = []
  /** The active editor's symbols, for the outline, the breadcrumbs and `@`. */
  private readonly docSymbols: DocumentSymbols
  /** Folding ranges of providers, given to the server. */
  private readonly foldingSource: FoldingRangeSource
  /** The Outline view in the Explorer: expanded, and whether it (not the files) has the focus there. */
  private readonly outline = new OutlineModel()
  private outlineOpen = false
  private outlineFocus = false
  /** Where Follow Cursor last saw the cursor. */
  private outlineCursor = ""
  private readonly breadcrumbs: BreadcrumbsBar
  /** The breadcrumbs' segment with the focus, while they have it. */
  private breadcrumbIndex = -1
  private readonly lang: LanguageUi
  private readonly trust: WorkspaceTrust
  private readonly panel: PanelView
  private readonly workspaceTerminal: PanelView
  private get shellGroup() { return this.agentsModel.shells }
  private panelOpen = false
  private terminalFromChat = false
  private readonly term: TerminalUi
  private readonly debug: DebugUi
  private readonly debugView: DebugView
  private readonly debugToolbar: DebugToolbar
  private readonly tasks: TasksUi
  private readonly snippets: SnippetsUi
  /** Where Go Back and Go Forward go. */
  private back: Location[] = []
  private forward: Location[] = []
  /** Answers an extension's picker when it closes. */
  private pickDone: ((answer: number[] | string | null) => void) | null = null
  /** Extension pickers wait for the one before them. */
  private picks: Promise<unknown> = Promise.resolve()
  private readonly extensionsModel = new ExtensionsModel()
  private readonly extensionsView: ExtensionsView
  private extensionsTimer: ReturnType<typeof setTimeout> | null = null
  /** Answers that wait on the queue; `destroy` ends them, as the queue then runs nothing. */
  private readonly waiting = new Set<() => void>()
  /** Null when extensions are off. */
  private extensions: ExtensionsService | null = null
  private disposed = false
  /** What the open prompt asks; see `ask`. */
  private asking: Asking | null = null
  private readonly remoteModel = new RemoteModel()
  /** Chats whose queue the dropped connection paused: they go on when it
   * comes back. */
  private pausedByDrop: Chat[] = []
  private readonly remoteView: RemoteView
  /** The folder on a remote host this window shows; null when local. */
  private readonly remote: RemoteFolder | null
  private readonly local: RpcClient
  /** The whole window, taken off the screen by `destroy`. */
  private readonly window: BoxRenderable
  private readonly workspaceFrame: BoxRenderable
  private destroyed = false
  private readonly voice = new ChatVoice({
    changed: () => { if (!this.destroyed) this.sync() },
    failed: message => { if (!this.destroyed) { this.flash(message, true); this.sync() } },
  })
  /** Tasks queued or running; see `run`. */
  private pending = 0
  /** When the running task started. */
  private taskStart = 0
  /** Ctrl+Q was pressed once while a task stalled, with unsaved changes. */
  private stalledQuit = false
  private readonly defaultKeys = defaultBindings()
  /** The user's keybindings.json, as the server read it. */
  private userKeys: KeybindingsState = { path: "", entries: [], errors: [] }
  /** Default, extension and user bindings; see `compileKeys`. */
  private bindings: Binding[] = []
  private readonly resolver = new KeyResolver()
  /** Errors in keybindings.json already shown in the status bar. */
  private keyErrors = new Set<string>()
  /** Context keys extensions set with `setContext`. */
  private readonly contexts = new Map<string, unknown>()
  /** The palette's "recently used" commands, kept on this machine. */
  private readonly history: CommandHistory
  /** The context keys as they were when the picker opened: the palette
   * lists commands by them (with the picker open, no editor has focus). */
  private paletteContext: ((key: string) => unknown) | null = null
  /** The palette's input when a command was last run from it, for
   * `workbench.commandPalette.preserveInput`. */
  private lastPaletteInput: string | null = null
  /** The `workbench.colorTheme` value the applied theme came from. */
  private themeName = ""
  /** The enabled extensions' keybindings and themes the last time they
   * changed, as JSON. */
  private extensionKeys = "[]"
  private extensionThemes = "[]"
  /** The extensions' themes are known: the extensions listed theirs, or
   * there are no extensions. Only then is a theme name unknown. */
  private extensionsListed = false
  /** The unknown theme name the status bar told of. */
  private themeWarned = ""
  /** Themes read so far, by file: the theme picker previews many. */
  private readonly loadedThemes = new Map<string, LoadedTheme>()
  private customThemes: ThemeInfo[] = []
  private themeDirectory = ""
  private readonly onKeypress = (key: KeyEvent) => {
    const k = committedKey(key)
    // Quit must work when a request never comes back: it does not queue.
    if (this.isQuitKey(k) && this.stalled()) return this.quitStalled()
    // A key between two presses: they are no double click.
    this.mainPreview.forgetPress()
    this.sidePreview.forgetPress()
    if (!this.arcade.visible && this.workspaceMarkdown.besideChat && k.ctrl && k.name === "l" && !this.picker.open && !this.composerOverlay.visible) {
      return this.workspaceMarkdown.toggleChat()
    }
    if (!this.arcade.visible && this.workspaceMarkdown.ownsInput && !this.isQuitKey(k)) {
      if (this.chatBrowser && k.ctrl && k.name === "l") return this.workspaceMarkdown.close(this.chatBrowser.closeBrowser)
      void this.workspaceMarkdown.key(k).catch(error => this.flash(errorText(error), true))
      return
    }
    this.input((confirm) => this.onKey(k, confirm))
  }
  private readonly onPasteEvent = (e: PasteEvent) => {
    if (!this.arcade.visible && this.workspaceMarkdown.ownsInput) return this.workspaceMarkdown.paste(new TextDecoder().decode(e.bytes))
    this.input(() => this.onPaste(new TextDecoder().decode(e.bytes)))
  }

  constructor(
    private readonly renderer: CliRenderer,
    private readonly rpc: RpcClient,
    private readonly root: string,
    private readonly options: WorkbenchOptions,
  ) {
    // The default keys work before the server answers: Ctrl+Q quits even
    // when settings/get or keybindings/get never come back. The user's
    // keys join them when keybindings/get answers.
    this.compileKeys()
    this.tree = new FileTree(root, async (path) => (await rpc.call("fs/list", { path })).entries)
    this.remote = options.remote ?? null
    const history = !this.remote ? options.projectChats?.get(root) : undefined
    this.reusedChats = !!history
    this.sessions = history ?? new Conversations()
    this.sessions.maxConcurrentChats = Math.min(8, Math.max(1, options.maxConcurrentChats ?? 1))
    if (!this.remote) this.sessions.onboarding = options.onboarding ?? new Onboarding()
    this.layout = new ChatLayout(this.sessions, (message, error) => {
      this.flash(message, error)
      if (error && !this.destroyed) this.sync()
    })
    if (options.projectChats && !this.remote) {
      options.projectChats.delete(root)
      options.projectChats.set(root, this.sessions)
      // Match the recent project limit. Keep unsent drafts until the app closes.
      if (options.projectChats.size > 50) {
        for (const [path, chats] of options.projectChats) {
          if (path === root || chats.chats.some(chat => chat.hasDraft)) continue
          options.projectChats.delete(path)
          if (options.projectChats.size <= 50) break
        }
      }
    }
    this.local = options.local ?? rpc
    this.history = new CommandHistory(this.local)
    this.remoteModel.current = this.remote
    this.clipboard = options.clipboard ?? workspaceClipboard(renderer)

    // A click outside the picker closes it, as focus moves to what was clicked.
    const click = (task: (confirm: Confirm | null) => Promise<void>) =>
      this.input(async (confirm) => {
        this.closePicker()
        await task(confirm)
        // A picker the click opened, such as the question about a web link,
        // is not answered by the second press of a double click.
        if (this.picker.open) {
          // A dropdown below the header cannot receive a second press on the header button.
          const belowHeader = this.picker.headerMenu && this.renderer.height >= 22
          this.pickerView.ignorePressesUntil = belowHeader || this.picker.custom?.kind === "input" ? 0 : performance.now() + DOUBLE_CLICK_MS
        }
      })
    this.icons = options.icons ?? iconSet(undefined)
    this.activity = new ActivityBar(renderer, this.icons, (item) =>
      click(async () => this.onActivity(item)),
    )
    this.explorer = new ExplorerView(renderer, (row) => click(() => this.clickTreeRow(row)), {
      outlineHeader: () =>
        click(async () => {
          this.outlineOpen = !this.outlineOpen
          this.focus = "sidebar"
          this.outlineFocus = this.outlineOpen
        }),
      outlineMenu: () => click(async () => this.outlineMenu()),
      collapseAll: () => click(async () => this.tree.collapseAll()),
      outlineRow: (index) =>
        click(async () => {
          this.focus = "sidebar"
          this.outlineFocus = true
          if (index >= this.outline.rows().length) return
          this.outline.select(index)
          await this.revealOutline(index, false)
        }),
    })
    this.placeholder = new PlaceholderView(renderer)
    this.searchView = new SearchView(renderer, this.searchModel, {
      focus: (field) =>
        click(async () => {
          this.focus = "sidebar"
          this.searchModel.field = field
        }),
      toggle: (option) =>
        click(async () => {
          this.searchModel.toggle(option)
          await this.searchNow()
        }),
      // The question says "press Enter", so Enter must reach the replace field.
      replaceAll: () =>
        click(async (confirm) => {
          this.focus = "sidebar"
          this.searchModel.field = "replace"
          await this.replaceAll(confirm)
        }),
      row: (index) =>
        click(async () => {
          this.focus = "sidebar"
          this.searchModel.field = "results"
          this.searchModel.selected = index
          const intent = this.searchModel.activate()
          if (intent) await this.onSearch(intent, null)
        }),
    })
    const sourceControl = (focus: "sidebar" | "git") => new ScmView(renderer, this.scmModel, {
      focus: () =>
        click(async () => {
          this.focus = focus
          this.scmModel.field = "message"
        }),
      // The questions say "press Enter", so Enter must reach the message.
      commit: () =>
        click(async (confirm) => {
          this.focus = focus
          this.scmModel.field = "message"
          await this.commit(confirm)
        }),
      init: () => click(() => this.scmInit()),
      // Delete must reach the list for a discard question.
      action: (index, action) =>
        click(async (confirm) => {
          this.focus = focus
          this.scmModel.field = "list"
          this.scmModel.selected = index
          await this.scmAction(action, confirm)
        }),
      row: (index) =>
        click(async () => {
          this.focus = focus
          this.scmModel.field = "list"
          this.scmModel.selected = index
          const intent = this.scmModel.activate()
          if (intent) await this.onScm(intent, null)
        }),
    })
    this.scmView = sourceControl("sidebar")
    this.git = sourceControl("git")
    this.git.workspace = true
    this.workspaceMarkdown = new WorkspaceMarkdown(renderer, rpc, root, () => {
      if (this.workspaceMarkdown.besideChat && this.chatBrowser) this.focusChat()
      this.sync()
    }, this.icons.images, picture => click(() => this.copyImage(picture)))
    const workspaceClick = (action: WorkspaceAction) => {
      if (this.workspaceMarkdown.visible && !this.workspaceMarkdown.besideChat) return this.workspaceMarkdown.close()
      this.workspaceMarkdown.focusSide(true)
      click(() => this.workspaceAction(action))
    }
    this.term = new TerminalUi(rpc, {
      run: (task) => this.run(task),
      flash: (text, error) => this.flash(text, error),
      removed: id => this.terminalRemoved(id),
    })
    this.panes = new ChatPanes(renderer, this.sessions, this.icons, this.term, (chat, action) => {
      click(async () => {
        if (chat !== this.agentsModel) this.activateChat(chat)
        await this.workspaceAction(action)
      })
    }, tree => {
      this.layout.tree = tree
      this.sync()
      this.layout.flush()
    }, { rpc, root, remoteImages: new ChatRemoteImages(() => !this.remote && this.trust.trusted) })
    this.panes.onMouseDown = () => this.workspaceMarkdown.focusSide(true)
    this.chatTabs = new ChatTabs(renderer, workspaceClick, this.icons.images)
    this.chatTabs.dragTab = (tab, x, y, commit) => {
      const pane = tab.tab === this.agentsModel.workspaceTab
        ? this.panes.dropTarget(tab.layoutId, x, y, commit) : undefined
      if (!commit) return
      const other = this.chatTabs.tabAt(x, y)
      click(async () => {
        const tabs = this.sessions.chats
        if (!tabs.includes(tab)) return
        if (other && other !== tab && tabs.includes(other)) {
          this.sessions.moveTab(tab, other)
        } else if (pane && pane.tab !== tab.layoutId &&
            tabs.some(target => target.layoutId === pane.tab && target.workspaceTab === tab.tab)) {
          const tree = dropTab(this.layout.tree, tab.layoutId, pane.tab, pane.direction)
          if (tree === this.layout.tree) return
          this.layout.tree = tree
          this.activateChat(tab)
        }
      })
    }
    this.workspaceNav = new WorkspaceNav(renderer, this.icons, workspaceClick)
    this.workspaceNav.host = this.remote?.host
    this.projectHeader = new ProjectHeader(renderer, this.workspaceNav, workspaceClick)
    this.usageBar = new UsageBar(renderer, this.workspaceNav, workspaceClick)
    this.details = new DetailSidebar(renderer, workspaceClick, this.icons.images, path => this.projectChatSummaries(path))
    this.projectHeader.projectsEnabled = this.usageBar.usageEnabled = !this.remote
    this.details.projectsEnabled = !this.remote
    this.settingsBackdrop = new BoxRenderable(renderer, {
      position: "absolute", top: 0, left: 0, width: "100%", height: "100%", zIndex: 19, visible: false,
      backgroundColor: color(theme.bg),
    })
    this.settingsBackdrop.onMouseDown = e => {
      if (e.button === 0) this.input(async () => { this.closeSettings() })
    }
    this.arcade = new ArcadeView(renderer, () => {
      this.arcade.close()
      this.sync()
    })
    this.workspaceSettings = new WorkspaceSettings(renderer, action => {
      this.input(async () => {
        if (!this.workspaceSettings.visible) return
        if (action === "automaticUpdates") {
          return this.setSetting("user", "update.auto", !this.workspaceSettings.automaticUpdates)
        }
        if (action === "groupChats") return this.updateAppearance(user => {
          user.groupChatsByProject = !this.appearance.groupChatsByProject
        })
        if (action === "showMachines") {
          const user = parseAppearance(this.settingsModel.state?.user?.values[APPEARANCE_KEY])
          user.showMachines = !this.appearance.showMachines
          return this.setSetting("user", APPEARANCE_KEY, user)
        }
        this.workspaceSettings.visible = false
        if (action === "close") return
        if (action === "updateNow") return this.options.updates?.runNow()
        if (action === "language") return this.configureLocale()
        if (action === "font") return this.fontMenu()
        if (action === "dock") return this.dockMenu()
        if (action === "advanced") return this.settingsView.open()
        await this.workspaceAction(action)
      })
    }, this.icons.images)
    this.usageDetails = new UsageDetails(renderer, action => {
      this.input(async () => {
        this.usageDetails.visible = false
        if (action === "accounts") this.openAccounts()
        if (action === "refresh") {
          if (this.usageDetails.provider === "Antigravity") return this.refreshAntigravity()
          this.refreshUsage(true, this.usageDetails.provider)
        }
      })
    }, this.icons.images)
    this.workspace = new BoxRenderable(renderer, { flexDirection: "row", flexGrow: 1, visible: false })
    this.workspace.add(this.panes)
    this.workspace.add(this.git)
    this.agentsView = new AgentsView(renderer, this.agentsModel, {
      queue: () => click(() => this.workspaceAction("messageQueue")),
      answer: () => click(() => this.workspaceAction("answerQuestion")),
      focus: () =>
        click(async () => {
          this.focus = "sidebar"
        }),
    })
    this.settingsView = new SettingsView(renderer, this.settingsModel, {
      close: back => this.input(async () => {
        this.closeSettings()
        if (back) this.workspaceSettings.open()
      }),
      focus: (field) =>
        click(async () => {
          this.settingsModel.field = field
        }),
      scope: (scope) =>
        click(async () => {
          this.settingsModel.field = "query"
          this.settingsModel.showScope(scope)
        }),
      row: (index) =>
        click(async () => {
          this.settingsModel.field = "list"
          if (this.settingsModel.rows()[index]?.kind !== "group") this.settingsModel.selected = index
        }),
      value: (index) =>
        click(async () => {
          this.settingsModel.field = "list"
          this.settingsModel.selected = index
          const intent = this.settingsModel.activate()
          if (intent) await this.onSettings(intent)
        }),
    }, this.icons.images)
    const tabBar = (group: GroupName) =>
      new TabBar(renderer, {
        select: (i) => click(() => this.activateIn(group, i)),
        close: (i) =>
          click(async (confirm) => {
            await this.activateIn(group, i)
            await this.closeTab(confirm)
          }),
      })
    this.tabBar = tabBar("main")
    this.sideTabBar = tabBar("side")
    this.breadcrumbs = new BreadcrumbsBar(renderer, {
      click: (index) =>
        click(async () => {
          this.activeGroup = "main"
          this.focus = "breadcrumbs"
          this.breadcrumbs.active = index
          await this.breadcrumbPick(index)
        }),
    })
    this.editor = new EditorView(renderer, {
      click: (row, col, extend) =>
        click(async () => {
          this.focus = "editor"
          this.activeGroup = "main"
          await this.command({ type: "click", row, col, extend })
        }),
      scroll: (lines) => this.input(() => this.command({ type: "scroll", lines }, this.mainTab())),
      hover: (cell) => this.lang.mouseAt(cell),
      definition: () => this.input(() => this.lang.command("definition")),
      resize: (width, height) => {
        this.textSize = { width, height }
        this.run(() => this.command({ type: "resize", width, height }, this.mainTab()))
      },
      fold: (line) =>
        click(async () => {
          this.focus = "editor"
          this.activeGroup = "main"
          await this.command({ type: "folding", command: { type: "toggleLine", line } }, this.mainTab())
        }),
      lightBulb: () => click(() => this.onLanguage("quickFix")),
      gutter: (row) =>
        click(async () => {
          const tab = this.mainTab()
          const line = tab?.frame.lines[row]
          if (tab && line) await this.debug.gutterClick(tab, line.number)
        }),
    })
    this.status = new StatusBar(renderer, {
      click: (id) =>
        click(async () => {
          const item = this.extensions?.statusItems.get(id)
          if (item?.command) this.runExtensionCommand(item.command.command, item.command.args)
        }),
      remote: () => click(() => this.remoteMenu()),
      problems: () => click(async () => this.showPanel("problems")),
      trust: () => click(async () => this.trust.manage()),
    })
    const pick = (placeholder: string, items: PickerItem[], accept: (index: number) => Promise<void>) => {
      this.closePicker()
      this.lang.closeAll()
      this.picker.showList(placeholder, items)
      this.pickList = accept
    }
    const previewView = (group: GroupName) =>
      new PreviewView(renderer, {
        click: (row, col, ctrl) => click(() => this.previewClick(group, row, col, ctrl)),
        doubleClick: (row, col) => this.input(() => this.previewDoubleClick(group, row, col)),
        scroll: (lines) =>
          this.input(async () => {
            const p = this.groupNamed(group)?.preview()
            if (p?.scrollTo(p.scroll + lines)) await this.previewScrolled(p)
          }),
        resize: (width, height) =>
          this.run(async () => {
            this.previewSize[group] = { width, height }
            for (const p of this.groupNamed(group)?.previews() ?? []) p.resize(width, height)
          }),
      })
    this.diffView = new DiffView(renderer, rpc, action => click(async () => {
      this.activeGroup = "main"
      this.focus = "editor"
      const model = this.diffView.model
      if (typeof action === "string") return this.onDiff(action)
      if (model) model.move("row" in action ? model.top + action.row : model.cursor + action.scroll)
    }))
    this.diffView.visible = false
    this.mainPreview = previewView("main")
    this.mainPreview.visible = false
    this.sidePreview = previewView("side")
    this.markdown = new MarkdownUi({
      rpc,
      root,
      run: (task) => this.run(task),
      settings: () => this.settingsModel.state?.effective ?? {},
      buffer: (path) => this.tabs.find((t) => t.path === path),
      images: () => ({ enabled: this.mainPreview.imagesEnabled(), cellAspect: this.mainPreview.cellAspect() }),
    })
    this.lang = new LanguageUi(renderer, rpc, root, {
      buffer: id => this.buffer(id),
      settings: () => this.settingsModel.state?.effective ?? {},
      execute: (command, args) => this.runExtensionCommand(command, args),
      extensionActions: tab => this.extensions?.actionKinds(tab),
      hasSignature: (tab, ch) => !!this.extensions?.triggersSignature(tab, ch)
        || this.lang.servers.some(s => s.state === "running" && s.languages.includes(tab.language ?? "") && s.signatureTriggers?.includes(ch)),
      tab: () => this.activeTab() ?? null,
      update: (state) => {
        if (this.buffer(state.bufferId)) return this.update(state)
        this.tabs.push(state)
        this.main.entries.push({ kind: "buffer", bufferId: state.bufferId })
        this.extensions?.opened(state)
      },
      openAt: (path, line, start, end) => this.openAt(path, line, start, end),
      flash: (text, error) => this.flash(text, error),
      run: (task) => this.run(task),
      pick,
      clipboard: () => this.clip?.text ?? "",
    })
    this.trust = new WorkspaceTrust(rpc, {
      run: (task) => this.run(task),
      pick,
      flash: (text, error) => this.flash(text, error),
      trustChanged: (trusted) => this.extensions?.trustChanged(trusted),
      // A focused terminal has the keys: the question would take them.
      busy: () => this.picker.open || this.terminalFocused(),
    })
    this.debug = new DebugUi(rpc, {
      run: (task) => this.run(task),
      flash: (text, error) => this.flash(text, error),
      pick,
      ask: (request) => this.pick(request),
      tab: () => this.activeTab() ?? null,
      openAt: (path, line, start, end) => this.openAt(path, line, start, end),
      openFile: (path) => this.openFile(path),
      showConsole: (focus) => {
        this.panelOpen = true
        this.panel.activeId = "debugConsole"
        if (focus) this.focus = "panel"
      },
      showView: (focus) => {
        this.sidebarOpen = true
        this.sidebarView = "debug"
        if (focus) this.focus = "sidebar"
      },
      askTrust: (after) => this.trust.ask(after),
      runInTerminal: (spec) => this.runInTerminal(spec),
      runTask: (label) => this.tasks.runForDebug(label),
      configureTasks: () => this.tasks.command("configure"),
      showProblems: () => this.showPanel("problems"),
    })
    this.lang.providers.add(this.debug.hoverProvider())
    // Go to Definition on links of Markdown files, and their symbols and folding ranges.
    this.lang.providers.add(markdownProvider(rpc, root))
    // Symbols and folding ranges come a moment after the text changes,
    // outside the input queue; what they change goes through it.
    this.docSymbols = new DocumentSymbols(
      (tab) => this.lang.providers.documentSymbols(tab),
      () => this.mainTab() ?? null,
      () => this.run(async () => {}),
    )
    this.foldingSource = new FoldingRangeSource(
      (tab) => this.lang.providers.foldingRanges(tab),
      () => this.mainTab() ?? null,
      async (tab, ranges) =>
        this.run(async () => {
          if (this.buffer(tab.bufferId)?.version !== tab.version) return
          this.update(await this.rpc.call("buffer/setFoldingRanges", { bufferId: tab.bufferId, version: tab.version, ranges }))
        }),
    )
    this.debugView = new DebugView(renderer, this.debug.model, {
      row: (index, col) =>
        click(async () => {
          this.focus = "sidebar"
          const intent = this.debug.model.click(index, col)
          if (intent && (await this.debug.onView(intent)) === "close") this.focus = "editor"
        }),
    })
    this.debugToolbar = new DebugToolbar(renderer, this.icons.glyph.debug !== "▷", { action: (intent) => this.input(() => this.onDebug(intent)) })
    // Tasks wait for the picker and for their programs: they run outside
    // the input queue and change the window through it. A task's program
    // runs in a terminal of the panel, whose output (every chunk) goes to
    // the task's problem matchers.
    const taskTerminal: TaskTerminal = options.taskTerminal ?? ((spec) => this.queued(() => this.runInTerminal(spec)))
    this.tasks = new TasksUi(rpc, {
      root,
      pick: (request) => this.pick(request),
      flash: (text, error) => this.run(async () => this.flash(text, error)),
      terminal: taskTerminal,
      showTerminal: (id) => this.run(async () => this.revealTerminal(id, true)),
      activeBufferId: () => this.activeTab()?.bufferId ?? null,
      openAt: (path, line) => this.queued(() => this.openAt(path, line, 0, 0)),
      changed: () => this.run(async () => {}),
    })
    this.snippets = new SnippetsUi(rpc, {
      queued: (task) => this.queued(task),
      tab: () => this.activeTab() ?? null,
      update: (state) => this.update(state),
      pick: (request) => this.pick(request),
      flash: (text, error) => this.flash(text, error),
      clipboard: () => this.clip?.text ?? "",
      openFile: (path) => this.openFile(path),
      folderName: () => basename(this.root),
      showCompletion: (bufferId, result, provider) => this.lang.showItems(bufferId, result, provider),
    })
    this.lang.providers.add(this.snippets.provider)
    this.lang.alsoServes = (tab) => this.snippets.serves(tab)
    const panelEvents: PanelEvents = {
      click: (row) =>
        click(async () => {
          this.focus = "panel"
          if (this.panel.active()?.id !== "problems") return
          if (this.lang.problemsContent.click(row) === "open") await this.openProblem()
        }),
      scroll: (direction, row, col) =>
        this.input(async () => {
          if (this.panel.active()?.id === "terminal") await this.term.wheel(direction, row, col)
          if (this.panel.active()?.id === "debugConsole") this.debug.console.scroll = Math.max(0, this.debug.console.scroll - direction * 3)
        }),
      action: (id) =>
        click(async () => {
          this.term.select(Number(id))
          this.focus = "panel"
        }),
      select: (id) =>
        click(async () => {
          this.panel.activeId = id
          this.focus = "panel"
        }),
      close: () => click(async () => this.hidePanel()),
    }
    this.panel = new PanelView(renderer, panelEvents)
    this.panel.tabs = [this.lang.problemsContent, this.debug.consoleContent, this.term.content]
    bindTerminalSelection(this.panel, () => this.panel.active() === this.term.content ? this.term.model.current()?.screen : undefined, 1)
    // A split and the tab's shell group can both be visible. Bind painting
    // and scrolling to the tab's own PTY independently of keyboard focus.
    this.workspaceTerminal = new PanelView(renderer, {
      ...panelEvents,
      click: () => click(async () => this.focusShell()),
      close: () => click(async () => this.toggleTerminal()),
      scroll: (direction, row, col) => {
        const entry = this.shellGroup.current()
        if (entry) this.term.wheelPane(entry, direction, row, col)
      },
      action: id => click(async () => this.shellAction(id)),
    })
    this.workspaceTerminal.sessionStrip = () => this.shellActions()
    const contentTitle = this.term.content
    this.workspaceTerminal.tabs = [{
      id: "terminal", get title() { return contentTitle.title }, badge: () => 0,
      draw: (buf, x, y, width, height, focused) => {
        const entry = this.shellGroup.current()
        if (!entry) return null
        this.term.resizePane(entry, width, height)
        return drawTerminalScreen(buf, entry.screen, x, y, width, height, focused)
      },
    }]
    this.workspaceTerminal.flexShrink = 0
    bindTerminalSelection(this.workspaceTerminal, () => this.shellGroup.current()?.screen, 1)
    this.extensionsView = new ExtensionsView(renderer, this.extensionsModel, {
      focus: (field) =>
        click(async () => {
          this.focus = "sidebar"
          this.extensionsModel.field = field
        }),
      row: (index) =>
        click(async () => {
          this.focus = "sidebar"
          this.extensionsModel.field = "list"
          this.extensionsModel.selected = index
        }),
    })
    this.remoteView = new RemoteView(
      renderer,
      this.remoteModel,
      {
        row: (index) =>
          click(async () => {
            this.focus = "sidebar"
            const intent = this.remoteModel.click(index)
            if (intent) await this.onRemote(intent)
          }),
      },
      this.icons.glyph.remote,
    )
    this.explorer.tree = this.tree
    this.findWidget = new FindWidget(renderer, this.findModel, {
      toggle: (option) =>
        this.input(async () => {
          this.findModel.toggle(option)
          await this.onFind("search")
        }),
      focus: (field) =>
        this.input(async () => {
          this.focus = "find"
          if (field === "find" || this.findModel.replaceMode) this.findModel.field = field
        }),
    })

    this.pickerView = new PickerView(renderer, this.picker, {
      accept: (index) =>
        this.input(async () => {
          this.picker.selected = index
          await this.onPicker("accept")
        }),
    }, this.icons.images)

    // The editor groups side by side: the main one, and the side one of
    // Open Preview to the Side, each half wide.
    const mainColumn = new BoxRenderable(renderer, { flexDirection: "column", flexGrow: 1, flexBasis: 0 })
    mainColumn.add(this.tabBar)
    mainColumn.add(this.breadcrumbs)
    mainColumn.add(this.editor)
    mainColumn.add(this.mainPreview)
    mainColumn.add(this.diffView)
    mainColumn.add(this.findWidget)
    this.sideColumn = new BoxRenderable(renderer, { flexDirection: "column", flexGrow: 1, flexBasis: 0, border: ["left"], visible: false })
    this.sideColumn.add(this.sideTabBar)
    this.sideColumn.add(this.sidePreview)
    const groups = new BoxRenderable(renderer, { flexDirection: "row", flexGrow: 1 })
    groups.add(mainColumn)
    groups.add(this.sideColumn)
    const editorColumn = new BoxRenderable(renderer, { flexDirection: "column", flexGrow: 1 })
    editorColumn.add(groups)
    editorColumn.add(this.panel)
    editorColumn.add(this.debugToolbar)
    const main = new BoxRenderable(renderer, { flexDirection: "row", flexGrow: 1 })
    this.workbench = main
    main.add(this.activity)
    main.add(this.explorer)
    main.add(this.placeholder)
    main.add(this.searchView)
    main.add(this.scmView)
    main.add(this.debugView)
    main.add(this.agentsView)
    main.add(this.extensionsView)
    main.add(this.remoteView)
    main.add(editorColumn)
    this.window = new BoxRenderable(renderer, { flexDirection: "column", width: "100%", height: "100%" })
    this.dockArea = new BoxRenderable(renderer, { flexDirection: "column", justifyContent: "flex-end", flexGrow: 1 })
    const content = this.content = new BoxRenderable(renderer, { flexDirection: "column", flexGrow: 1 })
    this.workspaceHeader = new BoxRenderable(renderer, { flexShrink: 0 })
    this.workspaceHeader.add(this.projectHeader)
    this.workspaceHeader.add(this.chatTabs)
    content.add(this.workspaceHeader)
    content.add(this.workspace)
    content.add(this.workspaceTerminal)
    content.add(main)
    content.add(this.usageBar)
    this.dockArea.add(content)
    this.workspaceFrame = new BoxRenderable(renderer, { flexDirection: "column", width: "100%", height: "100%" })
    // The Dock may draw after the focused input. Clear stale cursors before
    // painting the workspace so only the focused child sets the final position.
    this.workspaceFrame.renderBefore = () => {
      if (this.workspaceNav.visible) renderer.setCursorPosition(0, 0, false)
    }
    this.navigation = new BoxRenderable(renderer, { flexDirection: "row", flexGrow: 1 })
    this.navigation.add(this.workspaceNav)
    this.navigation.add(this.details)
    this.navigation.add(this.dockArea)
    this.workspaceFrame.add(this.navigation)
    this.workspaceFrame.add(this.status)
    this.workspaceFrame.add(this.usageDetails)
    this.workspaceFrame.add(this.workspaceMarkdown)
    this.composerOverlay = new BoxRenderable(renderer, {
      position: "absolute", left: 0, top: 0, width: "100%", height: "100%", zIndex: 17, visible: false,
    })
    const cancel = () => this.input(async () => this.closeComposerMenu())
    this.composerOverlay.onMouseDown = e => {
      const menu = this.modelPicker.visible ? this.modelPicker : this.composerMenu
      if (e.x < menu.x || e.x >= menu.x + menu.width || e.y < menu.y || e.y >= menu.y + menu.height) cancel()
    }
    this.composerMenu = new ComposerMenu(renderer, this.icons.images, run => {
      this.input(async () => {
        this.closeComposerMenu()
        await run()
      })
    }, cancel)
    this.modelPicker = new ModelPicker(renderer, this.icons.images, (provider, options, custom) => {
      this.input(async () => {
        this.closeComposerMenu()
        const apply = (next: AgentOptions) => {
          this.selectChatProvider(provider, next)
          this.focus = "chat"
        }
        if (custom) return customModel(this.menuHost, model => apply({ ...options, model }), provider)
        apply(options)
      })
    }, cancel)
    this.composerOverlay.add(this.composerMenu)
    this.composerOverlay.add(this.modelPicker)
    this.workspaceFrame.add(this.composerOverlay)
    this.workspaceFrame.add(this.pickerView)
    this.workspaceFrame.add(this.lang.hoverWidget)
    this.workspaceFrame.add(this.lang.completionWidget)
    this.workspaceFrame.add(this.lang.renameWidget)
    this.workspaceFrame.add(this.lang.actions.menuWidget)
    this.workspaceFrame.add(this.lang.actions.hintsWidget)
    this.window.add(this.workspaceFrame)
    this.window.add(this.settingsBackdrop)
    this.window.add(this.arcade)
    this.window.add(this.workspaceSettings)
    this.window.add(this.settingsView)
    renderer.root.add(this.window)
  }

  /** Takes the window off the screen and stops listening to keys and timers.
   * The app calls it before it builds the window of another folder. */
  destroy(): void {
    if (this.destroyed) return
    this.pauseQueues()
    for (const provider of builtinProviders) delete this.sessions.cliStatus[provider]
    for (const chat of this.sessions.chats) {
      chat.fullAccessApproved = false
      chat.queue.revokeSavedAccess()
      for (const message of chat.queue.items) {
        // Editor buffer IDs and one-turn permissions belong to this server.
        message.bufferId = null
        delete message.options.confirmed
      }
    }
    this.layout.track(this.detailsOpen, this.focus === "git" || this.focus === "chat" ? this.focus : undefined)
    this.layout.flush()
    try {
      this.chatHistory?.track(this.sessions)
      this.chatHistory?.flush()
    } catch (error) {
      this.flash(errorText(error), true)
    }
    for (const chat of this.sessions.chats) {
      chat.pullRequest.stop()
      if (chat.terminal) delete chat.terminal.id
      chat.shells.list.length = 0
      chat.shells.active = 0
      chat.shellsVisible = false
    }
    this.destroyed = true
    clearTimeout(this.quotaExpiry)
    this.voice.dispose()
    for (const chat of this.sessions.chats) {
      if (chat.running) chat.apply(chat.running.turn, { type: "done", ok: false, stopped: true })
    }
    this.lang.actions.dispose()
    this.docSymbols.dispose()
    this.foldingSource.dispose()
    this.term.dispose()
    this.markdown.dispose()
    this.closePicker()
    this.lang.closeAll()
    // The queue runs nothing more: what waits on it ends now.
    for (const cancel of this.waiting) cancel()
    this.waiting.clear()
    if (this.extensionsTimer) clearTimeout(this.extensionsTimer)
    this.renderer.off("resize", this.onResize)
    this.renderer.keyInput.off("keypress", this.onKeypress)
    this.renderer.keyInput.off("paste", this.onPasteEvent)
    for (const timer of [this.searchTimer, this.scmTimer]) if (timer) clearTimeout(timer)
    this.stopAgentsTimer()
    this.renderer.root.remove(this.window)
    this.window.destroyRecursively()
    this.renderer.requestRender()
  }

  /** Shows a message from the app, such as connection progress. */
  notify(text: string, error: boolean): void {
    this.run(async () => this.flash(text, error))
  }

  /** `updates.release` changed: draws its indicator. */
  updateChanged(): void {
    this.sync()
  }

  /** The connection to the remote host dropped, and the app is restoring
   * it. The session on the host goes on: agents keep working, and what
   * they write meanwhile arrives once the connection is back. */
  reconnecting(): void {
    this.run(async () => {
      if (!this.remote || this.remoteModel.disconnected || this.remoteModel.reconnecting) return
      this.remoteModel.reconnecting = true
      this.pausedByDrop = this.sessions.chats.filter(chat => chat.queue.count && !chat.queue.paused)
      this.pauseQueues()
      if (this.details.machines.length) this.details.machines = this.remoteModel.machines()
      this.flash(t("Reconnecting to {0}…", this.remote.host), true)
    })
  }

  /** The connection is back, to the same session. */
  reconnected(): void {
    this.run(async () => {
      if (!this.remote || !this.remoteModel.reconnecting) return
      this.remoteModel.reconnecting = false
      if (this.details.machines.length) this.details.machines = this.remoteModel.machines()
      for (const chat of this.pausedByDrop.splice(0)) chat.queue.paused = false
      this.flash(t("Reconnected to {0}.", this.remote.host), false)
      await this.sendNextQueued()
    })
  }

  /** The connection to the remote host dropped: says so and offers to
   * reconnect. */
  disconnected(): void {
    this.run(async () => {
      if (!this.remote) return
      this.pauseQueues()
      this.pausedByDrop = []
      this.remoteModel.reconnecting = false
      this.remoteModel.disconnected = true
      if (this.details.machines.length) this.details.machines = this.remoteModel.machines()
      this.remoteModel.reset()
      this.flash(t("Disconnected from {0}.", this.remote.host), true)
      this.ask(
        { kind: "disconnected" },
        {
          placeholder: t("Disconnected from {0}. Enter reconnects.", this.remote.host),
          items: [choice("reconnect", t("Reconnect")), choice("close", t("Close Remote Connection"))],
        },
      )
    })
  }

  /** Starts the window, then opens a file, or the files of a restart. */
  async start(open?: string | OpenEditors): Promise<void> {
    this.rpc.on("fs/changed", (params) => this.run(() => this.onFsChanged(params)))
    this.rpc.on("settings/changed", (params) =>
      this.run(async () => {
        await this.applySettings(params.state)
        for (const state of params.buffers) this.update(state)
      }),
    )
    this.rpc.on("keybindings/changed", (state) => this.run(async () => this.applyKeybindings(state)))
    this.rpc.on("agents/event", (params) => this.run(async () => this.onAgentEvent(params)))
    this.rpc.on("scm/changed", (params) =>
      this.run(async () => {
        for (const state of params.buffers) this.update(state)
        this.scheduleScm()
      }),
    )
    this.renderer.on("resize", this.onResize)
    this.renderer.keyInput.on("keypress", this.onKeypress)
    this.renderer.keyInput.on("paste", this.onPasteEvent)
    this.editorGroup = typeof open === "object" && open.home === false
    this.focus = this.editorGroup ? "editor" : "chat"
    this.run(async () => {
      await this.applySettings(await this.rpc.call("settings/get", {}))
      this.applyKeybindings(await this.rpc.call("keybindings/get", {}))
      // Without an answer the trust stays unknown: extensions see an untrusted folder.
      await this.trust.load().catch((e: unknown) => this.flash(t("Workspace Trust: {0}", errorText(e)), true))
      await this.debug.load().catch((e: unknown) => this.flash(t("Run and Debug: {0}", errorText(e)), true))
      await this.tree.load()
      await this.refreshScm()
      if (typeof open === "string") await this.previewFile(open)
      else if (open && !this.editorGroup) {
        if (open.diff) this.compareFiles(open.diff.original, open.diff.modified)
        else if (open.active) await this.previewFile(open.active)
      } else if (open) {
        // A file that cannot be opened again does not keep the others closed.
        for (const file of open.files) await this.openFile(file).catch(() => {})
        if (open.active) await this.openFile(open.active)
        if (open.diff) this.compareFiles(open.diff.original, open.diff.modified)
      }
    })
    await this.queue
    this.startExtensions()
  }

  /** Starts the extension host; the window does not wait for it. */
  private startExtensions(): void {
    const options =
      this.options.extensions === undefined
        ? { dir: extensionsDir(), launcher: processLauncher(join(tmpdir(), `vstui-extensions-${process.pid}.log`)) }
        : this.options.extensions
    if (!options || this.disposed || this.destroyed) return
    const service = new ExtensionsService(this.rpc, this.root, this.port(), { launcher: options.launcher, extensionsDir: options.dir })
    this.extensions = service
    this.lang.providers.add(service.languageProvider())
    this.run(async () => {
      const settings = this.settingsModel.state ?? (await this.rpc.call("settings/get", {}))
      void service.start(settings).catch((e: unknown) => this.run(async () => this.flash(t("Extensions did not start: {0}", errorText(e)), true)))
    })
  }

  /** Stops the extension host: extensions get `deactivate`. The owner of
   * the window calls it when the window closes (the app, on a switch or quit). */
  async dispose(): Promise<void> {
    this.disposed = true
    this.closePicker()
    if (this.extensionsTimer) clearTimeout(this.extensionsTimer)
    await Promise.all([this.extensions?.stop(), this.clipboard.dispose?.()])
  }

  /** Ends the extension host at once, also during `dispose`: the UI exits. */
  kill(): void {
    this.disposed = true
    this.extensions?.kill()
  }

  /** What the extensions service may do in the window. */
  private port(): WorkbenchPort {
    return {
      queue: (task) => this.queued(task),
      flash: (text, error) => this.run(async () => this.flash(text, error)),
      pick: (request) => this.pick(request),
      textSize: () => this.textSize,
      tabs: () => this.tabs,
      update: (state) => this.update(state),
      showBuffer: async (state, preserveFocus) => {
        if (!this.tabs.some((t) => t.bufferId === state.bufferId)) {
          this.tabs.push(state)
          this.extensions?.opened(state)
        }
        this.main.showBuffer(state.bufferId)
        this.activeGroup = "main"
        if (!preserveFocus) this.focus = "editor"
      },
      clipboardRead: () => this.clip?.text ?? "",
      clipboardWrite: (text) => {
        this.clip = { text, linewise: false }
        this.clipboard.write(text)
      },
      executeBuiltin: (command, args) => this.builtin(command, args),
      builtinCommands: () => [...COMMANDS.map((c) => c.id), ...SPECIAL_COMMANDS],
      settingsChanged: async (result) => {
        await this.applySettings(result.state)
        for (const state of result.buffers) this.update(state)
      },
      changed: () =>
        this.run(async () => {
          this.extensionsModel.setInstalled(this.extensions?.extensions() ?? [])
          // Extensions may bring snippets.
          this.snippets.forget()
          // Their keys and themes come and go with them. Status and output
          // updates change neither: a chord waiting for its second key goes on.
          const keys = JSON.stringify(this.extensions?.keybindings() ?? [])
          if (keys !== this.extensionKeys) {
            this.extensionKeys = keys
            this.compileKeys()
          }
          const themes = JSON.stringify(extensionThemes(this.extensions?.extensions() ?? []))
          const first = !this.extensionsListed
          this.extensionsListed = true
          if (themes !== this.extensionThemes || first) {
            this.extensionThemes = themes
            this.applyColorTheme(true)
          }
        }),
      trusted: () => this.trust.trusted,
    }
  }

  /** Runs `task` in the queue and gives back its result. */
  private queued<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const cancel = () => reject(new Error("The window is closed."))
      if (this.destroyed) return cancel()
      this.waiting.add(cancel)
      this.run(async () => {
        try {
          resolve(await task())
        } catch (e) {
          reject(e)
        } finally {
          this.waiting.delete(cancel)
        }
      })
    })
  }

  /** Shows an extension's picker after the ones before it. */
  private pick(request: PickRequest): Promise<number[] | string | null> {
    const answer = this.picks.then(
      () =>
        new Promise<number[] | string | null>((resolve) => {
          const cancel = () => resolve(null)
          if (this.destroyed || this.disposed) return cancel()
          this.waiting.add(cancel)
          this.run(async () => {
            this.waiting.delete(cancel)
            this.closePicker()
            if (request.kind === "items") this.picker.showChoices(request)
            else this.picker.showInput(request)
            this.pickDone = resolve
          })
        }),
    )
    this.picks = answer.catch(() => {})
    return answer
  }

  /** Closes the picker: an extension's picker answers "closed", and an
   * open question gets no answer. */
  private closePicker(): void {
    this.cancelWorkspaceSearch()
    this.releaseQueueReview()
    this.picker.open = false
    this.picker.custom = null
    this.pickAt = undefined
    this.dropAsking()
    const done = this.pickDone
    this.pickDone = null
    done?.(null)
  }

  /** Runs an extension's command without holding up the window: it may
   * ask the window for things. */
  private runExtensionCommand(command: string, args: unknown[] = []): void {
    const service = this.extensions
    if (!service?.running) return this.flash(t("Extensions are not running."), true)
    void service.execute(command, args).catch((e: unknown) => this.run(async () => this.flash(errorText(e), true)))
  }

  /** A VS Code command an extension runs (`commands.executeCommand`). */
  private async builtin(command: string, args: unknown[]): Promise<unknown> {
    const spec = commandSpec(command)
    if (spec) {
      await this.runAction(spec.action, args[0], null)
      return null
    }
    switch (command) {
      case "setContext":
        if (typeof args[0] === "string") this.contexts.set(args[0], args[1])
        return null
      case "workbench.action.reloadWindow":
        return null
      case "vscode.diff": {
        const path = (arg: unknown) => {
          if (typeof arg === "string") return arg.startsWith("file://") ? fileURLToPath(arg) : resolve(this.root, arg)
          const uri = arg as { scheme?: string; fsPath?: string } | null
          if (uri?.scheme === "file" && uri.fsPath) return uri.fsPath
          throw new Error("vscode.diff accepts file paths and file URIs only")
        }
        this.compareFiles(path(args[0]), path(args[1]), typeof args[2] === "string" ? args[2] : undefined)
        return null
      }
      case "vscode.open": {
        // A Uri, a file:// URI string, or a plain path, which is taken as it is.
        const target = args[0] as { fsPath?: string; scheme?: string } | string | undefined
        const path = typeof target === "string" ? (target.startsWith("file://") ? fileURLToPath(target) : target) : target?.scheme === "file" ? target.fsPath : undefined
        if (!path) throw new Error("vscode.open opens files only")
        return this.openFile(path)
      }
      case "workbench.extensions.installExtension": {
        const id = typeof args[0] === "string" ? args[0] : ""
        const [namespace, name] = id.split(".")
        if (!namespace || !name) throw new Error(`not an extension id: ${id}`)
        this.installGallery(namespace, name)
        return null
      }
    }
    throw new Error(`command '${command}' not found`)
  }

  /**
   * Runs `task` after all earlier tasks, so it sees their results: the open
   * tabs, the active tab and the buffer states. Only event handlers call this.
   * Tasks call each other directly; a task that queued more work would run
   * that work after input that came later.
   */
  private run(task: () => Promise<void>): void {
    this.pending++
    this.queue = this.queue
      .then(() => {
        this.taskStart = Date.now()
        return this.destroyed ? undefined : task()
      })
      .catch((e: unknown) => {
        // Every request fails once the connection is gone: say why once.
        const host = this.remote?.host
        const text = host && this.remoteModel.disconnected ? t("Disconnected from {0}.", host)
          : host && this.remoteModel.reconnecting ? t("Reconnecting to {0}…", host)
          : e instanceof Error ? e.message : String(e)
        this.flash(text, true)
      })
      .finally(() => {
        if (--this.pending === 0) this.stalledQuit = false
        // The main editor is changed only by tasks: after each, unlocked
        // previews follow it.
        this.followActiveEditor()
        this.sync()
      })
  }

  /** A task has waited on the server for longer than `STALL_MS`. */
  private stalled(): boolean {
    return this.pending > 0 && Date.now() - this.taskStart > STALL_MS
  }

  /** Ctrl+Q while the server does not answer: nothing can be saved, so it
   * quits, after a second press when changes are unsaved. */
  private quitStalled(): void {
    const dirty = this.tabs.filter((t) => t.dirty).length + Number(this.workspaceMarkdown.dirty)
    if (dirty > 0 && !this.stalledQuit) {
      this.stalledQuit = true
      const text = plural(
        dirty,
        t("The server is not answering. Press Ctrl+Q again to quit; unsaved changes in {0} file will be lost.", dirty),
        t("The server is not answering. Press Ctrl+Q again to quit; unsaved changes in {0} files will be lost.", dirty),
      )
      this.flash(text, true)
      return this.sync()
    }
    this.options.onQuit()
  }

  /**
   * Runs a task for one user input. A "press again" question is open only
   * until the next input: the task gets it, and any other input drops it.
   */
  private input(task: (confirm: Confirm | null) => Promise<void>): void {
    this.run(async () => {
      const confirm = this.confirm
      this.confirm = null
      if (confirm) this.message = null
      await task(confirm)
    })
  }

  private async onKey(k: KeyEvent, confirm: Confirm | null): Promise<void> {
    // Resolve the target in input order. F2 and the game number can arrive together.
    if (this.arcade.visible) {
      if (!this.isQuitKey(k)) return this.arcade.key(k)
      this.arcade.close()
    }
    if (this.workspaceMarkdown.ownsInput || (this.workspaceMarkdown.visible && this.isQuitKey(k))) {
      if (!this.isQuitKey(k)) return this.workspaceMarkdown.key(k)
      if (this.workspaceMarkdown.dirty) return this.workspaceMarkdown.close(() => this.input(() => this.quit(confirm)))
      this.workspaceMarkdown.discard()
      return this.quit(confirm)
    }
    if (this.slashChat) {
      if (pasteShortcut(k)) return this.pasteClipboard()
      const input = this.slashChat.input
      if (isChatNewline(k)) {
        input.insert("\n")
        return this.closeComposerMenu()
      }
      if (k.name === "escape") {
        if (input.text === "/") input.set("")
        return this.closeComposerMenu()
      }
      const enter = k.name === "return" || k.name === "enter"
      if (this.referenceSearch && k.name === "tab" && !k.shift && !k.ctrl && !k.meta && !k.super) {
        return this.composerMenu.key({ ...k, name: "enter" })
      }
      if (this.composerMenu.visible && (enter || ["up", "down", "pageup", "pagedown"].includes(k.name))) {
        return this.composerMenu.key(k)
      }
      // Leave an unmatched agent command editable on the first Enter.
      if (enter) return this.closeComposerMenu()
      if (input.key(k)) {
        if (!this.referenceSearch) return this.completeSlash(this.slashChat)
        if (["left", "right", "home", "end"].includes(k.name)) return this.closeComposerMenu()
        return this.completeReference(this.slashChat)
      }
      this.closeComposerMenu()
    }
    if (this.composerOverlay.visible) {
      if (this.isQuitKey(k)) {
        this.closeComposerMenu()
        return this.quit(confirm)
      }
      if (this.modelPicker.visible) return this.modelPicker.key(k)
      return this.composerMenu.key(k)
    }
    if (this.voice.chat && k.name === "escape" && !this.picker.open && !this.settingsBackdrop.visible) return this.voice.cancel()
    if (this.settingsView.visible && !this.isQuitKey(k)) {
      const intent = this.settingsModel.key(k)
      if (intent) await this.onSettings(intent)
      return
    }
    if (this.workspaceSettings.visible && !this.isQuitKey(k)) return this.workspaceSettings.key(k)
    if (this.usageDetails.visible && !this.isQuitKey(k)) {
      if (k.name === "up" || k.name === "down") return this.usageDetails.scroll(k.name === "up" ? -1 : 1)
      this.usageDetails.visible = false
      if (k.name === "escape") return
      if (k.name === "enter" || k.name === "return") return this.openAccounts()
    }
    if (this.detailsFocused && this.details.visible && !this.picker.open && !k.ctrl && !k.meta) {
      if (this.appearance.groupChatsByProject && (k.name === "left" || k.name === "right")) return this.details.key(k)
      if (["up", "down", "enter", "return", "escape", "home", "end", "pageup", "pagedown", "+"].includes(k.name)) return this.details.key(k)
      this.detailsFocused = false
    }
    if (this.asking?.kind === "record") return this.onRecordKey(k, this.asking)
    const picker = this.picker.open
    const waiting = this.resolver.pending !== null
    if (!picker && !waiting && this.focus === "editor") {
      // The rename box takes every key until Enter or Escape; an open
      // completion list or hover takes its own keys: they come before the
      // key bindings, so no binding takes them by accident.
      const renaming = this.lang.rename.open
      if ((await this.lang.key(k)) || renaming) return
    }
    if (!picker) this.leaveEmptyTerminal()
    const chord = chordOf(k)
    if (!picker && this.focus === "chat" && !this.agentsModel.terminal && this.agentsModel.selection.active) {
      const chat = this.agentsModel
      if ((k.ctrl || k.super) && k.name === "c") return this.copyMessage(chat.selection.selected(chat.transcript()))
      if (k.name !== "pageup" && k.name !== "pagedown") chat.selection.clear()
      if (k.name === "escape") return
    }
    const pane = !picker && this.focus === "chat" ? this.agentsModel.terminal : undefined
    if (!picker && (pane || this.terminalFromChat) && k.ctrl && k.name === "\\") return this.splitTerminal()
    if (!picker && (pane || this.terminalFromChat) && k.ctrl && (k.name === "pageup" || k.name === "pagedown" || k.name === "tab")) {
      const previous = k.name === "pageup" || k.shift
      if (this.terminalFromChat && k.name === "tab") return this.onTerminal(previous ? "previous" : "next")
      return this.workspaceAction(previous ? "previousChat" : "nextChat")
    }
    if (pane?.id !== undefined) this.term.select(pane.id)
    const terminal = !picker && (this.terminalFocused() || !!pane)
    const resolved = chord ? this.resolver.press(chord, bindingFilter(this.contextKeys(), picker, terminal)) : ({ kind: "none" } as const)
    if (waiting && this.message !== null && this.message === this.chordNote) this.message = null
    switch (resolved.kind) {
      case "chord":
        this.flash(t("({0}) was pressed. Waiting for second key of chord...", chordLabel(resolved.first)), false)
        this.chordNote = this.message
        return
      case "noCommand":
        return this.flash(t("The key combination ({0}) is not a command.", resolved.keys.map(chordLabel).join(", ")), false)
      case "run":
        // Chat accepts Ctrl+J in place of the default panel toggle. Explicit shortcuts still win.
        if (!picker && !terminal && !waiting && this.focus === "chat" && resolved.binding.source === "default" && isChatNewline(k)) break
        return this.runCommand(resolved.binding.command, resolved.binding.args, confirm)
    }
    if (!terminal && (picker || this.focus === "chat") && this.inputSource && inputSourceKey(k)) {
      return this.changeInputSource()
    }
    if (picker) return this.pickerKey(k)
    if (k.name === "escape" && this.agentsModel.queue.editing && !terminal &&
        (this.focus === "chat" || (this.focus === "sidebar" && this.sidebarView === "agents"))) {
      this.agentsModel.queue.cancelEdit(this.agentsModel)
      return this.sendNextQueued()
    }
    // A focused terminal gets every key no binding took.
    if (pane && pane.id === undefined) {
      if (k.name === "return" || k.name === "enter") return this.workspaceAction("paneTerminal")
      return
    }
    if (terminal) {
      if (k.name.toLowerCase() === "c" && (k.super || k.ctrl) && !k.meta && !k.option) {
        const selected = this.term.takeSelection()
        if (selected) return this.copyMessage(selected, true)
        if (k.super || k.shift) return
      }
      if (pasteShortcut(k, true)) return this.pasteClipboard()
      return this.term.key(k)
    }
    if ((this.focus === "chat" || (this.focus === "sidebar" && this.sidebarView === "agents")) && pasteShortcut(k)) {
      return this.pasteClipboard()
    }
    if (this.focus === "chat") {
      if (k.name === "f2" && !k.ctrl && !k.meta && !k.super && !k.shift && !k.option && this.appearance.showGames) {
        return this.workspaceAction("games")
      }
      if (k.name === "tab") return this.workspaceAction(k.ctrl ? (k.shift ? "previousChat" : "nextChat") : "menu")
      if (k.ctrl && k.name === "\\") return this.workspaceAction(this.layout.split ? "unsplit" : "split")
      if ((k.sequence === "@" || k.sequence === "$") && !k.ctrl && !k.meta && !k.super && !k.option) {
        const chat = this.agentsModel
        chat.input.insert(k.sequence)
        if (!this.remote && referenceQuery(chat.input)) {
          if (!this.trust.trusted) return this.flash(t("Disabled in Restricted Mode"), false)
          const account = chat.accountId && k.sequence === "$" ? this.accounts?.directory(chat.accountId) : undefined
          this.referenceSearch = new ReferenceSearch(this.rpc, this.root, this.options.skillEnv ?? process.env, account)
          return this.completeReference(chat)
        }
        return
      }
      if (k.sequence === "/" && !k.ctrl && !k.meta && !k.super && this.agentsModel.input.empty) {
        this.agentsModel.input.insert("/")
        return this.completeSlash(this.agentsModel)
      }
      const guide = this.guideKey(k)
      if (guide) return this.workspaceAction(guide)
      const intent = this.agentsModel.key(k)
      if (intent) await this.onAgents(intent)
      return
    }
    if (this.focus === "git") {
      const intent = this.scmModel.key(k)
      if (intent) await this.onScm(intent, confirm)
      return
    }
    if (this.reviewing && this.focus === "editor" && this.group().diff() && k.name === "escape") {
      return this.workspaceAction(this.group().diff()?.source.kind === "git" ? "git" : "chat")
    }
    if (this.focus === "sidebar") return this.onSidebarKey(k, confirm)
    if (this.focus === "panel") return this.onPanelKey(k)
    if (this.focus === "find") {
      const intent = this.findModel.key(k)
      if (intent) await this.onFind(intent)
      return
    }
    // The focused breadcrumbs take only their commands' keys, as VS Code's.
    if (this.focus === "breadcrumbs") return
    const preview = this.activePreview()
    if (preview) return this.onPreviewKey(preview, k)
    if (this.group().diff()) return this.diffView.key(k)
    const action = editorAction(k)
    if (action) await this.onEditor(action)
  }

  /** The first-run guide's keys, while it shows under an empty message box:
   * Enter tries the step, the arrows go back and skip, Escape closes it. */
  private guideKey(k: KeyInput): WorkspaceAction | undefined {
    const guide = this.panes.guide()
    if (!guide || !this.agentsModel.input.empty || k.ctrl || k.meta || k.super || k.option || k.shift) return
    switch (k.name) {
      case "return":
      case "enter":
        return "guideUse"
      case "escape":
        return "guideClose"
      case "left":
        return guide.first ? undefined : "guideBack"
      case "right":
        return guide.last ? undefined : "guideNext"
    }
  }

  /** A key for the open picker: the theme picker previews its selection. */
  private async pickerKey(k: KeyInput): Promise<void> {
    const intent = this.picker.key(k)
    if (intent) await this.onPicker(intent)
    if (this.asking?.kind === "theme") this.previewTheme()
  }

  /** Whether `k` is a key that quits, by the bindings that apply anywhere. */
  private isQuitKey(k: KeyEvent): boolean {
    const chord = chordOf(k)
    return chord !== null && this.bindings.some((b) => b.command === "workbench.action.quit" && b.keys.length === 1 && sameChord(b.keys[0]!, chord))
  }

  /** The context keys `when` clauses test, as things are now. */
  private contextKeys(): (key: string) => unknown {
    return contextKeys({
      focus: this.focus,
      pickerOpen: this.picker.open,
      chatInputFocus: !this.agentsModel.terminal && !this.detailsFocused,
      sidebarOpen: this.atHome ? this.focus === "git" || !!this.chatBrowser : this.sidebarOpen,
      sidebarView: this.focus === "git" ? "scm" : this.sidebarView,
      sidebarTextInput: this.focus === "git" ? this.scmModel.field === "message" : this.sidebarTextInput(),
      findOpen: this.findModel.open && this.activeTab() !== undefined,
      panelOpen: this.panelOpen,
      panelView: this.panel.active()?.id ?? null,
      terminalCount: this.term.model.list.length,
      actionKinds: this.lang.actions.kinds(this.activeTab() ?? null, this.lang.servers),
      suggestOpen: this.lang.completion.open,
      renameOpen: this.lang.rename.open,
      hoverOpen: this.lang.hover.open,
      trusted: this.trust.trusted,
      taskRunning: this.tasks.runner.running.size > 0,
      tab: this.atHome ? null : this.activeTab() ?? null,
      preview: this.atHome ? null : this.activePreview(),
      diff: this.atHome ? null : this.group().diff(),
      selectedForCompare: !!this.selectedForCompare,
      editorOpen: this.main.entries.length > 0 || (this.side?.entries.length ?? 0) > 0,
      navigate: { back: this.back.length > 0, forward: this.forward.length > 0 },
      remote: this.remote !== null,
      settings: this.settingsModel.state?.effective ?? {},
      extra: this.contexts,
      platform: process.platform,
      debug: this.debug.state,
      breadcrumbsVisible: this.breadcrumbs.visible,
      outline: {
        focus: this.outlineFocus && this.outlineOpen,
        followCursor: this.outline.followCursor,
        filterOnType: this.outline.filterOnType,
        sortBy: this.outline.sortBy,
        allCollapsed: this.outline.allCollapsed(),
        filtered: this.outline.filter !== "",
      },
    })
  }

  /** Whether the shown sidebar view's focus is in one of its text fields. */
  private sidebarTextInput(): boolean {
    switch (this.sidebarView) {
      case "search":
        return this.searchModel.field !== "results"
      case "scm":
        return this.scmModel.field === "message"
      case "extensions":
        return this.extensionsModel.field === "query"
      case "agents":
        return true
      case "debug":
        return this.debug.model.editing !== null
      case "explorer":
      case "settings":
      case "remote":
        return false
    }
  }

  /** Runs a command by its id, from a key binding: a built-in command, or
   * else an extension's. */
  private async runCommand(command: string, args: unknown, confirm: Confirm | null): Promise<void> {
    const spec = commandSpec(command)
    if (spec) return this.runAction(spec.action, args, confirm)
    if (SPECIAL_COMMANDS.includes(command)) {
      await this.builtin(command, args === undefined ? [] : [args])
      return
    }
    if (!this.extensions) return this.flash(t("command '{0}' not found", command), true)
    this.runExtensionCommand(command, args === undefined ? [] : [args])
  }

  /** Runs a registry command's action; `args` as keybindings.json gives them. */
  private async runAction(action: Action, args: unknown, confirm: Confirm | null): Promise<void> {
    if (action.kind === "command" || action.kind === "copy" || action.kind === "paste") return this.onEditor(action)
    if (action.kind === "quickOpen" && typeof args === "string") return this.openPicker(args)
    if (action.kind === "terminalSend") {
      const text = (args as { text?: unknown } | null | undefined)?.text
      if (typeof text === "string" && text) await this.term.send(text)
      return
    }
    if (action.kind === "type") {
      const text = (args as { text?: unknown } | null | undefined)?.text
      if (typeof text === "string" && text) await this.command({ type: "insert", text })
      return
    }
    // Run Task with a task's label; Insert Snippet with a snippet or its
    // name. Not awaited: they wait for the picker and for programs.
    if (action.kind === "tasks" && action.command === "runTask" && typeof args === "string") {
      void this.tasks.command("runTask", args).catch((e: unknown) => this.run(async () => this.flash(errorText(e), true)))
      return
    }
    if (action.kind === "snippets" && action.command === "insert" && args !== undefined && args !== null) {
      void this.snippets.command("insert", args)
      return
    }
    return this.onGlobal(action, confirm)
  }

  /** Takes the server's keybindings.json and compiles the bindings again. */
  private applyKeybindings(state: KeybindingsState): void {
    this.userKeys = state
    this.compileKeys()
  }

  /** The bindings of the registry, the extensions and keybindings.json.
   * Each error is flashed once, when it appears. */
  private compileKeys(): void {
    const { bindings, errors } = compileBindings(this.defaultKeys, this.extensions?.keybindings() ?? [], this.userKeys.entries)
    this.bindings = bindings
    this.resolver.bindings = bindings
    this.resolver.cancel()
    const all = keybindingErrors(this.userKeys, errors)
    const fresh = all.find((e) => !this.keyErrors.has(e))
    this.keyErrors = new Set(all)
    if (fresh) this.flash(fresh, true)
  }

  /** Preferences: Open Keyboard Shortcuts: every binding and command; Enter
   * records new keys for the selected one. */
  private openShortcuts(): void {
    const items = shortcutItems(
      this.bindings,
      (this.extensions?.commands() ?? []).map((c) => ({ id: c.command, title: c.title })),
    )
    this.ask({ kind: "shortcuts" }, { placeholder: t("Type to search keybindings"), items, searchDetail: true })
  }

  /** Asks for the keys of a shortcuts row. */
  private recordKeys(row: PickerItem): void {
    const typed = (text: string) => (text ? choice("keys", `${row.label}: ${text}`, t("Enter saves, Escape cancels")) : null)
    this.ask(
      { kind: "record", row: row.id, recorder: new KeyRecorder() },
      { placeholder: t("Press desired key combination and then press Enter ({0})", row.label), items: [], typed, typedFirst: true },
    )
  }

  /** A key while keys are recorded: Enter keeps them, Escape drops them,
   * any other key is recorded. */
  private async onRecordKey(k: KeyEvent, asking: { kind: "record"; row: string; recorder: KeyRecorder }): Promise<void> {
    const plain = !k.ctrl && !k.meta && !k.option && !k.shift
    if (plain && k.name === "escape") return this.closePicker()
    if (plain && (k.name === "return" || k.name === "enter")) {
      const keys = asking.recorder.keys
      if (keys.length === 0) return
      const result = await this.rpc.call("keybindings/add", { entries: recordedEntries(asking.row, keys) })
      this.closePicker()
      this.applyKeybindings(result.state)
      if (result.error) this.flash(result.error, true)
      return
    }
    const chord = chordOf(k)
    if (!chord) return
    asking.recorder.press(chord)
    this.picker.input.set(asking.recorder.label())
    this.picker.setItems(this.picker.promptItems())
  }

  private loadTheme(info: ThemeInfo): LoadedTheme {
    let theme = this.loadedThemes.get(info.path)
    if (!theme) {
      theme = loadTheme(info)
      this.loadedThemes.set(info.path, theme)
      // A file it could not read, or one outside its extension's folder.
      const error = theme.errors[0]
      if (error) this.flash(t("Color theme {0}: {1}", info.label, error), true)
    }
    return theme
  }

  /** Discover local files once per picker, never while previewing each row. */
  private refreshThemes(): void {
    const path = this.remote ? undefined : this.settingsModel.state?.user?.path
    if (!path) return
    for (const info of this.customThemes) this.loadedThemes.delete(info.path)
    this.themeDirectory = join(dirname(path), "themes")
    const found = userThemes(path)
    this.customThemes = found.themes
    if (found.errors[0]) this.flash(t("Color theme {0}: {1}", "JSON", found.errors[0]), true)
  }

  private themes(): ThemeInfo[] {
    const themes = workspaceThemes(this.customThemes)
    return this.atHome ? themes : [...themes, ...extensionThemes(this.extensions?.extensions() ?? [])]
  }

  /** Never overwrite an edited theme, even if the user chose a preset name. */
  private newTheme(name: string, template: object): string {
    const dir = this.themeDirectory
    mkdirSync(dir, { recursive: true })
    if (!lstatSync(dir).isDirectory()) throw new Error(t("expected {0}", dir))
    const stem = name.toLowerCase().replace(/[^a-z0-9]+/g, "-")
    for (let n = 1; ; n++) {
      const title = n === 1 ? name : name + " " + n
      const file = join(dir, stem + (n === 1 ? "" : "-" + n) + ".json")
      if (this.customThemes.some(info => info.label === title) || existsSync(file)) continue
      writeFileSync(file, JSON.stringify({ ...template, name: title }, null, 2) + "\n", { flag: "wx" })
      return file
    }
  }

  private async installTheme(name: string, template: object): Promise<void> {
    this.refreshThemes()
    if (!this.themeDirectory) return
    const installed = this.customThemes.find(t => t.label === name)
    if (installed && JSON.stringify(themeTemplate(installed)) === JSON.stringify(template)) {
      return this.chooseTheme(choice(installed.label, installed.label))
    }
    const file = this.newTheme(name, template)
    this.refreshThemes()
    const info = this.customThemes.find(t => t.path === file)
    if (info) await this.chooseTheme(choice(info.label, info.label))
  }

  private selectPreset(colorsOnly = false): void {
    this.refreshThemes()
    if (!this.themeDirectory) return
    const previous = currentTheme()
    const light = previous.type === "light"
    const base = findTheme(this.themeName, this.customThemes) ?? fallbackTheme(this.themeName)
    const options = colorsOnly
      ? themeVariants(themeTemplate(base), this.appearance.iconStyle)
      : [...themePresets(light ? "light" : "dark"), ...themePresets(light ? "dark" : "light")]
    const selected = colorsOnly ? options.find(option => option.colors["vstui.accent"] === previous.workspace.accent)?.name : undefined
    const presets = options.map(value => userTheme("", value))
    this.ask(
      { kind: "theme", previous, presets },
      { placeholder: colorsOnly ? t("Theme Colors") + "  ·  " + base.label : t("Theme Presets"), selected, items: presets.map((info, i) => ({
        ...choice(info.label, colorsOnly ? info.label.split(" · ").at(-1)! : info.label), swatch: themeSwatch(options[i]!),
      })) },
    )
    this.previewTheme()
  }

  private createTheme(): void {
    if (!this.themeDirectory) return
    if (this.generated.has(this.agentsModel)) return this.previewDesign(this.agentsModel)
    if (this.sessions.running) return this.flash(t("Wait for the agent to finish."), false)
    this.promptText(t("Describe the theme"), async description => {
      this.startChat()
      this.focus = "chat"
      await this.agentsSend(description.trim(), "theme")
    })
  }

  private createIcon(): void {
    if (!this.themeDirectory) return
    if (this.generated.has(this.agentsModel)) return this.previewDesign(this.agentsModel)
    if (this.sessions.running) return this.flash(t("Wait for the agent to finish."), false)
    const labels = { new: t("New Chat"), chats: t("Chats"), chat: t("Chat"), git: "Git", host: t("Host"), menu: t("Menu"), mark: t("Agents") }
    const items = iconSlots.map((slot, i) => choice(String(i), labels[slot], slot))
    this.showPick(t("Create Icon with Agent"), items, async index => {
      const slot = iconSlots[index]
      if (!slot) return
      this.promptText(t("Describe the icon"), async description => {
        this.startChat()
        this.focus = "chat"
        await this.agentsSend(description.trim(), slot)
      })
    })
  }

  private previewDesign(chat: Chat): void {
    const design = this.generated.get(chat)
    if (!design) return
    this.generated.delete(chat)
    const previous = currentTheme()
    const preview = "theme" in design ? loadTheme(userTheme("", design.theme))
      : { ...previous, icons: { ...previous.icons, [design.slot]: design.rows } }
    this.ask(
      { kind: "design", design, previous },
      { placeholder: "theme" in design ? t("Apply this theme?") : t("Apply this icon?"),
        items: [choice("cancel", t("Cancel")), choice("apply", t("Apply"))] },
    )
    applyTheme(preview)
  }

  private async saveIcon(icon: GeneratedIcon): Promise<void> {
    const base = findTheme(this.themeName, this.customThemes) ?? fallbackTheme(this.themeName)
    const template = themeTemplate(base)
    template.icons[icon.slot] = icon.rows
    await this.installTheme("My Icon", template)
  }

  /** Open a user file or create a new theme from a light or dark base. */
  private editTheme(): void {
    this.refreshThemes()
    if (!this.themeDirectory) return
    const options = workspaceThemes(this.customThemes)
    const items = options.map((info, i) => choice(String(i), info.user ? info.label : "+ " + info.label, info.user ? basename(info.path) : "JSON"))
    this.showPick(t("Theme JSON"), items, async (index) => {
      const info = options[index]
      if (!info) return
      if (info.user) return this.openThemeFile(info.path)
      const type = info.uiTheme === "vs" ? "light" : "dark"
      const file = this.newTheme("My " + type, {
        type,
        colors: { "vstui.accent": type === "light" ? "#c74628" : "#ff906c" },
        appearance: { iconSize: chatDefaults.iconSize, iconStyle: chatDefaults.iconStyle, chatWidth: chatDefaults.chatWidth },
      })
      await this.openThemeFile(file)
    })
  }

  private async openThemeFile(path: string): Promise<void> {
    if (this.editorGroup) return this.openFile(path)
    if (this.remote || dirname(path) !== this.themeDirectory || !lstatSync(this.themeDirectory).isDirectory()) {
      throw new Error(t("Skipped changes outside the workspace."))
    }
    if (this.workspaceMarkdown.dirty) {
      return this.workspaceMarkdown.close(() => this.input(() => this.openThemeFile(path)))
    }
    await this.workspaceMarkdown.openTheme(path, () => {
      this.refreshThemes()
      this.applyColorTheme(true)
    })
  }

  /** Applies the theme `workbench.colorTheme` names, when it changed or
   * `force`. For a name that is no installed theme, a built-in one of its
   * family (see `fallbackTheme`), and the status bar says so once. */
  private applyColorTheme(force = false): void {
    const value = this.settingsModel.state?.effective["workbench.colorTheme"]
    const name = typeof value === "string" ? value : DEFAULT_THEME
    if (name === this.themeName && !force) return
    if (this.asking?.kind === "theme" || this.asking?.kind === "design") return
    this.themeName = name
    // An extension may have changed its theme files.
    if (force) this.loadedThemes.clear()
    const extensions = extensionThemes(this.extensions?.extensions() ?? [])
    const found = findTheme(name, [...this.customThemes, ...extensions])
    const info = found ?? fallbackTheme(name)
    const known = this.extensionsListed || this.options.extensions === false
    if (!found && known && this.themeWarned !== name) {
      this.themeWarned = name
      this.flash(t("Color theme '{0}' is not installed. Using {1}.", name, info.label), false)
    }
    applyTheme(this.loadTheme(info))
  }

  /** Preferences: Color Theme: the selection previews its theme. */
  private selectTheme(): void {
    this.refreshThemes()
    const themes = this.themes()
    const current = findTheme(this.themeName, themes) ?? findTheme(DEFAULT_THEME, [])!
    this.ask(
      { kind: "theme", previous: currentTheme() },
      { placeholder: t("Select Color Theme (Up/Down Keys to Preview)"), items: themeItems(themes), selected: themeSettingName(current) },
    )
  }

  /** Shows the selected theme while the theme picker is open. */
  private previewTheme(): void {
    const id = this.picker.current()?.id
    const presets = this.asking?.kind === "theme" ? this.asking.presets : undefined
    const info = id ? (presets ?? this.themes()).find((t) => themeSettingName(t) === id) : undefined
    if (info) applyTheme(presets ? loadTheme(info) : this.loadTheme(info))
  }

  /** Writes the chosen theme: to the workspace when it sets one, else for the user. */
  private async chooseTheme(item: PickerItem): Promise<void> {
    const state = this.settingsModel.state
    const inWorkspace = [state?.workspace, state?.workspaceBase].some((l) => l?.values["workbench.colorTheme"] !== undefined)
    const info = this.themes().find((t) => themeSettingName(t) === item.id)
    if (!info) return
    applyTheme(this.loadTheme(info))
    // `.vscode/settings.json` gets VS Code's id, so VS Code knows it too.
    const vscodeFile = inWorkspace && (state?.workspace.path.endsWith(join(".vscode", "settings.json")) ?? false)
    const value = themeSettingValue(info, vscodeFile)
    this.themeName = value
    await this.setSetting(inWorkspace ? "workspace" : "user", "workbench.colorTheme", value)
    if (this.atHome && currentTheme().appearance.showGames && this.appearance.showGames) this.arcade.open()
  }

  private configureLocale(): void {
    const current = currentLocale()
    const available = availableLocales()
    const system = resolveLocale({ env: process.env, available })
    const saved = readArgvLocale(this.options.argvFile ?? argvPath())
    const automatic = !saved.locale?.trim() || saved.locale.trim().toLowerCase() === SYSTEM_LOCALE
    const selected = automatic && system === current ? SYSTEM_LOCALE : current
    const items = [ENGLISH, ...LOCALES]
      .filter(l => available.includes(l.id))
      .map(l => choice(l.id, `${l.name} (${l.id})`, l.id === selected ? t("Current") : undefined))
    const detail = selected === SYSTEM_LOCALE ? t("Current") + " · " + localeName(system) : localeName(system)
    items.unshift(choice(SYSTEM_LOCALE, t("System default"), detail))
    this.ask({ kind: "locale", system }, { placeholder: t("Select Display Language"), items, selected })
  }

  /** Save the preference even when the automatic and explicit languages match. */
  private chooseLocale(preference: string, system: string): void {
    const file = this.options.argvFile ?? argvPath()
    const saved = readArgvLocale(file)
    if (saved.error || (saved.locale?.trim() || SYSTEM_LOCALE) !== preference) {
      try {
        writeArgvLocale(file, preference)
      } catch (e) {
        return this.flash(t("Could not write argv.json: {0}", errorText(e)), true)
      }
    }
    const locale = preference === SYSTEM_LOCALE ? system : preference
    if (locale === currentLocale()) return
    this.ask(
      { kind: "restart", locale },
      {
        placeholder: t("To change the display language, vstui needs to restart."),
        items: [choice("restart", t("Restart")), choice("cancel", t("Cancel"))],
      },
    )
  }

  /** Restarts the window in `locale` with the same folder and files, after
   * the question about unsaved changes. */
  private restartIn(locale: string): void {
    const restart = this.options.onRestart
    if (!restart) return this.flash(t("The display language changes when vstui starts again."), false)
    this.askLeave((go) => {
      if (go) restart(locale, this.openEditors())
    })
  }

  private async onDebug(intent: DebugIntent): Promise<void> {
    if (intent === "showView") return this.showView("debug")
    if (intent === "toggleRepl") return this.togglePanel("debugConsole")
    if (intent === "showHover") {
      this.focus = "editor"
      return this.lang.command("hover")
    }
    return this.debug.command(intent)
  }

  /** A key for the panel's PROBLEMS or DEBUG CONSOLE tab. */
  private async onPanelKey(k: KeyEvent): Promise<void> {
    if (this.panel.active()?.id === "debugConsole") {
      const intent = this.debug.console.key(k)
      if (intent?.kind === "close") this.focus = "editor"
      if (intent?.kind === "evaluate") this.debug.evaluate(intent.expression)
      return
    }
    const intent = this.lang.problems.key(k)
    if (intent === "close") this.focus = "editor"
    if (intent === "open") await this.openProblem()
  }

  /** Opens the selected problem's file at its start. */
  private async openProblem(): Promise<void> {
    const current = this.lang.problems.current()
    if (!current) return
    const { line, column } = current.problem
    await this.openAt(current.path, line, column, column)
  }

  /** Restored terminal slots have no process id until the user starts them. */
  private terminalRemoved(id: number): void {
    const owner = this.sessions.chats.find(chat => chat.shells.find(id))
    if (owner) {
      owner.shells.remove(id)
      if (!owner.shells.current()) owner.shellsVisible = false
    }
    if (owner?.workspaceTab === this.agentsModel.workspaceTab && this.terminalFromChat) {
      const next = this.shellGroup.current()
      if (next) this.term.select(next.id)
      else this.hidePanel()
    }
    const tab = this.sessions.chats.find(chat => chat.terminal?.id === id)
    if (tab) {
      if (!tab.terminal?.owner && tab.shells.current()) {
        // The explicit pane ended, but its other shells still need an owner.
        tab.terminal = undefined
        tab.customTitle = undefined
      } else this.layout.close(tab)
      const active = this.agentsModel.terminal?.id
      if (this.focus === "chat" && active !== undefined) this.term.select(active)
    }
    this.leaveEmptyTerminal()
  }

  private focusShell(): void {
    const entry = this.shellGroup.current()
    if (!entry) return
    this.detailsFocused = false
    this.agentsModel.shellsVisible = true
    this.term.select(entry.id)
    this.showPanel("terminal")
    this.terminalFromChat = true
  }

  private hideShell(): void {
    this.agentsModel.shellsVisible = false
    if (this.terminalFromChat) this.hidePanel()
  }

  /** The editor keeps its existing empty-terminal prompt. */
  private leaveEmptyTerminal(): void {
    if (!this.terminalFocused() || this.term.model.current()) return
    if (this.terminalFromChat) this.hidePanel()
    else this.focus = "editor"
  }

  /** The terminal shows in the panel and has the keys. */
  private terminalFocused(): boolean {
    return this.focus === "panel" && this.panelOpen && this.panel.active()?.id === "terminal"
  }

  /** View: Toggle Terminal (VS Code): shows the terminal, with a new one
   * when there is none, and focuses it; when it is focused, hides the panel. */
  private async toggleTerminal(): Promise<void> {
    if (this.atHome) {
      if (this.agentsModel.shellsVisible) return this.hideShell()
      return this.shellGroup.current() ? this.focusShell() : this.newTerminal(this.agentsModel.workspaceTab.restoredIndex)
    }
    if (this.terminalFocused()) return this.hidePanel()
    const entry = this.term.model.current()
    if (!entry) return this.newTerminal()
    this.term.select(entry.id)
    this.showPanel("terminal")
  }

  /** Terminal: Create New Terminal. */
  private async newTerminal(restore?: number): Promise<void> {
    const owner = this.atHome ? this.agentsModel.workspaceTab : undefined
    this.term.guessWidth(owner ? this.workspaceHeader.width : this.editor.width)
    const entry = await this.term.create()
    if (!owner) return this.showPanel("terminal")
    if (restore !== undefined) {
      const label = owner.removeRestoredShell(restore)
      if (label) this.term.rename(label, entry.id)
    }
    owner.shells.attach(entry)
    if (owner === this.agentsModel.workspaceTab) this.focusShell()
  }

  private shellActions() {
    const { shells, restoredShells, restoredIndex } = this.agentsModel.workspaceTab
    const actions = shells.actions()
    for (const [index, name] of restoredShells.entries()) {
      actions.push({
        id: "restore:" + index, label: (actions.length + 1) + ": " + name + " ↵",
        active: !shells.current() && index === restoredIndex,
      })
    }
    return actions
  }

  private async shellAction(id: string): Promise<void> {
    if (id === "new") return this.newTerminal()
    const slot = /^(close:)?restore:(\d+)$/.exec(id)
    if (slot) {
      const index = Number(slot[2])
      const owner = this.agentsModel.workspaceTab
      if (owner.restoredShells[index] === undefined) return
      if (!slot[1]) return this.newTerminal(index)
      owner.removeRestoredShell(index)
      return
    }
    if (id.startsWith("close:")) {
      const entry = this.shellGroup.find(Number(id.slice(6)))
      if (entry) this.confirmCloseShell(entry.id)
      return
    }
    if (id === "next" || id === "previous" || id === "rename" || id === "kill") {
      if (!this.shellGroup.current()) return
      this.focusShell()
      return this.onTerminal(id)
    }
    if (id === "list") {
      const current = this.shellGroup.current()
      const actions = this.shellActions()
      if (this.shellGroup.list.length > 1) actions.push(
        { id: "next", label: t("Focus Next Terminal"), active: false },
        { id: "previous", label: t("Focus Previous Terminal"), active: false })
      actions.push({ id: "new", label: t("Create New Terminal"), active: false })
      if (current) actions.push({ id: "rename", label: t("Rename the terminal"), active: false },
        { id: "kill", label: t("Kill the Active Terminal Instance"), active: false })
      const items = actions.map((action, i) => choice(String(i), action.label, action.active ? "✓" : ""))
      return this.showPick(t("Terminal"), items, async index => {
        const item = actions[index]
        if ((item?.id === "rename" || item?.id === "kill") && current !== this.shellGroup.current()) return
        if (item) await this.shellAction(item.id)
      }, { header: true, selected: current ? this.shellGroup.active : this.agentsModel.workspaceTab.restoredIndex })
    }
    const entry = this.shellGroup.find(Number(id))
    if (!entry) return
    this.shellGroup.select(entry.id)
    this.focusShell()
  }

  private confirmCloseShell(id: number): void {
    const entry = this.term.model.find(id)
    if (!entry) return
    this.showPick(t("Kill the Active Terminal Instance"), [choice("0", t("Cancel")), choice("1", t("Close tab"), entry.name)], async index => {
      if (index === 1 && this.term.model.find(id) === entry) await this.term.close(id)
    })
  }

  private async onTerminal(command: TerminalCommand): Promise<void> {
    switch (command) {
      case "kill":
        if (this.terminalFromChat) {
          const shell = this.shellGroup.current()
          if (shell) this.confirmCloseShell(shell.id)
          return
        }
        return this.term.kill()
      case "next":
      case "previous":
        if (this.terminalFromChat) {
          this.shellGroup.next(command === "next" ? 1 : -1)
          const shell = this.shellGroup.current()
          if (shell) this.term.select(shell.id)
          return
        }
        this.showPanel("terminal")
        this.term.model.next(command === "next" ? 1 : -1)
        return
      case "clear":
        return this.term.clear()
      case "rename": {
        const entry = this.term.model.current()
        if (!entry) return
        const typed = (text: string) =>
          choice(text, text.trim() || entry.ownName, text.trim() ? t("Rename the terminal") : t("Give the terminal its own name back"))
        this.ask({ kind: "renameTerminal", id: entry.id }, { placeholder: t("Enter terminal name"), items: [], typed, typedFirst: true }, entry.name)
        return
      }
    }
  }

  /** Shows the panel with a tab and focuses it. */
  private showPanel(id: string): void {
    if (id !== "terminal" || !this.terminalFocused()) this.terminalFromChat = false
    this.panelOpen = true
    this.panel.activeId = id
    this.focus = "panel"
  }

  private hidePanel(): void {
    const chat = this.terminalFromChat && this.terminalFocused()
    this.panelOpen = false
    this.terminalFromChat = false
    if (this.focus === "panel") this.focus = chat ? "chat" : "editor"
  }

  /** View: Toggle Panel, and View: Toggle Problems: shows the tab and
   * focuses it; when it is focused already, hides the panel. */
  private togglePanel(id: string | null): void {
    const tabId = id ?? this.panel.active()?.id ?? "problems"
    if (this.panelOpen && this.focus === "panel" && this.panel.active()?.id === tabId) return this.hidePanel()
    this.showPanel(tabId)
  }

  private async previewFile(path: string, line = 1): Promise<void> {
    if (this.workspaceMarkdown.dirty) {
      return this.workspaceMarkdown.close(() => this.input(() => this.previewFile(path, line)))
    }
    const name = isAbsolute(path) ? relative(this.root, path) : path
    if (!this.atHome) this.focus = "chat"
    await this.workspaceMarkdown.openFile(name.split(sep).join("/"), line)
  }

  private async openAt(path: string, line: number, start: number, end: number, encoding: "chars" | "utf16" = "chars"): Promise<void> {
    if (!this.editorGroup) return this.previewFile(path, line + 1)
    const here = this.here()
    if (here) {
      this.back.push(here)
      if (this.back.length > 50) this.back.shift()
      this.forward = []
    }
    await this.openFile(path)
    if (encoding === "chars") return this.command({ type: "select", line, start, end })
    const tab = this.activeTab()
    if (!tab) return
    const selection = { anchor: { line, character: start }, active: { line, character: end } }
    this.update(await this.rpc.call("buffer/select", { bufferId: tab.bufferId, selections: [selection] }))
  }

  /** Where the cursor is. */
  private here(): Location | null {
    const tab = this.activeTab()
    return tab ? { path: tab.path, line: tab.cursorLine - 1, col: tab.cursorCol - 1 } : null
  }

  /** Go Back (`back`) or Go Forward. */
  private async navigate(back: boolean): Promise<void> {
    const to = (back ? this.back : this.forward).pop()
    if (!to) return
    const here = this.here()
    if (here) (back ? this.forward : this.back).push(here)
    await this.openFile(to.path)
    await this.command({ type: "select", line: to.line, start: to.col, end: to.col })
  }

  private async onLanguage(command: LanguageCommand): Promise<void> {
    if (command === "symbols") return this.openPicker("@")
    if (command === "workspaceSymbols") return this.openPicker("#")
    if (command === "back" || command === "forward") return this.navigate(command === "back")
    if (this.focus !== "editor" && command !== "restart") this.focus = "editor"
    return this.lang.command(command)
  }

  /** A key for the focused sidebar view. */
  private async onSidebarKey(k: KeyEvent, confirm: Confirm | null): Promise<void> {
    if (this.chatBrowser && k.name === "escape") return this.focusChat()
    if (this.sidebarView === "explorer" && this.outlineFocus && this.outlineOpen) {
      const intent = this.outline.key(k)
      if (intent?.kind === "leave") this.focus = "editor"
      if (intent?.kind === "reveal") await this.revealOutline(intent.row, intent.focus)
      return
    }
    if (this.sidebarView === "explorer") {
      const action = explorerAction(k)
      if (action) await this.onExplorer(action)
      return
    }
    if (this.sidebarView === "search") {
      const intent = this.searchModel.key(k)
      if (intent) await this.onSearch(intent, confirm)
      return
    }
    if (this.sidebarView === "scm") {
      const intent = this.scmModel.key(k)
      if (intent) await this.onScm(intent, confirm)
      return
    }
    if (this.sidebarView === "agents") {
      const intent = this.agentsModel.key(k)
      if (intent) await this.onAgents(intent)
      return
    }
    if (this.sidebarView === "extensions") {
      const intent = this.extensionsModel.key(k)
      if (intent) await this.onExtensions(intent, confirm)
      return
    }
    if (this.sidebarView === "remote") {
      const intent = this.remoteModel.key(k)
      if (intent) await this.onRemote(intent)
      return
    }
    if (this.sidebarView === "debug") {
      const intent = this.debug.model.key(k)
      if (intent && (await this.debug.onView(intent)) === "close") this.focus = "editor"
      return
    }
    if (k.name === "escape") this.focus = "editor"
  }

  /** What a key in the extensions view asks for. */
  private async onExtensions(intent: ExtensionsIntent, confirm: Confirm | null): Promise<void> {
    switch (intent.kind) {
      case "close":
        this.focus = "editor"
        return
      case "search":
        return this.scheduleExtensionsSearch()
      case "install":
        return this.installGallery(intent.namespace, intent.name)
      case "setEnabled":
        return this.setExtensionEnabled(intent.id, intent.enabled)
      case "uninstall":
        if (confirm?.kind !== "uninstall" || confirm.id !== intent.id) {
          this.confirm = { kind: "uninstall", id: intent.id }
          return this.flash(t("Press Delete again to uninstall {0}.", intent.name), true)
        }
        return this.uninstallExtension(intent.id)
      case "details": {
        // Extensions are on this machine; a remote window opens the remote host's files.
        const readme = this.remote ? undefined : ["README.md", "readme.md", "README"].map((name) => join(intent.info.path, name)).find((p) => existsSync(p))
        if (readme) return this.openFile(readme)
        return this.flash(intent.info.description || t("{0} has no README.", intent.info.id), false)
      }
    }
  }

  private scheduleExtensionsSearch(): void {
    if (this.extensionsTimer) clearTimeout(this.extensionsTimer)
    this.extensionsTimer = setTimeout(() => {
      this.extensionsTimer = null
      const query = this.extensionsModel.query.text.trim()
      const service = this.extensions
      if (!query) return
      if (!service?.running) return this.run(async () => this.extensionsModel.setResults(query, [], t("Extensions are not running.")))
      service.search(query).then(
        (results) => this.run(async () => this.extensionsModel.setResults(query, results, null)),
        (e: unknown) => this.run(async () => this.extensionsModel.setResults(query, [], errorText(e))),
      )
    }, EXTENSIONS_SEARCH_DELAY_MS)
  }

  /** Runs extension work outside the queue: it waits for the host, which
   * may ask the window for things. Errors go to the status bar. */
  private background(task: (service: ExtensionsService) => Promise<void>): void {
    const service = this.extensions
    if (!service?.running) return this.flash(t("Extensions are not running."), true)
    task(service)
      .catch((e: unknown) => this.run(async () => this.flash(errorText(e), true)))
      .finally(() =>
        this.run(async () => {
          this.extensionsModel.busy = null
        }),
      )
  }

  private extensionName(id: string): string {
    const info = this.extensions?.extensions().find((e) => e.id.toLowerCase() === id.toLowerCase())
    return info ? info.displayName || info.name : id
  }

  private installGallery(namespace: string, name: string): void {
    this.extensionsModel.busy = t("Installing {0}…", `${namespace}.${name}`)
    this.background(async (service) => {
      const id = await service.installGallery(namespace, name)
      this.run(async () => this.flash(t("Installed {0}", this.installedLabel(id)), false))
    })
  }

  private installedLabel(id: string): string {
    const info = this.extensions?.extensions().find((e) => e.id === id)
    return info ? `${info.displayName || info.name} v${info.version}` : id
  }

  /** Extensions: Install from VSIX...: asks for the file's path. */
  private installVsix(): void {
    this.background(async (service) => {
      const typed = await this.pick({
        kind: "input",
        title: null,
        prompt: t("Path of the VSIX file to install. Enter installs it, Escape cancels."),
        placeholder: t("Path of the VSIX file"),
        value: "",
        password: false,
        message: null,
      })
      if (typeof typed !== "string" || !typed.trim()) return
      const path = typed.trim().replace(/^~(?=\/)/, process.env.HOME ?? "~")
      // The file is on this machine, also in a remote window.
      const id = await service.installVsix(isAbsolute(path) ? path : resolve(this.remote ? process.cwd() : this.root, path))
      this.run(async () => this.flash(t("Installed {0}", this.installedLabel(id)), false))
    })
  }

  private setExtensionEnabled(id: string, enabled: boolean): void {
    this.background(async (service) => {
      await service.setEnabled(id, enabled)
      this.run(async () => this.flash(enabled ? t("Enabled {0}", this.extensionName(id)) : t("Disabled {0}", this.extensionName(id)), false))
    })
  }

  private uninstallExtension(id: string): void {
    const name = this.extensionName(id)
    this.background(async (service) => {
      await service.uninstall(id)
      this.run(async () => this.flash(t("Uninstalled {0}", name), false))
    })
  }

  /** Extensions: Enable, Disable or Uninstall Extension: asks which one. */
  private pickExtension(action: "enable" | "disable" | "uninstall"): void {
    this.background(async (service) => {
      const list = service.extensions().filter((e: ExtensionInfo) => (action === "enable" ? !e.enabled : action === "disable" ? e.enabled : true))
      if (list.length === 0) {
        const none = { enable: t("No extension is disabled."), disable: t("No extension is enabled."), uninstall: t("No extension is installed.") }
        return this.run(async () => this.flash(none[action], false))
      }
      const title = { enable: t("Choose an extension to enable"), disable: t("Choose an extension to disable"), uninstall: t("Choose an extension to uninstall") }[action]
      const items = list.map((e) => ({ label: e.displayName || e.name, description: e.id }))
      const chosen = await this.pick({ kind: "items", title, placeholder: null, items, canPickMany: false })
      const info = Array.isArray(chosen) && chosen.length > 0 ? list[chosen[0]!] : undefined
      if (!info) return
      if (action === "uninstall") return this.uninstallExtension(info.id)
      return this.setExtensionEnabled(info.id, action === "enable")
    })
  }

  /** Output: Show Output Channel...: asks which channel. */
  private pickOutput(): void {
    this.background(async (service) => {
      const names = [...service.outputs.keys()]
      if (names.length === 0) return this.run(async () => this.flash(t("No extension has written output."), false))
      const chosen = await this.pick({ kind: "items", title: t("Choose an output channel"), placeholder: null, items: names.map((label) => ({ label })), canPickMany: false })
      const name = Array.isArray(chosen) ? names[chosen[0] ?? -1] : undefined
      if (name !== undefined) await this.queued(() => service.showOutput(name))
    })
  }

  /** Contributed commands of enabled extensions, for the palette, with
   * when it lists them. */
  private extensionCommands(): Command[] {
    const clauses = this.extensions?.paletteClauses() ?? new Map()
    return (this.extensions?.commands() ?? []).map((c) => ({
      id: c.command,
      title: c.title,
      english: c.english,
      when: clauses.get(c.command),
      action: { kind: "extensionCommand", command: c.command },
    }))
  }

  /** What a key or click in the REMOTE view asks for. */
  private async onRemote(intent: RemoteIntent): Promise<void> {
    switch (intent.kind) {
      case "close":
        this.focus = "editor"
        return
      case "connect":
        return this.remoteConnect()
      case "host":
        return this.askFolder(intent.host)
      case "open":
        return this.leave({ kind: "remote", ...intent.folder })
      case "closeRemote":
        return this.remoteClose()
      case "reconnect":
        return this.remoteReconnect()
    }
  }

  /** Reads the SSH hosts and recent remote folders from this machine. */
  private async refreshRemote(): Promise<void> {
    const [hosts, recent] = await Promise.all([this.local.call("remote/hosts", {}), this.local.call("remote/recent", {})])
    this.remoteModel.setHosts(hosts.hosts, hosts.configFile)
    this.remoteModel.setRecent(recent.folders)
    if (this.details.machines.length) this.details.machines = this.remoteModel.machines()
  }

  private async chooseMachine(host: string | null): Promise<void> {
    if (!host) return this.remote ? this.remoteClose() : this.remoteConnect()
    if (host === this.remote?.host) return this.remoteModel.offline ? this.remoteReconnect() : this.remoteMenu()
    return this.askFolder(host)
  }

  private async machineMenu(): Promise<void> {
    await this.refreshRemote()
    const machines = this.remoteModel.machines()
    const items = machines.map((machine, i) => choice(String(i), machine.host ?? t("Local Machine"), machineStatus(machine)))
    items.push(choice(String(items.length), t("Connect to Host...")))
    this.showPick(t("Machines"), items, async i => {
      const machine = machines[i]
      if (machine) return this.chooseMachine(machine.host)
      return this.remoteConnect()
    })
  }

  /** Opens a question in the picker. */
  private ask(asking: Asking, prompt: Prompt, text = ""): void {
    this.closePicker()
    this.asking = asking
    this.picker.ask(prompt, text)
  }

  /** Forgets the open question: a question about unsaved changes that got
   * no answer means stay. */
  private dropAsking(): void {
    const asking = this.asking
    this.asking = null
    if (asking?.kind === "leave") asking.done(false)
    // The theme picker closed without a theme: back to the one before.
    if (asking?.kind === "theme" || asking?.kind === "design") applyTheme(asking.previous)
  }

  /** Remote-SSH: Connect to Host...: a host of the SSH config, a recent
   * folder, or a typed `user@host`. */
  private async remoteConnect(): Promise<void> {
    await this.refreshRemote()
    const items = [
      ...this.remoteModel.hosts.map((host) => choice(JSON.stringify({ host }), host)),
      ...this.remoteModel.recent.map((f) => choice(JSON.stringify(f), `${f.path} [SSH: ${f.host}]`, t("recent"))),
    ]
    const typed = (text: string) => (text ? choice(JSON.stringify({ host: text }), text, t("Connect to a new host")) : null)
    this.ask({ kind: "host" }, { placeholder: t("Select a host, or type user@host"), items, typed })
  }

  /** Asks for the folder to open on `host`; Enter on nothing opens the home folder. */
  private async askFolder(host: string): Promise<void> {
    const error = hostError(host)
    if (error) return this.flash(error, true)
    const items = this.remoteModel.recent.filter((f) => f.host === host).map((f) => choice(f.path, f.path, t("recent")))
    const typed = (text: string) => choice(text, text || "~", text ? t("Open this folder") : t("Open the home folder"))
    this.ask({ kind: "folder", host }, { placeholder: t("Folder on {0}. Enter opens the home folder.", host), items, typed, typedFirst: true })
  }

  /** Switches the window to `target`, asking first about unsaved changes
   * unless `force` (the server that holds them is gone). */
  private leave(target: LaunchTarget, force = false): void {
    if (force) return this.options.onSwitch?.(target)
    this.askLeave((go) => {
      if (go) this.options.onSwitch?.(target)
    })
  }

  /** Asks Save All, Don't Save or Cancel when changes are unsaved; `done`
   * hears whether to go on. It is not awaited: the answer is a later key.
   * A yes remembers each buffer's version, for `confirmLeave(true)`. */
  private askLeave(done: (go: boolean) => void): void {
    if (this.workspaceMarkdown.dirty) {
      return this.workspaceMarkdown.close(() => this.askLeave(done), () => done(false))
    }
    const answered = (go: boolean) => {
      if (go) this.leftAt = new Map(this.tabs.map((t) => [t.bufferId, t.version]))
      done(go)
    }
    const dirty = this.tabs.filter((t) => t.dirty).length
    if (dirty === 0) return answered(true)
    this.ask(
      { kind: "leave", done: answered },
      {
        placeholder: plural(
          dirty,
          t("Save changes to {0} file before leaving this window?", dirty),
          t("Save changes to {0} files before leaving this window?", dirty),
        ),
        items: [choice("save", t("Save All")), choice("discard", t("Don't Save")), choice("cancel", t("Cancel"))],
      },
    )
  }

  /** Runs a command in a new terminal, as tasks do (VS Code's task
   * terminal); the terminal stays after the command ends until a key closes
   * it. `reveal` "always" (the default) shows it in the panel, and moves
   * the focus there only with `focus`; "silent" and "never" do not show it
   * (see `revealTerminal`). With `reuse`, an ended terminal of the same
   * name is replaced in its place; a running one is an error. `exited`
   * resolves with the exit code; with none when the terminal is killed,
   * the command ends by a signal, or the server or the window goes away.
   * Call it from an event handler or a task of the window's queue. */
  async runInTerminal(spec: TaskTerminalSpec): Promise<{ id: number; exited: Promise<number | null> }> {
    const old = spec.reuse ? this.term.model.list.find((t) => t.command && t.name === spec.name) : undefined
    if (old && !old.exited) throw new Error(t("Task {0} is already running", spec.name))
    const reveal = spec.reveal ?? "always"
    this.term.guessWidth(this.editor.width)
    const entry = await this.term.create({
      command: spec.command,
      name: spec.name,
      cwd: spec.cwd,
      env: spec.env,
      onOutput: spec.onOutput,
      activate: reveal === "always" || old?.id === this.term.model.current()?.id,
      replace: old?.id,
    })
    if (reveal === "always") this.revealTerminal(entry.id, spec.focus ?? false)
    this.sync()
    return { id: entry.id, exited: this.term.exited(entry.id) }
  }

  /** Runs a task by its label, for a debug configuration's
   * `preLaunchTask`: true when it succeeded, or a watcher got ready; a
   * task that runs already counts. Never await it inside the input queue
   * (a key's or a command's task): the trust question, the input boxes and
   * `runInTerminal` all wait for the queue, so it would never end. */
  runTaskByLabel(label: string): Promise<boolean> {
    return this.tasks.runTaskByLabel(label)
  }

  /** Shows a terminal in the panel; with `focus`, it gets the keys. */
  revealTerminal(id: number, focus: boolean): void {
    if (!this.term.model.find(id)) return
    if (!this.shellGroup.find(id)) this.terminalFromChat = false
    else if (this.terminalFromChat) this.shellGroup.select(id)
    this.term.select(id)
    this.panelOpen = true
    this.panel.activeId = "terminal"
    if (focus) this.focus = "panel"
    this.sync()
  }

  /** Closes a terminal, active or not; its `exited` resolves with none. */
  async killTerminal(id: number): Promise<void> {
    await this.term.close(id)
    this.sync()
  }

  /** How a terminal's program ended, as `runInTerminal`'s `exited`; at
   * once when it ended already. */
  terminalExited(id: number): Promise<number | null> {
    return this.term.exited(id)
  }

  /** Asks about unsaved changes right before the app closes this window:
   * edits may have come in while the next folder was opening. Resolves
   * true to close (after Save All or Don't Save), false to stay. With
   * `changedOnly`, it asks only when a buffer changed since the last
   * answer to the question, as a restart asked right before. */
  confirmLeave(changedOnly = false): Promise<boolean> {
    if (this.destroyed) return Promise.resolve(false)
    return new Promise((resolve) =>
      this.run(async () => {
        // The server that holds the changes is gone: nothing can be saved.
        if (this.remoteModel.offline) return resolve(true)
        const left = this.leftAt
        const changed = (t: BufferState) => t.dirty && (left?.get(t.bufferId) ?? -1) < t.version
        if (changedOnly && left && !this.workspaceMarkdown.dirty && !this.tabs.some(changed)) return resolve(true)
        this.askLeave(resolve)
      }),
    )
  }

  /** The files of the main group's tabs, and the active one: what a
   * restart opens again. */
  openEditors(): OpenEditors {
    const files = this.main.entries.flatMap((e) => {
      const tab = e.kind === "buffer" ? this.buffer(e.bufferId) : undefined
      return tab && !tab.isVirtual ? [tab.path] : []
    })
    const active = this.mainTab()
    return { files, active: active && !active.isVirtual ? active.path : null, home: this.atHome }
  }

  /** Remote: Close Remote Connection: back to the local folder. */
  private async remoteClose(): Promise<void> {
    if (!this.remote) return this.flash(t("This window is not connected to a remote host."), false)
    return this.leave({ kind: "local" }, this.remoteModel.offline)
  }

  /** Remote-SSH: Reconnect, after the connection dropped. */
  private async remoteReconnect(): Promise<void> {
    if (!this.remote) return this.flash(t("This window is not connected to a remote host."), false)
    if (this.remoteModel.reconnecting) {
      this.flash(t("Reconnecting to {0}…", this.remote.host), false)
      return this.options.onReconnectNow?.()
    }
    if (!this.remoteModel.disconnected) return this.flash(t("Connected to {0}.", this.remote.host), false)
    this.options.onSwitch?.({ kind: "remote", ...this.remote })
  }

  /** A click on the remote indicator: Connect to Host in a local window,
   * the connection's commands in a remote one. */
  private async remoteMenu(): Promise<void> {
    if (!this.remote) return this.remoteConnect()
    const items = [
      ...(this.remoteModel.offline ? [choice("reconnect", t("Reconnect"))] : []),
      choice("close", t("Close Remote Connection")),
      choice("connect", t("Connect to Host...")),
    ]
    this.ask({ kind: "remoteMenu" }, { placeholder: `SSH: ${this.remote.host}`, items })
  }

  /** The answer to a question in the picker. */
  private async onAnswer(asking: Asking, item: PickerItem): Promise<void> {
    switch (asking.kind) {
      case "projectFolder":
        // Keyboard navigation can enter a child before the initial sidebar
        // click guard expires. The next list has its own click targets.
        this.pickerView.ignorePressesUntil = 0
        return asking.accept(item)
      case "host": {
        const answer = JSON.parse(item.id) as { host: string; path?: string }
        if (answer.path !== undefined) return this.leave({ kind: "remote", host: answer.host, path: answer.path })
        return this.askFolder(answer.host)
      }
      case "folder": {
        const error = remotePathError(item.id)
        if (error) return this.flash(error, true)
        return this.leave({ kind: "remote", host: asking.host, path: item.id })
      }
      case "leave":
        if (item.id === "cancel") return asking.done(false)
        if (item.id === "save") {
          try {
            await this.saveAll()
          } catch (e) {
            asking.done(false)
            throw e
          }
        }
        return asking.done(true)
      case "theme": {
        if (!asking.presets) return this.chooseTheme(item)
        applyTheme(asking.previous)
        const preset = asking.presets.find((t) => t.id === item.id)
        if (preset) await this.installTheme(preset.id, themeTemplate(preset))
        return
      }
      case "design":
        applyTheme(asking.previous)
        if (item.id !== "apply") return
        if ("theme" in asking.design) return this.installTheme(asking.design.theme.name, asking.design.theme)
        await this.saveIcon(asking.design)
        return
      case "shortcuts":
        return this.recordKeys(item)
      case "record":
        return
      case "renameTerminal": {
        const title = item.id.trim()
        if (title && !isChatTitle(title)) return this.flash(t("Enter a single line of up to 256 characters."), true)
        const tab = this.sessions.chats.find(chat => chat.terminal?.id === asking.id)
        if (tab) tab.customTitle = title || undefined
        return this.term.rename(title, asking.id)
      }
      case "openExternal":
        return this.openExternal(asking.url, item.id)
      case "locale":
        return this.chooseLocale(item.id, asking.system)
      case "restart":
        if (item.id === "restart") return this.restartIn(asking.locale)
        return
      case "clearHistory":
        if (item.id !== "clear") return
        await this.history.clear()
        return
      case "disconnected":
      case "remoteMenu":
        if (item.id === "reconnect") return this.remoteReconnect()
        if (item.id === "close") return this.remoteClose()
        if (item.id === "connect") return this.remoteConnect()
        return
    }
  }

  private focusChat(): void {
    if (this.agentsModel.terminal) {
      const chat = this.sessions.members(this.agentsModel).find(tab => tab.layoutId === this.agentsModel.workspaceTab.selectedId)
      if (chat && !chat.terminal) return this.activateChat(chat)
      this.startChat(this.agentsModel.providerId, true)
    }
    this.focus = "chat"
  }

  private activateChat(chat: Chat): void {
    chat.returnToChat()
    this.layout.select(chat)
    this.focus = "chat"
    this.previewDesign(chat)
  }

  private get inputSource() {
    if (this.remote) return undefined
    return this.options.switchInputSource ?? (process.platform === "darwin" ? switchInputSource : undefined)
  }

  private async changeInputSource(): Promise<void> {
    const result = await this.inputSource?.()
    if (result === "missing") this.flash(t("Add Korean and English in macOS Keyboard settings."), true)
    else if (result === "failed") this.flash(t("Unable to switch the input source."), true)
    else if (result) this.flash(result === "ko" ? "한글" : "ABC", false)
  }

  private async updateAppearance(edit: (user: Partial<typeof chatDefaults>) => void): Promise<void> {
    if (this.remote) return
    const user = parseAppearance(this.settingsModel.state?.user?.values[APPEARANCE_KEY])
    edit(user)
    await this.setSetting("user", APPEARANCE_KEY, Object.keys(user).length ? user : null)
  }

  private toggleDock(): Promise<void> {
    const enabled = this.appearance.toolbar === "dock"
    return this.updateAppearance(user => {
      if (enabled) {
        if (user.sidebarPosition) user.toolbar = user.sidebarPosition
        else if (appearance().toolbar === "dock") user.toolbar = "top"
        else delete user.toolbar
        delete user.sidebarPosition
      } else {
        if (user.toolbar && user.toolbar !== "dock") user.sidebarPosition = user.toolbar
        user.toolbar = "dock"
      }
    })
  }

  private dockMenu(): void {
    const current = this.appearance
    const user = parseAppearance(this.settingsModel.state?.user?.values[APPEARANCE_KEY])
    const alignment = { left: t("Left"), center: t("Center"), right: t("Right") }
    const option = <K extends "dockSize" | "dockGap" | "dockAlign">(
      field: K, label: string, values: readonly (typeof chatDefaults)[K][], display: (value: (typeof chatDefaults)[K]) => string,
    ) => ({
      label, keys: display(current[field]), run: () => {
        const items = [choice("0", t("Default")), ...values.map((value, i) => choice(String(i + 1), display(value)))]
        this.showPick(label, items, async index => {
          await this.updateAppearance(settings => {
            if (index === 0) delete settings[field]
            else settings[field] = values[index - 1]
          })
          this.dockMenu()
        }, { selected: values.findIndex(value => value === user[field]) + 1 })
      },
    })
    pickMenu(this.menuHost, t("Dock"), [
      { label: current.toolbar === "dock" ? t("Disable Dock") : t("Enable Dock"), run: async () => {
        await this.toggleDock()
        this.dockMenu()
      } },
      option("dockSize", t("Icon Size"), [2, 3, 4], value => String(value ?? current.iconSize)),
      option("dockGap", t("Icon Spacing"), [0, 1, 2, 3, 4, 5], value => String(value ?? current.iconGap)),
      option("dockAlign", t("Alignment"), ["left", "center", "right"], value => alignment[value ?? "center"]),
    ])
  }

  private fontMenu(): void {
    const current = this.appearance
    const overrides = parseAppearance(this.settingsModel.state?.effective[APPEARANCE_KEY])
    const save = async (family?: string, scale?: number) => {
      const settings = { ...overrides }
      if (family) settings.fontFamily = family
      else delete settings.fontFamily
      if (scale !== undefined) settings.fontScale = scale
      else delete settings.fontScale
      await this.setSetting("user", APPEARANCE_KEY, Object.keys(settings).length ? settings : null)
    }
    pickMenu(this.menuHost, t("Font"), [
      { label: t("Font Family"), keys: current.fontFamily, run: () => {
        const names = workspaceFonts()
        this.showPick(t("Font Family"), [
          { ...choice("0", t("Use Theme Font")), fontPreview: { family: currentTheme().appearance?.fontFamily, scale: current.fontScale } },
          ...names.map((name, i) => ({ ...choice(String(i + 1), name), fontPreview: { family: name, scale: current.fontScale } })),
        ],
          async i => save(names[i - 1], overrides.fontScale), { selected: names.indexOf(current.fontFamily ?? "") + 1 })
      } },
      { label: t("Font Size"), keys: (current.fontScale ?? 100) + "%", run: () => {
        const sizes = [85, 90, 95, 100, 105, 110, 115, 120]
        const value = current.fontScale ?? 100
        if (!sizes.includes(value)) sizes.push(value)
        sizes.sort((a, b) => a - b)
        this.showPick(t("Font Size"), sizes.map((size, index) => ({ ...choice(String(index), size + "%"), fontPreview: { family: current.fontFamily, scale: size } })),
          async i => save(overrides.fontFamily, sizes[i]), { selected: sizes.indexOf(value) })
      } },
      { label: t("Use Theme Font"), run: () => save() },
    ])
  }

  private restoreLayout(layout: SavedLayout, onStartup = false): void {
    this.sessions.restore(layout.tabs, layout.active,
      id => id === "codex" || id === "claude" ? this.accounts?.active(id) : undefined)
    this.layout.restore(layout)
    this.detailsOpen = layout.details
    this.detailsFocused = false
    if (!onStartup || this.atHome) this.focus = layout.view
  }

  private splitChat(direction: SplitDirection | "auto" = "auto", newProvider?: string): void {
    this.focus = "chat"
    this.layout.divide(direction, () => {
      const { terminal } = this.agentsModel
      const providerId = newProvider ?? this.agentsModel.providerId
      if (terminal && !terminal.owner) return this.startChat(providerId, true, true)
      const account = providerId === "codex" || providerId === "claude" ? this.accounts?.active(providerId) : undefined
      this.sessions.addAgent(providerId, account)
    }, newProvider !== undefined)
  }

  /** Move the shell opened from + into the tree without restarting its process. */
  private dockTerminal(): void {
    if (!this.terminalFromChat || !this.terminalFocused()) return
    const owner = this.agentsModel
    const group = owner.shells
    const id = group.current()?.id
    if (id === undefined) return
    const existing = this.sessions.chats.find(tab => tab.terminal?.id === id)
    if (existing) this.activateChat(existing)
    else {
      this.sessions.addTerminalPane(id)
      this.layout.started(owner)
      const entry = this.term.model.find(id)
      if (entry && entry.name !== entry.ownName && isChatTitle(entry.name)) this.agentsModel.customTitle = entry.name
    }
    group.remove(id)
    if (!group.current()) owner.shellsVisible = false
    this.hidePanel()
    this.focus = "chat"
  }

  private async splitTerminal(direction: SplitDirection | "auto" = "auto"): Promise<void> {
    if (!this.layout.canDivide) return
    this.dockTerminal()
    const entry = await this.term.create()
    try {
      this.layout.divide(direction, () => this.sessions.addTerminalPane(entry.id), true)
      this.focus = "chat"
    } catch (error) {
      await this.term.close(entry.id)
      throw error
    }
  }

  /** A menu that opens at the pointer, or under the tab bar's "…". Its rows
   * act on the pane that had focus when it opened. */
  private menuAt(title: string, items: MenuItem[], at?: { x: number; y: number }): void {
    const target = this.agentsModel
    const rows = items.map(({ run, ...item }, i) => ({ ...choice(String(i), item.label), ...item }))
    this.showPick(title, rows, async i => {
      if (target === this.agentsModel) await items[i]?.run()
    }, { header: true, at })
  }

  /** What a new pane holds: an agent of any provider, or a terminal. */
  private addPaneMenu(direction: SplitDirection | "auto", at?: { x: number; y: number }): void {
    if (!this.layout.canDivide) return this.flash(t("No room for another pane."), true)
    const current = this.agentsModel
    const ids = this.sessions.providers()
    const items: PickerItem[] = ids.map((id, i) => ({ ...choice(String(i), this.sessions.name(id)), agentIcon: id }))
    items.push({ ...choice(String(ids.length), t("Terminal")), agentIcon: "terminal" })
    const selected = current.terminal ? ids.length : Math.max(0, ids.findIndex(id => id === current.providerId))
    this.showPick(t("Add Pane"), items, async index => {
      if (current !== this.agentsModel) return
      const id = ids[index]
      if (id === undefined) return this.splitTerminal(direction)
      this.dockTerminal()
      this.splitChat(direction, id)
    }, { header: true, selected, at })
  }

  /** Swap the focused pane with the one beside it, as the panes look now. */
  private movePane(direction: SplitDirection): void {
    const chat = this.agentsModel
    const other = this.panes.neighbor(chat.layoutId, direction)
    if (!other) return
    this.layout.tree = dropTab(this.layout.tree, chat.layoutId, other)
    this.focus = "chat"
  }

  private splitRatio(at?: { x: number; y: number }): void {
    const branch = parentSplit(this.layout.tree, this.agentsModel.layoutId)
    if (!branch) return
    const ratios = [20, 30, 40, 50, 60, 70, 80]
    if (!ratios.includes(branch.ratio)) {
      ratios.push(branch.ratio)
      ratios.sort((a, b) => a - b)
    }
    this.showPick(t("Split Ratio"), ratios.map((r, index) => choice(String(index), r + "% / " + (100 - r) + "%")), async i => {
      this.layout.tree = resizeSplit(this.layout.tree, branch, ratios[i]!)
    }, { header: true, selected: ratios.indexOf(branch.ratio), at })
  }

  /** The menu of one pane: add a pane beside it, move it, resize, rename or close it. */
  private paneMenu(at?: { x: number; y: number }): void {
    const chat = this.agentsModel
    const items: MenuItem[] = []
    const add = (label: string, run: MenuItem["run"], keys?: string) => { items.push({ label, keys, run }) }
    if (this.layout.canDivide) {
      add(t("Add Pane to the Right") + "…", () => this.addPaneMenu("right", at))
      add(t("Add Pane Below") + "…", () => this.addPaneMenu("down", at))
    }
    if (this.layout.split) {
      const moves = [
        ["left", t("Move Pane Left")], ["right", t("Move Pane Right")],
        ["up", t("Move Pane Up")], ["down", t("Move Pane Down")],
      ] as const
      for (const [direction, label] of moves) {
        if (this.panes.neighbor(chat.layoutId, direction)) add(label, () => this.movePane(direction))
      }
      if (parentSplit(this.layout.tree, chat.layoutId)) add(t("Split Ratio") + "…", () => this.splitRatio(at))
      add(t("Single View"), () => this.workspaceAction("unsplit"))
    }
    add(chat.terminal ? t("Rename the terminal") : t("Rename Chat"), () => this.renameChat(chat))
    add(this.sessions.grouped(chat) ? t("Close Pane") : t("Close tab"), () => this.closePane(chat))
    const name = chat.terminal ? this.paneTitle(chat) : chat.provider + " · " + chat.sidebarTitle()
    this.menuAt(name, items, at)
  }

  private paneTitle(chat: Chat): string {
    const id = chat.terminal?.id
    return (id === undefined ? undefined : this.term.model.find(id)?.name) ?? chat.title()
  }

  /** A pane closes alone while its tab keeps other agents; the last agent closes the tab. */
  private closePane(chat: Chat): void {
    if (!this.sessions.chats.includes(chat)) return
    if (chat !== this.agentsModel) this.activateChat(chat)
    const agents = this.sessions.members(chat).filter(member => !member.terminal)
    const alone = !this.sessions.grouped(chat) || (!chat.terminal && agents.length < 2)
    this.closeChat(alone ? "tab" : "pane")
  }

  private renameTab(chat: Chat): void {
    const tab = chat.workspaceTab
    this.closePicker()
    const prompt = t("Rename Tab")
    const value = tab.customTitle ?? ""
    this.picker.showInput({ title: null, prompt, placeholder: tabTitle(this.sessions.chats, chat), value, password: false, message: null })
    this.picker.input.selectFrom(0)
    this.pickDone = answer => {
      if (typeof answer !== "string" || !this.sessions.chats.some(other => other.workspaceTab === tab)) return
      const title = answer.trim()
      if (title === value) return
      if (title && !isChatTitle(title)) return this.flash(t("Enter a single line of up to 256 characters."), true)
      tab.customTitle = title || undefined
    }
  }

  private closeChat(scope: "tab" | "agent" | "pane" = "tab"): void {
    const chat = this.agentsModel
    const members = this.sessions.members(chat)
    const panes = this.sessions.terminalPanes(chat)
    if (scope === "tab" && (members.length > 1 || panes.length || chat.shells.current() || chat.workspaceTab.restoredShells.length)) {
      const busy = () => members.some(agent => agent.running || agent.question)
      if (busy()) return this.flash(t("Wait for the agent to finish."), false)
      const title = members.length > 1 ? t("Close this tab and all its agents and terminals?") : t("Close this tab and its terminals?")
      this.showPick(title, [choice("0", t("Cancel")), choice("1", t("Close tab"), members[0]!.sidebarTitle())], async index => {
        if (index !== 1 || this.agentsModel !== chat || busy()) return
        if (this.voice.chat && members.includes(this.voice.chat)) this.voice.cancel()
        const ids = chat.shells.list.map(entry => entry.id)
        for (const pane of panes) {
          if (pane.terminal?.id !== undefined) ids.push(pane.terminal.id)
          else this.layout.close(pane)
        }
        if (chat.terminal?.id !== undefined && !chat.terminal.owner) ids.push(chat.terminal.id)
        await Promise.all(ids.map(id => this.term.close(id)))
        for (const agent of members) if (agent !== chat) this.layout.close(agent)
        if (members.includes(chat)) this.layout.close(chat)
        this.focus = "chat"
      }, { holdQueue: chat })
      return
    }
    if (chat.running) return this.flash(t("Wait for the agent to finish."), false)
    const close = () => {
      if (this.voice.chat === chat) this.voice.cancel()
      this.layout.close(chat)
      this.focus = "chat"
    }
    const id = chat.terminal?.id
    if (id !== undefined && this.term.model.find(id)) return this.confirmCloseShell(id)
    if (!chat.entries.length && !chat.hasDraft) return close()
    this.showPick(t("Close this chat and discard its draft?"), [choice("0", t("Cancel")), choice("1", t("Close tab"))], async index => {
      if (index === 1) close()
    }, { holdQueue: chat })
  }

  /** The tab's panes to switch to, then what to do with the tab. Shortcuts
   * and states sit at the right edge of every row. */
  private tabMenu(at?: { x: number; y: number }): void {
    const current = this.agentsModel
    const agents = this.sessions.members(current).filter(chat => !chat.terminal)
    const grouped = this.sessions.grouped(current)
    const items: MenuItem[] = []
    const add = (label: string, run: MenuItem["run"], keys?: string) => { items.push({ label, keys, run }) }
    const state = (chat: Chat) => chat.question ? "?" : chat.running ? "●" : chat === current ? t("Active") : ""
    const shells = this.shellActions()
    const panes = this.sessions.terminalPanes(current)
    const list = grouped || shells.length > 0 || agents.some(agent => agent.latestGroup)
    if (list) {
      for (const agent of agents) {
        add(agent.provider + " · " + agent.sidebarTitle(), () => this.activateChat(agent), state(agent))
        const group = agent.latestGroup
        if (group) for (const worker of group.jobs) {
          add("    " + worker.symbol + " " + worker.title, () => this.workspaceAction({ chat: agent, group, worker }))
        }
      }
      for (const pane of panes) {
        add(t("Terminal") + " · " + this.paneTitle(pane), () => {
          if (this.sessions.chats.includes(pane)) this.activateChat(pane)
        }, state(pane))
      }
      for (const shell of shells) {
        add(t("Terminal") + " · " + shell.label, () => this.shellAction(shell.id), shell.active && this.terminalFromChat ? t("Active") : "")
      }
    }
    const count = items.length
    if (this.layout.canDivide) add(t("Add Pane") + "…", () => this.addPaneMenu("auto", at))
    add(t("Terminal"), () => this.toggleTerminal(), "Ctrl+`")
    if (this.layout.split) add(t("Single View"), () => this.workspaceAction("unsplit"))
    if (!this.remote) add(t("Layouts") + "…", () => this.workspaceAction("layouts"))
    if (grouped) add(t("Rename Tab"), () => this.renameTab(current))
    else add(current.terminal ? t("Rename the terminal") : t("Rename Chat"), () => this.renameChat(current))
    add(t("Close tab"), () => this.closeChat())
    const title = (grouped ? tabTitle(this.sessions.chats, current) : t("Tabs")) + (count ? " · " + count : "")
    this.menuAt(title, items, at)
  }

  private startChat(provider = this.agentsModel.providerId, force = false, dividing = false): void {
    const previous = this.agentsModel
    const account = provider === "codex" || provider === "claude" ? this.accounts?.active(provider) : undefined
    this.sessions.start(provider, account, force)
    if (!dividing) this.layout.started(previous)
  }

  private selectChatProvider(provider: string, options?: AgentOptions): void {
    if (this.agentsModel.terminal) this.startChat(provider)
    const chat = this.agentsModel
    const label = () => chat.modelLabel ?? (chat.providerId === "codex" ? "GPT" : chat.providerId === "claude" ? "Claude" : chat.provider)
    const previous = label()
    const switched = provider !== chat.providerId
    if (chat.planning && !supportsAgentOptions(provider)) throw new Error(t("Exit plan mode first with /plan off."))
    if (switched) {
      if (chat.running && (this.team?.chat === chat || this.compacting?.turn === chat.running.turn)) {
        throw new Error(t("Wait for the agent to finish."))
      }
      const account = provider === "codex" || provider === "claude" ? this.accounts?.active(provider) : undefined
      this.sessions.switchProvider(provider, account)
    }
    const changed = switched || (options && chat.options.model !== options.model)
    if (options) chat.options = options
    if (!changed) return
    chat.contextUsage = undefined
    chat.reportedModel = undefined
    const text = previous + " → " + label()
    if (chat.entries.length && !chat.running) chat.entries.push({ kind: "note", text })
    else this.flash(text, false)
  }

  private async completeReference(chat: Chat): Promise<void> {
    const search = this.referenceSearch
    const query = referenceQuery(chat.input)
    if (this.remote || !this.trust.trusted || !query || !search) return this.closeComposerMenu()
    const { revision, cursor } = chat.input
    const current = () => !this.destroyed && this.agentsModel === chat && chat.input.revision === revision && chat.input.cursor === cursor
    // The previous results have a different replacement range. Keep the search
    // active, but retire those click targets before waiting for the next list.
    this.composerOverlay.visible = false
    this.composerMenu.close()
    const matches = await search.matches(query).catch(error => {
      this.closeComposerMenu()
      throw error
    })
    if (!matches.length || !current()) {
      this.closeComposerMenu()
      if (!query.search && current()) this.flash(query.prefix === "$" ? t("No skills found.") : t("No results found."), false)
      return
    }
    this.slashChat = chat
    this.composerSource = "chat"
    this.composerOverlay.visible = true
    this.composerMenu.open("", matches.map(({ label, detail }, i) => choice(String(i), label, detail)), async index => {
      const selected = matches[index]
      if (!selected || !this.trust.trusted || !current()) return
      const files = chat.files.copy()
      await files.select(selected)
      if (!current() || !this.trust.trusted) return
      chat.input.replaceBeforeCursor(query.length, selected.token + " ")
      chat.files = files
    })
  }

  private completeSlash(chat: Chat): void {
    const query = chat.input.text
    if (!query.startsWith("/") || /^\/(?:parallel|orchestrate|plan)\s/i.test(query)) return this.closeComposerMenu()
    this.slashChat = chat
    this.composerSource = "chat"
    const matches = slashItems(query, !!this.remote)
    this.composerOverlay.visible = matches.length > 0
    if (!matches.length) return this.composerMenu.close()
    this.composerMenu.open("", matches, async index => {
      const command = matches[index]
      if (!command || this.agentsModel !== chat || chat.input.text !== query) return
      chat.input.set("")
      await this.workspaceAction(command.action)
    })
  }

  private closeComposerMenu(): void {
    this.referenceSearch = undefined
    this.slashChat = undefined
    this.composerOverlay.visible = this.modelPicker.visible = false
    this.composerMenu.close()
  }

  private contextWindow(chat: Chat): number | undefined {
    if (chat.providerId !== "codex" || !chat.options.model) return
    if (chat.contextUsage && !chat.contextUsage.turnOnly) return
    if (this.remote) return modelChoices("codex", this.remoteModels).find(model => model.id === chat.options.model)?.contextWindow
    let home: string | undefined
    if (chat.accountId) {
      // A missing or removed profile must never inherit the system catalog.
      try {
        home = this.accounts?.directory(chat.accountId)
      } catch {
        return
      }
      if (!home) return
    }
    return modelChoices("codex", home).find(model => model.id === chat.options.model)?.contextWindow
  }

  private inlineMenu(source: WorkspaceAction) {
    return {
      pick: (title: string, items: PickerItem[], accept: (index: number) => Promise<void>) => {
        this.composerSource = source
        this.composerMenu.open(title, items, accept)
        this.composerOverlay.visible = true
      },
      input: this.menuHost.input,
    }
  }

  private get menuHost() {
    return {
      pick: (title: string, items: PickerItem[], accept: (index: number) => Promise<void>) => this.showPick(title, items, accept),
      input: (title: string, accept: (value: string) => Promise<void>) => this.promptText(title, accept),
    }
  }

  private projectChatSummaries(path: string) {
    if (this.remote) return []
    return projectTabs(this.settingsModel.state?.user?.path, path, this.options.projectChats?.get(path))
  }

  private chatCount(path: string): number {
    return this.options.projectChats?.get(path)?.chats.length ?? 0
  }

  private loadProjects(): void {
    this.recentProjects = this.projects?.list().map(p => ({
      ...p, chatCount: this.chatCount(p.path), choosing: this.options.projectChats?.get(p.path)?.chats.some(chat => !!chat.question),
    })) ?? []
    this.project = this.recentProjects.find(p => p.path === this.root)
  }

  private switchProject(path: string, chatId?: string, projectTab?: "active" | "new"): void {
    if (this.remote) return
    if (path === this.root) {
      this.focus = "chat"
      if (projectTab === "new") this.startChat(this.agentsModel.providerId, true)
      return
    }
    if (this.sessions.running || this.team || this.voice.chat) return this.flash(t("Wait for the agent to finish."), false)
    if (projectPath(path) !== path) return this.flash(t("{0} not found", path), true)
    const open = () => this.leave({ kind: "local", path, chatId, projectTab })
    if (!this.term.model.list.some(entry => !entry.exited)) return open()
    this.showPick(t("Switch projects and stop running terminals?"), [
      choice("0", t("Cancel")), choice("1", t("Open Folder"), path),
    ], async index => {
      if (index === 1) open()
    })
  }

  private openProjects(browse = false): void | Promise<void> {
    const store = this.projects
    if (!store || this.remote) return
    const host: ProjectHost = {
      ...this.menuHost,
      folders: (prompt, accept) => this.ask({ kind: "projectFolder", accept }, prompt),
      changed: () => this.loadProjects(),
      chatCount: path => this.chatCount(path),
      open: path => this.switchProject(path, undefined, browse ? "active" : undefined),
    }
    if (browse) return showProjectFolders(host, this.root)
    showProjects(host, store, this.root)
  }

  private providerCli(provider: BuiltinProvider) {
    return providerProgram(provider, this.settingsModel.state?.user?.values[`agents.${provider}.path`])
  }

  private async checkProviderUpdate(provider: BuiltinProvider, version?: string) {
    if (this.destroyed || this.remote || !this.trust.trusted || !this.options.providerUpdates) return
    const status = this.sessions.cliStatus[provider] ??= {}
    const checkedAt = performance.now()
    status.checkedAt = checkedAt
    const cli = this.providerCli(provider)
    const update = cli ? await this.options.providerUpdates.check(provider, cli, version).catch(() => undefined) : undefined
    if (this.destroyed || !this.trust.trusted || status !== this.sessions.cliStatus[provider] || status.checkedAt !== checkedAt) return
    status.update = update
    if (this.picker.accountMenu) this.pickerView.requestRender()
    this.renderer.requestRender()
    return update
  }

  private async updateProvider(provider: BuiltinProvider): Promise<void> {
    if (this.destroyed || this.remote || !this.trust.trusted) return
    const cli = this.providerCli(provider)
    const { binary, update } = providerCommands[provider]
    if (!cli) return this.flash(t("{0} not found", binary), true)
    const spec = { name: binary + " " + update, command: [cli.program, update], cwd: cli.home, focus: true, reuse: true }
    const { exited } = await (this.options.taskTerminal?.(spec) ?? this.runInTerminal(spec))
    void exited.then(async code => {
      this.options.providerUpdates?.invalidate(provider)
      if (this.destroyed || !this.trust.trusted) return
      if (code !== 0) return this.notify(spec.name + " · " + t("Failed"), true)
      const current = await installedVersion(cli)
      if (this.destroyed || !this.trust.trusted || cli.program !== this.providerCli(provider)?.program) return
      if (current) this.notify(binary + " " + current, false)
      void this.checkProviderUpdate(provider, current)
    }).catch(() => {
      if (!this.destroyed) this.notify(spec.name + " · " + t("Failed"), true)
    })
  }

  private openAccounts(): void {
    const store = this.accounts
    if (!store || this.remote) return
    if (this.trust.trusted && this.options.providerUpdates) {
      for (const provider of builtinProviders) void this.checkProviderUpdate(provider)
    }
    showAccounts({
      ...this.menuHost,
      cliStatus: this.trust.trusted ? this.sessions.cliStatus : undefined,
      updateCli: this.trust.trusted ? provider => this.updateProvider(provider) : undefined,
      signIn: async account => {
        const program = this.settingsModel.state?.user?.values[`agents.${account.provider}.path`]
        const spec = signInCommand(account, store.directory(account.id), program)
        await this.signIn(spec)
      },
      antigravityLogin: async manual => {
        const program = antigravityProgram(this.settingsModel.state?.user?.values["agents.antigravity.path"])
        if (!program) return this.flash(t("{0} not found", "agy"), true)
        const command = manual ? [program, "login", "--no-browser"] : [program, "login"]
        await this.signIn({ name: "Antigravity", command, cwd: homedir(), focus: true, reuse: true },
          () => this.refreshAntigravity(program))
      },
      activateSystem: provider => {
        this.startChat(provider)
        this.focus = "chat"
      },
      antigravityUsage: () => this.refreshAntigravity(),
      activate: (provider, account) => {
        store.select(provider, account?.id)
        this.startChat(provider)
        this.focus = "chat"
        this.accountsChanged()
      },
      changed: () => this.accountsChanged(),
      refresh: () => this.refreshUsage(true),
    }, store, this.usageItems)
  }

  private refreshAntigravity(signedIn?: string): void {
    if (this.usageBar.refreshing && !signedIn) return
    const program = signedIn ?? antigravityProgram(this.settingsModel.state?.user?.values["agents.antigravity.path"])
    if (!program) return this.flash(t("{0} not found", "agy"), true)
    const request = ++this.usageRequest
    this.usageBar.refreshing = true
    void readAntigravityUsage(program).then(items => this.run(async () => {
      if (request !== this.usageRequest) return
      this.usageBar.refreshing = false
      this.antigravity = items.length ? { items, expires: Date.now() + 300_000 } : undefined
      if (!items.length && !signedIn) this.flash(t("No usage data available."), true)
      if (items.length) {
        this.usageItems = [...this.usageItems.filter(row => usageProviderName(row.name) !== "Antigravity"), ...items]
        if (this.usageDetails.visible && this.usageDetails.provider === "Antigravity") {
          this.usageDetails.show("Antigravity", t("System default"), undefined, this.usageItems)
        }
        if (this.picker.open && this.picker.selected === 0 && this.picker.input.empty
          && this.picker.current()?.account?.kind === "profile") this.openAccounts()
      }
      this.refreshUsage()
    }))
  }

  private async signIn(spec: TaskTerminalSpec, success?: () => void): Promise<void> {
    const { id, exited } = await (this.options.taskTerminal?.(spec) ?? this.runInTerminal(spec))
    const login = !this.editorGroup && this.term.model.find(id)
    if (login) {
      this.shellGroup.attach(login)
      this.focusShell()
    }
    void exited.then(code => this.run(async () => {
      const focused = this.term.model.current()?.id === id && this.terminalFocused()
      if (login) await this.term.close(id)
      if (code !== 0) return this.flash(t("Sign-in failed."), true)
      success?.()
      if (focused) {
        if (login) this.hideShell()
        this.panelOpen = false
        this.focus = "chat"
        this.openAccounts()
      }
    }))
  }

  private accountsChanged(): void {
    const entries = this.accounts?.list() ?? []
    for (const chat of this.sessions.chats) {
      if (!chat.accountId) continue
      const account = entries.find(entry => entry.id === chat.accountId)
      if (!account) continue
      chat.accountLabel = account.label
      chat.provider = this.sessions.name(chat.providerId, account.label)
    }
    this.usageBar.refreshing = false
    this.usageBar.usage = []
    this.refreshUsage()
  }

  /** A quota query may take seconds. Leave the input queue free while it runs. */
  private refreshUsage(force = false, provider?: string): void {
    if (!this.usageReader || this.usageBar.refreshing) return
    const settings = this.settingsModel.state?.user?.values
    const codex = settings?.["agents.codex.path"]
    const claude = settings?.["agents.claude.path"]
    const request = ++this.usageRequest
    const selected = { codex: this.accounts?.active("codex")?.id, claude: this.accounts?.active("claude")?.id }
    const home = selected.codex ? this.accounts?.directory(selected.codex) : undefined
    const queryCodex = force && (!provider || provider === "Codex")
    const queryClaude = force && (!provider || provider === "Claude")
    const directory = queryClaude && selected.claude ? this.accounts?.directory(selected.claude) : undefined
    const started = Date.now()
    this.usageBar.refreshing = force
    void Promise.all([
      this.usageReader.read(force, queryCodex ? (typeof codex === "string" ? codex : "codex") : undefined, home),
      queryClaude ? readClaudeUsage(typeof claude === "string" ? claude : "claude", directory).catch(() => []) : [],
    ]).then(
      ([snapshot, quotas]) => this.run(async () => {
        if (request !== this.usageRequest) return
        this.claudeUsage.update(selected.claude, quotas, started)
        const items = this.claudeUsage.merge(snapshot)
        clearTimeout(this.quotaExpiry)
        if (Number.isFinite(this.claudeUsage.expiresAt)) {
          this.quotaExpiry = setTimeout(() => this.refreshUsage(), Math.max(1, this.claudeUsage.expiresAt - Date.now()))
          this.quotaExpiry.unref?.()
        }
        this.usageItems = this.antigravity && this.antigravity.expires > Date.now()
          ? [...items.filter(row => !/^antigravity$/i.test(row.name)), ...this.antigravity.items]
          : items
        if ((selected.claude || this.agentsModel.providerId === "claude") &&
            !this.usageItems.some(item => usageProviderName(item.name) === "Claude" && item.accountId === selected.claude)) {
          this.usageItems = [...this.usageItems, { name: "Claude", percent: null, accountId: selected.claude }]
        }
        this.usageBar.usage = activeUsage(this.usageItems, selected)
        if (this.usageDetails.visible && this.usageDetails.provider === "Claude") {
          const profile = this.accounts?.active("claude")
          this.usageDetails.show("Claude", profile?.label ?? t("System default"), selected.claude, this.usageItems)
        }
        this.usageBar.refreshing = false
        if (force && snapshot.error) this.flash(snapshot.error, true)
        else if (force && !this.usageBar.usage.some(row => row.percent !== null && (!provider || usageProviderName(row.name) === provider))) {
          this.flash(t("No usage data available."), false)
        }
      }),
      () => this.run(async () => {
        if (request !== this.usageRequest) return
        this.usageBar.refreshing = false
        if (force) this.flash(t("No usage data available."), true)
      }),
    )
  }

  private promptText(placeholder: string, accept: (value: string) => Promise<void>): void {
    this.closePicker()
    this.picker.showInput({ title: null, prompt: null, placeholder, value: "", password: false, message: null })
    this.pickDone = answer => {
      if (typeof answer === "string" && answer.trim()) this.input(() => accept(answer))
    }
  }

  private renameChat(chat: Chat): void {
    if (!this.sessions.chats.includes(chat)) return
    this.closePicker()
    const prompt = chat.terminal ? t("Rename the terminal") : t("Rename Chat")
    const value = chat.customTitle ?? (chat.entries.length ? chat.title() : "")
    this.picker.showInput({ title: null, prompt, placeholder: prompt, value, password: false, message: null })
    this.picker.input.selectFrom(0)
    this.pickDone = answer => {
      if (typeof answer !== "string" || !this.sessions.chats.includes(chat)) return
      const title = answer.trim()
      if (!title || title === value) return
      if (!isChatTitle(title)) return this.flash(t("Enter a single line of up to 256 characters."), true)
      chat.customTitle = title
      if (chat.terminal?.id !== undefined) this.term.rename(title, chat.terminal.id)
    }
  }

  private async copyMessage(text: string, quiet = false): Promise<void> {
    if (!text) return
    this.clip = { text, linewise: false }
    if (await this.clipboard.write(text) === false) return this.flash(t("Could not copy text to the clipboard."), true)
    if (!quiet) this.flash(t("Copied"), false)
  }

  private async copyImage(picture: InlinePicture): Promise<void> {
    const png = await clipboardPng(picture)
    if (!png || !this.clipboard.writeImage) return this.flash(t("Could not copy the image to the clipboard."), true)
    await this.clipboard.writeImage(png)
    this.flash(t("Image copied"), false)
  }

  private async workspaceAction(action: WorkspaceAction): Promise<void> {
    this.lang.closeAll()
    if (action !== "settings") this.detailsFocused = false
    this.usageDetails.visible = false
    if (action instanceof Chat) return this.activateChat(action)
    if (typeof action === "object") {
      if ("group" in action) {
        const { chat, group, worker } = action
        if (!this.sessions.chats.includes(chat)) return
        if (action.fold) {
          group.folded = !group.folded
          this.detailsFocused = true
          return
        }
        if (chat !== this.agentsModel) this.activateChat(chat)
        chat.selection.clear()
        chat.showWorkers(group, worker)
        this.focus = "chat"
        return
      }
      if ("machine" in action) return this.chooseMachine(action.machine)
      if ("guideStep" in action) return this.sessions.onboarding?.show(action.guideStep)
      if ("answer" in action) return this.answerQuestion(this.agentsModel, action.question, action.answer)
      if (this.workspaceMarkdown.dirty && ("openFile" in action && !action.openFile.external || "openPicture" in action || "openSvg" in action)) {
        return this.workspaceMarkdown.close(() => this.input(() => this.workspaceAction(action)))
      }
      if ("openFile" in action) {
        const file = action.openFile
        if (!file.external) return this.workspaceMarkdown.openFile(file.path, file.line)
        const target = resolveLink(file.path, join(this.root, ".vstui-chat.md"), this.root)
        if (target.kind === "external") this.askExternal(target.url)
        return
      }
      if ("copySelection" in action) return this.copyMessage(action.copySelection, true)
      if ("copyImage" in action) return this.copyImage(action.copyImage)
      if ("openPicture" in action) return this.workspaceMarkdown.openPicture(action.openPicture)
      if ("openSvg" in action) return this.workspaceMarkdown.openSvg(action.openSvg)
      if ("message" in action) {
        const chat = this.agentsModel
        const entry = action.entry
        if (entry.kind !== "user" && entry.kind !== "agent") return
        if (!chat.entries.includes(entry) && !chat.entries.some(e => e.kind === "note" && e.group?.selected?.report === entry)) return
        const selected = chat.selection.active ? chat.selection.selected(chat.transcript(), entry) : ""
        if (action.message === "copy") return this.copyMessage(selected || entry.text)
        const value = (selected || entry.text).trimEnd()
        const draft = chat.input.text
        chat.input.set(draft ? draft + "\n" + value : value)
        chat.selection.clear()
        this.focus = "chat"
        return
      }
      if ("renameChat" in action) return this.renameChat(action.renameChat)
      if ("contextMenu" in action) {
        const { chat, x } = action
        if (!this.sessions.chats.includes(chat)) return
        if (chat !== this.agentsModel) this.activateChat(chat)
        if (action.contextMenu === "pane") return this.paneMenu({ x, y: action.y })
        // A tab's menu opens under the tab bar so its pictures never cover it.
        const bar = this.chatTabs.visible && action.y >= this.chatTabs.y && action.y < this.chatTabs.y + this.chatTabs.height
        return this.tabMenu({ x, y: bar ? this.chatTabs.y + this.chatTabs.height - 1 : action.y })
      }
      if ("openTab" in action) return this.activateChat(action.openTab)
      if ("closePane" in action) return this.closePane(action.closePane)
      if ("projectPath" in action) {
        if (!action.toggle) return this.switchProject(action.projectPath, action.chatId, action.newChat ? "new" : "active")
        this.detailsFocused = true
        return this.details.toggleProject(action.projectPath)
      }
      const entry = this.usageBar.usage.find(row => row.name === action.usageProvider)
      if (!entry) return
      const account = entry.accountId ? this.accounts?.list().find(row => row.id === entry.accountId) : undefined
      return this.usageDetails.show(entry.name, account?.label ?? t("System default"), entry.accountId, this.usageItems)
    }
    switch (action) {
      case "paneTerminal": {
        const pane = this.agentsModel.terminal
        if (!pane) return
        if (pane.id === undefined || !this.term.model.find(pane.id)) {
          pane.id = (await this.term.create()).id
          if (this.agentsModel.customTitle) this.term.rename(this.agentsModel.customTitle, pane.id)
        }
        this.term.select(pane.id)
        this.focus = "chat"
        return
      }
      case "terminal":
        return this.toggleTerminal()
      case "tabs":
        return this.tabMenu()
      case "layouts":
        return this.layout.menu(this.menuHost, this.detailsOpen, layout => this.restoreLayout(layout))
      case "splitMenu":
        return this.paneMenu()
      case "split":
        return this.terminalFromChat || this.agentsModel.terminal ? this.splitTerminal() : this.splitChat()
      case "unsplit":
        this.focus = "chat"
        return this.layout.single()
      case "closeChat":
        return this.closeChat()
      case "nextChat":
      case "previousChat": {
        const groups = this.sessions.tabs
        const tabs = groups.length === 1 ? this.sessions.members(groups[0]!) : groups
        if (!tabs.length) return
        const index = tabs.findIndex(tab => tab.layoutId === this.agentsModel.workspaceTab.selectedId)
        const next = action === "nextChat" ? index + 1 : Math.max(0, index) - 1
        return this.activateChat(tabs[(next + tabs.length) % tabs.length]!)
      }
      case "games":
        if (this.appearance.showGames) this.arcade.open()
        return
      case "settings":
        this.workspaceSettings.open()
        return
      case "menu": {
        const items: [WorkspaceAction, string, string][] = [
          ["git", t("Git") + "  ·  " + t("Changes"), "Ctrl+G"],
          ["provider", t("Agents"), "Ctrl+U"],
          ["host", t("Host"), this.remote?.host ?? t("Local Machine")],
          ["new", t("New Chat"), "Ctrl+N"],
          ["chats", t("Chats"), "Ctrl+R"],
          ["chat", t("Chat"), "Ctrl+L"],
          ["settings", t("Settings"), "Ctrl+,"],
          ["theme", t("Color Theme"), ""],
          ["tabs", t("Tabs"), ""],
          this.layout.split ? ["unsplit", t("Single View"), ""] : ["split", t("Split Chat"), ""],
          ["markdown", t("Markdown"), ""],
          ["files", t("Open File"), "Ctrl+P"],
          ["tree", t("Explorer"), keyLabelOf(this.bindings, "workbench.view.explorer") ?? ""],
          ["search", t("Search"), keyLabelOf(this.bindings, "workbench.view.search") ?? ""],
          ["commands", t("Commands"), "Ctrl+Shift+P"],
        ]
        if (!this.remote) {
          items.splice(7, 0, ["themeColors", t("Theme Colors"), ""])
          items.splice(11, 0, ["projects", t("Projects"), ""], ["accounts", t("Provider Accounts"), ""],
            ["themePresets", t("Theme Presets"), ""], ["themeJson", t("Theme JSON"), ""],
            ["agentIcon", t("Create Icon with Agent"), ""], ["computerUse", "Computer Use", ""])
          items.push(["refreshUsage", t("Usage") + "  ·  " + t("Refresh"), ""])
          items.push(["dock", "Dock", this.appearance.toolbar === "dock" ? t("Enabled") : t("Disabled")])
          if (this.inputSource) items.push(["inputSource", t("Switch Korean / English"), "Ctrl+Space"])
          items.push(["layouts", t("Layouts"), ""], ["agentTheme", t("Create Theme with Agent"), ""])
        }
        if (this.appearance.showGames) items.unshift(["games", t("Mini Games"), "F2"])
        items.push(["details", this.detailsOpen ? t("Hide Sidebar") : t("Show Sidebar"), "Ctrl+B"])
        if (this.details.visible && this.appearance.showMachines) items.push(["machines", t("Machines"), ""])
        if (!this.agentsModel.terminal) {
          if (this.layout.canDivide) items.push(["addAgent", t("Add Agent"), ""])
          if (this.focus === "chat" && !this.agentsModel.input.empty) {
            items.push(["deleteChatLine", t("Delete Current Line"), keyLabelOf(this.bindings, "vstui.chat.deleteLine") ?? ""])
          }
          items.push(["images", t("Attachments"), ""])
          items.push(["modelOptions", t("Model Options"), ""])
          if (supportsAgentOptions(this.agentsModel.providerId)) {
            items.push(["approval", t("Approval"), ""], ["plan", t("Toggle Plan Mode"), "/plan"])
          }
          items.push(["chatContext", t("Context"), ""], ["voice", t("Voice Input"), ""])
          if (this.agentsModel.entries.some(entry => entry.kind === "user")) items.push(["chatHistory", t("Message History"), "/history"])
          if (this.agentsModel.queue.count) items.push(["messageQueue", t("Message Queue"), "/queue"])
          if (this.agentsModel.question) items.unshift(["answerQuestion", t("Choose an answer"), ""])
          if (!this.remote) items.push(["welcome", t("Getting Started"), "/welcome"])
        }
        if (this.agentsModel.entries.some((e) => e.kind === "tool")) items.push(["tools", t("Output"), ""])
        items.push(["quit", t("Quit"), keyLabelOf(this.bindings, "workbench.action.quit") ?? ""])
        return this.showPick(t("Menu"), items.map(([, label, keys], i) => ({ ...choice(String(i), label), keys })), async (i) => {
          const selected = items[i]
          if (selected) await this.workspaceAction(selected[0])
        })
      }
      case "dock":
        return this.toggleDock()
      case "quit":
        return this.quit(null)
      case "details":
        if (!this.atHome || this.chatBrowser) this.focus = "chat"
        if (this.renderer.width < 56) return this.remote ? this.remoteMenu() : this.openProjects()
        this.detailsOpen = !!this.chatBrowser || !this.detailsOpen
        if (this.detailsOpen) this.loadProjects()
        this.detailsFocused = this.detailsOpen
        return
      case "machines":
        return this.machineMenu()
      case "newMachine":
        return this.remoteConnect()
      case "host":
        return this.showPick(t("Host"), [
          choice("0", t("Local Machine"), this.remote ? t("Close Remote Connection") : t("Active")),
          choice("1", t("Remote-SSH"), this.remote?.host ?? t("Connect to Host...")),
        ], async index => {
          if (index === 1) return this.remoteMenu()
          if (this.remote) return this.remoteClose()
        })
      case "projects":
        return this.openProjects()
      case "addProject":
        return this.openProjects(true)
      case "accounts":
        return this.openAccounts()
      case "refreshUsage":
        return this.refreshUsage(true)
      case "updateNow":
        return this.options.updates?.runNow()
      case "computerUse":
        if (this.remote) return
        return runComputerUse({
          ...this.menuHost,
          flash: (message, error) => this.flash(message, error),
          attach: (text) => {
            this.focusChat()
            const input = this.agentsModel.input
            input.insert((input.text ? " " : "") + text)
          },
        })
      case "themePresets":
        return this.selectPreset()
      case "themeColors":
        return this.selectPreset(true)
      case "agentTheme":
        return this.createTheme()
      case "agentIcon":
        return this.createIcon()
      case "themeJson":
        return this.editTheme()
      case "theme":
        return this.selectTheme()
      case "tools":
        this.agentsModel.selection.clear()
        this.agentsModel.showTools = !this.agentsModel.showTools
        return
      case "commands":
        return this.openPalette()
      case "chat":
        return this.focusChat()
      case "git": {
        this.focus = "git"
        await this.refreshScm()
        const rows = this.scmModel.rows()
        if (rows.length) {
          this.scmModel.field = "list"
          if (rows[this.scmModel.selected]?.kind !== "file") {
            this.scmModel.selected = Math.max(0, rows.findIndex((row) => row.kind === "file"))
          }
        }
        return
      }
      case "copyReply": {
        const reply = this.agentsModel.entries.findLast(entry => entry.kind === "agent")
        if (!reply) return this.flash(t("No reply to copy."), false)
        return this.copyMessage(reply.text)
      }
      case "clearChat": {
        const chat = this.agentsModel
        if (chat.running || chat.voiceLabel) return this.flash(t("Wait for the agent to finish."), false)
        if (!chat.hasContent) return
        const account = chat.accountId ? { id: chat.accountId, label: chat.accountLabel ?? "" } : undefined
        this.sessions.start(chat.providerId, account, true)
        this.agentsModel.options = { ...chat.options }
        this.agentsModel.planning = chat.planning
        this.layout.started(chat)
        this.focus = "chat"
        return
      }
      case "plan":
        return this.setPlanning(this.agentsModel, !this.agentsModel.planning)
      case "parallel":
      case "orchestrate":
        this.agentsModel.input.set("/" + action + " ")
        this.flash(t("Enter a goal or separate tasks with |."), false)
        return
      case "compactChat": {
        const chat = this.agentsModel
        if (this.sessions.running || chat.voiceLabel) return this.flash(t("Wait for the agent to finish."), false)
        const prompt = chatContext(chat).compactPrompt(chat.entries)
        if (!prompt) return this.flash(t("No messages to summarize."), false)
        return this.agentsSend(prompt, "compact")
      }
      case "welcome":
        if (this.remote) return
        this.focusChat()
        return this.sessions.onboarding?.open()
      case "guideBack":
        return this.sessions.onboarding?.previous()
      case "guideClose":
        this.sessions.onboarding?.close()
        return this.flash(t("Guide closed. Type /welcome to open it again."), false)
      case "guideNext":
        this.sessions.onboarding?.next()
        return
      case "guideUse": {
        if (this.remote) return
        const step = this.sessions.onboarding?.next()
        if (step === "slash") {
          if (this.agentsModel.hasDraft) {
            const commands = slashItems("/")
            return this.inlineMenu("chat").pick("", commands, async index => {
              const command = commands[index]
              if (command) await this.workspaceAction(command.action)
            })
          }
          this.agentsModel.input.set("/")
          return this.completeSlash(this.agentsModel)
        }
        if (step) return this.workspaceAction(step)
        return
      }
      case "deleteChatLine":
        if (this.focus === "chat" && !this.agentsModel.terminal) this.agentsModel.input.deleteLine()
        return
      case "new":
        this.startChat(this.agentsModel.providerId, true)
        this.focus = "chat"
        return
      case "addAgent":
        return this.addPaneMenu("auto")
      case "provider": {
        const current = this.agentsModel
        const ids = this.sessions.providers()
        const items: PickerItem[] = ids.map((id, i) => ({
          ...choice(String(i), this.sessions.name(id), current.terminal ? t("New Chat") : id === current.providerId ? t("Active") : ""),
          agentIcon: id,
        }))
        if (this.accounts) items.push({ ...choice(String(ids.length), t("Provider Accounts")), agentIcon: "accounts" })
        return this.showPick(t("Agents"), items, async (i) => {
          if (current !== this.agentsModel) return
          const id = ids[i]
          if (id) this.selectChatProvider(id)
          if (!id && this.accounts) return this.openAccounts()
          this.focus = "chat"
        }, { selected: ids.findIndex(id => id === current.providerId) })
      }
      case "renameShell":
        return this.onTerminal("rename")
      case "renameChat":
        return this.renameChat(this.agentsModel)
      case "chats": {
        const chats = this.sessions.chats.filter(chat => !chat.terminal)
        const items = chats.map((chat, i) => ({
          ...choice(String(i), chat.title(), (chat.running ? "● " : "") + chat.provider),
          rename: () => this.input(async () => this.renameChat(chat)),
        }))
        return this.showPick(t("Chats"), items, async (i) => {
          const chat = chats[i]
          if (chat) await this.workspaceAction(chat)
        }, { selected: chats.indexOf(this.agentsModel) })
      }
      case "markdown":
        if (this.workspaceMarkdown.dirty) return this.workspaceMarkdown.close(() => this.input(() => this.workspaceAction("markdown")))
        return this.workspaceMarkdown.pick(this.menuHost)
      case "files":
        return this.openPicker("")
      case "tree":
        return this.showView("explorer")
      case "search":
        return this.showView("search")
      case "modelOptions": {
        const chat = this.agentsModel
        if (chat.terminal) return
        const account = chat.providerId === "codex" ? chat.accountId : this.accounts?.active("codex")?.id
        // Query the connected server on each open, so a CLI login in the
        // remote terminal is picked up without reconnecting.
        if (this.remote) {
          const catalog = await this.rpc.call("agents/models", {}).catch(() => undefined)
          if (this.destroyed || chat !== this.agentsModel) return
          // A remote response must never be treated as a local profile path.
          this.remoteModels = { codex: Array.isArray(catalog?.codex) ? catalog.codex : [] }
        }
        const home = this.remote ? this.remoteModels : account ? this.accounts?.directory(account) : undefined
        this.composerSource = "modelOptions"
        this.modelPicker.open(this.sessions.providers(), chat.providerId, chat.options, home, async provider => {
          const version = provider === "claude" ? chat.claudeVersion : undefined
          if (this.remote || !this.trust.trusted) return { version }
          const path = this.settingsModel.state?.user?.values[`agents.${provider}.path`]
          const profile = supportsAgentOptions(provider)
            ? chat.providerId === provider ? chat.accountId : this.accounts?.active(provider)?.id
            : undefined
          const directory = profile ? this.accounts?.directory(profile) : undefined
          if (profile && !directory) return { version }
          const catalog = await readProviderCatalog(provider, path, directory)
          return { ...catalog, version: catalog.version ?? version }
        }, this.remote || !this.trust.trusted || !this.options.providerUpdates ? undefined : {
          check: (provider, installed) => this.checkProviderUpdate(provider, installed),
          confirm: (provider, update) => this.input(async () => {
            this.closeComposerMenu()
            confirmProviderUpdate(this.menuHost, provider, () => this.updateProvider(provider), update)
          }),
        })
        this.composerOverlay.visible = true
        return
      }
      case "approval": {
        const chat = this.agentsModel
        if (chat.terminal || !supportsAgentOptions(chat.providerId)) return
        const settings = this.settingsModel.state?.user?.values
        const unsafe = chat.providerId === "codex" ? settings?.["agents.codex.sandbox"] === "danger-full-access"
          : settings?.["agents.claude.permissionMode"] === "bypassPermissions"
        if (chat.planning) return this.flash(t("Exit plan mode first with /plan off."), false)
        return approvalMenu(this.inlineMenu("approval"), chat.providerId, chat.options, options => {
          chat.options = options
          chat.fullAccessApproved = options.approval === "full"
        }, unsafe, chat.fullAccessApproved)
      }
      case "inputSource":
        return this.changeInputSource()
      case "voice":
        if (!this.agentsModel.terminal) return this.voice.toggle(this.agentsModel)
        return
      case "chatContext": {
        if (this.agentsModel.terminal) return
        this.composerSource = "chatContext"
        this.composerMenu.openContext(this.agentsModel, this.contextWindow(this.agentsModel))
        this.composerOverlay.visible = true
        return
      }
      case "images":
        if (this.agentsModel.terminal) return
        return imageMenu(this.inlineMenu("images"), this.agentsModel.images, this.remote ? process.cwd() : this.root, this.agentsModel.files)
      case "messageQueue":
        return this.messageQueue(this.agentsModel)
      case "answerQuestion":
        return this.answerQuestion(this.agentsModel)
      case "chatHistory":
        return this.messageHistory(this.agentsModel)
      case "send": {
        if (this.agentsModel.question && this.agentsModel.input.empty) return this.answerQuestion(this.agentsModel)
        const prompt = this.agentsModel.draftPrompt()
        if (prompt) await this.agentsSend(prompt)
        return
      }
      case "stop":
        if (this.agentsModel.running) await this.stopAgentGroup()
        return
    }
  }

  /** What a key in the agents view asks for. */
  private async onAgents(intent: AgentsIntent): Promise<void> {
    switch (intent.kind) {
      case "close":
        if (this.focus !== "chat" || this.main.entries.length) this.focus = "editor"
        return
      case "send":
        return this.agentsSend(intent.prompt)
      case "answer":
        return this.answerQuestion(this.agentsModel)
      case "stop":
        await this.stopAgentGroup()
        return
    }
  }

  private async stopAgentGroup(): Promise<void> {
    const chat = this.agentsModel
    if (!chat.running) return
    this.sendAfterStop.delete(chat)
    this.interrupted.add(chat)
    if (chat.queue.count) chat.queue.paused = true
    if (!this.team && this.sessions.maxConcurrentChats > 1) {
      await this.rpc.call("agents/stopTurn", { turn: chat.running.turn })
      return
    }
    this.team?.cancel()
    await this.rpc.call("agents/stop", {})
  }

  private pauseQueues(): void {
    for (const chat of this.sessions.chats) {
      this.sendAfterStop.delete(chat)
      if (chat.queue.count) chat.queue.paused = true
    }
  }

  private messageHistory(chat: Chat): void {
    const questions = chat.entries.filter(entry => entry.kind === "user")
    if (!questions.length) return this.flash(t("No results"), false)
    const date = new Intl.DateTimeFormat(currentLocale(), { month: "short", day: "numeric" })
    const items: PickerItem[] = questions.map((entry, i) => {
      const preview = clean(entry.text.slice(0, 256)).replace(/\s+/g, " ").trim()
      return {
        ...choice(String(i), (i + 1) + "  " + preview),
        keys: entry.sentAt ? date.format(entry.sentAt) : undefined,
        historyText: () => entry.text,
      }
    })
    this.showPick(t("Filter messages"), items, async i => {
      const question = questions[i]
      if (!question || chat !== this.agentsModel) return
      chat.selection.clear()
      chat.jumpToQuestion(question)
      this.focus = "chat"
    }, { selected: chat.currentQuestion })
  }

  private async answerQuestion(chat: Chat, question = chat.question, index?: number): Promise<void> {
    if (!question || chat !== this.agentsModel || question !== chat.question) return
    if (index !== undefined) {
      const answer = question.options[index]
      if (answer) await this.agentsSend(answer, undefined, false, question)
      return
    }
    const items = question.options.map((option, i) => choice(String(i), option))
    items.push(choice(String(items.length), t("Dismiss question")))
    this.showPick(question.question, items, async i => {
      if (chat !== this.agentsModel || question !== chat.question) return
      if (i !== question.options.length) return this.answerQuestion(chat, question, i)
      chat.question = undefined
      if (chat.queue.count) chat.queue.paused = true
    }, { header: true })
  }

  /** Hold this chat while a picker is open, so a completion cannot send the item being removed. */
  private async messageQueue(chat: Chat, selected?: QueuedMessage): Promise<void> {
    const queue = chat.queue
    if (!queue.count) return this.flash(t("The message queue is empty."), false)
    if (chat.voiceLabel || this.sendAfterStop.has(chat)) return this.flash(t("Wait for the agent to finish."), false)
    if (queue.editing) {
      queue.cancelEdit(chat)
      return this.sendNextQueued()
    }
    const messages = queue.items
    // A failure might pause the queue while this picker is open. A visible
    // Pause must never turn into a Resume between rendering and pressing Enter.
    const resume = queue.paused
    const actions = selected
      ? [choice("0", t("Edit")), choice("1", t("Remove")), choice("2", chat.running ? t("Stop and Send Now") : t("Send Now"))]
      : [...messages.map((item, i) => choice(String(i), (i + 1) + ". " + previewMessage(item), item.options.model ?? chat.provider)),
        choice(String(messages.length), resume ? t("Resume Queue") : t("Pause"))]
    const title = selected ? previewMessage(selected) : resume ? t("Queue paused") : t("Message Queue")
    this.showPick(title, actions, async i => {
      if (selected) {
        if (i === 0) queue.beginEdit(chat, selected)
        else if (i === 1) queue.remove(selected)
        else if (i === 2) {
          if (selected.options.confirmed) return this.sendQueuedNow(chat, selected)
          return confirmAgentOptions(this.menuHost, selected.provider, selected.options, async options => {
            selected.options = options
            await this.sendQueuedNow(chat, selected)
          }, readOnlyTeam(selected.prompt), chat.fullAccessApproved)
        }
      } else if (messages[i]) {
        return this.messageQueue(chat, messages[i])
      } else if (resume) {
        const first = messages[0]!
        return confirmAgentOptions(this.menuHost, first.provider, first.options, async options => {
          first.options = options
          queue.paused = false
          await this.sendNextQueued()
        }, readOnlyTeam(first.prompt), chat.fullAccessApproved)
      } else queue.paused = true
    }, { header: true, holdQueue: chat })
  }

  private async sendQueuedNow(chat: Chat, message: QueuedMessage): Promise<void> {
    if (this.destroyed || this.remoteModel.offline || !chat.queue.items.includes(message)) return
    if (chat.question || this.team || (!chat.running && this.sessions.busy(chat)) ||
        (teamPlan(message.prompt) && this.sessions.chats.some(other => other !== chat && other.running))) {
      return this.flash(t("Wait for the agent to finish."), false)
    }
    if (!chat.running) return this.dispatchQueued(chat, message)
    // Wait for the old turn's final event before starting the selected one.
    this.sendAfterStop.set(chat, message)
    try {
      await this.rpc.call("agents/stopTurn", { turn: chat.running.turn })
    } catch (error) {
      this.sendAfterStop.delete(chat)
      throw error
    }
  }

  private async dispatchQueued(chat: Chat, message: QueuedMessage): Promise<void> {
    try {
      await this.startRequest(chat, message)
      chat.queue.remove(message)
    } catch (error) {
      delete message.options.confirmed
      chat.queue.paused = true
      this.flash(t("Queue paused") + " · " + errorText(error), true)
    }
  }

  private releaseQueueReview(): void {
    if (!this.reviewingQueue) return
    this.reviewingQueue = undefined
    // Run after the selected action has removed, held, or paused the message.
    this.run(() => this.sendNextQueued())
  }

  private async sendNextQueued(): Promise<void> {
    if (this.destroyed || this.remoteModel.offline) return
    while (!this.team) {
      const chat = nextQueuedChat(this.sessions.chats, this.reviewingQueue)
      const message = chat?.queue.next
      if (!chat || !message || this.sessions.busy(chat)) return
      const { approval, confirmed } = message.options
      if ((message.provider === "opencode" || approval === "full" || approval === "ask") && !confirmed && !readOnlyTeam(message.prompt)) {
        chat.queue.paused = true
        this.flash(t("Queue paused") + " · " + t("Approval"), false)
        continue
      }
      if (this.sessions.running && teamPlan(message.prompt)) return
      await this.dispatchQueued(chat, message)
    }
  }

  private setPlanning(chat: Chat, enabled: boolean): void {
    if (chat.terminal) return
    if (enabled && !supportsAgentOptions(chat.providerId)) throw new Error(t("Plan mode requires Claude Code or Codex."))
    chat.planning = enabled
    this.flash(enabled ? t("Plan mode on · Read-only") : t("Plan mode off"), false)
  }

  private async agentsSend(prompt: string, slot?: IconSlot | "theme" | "compact", confirmed = false, answer?: ChatQuestion): Promise<void> {
    const chat = this.agentsModel
    if (chat.terminal || !prompt.trim()) return
    if (answer && (chat.voiceLabel || chat.queue.editing)) return this.flash(t("Cancel") + "  Esc", false)
    if (this.voice.chat === chat) return this.voice.stop()
    const command = !slot && /^\/plan(?:\s+([\s\S]*))?$/i.exec(prompt)
    if (command) {
      const argument = command[1]?.trim() ?? ""
      const toggle = !argument || /^(on|off)$/i.test(argument)
      this.setPlanning(chat, !argument ? !chat.planning : argument.toLowerCase() !== "off")
      if (toggle) {
        chat.input.set("")
        return
      }
    }
    if (slot && chat.planning) return this.flash(t("Exit plan mode first with /plan off."), false)
    const question = chat.question
    if (question && slot) return this.flash(t("Choose an answer"), false)
    if (question && this.sessions.busy(chat) && !chat.queue.editing) return this.flash(t("Wait for the agent to finish."), false)
    if (slot && chat.queue.count) return this.flash(t("Finish or remove queued messages first."), false)
    const plan = slot ? undefined : teamPlan(prompt)
    if (plan) {
      if (!supportsWorkers(chat.providerId)) return this.flash(t("Workers require Claude Code, Codex, Antigravity or OpenCode."), true)
      if (chat.images.count || chat.files.count) return this.flash(t("Remove attachments before starting workers."), true)
    }
    if (!slot && !answer && chat.images.count && !supportsAgentOptions(chat.providerId)) return this.flash(t("Images require Claude Code or Codex."), true)
    if (!slot && !answer && !confirmed && chat.files.count) {
      return chat.files.confirm(this.menuHost, async () => {
        if (chat === this.agentsModel) await this.agentsSend(chat.draftPrompt(), undefined, true)
      })
    }
    const planning = chat.planning
    const choices = (plan && !plan.synthesize) || (planning && chat.options.approval !== "ask")
      ? { ...chat.options, approval: undefined } : chat.options
    return confirmAgentOptions(this.menuHost, chat.providerId, choices, async (options: AgentOptions) => {
      if (this.destroyed || chat !== this.agentsModel || question !== chat.question || (answer && answer !== question)) return
      if (planning) {
        options.approval = "plan"
        delete options.confirmed
      }
      const request: ChatRequest = {
        prompt, options, provider: chat.providerId, accountId: chat.accountId,
        images: answer ? new ChatImages() : chat.images.copy(), files: answer ? new ChatFiles() : chat.files.copy(),
        bufferId: slot || answer || this.settingsModel.state?.effective["agents.includeActiveFile"] === false
          ? null : chat.queue.editing ? chat.queue.editing.bufferId : this.activeTab()?.bufferId ?? null,
      }
      const busy = this.sessions.busy(chat) || !!this.team || (!!plan && !!this.sessions.running)
      if (!slot && (chat.queue.editing || (!question && (busy || chat.queue.count)))) {
        chat.queue.submit(chat, request, ++this.sessions.messageOrder)
        return this.sendNextQueued()
      }
      if (question && busy) return this.flash(t("Wait for the agent to finish."), false)
      await this.startRequest(chat, request, slot)
      if (question) chat.question = undefined
      if (!slot && !answer) {
        chat.input.set("")
        chat.images.clear()
        chat.files.clear()
      }
    }, !!plan && !plan.synthesize, chat.fullAccessApproved)
  }

  private async startRequest(chat: Chat, request: ChatRequest, slot?: IconSlot | "theme" | "compact"): Promise<void> {
    const { prompt, options, provider, accountId, images, files } = request
    if (!slot && files.hasReferences && (this.remote || !this.trust.trusted)) throw new Error(t("Disabled in Restricted Mode"))
    // Recheck the profile at dispatch, including when another tab has focus.
    if (chat.providerId !== provider || chat.accountId !== accountId ||
        (accountId && !this.accounts?.list().some(a => a.id === accountId && a.provider === provider))) {
      throw new Error(t("{0} not found", chat.provider) + " · " + t("New Chat") + " (Ctrl+N)")
    }
    if (accountId) this.accounts!.directory(accountId)
    this.interrupted.delete(chat)
    const plan = slot ? undefined : teamPlan(prompt)
    if (plan) {
      const team = new AgentTeam(this.rpc, chat, plan, options, this.options.agentResume)
      await team.start(prompt)
      this.team = team
      this.startAgentsTimer()
      return
    }
    const context = chatContext(chat)
    const planning = options.approval === "plan"
    const input = planning ? prompt.replace(/^\/plan\s+/i, "") : prompt
    const result = await this.rpc.call("agents/send", {
      accountId, options: Object.keys(options).length ? options : undefined,
      images: slot ? undefined : await images.payload(),
      ...slot ? { prompt: slot === "theme" ? themePrompt(prompt, currentTheme().type === "light" ? "light" : "dark")
        : slot === "compact" ? prompt : iconPrompt(slot, prompt) }
        : context.request(await files.prompt(input), planning, this.options.agentResume),
      bufferId: this.settingsModel.state?.effective["agents.includeActiveFile"] !== false ? request.bufferId : null,
      chatId: chat.sessionId, provider,
    })
    // Only probe a provider after the user starts a turn or opens its menu.
    if (isAgentProvider(provider) && provider !== "custom") {
      const last = this.sessions.cliStatus[provider]?.checkedAt
      if (last === undefined || performance.now() - last >= 15 * 60_000) void this.checkProviderUpdate(provider)
    }
    if (slot === "compact") {
      this.compacting = { turn: result.turn, text: "", failed: false }
      chat.running = { turn: result.turn, since: Date.now(), model: options.model }
    } else {
      if (slot) this.generating = { turn: result.turn, slot, text: "" }
      const task = slot === "theme" ? t("Create Theme with Agent") : slot ? t("Create Icon with Agent") : ""
      chat.begin(result.turn, task ? task + " · " + prompt : chat.describe(prompt, files, images), result.context, Date.now(), options.model)
    }
    if (!slot) {
      const entry = chat.entries.at(-1)
      if (!this.remote && entry?.kind === "user" && (files.count || images.count)) {
        entry.attachments = [...files.references, ...images.references]
      }
      chat.selection.clear()
      context.sent(planning)
    }
    this.startAgentsTimer()
  }

  private startAgentsTimer(): void {
    if (this.agentsTimer) return
    this.agentsTimer = setInterval(() => {
      if (!this.sessions.running) this.stopAgentsTimer()
      else if (!this.settingsBackdrop.visible) this.renderer.requestRender()
    }, 1000)
    this.agentsTimer.unref?.()
  }

  private stopAgentsTimer(): void {
    if (this.agentsTimer) clearInterval(this.agentsTimer)
    this.agentsTimer = null
  }

  private trackPullRequest(chat: Chat): void {
    if (this.remote || !this.trust.trusted) return
    const pr = reportedPullRequest(chat.entries)
    if (!pr) return
    chat.pullRequest.watch(pr, this.root, this.options.readPullRequest ?? readPullRequest,
      () => this.trust.trusted && this.sessions.active === chat,
      () => { if (!this.destroyed) this.renderer.requestRender() })
  }

  private async onAgentEvent(params: AgentsEventParams): Promise<void> {
    if (this.remote && params.event.type === "error") {
      params = { ...params, event: { type: "error", message: `[SSH: ${this.remote.host}] ${params.event.message}` } }
    }
    if (params.event.type === "quota") {
      const chat = this.team
        ? this.team.chat.latestGroup?.jobs.some(job => job.turn === params.turn && !job.done) ? this.team.chat : undefined
        : this.sessions.chats.find(candidate => candidate.running?.turn === params.turn)
      const profile = chat?.running?.previousProfile ?? chat
      if (this.usageReader && !this.remote && profile?.providerId === "claude") {
        this.claudeUsage.observe(profile.accountId, params.event)
        this.refreshUsage()
      }
      return
    }
    if (this.team) {
      const team = this.team
      if (await team.event(params)) {
        if (team.completedWithoutCoordinator) this.trackPullRequest(team.chat)
        this.team = undefined
        if (!this.sessions.running) {
          this.stopAgentsTimer()
          this.refreshUsage()
          if ((!team.completedWithoutCoordinator || this.interrupted.has(team.chat)) && team.chat.queue.count) {
            team.chat.queue.paused = true
          }
        }
        await this.sendNextQueued()
      }
      return
    }
    const chat = this.sessions.chats.find((candidate) => candidate.running?.turn === params.turn)
    if (!chat) return
    const switched = !!chat.running?.previousProfile
    if (switched && (params.event.type === "claudeInfo" || params.event.type === "usage")) return
    if (params.event.type === "error") this.interrupted.add(chat)
    const compact = this.compacting
    if (compact?.turn === params.turn) {
      const event = params.event
      if (event.type === "text") {
        if (compact.text.length < 24_000) compact.text += event.text.slice(0, 24_000 - compact.text.length)
        return
      }
      if (event.type === "usage") return
      if (event.type === "error") compact.failed = true
      if (event.type === "done") {
        this.compacting = undefined
        if (event.ok && !event.stopped && !compact.failed) {
          const text = clean(compact.text).trim()
          if (text) this.sessions.continueFromSummary(chat, text)
          else {
            this.interrupted.add(chat)
            chat.apply(params.turn, { type: "error", message: t("The agent returned an empty summary.") })
          }
        }
      }
    }
    const request = this.generating
    if (request?.turn === params.turn) {
      const event = params.event
      const { slot } = request
      if (event.type === "text") {
        const limit = slot === "theme" ? MAX_THEME_RESPONSE : 8192
        if (request.text.length <= limit) request.text += event.text.slice(0, limit + 1 - request.text.length)
        return
      }
      if (event.type === "done") {
        this.generating = null
        if (event.ok && !event.stopped) {
          try {
            if (slot === "theme") {
              const theme = themeResponse(request.text)
              this.generated.set(chat, { theme })
              chat.apply(params.turn, { type: "text", text: theme.name })
            } else {
              const rows = iconResponse(slot, request.text)
              if (!rows) throw new Error(t("The agent returned an invalid icon."))
              this.generated.set(chat, { slot, rows })
              chat.apply(params.turn, { type: "text", text: iconText(rows).join("\n") })
            }
            if (chat === this.agentsModel && this.focus === "chat" && !this.picker.open && !this.settingsBackdrop.visible) {
              this.previewDesign(chat)
            }
          } catch {
            this.interrupted.add(chat)
            this.generated.delete(chat)
            chat.apply(params.turn, { type: "error", message: slot === "theme" ? t("The agent returned an invalid theme.") : t("The agent returned an invalid icon.") })
          }
        }
      }
    }
    chat.apply(params.turn, params.event)
    if (!chat.running) {
      if (!this.sessions.running) this.stopAgentsTimer()
      this.scheduleScm()
      this.refreshUsage()
      const event = params.event
      if (event.type === "done" && event.ok && !event.stopped && !this.interrupted.has(chat)) {
        if (switched) restoreChatContext(chat)
        else if (request?.turn !== params.turn && compact?.turn !== params.turn) {
          chat.nativeSession = savedSession(params.session, chat.providerId, chat.accountId)
          chat.question = finishQuestion(chat.entries)
          this.trackPullRequest(chat)
        }
      } else if (chat.queue.count && !this.sendAfterStop.has(chat)) chat.queue.paused = true
      const selected = this.sendAfterStop.get(chat)
      if (selected) {
        this.sendAfterStop.delete(chat)
        await this.sendQueuedNow(chat, selected)
      }
      await this.sendNextQueued()
    }
  }

  private async onSearch(intent: SearchIntent, confirm: Confirm | null): Promise<void> {
    switch (intent) {
      case "close":
        this.focus = "editor"
        return
      case "change":
        return this.scheduleSearch()
      case "searchNow":
        return this.searchNow()
      case "open":
        return this.openMatch()
      case "replaceAll":
        return this.replaceAll(confirm)
    }
  }

  /** Searches once typing pauses. The search runs in the queue and reads
   * the fields then, so it always uses the latest query. */
  private scheduleSearch(): void {
    if (this.searchTimer) clearTimeout(this.searchTimer)
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null
      this.run(() => this.searchNow())
    }, SEARCH_DELAY_MS)
  }

  private async searchNow(): Promise<void> {
    if (this.searchTimer) clearTimeout(this.searchTimer)
    this.searchTimer = null
    const model = this.searchModel
    if (!model.query.text) return model.setResult(null)
    model.setResult(await this.rpc.call("workspace/search", model.params()))
  }

  /** Opens the selected match with it selected. */
  private async openMatch(): Promise<void> {
    const row = this.searchModel.current()
    if (row?.kind !== "match") return
    if (!this.editorGroup) return this.previewFile(row.path, row.match.line + 1)
    await this.openFile(join(this.root, row.path))
    const { line, start, end } = row.match
    await this.command({ type: "select", line, start, end })
  }

  /** Replaces every match in the workspace. The first press searches again
   * and asks; the second replaces, then searches again. */
  private async replaceAll(confirm: Confirm | null): Promise<void> {
    const model = this.searchModel
    if (confirm?.kind !== "replaceAll") {
      await this.searchNow()
      const r = model.result
      if (!r || r.error || r.matchCount === 0) return
      this.confirm = { kind: "replaceAll" }
      return this.flash(replaceQuestion(r, model.replace.text), false)
    }
    const params = model.params()
    const done = await this.rpc.call("workspace/replace", { ...params, replacement: model.replace.text })
    for (const state of done.buffers) this.update(state)
    if (done.errors.length > 0) this.flash(t("Could not write {0}", done.errors.join(", ")), true)
    else {
      const matches = plural(done.replaced, t("{0} match", done.replaced), t("{0} matches", done.replaced))
      const files = plural(done.files, t("{0} file", done.files), t("{0} files", done.files))
      this.flash(t("Replaced {0} in {1}", matches, files), false)
    }
    await this.searchNow()
  }

  private async onScm(intent: ScmIntent, confirm: Confirm | null): Promise<void> {
    switch (intent) {
      case "close":
        this.focus = this.focus === "git" ? "chat" : "editor"
        return
      case "commit":
        return this.commit(confirm)
      case "open":
        return this.openChange()
      case "toggleStage":
        return this.scmAction(this.scmModel.targets()?.group === "staged" ? "unstage" : "stage", confirm)
      case "discard":
        return this.scmAction("discard", confirm)
      case "init":
        return this.scmInit()
    }
  }

  /** Reads the status after files or git's folder stop changing. */
  private scheduleScm(): void {
    if (this.scmTimer) clearTimeout(this.scmTimer)
    this.scmTimer = setTimeout(() => {
      this.scmTimer = null
      this.run(() => this.refreshScm())
    }, SCM_DELAY_MS)
  }

  private async refreshScm(): Promise<void> {
    if (this.scmTimer) clearTimeout(this.scmTimer)
    this.scmTimer = null
    this.updateScm(await this.rpc.call("scm/status", {}))
  }

  /** Staging, restoring or committing can change the kind of an open
   * comparison, including one that is currently behind another tab. */
  private updateScm(status: ScmStatus): void {
    this.scmModel.setStatus(status)
    const repo = status.repo
    for (const entry of this.main.entries) {
      if (entry.kind !== "diff" || entry.tab.source.kind !== "git" || !repo) continue
      const source = entry.tab.source
      const matches = (c: ScmChange) => c.path === source.change.path
      const change = source.staged ? repo.staged.find(matches) : repo.changes.find(matches) ?? repo.merge.find(matches)
      entry.tab.clean = !change && !repo.truncated
      if (change) source.change = change
    }
    if (this.main.diff()?.source.kind === "git") this.diffView.refresh()
  }

  /** Shows what a source control action did. */
  private applyScm(result: ScmResult): void {
    this.updateScm(result.status)
    for (const state of result.buffers) this.update(state)
    this.reportConflicts(result.conflicts)
    if (result.error) this.flash(result.error, true)
  }

  /** Stages, unstages or discards the selected row's changes. A discard
   * asks first; the same discard again confirms. */
  private async scmAction(action: ScmAction, confirm: Confirm | null): Promise<void> {
    const targets = this.scmModel.targets()
    if (!targets || targets.changes.length === 0) return
    // A renamed file's old path comes back to the index with it.
    const paths = targets.changes.flatMap((c) => (action === "unstage" && c.origPath ? [c.path, c.origPath] : [c.path]))
    if (action !== "discard") {
      return this.applyScm(await this.rpc.call(action === "stage" ? "scm/stage" : "scm/unstage", { paths }))
    }
    if (targets.group !== "changes") return
    if (confirm?.kind !== "discard" || confirm.paths.join("\0") !== paths.join("\0")) {
      this.confirm = { kind: "discard", paths }
      return this.flash(discardQuestion(targets.changes), false)
    }
    this.applyScm(await this.rpc.call("scm/discard", { paths }))
  }

  /** Commits the message (VS Code): with nothing staged it asks to commit
   * every change. */
  private async commit(confirm: Confirm | null): Promise<void> {
    const repo = this.scmModel.status?.repo
    if (!repo) return
    const message = this.scmModel.message.text.trim()
    if (!message) {
      this.scmModel.field = "message"
      return this.flash(t("Type a commit message first."), true)
    }
    let all = false
    if (repo.staged.length === 0) {
      if (repo.changes.length === 0) return this.flash(t("There are no changes to commit."), false)
      if (confirm?.kind !== "commitAll") {
        this.confirm = { kind: "commitAll" }
        const n = repo.changes.length
        return this.flash(
          plural(n, t("No staged changes. Press Enter again to commit all {0} change.", n), t("No staged changes. Press Enter again to commit all {0} changes.", n)),
          false,
        )
      }
      all = true
    }
    const result = await this.rpc.call("scm/commit", { message, all })
    this.applyScm(result)
    if (result.error) return
    this.scmModel.message.set("")
    this.flash(t("Committed to {0}.", result.status.repo?.branch ?? repo.branch), false)
  }

  private showDiff(tab: DiffTab): void {
    this.lang.closeAll()
    this.reviewing = !this.editorGroup || (this.atHome && tab.source.kind === "git")
    this.main.showDiff(tab)
    this.activeGroup = "main"
    this.focus = "editor"
    this.message = null
  }

  private compareFiles(original: string, modified: string, title?: string): void {
    this.showDiff({ source: { kind: "files", original, modified }, target: modified, title })
  }

  private compareGit(change: ScmChange, staged: boolean): void {
    const repo = this.scmModel.status?.repo
    if (!repo) return
    this.showDiff({ source: { kind: "git", change, staged }, target: join(repo.root, change.path) })
  }

  private async openChange(openFile = this.settingsModel.state?.effective["git.openDiffOnClick"] === false): Promise<void> {
    const row = this.scmModel.current()
    const repo = this.scmModel.status?.repo
    if (row?.kind !== "file" || !repo) return
    if (!openFile) return this.compareGit(row.change, row.group === "staged")
    if (row.change.kind === "deleted") return this.flash(t("{0} is deleted.", basename(row.change.path)), true)
    await this.openFile(join(repo.root, row.change.path))
  }

  private async onDiff(command: DiffCommand): Promise<void> {
    const tab = this.activeTab()
    const path = tab && !tab.isVirtual ? tab.path : null
    const diff = this.group().diff()
    const source = diff?.source
    const scm = this.focus === "git" || (this.focus === "sidebar" && this.sidebarView === "scm")
    switch (command) {
      case "compare":
        if (!path) return
        await this.openPicker("")
        this.picker.compareWith = path
        return
      case "select":
      case "selected": {
        const tree = this.focus === "sidebar" && this.sidebarView === "explorer"
        const entry = tree ? this.tree.rows()[this.tree.selected]?.entry : undefined
        const file = tree ? (entry?.isDir ? null : entry?.path) : path
        if (!file) return this.flash(t("Select a file to compare"), false)
        if (command === "select") {
          this.selectedForCompare = file
          return this.flash(t("Selected {0} for comparison.", plainName(basename(file))), false)
        }
        if (this.selectedForCompare) this.compareFiles(this.selectedForCompare, file)
        return
      }
      case "saved":
        if (path) this.showDiff({ source: { kind: "saved", path }, target: path })
        return
      case "git": {
        if (scm) return this.openChange(false)
        const repo = this.scmModel.status?.repo
        if (repo && path) {
          const match = (c: ScmChange) => join(repo.root, c.path) === path
          const work = repo.changes.find(match) ?? repo.merge.find(match)
          const found = work ?? repo.staged.find(match)
          if (found) return this.compareGit(found, !work)
        }
        return this.flash(t("No changes"), false)
      }
      case "open":
        if (scm) return this.openChange(true)
        if (!diff) return
        if (!diff.clean && source?.kind === "git" && source.change.kind === "deleted") {
          return this.flash(t("{0} is deleted.", plainName(basename(diff.target))), false)
        }
        if (diff.clean && await this.isFile(diff.target)) return this.openFile(diff.target)
        if (this.diffView.model) await this.openAt(diff.target, this.diffView.model.target(), 0, 0)
        return
      case "swap":
        if (source?.kind === "files") {
          this.main.remove(this.main.active)
          this.showDiff({
            source: { kind: "files", original: source.modified, modified: source.original }, target: source.original,
            trim: diff?.trim, split: diff?.split,
          })
        }
        return
      default:
        if (diff) this.diffView.command(command)
    }
  }

  private async scmInit(): Promise<void> {
    this.applyScm(await this.rpc.call("scm/init", {}))
  }

  private closeSettings(): void {
    this.workspaceSettings.visible = false
    this.settingsView.visible = false
  }

  /** What a key or click in the settings view asks for. */
  private async onSettings(intent: SettingsIntent): Promise<void> {
    switch (intent.kind) {
      case "close":
        return this.closeSettings()
      case "set":
        return this.setSetting(intent.scope, intent.key, intent.value)
      case "openFile":
        this.closeSettings()
        return this.openSettingsFile(intent.scope)
      case "notSet":
        return this.flash(intent.message, false)
      case "invalid":
        return this.flash(intent.message, true)
    }
  }

  /** Writes one setting to a settings file; `null` removes it there. */
  private async setSetting(scope: SettingsScope, key: string, value: SettingValue | null): Promise<void> {
    const result = await this.rpc.call("settings/update", { scope, key, value })
    await this.applySettings(result.state)
    for (const state of result.buffers) this.update(state)
    if (result.error) this.flash(result.error, true)
  }

  /** Opens a settings.json in a tab; the server creates a missing one. */
  private async openSettingsFile(scope: SettingsScope): Promise<void> {
    const { path } = await this.rpc.call("settings/file", { scope })
    await this.openFile(path)
  }

  /** Shows new settings and applies what the UI owns: line numbers,
   * change marks, the sidebar width, and `files.exclude` in the explorer.
   * Each error in a settings file is flashed once, when it appears. */
  private async applySettings(state: SettingsState): Promise<void> {
    for (const provider of builtinProviders) {
      const key = `agents.${provider}.path`
      if (this.settingsModel.state?.user?.values[key] !== state.user?.values[key]) delete this.sessions.cliStatus[provider]
    }
    const visibleSettings = this.remote ? { ...state, schema: state.schema.filter(s => s.key !== "update.auto") } : state
    this.settingsModel.setState(visibleSettings)
    if (!this.themeDirectory) this.refreshThemes()
    this.extensions?.settingsChanged(state)
    const value = state.effective
    if (!this.remote) {
      // A broken user file may hide an opt-out. Do not start an update on the fallback default.
      const enabled = state.user?.values["update.auto"] === true || (state.user?.errors.length === 0 && value["update.auto"] === true)
      if (this.workspaceSettings.automaticUpdates !== enabled) {
        this.workspaceSettings.automaticUpdates = enabled
        this.options.updates?.setAutomatic(enabled)
      }
    }
    this.editor.lineNumbers = value["editor.lineNumbers"] !== "off"
    this.editor.changeMarks = value["scm.diffDecorations"] !== false
    this.editor.folding = value["editor.folding"] !== false
    const controls = value["editor.showFoldingControls"]
    this.editor.foldingControls = controls === "always" || controls === "never" ? controls : "mouseover"
    const width = value["workbench.sideBar.width"]
    this.sidebarWidth = typeof width === "number" ? width : SIDEBAR_WIDTH
    const command = value["agents.customCommand"]
    this.sessions.configure(String(value["agents.provider"] ?? "claude"), Array.isArray(command) ? command : [])
    if (!this.remote && state.user?.path && !this.accounts) {
      const path = state.user.path
      this.projects = new Projects(path)
      try {
        this.projects.visit(this.root)
        this.loadProjects()
      } catch (e) {
        this.flash(errorText(e), true)
      }
      this.accounts = new ProviderAccounts(path)
      this.usageReader = new ModelUsageReader(path)
    }
    const path = this.remote
      ? this.options.remoteConfigDir && join(this.options.remoteConfigDir, "settings.json")
      : state.user?.path
    if (path && !this.openedChatStorage) {
      this.openedChatStorage = true
      const project = this.remote ?? this.root
      let restored = this.reusedChats
      try {
        const history = new ChatHistory(path, project, error => {
          if (this.destroyed) return
          this.flash(error.message, true)
          this.sync()
        })
        if (!this.reusedChats) restored = history.restore(this.sessions)
        this.chatHistory = history
        this.layout.single()
      } catch (e) {
        this.flash(errorText(e), true)
      }
      for (const chat of this.sessions.chats) {
        if (this.reusedChats && !chat.terminal) {
          chat.options = savedAgentOptions(chat.providerId, chat.options)
          chat.contextUsage = undefined
          restoreChatContext(chat)
        }
        const last = chat.entries.at(-1)
        if (last && last.kind !== "note") chat.entries.push({ kind: "note", text: t("Reopened project.") })
      }
      try {
        if (!restored && !this.agentsModel.terminal && !this.agentsModel.hasContent) this.startChat()
        if (this.accounts) this.accountsChanged()
      } catch (e) {
        this.flash(errorText(e), true)
      }
      try {
        const saved = this.layout.open(path, project)
        if (saved) this.restoreLayout(saved, true)
      } catch (e) {
        this.flash(errorText(e), true)
      }
      if (this.options.initialChatId || this.options.projectTab) {
        // Establish the restored layout as the baseline before applying the
        // sidebar action so a switch without further edits is saved too.
        this.layout.track(this.detailsOpen, this.focus === "git" ? "git" : "chat")
        this.detailsOpen = true
        this.focus = "chat"
        if (this.options.projectTab === "new") {
          try {
            this.startChat(this.agentsModel.providerId, true)
          } catch (error) {
            this.flash(errorText(error), true)
          }
        } else {
          const chat = this.sessions.chats.find(row => row.layoutId === this.options.initialChatId)
          if (chat) this.activateChat(chat)
        }
      }
    }
    // The status bar is narrow: the file's scope instead of its path.
    const named = (user: boolean, layer: SettingsLayer | null) =>
      (layer?.errors ?? []).map((e) => {
        const error = e.startsWith(`${layer!.path}: `) ? e.slice(layer!.path.length + 2) : e
        return user ? t("User settings: {0}", error) : t("Workspace settings: {0}", error)
      })
    const errors = [...named(true, state.user), ...named(false, state.workspaceBase), ...named(false, state.workspace)]
    const fresh = errors.find((e) => !this.settingsErrors.has(e))
    this.settingsErrors = new Set(errors)
    if (fresh) this.flash(fresh, true)
    this.applyColorTheme()
    this.markdown.settingsChanged()
    await this.history.settingChanged(value["workbench.commandPalette.history"])
    const exclude = JSON.stringify(value["files.exclude"] ?? [])
    if (exclude !== this.exclude) {
      const first = this.exclude === ""
      this.exclude = exclude
      if (!first) await this.tree.refresh([this.root])
    }
  }

  /** Clear Command History: asks first, as VS Code; with the history off there is nothing to clear. */
  private clearCommandHistory(): void {
    if (this.history.limit === 0) return
    this.ask(
      { kind: "clearHistory" },
      {
        placeholder: t("Do you want to clear the history of recently used commands?"),
        items: [choice("clear", t("Clear"), t("This action is irreversible!")), choice("cancel", t("Cancel"))],
      },
    )
  }

  /** A click on the activity bar (VS Code): the showing view's icon hides
   * the sidebar, another icon, the gear too, shows its view. */
  private async onActivity(item: ActivityTile): Promise<void> {
    if (item === "more") return this.moreViews()
    if (this.sidebarOpen && this.sidebarView === item) return this.toggleSidebar()
    return this.showView(item)
  }

  /** More in the activity bar: a list of the views that do not fit. */
  private moreViews(): void {
    const views = hiddenViews(this.activity.height)
    this.closePicker()
    this.lang.closeAll()
    this.picker.showList(
      t("Select a view to show"),
      views.map((view, i) => ({ id: String(i), label: viewName(view), labelMatches: [] })),
    )
    this.pickList = async (index) => {
      const view = views[index]
      if (view) await this.showView(view)
    }
  }

  /** Shows the sidebar with `view` and focuses it. Search focuses its query. */
  private async showView(view: SidebarView): Promise<void> {
    if (view === "settings") return this.workspaceAction("settings")
    if (!this.editorGroup) {
      if (view === "scm") return this.workspaceAction("git")
      if (view === "remote") return this.workspaceAction("host")
      if (view === "agents") return this.focusChat()
      if (view !== "explorer" && view !== "search") return
      if (!this.atHome) this.focus = "chat"
    }
    this.sidebarOpen = true
    this.sidebarView = view
    this.setChatBrowser(this.atHome ? this.fileView : undefined)
    if (this.chatBrowser === this.explorer) this.outlineFocus = false
    this.focus = "sidebar"
    if (view === "search") this.searchModel.field = "query"
    if (view === "extensions") {
      this.extensionsModel.field = "query"
      this.extensionsModel.setInstalled(this.extensions?.extensions() ?? [])
    }
    if (view === "scm") {
      this.scmModel.field = "message"
      await this.refreshScm()
    }
    if (view === "remote") await this.refreshRemote()
    if (view === "debug") await this.debug.loadConfigurations()
  }

  private async onEditor(action: EditorAction): Promise<void> {
    switch (action.kind) {
      case "command":
        // Escape closes the find bar before it drops extra cursors.
        if (action.command.type === "collapseCursors" && this.findModel.open) return this.onFind("close")
        return this.command(action.command)
      case "copy":
        return this.copy(action.cut)
      case "paste":
        if (this.clip) await this.command({ type: "paste", ...this.clip })
        return
    }
  }

  /** Copies, or cuts, to the system clipboard and to `clip`. */
  private async copy(cut: boolean): Promise<void> {
    const tab = this.activeTab()
    if (!tab) return
    const result = await this.rpc.call("buffer/copy", { bufferId: tab.bufferId, cut })
    this.update(result.state)
    this.clip = { text: result.text, linewise: result.linewise }
    this.clipboard.write(result.text)
  }

  private async pasteClipboard(): Promise<void> {
    const chat = this.agentsModel
    const focus = this.focus
    const terminal = this.terminalFocused() || (focus === "chat" && !!chat.terminal)
    const target = terminal ? this.term.model.current() : undefined
    const images = focus === "chat" && !terminal && !this.slashChat
    const data = await this.clipboard.read?.(images) ?? this.clip?.text
    if (this.destroyed || this.disposed || focus !== this.focus || chat !== this.agentsModel ||
        (terminal && (!target || this.term.model.current() !== target))) return
    if (data === undefined) return this.flash(t("Could not read text from the clipboard."), true)
    if (typeof data === "string") {
      if (data) await this.onPaste(data)
    } else if (images) chat.images.pastePng(Buffer.from(data))
  }

  private async onPaste(text: string): Promise<void> {
    if (this.arcade.visible) return
    if (this.slashChat) {
      const input = this.slashChat.input
      if (input.text === "/" && text.startsWith("/")) input.set("")
      input.insert(text)
      return this.closeComposerMenu()
    }
    if (this.composerOverlay.visible) {
      if (this.modelPicker.visible) this.modelPicker.paste(text)
      return
    }
    if (this.workspaceMarkdown.ownsInput) return this.workspaceMarkdown.paste(text)
    if (this.workspaceSettings.visible) return
    if (this.settingsView.visible) {
      this.settingsModel.paste(text)
      return
    }
    this.usageDetails.visible = false
    this.detailsFocused = false
    if (this.picker.open) {
      this.picker.input.insert(text)
      return this.onPicker("change")
    }
    if (this.focus === "find") {
      const field = this.findModel.field
      ;(field === "find" ? this.findModel.find : this.findModel.replace).insert(text)
      if (field === "find") await this.onFind("search")
      return
    }
    if (this.focus === "chat") {
      if (this.agentsModel.terminal) {
        const { id } = this.agentsModel.terminal
        if (id === undefined || !this.term.model.find(id)) return
        this.term.select(id)
        return this.term.paste(text)
      }
      const chat = this.agentsModel
      chat.selection.clear()
      const localRoot = this.remote ? process.cwd() : this.root
      if (await chat.images.paste(text, localRoot)) return
      if (await chat.files.paste(text, localRoot)) return
      chat.input.insert(text)
      return
    }
    if (this.focus === "git" || (this.focus === "sidebar" && this.sidebarView === "scm")) {
      if (this.scmModel.field === "message") this.scmModel.message.insert(text)
      return
    }
    if (this.focus === "sidebar" && this.sidebarView === "debug") {
      this.debug.model.editing?.input.insert(text)
      return
    }
    if (this.focus === "panel" && this.panel.active()?.id === "debugConsole") {
      this.debug.console.input.insert(text)
      return
    }
    if (this.focus === "sidebar" && this.sidebarView === "agents") {
      this.agentsModel.input.insert(text)
      return
    }
    if (this.focus === "sidebar" && this.sidebarView === "extensions") {
      this.extensionsModel.field = "query"
      this.extensionsModel.query.insert(text)
      this.extensionsModel.selected = 0
      this.extensionsModel.searching = this.extensionsModel.marketplace()
      return this.scheduleExtensionsSearch()
    }
    if (this.focus === "sidebar" && this.sidebarView === "search") {
      const input = this.searchModel.input()
      input?.insert(text)
      if (input && this.searchModel.field !== "replace") this.scheduleSearch()
      return
    }
    this.leaveEmptyTerminal()
    if (this.terminalFocused()) return this.term.paste(text)
    if (this.focus === "panel") {
      this.lang.problems.filter.insert(text)
      this.lang.problems.move(0)
      return
    }
    if (this.lang.rename.open) {
      this.lang.rename.input.insert(text)
      return
    }
    if (this.focus !== "editor") return
    if (!this.lang.actions.menu.open) await this.command({ type: "insert", text }, this.activeTab(), true)
  }

  private async onGlobal(action: GlobalAction, confirm: Confirm | null): Promise<void> {
    switch (action.kind) {
      case "save":
        return this.save()
      case "closeTab":
        if (this.focus === "chat") {
          const chat = this.agentsModel
          return this.closeChat(chat.terminal?.owner ? "pane" : this.sessions.members(chat).length > 1 ? "agent" : "tab")
        }
        return this.closeTab(confirm)
      case "quit":
        return this.quit(confirm)
      case "toggleSidebar":
        if (this.atHome) return this.workspaceAction("details")
        return this.toggleSidebar()
      case "focusSideBar":
        this.sidebarOpen = true
        this.focus = "sidebar"
        return
      case "outline":
        return this.onOutline(action.command)
      case "breadcrumbs":
        return this.onBreadcrumbs(action.command)
      case "focusEditor":
        if (!this.editorGroup) return this.focusChat()
        this.focus = "editor"
        return
      case "focusGroup":
        if (!this.editorGroup) return this.focusChat()
        if (action.index > 0 && !this.side) return
        this.activeGroup = action.index > 0 ? "side" : "main"
        this.focus = "editor"
        this.lang.closeAll()
        return
      case "diff":
        return this.onDiff(action.command)
      case "markdown":
        return this.onMarkdown(action.command)
      case "saveAll":
        return this.saveAll()
      case "closeFind":
        return this.onFind("close")
      case "openKeybindings":
        return this.openShortcuts()
      case "openKeybindingsFile": {
        const { path } = await this.rpc.call("keybindings/file", {})
        return this.openFile(path)
      }
      case "selectTheme":
        return this.selectTheme()
      case "configureLocale":
        return this.configureLocale()
      case "type":
        return
      case "showView":
        return this.showView(action.view)
      case "openSettingsFile":
        return this.openSettingsFile(action.scope)
      case "agentWorkspace":
        return this.workspaceAction(action.page)
      case "agentsNew":
        this.startChat(this.agentsModel.providerId, true)
        if (this.focus !== "sidebar" || this.sidebarView !== "agents") this.focus = "chat"
        return
      case "agentsStop":
        await this.stopAgentGroup()
        return
      case "language":
        return this.onLanguage(action.command)
      case "togglePanel":
        return this.togglePanel(null)
      case "toggleProblems":
        return this.togglePanel("problems")
      case "toggleTerminal":
        return this.toggleTerminal()
      case "newTerminal":
        return this.newTerminal()
      case "terminal":
        return this.onTerminal(action.command)
      case "manageTrust":
        return this.trust.manage()
      case "tasks":
        // Not awaited: tasks wait for the picker and their programs.
        void this.tasks.command(action.command).catch((e: unknown) => this.run(async () => this.flash(errorText(e), true)))
        return
      case "snippets":
        if (action.command === "insert" || action.command === "configure") return void this.snippets.command(action.command)
        // No snippet has the word as its prefix: Tab indents.
        if (action.command === "tabComplete") {
          if (!(await this.snippets.tabComplete())) await this.onEditor({ kind: "command", command: { type: "tab" } })
          return
        }
        if (this.focus !== "editor") this.focus = "editor"
        return this.snippets.command(action.command)
      case "remoteConnect":
        return this.remoteConnect()
      case "remoteReconnect":
        return this.remoteReconnect()
      case "remoteClose":
        return this.remoteClose()
      case "pickerKey":
        if (!this.picker.open) return
        return this.pickerKey({ name: action.key, sequence: "", ctrl: false, shift: false, meta: false, option: false })
      case "terminalSend":
        return
      case "nextTab":
        if (this.focus === "chat") return this.workspaceAction("nextChat")
        return this.activate(this.group().active + 1)
      case "prevTab":
        if (this.focus === "chat") return this.workspaceAction("previousChat")
        return this.activate(this.group().active - 1)
      case "find":
        return this.openFind(false)
      case "replace":
        return this.openFind(true)
      case "findNext":
        return this.onFind("next")
      case "findPrevious":
        return this.onFind("previous")
      case "quickOpen":
        return this.openPicker("")
      case "commandPalette":
        return this.openPalette()
      case "clearCommandHistory":
        return this.clearCommandHistory()
      case "extensionsInstallVsix":
        return this.installVsix()
      case "extensionsShowInstalled":
        this.extensionsModel.query.set("")
        await this.showView("extensions")
        if (this.extensionsModel.rows().length > 0) this.extensionsModel.field = "list"
        return
      case "extensionsPick":
        return this.pickExtension(action.action)
      case "showOutput":
        return this.pickOutput()
      case "extensionCommand":
        return this.runExtensionCommand(action.command)
      case "debug":
        return this.onDebug(action.intent)
    }
  }

  private async openPicker(text: string): Promise<void> {
    this.closePicker()
    this.lang.closeAll()
    this.pickList = null
    this.paletteContext = this.contextKeys()
    this.picker.show(text)
    await this.onPicker("change")
  }

  /** Show All Commands. With `workbench.commandPalette.preserveInput` it
   * starts with the input of the last command run from it, its filter
   * selected, as VS Code. */
  private async openPalette(): Promise<void> {
    const last = this.lastPaletteInput
    const preserve = this.settingsModel.state?.effective["workbench.commandPalette.preserveInput"] === true
    if (!preserve || !last) return this.openPicker(">")
    await this.openPicker(last)
    this.picker.input.selectFrom(1)
  }

  /** The symbols of the active editor (asked once per version of its text). */
  private async editorSymbols(): Promise<SymbolItem[]> {
    const tab = this.activeTab()
    this.pickedSymbols = tab ? await this.docSymbols.get(tab) : []
    return this.pickedSymbols
  }

  private cancelWorkspaceSearch(): void {
    this.workspaceSeq++
    if (this.workspaceTimer) clearTimeout(this.workspaceTimer)
    this.workspaceTimer = null
    this.workspaceResults = null
  }

  private searchSymbols(query: string): void {
    const seq = this.workspaceSeq
    this.picker.setItems([])
    this.workspaceTimer = setTimeout(() => {
      this.workspaceTimer = null
      void this.lang.providers.workspaceSymbols(query).then(set => this.run(async () => {
        if (seq !== this.workspaceSeq || !this.picker.open || this.picker.mode !== "workspaceSymbols") return
        this.workspaceResults = set
        const nerd = nerdIcons(this.icons)
        this.picker.setItems(set.symbols.map((s, i) => ({
          id: String(i), label: symbolIcon(s.kind, nerd) + " " + plainName(s.name), labelMatches: [],
          detail: plainName([s.container, relative(this.root, s.path)].filter(Boolean).join("  ")),
        })))
      }))
    }, 120)
  }

  private async onPicker(intent: PickerIntent): Promise<void> {
    const picker = this.picker
    if (picker.mode === "custom") {
      if (intent === "change") return picker.filterChoices()
      if (intent === "close") return this.closePicker()
      const answer = picker.answer()
      // An empty list of choices has nothing to accept.
      if (Array.isArray(answer) && answer.length === 0 && picker.custom?.kind === "choices" && !picker.custom.many) return
      const done = this.pickDone
      this.pickDone = null
      picker.open = false
      picker.custom = null
      done?.(answer)
      return
    }
    switch (intent) {
      case "close":
        this.closePicker()
        return
      case "change":
        this.cancelWorkspaceSearch()
        if (picker.mode === "workspaceSymbols") return this.searchSymbols(picker.query())
        if (picker.mode === "prompt") return picker.setItems(picker.promptItems())
        if (picker.mode === "commands") {
          const palette = { context: this.paletteContext ?? this.contextKeys(), recent: this.history.commands }
          return picker.setItems(commandItems(picker.query(), this.extensionCommands(), (id) => keyLabelOf(this.bindings, id), palette))
        }
        if (picker.mode === "list") return picker.setItems(picker.filterList())
        if (picker.mode === "symbols") return picker.setItems(filterItems(picker.query(), (await this.editorSymbols()).map(symbolItem)))
        return picker.setItems((await this.rpc.call("files/search", { query: picker.query(), limit: 50 })).items.map(fileItem))
      case "accept": {
        const item = picker.current()
        // Enter on an empty list answers nothing: as Escape.
        if (!item) return this.closePicker()
        const mode = picker.mode
        const asking = this.asking
        picker.open = false
        this.asking = null
        if (mode === "prompt") return asking ? this.onAnswer(asking, item) : undefined
        if (mode === "files") {
          const file = join(this.root, item.id)
          if (picker.compareWith) return this.compareFiles(file, picker.compareWith)
          return this.openFile(file)
        }
        if (mode === "list") {
          this.releaseQueueReview()
          return this.pickList?.(Number(item.id))
        }
        if (mode === "workspaceSymbols" && this.workspaceResults) {
          const set = this.workspaceResults
          this.cancelWorkspaceSearch()
          const symbol = await this.lang.providers.resolveWorkspaceSymbol(set, Number(item.id))
          if (symbol) await this.openAt(symbol.path, symbol.line, symbol.start, symbol.end, symbol.encoding)
          return
        }
        if (mode === "symbols") {
          const symbol = this.pickedSymbols[Number(item.id)]
          const tab = this.activeTab()
          if (symbol && tab) await this.openAt(tab.path, symbol.line, symbol.start, symbol.end)
          return
        }
        const command = commandById(item.id, this.extensionCommands())
        if (!command) return
        // As VS Code: the history first, then the command (which may clear it).
        this.lastPaletteInput = picker.input.text
        await this.history.add(command.id)
        await this.runAction(command.action, undefined, null)
        return
      }
    }
  }

  private async openFind(replace: boolean): Promise<void> {
    if (!this.activeTab()) return
    this.findModel.show(replace)
    this.focus = "find"
    if (this.findModel.find.text) await this.onFind("search")
  }

  /** Runs a find bar request on the active tab. */
  private async onFind(intent: FindIntent): Promise<void> {
    const tab = this.activeTab()
    if (intent === "close") {
      this.findModel.open = false
      this.focus = "editor"
      // Other tabs may still hold matches from before a tab switch.
      for (const t of this.tabs.filter((t) => t.find)) await this.find(t, { type: "close" })
      return
    }
    if (!tab || (intent !== "search" && !this.findModel.find.text)) return
    const query = this.findModel.query()
    const replacement = this.findModel.replace.text
    // This tab may not have the query yet, for example after a tab switch.
    if (intent !== "search" && !tab.find) {
      await this.find(tab, { type: "search", query })
      // The search selects the first match from the cursor on: that is "next".
      if (intent === "next") return
    }
    const actions: Record<Exclude<FindIntent, "close">, FindAction> = {
      search: { type: "search", query },
      next: { type: "next" },
      previous: { type: "previous" },
      replace: { type: "replace", replacement },
      replaceAll: { type: "replaceAll", replacement },
      selectAll: { type: "selectAll" },
    }
    await this.find(tab, actions[intent])
    if (intent === "selectAll") this.focus = "editor"
  }

  private async find(tab: BufferState, action: FindAction): Promise<void> {
    this.update(await this.rpc.call("buffer/find", { bufferId: tab.bufferId, action }))
  }

  private async onExplorer(action: ExplorerAction): Promise<void> {
    switch (action.kind) {
      case "move":
        return this.tree.move(action.delta)
      case "collapse":
        return this.tree.collapse()
      case "toggleFocus":
        this.focus = "editor"
        return
      case "type":
        this.tree.type(action.text)
        return
      case "activate": {
        const file = await this.tree.activate()
        if (file && this.chatBrowser && isArtworkPath(file.path)) return this.previewFile(file.path)
        if (file) await this.openFile(file.path)
        return
      }
    }
  }

  /** Files changed on disk: refresh the explorer and show reloaded buffers. */
  private async onFsChanged(params: FsChangedParams): Promise<void> {
    await this.tree.refresh(params.paths)
    for (const state of params.buffers) this.update(state)
    await this.markdown.filesChanged(params.paths)
    const current = this.main.diff()
    if (current && current.source.kind !== "git") {
      const original = current.source.kind === "files" ? current.source.original : current.target
      if (params.paths.some(p => [current.target, original].some(file => file === p || file.startsWith(p + "/")))) this.diffView.refresh()
    }
    this.extensions?.filesChanged(params.paths)
    this.reportConflicts(params.conflicts)
    this.scheduleScm()
  }

  /** Names open buffers whose file changed while they had unsaved changes. */
  private reportConflicts(ids: number[]): void {
    const names = ids.flatMap((id) => {
      const tab = this.tabs.find((t) => t.bufferId === id)
      return tab ? [basename(tab.path)] : []
    })
    if (names.length > 0) this.flash(t("{0} changed on disk. Your unsaved changes are kept.", names.join(", ")), true)
  }

  private async clickTreeRow(row: number): Promise<void> {
    this.outlineFocus = false
    if (row >= this.tree.rows().length) return
    this.tree.select(row)
    this.focus = "sidebar"
    await this.onExplorer({ kind: "activate" })
  }

  // --- Outline and breadcrumbs ---

  /** Goes to the symbol of an outline row: the cursor at the start of its
   * name, as VS Code's. `focus`: the editor takes the focus, else the
   * outline keeps it (a click). */
  private async revealOutline(row: number, focus: boolean): Promise<void> {
    const symbol = this.outline.rows()[row]?.node.item
    const tab = this.mainTab()
    if (!symbol || !tab || this.outline.bufferId !== tab.bufferId) return
    await this.openAt(tab.path, symbol.line, symbol.start, symbol.start)
    this.focus = focus ? "editor" : "sidebar"
    this.outlineFocus = !focus
  }

  private async onOutline(command: OutlineCommand): Promise<void> {
    switch (command) {
      case "focus":
        this.sidebarOpen = true
        this.sidebarView = "explorer"
        this.focus = "sidebar"
        this.outlineOpen = true
        this.outlineFocus = true
        return
      case "collapse":
        return this.outline.collapseAll()
      case "followCursor":
        this.outline.followCursor = !this.outline.followCursor
        this.outlineCursor = ""
        return
      case "filterOnType":
        this.outline.filterOnType = !this.outline.filterOnType
        return
      case "sortByPosition":
        return this.outline.setSort("position")
      case "sortByName":
        return this.outline.setSort("name")
      case "sortByKind":
        return this.outline.setSort("kind")
    }
  }

  /** The outline's "⋯" button: its title bar's actions, with checks on
   * the toggles and the sort order in use, as VS Code's menu. */
  private outlineMenu(): void {
    const model = this.outline
    const check = (on: boolean) => (on ? "✓ " : "  ")
    const actions: [OutlineCommand, string][] = [
      ["collapse", `${check(false)}${localTitle("Collapse All")}`],
      ["followCursor", `${check(model.followCursor)}${localTitle("Follow Cursor")}`],
      ["filterOnType", `${check(model.filterOnType)}${localTitle("Filter on Type")}`],
      ["sortByPosition", `${check(model.sortBy === "position")}${localTitle("Sort By: Position")}`],
      ["sortByName", `${check(model.sortBy === "name")}${localTitle("Sort By: Name")}`],
      ["sortByKind", `${check(model.sortBy === "kind")}${localTitle("Sort By: Category")}`],
    ]
    const items = actions.map(([, label], i) => ({ id: String(i), label, labelMatches: [] }))
    this.showPick(upper(t("Outline")), items, async (index) => {
      const action = actions[index]
      if (action) await this.onOutline(action[0])
      this.focus = "sidebar"
      this.outlineFocus = true
    })
  }

  /** Shows a list in the picker; `accept` gets the index of the chosen item. */
  private showPick(placeholder: string, items: PickerItem[], accept: (index: number) => Promise<void>,
    options: { header?: boolean; selected?: number; holdQueue?: Chat; at?: { x: number; y: number } } = {}): void {
    this.closePicker()
    this.pickAt = options.at
    if (options.holdQueue?.queue.count) this.reviewingQueue = options.holdQueue
    this.lang.closeAll()
    this.picker.showList(placeholder, items, options.header)
    this.picker.selected = Math.max(0, Math.min(options.selected ?? 0, items.length - 1))
    this.pickList = accept
  }

  private async onBreadcrumbs(command: BreadcrumbsCommand): Promise<void> {
    const count = this.breadcrumbs.segments.length
    switch (command) {
      case "toggle": {
        const on = this.settingsModel.state?.effective["breadcrumbs.enabled"] !== false
        return this.setSetting("user", "breadcrumbs.enabled", !on)
      }
      case "focus":
      case "focusAndSelect":
        if (!this.breadcrumbs.visible || count === 0) return
        this.activeGroup = "main"
        this.focus = "breadcrumbs"
        this.breadcrumbIndex = count - 1
        if (command === "focusAndSelect") await this.breadcrumbPick(this.breadcrumbIndex)
        return
      case "focusNext":
        this.breadcrumbIndex = Math.min(count - 1, this.breadcrumbIndex + 1)
        return
      case "focusPrevious":
        this.breadcrumbIndex = Math.max(0, this.breadcrumbIndex - 1)
        return
      case "selectFocused":
        return this.breadcrumbPick(this.breadcrumbIndex)
      case "revealFocused": {
        const segment = this.breadcrumbs.segments[this.breadcrumbIndex]
        const tab = this.mainTab()
        const item = segment?.kind === "symbol" ? segment.node.item : null
        if (item && tab) await this.openAt(tab.path, item.line, item.start, item.start)
        else if (segment?.kind === "file") await this.openFile(segment.path)
        else return this.breadcrumbPick(this.breadcrumbIndex)
        this.focus = "editor"
        return
      }
      case "selectEditor":
        this.focus = "editor"
        return
    }
  }

  /** A segment's list of its siblings: a folder's or the file's folder's
   * files and folders, or a symbol's fellow symbols. Choosing a file or a
   * symbol goes there; a folder lists its own. */
  private async breadcrumbPick(index: number): Promise<void> {
    const segment = this.breadcrumbs.segments[index]
    const tab = this.mainTab()
    if (!segment || !tab) return
    this.breadcrumbIndex = index
    if (segment.kind !== "symbol") return this.pickFolder(segment.path.slice(0, segment.path.lastIndexOf("/")) || "/", segment.path)
    const roots = this.docSymbols.latest(tab.bufferId)?.roots ?? []
    const nodes = segment.node.parent ? segment.node.parent.children : roots
    const nerd = nerdIcons(this.icons)
    const items = nodes.map((n, i) => ({ id: String(i), label: `${symbolIcon(n.item.kind, nerd)} ${n.item.name}`, labelMatches: [], detail: n.item.detail }))
    this.showPick(basename(tab.path), items, async (i) => {
      const item = nodes[i]?.item
      if (!item) return
      await this.openAt(tab.path, item.line, item.start, item.start)
      this.focus = "editor"
    }, { selected: nodes.indexOf(segment.node) })
  }

  /** Lists a folder in the picker, folders first, `current` selected. */
  private async pickFolder(dir: string, current: string | null): Promise<void> {
    const { entries } = await this.rpc.call("fs/list", { path: dir })
    const items = entries.map((e, i) => ({ id: String(i), label: `${e.isDir ? "▸" : " "} ${plainName(e.name)}`, labelMatches: [] }))
    this.showPick(plainName(basename(dir) || dir), items, async (i) => {
      const entry = entries[i]
      if (!entry) return
      if (entry.isDir) return this.pickFolder(entry.path, null)
      await this.openFile(entry.path)
      this.focus = "editor"
    }, { selected: Math.max(0, entries.findIndex((e) => e.path === current)) })
  }

  /** The symbols, folding ranges, outline and breadcrumbs of the main
   * editor, after any change. */
  private syncDocument(editorTab: BufferState | null): void {
    const settings = this.settingsModel.state?.effective ?? {}
    const providers = this.lang.servers.map((s) => `${s.name}:${s.state}`).join(",") + `|${this.extensions?.providersKey() ?? ""}`
    const actions = this.lang.actions
    this.editor.nerdIcons = actions.menuWidget.nerd = nerdIcons(this.icons)
    this.editor.lightBulb = actions.follow(editorTab, providers, !!actions.kinds(editorTab, this.lang.servers))
    const strategy = settings["editor.foldingStrategy"] === "indentation" ? "indentation" : "auto"
    const folding = settings["editor.folding"] !== false
    this.foldingSource.follow(editorTab, `${providers}|${strategy}|${folding}`, folding && strategy === "auto")
    const crumbsOn = settings["breadcrumbs.enabled"] !== false
    const setting = (key: string): BreadcrumbsPathSetting => (settings[key] === "off" || settings[key] === "last" ? settings[key] : "on")
    const symbolSetting = setting("breadcrumbs.symbolPath")
    const outlineShown = this.sidebarOpen && this.sidebarView === "explorer" && this.outlineOpen
    if (outlineShown || (crumbsOn && symbolSetting !== "off")) this.docSymbols.follow(editorTab, providers)
    const known = this.docSymbols.latest(editorTab?.bufferId ?? null)
    const roots = known?.roots ?? []
    if (this.outline.bufferId !== (editorTab?.bufferId ?? null) || this.outline.roots !== roots) {
      this.outline.setSymbols(editorTab?.bufferId ?? null, roots)
      this.outlineCursor = ""
    }
    // Follow Cursor: the symbol at the cursor, when the cursor or the symbols move.
    const where = editorTab ? `${editorTab.bufferId}:${editorTab.cursorLine}:${known?.version ?? -1}` : ""
    const outlineKeys = this.focus === "sidebar" && this.outlineFocus
    if (this.outline.followCursor && editorTab && where !== this.outlineCursor && !outlineKeys) this.outline.reveal(editorTab.cursorLine - 1)
    this.outlineCursor = where
    this.explorer.outline = this.outline
    this.explorer.outlineOpen = this.outlineOpen
    this.explorer.outlineFocus = this.outlineFocus && this.outlineOpen
    this.explorer.nerd = nerdIcons(this.icons)
    this.explorer.outlineMessage = editorTab
      ? t("The active editor cannot provide outline information.")
      : t("There are no editors open that can provide outline information.")
    // Breadcrumbs: under the tabs of a file's editor.
    const preview = this.main.preview() !== null
    this.breadcrumbs.visible = crumbsOn && editorTab !== null && !editorTab.isVirtual && !preview
    if (!this.breadcrumbs.visible && this.focus === "breadcrumbs") this.focus = "editor"
    const path = editorTab ? symbolPath(roots, editorTab.cursorLine - 1) : []
    this.breadcrumbs.segments = editorTab ? breadcrumbSegments(this.root, editorTab.path, path, setting("breadcrumbs.filePath"), symbolSetting) : []
    this.breadcrumbIndex = Math.min(this.breadcrumbIndex, this.breadcrumbs.segments.length - 1)
    this.breadcrumbs.active = this.focus === "breadcrumbs" ? this.breadcrumbIndex : -1
    this.breadcrumbs.nerd = this.explorer.nerd
  }

  /** Sends a command to a buffer: by default the active editor's. */
  private async command(command: EditorCommand, tab = this.activeTab(), paste = command.type === "paste"): Promise<void> {
    if (!tab) return
    this.update(await this.rpc.call("buffer/command", { bufferId: tab.bufferId, command }))
    if (tab.bufferId !== this.activeTab()?.bufferId) return
    await this.lang.actions.afterCommand(command, paste, tab)
    this.lang.afterCommand(command, paste)
  }

  /** Opens a file in a tab, or shows its tab if it is open already. */
  private async openFile(path: string): Promise<void> {
    if (!this.editorGroup) return this.previewFile(path)
    let id = this.tabs.find((t) => t.path === path)?.bufferId
    if (id === undefined) {
      const state = await this.rpc.call("buffer/open", { path, ...this.textSize })
      // Another name for an open file (a symlink) gets the same buffer back.
      const same = this.tabs.findIndex((t) => t.bufferId === state.bufferId)
      if (same >= 0) this.tabs[same] = state
      else {
        this.tabs.push(state)
        this.extensions?.opened(state)
      }
      id = state.bufferId
    }
    // Files open in the main group: the side one holds previews.
    this.main.showBuffer(id)
    this.activeGroup = "main"
    this.focus = "editor"
  }

  /** Shows a new state of an open buffer. An older one is dropped: a file
   * change notification can arrive after a newer reply. */
  private update(state: BufferState): void {
    const i = this.tabs.findIndex((t) => t.bufferId === state.bufferId)
    if (i < 0 || state.seq < this.tabs[i]!.seq) return
    const previous = this.tabs[i]!
    this.tabs[i] = state
    if (previous.path !== state.path) {
      this.extensions?.closed(previous)
      this.extensions?.opened(state)
    } else this.extensions?.updated(state, state.bufferId === this.activeTab()?.bufferId)
    this.markdown.bufferChanged(state)
  }

  /** Makes another tab of the active group active. The index wraps around. */
  private async activate(index: number): Promise<void> {
    const group = this.group()
    if (group.entries.length === 0) return
    this.lang.closeAll()
    group.activate(index)
    this.focus = "editor"
    // The tab may have been drawn at another size.
    if (group === this.main) await this.command({ type: "resize", ...this.textSize }, this.mainTab())
  }

  /** Makes a tab of a group active, and the group too. */
  private async activateIn(group: GroupName, index: number): Promise<void> {
    if (group === "side" && !this.side) return
    this.activeGroup = group
    await this.activate(index)
  }

  private async save(): Promise<void> {
    const tab = this.activeTab()
    if (!tab) return
    await this.saveBuffer(tab)
    this.flash(t("Saved {0}", basename(tab.path)), false)
  }

  private async saveBuffer(tab: BufferState): Promise<void> {
    await this.lang.actions.beforeSave(tab)
    const state = await this.rpc.call("buffer/save", { bufferId: tab.bufferId })
    this.update(state)
    this.extensions?.saved(state)
    if (SnippetsUi.isSnippetFile(tab.path)) this.snippets.forget()
    if (this.themeDirectory && dirname(tab.path) === this.themeDirectory && /\.json$/i.test(tab.path)) {
      this.refreshThemes()
      this.applyColorTheme(true)
    }
  }

  /** Saves every changed buffer that has a file and takes edits; untitled
   * and read-only buffers have nowhere to go. */
  private async saveAll(): Promise<void> {
    for (const tab of this.tabs.filter((t) => t.dirty && !t.isVirtual && !t.readOnly)) {
      await this.saveBuffer(tab)
    }
  }

  private async closeTab(confirm: Confirm | null): Promise<void> {
    if (this.atHome) return
    const preview = this.activePreview()
    if (preview) return this.closePreview(preview)
    if (this.group().diff()) {
      const review = this.reviewing
      this.main.remove(this.main.active)
      if (this.main.active >= 0) await this.activate(this.main.active)
      if (review) this.focus = "chat"
      return
    }
    const tab = this.activeTab()
    if (!tab) return
    const confirmed = confirm?.kind === "close" && confirm.bufferId === tab.bufferId
    if (tab.dirty && !confirmed) {
      this.confirm = { kind: "close", bufferId: tab.bufferId }
      return this.flash(t("Unsaved changes in {0}. Press Ctrl+W again to close without saving.", basename(tab.path)), true)
    }
    await this.rpc.call("buffer/close", { bufferId: tab.bufferId })
    this.foldingSource.forget(tab.bufferId)
    this.tabs = this.tabs.filter((t) => t.bufferId !== tab.bufferId)
    this.main.removeBuffer(tab.bufferId)
    this.extensions?.closed(tab)
    this.message = null
    // Its previews stay open, and show the file as it is saved.
    for (const p of this.markdown.previews) if (p.resource === tab.path) await this.markdown.load(p)
  }

  // --- Editor groups ---

  private groupNamed(name: GroupName): EditorGroup | null {
    return name === "side" ? this.side : this.main
  }

  /** The group with the editor focus. */
  private group(): EditorGroup {
    return (this.activeGroup === "side" ? this.side : null) ?? this.main
  }

  private buffer(id: number | null): BufferState | undefined {
    return id === null ? undefined : this.tabs.find((t) => t.bufferId === id)
  }

  /** The active editor's buffer; none when the active editor is a preview. */
  private activeTab(): BufferState | undefined {
    return this.buffer(this.group().bufferId())
  }

  /** The buffer the main group's editor shows. */
  private mainTab(): BufferState | undefined {
    return this.buffer(this.main.bufferId())
  }

  /** The active editor when it is a Markdown preview. */
  private activePreview(): MarkdownPreview | null {
    return this.group().preview()
  }

  // --- Markdown preview ---

  private async onMarkdown(command: MarkdownCommand): Promise<void> {
    switch (command) {
      case "showPreview":
        return this.showPreview()
      case "showPreviewToSide":
        return this.showPreviewToSide(false)
      case "showLockedPreviewToSide":
        return this.showPreviewToSide(true)
      case "showSource":
        return this.showSource()
      case "toggleLock":
        return this.toggleLock()
      case "refresh":
        for (const p of this.markdown.previews) await this.markdown.load(p)
        return
    }
  }

  /** The active editor's buffer when it is a Markdown file; else says why not. */
  private markdownSource(): BufferState | null {
    const tab = this.activeTab()
    if (tab && (tab.language === "markdown" || isMarkdownPath(tab.path))) return tab
    this.flash(tab ? t("{0} is not a Markdown file.", basename(tab.path)) : t("Open a Markdown file to preview it."), false)
    return null
  }

  /** A new preview of a buffer, at the editor's place. */
  private newPreview(tab: BufferState, locked: boolean, group: GroupName): MarkdownPreview {
    const p = this.markdown.create(tab.path, locked)
    // Until the view is drawn: the editor's size, or half of it at the side.
    const size = this.previewSize[group] ?? {
      width: Math.max(1, group === "main" ? this.editor.width - 2 : Math.floor((this.editor.width - 1) / 2) - 2),
      height: Math.max(1, this.editor.height),
    }
    p.resize(size.width, size.height)
    p.pendingLine = tab.frame.top
    p.editorTop = tab.frame.top
    p.cursorLine = this.markdown.enabled("markEditorSelection") ? tab.cursorLine - 1 : -1
    return p
  }

  /** Markdown: Open Preview: the preview replaces the editor in its group, in a tab after it. */
  private async showPreview(): Promise<void> {
    const tab = this.markdownSource()
    if (!tab) return
    this.activeGroup = "main"
    this.focus = "editor"
    this.lang.closeAll()
    // As in VS Code, the group's unlocked preview shows this file now.
    const open = this.main.previews().find((p) => !p.locked)
    if (open) {
      this.main.activate(this.main.findPreview(open))
      if (open.resource !== tab.path) await this.markdown.retarget(open, tab.path)
      return
    }
    const p = this.newPreview(tab, false, "main")
    this.main.addPreview(p)
    await this.markdown.load(p)
  }

  /** Markdown: Open Preview to the Side, and its locked form: the preview
   * opens in the side group and the focus stays on the source. Ctrl+K V
   * again closes the side group's preview. */
  private async showPreviewToSide(locked: boolean): Promise<void> {
    const shown = this.side?.preview()
    // The side preview closes: an unlocked one, or any that has the focus.
    if (!locked && this.side && shown && (!shown.locked || this.activePreview() === shown)) {
      this.side.removePreview(shown)
      this.markdown.close(shown)
      if (this.side.entries.length === 0) this.side = null
      this.activeGroup = "main"
      this.focus = "editor"
      return
    }
    const tab = this.markdownSource()
    if (!tab) return
    this.side ??= new EditorGroup()
    const side = this.side
    const same = side.previews().find((p) => p.locked === locked && (!locked || p.resource === tab.path))
    if (same) {
      side.activate(side.findPreview(same))
      if (same.resource !== tab.path) await this.markdown.retarget(same, tab.path)
    } else {
      const p = this.newPreview(tab, locked, "side")
      side.addPreview(p)
      await this.markdown.load(p)
    }
    this.activeGroup = "main"
    this.focus = "editor"
  }

  /** Markdown: Show Source: the preview's file in the main group, at the preview's place. */
  private async showSource(): Promise<void> {
    const p = this.activePreview()
    if (!p) return this.flash(t("No Markdown preview has the focus."), false)
    const line = p.topLine()
    await this.openFile(p.resource)
    const tab = this.activeTab()
    // A buffer line: the server maps it past folded lines.
    if (tab) await this.command({ type: "scrollTo", line }, tab)
  }

  /** Closes a preview's tab; an empty side group goes away. */
  private closePreview(p: MarkdownPreview): void {
    const side = this.side
    if (side && side.findPreview(p) >= 0) {
      side.removePreview(p)
      if (side.entries.length === 0) {
        this.side = null
        this.activeGroup = "main"
      }
    } else this.main.removePreview(p)
    this.markdown.close(p)
    this.message = null
  }

  /** Markdown: Toggle Preview Locking, of the focused preview or else the
   * side one. As in VS Code, a preview that becomes like another of its
   * group (both unlocked, or both locked to one file) closes that one. */
  private toggleLock(): void {
    const p = this.activePreview() ?? this.side?.preview()
    if (!p) return this.flash(t("No Markdown preview is open."), false)
    p.locked = !p.locked
    const group = this.side && this.side.findPreview(p) >= 0 ? this.side : this.main
    for (const other of group.previews()) {
      if (other !== p && other.locked === p.locked && (!p.locked || other.resource === p.resource)) this.closePreview(other)
    }
  }

  /** Unlocked previews show the active Markdown editor, as VS Code's
   * dynamic previews do: when another text editor becomes active, not
   * while a preview shows a file its links led to. */
  private followActiveEditor(): void {
    const tab = this.mainTab()
    const id = tab?.bufferId ?? null
    if (id === this.followed) return
    this.followed = id
    if (!tab || (tab.language !== "markdown" && !isMarkdownPath(tab.path))) return
    for (const p of this.markdown.previews) {
      if (p.locked || p.resource === tab.path) continue
      p.resource = tab.path
      p.editorTop = tab.frame.top
      p.pendingLine = tab.frame.top
      this.run(() => this.markdown.retarget(p, tab.path))
    }
  }

  /** A key for the focused preview. */
  private async onPreviewKey(p: MarkdownPreview, k: KeyInput): Promise<void> {
    const view = this.mainPreview.preview === p ? this.mainPreview : this.sidePreview
    if (view.closeZoom() && k.name === "escape") return
    const intent = p.key(k)
    if (intent?.kind === "scrolled") return this.previewScrolled(p)
    if (intent?.kind === "follow") return this.followLink(p, intent.link, intent.ctrl)
  }

  /** The preview scrolled: the editor next to it scrolls to the same place
   * (`markdown.preview.scrollEditorWithPreview`). */
  private async previewScrolled(p: MarkdownPreview): Promise<void> {
    const tab = this.mainTab()
    if (!tab || tab.path !== p.resource || this.main.preview() || !this.markdown.enabled("scrollEditorWithPreview")) return
    const line = p.topLine()
    if (line === tab.frame.top) return
    // The editor's state that this scroll brings does not scroll the preview back.
    p.expectTop = line
    // A buffer line: the server maps it past folded lines.
    await this.command({ type: "scrollTo", line }, tab)
    p.expectTop = null
  }

  private async previewClick(group: GroupName, row: number, col: number, ctrl: boolean): Promise<void> {
    const p = this.groupNamed(group)?.preview()
    if (!p) return
    this.activeGroup = group
    this.focus = "editor"
    this.lang.closeAll()
    const link = p.linkAt(row, col)
    if (link < 0) return
    p.focusedLink = link
    await this.followLink(p, link, ctrl)
  }

  /** `markdown.preview.doubleClickToSwitchToEditor`: the source at the line
   * of the row. A double click on a link only follows the link. */
  private async previewDoubleClick(group: GroupName, row: number, col: number): Promise<void> {
    const p = this.groupNamed(group)?.preview()
    if (!p || !this.markdown.enabled("doubleClickToSwitchToEditor") || p.linkAt(row, col) >= 0) return
    const line = lineForRow(p.doc, p.scroll + row)
    await this.openAt(p.resource, line, 0, 0)
  }

  /** Follows a link of a preview. Ctrl opens a Markdown file in the editor. */
  private async followLink(p: MarkdownPreview, index: number, ctrl: boolean): Promise<void> {
    const href = p.doc.links[index]?.href
    if (href === undefined) return
    const target = resolveLink(href, p.resource, this.root)
    switch (target.kind) {
      case "anchor": {
        const line = lineFragment(target.fragment)
        if (line) p.revealLine(line.line)
        else if (!p.revealFragment(target.fragment)) return this.flash(t("No heading '{0}' in {1}.", target.fragment, basename(p.resource)), false)
        return this.previewScrolled(p)
      }
      case "markdown":
      case "file": {
        if (!(await this.isFile(target.path))) return this.flash(t("{0} was not found.", target.path), true)
        // A locked preview keeps its file.
        if (target.kind === "markdown" && !ctrl && !p.locked && this.markdown.openLinksInPreview()) {
          if (target.fragment) p.pendingFragment = target.fragment
          return this.markdown.retarget(p, target.path)
        }
        return this.openLink(target.path, target.fragment)
      }
      case "external":
        return this.askExternal(target.url)
      case "refused":
        return this.flash(target.reason, true)
    }
  }

  /** Opens a linked file in the editor: at `#L12`, or at the heading a fragment names. */
  private async openLink(path: string, fragment: string | null): Promise<void> {
    const at = fragment ? lineFragment(fragment) : null
    if (at) return this.openAt(path, at.line, at.col, at.col)
    if (fragment && isMarkdownPath(path)) {
      const heading = markdownHeadings(await this.readText(path)).find((h) => slugMatches(h.slug, fragment))
      if (heading) return this.openAt(path, heading.line, 0, 0)
    }
    await this.openFile(path)
  }

  /** A file's text, for its headings: its open buffer's, or else the
   * file's (not a huge one's). */
  private async readText(path: string): Promise<string> {
    return (await readMarkdownText(this.rpc, path, this.tabs.find((t) => t.path === path)?.bufferId)) ?? ""
  }

  private async isFile(path: string): Promise<boolean> {
    if (this.tabs.some((t) => t.path === path)) return true
    return this.rpc.call("fs/stat", { path }).then(
      (s) => s.isFile,
      () => false,
    )
  }

  /** The answer to "Do you want vstui to open the external website?". */
  private askExternal(url: string): void {
    this.ask({ kind: "openExternal", url }, {
      placeholder: t("Do you want vstui to open the external website?"),
      items: [choice("open", t("Open"), url), choice("copy", t("Copy"), url), choice("cancel", t("Cancel"))],
    })
  }

  private openExternal(url: string, answer: string): void {
    if (answer === "copy") {
      this.clip = { text: url, linewise: false }
      this.clipboard.write(url)
      return this.flash(t("Copied {0}", url), false)
    }
    if (answer !== "open") return
    const failed = () => this.flash(t("Could not open {0}", url), true)
    // An opener that fails to start tells so after this returned.
    const open = this.options.openExternal ?? ((link: string) => openWithSystem(link, { failed: () => this.run(async () => failed()) }))
    if (!open(url)) failed()
  }

  private async quit(confirm: Confirm | null): Promise<void> {
    const dirty = this.tabs.filter((t) => t.dirty).length
    if (dirty > 0 && confirm?.kind !== "quit") {
      this.confirm = { kind: "quit" }
      const text = plural(
        dirty,
        t("Unsaved changes in {0} file. Press Ctrl+Q again to quit without saving.", dirty),
        t("Unsaved changes in {0} files. Press Ctrl+Q again to quit without saving.", dirty),
      )
      return this.flash(text, true)
    }
    this.options.onQuit()
  }

  private toggleSidebar(): void {
    this.sidebarOpen = !this.sidebarOpen
    if (!this.sidebarOpen) this.focus = "editor"
  }

  /** Shows a message in the status bar. The next sync draws it. */
  private flash(text: string, error: boolean): void {
    this.message = { text, error }
  }

  /** Extension status items, and the active editor for the host. */
  private syncExtensions(tab: BufferState | null): void {
    const service = this.extensions
    if (!service) return
    service.activeChanged(tab)
    const items = [...service.statusItems.values()].filter((i) => i.visible && i.text).sort((a, b) => b.priority - a.priority)
    const messages = [...service.statusMessages.values()].map((text) => ({ id: null, text }))
    this.status.extensionLeft = [...messages, ...items.filter((i) => i.alignment === "left").map((i) => ({ id: i.command ? i.id : null, text: i.text }))]
    this.status.extensionRight = items.filter((i) => i.alignment === "right").map((i) => ({ id: i.command ? i.id : null, text: i.text }))
  }

  private readonly onResize = () => {
    if (this.composerOverlay.visible) this.closeComposerMenu()
    if (this.atHome || this.reviewing || this.settingsBackdrop.visible) this.sync()
  }

  private get detailWidth(): number {
    return this.details.visible ? Math.min(34, Math.max(20, Math.floor(this.renderer.width / 4))) : 0
  }

  private footerRows(): number {
    return this.renderer.height >= 30 && !this.workspaceNav.dockRows ? 3 : 1
  }

  /** Hide the entire frame as one layer. Existing terminal image placements
   * and pane state can then be reused immediately on dismissal. */
  private syncOverlay(): boolean {
    if (this.picker.open) this.closeSettings()
    const open = this.workspaceSettings.visible || this.settingsView.visible
    if (this.arcade.visible && (open || this.picker.open || !this.atHome || !this.appearance.showGames)) this.arcade.close()
    this.workspaceFrame.visible = !open && !this.arcade.visible
    this.settingsBackdrop.visible = open
    this.settingsView.hasFocus = this.settingsView.visible
    if (this.arcade.visible) {
      this.renderer.setCursorPosition(0, 0, false)
      return true
    }
    if (!open) return false
    this.usageDetails.visible = false
    this.settingsBackdrop.backgroundColor = color(currentTheme().workspace["chat.background"] ?? theme.bg)
    this.renderer.setCursorPosition(0, 0, false)
    const appearance = this.appearance
    setWorkspaceFont(appearance)
    if (this.workspaceSettings.visible) {
      this.workspaceSettings.appearance = appearance
      this.workspaceSettings.themeName = this.themeName || DEFAULT_THEME
      this.workspaceSettings.provider = this.agentsModel.provider
      this.workspaceSettings.projectsEnabled = !this.remote
      this.workspaceSettings.manualUpdateAvailable = !!this.options.updates
      this.workspaceSettings.place(this.renderer.width, this.renderer.height)
    } else this.settingsView.place(this.renderer.width, this.renderer.height)
    return true
  }

  private get fileView(): ExplorerView | SearchView | undefined {
    if (this.sidebarView === "explorer") return this.explorer
    if (this.sidebarView === "search") return this.searchView
  }

  /** Move the same sidebar between editor and chat to keep selection, scroll and search results. */
  private setChatBrowser(next?: ExplorerView | SearchView): void {
    const previous = this.chatBrowser
    if (previous === next) return
    if (previous) {
      this.workspace.remove(previous)
      this.workbench.add(previous, 1)
      previous.closeBrowser = undefined
    }
    if (next) {
      this.workbench.remove(next)
      this.workspace.add(next, 0)
      next.closeBrowser = () => this.input(async () => this.focusChat())
    }
    this.chatBrowser = next
    this.explorer.workspace = next === this.explorer
  }

  private syncWorkspace(tab: BufferState | null): void {
    if (this.chatBrowser && (this.focus !== "sidebar" || !this.sidebarOpen || this.chatBrowser !== this.fileView)) this.setChatBrowser()
    const browser = this.chatBrowser
    const home = this.atHome
    const review = this.reviewing && this.focus === "editor" && !!this.main.diff()
    if (!this.main.diff()) this.reviewing = false
    this.workbench.visible = !home
    for (const tab of this.sessions.chats) {
      tab.voiceLabel = this.voice.chat === tab ? this.voice.label : ""
    }
    const shellFocus = this.terminalFromChat && this.terminalFocused()
    if (this.terminalFromChat && !shellFocus) {
      this.terminalFromChat = false
      if (this.panel.active()?.id === "terminal") this.panelOpen = false
    }
    const hasShells = !!this.shellGroup.current() || this.agentsModel.workspaceTab.restoredShells.length > 0
    const strip = (this.focus === "chat" || shellFocus) && hasShells
    const shell = strip && this.agentsModel.shellsVisible && !!this.shellGroup.current()
    this.workspaceTerminal.visible = strip
    this.status.message = this.voice.chat ? { text: this.voice.label, error: false } : this.message ?? (!home && tab?.problem ? { text: tab.problem, error: false } : null)
    this.status.visible = (this.focus !== "chat" && !shell) || !!this.status.message || !!this.remote || this.trust.restricted || this.debug.debugging
    this.workspace.visible = home
    if (!this.workspace.visible) this.panes.releaseTerminals()
    this.workspaceNav.visible = home || review
    this.workspaceHeader.visible = this.projectHeader.visible = this.usageBar.visible = home || review
    const document = this.workspaceMarkdown
    const beside = document.visible && document.besideChat
    this.content.visible = !document.visible || beside
    this.details.visible = !document.visible && home && !browser && this.detailsOpen && this.renderer.width >= 56
    this.projectHeader.detailsOpen = this.details.visible
    if (!this.details.visible) this.detailsFocused = false
    if (!(home || review) || this.picker.open) this.usageDetails.visible = false
    this.chatTabs.visible = home && this.renderer.height >= 16
    if (this.chatTabs.visible) this.chatTabs.sync(this.sessions.chats, this.agentsModel, this.layout.others)
    this.agentsView.model = this.agentsModel
    const appearance = this.appearance
    setWorkspaceFont(appearance)
    if (!home && !review) return
    const project = this.project?.name ?? basename(this.root)
    this.projectHeader.project = project
    this.projectHeader.projectIcon = this.project?.icon ?? ""
    this.projectHeader.iconColor = this.project ? projectColor(this.root, this.project.iconColor) : undefined
    this.git.accent = this.explorer.accent = this.workspaceMarkdown.accent = appearance.accent
    this.usageDetails.accent = appearance.accent
    this.usageBar.appearance = this.details.appearance = this.chatTabs.appearance = appearance
    this.projectHeader.appearance = this.workspaceNav.appearance = appearance
    const detailWidth = this.detailWidth
    const docked = appearance.toolbar === "dock"
    const parent = docked ? this.dockArea : this.navigation
    if (this.workspaceNav.parent !== parent) {
      this.workspaceNav.parent?.remove(this.workspaceNav)
      parent.add(this.workspaceNav, docked ? undefined : 0)
    }
    const navWidth = this.renderer.width - (docked ? detailWidth : 0)
    this.workspaceNav.layoutFor(navWidth, this.renderer.height - (this.status.visible ? 1 : 0))
    const left = this.workspaceNav.visible ? this.workspaceNav.columns : 0
    const docArea = this.renderer.width - left
    const docHeight = this.renderer.height - this.workspaceNav.dockRows - (this.status.visible ? 1 : 0)
    const stacked = beside && docArea < 80 && docHeight >= 22
    const right = beside && !stacked ? Math.floor(docArea / 2) : 0
    const bottom = stacked ? Math.floor(docHeight / 2) : 0
    this.content.marginRight = right
    this.content.marginBottom = bottom
    if (document.visible) {
      document.zIndex = beside ? 12 : 19
      document.place(right ? this.renderer.width - right : left, bottom ? docHeight - bottom : 0, right || docArea, bottom || docHeight)
    }
    this.usageBar.branch = this.scmModel.status?.repo?.branch ?? ""
    const release = this.options.updates?.release
    this.usageBar.update = release ? releaseLabels(release) : []
    this.workspaceNav.page = review ? "review" : this.focus === "git" ? "git"
      : docked && browser === this.explorer ? "tree" : "chat"
    this.workspaceNav.count = badgeCount(this.scmModel.status)
    this.projectHeader.running = !!this.sessions.running
    if (!this.details.visible || !appearance.showMachines) {
      if (this.details.machines.length) this.details.machines = []
    } else if (!this.details.machines.length) {
      this.details.machines = this.remoteModel.machines()
      this.run(() => this.refreshRemote())
    }
    if (this.details.visible) {
      this.details.width = detailWidth
      this.details.sync(this.recentProjects, this.root, this.sessions.chats, this.agentsModel, this.layout.others)
    }
    const available = this.renderer.width - this.workspaceNav.columns - detailWidth - right
    // Give tabs their own row only when the project and controls would compete for space.
    const height = this.renderer.height < 19 ? 1 : appearance.headerHeight
    const sidebarProject = this.details.visible && appearance.groupChatsByProject
    const inline = this.chatTabs.visible && available >= (sidebarProject ? 48 : 72)
    const projectWidth = !inline ? available : sidebarProject ? 5 : Math.min(34, Math.max(22, Bun.stringWidth(project) + 15))
    this.workspaceHeader.flexDirection = inline ? "row" : "column"
    const headerHeight = height + (this.chatTabs.visible && !inline ? 1 : 0)
    this.workspaceHeader.height = headerHeight
    this.projectHeader.height = height
    this.projectHeader.width = Math.max(1, projectWidth)
    this.chatTabs.height = inline ? height : 1
    this.chatTabs.width = Math.max(1, inline ? available - projectWidth : available)
    this.usageBar.height = this.footerRows()
    this.git.visible = this.focus === "git"
    this.git.hasFocus = this.git.visible && !this.picker.open
    const gitWidth = available >= 88 ? Math.min(38, Math.floor(available * 0.30)) : available
    this.git.width = gitWidth
    const besideBrowser = !!browser && available >= 76
    const browserWidth = besideBrowser ? Math.max(28, Math.min(42, Math.floor(available / 3))) : available
    if (browser) browser.width = Math.max(1, browserWidth)
    this.panes.visible = this.focus === "chat" || shellFocus || (this.git.visible && available >= 88) || besideBrowser
    if (!this.panes.visible) this.panes.releaseTerminals()
    if (this.panes.visible) {
      const typing = !document.ownsInput && this.focus === "chat" && (!this.composerOverlay.visible || !!this.slashChat) && !this.picker.open && !this.usageDetails.visible && !this.detailsFocused
      const context = tab && this.settingsModel.state?.effective["agents.includeActiveFile"] !== false ? basename(tab.path) : ""
      const tree = this.git.visible ? { tab: this.agentsModel.layoutId } : this.layout.tree
      const rows = docHeight - headerHeight - this.footerRows() - bottom
      const shellRows = shell ? Math.min(Math.max(2, Math.floor(rows * 0.42)), Math.max(2, rows - 7)) : strip ? 1 : 0
      if (strip) this.workspaceTerminal.height = shellRows
      const sideWidth = this.git.visible ? gitWidth : besideBrowser ? browserWidth : 0
      this.panes.sync(tree, Math.max(1, available - sideWidth), Math.max(1, rows - shellRows), appearance, typing, context)
    }
  }

  /** Copies state into the views and asks for a new frame. */
  private sync(): void {
    if (this.destroyed) return
    if (!this.editorGroup && !this.atHome && !(this.reviewing && this.focus === "editor" && this.main.diff())) {
      this.focus = "chat"
    }
    // The picker closed without an answer, for example by a click elsewhere.
    if (!this.picker.open) this.dropAsking()
    this.agentsModel.files.syncReferences(this.agentsModel.input)
    if (this.slashChat && this.composerSource !== "chat") {
      this.slashChat = undefined
      this.referenceSearch = undefined
    }
    if (this.slashChat && (this.slashChat !== this.agentsModel || this.focus !== "chat" || this.picker.open || this.settingsBackdrop.visible)) this.closeComposerMenu()
    if (this.composerOverlay.visible && (this.picker.open || this.workspaceSettings.visible || this.settingsView.visible)) this.closeComposerMenu()
    this.chatHistory?.track(this.sessions)
    this.layout.track(this.detailsOpen, this.focus === "git" || this.focus === "chat" ? this.focus : undefined)
    if (this.syncOverlay()) return this.renderer.requestRender()
    const tab = this.activeTab() ?? null
    this.syncWorkspace(tab)
    const editorTab = this.mainTab() ?? null
    const mainPreview = this.main.preview()
    const groupFocused = (group: GroupName) => this.focus === "editor" && !this.picker.open && this.activeGroup === group
    this.editor.state = editorTab
    const comparison = this.main.diff()
    this.diffView.show(comparison, this.settingsModel.state?.effective ?? {})
    this.editor.visible = mainPreview === null && !comparison
    this.syncDocument(editorTab)
    this.mainPreview.visible = mainPreview !== null
    this.mainPreview.preview = mainPreview
    this.mainPreview.hasFocus = groupFocused("main")
    this.sideColumn.visible = this.side !== null
    this.sideColumn.borderColor = color(theme.border)
    this.sidePreview.preview = this.side?.preview() ?? null
    this.sidePreview.hasFocus = groupFocused("side")
    const entries = (group: EditorGroup) =>
      group.entries.map((e) => {
        if (e.kind === "diff") return { title: diffTitle(e.tab), dirty: false }
        if (e.kind === "preview") return { title: e.preview.title(), dirty: false }
        const t = this.buffer(e.bufferId)
        return { title: t ? basename(t.path) : "", dirty: t?.dirty ?? false }
      })
    this.sideTabBar.tabs = this.side ? entries(this.side) : []
    this.sideTabBar.activeIndex = this.side?.active ?? -1
    this.sideTabBar.groupFocused = this.activeGroup === "side"
    this.tabBar.groupFocused = this.activeGroup === "main" || !this.side
    const images = this.mainPreview.imagesEnabled()
    if (images !== this.previewImages) {
      this.previewImages = images
      this.markdown.relayoutAll()
    }
    this.findWidget.visible = this.findModel.open && editorTab !== null && mainPreview === null
    this.findWidget.hasFocus = this.focus === "find" && !this.picker.open
    this.pickerView.visible = this.picker.open
    // Read back, `width` is the last layout's value, so keep the new one here.
    const rail = this.workspaceNav.visible ? this.workspaceNav.columns : 0
    const detailWidth = this.detailWidth
    const dropdown = this.picker.open && this.atHome && this.picker.headerMenu
    const history = this.picker.open && this.atHome && this.picker.historyMenu ? this.panes.anchor("chatHistory") : undefined
    const at = this.picker.open && this.picker.mode === "list" ? this.pickAt : undefined
    const preferred = at ? (this.picker.agentMenu ? 40 : 34) : history ? Math.max(34, Math.min(56, history.width - 5)) : dropdown ? 30 : this.picker.agentMenu ? 52 : PICKER_WIDTH
    const pickerWidth = Math.max(1, Math.min(preferred, this.renderer.width - rail - 4))
    const margin = this.renderer.width >= rail + detailWidth + pickerWidth + 2 ? rail + detailWidth : rail
    const pickerLeft = at ? Math.max(0, Math.min(this.renderer.width - pickerWidth - 1, at.x))
      : history ? Math.max(rail, Math.min(this.renderer.width - pickerWidth - 1, history.x + history.width - pickerWidth - 4))
      : dropdown ? Math.max(rail, this.renderer.width - pickerWidth - 2)
      : margin + Math.max(0, Math.floor((this.renderer.width - margin - pickerWidth) / 2))
    this.pickerView.width = pickerWidth
    this.pickerView.left = pickerLeft
    // Keep the command palette and quick open as compact as they are in the editor.
    const menu = this.atHome && (this.picker.mode === "list" || this.picker.mode === "prompt" || this.picker.mode === "commands")
    const minTop = at ? 1 : menu && this.renderer.height >= 22 ? 1 + this.projectHeader.appearance.headerHeight : 1
    this.pickerView.layoutFor(menu, this.renderer.height, minTop, pickerWidth)
    const pickerRows = this.pickerView.rows()
    // A context menu opens below the pointer, or above it when there is no room.
    const pickerTop = at ? Math.max(1, at.y + 1 + pickerRows < this.renderer.height ? at.y + 1
        : Math.min(at.y - pickerRows, this.renderer.height - pickerRows - 1))
      : history ? Math.max(minTop, Math.min(this.renderer.height - pickerRows - 1,
      history.y - Math.floor(pickerRows / 2))) : minTop
    this.pickerView.top = pickerTop
    this.pickerView.height = pickerRows
    this.usageBar.pickerBottom = this.picker.open ? pickerTop + pickerRows : 0
    this.workspaceNav.pickerBottom = this.workspaceNav.dockRows ? this.usageBar.pickerBottom : 0
    this.chatTabs.pickerBottom = this.picker.open && (pickerTop === 1 || (!!at && pickerTop < this.chatTabs.y + this.chatTabs.height))
      ? pickerTop + pickerRows : 0
    this.findWidget.status = editorTab?.find ?? null
    this.findWidget.height = this.findWidget.rows()
    this.findWidget.width = Math.max(24, Math.min(FIND_WIDTH, this.editor.width - 2))
    const reviewing = this.reviewing && this.focus === "editor" && !!comparison
    this.activity.visible = !reviewing
    this.explorer.visible = !reviewing && this.sidebarOpen && this.sidebarView === "explorer"
    this.explorer.hasFocus = this.focus === "sidebar"
    const built = ["explorer", "search", "scm", "debug", "agents", "remote", "extensions"].includes(this.sidebarView)
    this.debugView.visible = this.sidebarOpen && this.sidebarView === "debug"
    this.debugView.hasFocus = this.focus === "sidebar" && !this.picker.open
    this.extensionsView.visible = this.sidebarOpen && this.sidebarView === "extensions"
    this.extensionsView.hasFocus = this.focus === "sidebar" && !this.picker.open
    this.placeholder.visible = this.sidebarOpen && !built
    this.agentsView.visible = this.sidebarOpen && this.sidebarView === "agents"
    this.agentsView.hasFocus = this.focus === "sidebar" && !this.picker.open
    this.remoteView.visible = this.sidebarOpen && this.sidebarView === "remote"
    this.remoteView.hasFocus = this.focus === "sidebar" && !this.picker.open
    // Read back, `width` is the last layout's value, so keep the new one here.
    const views = [this.explorer, this.placeholder, this.searchView, this.scmView, this.debugView, this.agentsView, this.remoteView, this.extensionsView]
    for (const view of views) {
      if (reviewing) view.visible = false
      if (view !== this.chatBrowser) view.width = this.sidebarWidth
    }
    this.searchView.visible = !reviewing && this.sidebarOpen && this.sidebarView === "search"
    this.searchView.hasFocus = this.focus === "sidebar" && !this.picker.open
    this.scmView.visible = !reviewing && this.sidebarOpen && this.sidebarView === "scm"
    this.scmView.hasFocus = this.focus === "sidebar" && !this.picker.open
    const scm = this.scmModel.status
    if (this.decorated !== scm) {
      this.decorated = scm
      this.explorer.decorations = decorations(scm)
    }
    this.activity.badges = { scm: badgeCount(scm) }
    this.status.branch = !this.atHome && scm?.repo ? branchLabel(scm.repo, this.icons.glyph.scm) : ""
    this.placeholder.title = viewTitle(this.sidebarView)
    this.activity.active = this.sidebarOpen ? this.sidebarView : null
    this.tabBar.tabs = entries(this.main)
    this.tabBar.activeIndex = this.main.active
    this.status.workspace = basename(this.root)
    this.status.remote = !this.remote ? this.icons.glyph.remote
      : this.remoteModel.reconnecting ? t("SSH: {0} (reconnecting)", this.remote.host) : `SSH: ${this.remote.host}`
    this.status.remoteActive = this.remote !== null
    // With nothing flashed, the problem at the cursor shows (VS Code's
    // status bar does this with `problems.showCurrentInStatus`).
    this.status.problems = this.lang.statusProblems()
    this.status.hint = this.lang.statusHint(tab)
    this.status.restricted = this.trust.restricted
    this.status.debugging = this.debug.state.session?.name ?? ""
    this.editor.debug = this.debug.editorDebug(tab)
    this.debugToolbar.state = this.debug.state
    this.debugToolbar.visible = this.debug.debugging
    this.syncExtensions(tab)
    const anchor = this.composerOverlay.visible && this.panes.anchor(this.composerSource)
    const dropdownMenu = this.modelPicker.visible ? this.modelPicker : this.composerMenu
    const popup = this.composerOverlay.visible
      ? dropdownMenu.place(anchor || { x: 0, y: this.renderer.height - 3, width: this.renderer.width }, this.renderer.width, this.renderer.height)
      : this.usageDetails.visible
      ? this.usageDetails.place(this.renderer.width, this.renderer.height, this.workspaceNav.dockRows + this.footerRows() + (this.status.visible ? 1 : 0))
      : this.picker.open ? { left: pickerLeft, top: pickerTop, width: pickerWidth, height: pickerRows } : undefined
    this.details.popup = this.projectHeader.popup = popup
    this.panes.overlays(popup)
    this.status.rightItems = this.chatBrowser === this.explorer
      ? ["Enter  " + t("Open"), "Esc  " + t("Chat")]
      : this.chatBrowser
      ? ["Ctrl+L  " + t("Chat")]
      : this.focus === "git"
      ? [...(this.scmModel.field === "list" ? ["Space  " + (this.scmModel.current()?.group === "staged" ? t("Unstage") : t("Stage")), "Tab  " + t("Commit")] : []), "Esc  " + t("Chat")]
      : !this.atHome && tab
      ? [
          t("Ln {0}, Col {1}", tab.cursorLine, tab.cursorCol),
          ...(tab.cursorCount > 1 ? [t("{0} cursors", tab.cursorCount)] : []),
          languageName(tab.language),
          "UTF-8",
        ]
      : []
    this.panel.visible = this.panelOpen && !this.workspaceTerminal.visible
    this.panel.hasFocus = this.focus === "panel" && !this.picker.open
    this.workspaceTerminal.hasFocus = this.panel.hasFocus && !this.usageDetails.visible && !this.detailsFocused
    if (this.focus === "panel" && !this.panelOpen) this.focus = "editor"
    const editorFocused = groupFocused("main") && mainPreview === null && !comparison
    const gutter = this.editor.gutter()
    const area = { x: this.editor.x + gutter, y: this.editor.y, width: this.editor.textArea().width, height: this.editor.height }
    const primary = tab?.frame.cursors.find((c) => c.primary)
    const cursor = primary ? { x: area.x + primary.col, y: area.y + primary.row } : null
    this.lang.place(tab, cursor, area, editorFocused)
    this.editor.hasFocus = editorFocused && !this.lang.rename.open
    this.renderer.requestRender()
  }
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
