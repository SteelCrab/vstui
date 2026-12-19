import { basename } from "node:path"
import type { OptimizedBuffer, RenderContext } from "@opentui/core"
import { WorkspaceSurface, type Chat, type WorkspaceAction } from "./agent-workspace"
import { clean } from "./agents-view"
import { fill, fit, text, width } from "./draw"
import type { KeyInput } from "./keymap"
import { t } from "./l10n"
import type { Project } from "./projects"
import { color, currentTheme, theme } from "./theme"

type Recent = Project & { chatCount?: number }
const label = (value: string) => clean(value).replace(/\s+/g, " ").trim()

/** The toolbar stays in place when this optional list closes. Projects
 * remain pinned while the conversation list scrolls independently. */
export class DetailSidebar extends WorkspaceSurface {
  private projects: Recent[] = []
  private totalProjects = 0
  private root = ""
  private chats: readonly Chat[] = []
  private active?: Chat
  private other?: Chat
  private first = 0
  private capacity = 0
  private projectRows = 0
  private reveal = true
  private cursor?: number

  constructor(ctx: RenderContext, private readonly dispatch: (action: WorkspaceAction) => void) {
    super(ctx, { width: 31, flexShrink: 0 }, dispatch)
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

  sync(projects: readonly Recent[], currentRoot: string, chats: readonly Chat[], active: Chat, other?: Chat): void {
    if (this.root !== currentRoot || this.active !== active) {
      this.cursor = undefined
      this.reveal = true
    }
    this.root = currentRoot
    const current = projects.find(project => project.path === currentRoot)
    this.projects = current ? [current] : currentRoot ? [{ path: currentRoot, name: basename(currentRoot) || currentRoot, icon: "" }] : []
    this.totalProjects = projects.length + (!current && currentRoot ? 1 : 0)
    for (const project of projects) {
      if (this.projects.length === 4) break
      if (project.path !== currentRoot) this.projects.push(project)
    }
    this.chats = chats
    this.active = active
    this.other = other
  }

  private projectAction(project: Project): WorkspaceAction {
    return project.path === this.root ? "projects" : { projectPath: project.path }
  }

  private clamp(index: number): number {
    return Math.max(0, Math.min(index, this.chats.length - this.capacity))
  }

  key(k: KeyInput): void {
    if (k.ctrl || k.meta || k.super || k.option) return
    const last = this.projectRows + this.chats.length - 1
    const index = this.cursor ?? this.projectRows + Math.max(0, this.active ? this.chats.indexOf(this.active) : 0)
    let next = index
    switch (k.name) {
      case "escape": return this.dispatch("details")
      case "+": return this.dispatch("new")
      case "up": next--; break
      case "down": next++; break
      case "home": next = 0; break
      case "end": next = last; break
      case "pageup": next -= this.capacity; break
      case "pagedown": next += this.capacity; break
      case "return":
      case "enter": {
        const project = index < this.projectRows ? this.projects[index] : undefined
        const action = project ? this.projectAction(project) : this.chats[index - this.projectRows]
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
    const normal = color(palette["sidebar.icon"] ?? theme.fg)
    const accent = color(palette["sidebar.activeIcon"] ?? this.accent)
    const bright = color(palette["sidebar.hoverIcon"] ?? theme.bright)
    const hover = color(palette["sidebar.hoverBackground"] ?? theme.treeSelected)
    const running = color(palette["sidebar.badge"] ?? theme.ok)
    const dim = color(theme.dim)
    const x = this.x
    const w = this.width
    const end = this.y + this.height
    fill(buf, x, this.y, w, this.height, base)
    if (w < 1 || this.height < 1) return
    const inset = w >= 14 ? 2 : 0
    const gap = this.height >= 9 ? 1 : 0
    let y = this.y + (this.height >= 12 ? 1 : 0)
    const n = Math.min(this.projects.length, Math.max(0, end - y - gap - 3))
    const space = Math.max(0, end - y - n - gap - 2)
    if (this.projectRows !== n || this.capacity !== space) {
      this.cursor = undefined
      this.reveal = true
      this.projectRows = n
      this.capacity = space
    }
    if (this.reveal && this.active) {
      const selected = this.cursor === undefined ? this.chats.indexOf(this.active) : this.cursor - n
      if (selected < this.first) this.first = selected
      if (selected >= this.first + space) this.first = selected - space + 1
      this.reveal = false
    }
    this.first = this.clamp(this.first)

    const header = (section: "projects" | "chats", overflow: boolean) => {
      if (y >= end) return
      const projects = section === "projects"
      const side = w >= 8 ? 3 : 1
      const right = x + w - side
      const tool = this.button(right, y, side, projects ? "details" : "new")
      const open = w > side && this.button(x, y, w - side, section)
      const name = projects ? t("Projects") : t("Chats")
      const hint = projects ? t("Hide Sidebar") : t("New Chat")
      const more = overflow && w >= 14 ? 3 : 0
      text(buf, x + inset, y, tool ? hint : name, w - inset - side - more, open || tool ? accent : normal, base, true)
      if (more) text(buf, right - 2, y, "…", 1, open ? accent : dim, base)
      if (tool) fill(buf, right, y, side, 1, hover)
      text(buf, right + Math.floor(side / 2), y, projects ? "×" : "+", 1, tool ? bright : normal, tool ? hover : base, true)
      y++
    }
    const icons = this.projects.slice(0, n).map(project => fit(label(project.icon), w >= 18 ? 4 : 2) || "◇")
    const markSize = Math.max(2, ...icons.map(width))
    const row = (index: number, action: WorkspaceAction, active: boolean, mark: string, title: string, badge: string) => {
      const over = this.button(x, y, w, action) || this.cursor === index
      const bg = over ? hover : base
      if (over) fill(buf, x, y, w, 1, bg)
      if (active) text(buf, x, y, "▎", 1, accent, bg, true)
      const start = w >= 8 ? Math.max(1, inset) + markSize + 1 : 1
      if (w >= 8) text(buf, x + Math.max(1, inset) + Math.floor((markSize - width(mark)) / 2), y, mark, markSize, active ? accent : normal, bg)
      const tail = w - start >= width(badge) + 6 && badge ? width(badge) + 1 : 0
      text(buf, x + start, y, title, w - start - tail - inset, over ? bright : active ? accent : normal, bg, active)
      if (tail) text(buf, x + w - tail + 1 - inset, y, badge, tail - 1, badge === "●" ? running : dim, bg)
      y++
    }
    header("projects", n < this.totalProjects)
    for (let i = 0; i < n; i++) {
      const project = this.projects[i]!
      const current = project.path === this.root
      const count = current ? this.chats.length : project.chatCount
      row(i, this.projectAction(project), current, icons[i]!, label(project.name), count ? String(count) : "")
    }
    y += gap
    header("chats", this.chats.length > space)
    for (let i = this.first; i < this.chats.length && y < end; i++) {
      const chat = this.chats[i]!
      const mark = chat === this.other ? "◫" : chat === this.active ? "◆" : "·"
      const title = chat.entries[0]?.kind === "user" ? chat.title() : t("New Chat")
      row(n + i, chat, chat === this.active, mark, title, chat.running ? "●" : "")
    }
  }
}
