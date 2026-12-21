import { homedir } from "node:os"
import { basename, dirname, sep } from "node:path"
import type { OptimizedBuffer, RenderContext } from "@opentui/core"
import type { SKRSContext2D } from "@napi-rs/canvas"
import { Chat, WorkspaceSurface, tabTitle, type WorkspaceAction } from "./agent-workspace"
import { clean } from "./agents-view"
import { chars, fill, fit, text, width } from "./draw"
import type { KeyInput } from "./keymap"
import { t } from "./l10n"
import type { Project } from "./projects"
import type { ProjectTab as SavedChat } from "./project-tabs"
import { drawProjectIcon, projectColor } from "./project-icons"
import { machineStatus, type Machine } from "./remote-view"
import { fitGraphicText, font, popupFont, roundedBox, WorkspaceGraphic } from "./workspace-graphic"
import { color, currentTheme, theme } from "./theme"
import { usageGlyphs, usageIcon, usageInk, usageLogo } from "./usage-icons"
import type { ChatWorker, WorkerGroup } from "./worker-group"
import { settingsIcon } from "./workspace-settings-icons"

type Recent = Project & { chatCount?: number; choosing?: boolean }
/** `tab` marks the row of a tab that groups several agents or terminal
 * panes. Its chat is the member the tab shows; the members follow it. */
type TreeRow = { project: Recent; chat?: Chat | SavedChat; group?: WorkerGroup; worker?: ChatWorker; tab?: true }
type Caption = { strong?: boolean; centered?: boolean; detail?: string; small?: boolean; progress?: boolean }
const label = (value: string) => clean(value).replace(/\s+/g, " ").trim()
const home = homedir()

function projectLocation(path: string, room: number): string {
  const location = path === home ? "~" : path.startsWith(home + sep) ? "~" + path.slice(home.length) : path
  if (width(location) <= room) return location
  const name = basename(path)
  const tail = "…" + sep + basename(dirname(path)) + sep + name
  if (width(tail) <= room) return tail
  const short = "…" + sep + name
  return location.startsWith("~") && width(short) + 2 <= room ? "~" + sep + short : fit(short, room)
}

function projectInitials(title: string): string {
  const words = title.toUpperCase().match(/[\p{L}\p{N}]+/gu)
  if (!words) return ""
  if (words.length === 1) return chars(words[0]!).slice(0, 2).join("")
  return words.slice(0, 2).map(word => chars(word)[0]).join("")
}

function chatStatus(chat: Chat): string {
  if (chat.terminal || chat.question) return ""
  if (chat.running) return "●"
  const last = chat.entries.at(-1)
  if (!last) return ""
  if (last.kind === "error") return "!"
  if (last.kind === "note") {
    if (last.text === t("Stopped.")) return "■"
    if (last.group) {
      const jobs = last.group.jobs
      if (jobs.some(job => !job.done)) return "●"
      return jobs.find(job => job.state !== "completed")?.symbol ?? "✓"
    }
  }
  return "✓"
}

/** Two panes side by side: the mark of a tab that holds several agents. */
function splitMark(ctx: SKRSContext2D, x: number, y: number, size: number, ink: string): void {
  const w = size * 0.9
  const h = size * 0.74
  ctx.save()
  ctx.strokeStyle = ink
  ctx.lineWidth = Math.max(1.5, size / 11)
  ctx.lineJoin = "round"
  ctx.beginPath()
  ctx.roundRect(x - w / 2, y - h / 2, w, h, size / 7)
  ctx.moveTo(x, y - h / 2)
  ctx.lineTo(x, y + h / 2)
  ctx.stroke()
  ctx.restore()
}

/** A single scrolling tree by default, or a pinned project list and scrolling chats. */
export class DetailSidebar extends WorkspaceSurface {
  projectsEnabled = true
  machines: readonly Machine[] = []
  private machineCount = 0
  private projects: Recent[] = []
  private totalProjects = 0
  private root = ""
  private chats: readonly Chat[] = []
  private active?: Chat
  private others: readonly Chat[] = []
  private first = 0
  private capacity = 0
  private projectRows = 0
  private reveal = true
  private cursor?: number
  private grouped = false
  private readonly expanded = new Map<string, readonly SavedChat[]>()
  private folded = false
  private readonly tree: TreeRow[] = []
  private readonly groups = new WeakMap<Chat["entries"], readonly WorkerGroup[]>()
  private selectedWorker?: ChatWorker

