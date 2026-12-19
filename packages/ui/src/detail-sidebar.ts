import { basename } from "node:path"
import type { OptimizedBuffer, RenderContext } from "@opentui/core"
import { Chat, WorkspaceSurface, type WorkspaceAction } from "./agent-workspace"
import { clean } from "./agents-view"
import { fill, fit, text, width } from "./draw"
import type { KeyInput } from "./keymap"
import { t } from "./l10n"
import type { Project } from "./projects"
import type { ProjectTab as SavedChat } from "./project-tabs"
import { drawProjectIcon, projectColor } from "./project-icons"
import { machineStatus, type Machine } from "./remote-view"
import { fitGraphicText, popupFont, WorkspaceGraphic } from "./workspace-graphic"
import { color, currentTheme, theme } from "./theme"
import { usageGlyphs, usageIcon, usageInk, usageLogo } from "./usage-icons"
import type { ChatWorker } from "./worker-group"
import { settingsIcon } from "./workspace-settings-icons"

type Recent = Project & { chatCount?: number; choosing?: boolean }
type TreeRow = { project: Recent; chat?: Chat | SavedChat; worker?: ChatWorker }
const label = (value: string) => clean(value).replace(/\s+/g, " ").trim()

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

  private readonly marks: WorkspaceGraphic[]
  private readonly captions: WorkspaceGraphic[] = []

  constructor(ctx: RenderContext, private readonly dispatch: (action: WorkspaceAction) => void, images = false,
    private readonly readChats: (path: string) => readonly SavedChat[] = () => []) {
    super(ctx, { width: 31, flexShrink: 0 }, dispatch)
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

  private rebuildTree(): void {
    if (!this.grouped) {
      this.tree.length = 0
      return
    }
    // Reuse rows while typing or receiving streamed replies.
    let index = 0
    const append = (project: Recent, chat?: Chat | SavedChat, worker?: ChatWorker) => {
      const row = this.tree[index]
      if (row?.project !== project || row.chat !== chat || row.worker !== worker) this.tree[index] = { project, chat, worker }
      index++
    }
    for (const project of this.projects) {
      append(project)
      const children = project.path === this.root ? (this.folded ? [] : this.chats) : this.expanded.get(project.path)
      if (children) for (const chat of children) {
        append(project, chat)
        if (chat instanceof Chat && chat.latestGroup && !chat.latestGroup.folded) {
          for (const worker of chat.latestGroup.jobs) append(project, chat, worker)
        }
      }
    }
    this.tree.length = index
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
    if (this.grouped) return Math.max(0, this.tree.findIndex(row => row.chat === this.active))
    return this.projectRows + Math.max(0, this.active ? this.chats.indexOf(this.active) : 0)
  }

  private treeAction({ project, chat, worker }: TreeRow): WorkspaceAction {
    if (!chat) return this.projectAction(project)
    if (worker && chat instanceof Chat && chat.latestGroup) return { chat, group: chat.latestGroup, worker }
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
          if (!right) next = this.tree.findIndex(item => item.chat === row.chat)
        } else if (row.chat instanceof Chat && row.chat.latestGroup && row.chat.latestGroup.folded === right) {
          return this.dispatch({ chat: row.chat, group: row.chat.latestGroup, fold: true })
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
    const base = color(palette["sidebar.background"] ?? theme.panel)
    const icon = color(palette["sidebar.icon"] ?? theme.fg)
    const normal = color(palette["header.foreground"] ?? theme.fg)
    const accent = color(palette["sidebar.activeIcon"] ?? this.accent)
    const selected = color(palette["chat.userBackground"] ?? theme.treeSelected)
    const hover = color(palette["sidebar.hoverBackground"] ?? theme.inputFocused)
    const running = color(palette["sidebar.badge"] ?? theme.ok)
    const dim = color(palette["header.branch"] ?? theme.dim)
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
    const caption = (left: number, cols: number, value: string, ink: string, bg: string, strong = false, centered = false) => {
      if (!graphical || w < 12 || cols < 2 || y >= end || y < this.pickerBottom) return false
      const lines = large && y + 1 < end ? 2 : 1
      const p = this.popup
      if (p && !this.unobstructed(left, y, cols, lines)) {
        // Keep the same typeface right up to the edge of a narrow overlapping menu.
        cols = Math.min(cols, p.left - left)
        if (cols < 2) return true
      }
      const image = this.captions[used] ??= new WorkspaceGraphic(this._ctx, this, true)
      used++
      return image.draw(left, y, cols, lines, [ink, strong, centered, value].join("|"), (ctx, width, height) => {
        ctx.fillStyle = ink
        ctx.font = popupFont(lines === 1 ? "detail" : "label", strong)
        if (centered) ctx.textAlign = "center"
        ctx.fillText(fitGraphicText(ctx, value, width - 1), centered ? width / 2 : 0, height / 2)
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
      const more = overflow && w >= 14 ? 3 : 0
      if (open) fill(buf, x, y, titleWidth, lines, hover)
      const ink = open || tool ? palette["header.foreground"] ?? theme.fg : palette["header.branch"] ?? theme.dim
      const bg = open ? palette["sidebar.hoverBackground"] ?? theme.inputFocused : palette["sidebar.background"] ?? theme.panel
      if (!caption(x + inset, titleWidth - inset - more, title, ink, bg, true)) {
        text(buf, x + inset, y, title, titleWidth - inset - more, open || tool ? normal : dim, open ? hover : base)
      }
      if (more) text(buf, right - add - 2, y, "…", 1, open ? accent : dim, open ? hover : base)
      if (add) {
        if (newProject) fill(buf, right - add, y, add, lines, hover)
        const tint = newProject ? palette["sidebar.activeIcon"] ?? this.accent : palette["sidebar.icon"] ?? theme.fg
        const surface = newProject ? palette["sidebar.hoverBackground"] ?? theme.inputFocused : palette["sidebar.background"] ?? theme.panel
        if (!caption(right - add, add, "+", tint, surface, true, true)) {
          text(buf, right - add + 1, y, "+", 1, newProject ? accent : icon, newProject ? hover : base, true)
        }
      }
      if (tool) fill(buf, right, y, side, lines, hover)
      const glyph = projects ? "×" : "+"
      const toolInk = tool ? palette["sidebar.activeIcon"] ?? this.accent : palette["sidebar.icon"] ?? theme.fg
      const toolBg = tool ? palette["sidebar.hoverBackground"] ?? theme.inputFocused : palette["sidebar.background"] ?? theme.panel
      if (!caption(right, side, glyph, toolInk, toolBg, true, true)) {
        text(buf, right + Math.floor(side / 2), y, glyph, 1, tool ? accent : icon, tool ? hover : base, true)
      }
      y += step
    }
    const markSize = large || (w >= 18 && this.projects.some(project => width(project.icon) > 2)) ? 4 : 2
    let slot = 0
    const row = (index: number, source: Recent | Chat | SavedChat, active: boolean, title: string, badge: string, badgeColor = dim) => {
      const project = "path" in source
      const worker = this.tree[index]?.worker
      const group = this.grouped && !worker && source instanceof Chat ? source.latestGroup : undefined
      const action = project ? this.projectAction(source) : !worker && source instanceof Chat ? source : this.treeAction(this.tree[index]!)
      const rows = large && y + 1 < end ? 2 : 1
      const indent = this.grouped && w >= 12 ? (project ? 2 : worker && w >= 16 ? 6 : 4) : 0
      if (indent && project) this.button(x, y, inset + indent, { projectPath: source.path, toggle: true }, rows)
      if (indent && group && source instanceof Chat) this.button(x, y, inset + indent, { chat: source, group, fold: true }, rows)
      const add = project && this.grouped && w >= 16 ? 3 : 0
      const addHover = project && !!add && this.button(x + w - add, y, add, this.addTab(source), rows)
      const over = this.button(x, y, w - add, action, rows) || this.cursor === index
      const bg = active ? selected : over ? hover : base
      if (active || over) fill(buf, x, y, w, rows, bg)
      const surface = active ? palette["chat.userBackground"] ?? theme.treeSelected
        : over ? palette["sidebar.hoverBackground"] ?? theme.inputFocused : palette["sidebar.background"] ?? theme.panel
      if (indent && (project || group)) {
        const glyph = (project ? this.isExpanded(source.path) : !group?.folded) ? "▾" : "▸"
        if (!caption(x, inset + indent, glyph, palette["header.branch"] ?? theme.dim, surface, true, true)) {
          text(buf, x + inset, y, glyph, 1, over ? accent : dim, bg, true)
        }
      }
      let start = inset + indent
      if (worker && w >= 8) {
        const tint = worker.state === "failed" ? theme.error : worker.done ? theme.dim : palette["sidebar.badge"] ?? theme.ok
        if (!caption(x + start, 2, worker.symbol, tint, surface, true, true)) {
          text(buf, x + start, y, worker.symbol, 2, color(tint), bg, true)
        }
        start += 3
      } else if (w >= 8) {
        const terminal = !project && !!source.terminal
        const provider = !project && !terminal ? usageIcon(source.providerId) : undefined
        const mark = project ? fit(label(source.icon), markSize) || "◇" : terminal ? ">_" : provider ? usageGlyphs[provider][0]!.trim() : "⚇"
        const tint = project ? projectColor(source.path, source.iconColor)
          : provider ? usageInk(provider, palette["header.foreground"] ?? theme.fg, currentTheme().type === "light")
          : terminal ? palette["sidebar.icon"] ?? theme.fg : palette["sidebar.activeIcon"] ?? this.accent
        const graphic = graphical ? this.marks[slot] ??= new WorkspaceGraphic(this._ctx, this, true) : undefined
        slot++
        const key = project ? "project:" + source.icon : terminal ? "terminal" : provider ?? "custom"
        const size = Math.round((rows === 2 ? 28 : 17) * (this.grouped && !project ? 0.7 : 1))
        const painted = graphical && this.unobstructed(x + start, y, markSize, rows)
          ? graphic?.draw(x + start, y, markSize, rows, key + size + tint, (ctx, width, height) => {
              if (project || terminal) drawProjectIcon(ctx, project ? source.icon : mark, tint, width / 2, height / 2, size)
              else if (provider) usageLogo(ctx, provider, width / 2, height / 2, tint, size)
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
      const captionEnd = w - add
      const choosing = badge === t("Choosing")
      if (choosing && captionEnd - start - inset < width(badge) + 4) badge = "?"
      const minTitle = add && !choosing ? Math.max(3, width(title)) : 3
      const tail = badge && captionEnd - start - inset >= width(badge) + 1 + minTitle ? width(badge) + 1 : 0
      const ink = active && over ? palette["sidebar.activeIcon"] ?? this.accent : palette["header.foreground"] ?? theme.fg
      if (!caption(x + start, captionEnd - start - tail - inset, title, ink, surface, active)) {
        text(buf, x + start, y, title, captionEnd - start - tail - inset, active && over ? accent : normal, bg, active)
      }
      if (tail) {
        const badgeInk = project && !choosing ? palette["header.branch"] ?? theme.dim : source instanceof Chat && source.running
          ? palette["sidebar.badge"] ?? theme.ok : palette["sidebar.activeIcon"] ?? this.accent
        if (!caption(x + captionEnd - tail - inset, tail, badge, badgeInk, surface, false, true)) {
          text(buf, x + captionEnd - tail + 1 - inset, y, badge, tail - 1, badgeColor, bg)
        }
      }
      if (add) {
        if (addHover) fill(buf, x + captionEnd, y, add, rows, hover)
        const tint = addHover ? palette["sidebar.activeIcon"] ?? this.accent : palette["sidebar.icon"] ?? theme.fg
        const paint = addHover ? palette["sidebar.hoverBackground"] ?? theme.inputFocused : surface
        if (!caption(x + captionEnd, add, "✎", tint, paint, true, true)) {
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
      const status = chat.question ? t("Choosing") : this.others.includes(chat) ? (chat.running ? "◫ ●" : "◫") : chat.running ? "●" : ""
      row(i, chat, chat === this.active, chat.sidebarTitle(), status, chat.running ? running : accent)
    }
    header("projects", this.grouped ? this.tree.length > space : n < this.totalProjects)
    if (this.grouped) {
      for (let i = this.first; i < this.tree.length && y < end; i++) {
        const { project, chat, worker } = this.tree[i]!
        if (!chat) projectRow(i, project)
        else if (worker && chat instanceof Chat) row(i, chat, chat === this.active && chat.latestGroup?.selected === worker, worker.title, "")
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
      const background = palette["sidebar.background"] ?? theme.panel
      const muted = palette["header.branch"] ?? theme.dim
      const strong = palette["sidebar.activeIcon"] ?? this.accent
      const heading = t("Machines") + (this.machineCount < this.machines.length ? "  " + this.machines.length + " ▾" : "")
      if (!caption(x + inset, w - 4 - inset, heading, all ? strong : muted, background, true)) {
        text(buf, x + inset, y, heading, w - 4 - inset, all ? accent : dim, base, true)
      }
      if (!caption(x + w - 4, 4, "+", add ? strong : muted, background, true, true)) {
        text(buf, x + w - 3, y, "+", 1, add ? accent : dim, base, true)
      }
      y += machineStep
      for (let i = 0; i < this.machineCount; i++, y += machineStep) {
        const machine = this.machines[i]!
        const over = this.button(x, y, w, { machine: machine.host }, machineStep) || this.cursor === this.machineHeader + i + 1
        const surface = over ? palette["sidebar.hoverBackground"] ?? theme.inputFocused : background
        const bg = over ? hover : base
        if (over) fill(buf, x, y, w, machineStep, bg)
        const host = machine.host ? label(machine.host) : t("Local Machine")
        const active = machine.state === "connected"
        const glyph = active ? "●" : machine.state === "idle" ? "○" : "×"
        const tint = active ? palette["sidebar.badge"] ?? theme.ok : machine.state === "idle" ? muted : theme.error
        const status = machine.state === "disconnected" && over ? t("Reconnect") : machineStatus(machine)
        const tail = w - width(status) >= 12 ? width(status) + 1 : 0
        const room = w - tail - inset * 2 - 3
        const ink = over ? strong : palette["header.foreground"] ?? theme.fg
        if (!caption(x + inset, 2, glyph, tint, surface, true, true)) text(buf, x + inset, y, glyph, 2, color(tint), bg)
        if (!caption(x + inset + 3, room, host, ink, surface, active)) text(buf, x + inset + 3, y, host, room, color(ink), bg, active)
        if (tail && !caption(x + w - inset - tail, tail, status, over ? strong : muted, surface, false, true)) {
          text(buf, x + w - inset - tail + 1, y, status, tail - 1, over ? accent : dim, bg)
        }
      }
    }
    for (; used < this.captions.length; used++) this.captions[used]!.hide()
    for (; slot < this.marks.length; slot++) this.marks[slot]!.hide()
  }
}
