// The conversation and task list share a model with the editor's chat pane.
import { THUMBNAIL_ROWS, type ChatFile } from "./chat-resources"
import type { InlinePicture } from "./chat-artwork"
import { ChatThumbnails, type ChatProject } from "./chat-thumbnails"
import { ChatTypography } from "./chat-typography"
import { TerminalModel } from "./terminal"
import { Renderable, TextAttributes, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import { accountBadge } from "./account-badge"
import { AgentsModel, clean, providerName, type AgentEntry, type AgentsIntent } from "./agents-view"
import type { AgentOptions, AgentSession } from "@vstui/protocol"
import { chatContext, restoreChatContext } from "./chat-context"
import { contextLabel, contextRatio, drawContextRing } from "./context-gauge"
import { glassWelcome } from "./glass-welcome"
import { controller, Pixels } from "./arcade/art"
import { catFrame, catMotions, type CatMotion } from "./pixel-cat"
import { puppyFrame, puppyMotions, type PuppyMotion } from "./pixel-puppy"
import { snowmanFrame, snowmanMotions, type SnowmanMotion } from "./pixel-snowman"
import { ComposerMascot, mascotLayout } from "./mascot-composer"
import { mascotFps, mascotIcon, motionPicker } from "./pixel-mascot"
import { messageIcons, TranscriptSelection } from "./transcript-selection"
import { paintChatMarkdown } from "./chat-markdown"
import type { SavedLayout } from "./saved-layouts"
import { ChatFiles } from "./chat-files"
import type { ChatQuestion } from "./chat-question"
import { ChatQueue } from "./chat-queue"
import type { ChatWorker, WorkerGroup } from "./worker-group"
import type { GuideItem, Onboarding } from "./onboarding"
import { GUIDE_ROWS, guideLayout, paintGuide, type GuideAction, type GuideColors } from "./guide-card"
import { claudeName, effortLabel } from "./model-options"
import { ChatImages } from "./chat-images"
import type { KeyInput } from "./keymap"
import { ChatInput, isChatNewline } from "./line-input"
import { accentColor, defaults } from "./chat-appearance"
import { fill, fit, outline, text, width } from "./draw"
import { builtinProviders, supportsAgentOptions, type AgentProvider } from "./agent-providers"
import { t } from "./l10n"
import type { ModelUsage } from "./model-usage"
import type { ProviderStatus } from "./provider-updates"
import type { Icons } from "./panels"
import { color, currentTheme, theme } from "./theme"
import { usageGlyphs, usageIcon, usageInk, usageLogo, type UsageIcon } from "./usage-icons"
import { drawProjectIcon } from "./project-icons"
import { RoundedEnds } from "./rounded-ends"
import { ComposerGlass, fitGraphicText, font, popupFont, surfaceBox, WorkspaceGraphic } from "./workspace-graphic"
import { settingsIcon } from "./workspace-settings-icons"
import { workspaceSymbol } from "./workspace-symbols"
import { WorkspaceIcon } from "./workspace-icon"
import { dockLayout, paintDock, type DockButton, type DockLayout } from "./workspace-dock"
import { navActions, type NavAction } from "./workspace-layout"
import { snowFps, WinterScene } from "./winter-scene"

const petMarks = {
  cat: mascotIcon(catFrame("wave", 0).sprite),
  puppy: mascotIcon(puppyFrame("wag", 0).sprite),
  snowman: mascotIcon(snowmanFrame("wave", 0).sprite),
}
type Pet = keyof typeof petMarks

/** Agents in one workspace tab share live terminals, never their prompts or turns. */
class WorkspaceTab {
  readonly shells = new TerminalModel()
  restoredShells: string[] = []
  restoredIndex = 0
  shellsVisible = false
  /** The name of a tab that holds several agents or terminal panes. */
  customTitle?: string

  constructor(public selectedId: string) {}

  removeRestoredShell(index: number): string | undefined {
    const [name] = this.restoredShells.splice(index, 1)
    if (index < this.restoredIndex) this.restoredIndex--
    this.restoredIndex = Math.max(0, Math.min(this.restoredIndex, this.restoredShells.length - 1))
    return name
  }
}

export class Chat extends AgentsModel {
  override readonly input = new ChatInput()
  /** A terminal tab keeps only a live process id. A restored slot starts empty. */
  terminal?: { id?: number; owner?: WorkspaceTab }
  tab: WorkspaceTab
  get workspaceTab() { return this.terminal?.owner ?? this.tab }
  get shells() { return this.workspaceTab.shells }
  get shellsVisible() { return this.workspaceTab.shellsVisible }
  set shellsVisible(visible: boolean) { this.workspaceTab.shellsVisible = visible }
  accountId?: string
  accountLabel?: string
  customTitle?: string
  images = new ChatImages()
  files = new ChatFiles()
  readonly queue = new ChatQueue()
  question?: ChatQuestion
  readonly selection = new TranscriptSelection()
  cat?: ComposerMascot<CatMotion>
  puppy?: ComposerMascot<PuppyMotion>
  snowman?: ComposerMascot<SnowmanMotion>
  planning = false
  options: AgentOptions = {}
  fullAccessApproved = false
  voiceLabel = ""

  sessionId: number
  nativeSession?: AgentSession

  constructor(readonly id: number, public providerId: string, readonly layoutId: string = crypto.randomUUID()) {
    super()
    this.sessionId = id
    this.tab = new WorkspaceTab(layoutId)
  }

  get hasDraft(): boolean {
    return this.queue.count > 0 || !!this.voiceLabel || !this.input.empty || this.files.count > 0 || this.images.count > 0
  }

  get modelLabel(): string | undefined {
    const selected = this.options.model
    if (this.providerId !== "claude") return selected
    // A queued request can have a different model from the current draft.
    const reported = this.reportedModel
    const id = reported && reported.requested === selected ? reported.id : selected
    return id && claudeName(id)
  }

  get hasContent(): boolean {
    return this.planning || !!this.customTitle || !!this.entries.length || this.hasDraft
  }

  get attachments(): string[] {
    return [...this.files.names, ...this.images.names]
  }

  defaultPrompt(): string {
    if (this.files.count) return t("Review the attached files.")
    return this.images.count ? t("Describe the attached image.") : ""
  }

  draftPrompt(): string {
    const text = this.input.text
    if (!text.trim()) return this.defaultPrompt()
    return this.input.lineCount > 1 ? text : text.trim()
  }

  describe(prompt: string, files = this.files, images = this.images): string {
    const names = files.plainNames
    if (!names.length) return images.describe(prompt)
    return ("[" + [...names, ...images.names].join(", ") + "]\n" + prompt).trimEnd()
  }

  override key(k: KeyInput): AgentsIntent | null {
    if (isChatNewline(k)) {
      this.input.insert("\n")
      return null
    }
    if (k.name === "return" || k.name === "enter") {
      if (this.question && this.input.empty && !this.queue.editing) return { kind: "answer" }
      const prompt = this.draftPrompt()
      return prompt ? { kind: "send", prompt } : null
    }
    return super.key(k)
  }

  override clear(): void {
    super.clear()
    this.nativeSession = undefined
    this.question = undefined
    this.queue.clear(this)
    this.fullAccessApproved = false
    if (this.options.approval === "full") delete this.options.approval
    this.planning = false
    this.selection.clear()
    this.customTitle = undefined
    this.images.clear()
    this.files.clear()
  }

  title(): string {
    if (this.customTitle) return this.customTitle
    if (this.terminal) return t("Terminal")
    const first = this.entries[0]
    const prompt = first?.kind === "user" ? first.text : this.input.text.trim() || this.attachments.join(", ")
    return fit(clean(prompt.slice(0, 256)).replace(/^\/(parallel|orchestrate|plan)\s+/i, "").replace(/\s+/g, " ").trim(), 80) || t("New Chat")
  }

  sidebarTitle(): string {
    return this.customTitle || this.terminal || this.entries[0]?.kind === "user" ? this.title() : t("New Chat")
  }
}

/** A single agent names its tab. A group of agents and terminal panes is a
 * tab of its own: it has its own name, or its position in the tab bar. */
export function tabTitle(chats: readonly Chat[], chat: Chat): string {
  const tab = chat.workspaceTab
  const members = chats.filter(other => other.workspaceTab === tab)
  if (members.length < 2) return chat.sidebarTitle()
  if (tab.customTitle) return tab.customTitle
  const tabs = chats.filter(other => !other.terminal && other.tab.selectedId === other.layoutId)
  return t("Tab {0}", Math.max(0, tabs.findIndex(other => other.tab === tab)) + 1)
}

export class Conversations {
  readonly cliStatus: Partial<Record<string, ProviderStatus>> = {}
  onboarding?: Onboarding
  readonly catMotion = motionPicker(catMotions)
  readonly puppyMotion = motionPicker(puppyMotions)
  readonly snowmanMotion = motionPicker(snowmanMotions)
  private nextId = 1
  messageOrder = 0
  private custom: string[] = []
  private preferred = "claude"
  private current = new Chat(this.nextId++, this.preferred)
  readonly chats = [this.current]

  get defaultProvider(): string { return this.preferred }
  get active(): Chat { return this.current }
  set active(chat: Chat) {
    this.current = chat
    chat.tab.selectedId = chat.layoutId
  }

  get tabs(): Chat[] {
    return this.chats.filter(chat => !chat.terminal && chat.tab.selectedId === chat.layoutId)
  }

  members(chat: Chat): Chat[] {
    return this.chats.filter(other => other.tab === chat.workspaceTab)
  }

  /** Several agents or terminal panes make the tab the unit, not one agent. */
  grouped(chat: Chat): boolean {
    const tab = chat.workspaceTab
    let count = 0
    for (const other of this.chats) if (other.workspaceTab === tab && ++count > 1) return true
    return false
  }

  tabTitle(chat: Chat): string {
    return tabTitle(this.chats, chat)
  }

  terminalPanes(chat: Chat): Chat[] {
    return this.chats.filter(other => other.terminal?.owner === chat.workspaceTab)
  }

  moveTab(chat: Chat, target: Chat): void {
    if (chat.tab === target.tab) return
    const members = this.chats.filter(other => other.workspaceTab === chat.tab)
    const rest = this.chats.filter(other => other.workspaceTab !== chat.tab)
    const after = this.chats.indexOf(chat) < this.chats.indexOf(target)
    const index = after ? rest.findLastIndex(other => other.workspaceTab === target.tab) + 1
      : rest.findIndex(other => other.workspaceTab === target.tab)
    rest.splice(index, 0, ...members)
    this.chats.splice(0, this.chats.length, ...rest)
  }

  maxConcurrentChats = 1

  busy(chat: Chat): boolean {
    return !!chat.running || this.chats.filter(other => other.running).length >= this.maxConcurrentChats
  }

  get running(): Chat | undefined {
    return this.chats.find((c) => c.running)
  }

  configure(provider: string, custom: string[]): void {
    this.custom = custom
    if (this.preferred !== provider && !this.active.accountId && !this.active.hasContent) {
      this.active.options = {}
      this.active.fullAccessApproved = false
      this.active.providerId = provider
    }
    this.preferred = provider
    for (const chat of this.chats) chat.provider = this.name(chat.providerId, chat.accountLabel)
  }

  providers(): AgentProvider[] {
    return this.custom.length ? [...builtinProviders, "custom"] : [...builtinProviders]
  }

  name(id: string, accountLabel?: string): string {
    const name = providerName(id, this.custom)
    return accountLabel ? name + " · " + accountLabel : name
  }

  private insert(provider: string, tab?: WorkspaceTab, terminal?: Chat["terminal"]): void {
    if (this.chats.length >= 32) {
      const oldest = this.chats.at(-1)!
      if (oldest === this.active || oldest.tab === tab || oldest.tab.restoredShells.length || oldest.running || oldest.question || oldest.hasDraft ||
          oldest.terminal?.id !== undefined || oldest.shells.current() || this.members(oldest).length > 1 || this.terminalPanes(oldest).length) {
        throw new Error(t("Finish the oldest chat before starting another."))
      }
      oldest.pullRequest.stop()
      this.chats.pop()
    }
    const agent = new Chat(this.nextId++, provider)
    if (terminal) agent.terminal = terminal
    else if (tab) agent.tab = tab
    const index = tab ? this.chats.findLastIndex(chat => chat.workspaceTab === tab) + 1 : 0
    this.chats.splice(index, 0, agent)
    this.active = agent
  }

  start(provider = this.active.providerId, account?: { id: string; label: string }, force = false): void {
    if (force || this.active.terminal || this.active.hasContent) this.insert(provider)
    this.assignProvider(provider, account)
  }

  addAgent(provider: string, account?: { id: string; label: string }): void {
    if (this.active.terminal && !this.active.terminal.owner) return
    this.insert(provider, this.active.workspaceTab)
    this.assignProvider(provider, account)
  }

  addTerminalPane(id: number): void {
    const previous = this.active
    const owner = previous.terminal ? previous.terminal.owner : previous.tab
    this.insert(previous.providerId, owner, { id, owner })
  }

  /** Keep the visible conversation. A different CLI or account starts a new
   * session, and its first request carries the recent messages. */
  switchProvider(provider: string, account?: { id: string; label: string }): void {
    const chat = this.active
    if (chat.providerId === provider && chat.accountId === account?.id) return
    if (chat.running && chat.providerId === provider) throw new Error(t("Wait for the agent to finish."))
    if (chat.queue.count) throw new Error(t("Finish or remove queued messages first."))
    // Further model selections must keep the original turn's account.
    if (chat.running) chat.running.previousProfile ??= { providerId: chat.providerId, accountId: chat.accountId }
    chat.question = undefined
    chat.sessionId = this.nextId++
    chat.contextUsage = undefined
    chat.nativeSession = undefined
    restoreChatContext(chat)
    this.assignProvider(provider, account)
  }

  private assignProvider(provider: string, account?: { id: string; label: string }): void {
    if (this.active.providerId !== provider || this.active.accountId !== account?.id) {
      this.active.options = {}
      this.active.fullAccessApproved = false
      this.active.reportedModel = undefined
      this.active.claudeVersion = undefined
    }
    this.active.providerId = provider
    this.active.accountId = account?.id
    this.active.accountLabel = account?.label
    this.active.provider = this.name(provider, account?.label)
  }

  /** The server keys CLI sessions by number. Layout and history use the stable layoutId. */
  continueFromSummary(chat: Chat, text: string): void {
    const summary = { kind: "agent", text, summary: true } as const
    chat.entries.push({ kind: "note", text: t("Conversation Summary") }, summary)
    chat.sessionId = this.nextId++
    chat.selection.clear()
    chat.contextUsage = undefined
    chat.nativeSession = undefined
    chatContext(chat).useSummary(summary)
  }

  /** Reuse live conversations by identity. Never replace an unrelated draft with a saved slot. */
  restore(tabs: Readonly<SavedLayout["tabs"]>, active: string,
    accountFor: (provider: string) => { id: string; label: string } | undefined): void {
    const byId = new Map(this.chats.map(chat => [chat.layoutId, chat]))
    const liveOwners = new Set<WorkspaceTab>()
    for (const chat of this.chats) {
      if (chat.shells.current()) liveOwners.add(chat.tab)
      if (chat.terminal?.id !== undefined && chat.terminal.owner) liveOwners.add(chat.terminal.owner)
    }
    const restored = tabs.map(({ id, provider, terminal, terminalTitle }) => {
      const chat = byId.get(id)
      byId.delete(id)
      if (chat && (chat.terminal || liveOwners.has(chat.tab) || chat.providerId === provider || chat.hasContent || chat.running)) return chat
      const agent = this.providers().some(id => id === provider) ? provider : this.preferred
      const blank = new Chat(this.nextId++, agent, id)
      if (terminal) {
        blank.terminal = {}
        blank.customTitle = terminalTitle
      }
      const account = accountFor(agent)
      blank.accountId = account?.id
      blank.accountLabel = account?.label
      blank.provider = this.name(agent, account?.label)
      return blank
    })
    for (const chat of byId.values()) {
      if (chat.running || chat.hasContent || chat.terminal?.id !== undefined || liveOwners.has(chat.tab)) restored.push(chat)
    }
    if (restored.length > 32) throw new Error(t("Too many open chats to restore this layout."))
    const selected = restored.find(chat => chat.layoutId === active)
    if (!selected) throw new Error("Missing active tab in saved layout")
    // A restored layout can regroup offline agents. A live terminal stays
    // with its existing owners even when a different named layout is loaded.
    const groups = new Map<string, WorkspaceTab>()
    for (const chat of restored) {
      if (liveOwners.has(chat.tab)) continue
      const slot = tabs.find(tab => tab.id === chat.layoutId)
      if (!slot) continue
      const id = slot.selectedAgent ?? slot.id
      let group = groups.get(id)
      if (!group) {
        group = new WorkspaceTab(id)
        group.customTitle = tabs.find(tab => tab.id === id)?.tabTitle
        groups.set(id, group)
      }
      chat.tab = group
    }
    for (const chat of restored) {
      if (chat.terminal && chat.terminal.id === undefined) {
        const owner = tabs.find(tab => tab.id === chat.layoutId)?.terminalOwner
        if (owner) chat.terminal.owner = restored.find(other => other.layoutId === owner && !other.terminal)?.tab
        else delete chat.terminal.owner
      }
      if (!restored.some(other => other.tab === chat.tab && other.layoutId === chat.tab.selectedId)) {
        chat.tab.selectedId = chat.layoutId
      }
    }
    for (const chat of this.chats) if (!restored.includes(chat)) chat.pullRequest.stop()
    this.chats.splice(0, this.chats.length, ...restored)
    this.active = selected
  }

  close(chat: Chat): boolean {
    const index = this.chats.indexOf(chat)
    if (index < 0 || chat.running) return false
    chat.pullRequest.stop()
    if (this.chats.length === 1) {
      const blank = new Chat(this.nextId++, chat.providerId)
      blank.accountId = chat.accountId
      blank.accountLabel = chat.accountLabel
      blank.provider = this.name(chat.providerId, chat.accountLabel)
      this.chats[0] = this.active = blank
    } else {
      this.chats.splice(index, 1)
      const sibling = this.chats.find(other => other.tab === chat.tab)
      if (sibling && chat.tab.selectedId === chat.layoutId) chat.tab.selectedId = sibling.layoutId
      if (this.active === chat) {
        const neighbor = sibling ?? this.chats[Math.min(index, this.chats.length - 1)]!
        this.active = this.chats.find(other => other.layoutId === neighbor.tab.selectedId) ?? neighbor
      }
    }
    return true
  }

  cycle(step: number): void {
    if (!Number.isInteger(step)) return
    const n = this.chats.length
    const index = this.chats.indexOf(this.active)
    this.active = this.chats[(index + step % n + n) % n]!
  }
}

type ClickAction = { openFile: ChatFile } | { openSvg: string } | { openPicture: InlinePicture } | { answer: number; question: ChatQuestion }

export type WorkspaceAction =
  | ClickAction
  | "games" | "details" | "addProject" | { projectPath: string; chatId?: string; toggle?: boolean; newChat?: true }
  | "projects" | "accounts" | "themeColors" | "themePresets" | "agentTheme" | "agentIcon" | "themeJson" | "computerUse" | "refreshUsage"
  | "updateNow"
  | "layouts" | "paneTerminal" | "terminal" | "addAgent" | "split" | "splitMenu" | "closeChat" | "nextChat" | "previousChat" | "tabs" | "unsplit"
  | "settings" | "dock" | "quit" | "theme" | "menu" | "commands" | "chat" | "git" | "new" | "chats" | "provider" | "files" | "tree" | "search"
  | { message: "copy" | "add"; entry: AgentEntry }
  | { copySelection: string }
  | { copyImage: InlinePicture }
  | { chat: Chat; group: WorkerGroup; worker?: ChatWorker; fold?: true }
  | "plan" | "parallel" | "orchestrate"
  | "deleteChatLine" | "clearChat" | "compactChat" | "copyReply" | "renameChat" | "renameShell" | { renameChat: Chat }
  | "modelOptions" | "approval" | "chatContext" | "host" | "voice" | "inputSource"
  | "messageQueue" | "chatHistory" | "answerQuestion"
  | "welcome" | GuideAction
  | "machines" | "newMachine" | { machine: string | null }
  | "markdown" | "images" | "send" | "stop" | "tools" | Chat | { usageProvider: string }
  | { contextMenu: "tab" | "pane"; chat: Chat; x: number; y: number }
  | { openTab: Chat } | { closePane: Chat }
type Hit = { x: number; y: number; cells: number; action: WorkspaceAction }
type SelectionDrag = (x: number, y: number, finish: boolean) => void

function onRelease(action?: WorkspaceAction): action is ClickAction {
  return typeof action === "object" && ("openFile" in action || "openSvg" in action || "openPicture" in action || "answer" in action)
}

function sameTarget(a: ClickAction, b: ClickAction): boolean {
  if ("answer" in a) return "answer" in b && a.question === b.question && a.answer === b.answer
  if ("openFile" in a) return "openFile" in b && a.openFile.path === b.openFile.path
    && a.openFile.external === b.openFile.external && a.openFile.line === b.openFile.line
  if ("openSvg" in a) return "openSvg" in b && a.openSvg === b.openSvg
  return "openPicture" in b && a.openPicture === b.openPicture
}

export class WorkspaceSurface extends Renderable {
  appearance = defaults
  protected get accent(): string { return accentColor(this.appearance.accent) }
  // Terminal images can cover a picker even when it has a higher z-index.
  pickerBottom = 0
  popup?: { left: number; top: number; width: number; height: number }

  protected unobstructed(x: number, y: number, w: number, h: number): boolean {
    if (y < this.pickerBottom) return false
    const p = this.popup
    return !p || x + w <= p.left || y + h <= p.top || x >= p.left + p.width || y >= p.top + p.height
  }

  protected hits: Hit[] = []
  protected startSelection?: (x: number, y: number) => SelectionDrag
  /** The menu a right click opens over a target, if this surface has one. */
  protected secondary?: (target: WorkspaceAction | undefined, x: number, y: number) => WorkspaceAction | undefined
  protected hover: { x: number; y: number } | null = null

  constructor(ctx: RenderContext, options: { flexGrow?: number; flexShrink?: number; height?: number; width?: number }, action: (a: WorkspaceAction) => void) {
    super(ctx, { ...options, visible: false })
    const hit = (x: number, y: number) => this.hits.find((h) => h.y === y && x >= h.x && x < h.x + h.cells)
    let pressed: { x: number; y: number; action: ClickAction } | undefined
    let dragSelection: SelectionDrag | undefined
    this.onMouseDrag = (e) => {
      if (pressed && pressed.x === e.x && pressed.y === e.y) return
      pressed = undefined
      dragSelection?.(e.x, e.y, false)
    }
    this.onMouseDragEnd = (e) => {
      if (!pressed) dragSelection?.(e.x, e.y, true)
    }
    this.onMouseUp = (e) => {
      dragSelection = undefined
      const click = pressed
      pressed = undefined
      if (!click || e.button !== 0 || click.y !== e.y) return
      // A wide character spans two cells. Check the target again in case
      // the reply streamed or scrolled between press and release.
      const released = hit(e.x, e.y)?.action
      if (onRelease(released) && sameTarget(click.action, released)) action(released)
    }
    this.onMouseDown = (e) => {
      pressed = undefined
      dragSelection = undefined
      const target = hit(e.x, e.y)
      if (e.button === 0 && onRelease(target?.action)) {
        pressed = { x: e.x, y: e.y, action: target.action }
        if (!("answer" in target.action)) dragSelection = this.startSelection?.(e.x, e.y)
        return
      }
      if (e.button === 0 && (!target || target.action === "chat")) dragSelection = this.startSelection?.(e.x, e.y)
      if (target && e.button === 0) action(target.action)
      const menu = e.button === 2 ? this.secondary?.(target?.action, e.x, e.y) : undefined
      if (menu) {
        e.stopPropagation()
        action(menu)
        return
      }
      if (e.button === 2 && (target?.action instanceof Chat || target?.action === "terminal")) {
        e.stopPropagation()
        action(target.action === "terminal" ? "renameShell" : { renameChat: target.action })
      }
    }
    let pointing = false
    const point = (overLink: boolean) => {
      if (pointing === overLink) return
      pointing = overLink
      this._ctx.setMousePointer(pointing ? "pointer" : "auto")
    }
    this.onMouseMove = (e) => {
      if (this.hover?.x === e.x && this.hover.y === e.y) return
      this.hover = { x: e.x, y: e.y }
      const target = hit(e.x, e.y)?.action
      point(onRelease(target) || target === "games" || target === "answerQuestion" || target === "chatHistory" || target === "messageQueue" ||
        (typeof target === "string" && target.startsWith("guide")) || (typeof target === "object" && "guideStep" in target))
      this.requestRender()
    }
    this.onMouseOut = () => {
      point(false)
      this.hover = null
      this.requestRender()
    }
  }

  protected button(x: number, y: number, cells: number, action: WorkspaceAction, rows = 1): boolean {
    for (let i = 0; i < rows; i++) this.hits.push({ x, y: y + i, cells, action })
    return this.hovered(x, y, cells, rows)
  }

  protected hovered(x: number, y: number, cells: number, rows: number): boolean {
    const p = this.hover
    return !!p && p.x >= x && p.x < x + cells && p.y >= y && p.y < y + rows
  }
}

export class WorkspaceNav extends WorkspaceSurface {
  private readonly buttons = new Map<NavAction, WorkspaceIcon>()
  private readonly gear: WorkspaceGraphic
  private readonly dockGraphic: WorkspaceGraphic
  private dock?: DockLayout
  get dockRows(): number { return this.visible ? this.dock?.rows ?? 0 : 0 }
  page: "chat" | "git" | "review" | "tree" = "chat"
  host?: string
  count = 0
  hint = ""
  columns = defaults.iconSize * 2 + 4
  private iconSize = defaults.iconSize

  constructor(ctx: RenderContext, readonly icons: Icons, action: (a: WorkspaceAction) => void) {
    super(ctx, { flexShrink: 0 }, action)
    this.width = this.columns
    for (const name of navActions) this.buttons.set(name, new WorkspaceIcon(ctx, this, name, icons.images))
    this.gear = new WorkspaceGraphic(ctx, this, icons.images)
    this.dockGraphic = new WorkspaceGraphic(ctx, this, icons.images)
  }

  layoutFor(width: number, height: number): void {
    const wasDocked = !!this.dock
    this.dock = this.appearance.toolbar === "dock" ? dockLayout(width, height, this.appearance) : undefined
    const size = this.dock?.size ?? this.size(width, height)
    const fixed = size === 1 ? 5 : size * 2 + (width < 64 ? 2 : 4)
    this.columns = this.dock ? 0 : Math.min(this.appearance.sidebarWidth ?? fixed, Math.max(5, width - 24))
    this.iconSize = this.dock?.size ?? Math.min(size, Math.floor(this.columns / 2))
    this.width = this.dock ? width : this.columns
    if (this.dock) this.height = this.dock.rows
    else if (wasDocked) this.height = "auto"
    for (const [action, icon] of this.buttons) {
      icon.resize(Math.max(2, this.iconSize))
      const style = this.appearance.iconStyles?.[action] ?? this.appearance.iconStyle
      icon.style(style === "cat" || style === "folded" || style === "duo" || style === "solid" ? style : "line")
    }
  }

  private size(width: number, height: number): number {
    if (width < 40 || height < 15) return 1
    const capacity = (height - 1) / navActions.length
    return Math.min(this.appearance.iconSize, Math.floor(capacity))
  }

  protected override destroySelf(): void {
    this.gear.dispose()
    this.dockGraphic.dispose()
    for (const icon of this.buttons.values()) icon.dispose()
    super.destroySelf()
  }

  /** Leave one cell for the menu, even when there isn't room for all the other actions. */
  private visibleActions(capacity: number): readonly NavAction[] {
    const order = this.appearance.iconOrder
    if (capacity >= order.length) return order
    const visible = order.filter(name => name !== "menu").slice(0, Math.max(0, capacity - 1))
    for (const [name, icon] of this.buttons) if (name !== "menu" && !visible.includes(name)) icon.hide()
    return [...visible, "menu"]
  }

  private drawDock(buf: OptimizedBuffer, dock: DockLayout, names: Record<DockButton["action"], string>, glyphs: Record<DockButton["action"], string>): void {
    const p = currentTheme().workspace
    const outside = p["chat.background"] ?? theme.bg
    const background = p["sidebar.background"] ?? theme.panel
    const x = this.x + dock.left
    const y = this.y + Math.floor((this.height - dock.size) / 2)
    const buttons: DockButton[] = []
    this.gear.hide()
    fill(buf, this.x, this.y, this.width, this.height, color(outside))
    fill(buf, x, y, dock.cols, dock.size, color(background))
    if (dock.rows >= 3 && dock.cols > 2) {
      text(buf, x, this.y, "▗" + "▄".repeat(dock.cols - 2) + "▖", dock.cols, color(background), color(outside))
      text(buf, x, this.y + dock.rows - 1, "▝" + "▀".repeat(dock.cols - 2) + "▘", dock.cols, color(background), color(outside))
    }
    const order: DockButton["action"][] = [...this.visibleActions(dock.cols)]
    if (dock.cols > order.length) order.splice(order.length - 1, 0, "tree")
    if (dock.cols > order.length) order.splice(order.length - 1, 0, "settings")
    let left = dock.pad
    for (const [index, action] of order.entries()) {
      if (index === order.length - 2 && dock.divider) {
        text(buf, x + left, y + Math.floor(dock.size / 2), "│", 1, color(p.border ?? theme.border), color(background))
        left += dock.divider
      }
      const icon = action === "settings" || action === "tree" ? undefined : this.buttons.get(action)
      if (left + dock.step > dock.cols) {
        icon?.hide()
        continue
      }
      const active = this.page === action || (this.page === "review" && action === "git")
      const hover = this.button(x + left, this.y, dock.step, active && action === "tree" ? "chat" : action, dock.rows)
      if (hover) this.hint = names[action]
      const badge = action === "git" && this.appearance.showBadge ? Math.min(99, this.count) : 0
      const ink = active ? p["sidebar.activeIcon"] ?? this.accent
        : hover ? p["sidebar.hoverIcon"] ?? theme.bright : p["sidebar.icon"] ?? theme.fg
      const surface = active ? p["chat.userBackground"] ?? theme.treeSelected
        : hover ? p["sidebar.hoverBackground"] ?? theme.treeSelected : background
      buttons.push({ action, left, icon, active, hover, ink, badge })
      const center = x + left + Math.floor(dock.step / 2)
      if (active || hover) fill(buf, x + left, y, dock.step, dock.size, color(surface))
      if (icon && dock.size > 1) icon.draw(buf, center - dock.size, y, ink, surface, true)
      else {
        icon?.hide()
        const glyph = glyphs[action]
        const start = Math.max(x + left, center - Math.floor(width(glyph) / 2))
        text(buf, start, y + Math.floor(dock.size / 2), glyph, dock.step, color(ink), color(surface), true)
      }
      if (badge && dock.step >= 5) {
        text(buf, x + left + dock.step - 2, y, String(badge), 2, color(p["sidebar.badge"] ?? this.accent), color(surface), true)
      }
      if (active && dock.rows >= 3) text(buf, center, this.y + dock.rows - 1, "●", 1, color(ink), color(outside))
      else if (active && dock.step > 2) text(buf, x + left, y, "●", 1, color(ink), color(surface))
      left += dock.step
    }
    if (this.y >= this.pickerBottom && dock.size > 1 && this.dockGraphic.supported) {
      paintDock(this.dockGraphic, x, this.y, dock, buttons, this.appearance)
    } else this.dockGraphic.hide()
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    this.hits = []
    this.hint = ""
    const palette = currentTheme().workspace
    const background = palette["sidebar.background"] ?? theme.panel
    const host = this.host ? t("Remote-SSH") + " · " + clean(this.host) : t("Host") + " · " + t("Remote-SSH")
    const names = { new: t("New Chat"), chats: t("Chats"), chat: t("Chat"), git: "Git", host, menu: t("Menu") + (this.page === "chat" ? " · Tab" : "") }
    const glyphs = { new: "+", chats: "◷", chat: this.icons.glyph.agents, git: this.icons.glyph.scm, host: "▣", menu: "•••" }
    if (this.dock) return this.drawDock(buf, this.dock,
      { ...names, tree: t("Explorer"), settings: t("Settings") + " · Ctrl+," },
      { ...glyphs, tree: this.icons.glyph.explorer, settings: "⚙" })
    this.dockGraphic.hide()
    const size = this.iconSize
    const slots = navActions.length
    const step = Math.min(size + this.appearance.iconGap, Math.max(1, Math.floor(this.height / slots)))
    const free = Math.max(0, this.height - step * slots)
    const settingsHeight = Math.min(3, free)
    const extra = free - settingsHeight
    const offset = this.appearance.toolbar === "bottom" ? extra : this.appearance.toolbar === "center" ? Math.floor(extra / 2) : Math.min(1, extra)
    let y = this.y + offset
    const end = this.y + this.height
    fill(buf, this.x, this.y, this.width, this.height, color(background))
    // Keep the user's last action pinned. Short windows still offer Settings via Tab.
    if (settingsHeight) {
      const row = end - step - settingsHeight
      const over = this.button(this.x, row, this.width, "settings", settingsHeight)
      const surface = over ? palette["sidebar.hoverBackground"] ?? theme.treeSelected : background
      const ink = over ? this.accent : palette["sidebar.icon"] ?? theme.fg
      if (over) {
        this.hint = t("Settings") + " · Ctrl+,"
        fill(buf, this.x, row, this.width, settingsHeight, color(surface))
      }
      const x = this.x + Math.floor(this.width / 2)
      const graphic = size > 1 && settingsHeight >= 2 && row >= this.pickerBottom
        ? this.gear.draw(x - 2, row, 4, 2, ink + surface, (ctx, w, h) => {
            ctx.fillStyle = surface
            ctx.fillRect(0, 0, w, h)
            settingsIcon(ctx, "gear", w / 2, h / 2, ink)
          })
        : this.gear.hide()
      if (!graphic) text(buf, this.x + Math.floor((this.width - 1) / 2), row + Math.floor(settingsHeight / 2), "⚙", 1, color(ink), color(surface))
    } else this.gear.hide()
    const order = this.visibleActions(this.height)
    for (const action of order) {
      const icon = this.buttons.get(action)!
      if (action === order.at(-1)) y = end - step
      if (y < this.y || y + step > this.y + this.height) {
        icon.hide()
        continue
      }
      const hovered = this.button(this.x, y, this.width, action, step)
      if (hovered) this.hint = names[action]
      const active = this.page === action || (this.page === "review" && action === "git")
      const ink = active ? palette["sidebar.activeIcon"] ?? this.accent
        : hovered ? palette["sidebar.hoverIcon"] ?? theme.bright : palette["sidebar.icon"] ?? theme.fg
      const surface = hovered ? palette["sidebar.hoverBackground"] ?? theme.treeSelected
        : active ? palette["chat.userBackground"] ?? theme.treeSelected : background
      const center = this.x + Math.floor(this.width / 2)
      const top = y + Math.floor((step - size) / 2)
      const badge = action === "git" && this.appearance.showBadge && this.count > 0 && this.width >= size * 2 + 4
      if (active || hovered) {
        const pad = this.width >= size * 2 + 4 ? 1 : 0
        fill(buf, this.x + pad, top, this.width - pad * 2, size, color(surface))
        if (active && pad) {
          for (let i = 0; i < size; i++) text(buf, this.x, top + i, "▎", 1, color(ink), color(background))
        }
      }
      if (size > 1) {
        icon.draw(buf, center - size, top, ink, surface, top < this.pickerBottom)
        if (badge) {
          text(buf, center + size, top, String(Math.min(99, this.count)), 2, color(palette["sidebar.badge"] ?? this.accent), color(surface), true)
        }
      } else {
        icon.hide()
        const glyph = glyphs[action]
        text(buf, center - Math.floor(width(glyph) / 2), top, glyph, this.width, color(ink), color(surface), active || hovered)
      }
      y += step
    }
  }
}

export class ProjectHeader extends WorkspaceSurface {
  project = ""
  projectIcon = ""
  iconColor?: string
  private readonly projectLabel: WorkspaceGraphic
  private readonly projectMark: WorkspaceGraphic
  projectsEnabled = true
  detailsOpen = false
  running = false
  private readonly toggleIcon: WorkspaceGraphic

  constructor(ctx: RenderContext, private nav: WorkspaceNav, action: (a: WorkspaceAction) => void) {
    super(ctx, { height: 3, flexShrink: 0 }, action)
    this.toggleIcon = new WorkspaceGraphic(ctx, this, nav.icons.images)
    this.projectLabel = new WorkspaceGraphic(ctx, this, nav.icons.images)
    this.projectMark = new WorkspaceGraphic(ctx, this, nav.icons.images)
  }

  protected override destroySelf(): void {
    this.toggleIcon.dispose()
    this.projectLabel.dispose()
    this.projectMark.dispose()
    super.destroySelf()
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    this.hits = []
    const palette = currentTheme().workspace
    const bg = color(palette["header.background"] ?? theme.bg)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const y = this.y + Math.floor(this.height / 2)
    const end = this.x + this.width - 2
    const toggle = this.button(this.x + 1, this.y, 3, "details", this.height)
    const toggleInk = toggle || this.detailsOpen ? this.accent : palette["header.branch"] ?? theme.dim
    const graphic = this.height >= 2 && this.unobstructed(this.x + 1, this.y, 3, this.height)
      ? this.toggleIcon.draw(this.x + 1, this.y, 3, this.height, toggleInk, (ctx, w, h) => {
          workspaceSymbol(ctx, "details", w / 2, h / 2, toggleInk)
        }, palette["header.background"] ?? theme.bg)
      : this.toggleIcon.hide()
    if (!graphic) text(buf, this.x + 2, y, this.detailsOpen ? "◧" : "▤", 1, color(toggleInk), bg)
    let at = this.x + 5
    const room = end - at - (this.running ? 3 : 0)
    const icon = this.projectIcon && fit(clean(this.projectIcon).replace(/\n/g, "").trim(), 4)
    const tint = this.iconColor
    const mark = tint && room >= 8 && this.appearance.showProject && this.projectsEnabled && this.height >= 2 && this.unobstructed(at, this.y, 4, this.height)
      ? this.projectMark.draw(at, this.y, 4, this.height, tint + icon, (ctx, w, h) => {
          drawProjectIcon(ctx, icon, tint, w / 2, h / 2, 30)
        }, palette["header.background"] ?? theme.bg)
      : this.projectMark.hide()
    const glyph = tint && room >= 8 ? icon || "◇" : icon
    const name = mark ? "     " + this.project : glyph ? glyph + " " + this.project : this.project
    const marker = room >= 6 && name ? " ▾" : ""
    const label = this.appearance.showProject ? fit(name, Math.min(32, room - width(marker))) + marker : ""
    const hover = !!label && this.button(at, this.y, width(label), this.projectsEnabled ? "projects" : "files", this.height)
    const hint = toggle ? (this.detailsOpen ? t("Hide Sidebar") : t("Show Sidebar"))
      : hover ? (this.projectsEnabled ? t("Projects") : t("Files")) : this.nav.hint
    if (hint && width(label) + width(hint) + 3 > room) {
      this.projectMark.hide()
      this.projectLabel.hide()
      text(buf, at, y, hint, end - at, color(this.accent), bg)
      return
    }
    if (tint && glyph && label && !mark) text(buf, at, y, glyph, room, color(tint), bg)
    const offset = tint && glyph && label && !mark ? width(glyph) : 0
    const caption = mark ? label.slice(5) : offset ? label.slice(glyph.length) : label
    const left = at + (mark ? 5 : offset)
    const cols = Math.min(end - left, width(caption) + 2)
    const ink = hover ? this.accent : palette["header.foreground"] ?? theme.bright
    const painted = caption && cols > 0 && this.unobstructed(left, this.y, cols, this.height)
      ? this.projectLabel.draw(left, this.y, cols, this.height, caption + ink, (ctx, w, h) => {
          ctx.font = popupFont(this.height > 1 ? "label" : "detail", true)
          ctx.fillStyle = ink
          ctx.fillText(fitGraphicText(ctx, caption, w), 0, h / 2)
        }, palette["header.background"] ?? theme.bg)
      : this.projectLabel.hide()
    at = left + (painted ? cols : text(buf, left, y, caption, end - left, color(ink), bg, true))
    if (this.running) at += text(buf, at, y, "  ●", end - at, color(palette["header.running"] ?? theme.ok), bg)
    if (hint) {
      if (label || this.running) at += 3
      text(buf, at, y, hint, end - at, color(theme.dim), bg)
    }
  }
}

function usageLabel({ name, percent }: ModelUsage, kind?: UsageIcon) {
  const title = fit(clean(name).replace(/\s+/g, " ").trim(), 32)
  const symbol = kind ? "" : fit(title, 10)
  const value = percent !== null && Number.isFinite(percent) && percent >= 0 && percent <= 100 ? Math.round(percent) + "%" : "—"
  return { title, symbol, kind, value, action: { usageProvider: name }, cells: (kind ? 2 : width(symbol)) + width(value) + 3 }
}

/** The branch yields space to complete provider indicators, the refresh action and a new vstui. */
export class UsageBar extends WorkspaceSurface {
  /** What to say about a newer vstui, the longest text first. A click installs it. */
  update: readonly string[] = []
  branch = ""
  refreshing = false
  usageEnabled = true
  private readonly refreshIcon: WorkspaceGraphic
  private readonly branchIcon: WorkspaceGraphic
  private readonly badges = new Map<UsageIcon, WorkspaceIcon>()
  private providers: readonly ModelUsage[] = []
  private labels: ReturnType<typeof usageLabel>[] = []

  get usage(): readonly ModelUsage[] {
    return this.providers
  }

  set usage(items: readonly ModelUsage[]) {
    if (this.providers === items) return
    this.providers = items
    const used = new Set<UsageIcon>()
    this.labels = items.map(item => {
      const kind = usageIcon(item.name)
      if (!kind || used.has(kind)) return usageLabel(item)
      used.add(kind)
      if (!this.badges.has(kind)) this.badges.set(kind, new WorkspaceIcon(this._ctx, this, kind, this.nav.icons.images))
      return usageLabel(item, kind)
    })
    for (const badge of this.badges.values()) badge.hide()
    this.requestRender()
  }

  constructor(ctx: RenderContext, private nav: WorkspaceNav, action: (a: WorkspaceAction) => void) {
    super(ctx, { height: 1, flexShrink: 0 }, action)
    this.refreshIcon = new WorkspaceGraphic(ctx, this, nav.icons.images)
    this.branchIcon = new WorkspaceGraphic(ctx, this, nav.icons.images)
  }

  protected override destroySelf(): void {
    this.refreshIcon.dispose()
    this.branchIcon.dispose()
    for (const badge of this.badges.values()) badge.dispose()
    super.destroySelf()
  }

  private drawSymbol(icon: WorkspaceGraphic, name: "refresh" | "menu" | "git", x: number, ink: string, background: string): boolean {
    return icon.draw(x, this.y, 3, this.height, name + ink, (ctx, w, h) => {
      const scale = Math.min(1, h / 25)
      ctx.translate(w / 2, h / 2)
      ctx.scale(scale, scale)
      workspaceSymbol(ctx, name, 0, 0, ink)
    }, background)
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    this.hits = []
    const palette = currentTheme().workspace
    const background = palette["header.background"] ?? theme.bg
    const bg = color(background)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const y = this.y + Math.floor(this.height / 2)
    const right = this.x + this.width
    const end = right - (this.width >= 10 ? 2 : 0)
    const dim = palette["header.branch"] ?? theme.dim
    const icons = this.height >= 2 || this.nav.dockRows > 0
    let left = end
    let hint = ""
    const visible = new Set<UsageIcon>()
    if (this.usageEnabled && y >= this.pickerBottom && this.width > 0) {
      const fg = palette["header.usage"] ?? palette["header.foreground"] ?? theme.bright
      const refreshCells = this.width >= 3 ? 3 : 1
      const refresh = end - refreshCells
      const hover = this.button(refresh, this.y, refreshCells, "refreshUsage", this.height)
      if (hover) hint = t("Refresh")
      const refreshInk = hover ? this.accent : palette["header.refresh"] ?? dim
      const graphic = icons && refreshCells >= 3
        ? this.drawSymbol(this.refreshIcon, this.refreshing ? "menu" : "refresh", refresh, refreshInk, background)
        : this.refreshIcon.hide()
      if (!graphic) text(buf, refresh + Math.floor(refreshCells / 2), y, this.refreshing ? "…" : "↻", 1, color(refreshInk), bg, true)

      const label = t("Usage")
      const labelCells = width(label) + 2
      const room = refresh - this.x
      const first = this.labels[0]?.cells ?? 0
      const showLabel = room >= labelCells && (first > room || first + labelCells <= room)
      let required = showLabel ? labelCells : 0
      for (const item of this.labels) {
        if (required + item.cells > room) break
        required += item.cells
      }
      left = refresh - required
      let x = left
      if (showLabel) {
        const over = this.button(x, this.y, labelCells - 1, "accounts", this.height)
        x += text(buf, x, y, label, labelCells, color(over ? this.accent : dim), bg) + 2
      }
      for (const { title, kind, symbol, value, action, cells } of this.labels) {
        if (x + cells > refresh) break
        const over = this.button(x, this.y, cells - 1, action, this.height)
        if (over) hint = title
        if (kind) {
          const tint = usageInk(kind, fg, currentTheme().type === "light")
          const ink = over ? this.accent : palette["header.usage"] ?? tint
          this.badges.get(kind)!.draw(buf, x, y, ink, background)
          visible.add(kind)
          x += 3
        } else x += text(buf, x, y, symbol, refresh - x, color(over ? this.accent : fg), bg, true) + 1
        x += text(buf, x, y, value, refresh - x, color(over ? this.accent : fg), bg, true) + 2
      }
    } else this.refreshIcon.hide()
    for (const [kind, badge] of this.badges) if (!visible.has(kind)) badge.hide()

    let start = this.x + 3
    const update = this.update.find(label => width(label) <= left - start - 2)
    if (update) {
      const cells = width(update)
      const over = this.button(start, this.y, cells, "updateNow", this.height)
      text(buf, start, y, update, cells, color(over ? palette["header.foreground"] ?? theme.bright : this.accent), bg, true)
      start += cells + 2
    }
    if (hint && left - (update ? start : this.x) >= width(hint) + 2) {
      left -= width(hint) + 2
      text(buf, left, y, hint, width(hint), color(dim), bg)
    }
    const room = Math.min(32, left - start - 2)
    if (this.branch && this.appearance.showBranch && room >= 6) {
      const icon = icons && this.y >= this.pickerBottom && this.branchIcon.supported
      const label = fit((icon ? "    " : this.nav.icons.glyph.scm + " ") + this.branch, room)
      const hover = this.button(start, this.y, width(label), "git", this.height)
      const ink = hover ? this.accent : dim
      if (icon) this.drawSymbol(this.branchIcon, "git", start, ink, background)
      else this.branchIcon.hide()
      text(buf, start, y, label, room, color(ink), bg)
    } else this.branchIcon.hide()
  }
}

export class ChatWorkspace extends WorkspaceSurface {
  view?: Chat
  hasFocus = false
  context = ""

  private readonly edges: RoundedEnds
  private glass?: ComposerGlass
  private readonly placeholder: WorkspaceGraphic
  private readonly providerLabel: WorkspaceGraphic
  private readonly approval: WorkspaceGraphic
  private readonly controls: WorkspaceGraphic
  private readonly attachment: WorkspaceGraphic
  private readonly headline: WorkspaceGraphic
  private readonly welcomeArt: WorkspaceGraphic
  private animatedMascot?: Chat[Pet]
  private winter?: WinterScene
  private gamepad?: Pixels
  private readonly messageTools: WorkspaceGraphic
  private readonly timeline: WorkspaceGraphic
  private readonly speakerLabels: WorkspaceGraphic[] = []
  private readonly actions: WorkspaceGraphic
  private guideCard?: WorkspaceGraphic
  /** The guide step this pane showed last, while its keys work: the message box has focus and is empty. */
  guide?: Pick<GuideItem, "first" | "last">
  private readonly mark: WorkspaceIcon
  private readonly providerIcons = new Map<UsageIcon, WorkspaceIcon>()
  private readonly send: WorkspaceIcon
  private readonly stop: WorkspaceIcon

  private readonly thumbnails?: ChatThumbnails
  private readonly typography: ChatTypography

  releaseThumbnails(): void { this.thumbnails?.finish() }

  constructor(ctx: RenderContext, readonly sessions: Conversations, private readonly icons: Icons, action: (a: WorkspaceAction) => void, project?: ChatProject) {
    super(ctx, { flexGrow: 1 }, action)
    if (icons.images && project) this.thumbnails = new ChatThumbnails(ctx, this, project)
    this.typography = new ChatTypography(ctx, this)
    this.edges = new RoundedEnds(ctx, this, icons.images)
    this.placeholder = new WorkspaceGraphic(ctx, this, icons.images)
    this.providerLabel = new WorkspaceGraphic(ctx, this, icons.images)
    this.controls = new WorkspaceGraphic(ctx, this, icons.images)
    this.messageTools = new WorkspaceGraphic(ctx, this, icons.images)
    this.timeline = new WorkspaceGraphic(ctx, this, icons.images)
    this.attachment = new WorkspaceGraphic(ctx, this, icons.images)
    this.approval = new WorkspaceGraphic(ctx, this, icons.images)
    this.headline = new WorkspaceGraphic(ctx, this, icons.images)
    this.welcomeArt = new WorkspaceGraphic(ctx, this, icons.images)
    this.actions = new WorkspaceGraphic(ctx, this, icons.images)
    this.mark = new WorkspaceIcon(ctx, this, "mark", icons.images)
    this.send = new WorkspaceIcon(ctx, this, "send", icons.images)
    this.stop = new WorkspaceIcon(ctx, this, "stop", icons.images)
    this.startSelection = (startX, startY) => {
      const chat = this.view ?? sessions.active
      chat.selection.start(startX, startY)
      this.requestRender()
      return (x, y, finish) => {
        if (chat !== (this.view ?? sessions.active)) return
        if (!chat.selection.active && x === startX && y === startY) return
        const scroll = chat.selection.drag(x, y, finish)
        if (scroll) chat.scroll(scroll)
        if (finish && chat.selection.active) {
          const selected = chat.selection.selected(chat.transcript())
          if (selected) action({ copySelection: selected })
        }
        this.requestRender()
      }
    }
    this.secondary = (target, x, y) => {
      if (target === "terminal" || target instanceof Chat) return
      const chat = this.view ?? sessions.active
      return { contextMenu: "pane", chat, x, y }
    }
    this.onMouseScroll = (e) => {
      if (e.scroll?.direction !== "up" && e.scroll?.direction !== "down") return
      const chat = this.view ?? this.sessions.active
      chat.scroll(e.scroll.direction === "up" ? -3 : 3)
      this.requestRender()
    }
  }

  protected override destroySelf(): void {
    this.releaseThumbnails()
    this.typography.dispose()
    for (const icon of this.providerIcons.values()) icon.dispose()
    this.glass?.dispose()
    this.edges.dispose()
    this.placeholder.dispose()
    this.providerLabel.dispose()
    this.attachment.dispose()
    this.controls.dispose()
    this.approval.dispose()
    this.headline.dispose()
    this.welcomeArt.dispose()
    this.messageTools.dispose()
    this.timeline.dispose()
    for (const label of this.speakerLabels) label.dispose()
    this.actions.dispose()
    this.guideCard?.dispose()
    this.mark.dispose()
    this.send.dispose()
    this.stop.dispose()
    super.destroySelf()
  }

  /** Each chat keeps its own mascots, so they go on where they were. */
  private mascotOf(chat: Chat, pet: Pet) {
    switch (pet) {
      case "cat": return chat.cat ??= new ComposerMascot(catMotions, this.sessions.catMotion(chat), catFrame)
      case "puppy": return chat.puppy ??= new ComposerMascot(puppyMotions, this.sessions.puppyMotion(chat), puppyFrame)
      case "snowman": return chat.snowman ??= new ComposerMascot(snowmanMotions, this.sessions.snowmanMotion(chat), snowmanFrame)
    }
  }

  protected override onAnimationTick(deltaTime: number, ticks: number): void {
    this.winter?.tick(deltaTime)
    const chat = this.view ?? this.sessions.active
    const active = this.animatedMascot
    if (active && (active === chat.cat || active === chat.puppy || active === chat.snowman)) active.tick(ticks, this.welcomeArt)
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    this.hits = []
    this.guide = undefined
    if (this.width < 4 || this.height < 1) {
      this.animationFps = undefined
      this.animatedMascot = undefined
      this.releaseThumbnails()
      this.typography.finish()
      this.edges.finish()
      this.glass?.hide()
      this.headline.hide()
      this.welcomeArt.hide()
      this.messageTools.hide()
      this.timeline.hide()
      for (const label of this.speakerLabels) label.hide()
      this.placeholder.hide()
      this.providerLabel.hide()
      this.attachment.hide()
      this.controls.hide()
      this.approval.hide()
      this.actions.hide()
      this.guideCard?.hide()
      for (const icon of this.providerIcons.values()) icon.hide()
      this.mark.hide()
      this.send.hide()
      this.stop.hide()
      return
    }
    const a = this.appearance
    const palette = currentTheme().workspace
    const background = palette["chat.background"] ?? theme.bg
    const bg = color(background)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const margin = Math.min(a.chatPadding, this.width < 36 ? 1 : Math.floor((this.width - 18) / 2))
    const w = Math.min(a.chatWidth, this.width - 2 * margin)
    const offset = a.chatAlign === "left" ? margin : a.chatAlign === "right" ? this.width - w - margin : Math.floor((this.width - w) / 2)
    const x = this.x + offset
    const chat = this.view ?? this.sessions.active
    // Count the usage row and the Dock's own inset toward the bottom gap.
    const aboveDock = a.toolbar === "dock" && this.parent && this.y + this.height === this.parent.y + this.parent.height
    const gap = aboveDock ? Math.max(0, a.composerMargin - 2) : a.composerMargin
    const panel = this.height >= 10 && w >= 18
    const footer = panel ? 5 + Math.min(gap, this.height - 8) : this.height >= 4 ? 2 : 1
    // Grow the field upward, keeping the controls and Dock fixed.
    const inputRows = Math.min(chat.input.lineCount, 4, Math.max(1, this.height - footer - 1))
    const available = this.height - footer - (inputRows - 1)
    const canQueue = !chat.question && !chat.voiceLabel && !chat.queue.editing && this.sessions.busy(chat) &&
      (!chat.input.empty || chat.images.count > 0 || chat.files.count > 0)
    const questionRows = chat.question && available > 0 ? 1 : 0
    const queueRows = (chat.queue.count || canQueue) && available > questionRows ? 1 : 0
    const empty = !chat.entries.length && !queueRows
    const idle = empty && !chat.hasDraft && !chat.question && !chat.running
    let rows = available - queueRows - questionRows
    const guide = chat === this.sessions.active && w >= 26 && rows > GUIDE_ROWS
      ? this.sessions.onboarding?.item(chat.provider, idle) : undefined
    if (guide && !empty) rows -= GUIDE_ROWS
    let top = this.y + available
    const welcome = empty && a.showMascot && rows >= 10 && w >= 18
    if (empty && rows >= 6 && a.welcomePosition === "center") top = this.y + Math.floor(rows / 2) + (welcome ? 2 : 0)
    if (guide && idle && this.height >= 9 + GUIDE_ROWS) top = Math.min(top, this.y + this.height - 6 - GUIDE_ROWS)
    const title = t("What would you like to work on?")
    const titleInk = palette["chat.foreground"] ?? theme.bright
    const style = a.iconStyles?.mark ?? a.iconStyle
    this.mark.style(style === "solid" || style === "duo" ? "line" : style)
    const games = welcome && a.showGames && !currentTheme().icons.mark && !a.iconStyles?.mark
    const pet = (style === "cat" || style === "puppy" || style === "snowman") && !currentTheme().icons.mark && currentTheme().type !== "hc"
      ? style : undefined
    const pixelMark = pet && !palette["chat.mark"] ? petMarks[pet] : undefined
    const motionEnabled = pet && a.showMascot && a.animateMascot && !games && w >= 20
    const guideAbove = guide && (!idle || top + 5 + GUIDE_ROWS >= this.y + this.height)
    const mascot = motionEnabled && !questionRows && !queueRows && !guideAbove
      && (!empty || welcome) ? mascotLayout(this.welcomeArt, !empty, top - this.y) : undefined
    // Keep the transcript stationary when a menu temporarily covers the mascot.
    if (mascot && !empty) rows -= mascot.rows
    const showTitle = !games && welcome && a.showPlaceholder && w >= 42 && top >= this.y + 11
    const glass = palette.glass
    const titleWidth = Math.min(w, Math.max(42, width(title) * 2 + 4))
    const titleX = x + Math.floor((w - titleWidth) / 2)
    const titleY = top - 4 - (mascot?.rows ?? 0)
    const shortcuts = empty && !chat.hasDraft && a.showQuickActions && top + (guide ? 8 + GUIDE_ROWS : 7) < this.y + this.height
    const winter = currentTheme().type !== "hc" && (a.showSnow || a.showWinterScene)
    if (winter) {
      // Leave the conversation clear, or the greeting and controls of an empty chat.
      const above = Math.max(showTitle ? 11 : welcome ? 9 : 1, guideAbove ? GUIDE_ROWS + 1 : 0)
      const from = empty ? Math.max(this.y, top - above) : this.y
      const end = guide && !guideAbove ? top + (shortcuts ? 9 : 6) + GUIDE_ROWS
        : shortcuts ? top + 8 : top + inputRows + (panel ? 4 : this.height >= 4 ? 1 : 0)
      const left = Math.min(x, x + a.messagePadding - 4)
      const scene = this.winter ??= new WinterScene()
      scene.draw(buf, this, { x: left, y: from, width: x + w + 1 - left, height: end - from }, {
        light: currentTheme().type === "light", background, snow: a.showSnow, landscape: a.showWinterScene,
      })
    }
    if (showTitle && this.unobstructed(titleX, titleY, titleWidth, 3)) {
      this.headline.draw(titleX, titleY, titleWidth, 3, [title, titleInk].join("|"), (ctx, width, height) => {
        ctx.textAlign = "center"
        ctx.font = font(26, 700)
        ctx.fillStyle = titleInk
        ctx.fillText(title, width / 2, height / 2, width - 24)
      }, background)
    } else this.headline.hide()
    const markX = x + Math.floor(w / 2) - 6
    const markY = top - (showTitle ? 10 : 7)
    const markInk = palette["chat.mark"] ?? this.accent
    const visibleMark = welcome && !mascot && this.unobstructed(markX, markY, 12, 5)
    const glassTile = glass && !currentTheme().icons.mark && !a.iconStyles?.mark && style === "line"
    const showMascot = mascot && this.unobstructed(x, top - mascot.rows, w, mascot.rows)
    if (!showMascot) this.animatedMascot = undefined
    this.animationFps = showMascot ? mascotFps : winter && a.showSnow ? snowFps : undefined
    if (games) {
      this.mark.hide()
      this.welcomeArt.hide()
      const cells = Math.min(w, 24)
      const left = x + Math.floor((w - cells) / 2)
      const height = top - this.y >= 9 ? 9 : 3
      if (this.unobstructed(left, top - height, cells, height)) {
        const hovered = this.button(left, top - height, cells, "games", height - 1)
        if (height === 9) {
          const pad = this.gamepad ??= new Pixels(16, 12)
          pad.clear(bg)
          pad.sprite(0, 0, controller)
          pad.draw(buf, left + Math.floor((cells - 16) / 2), top - height)
        }
        const ink = color(hovered ? palette["chat.tool"] ?? this.accent : this.accent)
        const label = fit(t("Mini Games") + "   F2", cells - 2)
        fill(buf, left, top - 2, cells, 1, ink)
        text(buf, left + Math.floor((cells - width(label)) / 2), top - 2, label, cells, bg, ink, true)
      }
    } else if (pet && showMascot) {
      this.animatedMascot = this.mascotOf(chat, pet)
      this.animatedMascot.draw(buf, this.welcomeArt, background, x, top, w, mascot)
      this.mark.hide()
    } else {
      let drawn = false
      if (visibleMark && pixelMark) {
        drawn = this.welcomeArt.draw(markX, markY, 12, 5, style, pixelMark, background, "pixel")
      } else if (visibleMark && glassTile) {
        drawn = this.welcomeArt.draw(markX, markY, 12, 5, markInk + glass, (ctx, width, height) => {
          glassWelcome(ctx, width, height, markInk, glass)
        }, background)
      } else this.welcomeArt.hide()
      if (visibleMark && !drawn) this.mark.draw(buf, markX, markY, markInk, background)
      else this.mark.hide()
    }
    let speakers = 0
    let toolsVisible = false
    let messageHint = ""
    const rail = this.width >= 28 && rows >= 3 && chat.entries.some(entry => entry.kind === "user") ? 3 : 0
    if (chat.entries.length) {
      const padding = rows > 10 ? 2 : 0
      const toolsX = Math.min(x + w, this.x + this.width - 6 - rail)
      const body = w >= 18 ? toolsX - x : w
      const pad = Math.min(a.messagePadding, Math.floor((body - 1) / 2))
      const showMark = a.showMascot && body >= 15
      const inset = showMark ? Math.max(0, this.x + 4 - x - pad) : 0
      const room = body - 2 * pad - inset
      const ink = {
        user: palette["chat.userForeground"] ?? theme.bright,
        agent: palette["chat.foreground"] ?? theme.fg,
        working: palette["chat.agent"] ?? this.accent,
        tool: palette["chat.tool"] ?? theme.dim,
        context: palette["chat.context"] ?? theme.dim,
        note: palette["chat.note"] ?? theme.dim,
        error: palette["chat.error"] ?? theme.error,
        hint: theme.dim,
      }
      const lines = chat.visible(room, rows - padding, Date.now(), rows > 10, {
        ...a, workspace: true, preview: room >= 12 && this.headline.supported ? this.thumbnails?.available : undefined,
      })
      const firstY = this.y + Math.floor(padding / 2)
      chat.selection.frame(chat.firstVisibleRow, firstY, room)
      // Keep the buttons at the first visible row while the pointer moves
      // anywhere in this message, including the path to the buttons.
      const hoveredLine = this.hover && w >= 18 && this.hovered(x, firstY, toolsX + 6 - x, lines.length)
        ? lines[this.hover.y - firstY] : undefined
      const hoveredEntry = hoveredLine?.thumbnail ? undefined : hoveredLine?.entry
      // One bubble per prompt, including wrapped lines and intentional blank lines.
      let bubbleEnd = 0
      let bubbleWidth = 0
      lines.forEach((line, i) => {
        const y = firstY + i
        const user = line.style === "user"
        const bubble = user && a.userBubble
        const back = bubble ? color(palette["chat.userBackground"] ?? theme.treeSelected) : bg
        const length = Math.min(room, width(line.text))
        if (bubble && i >= bubbleEnd) {
          bubbleWidth = length
          bubbleEnd = i + 1
          while (lines[bubbleEnd]?.style === "user") {
            bubbleWidth = Math.max(bubbleWidth, Math.min(room, width(lines[bubbleEnd]!.text)))
            bubbleEnd++
          }
        }
        const indent = inset + (user && a.userAlign === "right" ? room - (bubble ? bubbleWidth : length) : 0)
        if (bubble) {
          const cols = bubbleWidth + pad * 2
          fill(buf, x + indent, y, cols, 1, back)
          if (padding && cols > 2) {
            if (lines[i - 1]?.style !== "user" && !lines[i - 1]?.text) {
              const height = bubbleEnd - i + 2
              if (pad >= 2 && !lines[bubbleEnd]?.text && this.unobstructed(x + indent, y - 1, cols, height)) {
                this.edges.draw(x + indent, y - 1, cols, height, palette["chat.userBackground"] ?? theme.treeSelected, background, true)
              }
              text(buf, x + indent, y - 1, "▄".repeat(cols), cols, back, bg)
            }
            if (i + 1 === bubbleEnd && !lines[bubbleEnd]?.text) {
              text(buf, x + indent, y + 1, "▀".repeat(cols), cols, back, bg)
            }
          }
        }
        const at = x + indent + pad
        if (showMark && line.replyStart && this.unobstructed(at - 4, y, 3, 1)) {
          const badge = this.speakerLabels[speakers++] ??= new WorkspaceGraphic(this._ctx, this, this.icons.images)
          const key = ["reply", style, markInk, glassTile && glass, currentTheme().icons.mark?.join("")].join("|")
          const drawn = badge.draw(at - 4, y, 3, 1, key, pixelMark ?? ((ctx, width, height) => {
            if (glassTile) glassWelcome(ctx, width, height, markInk, glass)
            else this.mark.paint(ctx, width / 2, height / 2, height, markInk)
          }), background, pixelMark ? "pixel" : "smooth")
          if (!drawn) {
            const glyph = style === "cat" ? "=^=" : style === "puppy" || style === "folded" ? "•ᴥ•" : style === "snowman" ? "•‿•" : " ✦"
            text(buf, at - 4, y, glyph, 3, color(markInk), bg)
          }
        }
        const selected = chat.selection.row(at, line)
        if (line.thumbnail) {
          const { source, offset } = line.thumbnail
          const count = Math.min(THUMBNAIL_ROWS - offset, lines.length - i)
          if ((!i || !offset) && this.unobstructed(at, y, room, count)) {
            // Narrow panes may not have the usual gutter for the copy button.
            const imageWidth = Math.min(room, this.x + this.width - rail - at - 3)
            const size = this.thumbnails?.show(source, at, y, imageWidth, offset, count)
            if (size) {
              const action = "path" in source ? { openFile: { path: source.path } }
                : "svg" in source ? { openSvg: source.svg } : { openPicture: size.picture }
              this.button(at, y, size.cols, action, size.rows)
              const left = at + size.cols
              if (this.hovered(at, y, size.cols + 3, size.rows) && this.unobstructed(left, y, 3, 1)) {
                toolsVisible = true
                const copy = this.button(left, y, 3, { copyImage: size.picture })
                if (copy) messageHint = t("Copy Image")
                const tint = copy ? this.accent : ink.note
                if (!this.messageTools.draw(left, y, 3, 1, tint, ctx => messageIcons(ctx, tint), background)) {
                  text(buf, left + 1, y, "⧉", 2, color(tint), bg)
                }
              }
            }
          }
          return
        }
        for (const { start, cells, file } of line.files ?? []) {
          if (this.button(at + start, y, cells, { openFile: file })) messageHint = file.path
        }
        if (line.entry && line.entry === hoveredEntry && !toolsVisible && this.unobstructed(toolsX, y, 6, 1)) {
          toolsVisible = true
          const copy = this.button(toolsX, y, 3, { message: "copy", entry: line.entry })
          const add = this.button(toolsX + 3, y, 3, { message: "add", entry: line.entry })
          if (copy || add) messageHint = copy ? t("Copy") : t("Add to Chat")
          const addInk = add ? this.accent : ink.note
          const copyInk = copy ? this.accent : ink.note
          if (!this.messageTools.draw(toolsX, y, 6, 1, copyInk + addInk, ctx => messageIcons(ctx, copyInk, addInk), background)) {
            text(buf, toolsX + 1, y, "⧉", 2, color(copyInk), bg)
            text(buf, toolsX + 4, y, "+", 1, color(addInk), bg, true)
          }
        }
        const hovered = line.group
          ? this.button(at, y, room, { chat, group: line.group, worker: line.worker }) || (!!line.worker && line.group.selected === line.worker)
          : line.style === "tool" && this.button(at, y, length, "tools")
        const typography = !selected?.value && this.headline.supported && this.typography.applies(line.text, a)
          && this.unobstructed(at, y, length, 1) ? this.typography : undefined
        if (line.style === "working" && line.text === chat.provider && room >= 12) {
          const provider = usageIcon(chat.provider)
          const cells = Math.min(room, length + 5)
          const mark = provider && usageInk(provider, ink.agent, currentTheme().type === "light")
          const label = this.speakerLabels[speakers] ??= new WorkspaceGraphic(this._ctx, this, this.icons.images)
          speakers++
          if (!this.unobstructed(at, y, cells, 1)) label.hide()
          else if (label.draw(at, y, cells, 1, [line.text, ink.working, mark].join("|"), (ctx, w) => {
            if (provider && mark) usageLogo(ctx, provider, 9, 9, mark, 16)
            ctx.fillStyle = ink.working
            ctx.font = font(14, 650)
            const left = provider ? 23 : 0
            ctx.fillText(fitGraphicText(ctx, line.text, w - left), left, 9)
          }, background)) return
          const prefix = provider ? usageGlyphs[provider][0]!.trim() : "●"
          text(buf, at, y, prefix, 1, color(mark ?? ink.working), bg)
          text(buf, at + 2, y, line.text, room - 2, color(ink.working), bg, true)
        } else if (line.markdown) {
          paintChatMarkdown(buf, at, y, room, line.markdown, color(ink.agent), back, typography)
        } else {
          const foreground = color(hovered ? this.accent : ink[line.style])
          const strong = line.style === "working"
          text(buf, at, y, line.text, room, foreground, back, strong)
          typography?.draw(at, y, fit(line.text, room), foreground, back, strong ? TextAttributes.BOLD : 0, { links: line.files })
        }
        if (selected?.value) {
          text(buf, at + selected.left, y, selected.value, room - selected.left,
            color(theme.listSelectionFg), color(theme.treeSelectedFocused))
        }
      })
    }
    this.thumbnails?.finish()
    for (let i = speakers; i < this.speakerLabels.length; i++) this.speakerLabels[i]!.hide()
    if (!toolsVisible) this.messageTools.hide()
    if (rail && chat.questionCount) {
      const count = Math.min(rows - 2, 20, chat.questionCount)
      const left = this.x + this.width - rail
      const y = this.y + Math.floor((rows - count) / 2)
      const active = Math.round(chat.currentQuestion * (count - 1) / Math.max(1, chat.questionCount - 1))
      const over = this.button(left, y, rail, "chatHistory", count)
      const bright = over ? this.accent : titleInk
      const muted = palette["chat.note"] ?? theme.dim
      const drawn = this.unobstructed(left, y, rail, count)
        ? this.timeline.draw(left, y, rail, count, [active, bright, muted].join("|"), (ctx, width) => {
          ctx.lineCap = "round"
          for (let i = 0; i < count; i++) {
            const current = i === active
            const half = current ? 9 : 5
            ctx.strokeStyle = current ? bright : muted
            ctx.lineWidth = current ? 3 : 2
            ctx.beginPath()
            ctx.moveTo(width / 2 - half, i * 18 + 9)
            ctx.lineTo(width / 2 + half, i * 18 + 9)
            ctx.stroke()
          }
        }, background) : this.timeline.hide()
      if (!drawn) for (let i = 0; i < count; i++) {
        const current = i === active
        text(buf, left + (current ? 0 : 1), y + i, current ? "━━" : "─", 2, color(current ? bright : muted), bg)
      }
    } else this.timeline.hide()
    if (messageHint && rows > 10 && !guide) {
      const hint = fit(messageHint, w)
      text(buf, x + w - width(hint), top - 1 - queueRows - questionRows - (mascot?.rows ?? 0), hint, width(hint), color(this.accent), bg)
    }
    if (questionRows && chat.question) {
      const y = top - 1 - queueRows
      const label = t("Choose an answer") + " ▾"
      const cells = chat.question.options.map(option => width(option) + 2)
      // Never turn an abbreviated, ambiguous answer into a one-click send.
      const inline = cells.reduce((sum, n) => sum + n + 1, width(label) + 1) <= w
      const menuWidth = inline ? width(label) + 1 : w
      const hovered = this.button(x, y, menuWidth, "answerQuestion")
      const surface = hovered ? color(theme.treeSelected) : bg
      fill(buf, x, y, menuWidth, 1, surface)
      text(buf, x, y, label, menuWidth, color(this.accent), surface, true)
      let left = x + menuWidth
      if (inline) for (const [i, option] of chat.question.options.entries()) {
        const size = cells[i]!
        const over = this.button(left + 1, y, size, { answer: i, question: chat.question })
        const tile = color(over ? theme.treeSelected : theme.input)
        fill(buf, left + 1, y, size, 1, tile)
        text(buf, left + 2, y, option, size - 2, color(over ? this.accent : theme.bright), tile, true)
        left += size + 1
      }
    }
    if (queueRows) {
      const action = canQueue ? "+ " + t("Queue") + "  ↵" : chat.queue.editing ? t("Cancel") + "  Esc" : "•••"
      const right = !chat.queue.count ? Math.min(w, width(action) + 2) : w >= width(action) + 12 ? width(action) + 2 : 0
      if (chat.queue.count) {
        const hovered = this.button(x, top - 1, w - right, "messageQueue")
        const surface = hovered ? color(theme.treeSelected) : bg
        const ink = color(chat.queue.paused && !chat.queue.editing ? theme.error : this.accent)
        fill(buf, x, top - 1, w - right, 1, surface)
        text(buf, x, top - 1, chat.queue.label, w - right, ink, surface, true)
      }
      if (right) {
        const hovered = this.button(x + w - right, top - 1, right, canQueue ? "send" : "messageQueue")
        const surface = hovered ? color(theme.treeSelected) : bg
        fill(buf, x + w - right, top - 1, right, 1, surface)
        text(buf, x + w - right + 1, top - 1, action, right - 1, color(this.accent), surface, true)
      }
    }
    this.composer(buf, x, top, w, inputRows, panel, showTitle && this.headline.supported)
    this.typography.finish()
    if (shortcuts) this.shortcuts(buf, x, top + 6, w)
    else this.actions.hide()
    if (guide) {
      const y = guideAbove ? top - queueRows - questionRows - GUIDE_ROWS : top + (shortcuts ? 9 : 6)
      const keys = this.hasFocus && chat.input.empty && !chat.images.count && !chat.files.count && !chat.question && !chat.running
      this.drawGuide(buf, x, y, w, guide, keys)
    } else this.guideCard?.hide()
    this.edges.finish()
    if (!this.hasFocus) this.button(this.x, this.y, this.width, "chat", this.height)
  }

  /** The first-run guide: every choice in words, the main one filled. */
  private drawGuide(buf: OptimizedBuffer, x: number, y: number, w: number, item: GuideItem, keys: boolean): void {
    const palette = currentTheme().workspace
    const colors: GuideColors = {
      background: palette["chat.background"] ?? theme.bg,
      surface: palette["composer.background"] ?? theme.panel,
      ink: palette["chat.foreground"] ?? theme.fg,
      muted: palette["chat.note"] ?? theme.dim,
      accent: this.accent,
      hover: palette["sidebar.hoverBackground"] ?? theme.treeSelected,
      border: palette.border ?? theme.border,
      glass: palette.glass,
    }
    const cells = Math.min(w, 68)
    const left = x + Math.floor((w - cells) / 2)
    const card = guideLayout(item, cells, keys)
    const hover = card.parts.map(part => this.button(left + part.x, y + part.row, part.cells, part.action))
    if (keys) this.guide = { first: item.first, last: item.last }
    const graphic = this.guideCard ??= new WorkspaceGraphic(this._ctx, this, this.icons.images)
    if (this.unobstructed(left, y, cells, GUIDE_ROWS) && graphic.draw(left, y, cells, GUIDE_ROWS,
      JSON.stringify([card, colors, hover]), (ctx, width, height) => paintGuide(ctx, width, height, card, colors, hover),
      colors.background)) return
    graphic.hide()
    const bg = color(colors.surface)
    fill(buf, left, y, cells, GUIDE_ROWS, bg)
    text(buf, left + 2, y, card.title, width(card.title), color(colors.ink), bg, true)
    if (card.hint) text(buf, left + card.hint.x, y, card.hint.label, width(card.hint.label), color(colors.muted), bg)
    text(buf, left + 2, y + 1, card.detail, cells - 4, color(colors.muted), bg)
    if (card.progress) text(buf, left + card.progress.x, y + 2, card.progress.label, width(card.progress.label), color(this.accent), bg, true)
    card.parts.forEach((part, i) => {
      const over = hover[i]
      const filled = part.kind === "primary" || part.current
      const surface = filled ? this.accent : part.kind === "button" ? (over ? colors.hover : theme.input) : over ? colors.hover : colors.surface
      const ink = filled ? colors.background : over ? this.accent : part.kind === "button" ? theme.bright : colors.muted
      fill(buf, left + part.x, y + part.row, part.cells, 1, color(surface))
      text(buf, left + part.x + 1, y + part.row, part.label, part.cells - 2, color(ink), color(surface), filled)
    })
  }

  private shortcuts(buf: OptimizedBuffer, x: number, y: number, w: number): void {
    const palette = currentTheme().workspace
    const items = [
      { name: t("Chats"), icon: "◷", action: "chats" },
      { name: "Git", icon: this.icons.glyph.scm, action: "git" },
      { name: t("Menu"), icon: "•••", action: "menu" },
    ] as const
    const lengths = items.map(item => width(item.icon) + width(item.name) + 5)
    const total = lengths.reduce((a, b) => a + b) + 4
    if (total > w) {
      this.actions.hide()
      return
    }
    let at = x + Math.floor((w - total) / 2)
    const start = at
    const surface = palette["header.background"] ?? theme.panel
    const hovered = palette["sidebar.hoverBackground"] ?? theme.treeSelected
    const background = palette["chat.background"] ?? theme.bg
    const ink = palette["header.foreground"] ?? theme.fg
    let hover = -1
    let next = start
    for (const [i, cells] of lengths.entries()) {
      if (this.hovered(next, y, cells, 2)) hover = i
      next += cells + 2
    }
    const graphic = this.unobstructed(at, y, total, 2)
      ? this.actions.draw(at, y, total, 2, [items[0].name, items[2].name, surface, background, hovered, ink, this.accent, hover, palette.glass].join("|"), (ctx, width, height) => {
          ctx.fillStyle = background
          ctx.fillRect(0, 0, width, height)
          let x = 0
          ctx.textAlign = "left"
          ctx.font = font(15, 550)
          items.forEach((item, i) => {
            const button = lengths[i]! * 9
            surfaceBox(ctx, x, 1, button, height - 2, 16, i === hover ? hovered : surface, palette.glass)
            const tint = i === hover ? this.accent : ink
            const textWidth = Math.min(button - 44, ctx.measureText(item.name).width)
            const left = x + (button - textWidth - 28) / 2
            workspaceSymbol(ctx, item.action, left + 10, height / 2, tint)
            ctx.fillStyle = tint
            ctx.fillText(item.name, left + 28, height / 2, textWidth)
            x += button + 18
          })
        })
      : this.actions.hide()
    items.forEach((item, i) => {
      const cells = lengths[i]!
      const over = this.button(at, y, cells, item.action, graphic ? 2 : 1)
      const inkBg = over ? palette["sidebar.hoverBackground"] ?? theme.treeSelected : palette["header.background"] ?? theme.panel
      const surface = color(inkBg)
      const ink = color(over ? this.accent : palette["header.branch"] ?? theme.dim)
      fill(buf, at, y, cells, 1, surface)
      text(buf, at + 2, y, item.icon + " " + item.name, cells - 4, ink, surface)
      at += cells + 2
    })
  }

  anchor(action: WorkspaceAction) {
    if (action === "chatHistory") return { x: this.x, y: this.y + Math.floor(this.height / 2), width: this.width }
    const hit = this.hits.find(item => item.action === action)
    if (hit) {
      const composer = this.hits.find(item => item.action === "chat")
      return { x: hit.x, y: composer?.y ?? hit.y, width: hit.cells }
    }
    return { x: this.x, y: this.y + Math.max(0, this.height - 3), width: this.width }
  }

  private composerTools(buf: OptimizedBuffer, chat: Chat, end: number, y: number, room: number, panel: boolean, surface: string): number {
    if (room < 5) {
      this.controls.hide()
      return 0
    }
    const ratio = contextRatio(chat.contextUsage)
    const count = contextLabel(chat.contextUsage)
    const voice = room >= 10
    const contextWidth = count && room >= 14 ? 9 : 5
    const cols = contextWidth + (voice ? 5 : 0)
    const x = end - cols
    const top = panel ? y - 1 : y
    const dim = currentTheme().workspace["composer.provider"] ?? theme.dim
    const hover = this.button(x, top, contextWidth, "chatContext", panel ? 2 : 1)
    const ink = ratio !== undefined && ratio >= 1 ? theme.error
      : hover || ratio !== undefined || chatContext(chat).pending ? this.accent : dim
    const voiceHover = voice && this.button(x + contextWidth, top, 5, "voice", panel ? 2 : 1)
    const mic = chat.voiceLabel ? "recording" : "voice"
    const micInk = chat.voiceLabel ? theme.error : voiceHover ? this.accent : dim
    const painted = panel && this.unobstructed(x, top, cols, 2)
      ? this.controls.draw(x, top, cols, 2, [ratio, count, ink, mic, micInk].join("|"), ctx => {
          if (!count || contextWidth > 5) drawContextRing(ctx, contextWidth > 5 ? 17 : 22, 21, 10, ink, ratio)
          if (count) {
            ctx.fillStyle = ink
            ctx.font = font(14, 600)
            ctx.fillText(count, contextWidth > 5 ? 34 : 4, 21, contextWidth > 5 ? 44 : 37)
          }
          if (voice) workspaceSymbol(ctx, mic, contextWidth * 9 + 22, 21, micInk)
        }, surface)
      : this.controls.hide()
    if (!painted) {
      const label = contextWidth > 5 ? "◯ " + count : count || "◌"
      const offset = Math.max(0, Math.floor((contextWidth - width(label)) / 2))
      text(buf, x + offset, y, label, contextWidth - offset, color(ink), color(surface))
      if (voice) text(buf, x + contextWidth + 2, y, chat.voiceLabel ? "■" : "◉", 2, color(micInk), color(surface))
    }
    return cols
  }

  private approvalButton(buf: OptimizedBuffer, chat: Chat, x: number, y: number, room: number, panel: boolean, surface: string): number {
    if (room < 5 || !supportsAgentOptions(chat.providerId)) {
      this.approval.hide()
      return 0
    }
    const top = panel ? y - 1 : y
    if (chat.planning) {
      this.approval.hide()
      const hover = this.button(x, top, 5, "plan", panel ? 2 : 1)
      text(buf, x, y, t("Plan"), 5, color(hover ? theme.bright : this.accent), color(surface), true)
      return 5
    }
    const over = this.button(x, top, 5, "approval", panel ? 2 : 1)
    const mode = chat.options.approval
    const ink = mode === "full" ? theme.error : over || mode === "auto" ? this.accent : currentTheme().workspace["composer.provider"] ?? theme.dim
    const painted = panel && this.unobstructed(x, top, 5, 2)
      ? this.approval.draw(x, top, 5, 2, ink, ctx => workspaceSymbol(ctx, "approval", 22, 21, ink), surface)
      : this.approval.hide()
    if (!painted) text(buf, x + 2, y, mode === "full" ? "!" : "⬡", 2, color(ink), color(surface))
    return 5
  }

  private attachmentButton(buf: OptimizedBuffer, chat: Chat, x: number, y: number, room: number, panel: boolean, surface: string): number {
    if (room < 3) {
      this.attachment.hide()
      return 0
    }
    const count = chat.files.count + chat.images.count
    const photo = !!chat.images.count && !chat.files.count
    const label = count ? count + " " + chat.attachments.join(", ") : ""
    const cols = Math.min(room, count ? Math.min(24, width(label) + 5) : 5)
    const top = panel ? y - 1 : y
    const over = this.button(x, top, cols, "images", panel ? 2 : 1)
    const ink = over || count ? this.accent : currentTheme().workspace["composer.provider"] ?? theme.dim
    const caption = count && cols < 8 ? String(count) : fit(label, cols - 5)
    const painted = panel && cols >= 5 && this.unobstructed(x, top, cols, 2)
      ? this.attachment.draw(x, top, cols, 2, [ink, caption, photo].join("|"), (ctx, w) => {
          ctx.strokeStyle = ctx.fillStyle = ink
          ctx.lineWidth = 2
          ctx.lineCap = ctx.lineJoin = "round"
          ctx.beginPath()
          if (photo) {
            ctx.roundRect(10, 11, 22, 19, 4)
            ctx.moveTo(11, 26)
            ctx.lineTo(17, 20)
            ctx.lineTo(21, 24)
            ctx.lineTo(25, 20)
            ctx.lineTo(31, 26)
            ctx.stroke()
            ctx.beginPath()
            ctx.arc(25, 16, 1.8, 0, 2 * Math.PI)
            ctx.fill()
          } else {
            ctx.lineWidth = 2.4
            ctx.moveTo(30, 18)
            ctx.lineTo(19, 29)
            ctx.bezierCurveTo(12, 36, 3, 26, 10, 19)
            ctx.lineTo(21, 8)
            ctx.bezierCurveTo(26, 3, 33, 10, 28, 15)
            ctx.lineTo(17, 26)
            ctx.bezierCurveTo(14.5, 28.5, 11.5, 25, 14, 22.5)
            ctx.lineTo(24, 12.5)
            ctx.stroke()
          }
          if (caption) {
            ctx.font = font(14, 600)
            ctx.fillText(caption, 37, 21, w - 38)
          }
        }, surface)
      : this.attachment.hide()
    if (!painted) text(buf, x + 1, y, (chat.files.count ? "▤" : "▧") + (count ? " " + caption : ""), cols - 1, color(ink), color(surface))
    return cols
  }

  private composer(buf: OptimizedBuffer, x: number, top: number, w: number, inputRows: number, panel: boolean, hero: boolean): void {
    const chat = this.view ?? this.sessions.active
    const a = this.appearance
    const palette = currentTheme().workspace
    const rows = inputRows + (panel ? 4 : this.height >= 4 ? 1 : 0)
    const y = top + (panel ? 1 : 0)
    const n = a.showSendButton ? (panel ? 9 : Math.min(5, w)) : 0
    const pad = panel ? Math.min(a.composerPadding, Math.floor((w - n - 1) / 2)) : 0
    const inside = w - pad - (panel ? Math.max(pad, n) : 0)
    const surface = palette["composer.background"] ?? (currentTheme().type === "dark" ? theme.input : theme.panel)
    const bg = color(surface)
    fill(buf, x, top, w, rows, bg)
    const outside = palette["chat.background"] ?? theme.bg
    const canFrame = panel && pad >= 2 && this.unobstructed(x, top, w, rows)
    const sendX = x + w - (panel ? Math.max(pad, n) : n)
    const sendHover = panel && a.showSendButton && this.hovered(sendX, top, n, rows)
    const help = sendHover ? (chat.running ? t("Stop") : t("Send")) : ""
    const glass = canFrame && palette.glass && this.placeholder.supported
      ? (this.glass ??= new ComposerGlass(this._ctx, this)).draw(x, top, w, surface, outside, palette.glass, help, palette["composer.foreground"] ?? theme.bright, rows)
      : this.glass?.hide()
    const rounded = glass || (canFrame && this.edges.draw(x, top, w, rows, surface, outside))
    if (!rounded && panel && pad > 0 && this.hasFocus) outline(buf, x, top, w, rows, color(palette.border ?? theme.border), bg)
    const view = chat.input.visible(inside, inputRows)
    const askAgent = a.showProvider && (!panel || hero)
    const placeholder = !a.showPlaceholder || !chat.input.empty ? "" : chat.planning ? t("Plan Mode") : askAgent ? t("Ask {0}", chat.provider) : t("What would you like to work on?")
    const inputInk = !chat.input.empty ? palette["composer.foreground"] ?? theme.bright : palette["composer.placeholder"] ?? theme.dim
    const captions = panel && pad >= 2 && inside >= 18 && (this._ctx.terminalHeight ?? this.height) >= 15
    const hint = captions && placeholder && this.unobstructed(x + pad, top, inside, 2)
      ? this.placeholder.draw(x + pad + 1, glass ? y : top, inside - 1, glass ? 1 : 2, placeholder + inputInk, (ctx, width) => {
          ctx.font = font(glass ? 15 : 16)
          ctx.fillStyle = inputInk
          ctx.fillText(placeholder, 0, glass ? 9 : 24, width)
        }, surface)
      : this.placeholder.hide()
    if (!hint) view.lines.forEach((line, i) => {
      const foreground = color(inputInk)
      const cells = text(buf, x + pad, y + i, line || placeholder, inside, foreground, bg)
      if (this.headline.supported && this.typography.applies(line, a) && this.unobstructed(x + pad, y + i, cells, 1)) {
        const cursor = this.hasFocus && i === view.row ? view.cursor : undefined
        this.typography.draw(x + pad, y + i, fit(line, inside), foreground, bg, 0, { cursor })
      }
    })
    if (this.hasFocus) this._ctx.setCursorPosition(x + pad + view.cursor + 1, y + view.row + 1, true)
    const sendY = top + Math.floor((rows - 3) / 2)
    const largeSend = a.showSendButton && panel && this.unobstructed(sendX + 1, sendY, 6, 3)
    if (!largeSend || chat.running) this.send.hide()
    if (!largeSend || !chat.running) this.stop.hide()
    if (rows < 2) {
      this.providerLabel.hide()
      this.attachment.hide()
      this.controls.hide()
      this.approval.hide()
    }
    const kind = a.showProvider && panel && inside >= 18 ? usageIcon(chat.providerId) : undefined
    for (const [key, icon] of this.providerIcons) if (key !== kind) icon.hide()
    if (rows < 2) {
      this.button(x, top, w, "chat")
      return
    }
    const base = top + rows - (panel ? 2 : 1)
    const overSend = a.showSendButton && this.button(sendX, panel ? top : base, n, chat.running ? "stop" : "send", panel ? rows : 1)
    const ink = chat.running ? palette["composer.stop"] ?? theme.error : overSend ? theme.bright : palette["composer.send"] ?? this.accent
    const icon = chat.running ? this.stop : this.send
    if (largeSend) icon.draw(buf, sendX + 1, sendY, ink, surface)
    else if (a.showSendButton) text(buf, sendX, base, chat.running ? "  ■  " : "  ↑  ", n, color(ink), bg, true)
    const toolRoom = Math.max(0, sendX - x - pad - (a.showProvider ? Math.min(18, Math.ceil((sendX - x - pad) / 2)) : 0))
    const tools = this.composerTools(buf, chat, sendX, base, toolRoom - 10, panel, surface)
    const fileRoom = toolRoom - tools
    const files = this.attachmentButton(buf, chat, x + pad, base, fileRoom >= 10 ? fileRoom - 5 : fileRoom, panel, surface)
    const shield = this.approvalButton(buf, chat, x + pad + files, base, fileRoom - files, panel, surface)
    const left = x + pad + files + shield
    const right = sendX - tools
    const graphic = captions && a.showProvider && this.providerLabel.supported
    const lead = kind ? (graphic ? (chat.accountId ? 5 : 4) : 3) : 0
    const providerRoom = Math.max(0, right - left - lead)
    const name = chat.modelLabel ?? chat.provider
    const effort = chat.options.effort ? " " + effortLabel(chat.options.effort) : ""
    const speed = chat.options.speed === "fast" ? " ⚡" : ""
    const update = this.sessions.cliStatus[chat.providerId]?.update
    const caption = name + effort + speed + "  ▾"
    const notice = !update ? "" : width(caption) + 8 <= providerRoom ? "↑ CLI · " : "↑ "
    const label = a.showProvider ? fit(notice + caption, providerRoom) : ""
    const cells = Math.min(right - left, width(label) + lead)
    const start = right - cells
    const over = !!label && this.button(start, base - (panel ? 1 : 0), cells, "modelOptions", panel ? 2 : 1)
    this.button(x, top, w, "chat", rows)
    const providerInk = over || update ? this.accent : palette["composer.provider"] ?? theme.fg
    const painted = graphic && this.unobstructed(start, base - 1, cells, 2)
      ? this.providerLabel.draw(start, base - 1, cells, 2, [kind, label, providerInk, chat.accountId, chat.accountLabel].join("|"), (ctx, width) => {
          if (kind) {
            const logoInk = usageInk(kind, palette["composer.foreground"] ?? theme.bright, currentTheme().type === "light")
            usageLogo(ctx, kind, 13, 21, logoInk, 24)
            if (chat.accountId) accountBadge(ctx, 25, 27, chat.accountId, chat.accountLabel ?? "", surface, 14)
          }
          ctx.fillStyle = providerInk
          ctx.font = font(16, 600)
          ctx.fillText(label, lead * 9, 22, width - lead * 9)
        }, surface)
      : this.providerLabel.hide()
    if (kind && painted) this.providerIcons.get(kind)?.hide()
    if (kind && !painted) {
      let badge = this.providerIcons.get(kind)
      if (!badge) {
        badge = new WorkspaceIcon(this._ctx, this, kind, this.icons.images)
        this.providerIcons.set(kind, badge)
      }
      badge.draw(buf, start, base, providerInk, surface, !this.unobstructed(start, base, 2, 1))
    }
    if (!painted) text(buf, start + lead, base, label, providerRoom, color(providerInk), bg)
    if (this.context && a.showContext && start - left > 4) {
      text(buf, left + 1, base, "@ " + this.context, start - left - 2, color(palette["composer.context"] ?? theme.dim), bg)
    }
    if (help) {
      text(buf, x + w - pad - Math.min(inside, width(help)), base + 1, help, inside, color(ink), bg)
    }
  }
}