  private readonly marks: WorkspaceGraphic[]
  private readonly captions: WorkspaceGraphic[] = []

  constructor(ctx: RenderContext, private readonly dispatch: (action: WorkspaceAction) => void, images = false,
    private readonly readChats: (path: string) => readonly SavedChat[] = () => []) {
    super(ctx, { width: 31, flexShrink: 0 }, dispatch)
    // A right click opens the menu of a tab, or of an agent inside a tab.
    this.secondary = (target, x, y) => {
      if (target && typeof target === "object" && "openTab" in target) return { contextMenu: "tab", chat: target.openTab, x, y }
      if (!(target instanceof Chat)) return
      return { contextMenu: this.members(target).length > 1 ? "pane" : "tab", chat: target, x, y }
    }
    this.marks = Array.from({ length: 4 }, () => new WorkspaceGraphic(ctx, this, images))
    this.onMouseScroll = e => {
      const direction = e.scroll?.direction
      if (direction !== "up" && direction !== "down") return
      const step = Math.min(3, this.capacity)
      this.first = this.clamp(this.first + (direction === "up" ? -step : step))
      this.cursor = undefined
      this.reveal = false
      this.requestRender()
    }
  }

  protected override destroySelf(): void {
    for (const mark of this.marks) mark.dispose()
    for (const caption of this.captions) caption.dispose()
    super.destroySelf()
  }

  sync(projects: readonly Recent[], currentRoot: string, chats: readonly Chat[], active: Chat, other?: Chat | readonly Chat[]): void {
    const grouped = !!currentRoot && this.appearance.groupChatsByProject
    if (this.root !== currentRoot || this.grouped !== grouped) {
      this.expanded.clear()
      this.first = 0
    }
    if (this.root !== currentRoot || this.active !== active || this.grouped !== grouped) {
      this.cursor = undefined
      this.reveal = true
      this.folded = false
    }
    this.grouped = grouped
    this.root = currentRoot
    const current = projects.find(project => project.path === currentRoot)
    this.projects = current ? [current] : currentRoot ? [{ path: currentRoot, name: basename(currentRoot) || currentRoot, icon: "" }] : []
    this.totalProjects = projects.length + (!current && currentRoot ? 1 : 0)
    for (const project of projects) {
      if (!this.grouped && this.projects.length === 4) break
      if (project.path !== currentRoot) this.projects.push(project)
    }
    for (const path of this.expanded.keys()) {
      if (!this.projects.some(p => p.path === path)) this.expanded.delete(path)
    }
    this.chats = chats
    this.active = active
    this.others = !other ? [] : "layoutId" in other ? [other] : other
    this.rebuildTree()
  }

  private members(chat: Chat): Chat[] {
    return this.chats.filter(other => other.workspaceTab === chat.workspaceTab)
  }

  /** A new group adds one note. Cache group references until the next
   * group arrives so streaming status updates never rescan the transcript. */
  private workerGroups(chat: Chat, latest: WorkerGroup): readonly WorkerGroup[] {
    const cached = this.groups.get(chat.entries)
    if (cached?.[0] === latest) return cached
    const seen = new Set([latest])
    for (let i = chat.entries.length - 1; i >= 0; i--) {
      const entry = chat.entries[i]!
      if (entry.kind === "note" && entry.group) seen.add(entry.group)
    }
    const groups = [...seen]
    this.groups.set(chat.entries, groups)
    return groups
  }

  private rebuildTree(): void {
    if (!this.grouped) {
      this.tree.length = 0
      this.selectedWorker = undefined
      return
    }
    // Reuse rows while typing or receiving streamed replies.
    let index = 0
    let selected: ChatWorker | undefined
    const append = (project: Recent, chat?: Chat | SavedChat, group?: WorkerGroup, worker?: ChatWorker, tab?: true) => {
      const row = this.tree[index]
      if (row?.project !== project || row.chat !== chat || row.group !== group || row.worker !== worker || row.tab !== tab) {
        this.tree[index] = { project, chat, group, worker, ...(tab && { tab }) }
      }
      index++
    }
    for (const project of this.projects) {
      append(project)
      const listed = project.path === this.root ? (this.folded ? [] : this.chats) : this.expanded.get(project.path)
      const select = (worker: ChatWorker) => { selected = worker }
      // A tab with several members gets its own row, followed by all of them.
      const tabs = new Set<Chat["tab"]>()
      for (const chat of listed ?? []) {
        const members = chat instanceof Chat ? this.members(chat) : []
        if (members.length < 2) {
          this.appendChat(project, chat, append, select)
          continue
        }
        const tab = (chat as Chat).workspaceTab
        if (tabs.has(tab)) continue
        tabs.add(tab)
        append(project, members.find(member => member.layoutId === tab.selectedId) ?? members[0], undefined, undefined, true)
        for (const member of members) this.appendChat(project, member, append, select)
      }
    }
    this.tree.length = index
    if (this.selectedWorker !== selected) {
      this.selectedWorker = selected
      this.cursor = undefined
      this.reveal = true
    }
  }

  private appendChat(project: Recent, chat: Chat | SavedChat,
    append: (project: Recent, chat?: Chat | SavedChat, group?: WorkerGroup, worker?: ChatWorker) => void,
    select: (worker: ChatWorker) => void): void {
    const latest = chat instanceof Chat ? chat.latestGroup : undefined
    append(project, chat, latest)
    if (!(chat instanceof Chat) || !latest || latest.folded) return
    for (const group of this.workerGroups(chat, latest)) {
      if (chat === this.active && group.selected) select(group.selected)
      for (const worker of group.jobs) append(project, chat, group, worker)
    }
  }

  private isExpanded(path: string): boolean {
    return path === this.root ? !this.folded : this.expanded.has(path)
  }

  toggleProject(path: string): void {
    if (!this.grouped || !this.projects.some(p => p.path === path)) return
    if (path === this.root) this.folded = !this.folded
    else if (this.expanded.has(path)) this.expanded.delete(path)
    else this.expanded.set(path, this.readChats(path))
    this.rebuildTree()
    this.cursor = this.tree.findIndex(row => row.project.path === path)
    this.reveal = true
    this.requestRender()
  }

  private activeIndex(): number {
    if (this.grouped) return Math.max(0, this.tree.findIndex(row => row.chat === this.active && row.worker === this.selectedWorker && !row.tab))
    return this.projectRows + Math.max(0, this.active ? this.chats.indexOf(this.active) : 0)
  }

  private treeAction({ project, chat, group, worker, tab }: TreeRow): WorkspaceAction {
    if (!chat) return this.projectAction(project)
    if (tab && chat instanceof Chat) return { openTab: chat }
    if (worker && group && chat instanceof Chat) return { chat, group, worker }
    return chat instanceof Chat ? chat : { projectPath: project.path, chatId: chat.layoutId }
  }

  private projectAction(project: Project): WorkspaceAction {
    return project.path === this.root ? "projects" : { projectPath: project.path }
  }

  private addTab(project?: Project): WorkspaceAction {
    return !project || project.path === this.root ? "new" : { projectPath: project.path, newChat: true }
  }

  private clamp(index: number): number {
    return Math.max(0, Math.min(index, (this.grouped ? this.tree.length : this.chats.length) - this.capacity))
  }

  private get machineHeader(): number {
    return this.grouped ? this.tree.length : this.projectRows + this.chats.length
  }

  key(k: KeyInput): void {
    if (k.ctrl || k.meta || k.super || k.option) return
    const last = this.machineHeader + (this.machineCount ? this.machineCount : -1)
    const index = this.cursor ?? this.activeIndex()
    const row = this.tree[index]
    let next = index
    switch (k.name) {
      case "escape": return this.dispatch("details")
      case "+":
        if (index >= this.machineHeader && this.machineCount) return this.dispatch("newMachine")
        if (this.projectsEnabled && (this.grouped || index < this.projectRows)) return this.dispatch("addProject")
        return this.dispatch("new")
      case "up": next--; break
      case "down": next++; break
      case "left":
      case "right": {
        if (!row) return
        const right = k.name === "right"
        if (row.worker) {
          if (!right) next = this.tree.findIndex(item => item.chat === row.chat && !item.tab)
        } else if (row.tab) {
          if (right) next++
          else next = this.tree.findIndex(item => item.project === row.project)
        } else if (!right && row.chat instanceof Chat && this.members(row.chat).length > 1 && !row.group) {
          const tab = row.chat.workspaceTab
          next = this.tree.findIndex(item => item.tab && item.chat instanceof Chat && item.chat.workspaceTab === tab)
        } else if (row.chat instanceof Chat && row.group?.folded === right) {
          return this.dispatch({ chat: row.chat, group: row.group, fold: true })
        } else if (row.chat) {
          if (right && this.tree[index + 1]?.worker) next++
          if (!right) next = this.tree.findIndex(item => item.project === row.project)
        } else if (this.isExpanded(row.project.path) !== right) {
          return this.dispatch({ projectPath: row.project.path, toggle: true })
        } else if (right && this.tree[index + 1]?.chat) next++
        break
      }
      case "home": next = 0; break
      case "end": next = last; break
      case "pageup": next -= this.capacity; break
      case "pagedown": next += this.capacity; break
      case "return":
      case "enter": {
        if (this.machineCount && index >= this.machineHeader) {
          const machine = this.machines[index - this.machineHeader - 1]
          this.cursor = undefined
          return this.dispatch(machine ? { machine: machine.host } : "machines")
        }
        const project = index < this.projectRows ? this.projects[index] : undefined
        const action = row ? this.treeAction(row) : project ? this.projectAction(project) : this.chats[index - this.projectRows]
        this.cursor = undefined
        if (action) this.dispatch(action)
        return
      }
      default: return
    }
    this.cursor = Math.max(0, Math.min(last, next))
    this.reveal = true
    this.requestRender()
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    this.hits = []
    const palette = currentTheme().workspace
    const background = palette["sidebar.background"] ?? theme.panel
    const groupSurface = palette["header.background"] ?? theme.input
    const selectedSurface = palette["chat.userBackground"] ?? theme.treeSelected
    const hoverSurface = palette["sidebar.hoverBackground"] ?? theme.inputFocused
    const foreground = palette["header.foreground"] ?? theme.fg
    const muted = palette["header.branch"] ?? theme.dim
    const highlight = palette["sidebar.activeIcon"] ?? this.accent
    const base = color(background)
    const icon = color(palette["sidebar.icon"] ?? theme.fg)
    const normal = color(foreground)
    const accent = color(highlight)
    const hover = color(hoverSurface)
    const running = color(palette["sidebar.badge"] ?? theme.ok)
    const dim = color(muted)
    const margin = this.width >= 8 ? 1 : 0
    const x = this.x + margin
    const w = this.width - 2 * margin
    const bottom = this.y + this.height
    this.machineCount = 0
    fill(buf, this.x, this.y, this.width, this.height, base)
    if (w < 1 || this.height < 1) {
      for (const mark of this.marks) mark.hide()
      for (const caption of this.captions) caption.hide()
      return
    }
    const inset = w >= 6 ? 1 : 0
    const roomy = this.height >= 24
    const step = roomy ? 2 : 1
    const machineStep = roomy && this.marks[0]!.supported ? 2 : 1
    if (this.appearance.showMachines && w >= 12 && this.height >= 10) {
      this.machineCount = Math.min(this.machines.length, 4, Math.max(1, Math.floor(this.height / (machineStep * 3)) - 1))
    }
    const footer = this.machineCount ? (this.machineCount + 1) * machineStep + 1 : 0
    let end = bottom - footer
    const gap = roomy ? 2 : this.height >= 9 ? 1 : 0
    let y = this.y + (this.height >= 12 ? 1 : 0)
    // Only the separate view reserves pinned rows and a second header.
    const n = this.grouped ? 0 : Math.min(this.projects.length, Math.max(0, Math.floor((end - y - gap - 1) / step) - 2))
    const space = this.grouped ? Math.max(0, Math.ceil((end - y) / step) - 1)
      : Math.max(0, Math.ceil((end - y - gap) / step) - n - 2)
    if (this.projectRows !== n || this.capacity !== space) {
      if (this.projectRows !== n) this.cursor = undefined
      this.reveal = true
      this.projectRows = n
      this.capacity = space
    }
    if (this.cursor !== undefined && this.cursor > this.machineHeader + (this.machineCount ? this.machineCount : -1)) this.cursor = undefined
    if (this.reveal && this.active && (this.cursor ?? -1) < this.machineHeader) {
      const selected = (this.cursor ?? this.activeIndex()) - n
      if (selected < this.first) this.first = selected
      if (selected >= this.first + space) this.first = selected - space + 1
      this.reveal = false
    }
    this.first = this.clamp(this.first)

    const graphical = this.marks[0]!.supported
    const large = graphical && roomy && w >= 16
    let used = 0
    const graphic = () => this.captions[used++] ??= new WorkspaceGraphic(this._ctx, this, true)
    const caption = (left: number, cols: number, value: string, ink: string, bg: string,
      { strong, centered, detail, small, progress }: Caption = {}) => {
      if (!graphical || w < 12 || cols < 2 || y >= end || y < this.pickerBottom) return false
      const lines = large && y + 1 < end ? 2 : 1
      const p = this.popup
      if (p && !this.unobstructed(left, y, cols, lines)) {
        // Keep the same typeface right up to the edge of a narrow overlapping menu.
        cols = Math.min(cols, p.left - left)
        if (cols < 2) return true
      }
      const key = [ink, strong, centered, small, progress, detail && muted, detail, value].join("|")
      return graphic().draw(left, y, cols, lines, key, (ctx, width, height) => {
        if (progress) {
          ctx.strokeStyle = ink
          ctx.lineWidth = 2
          ctx.beginPath()
          ctx.arc(width / 2, height / 2, 5, 0, 2 * Math.PI)
          ctx.globalAlpha = 0.3
          ctx.stroke()
          ctx.globalAlpha = 1
          ctx.beginPath()
          ctx.arc(width / 2, height / 2, 5, -Math.PI / 2, Math.PI / 4)
          ctx.stroke()
          return
        }
        ctx.fillStyle = ink
        ctx.font = popupFont(lines === 1 || small || detail ? "detail" : "label", strong)
        if (centered) ctx.textAlign = "center"
        ctx.fillText(fitGraphicText(ctx, value, width - 1), centered ? width / 2 : 0, detail && lines === 2 ? 10 : height / 2)
        if (detail) {
          const start = lines === 2 ? 0 : ctx.measureText(value).width + 8
          ctx.font = font(12)
          ctx.fillStyle = muted
          if (width - start >= 12) ctx.fillText(fitGraphicText(ctx, detail, width - start - 1), start, lines === 2 ? 26 : height / 2)
        }
      }, bg)
    }
    const header = (section: "projects" | "chats", overflow: boolean) => {
      if (y >= end) return
      const projects = section === "projects"
      const side = w >= 8 ? 3 : 1
      const right = x + w - side
      const lines = large && y + 1 < end ? 2 : 1
      const tool = this.button(right, y, side, projects ? "details" : "new", lines)
      const add = projects && this.projectsEnabled && w >= 10 ? side : 0
      const titleWidth = w - side - add
      const open = titleWidth > 0 && this.button(x, y, titleWidth, section, lines)
      const newProject = !!add && this.button(right - add, y, add, "addProject", lines)
      const name = projects ? t("Projects") : t("Chats")
      const title = newProject ? t("Open Folder") : !tool ? name : projects ? t("Hide Sidebar") : t("New Chat")
      const more = overflow && w >= (this.grouped ? 22 : 14) ? 3 : 0
      if (open) fill(buf, x, y, titleWidth, lines, hover)
      const ink = open || tool ? foreground : muted
      const bg = open ? hoverSurface : background
      if (!caption(x + inset, titleWidth - inset - more, title, ink, bg, { strong: true })) {
        text(buf, x + inset, y, title, titleWidth - inset - more, open || tool ? normal : dim, open ? hover : base)
      }
      if (more) text(buf, right - add - 2, y, "…", 1, open ? accent : dim, open ? hover : base)
      if (add) {
        if (newProject) fill(buf, right - add, y, add, lines, hover)
        const tint = newProject ? highlight : palette["sidebar.icon"] ?? theme.fg
        const surface = newProject ? hoverSurface : background
        if (!caption(right - add, add, "+", tint, surface, { strong: true, centered: true })) {
          text(buf, right - add + 1, y, "+", 1, newProject ? accent : icon, newProject ? hover : base, true)
        }
      }
      if (tool) fill(buf, right, y, side, lines, hover)
      const glyph = projects ? "×" : "+"
      const toolInk = tool ? highlight : palette["sidebar.icon"] ?? theme.fg
      const toolBg = tool ? hoverSurface : background
      if (!caption(right, side, glyph, toolInk, toolBg, { strong: true, centered: true })) {
        text(buf, right + Math.floor(side / 2), y, glyph, 1, tool ? accent : icon, tool ? hover : base, true)
      }
      y += step
    }
    const fullMark = large || (w >= 18 && this.projects.some(project => width(project.icon) > 2)) ? 4 : 2
    const status = (left: number, symbol: string, surface: string) => {
      if (!symbol) return
      const progress = symbol === "●"
      const tint = progress ? palette["sidebar.badge"] ?? theme.editorWarning : symbol === "!" ? theme.error : muted
      if (!caption(left, 2, symbol, tint, surface, { strong: true, centered: true, progress })) {
        text(buf, left, y, symbol, 2, color(tint), color(surface), true)
      }
    }
    const corners = (top: boolean, bottom: boolean, rows: number, selection?: string) => {
      if (!graphical || w < 16 || (!top && !bottom)) return
      const pad = selection ? inset : 0
      const surface = selection ?? groupSurface
      for (const left of [x + pad, x + w - 1 - pad]) {
        if (!this.unobstructed(left, y, 1, rows)) continue
        const first = left === x + pad
        graphic().draw(left, y, 1, rows, [surface, top, bottom, first].join("|"), (ctx, width, height) => {
          roundedBox(ctx, first ? 0 : -width, top ? 0 : -height,
            width * 2, height * (top && bottom ? 1 : 2), width, surface)
        }, selection ? groupSurface : background)
      }
    }
    let slot = 0
    const row = (index: number, source: Recent | Chat | SavedChat, active: boolean, title: string, badge: string, badgeColor = dim) => {
      const project = "path" in source
      const node = this.tree[index]
      const worker = node?.worker
      const group = worker ? undefined : node?.group
      const tabRow = !!node?.tab && source instanceof Chat
      const action = project ? this.projectAction(source) : tabRow ? { openTab: source } : !worker && source instanceof Chat ? source : this.treeAction(node!)
      const rows = (large || (this.grouped && roomy)) && y + 1 < end ? 2 : 1
      const compact = this.grouped && w < 24
      const markSize = compact && !project ? 2 : fullMark
      const nested = !tabRow && source instanceof Chat && this.members(source).length > 1
      const depth = Number(nested) + Number(!!worker)
      const childIndent = (compact ? 3 : 4) + (w >= 16 ? depth * markSize : 0)
      const indent = this.grouped && w >= 12 ? (project ? 2 : childIndent) : 0
      const fold = group && indent ? 2 : 0
      const endPad = !project && node && large ? 2 : inset
      if (indent && project) this.button(x, y, inset + indent, { projectPath: source.path, toggle: true }, rows)
      if (fold && group && source instanceof Chat) this.button(x + w - fold - endPad, y, fold + endPad, { chat: source, group, fold: true }, rows)
      const add = project && this.grouped && w >= 16 ? 3 : 0
      const addHover = project && !!add && this.button(x + w - add, y, add, this.addTab(source), rows)
      const over = this.button(x, y, w - add, action, rows) || this.cursor === index
      const current = node?.project.path === this.root
      const selected = active && !(current && project)
      const surface = selected ? selectedSurface : over ? hoverSurface : current ? groupSurface : background
      const bg = color(surface)
      if (current) {
        fill(buf, x, y, w, rows, color(groupSurface))
        corners(project, !this.tree[index + 1]?.chat, rows)
      }
      if (selected || over) {
        const pad = current ? inset : 0
        fill(buf, x + pad, y, w - 2 * pad, rows, bg)
        if (large && current && selected) corners(true, true, rows, surface)
      }
      if (indent && (project || group)) {
        const glyph = (project ? this.isExpanded(source.path) : !group?.folded) ? "▾" : "▸"
        const left = project ? x + inset : x + w - fold - endPad
        if (!caption(left, 2, glyph, over ? highlight : muted, surface, { strong: true, centered: true })) {
          text(buf, left, y, glyph, 1, over ? accent : dim, bg, true)
        }
      }
      let start = inset + indent
      if (worker && w >= 8) {
        status(x + start, worker.symbol, surface)
        start += 3
      } else if (w >= 8) {
        if (indent && source instanceof Chat) {
          status(x + start - 2, tabRow ? (this.members(source).some(chat => chat.running) ? "●" : "") : chatStatus(source), surface)
        }
        const terminal = !project && !tabRow && !!source.terminal
        const provider = !project && !terminal && !tabRow ? usageIcon(source.providerId) : undefined
        const mark = project ? fit(label(source.icon), markSize) || "◇" : tabRow ? "◫" : terminal ? ">_" : provider ? usageGlyphs[provider][0]!.trim() : "⚇"
        const tint = project ? projectColor(source.path, source.iconColor) : tabRow ? foreground
          : provider ? usageInk(provider, foreground, currentTheme().type === "light")
          : terminal ? palette["sidebar.icon"] ?? theme.fg : highlight
        const graphic = graphical ? this.marks[slot] ??= new WorkspaceGraphic(this._ctx, this, true) : undefined
        slot++
        const initials = project && !source.icon && this.grouped
        const key = initials ? "initials:" + title : project ? "project:" + source.icon : tabRow ? "tab" : terminal ? "terminal" : provider ?? "custom"
        const size = Math.min(markSize * 9 - 1, Math.round((rows === 2 ? 28 : 17) * (this.grouped && !project ? 0.7 : 1)))
        const painted = graphical && this.unobstructed(x + start, y, markSize, rows)
          ? graphic?.draw(x + start, y, markSize, rows, key + size + tint, (ctx, width, height) => {
              if (tabRow) splitMark(ctx, width / 2, height / 2, size, tint)
              else if (project || terminal) {
                const symbol = initials ? projectInitials(title) : project ? source.icon : mark
                drawProjectIcon(ctx, symbol, tint, width / 2, height / 2, size)
              } else if (provider) usageLogo(ctx, provider, width / 2, height / 2, tint, size)
              else {
                ctx.translate(width / 2, height / 2)
                ctx.scale(size / 34, size / 34)
                settingsIcon(ctx, "provider", 0, 0, tint)
              }
            }, surface)
          : graphic?.hide()
        if (!painted) text(buf, x + start + Math.floor((markSize - width(mark)) / 2), y, mark, markSize, color(tint), bg)
        start += markSize + 1
      }
      const captionEnd = w - add - fold
      const choosing = badge === t("Choosing")
      if (choosing && captionEnd - start - endPad < width(badge) + 4) badge = "?"
      const minTitle = add && !choosing ? Math.max(3, width(title)) : 3
      const tail = badge && captionEnd - start - endPad >= width(badge) + 1 + minTitle ? width(badge) + 1 : 0
      const ink = active && (over || worker) ? highlight : worker && !over ? muted : foreground
      const room = captionEnd - start - tail - endPad
      const locationRoom = rows === 2 ? room : room - width(title) - 1
      const detail = project && this.grouped && locationRoom >= 4 ? projectLocation(source.path, locationRoom) : undefined
      const strong = active || (project && this.grouped) || (tabRow && this.members(source).includes(this.active!))
      if (!caption(x + start, room, title, ink, surface, { strong, small: !!worker, detail })) {
        const length = text(buf, x + start, y, title, room, color(ink), bg, strong)
        if (detail) text(buf, x + start + (rows === 2 ? 0 : length + 1), y + rows - 1, detail, locationRoom, dim, bg)
      }
      if (tail) {
        const badgeInk = project && !choosing ? muted : source instanceof Chat && source.running
          ? palette["sidebar.badge"] ?? theme.ok : highlight
        if (!caption(x + captionEnd - tail - endPad, tail, badge, badgeInk, surface, { centered: true })) {
          text(buf, x + captionEnd - tail + 1 - endPad, y, badge, tail - 1, badgeColor, bg)
        }
      }
      if (add) {
        if (addHover) fill(buf, x + captionEnd, y, add - inset, rows, hover)
        const tint = addHover ? highlight : palette["sidebar.icon"] ?? theme.fg
        const paint = addHover ? hoverSurface : surface
        if (!caption(x + captionEnd, add - inset, "✎", tint, paint, { strong: true, centered: true })) {
          text(buf, x + captionEnd + 1, y, "✎", 1, addHover ? accent : icon, addHover ? hover : bg, true)
        }
      }
      y += step
    }
    const projectRow = (i: number, project: Recent) => {
      const current = project.path === this.root
      const count = current ? this.chats.length : this.expanded.get(project.path)?.length ?? project.chatCount
      const choosing = current ? this.chats.some(chat => chat.question) : project.choosing
      row(i, project, current, label(project.name), choosing ? t("Choosing") : count ? String(count) : "", choosing ? accent : dim)
    }
    const chatRow = (i: number, chat: Chat) => {
      const split = this.others.includes(chat)
      const busy = chat.running && (!this.grouped || w < 12)
      const badge = chat.question ? t("Choosing") : split ? (busy ? "◫ ●" : "◫") : busy ? "●" : ""
      row(i, chat, chat === this.active, chat.sidebarTitle(), badge, busy ? running : accent)
    }
    const tabRow = (i: number, chat: Chat) => {
      const members = this.members(chat)
      const choosing = members.some(member => member.question)
      row(i, chat, false, tabTitle(this.chats, chat), choosing ? t("Choosing") : String(members.length), choosing ? accent : dim)
    }
    header("projects", this.grouped ? this.tree.length > space : n < this.totalProjects)
    if (this.grouped) {
      for (let i = this.first; i < this.tree.length && y < end; i++) {
        const { project, chat, worker, tab } = this.tree[i]!
        if (!chat) projectRow(i, project)
        else if (tab && chat instanceof Chat) tabRow(i, chat)
        else if (worker && chat instanceof Chat) row(i, chat, chat === this.active && this.selectedWorker === worker, label(worker.title), "")
        else if (chat instanceof Chat) chatRow(i, chat)
        else row(i, chat, false, label(chat.title), chat.choosing ? t("Choosing") : chat.active ? "✓" : "", accent)
      }
    } else {
      for (let i = 0; i < n; i++) projectRow(i, this.projects[i]!)
      if (roomy) text(buf, x + inset, y, "─".repeat(w - 2 * inset), w, color(palette.border ?? theme.border), base)
      y += gap
      header("chats", this.chats.length > space)
      for (let i = this.first; i < this.chats.length && y < end; i++) chatRow(n + i, this.chats[i]!)
    }
    if (footer) {
      y = end
      end = bottom
      text(buf, x + inset, y++, "─".repeat(w - 2 * inset), w, color(palette.border ?? theme.border), base)
      const add = this.button(x + w - 4, y, 4, "newMachine", machineStep)
      const all = this.button(x, y, w - 4, "machines", machineStep) || this.cursor === this.machineHeader
      const strong = highlight
      const heading = t("Machines") + (this.machineCount < this.machines.length ? "  " + this.machines.length + " ▾" : "")
      if (!caption(x + inset, w - 4 - inset, heading, all ? strong : muted, background, { strong: true })) {
        text(buf, x + inset, y, heading, w - 4 - inset, all ? accent : dim, base, true)
      }
      if (!caption(x + w - 4, 4, "+", add ? strong : muted, background, { strong: true, centered: true })) {
        text(buf, x + w - 3, y, "+", 1, add ? accent : dim, base, true)
      }
      y += machineStep
      for (let i = 0; i < this.machineCount; i++, y += machineStep) {
        const machine = this.machines[i]!
        const over = this.button(x, y, w, { machine: machine.host }, machineStep) || this.cursor === this.machineHeader + i + 1
        const surface = over ? hoverSurface : background
        const bg = over ? hover : base
        if (over) fill(buf, x, y, w, machineStep, bg)
        const host = machine.host ? label(machine.host) : t("Local Machine")
        const active = machine.state === "connected"
        const glyph = active ? "●" : machine.state === "idle" ? "○" : machine.state === "reconnecting" ? "◌" : "×"
        const tint = active ? palette["sidebar.badge"] ?? theme.ok : machine.state === "disconnected" ? theme.error : muted
        const status = (machine.state === "disconnected" || machine.state === "reconnecting") && over ? t("Reconnect") : machineStatus(machine)
        const tail = w - width(status) >= 12 ? width(status) + 1 : 0
        const room = w - tail - inset * 2 - 3
        const ink = over ? strong : foreground
        if (!caption(x + inset, 2, glyph, tint, surface, { strong: true, centered: true })) text(buf, x + inset, y, glyph, 2, color(tint), bg)
        if (!caption(x + inset + 3, room, host, ink, surface, { strong: active })) text(buf, x + inset + 3, y, host, room, color(ink), bg, active)
        if (tail && !caption(x + w - inset - tail, tail, status, over ? strong : muted, surface, { centered: true })) {
          text(buf, x + w - inset - tail + 1, y, status, tail - 1, over ? accent : dim, bg)
        }
      }
    }
    for (; used < this.captions.length; used++) this.captions[used]!.hide()
    for (; slot < this.marks.length; slot++) this.marks[slot]!.hide()
  }
}
