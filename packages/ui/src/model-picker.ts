import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import type { SKRSContext2D } from "@napi-rs/canvas"
import type { AgentEffort, AgentOptions } from "@vstui/protocol"
import { isAgentProvider, type BuiltinProvider } from "./agent-providers"
import { providerName } from "./agents-view"
import type { ProviderCatalog } from "./provider-models"
import type { ProviderUpdate } from "./provider-updates"
import { fill, text, width } from "./draw"
import type { KeyInput } from "./keymap"
import { t } from "./l10n"
import { LineInput } from "./line-input"
import { claudeModel, effortLabel, type ModelChoice } from "./model-options"
import { color, currentTheme, theme } from "./theme"
import { usageGlyphs, usageIcon, usageInk, usageLogo } from "./usage-icons"
import { fitGraphicText, popupFont, roundedBox, menuSurface, WorkspaceGraphic } from "./workspace-graphic"
import { settingsIcon } from "./workspace-settings-icons"

/** The models come from each provider's CLI and from nowhere else. */
type PickerModels = {
  /** What the CLI listed last, to show until it answers again. */
  known(provider: BuiltinProvider): ProviderCatalog | undefined
  /** Asks the CLI. A failure is a catalog with an error, not a rejection. */
  read(provider: BuiltinProvider): Promise<ProviderCatalog>
}
type PickerUpdates = {
  check(provider: BuiltinProvider, version: string): Promise<ProviderUpdate | undefined>
  confirm(provider: BuiltinProvider, update: ProviderUpdate): void
}

type Row = ModelChoice & { provider: string; custom?: boolean }
type Anchor = { x: number; y: number; width: number }
const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max))
const extendedEfforts: AgentEffort[] = ["max", "ultra", "persistent", "ultracode"]
const ultracodeVersion = "2.1.203"

function updateTitle(update: ProviderUpdate, room: number): string {
  const versions = update.installed + " → " + update.latest
  const action = t("Update Now") + " Ctrl+U"
  for (const label of [versions + "  " + action, "CLI " + versions + "  Ctrl+U", update.latest + "  Ctrl+U"]) {
    if (width(label) <= room) return label
  }
  return "Ctrl+U"
}

function palette() {
  const { workspace: p, type } = currentTheme()
  return {
    light: type === "light", glass: p.glass, outside: p["chat.background"] ?? theme.bg,
    base: p["sidebar.background"] ?? theme.panel, border: p.border ?? theme.border,
    ink: p["chat.foreground"] ?? theme.bright, muted: p["header.branch"] ?? theme.dim,
    selected: p["chat.userBackground"] ?? theme.treeSelected, active: p["chat.userForeground"] ?? theme.bright,
    accent: p.accent ?? theme.accent, hover: p["sidebar.hoverBackground"] ?? theme.input,
  }
}

/** The model list, filter and provider rail share one selection. Options stay
 * local until Enter, a model click, or the footer's check button. */
export class ModelPicker extends Renderable {
  private readonly graphic: WorkspaceGraphic
  private readonly query = new LineInput()
  private providers: string[] = []
  private provider = ""
  private active = ""
  private current: AgentOptions = {}
  private models?: PickerModels
  private updates?: PickerUpdates
  private readonly available = new Map<BuiltinProvider, ProviderUpdate>()
  private readonly catalogs = new Map<string, ProviderCatalog>()
  /** The CLIs asked since the menu opened, and whether each one answered. */
  private readonly answered = new Map<string, boolean>()
  private all: Row[] = []
  private rows: Row[] = []
  private selected = 0
  private first = 0
  private hover = -1
  private effort?: AgentEffort
  private modeFilter?: AgentEffort
  private fast = false
  private dirty = false
  private dragging = false
  private step = 2
  private header = 2
  private footer = 2
  private slots = 6

  constructor(ctx: RenderContext, images: boolean,
    private accept: (provider: string, options: AgentOptions, custom: boolean) => void,
    private cancel: () => void,
  ) {
    super(ctx, { position: "absolute", top: 0, left: 0, width: 48, height: 16, zIndex: 18, visible: false })
    this.graphic = new WorkspaceGraphic(ctx, this, images)
    this.onMouseDown = e => {
      e.stopPropagation()
      if (this.visible && e.button === 0) this.click(e.x - this.x, e.y - this.y)
    }
    this.onMouseUp = e => { e.stopPropagation(); this.dragging = false }
    this.onMouseDrag = e => {
      e.stopPropagation()
      if (this.visible && this.dragging) this.setEffort(e.x - this.x)
    }
    this.onMouseDragEnd = () => { this.dragging = false }
    this.onMouseMove = e => {
      const x = e.x - this.x
      const y = e.y - this.y
      const row = x >= this.rail && y >= this.header && y < this.header + this.capacity * this.step
        ? this.first + Math.floor((y - this.header) / this.step) : -1
      if (row !== this.hover) { this.hover = row; this.requestRender() }
    }
    this.onMouseOut = () => { this.hover = -1; this.requestRender() }
    this.onMouseScroll = e => {
      e.stopPropagation()
      const dy = e.scroll?.direction
      if (dy === "down" || dy === "up") this.select(this.selected + (dy === "down" ? 1 : -1))
    }
  }

  protected override destroySelf(): void {
    this.graphic.dispose()
    super.destroySelf()
  }

  open(providers: string[], active: string, current: AgentOptions, models?: PickerModels, updates?: PickerUpdates): void {
    this.providers = [...new Set(providers)]
    this.active = active
    this.current = { ...current }
    this.catalogs.clear()
    this.answered.clear()
    this.available.clear()
    this.models = models
    this.updates = updates
    this.provider = this.providers.includes(active) ? active : this.providers[0] ?? ""
    this.all = this.providers.flatMap(provider => {
      const known = isAgentProvider(provider) && provider !== "custom" ? models?.known(provider) : undefined
      if (known) this.catalogs.set(provider, known)
      return this.providerRows(provider)
    })
    this.dragging = false
    this.visible = true
    this.query.set("")
    this.filter()
  }

  private providerRows(provider: string): Row[] {
    if (provider === "custom") return [{ provider, id: "", label: t("Custom"), efforts: [], fast: false }]
    const { models = [], version } = this.catalogs.get(provider) ?? {}
    const { model, effort, speed } = this.active === provider ? this.current : {} as AgentOptions
    const choices: Row[] = models.map(choice => ({ ...choice, provider }))
    // Claude lists its own default. Codex starts with a real model once its CLI lists any.
    if (!models.length || provider === "antigravity" || provider === "opencode") {
      choices.unshift({ provider, id: "", label: providerName(provider, []) + " · " + t("Default"), efforts: [], fast: false })
    }
    if (model && !choices.some(row => row.id === model)) {
      const saved: Row = provider === "claude" ? { ...claudeModel(model), provider }
        : { provider, id: model, label: model, efforts: [], fast: speed === "fast" }
      // The CLI did not say what this model takes. Keep what the chat uses.
      if (effort && !saved.efforts.length) saved.efforts = [effort]
      // An alias can stand for the saved ID now. Show one row and keep that ID.
      const alias = choices.find(row => row.id && row.label === saved.label)
      if (alias) Object.assign(alias, { id: model, fast: alias.fast && saved.fast })
      else choices.push(saved)
    }
    choices.push({ provider, id: "", label: t("Custom") + " · " + t("Model ID") + "…", efforts: [], fast: false, custom: true })
    const outdated = provider === "claude" && !!version && Bun.semver.order(version, ultracodeVersion) < 0
    return outdated ? choices.map(row => ({ ...row, efforts: row.efforts.filter(level => level !== "ultracode") })) : choices
  }

  private get modes(): AgentEffort[] {
    const provider = this.row?.provider ?? this.provider
    return extendedEfforts.filter(mode => this.all.some(row => row.provider === provider && row.efforts.includes(mode)))
  }

  private discover(provider: string): void {
    if (!this.models || this.answered.has(provider) || !isAgentProvider(provider) || provider === "custom") return
    const opening = this.current
    this.answered.set(provider, false)
    void this.models.read(provider).then(async catalog => {
      if (this.isDestroyed || !this.visible || opening !== this.current) return
      this.answered.set(provider, true)
      // A CLI that fails now keeps the rows it listed before. The title says why.
      const known = this.catalogs.get(provider)
      this.catalogs.set(provider, { ...catalog, version: catalog.version ?? known?.version, models: catalog.models ?? known?.models })
      const first = this.all.findIndex(row => row.provider === provider)
      const count = this.all.filter(row => row.provider === provider).length
      this.all.splice(first, count, ...this.providerRows(provider))
      if (this.provider === provider || !this.query.empty || this.modeFilter) this.filter(this.modeFilter, this.row)
      this.requestRender()
      if (!this.updates || !catalog.version) return
      const update = await this.updates.check(provider, catalog.version)
      if (!update || this.isDestroyed || !this.visible || opening !== this.current) return
      this.available.set(provider, update)
      this.requestRender()
    }).catch(() => { /* A failed update check offers nothing. */ })
  }

  /** The CLI was asked and there is nothing of it to show yet. */
  private loading(provider: string): boolean {
    return this.answered.get(provider) === false && !this.catalogs.get(provider)?.models?.length
  }

  place(anchor: Anchor, screenWidth: number, screenHeight: number) {
    const width = Math.max(1, Math.min(48, screenWidth))
    const left = clamp(anchor.x + anchor.width - width, screenWidth - width)
    const above = clamp(anchor.y, screenHeight)
    const below = Math.max(0, screenHeight - above - 1)
    const up = above >= 8 || above >= below
    const room = Math.max(1, up ? above : below)
    this.step = room >= 8 && width >= 32 ? 2 : 1
    this.header = room >= 2 ? this.step : 0
    this.footer = room >= 3 ? this.step : 0
    this.slots = Math.max(1, Math.min(6, Math.floor((room - this.header - this.footer) / this.step)))
    const height = this.slots * this.step + this.header + this.footer
    const top = up ? Math.max(0, above - height) : Math.min(above + 1, screenHeight - height)
    this.left = left
    this.top = top
    this.width = width
    this.height = height
    this.reveal()
    return { left, top, width, height }
  }

  private get row(): Row | undefined { return this.rows[this.selected] }
  private get showModes(): boolean {
    return this.slots >= 3 && this.width >= 26 && this.modes.length > 0
  }
  private get capacity(): number { return this.slots - Number(this.showModes) }
  private get rail(): number { return this.width >= 16 ? 5 : 0 }
  private get providerStart(): number {
    return Math.max(0, this.providers.indexOf(this.row?.provider ?? this.provider) - this.capacity + 1)
  }
  private get controls() {
    const apply = this.width - 5
    const fast = apply - (this.width >= 32 ? 9 : 4)
    const persistent = this.row?.efforts.includes("persistent") ? fast - 4 : undefined
    const levels = this.row?.efforts.filter(level => level !== "persistent" && level !== "ultracode").length ?? 0
    const start = this.width >= 38 ? 12 : 7
    return { start, end: (persistent ?? fast) - 2, persistent, levels, fast, apply }
  }

  private isActive(row: Row): boolean {
    return !row.custom && row.provider === this.active && row.id === (this.current.model ?? "")
  }

  private filter(mode?: AgentEffort, keep?: Row): void {
    this.modeFilter = mode
    const terms = this.query.text.toLowerCase().trim().split(/\s+/).filter(Boolean)
    // A search covers every provider, so every CLI has to list its models.
    if (terms.length) this.providers.forEach(provider => this.discover(provider))
    this.rows = this.all.filter(row => {
      if (mode) return row.provider === this.provider && row.efforts.includes(mode)
      if (!terms.length) return row.provider === this.provider
      const name = [row.provider, row.label, row.id, row.resolved].join(" ").toLowerCase()
      return terms.every(term => name.includes(term))
    })
    if (keep) {
      const index = this.rows.findIndex(row => row.provider === keep.provider && row.id === keep.id && row.custom === keep.custom)
      const { dirty, effort, fast } = this
      // A late response must never move Enter to a different (possibly paid) model.
      this.select(index < 0 ? undefined : index)
      if (dirty && this.row) {
        this.effort = effort && this.row.efforts.includes(effort) ? effort : undefined
        this.fast = this.row.fast && fast
        this.dirty = true
      }
      return
    }
    this.first = 0
    // The default can show the version a search asks for. Select a model then.
    const active = this.rows.findIndex(row => this.isActive(row) && (row.id || !terms.length))
    const found = active < 0 && terms.length ? this.rows.findIndex(row => row.id) : active
    // Without an explicit model, keep the CLI in charge until the user
    // navigates, searches or clicks. The first advertised model can be costly.
    this.select(mode || (found < 0 && !terms.length && this.rows[0]?.id) ? undefined : found)
  }

  private chooseProvider(provider: string): void {
    this.provider = provider
    this.query.set("")
    this.filter()
  }

  private reveal(): void {
    this.first = clamp(this.first, Math.min(this.selected, this.rows.length - this.capacity))
    this.first = Math.max(this.first, this.selected - this.capacity + 1)
  }

  private select(index?: number): void {
    this.selected = index === undefined ? -1 : clamp(index, this.rows.length - 1)
    this.hover = -1
    this.reveal()
    const row = this.row
    this.discover(row?.provider ?? this.provider)
    const initial = row && this.isActive(row) ? this.current : {}
    this.effort = row && this.modeFilter ? this.modeFilter
      : initial.effort && row?.efforts.includes(initial.effort) ? initial.effort : undefined
    this.fast = !!row?.fast && initial.speed === "fast"
    this.dirty = !!(row && this.modeFilter)
    this.requestRender()
  }

  private chooseMode(mode: AgentEffort): void {
    if (!this.row && this.modeFilter === mode) return this.filter()
    const index = this.row?.efforts.indexOf(mode) ?? -1
    if (index >= 0) return this.changeEffort(index + 1)
    // Unsupported here. Show compatible models, but never switch models or
    // start an expensive mode until the user picks a model explicitly.
    this.provider = this.row?.provider ?? this.provider
    this.query.set("")
    this.filter(mode)
  }

  private changeEffort(index: number): void {
    const levels = this.row?.efforts
    if (!levels?.length) return
    this.effort = levels[clamp(index, levels.length) - 1]
    this.dirty = true
    this.requestRender()
  }

  private setEffort(x: number): void {
    const { start, end, levels } = this.controls
    // Dragging to the end must never turn on Persistent or Ultracode.
    if (end > start && levels) this.changeEffort(Math.round(clamp(x - start, end - start) * levels / (end - start)))
  }

  private toggleFast(): void {
    if (!this.row?.fast) return
    this.fast = !this.fast
    this.dirty = true
    this.requestRender()
  }

  private commit(): void {
    const row = this.row
    if (!row) return
    const options: AgentOptions = {}
    if (row.provider === this.active && this.current.approval) options.approval = this.current.approval
    if (row.id) options.model = row.id
    if (this.effort) options.effort = this.effort
    if (this.fast) options.speed = "fast"
    else if (row.fast && row.provider === "claude" && this.isActive(row) && this.current.speed) options.speed = "standard"
    this.visible = false
    this.accept(row.provider, options, !!row.custom)
  }

  private close(): void {
    this.visible = false
    this.cancel()
  }

  private get updateOffer() {
    const provider = this.row?.provider ?? this.provider
    const mode = this.row ? this.effort : this.modeFilter
    if (!this.query.empty || (this.dirty && (mode === "persistent" || mode === "ultra" || mode === "ultracode" || this.fast))) return
    if (!isAgentProvider(provider) || provider === "custom") return
    const update = this.available.get(provider)
    if (update) return { provider, update }
  }

  private confirmUpdate(): void {
    const offer = this.updateOffer
    if (!offer || !this.updates) return
    this.visible = false
    this.updates.confirm(offer.provider, offer.update)
  }

  private click(x: number, y: number): void {
    this.requestRender()
    if (y < this.header) {
      if (x >= this.width - 4) this.close()
      else if (this.updateOffer) this.confirmUpdate()
      return
    }
    if (y >= this.height - this.footer) {
      const { start, end, fast, apply, persistent, levels } = this.controls
      if (x >= apply) return this.commit()
      if (x >= fast) return this.toggleFast()
      if (persistent !== undefined && x >= persistent) return this.changeEffort(this.effort === "persistent" ? 0 : levels + 1)
      if (x >= start - 1 && x <= end + 1) {
        this.dragging = true
        this.setEffort(x)
      }
      return
    }
    if (this.showModes && y >= this.header + this.capacity * this.step) {
      const { modes } = this
      const mode = modes[Math.floor(x * modes.length / this.width)]
      if (mode) this.chooseMode(mode)
      return
    }
    const index = Math.floor((y - this.header) / this.step)
    if (x < this.rail) {
      const provider = this.providers[index + this.providerStart]
      if (provider) this.chooseProvider(provider)
    } else if (this.rows[this.first + index]) {
      if (this.selected !== this.first + index) this.select(this.first + index)
      this.commit()
    }
  }

  paste(value: string): void {
    if (!this.visible) return
    this.query.insert(value.slice(0, Math.max(0, 256 - this.query.text.length)).replace(/[\u0000-\u001f\u007f-\u009f]/g, " "))
    this.filter()
  }

  key(k: KeyInput): void {
    if (!this.visible) return
    if (k.name === "escape") return this.close()
    if (k.ctrl && k.name === "u" && !k.meta && !k.option && !k.super) return this.confirmUpdate()
    if (k.ctrl || k.meta || k.option || k.super) return
    const count = this.rows.length
    switch (k.name) {
      case "enter":
      case "return": return this.commit()
      case "tab": {
        const n = this.providers.length
        const i = this.providers.indexOf(this.row?.provider ?? this.provider)
        if (n) this.chooseProvider(this.providers[(i + n + (k.shift ? -1 : 1)) % n]!)
        return
      }
      case "up": return this.select(this.selected > 0 ? this.selected - 1 : count - 1)
      case "down": return this.select(this.selected + 1 < count ? this.selected + 1 : 0)
      case "home":
      case "end":
        if (this.query.empty) return this.select(k.name === "home" ? 0 : count - 1)
        break
      case "pageup": return this.select(this.selected - this.capacity)
      case "pagedown": return this.select(this.selected + this.capacity)
      case "left":
      case "right":
        if (this.query.empty || k.shift || (this.query.cursor === [...this.query.text].length && (this.dirty || k.name === "right"))) {
          return this.changeEffort(this.level + (k.name === "right" ? 1 : -1))
        }
        break
      case "space":
        if (this.query.empty || k.shift) return this.toggleFast()
        break
    }
    if (this.query.text.length >= 256 && k.sequence && !["backspace", "delete"].includes(k.name)) return
    const before = this.query.revision
    if (this.query.key(k)) {
      if (before !== this.query.revision) this.filter()
      else this.requestRender()
    }
  }

  private get level(): number { return this.effort && this.row ? this.row.efforts.indexOf(this.effort) + 1 : 0 }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const p = palette()
    const items = this.rows.slice(this.first, this.first + this.capacity)
    const rail = this.providers.slice(this.providerStart, this.providerStart + this.capacity)
    const selected = this.selected - this.first
    const provider = this.row?.provider ?? this.provider
    const query = this.query.view(Math.max(1, this.width - 10))
    const mode = this.row ? this.effort : this.modeFilter
    const searchTitle = t("Search models and agents")
    const catalog = this.catalogs.get(provider)
    const version = catalog?.version
    const placeholder = !version ? searchTitle : width(searchTitle) + version.length + 7 <= this.width - 9
      ? searchTitle + " · CLI " + version : "CLI " + version
    const update = this.updateOffer?.update
    const title = query.text || (update ? updateTitle(update, this.width - 9)
      : mode === "persistent" ? t("Persistent can use more tokens.")
      : mode === "ultracode" ? t("Ultracode can use many more tokens.")
      : this.fast && this.dirty ? t("Fast mode may cost more.")
      : mode === "ultra" ? t("Ultra can delegate tasks.")
      : this.loading(provider) ? t("Loading models from the CLI…") : catalog?.error || placeholder)
    const label = effortLabel(this.effort)
    const hint = this.effort ? label : this.row?.defaultEffort ? t("Default") + " · " + effortLabel(this.row.defaultEffort) : ""
    const hints = items.map((_, i) => i === selected ? hint : "")
    const modes = this.showModes ? this.modes.map(value => ({
      label: effortLabel(value), selected: value === mode, available: !!this.row?.efforts.includes(value),
    })) : []
    const fast = t("Fast")
    const search = !this.query.empty
    const empty = this.providers.some(name => this.loading(name)) ? t("Loading models from the CLI…") : t("No results")
    const many = search && items.some(item => item.provider !== provider)
    const controls = this.controls
    const { levels, persistent } = controls
    const extended = this.effort === "persistent" || this.effort === "ultracode"
    const available = !!this.row?.fast
    const key = JSON.stringify([p, items, rail, provider, selected, this.first, this.rows.length, this.hover, query, title, this.active,
      this.current.model, label, hints, modes, fast, this.fast, this.dirty, this.level, empty])
    if (this.step === 2 && this.graphic.draw(this.x, this.y, this.width, this.height, key, (ctx, w, h) => {
      const left = this.rail * 9
      const top = this.header * 18
      const row = this.step * 18
      const bottom = top + this.capacity * row
      menuSurface(ctx, w, h, p.base, p.border, p.glass)
      ctx.fillStyle = p.border
      ctx.fillRect(3, top, w - 6, 1)
      ctx.fillRect(left, top, 1, bottom - top)
      ctx.fillRect(3, bottom, w - 6, 1)
      if (update) {
        roundedBox(ctx, 6, 4, w - 48, top - 8, 7, p.selected)
        ctx.fillStyle = p.accent
        ctx.font = popupFont("title")
        ctx.fillText("↑", 14, top / 2)
      } else {
        ctx.strokeStyle = p.muted
        ctx.lineWidth = 1.8
        ctx.lineCap = "round"
        ctx.beginPath()
        ctx.arc(19, 16, 6.5, 0, Math.PI * 2)
        ctx.moveTo(24, 21)
        ctx.lineTo(29, 26)
        ctx.stroke()
      }
      ctx.font = popupFont("label", !!update)
      ctx.fillStyle = update ? p.accent : search ? p.ink : p.muted
      ctx.fillText(fitGraphicText(ctx, title, w - 82), 38, top / 2)
      if (search) {
        let cells = 0
        let prefix = ""
        for (const ch of query.text) {
          cells += width(ch)
          if (cells > query.cursor) break
          prefix += ch
        }
        ctx.fillRect(Math.min(w - 40, 39 + ctx.measureText(prefix).width), 9, 1.5, 18)
      }
      settingsIcon(ctx, "close", w - 21, top / 2, p.muted)
      rail.forEach((name, i) => {
        const y = top + row * (i + 0.5)
        if (provider === name) roundedBox(ctx, 6, y - 16, left - 12, 32, 9, p.selected)
        logo(ctx, name, left / 2, y, p.ink, p.light)
      })
      if (!items.length) {
        ctx.fillStyle = p.muted
        ctx.fillText(empty, left + 14, top + row / 2)
      }
      items.forEach((item, i) => {
        const hover = this.hover === i + this.first
        const y = top + row * (i + 0.5)
        if (selected === i || hover) roundedBox(ctx, left + 3, y - 17, w - left - 8, 34, 7, selected === i ? p.selected : p.hover)
        if (many) logo(ctx, item.provider, left + 22, y, p.ink, p.light)
        const x = left + (many ? 43 : 14)
        let room = w - x - 46
        const hint = hints[i]
        if (hint) {
          ctx.font = popupFont("detail")
          ctx.fillStyle = p.muted
          const detail = fitGraphicText(ctx, hint, room * 0.48)
          const size = ctx.measureText(detail).width
          ctx.fillText(detail, w - 42 - size, y)
          room -= size + 8
        }
        ctx.font = popupFont("label", selected === i)
        ctx.fillStyle = selected === i ? p.active : item.custom ? p.muted : p.ink
        ctx.fillText(fitGraphicText(ctx, item.label, room), x, y)
        if (this.isActive(item)) check(ctx, w - 23, y, p.accent)
      })
      if (this.rows.length > this.capacity) {
        const track = bottom - top - 4
        roundedBox(ctx, w - 5, top + 2 + track * this.first / this.rows.length, 3, track * this.capacity / this.rows.length, 1.5, p.muted)
      }
      modes.forEach((item, i) => {
        const size = w / modes.length
        const x = size * i
        const y = bottom + row / 2
        const bg = item.selected ? p.accent : item.available ? p.selected : p.hover
        roundedBox(ctx, x + 5, bottom + 5, size - 10, row - 9, 8, bg)
        ctx.fillStyle = item.selected ? p.base : item.available ? p.active : p.muted
        ctx.font = popupFont("detail", item.selected)
        const text = fitGraphicText(ctx, item.label + (!item.available && !item.selected ? " ›" : ""), size - 18)
        ctx.fillText(text, x + (size - ctx.measureText(text).width) / 2, y)
      })
      const y = h - this.footer * 9
      const { start, end } = controls
      if (levels || persistent !== undefined) {
        ctx.font = popupFont("detail", true)
        ctx.fillStyle = p.ink
        ctx.fillText(fitGraphicText(ctx, label, start * 9 - 20), 12, y)
      }
      if (levels && end > start) {
        const a = (start + 0.5) * 9
        const b = (end + 0.5) * 9
        const cx = a + (b - a) * Math.min(this.level, levels) / levels
        roundedBox(ctx, a - 7, y - 6, b - a + 14, 12, 6, p.border)
        roundedBox(ctx, a - 7, y - 6, cx - a + 14, 12, 6, p.accent)
        for (let i = 0; i <= levels; i++) roundedBox(ctx, a + i * (b - a) / levels - 1.7, y - 1.7, 3.4, 3.4, 2, i <= this.level ? p.base : p.muted)
        if (!extended) {
          roundedBox(ctx, cx - 10, y - 10, 20, 20, 10, p.accent)
          roundedBox(ctx, cx - 8, y - 8, 16, 16, 8, p.base)
        }
      }
      if (persistent !== undefined) {
        const x = persistent * 9 + 16
        if (extended) roundedBox(ctx, x - 15, y - 13, 30, 26, 8, p.accent)
        ctx.save()
        ctx.textAlign = "center"
        ctx.fillStyle = extended ? p.base : p.muted
        ctx.font = popupFont("title")
        ctx.fillText("∞", x, y)
        ctx.restore()
      }
      if (available) {
        const x = controls.fast * 9
        const fg = this.fast ? p.base : p.muted
        roundedBox(ctx, x, y - 13, 76, 26, 8, this.fast ? p.accent : p.border)
        if (!this.fast) roundedBox(ctx, x + 1, y - 12, 74, 24, 7, p.base)
        ctx.strokeStyle = fg
        ctx.lineWidth = 1.7
        ctx.lineJoin = "round"
        ctx.beginPath()
        ctx.moveTo(x + 18, y - 8)
        for (const [dx, dy] of [[9, 1], [15, 1], [14, 8], [23, -2], [17, -2]] as const) ctx.lineTo(x + dx, y + dy)
        ctx.closePath()
        ctx.stroke()
        ctx.font = popupFont("detail", true)
        ctx.fillStyle = fg
        ctx.fillText(fitGraphicText(ctx, fast, 42), x + 29, y)
      }
      if (this.row) {
        const x = w - 23
        if (this.dirty) roundedBox(ctx, x - 15, y - 14, 30, 28, 10, p.accent)
        check(ctx, x, y, this.dirty ? p.base : p.muted)
      }
    }, p.outside)) {
      this._ctx.setCursorPosition(0, 0, false)
      return
    }
    this.graphic.hide()
    const bg = color(p.base)
    const fg = color(p.ink)
    const dim = color(p.muted)
    const accent = color(p.accent)
    const put = (x: number, y: number, value: string, n: number, ink = fg, back = bg) => {
      if (x >= 0 && x < this.width) text(buf, this.x + x, this.y + y, value, Math.min(n, this.width - x), ink, back)
    }
    fill(buf, this.x, this.y, this.width, this.height, bg)
    if (this.header) {
      put(1, 0, update ? "↑" : "⌕", 1, update ? accent : dim)
      put(4, 0, title, this.width - 9, update ? accent : search ? fg : dim)
      if (this.width >= 10) put(this.width - 3, 0, "×", 1, dim)
      if (search && this.width >= 12) this._ctx.setCursorPosition(this.x + 5 + query.cursor, this.y + 1, true)
      else this._ctx.setCursorPosition(0, 0, false)
    }
    const glyph = (name: string) => {
      const icon = usageIcon(name)
      return icon ? usageGlyphs[icon][0]! : " ⚇"
    }
    rail.forEach((name, i) => {
      if (!this.rail) return
      const y = this.header + i * this.step
      const icon = usageIcon(name)
      const ink = icon ? color(usageInk(icon, p.ink, p.light)) : dim
      const back = name === provider ? color(p.selected) : bg
      fill(buf, this.x, this.y + y, this.rail - 1, this.step, back)
      put(0, y, glyph(name), 2, ink, back)
      if (name === provider) put(3, y, "›", 1, accent, back)
    })
    if (!items.length) put(this.rail + 1, this.header, empty, this.width - this.rail - 1, dim)
    items.forEach((item, i) => {
      const y = this.header + i * this.step
      const back = i === selected ? color(p.selected) : this.hover === this.first + i ? color(p.hover) : bg
      fill(buf, this.x + this.rail, this.y + y, this.width - this.rail, this.step, back)
      const start = this.rail + (this.width >= 12 ? 1 : 0)
      let room = this.width - start - (this.width >= 12 ? 4 : 0)
      const hint = hints[i]
      if (hint && width(hint) <= room / 2) {
        put(start + room - width(hint), y, hint, width(hint), dim, back)
        room -= width(hint) + 1
      }
      put(start, y, (many ? glyph(item.provider) + " " : "") + item.label, room, i === selected ? color(p.active) : fg, back)
      if (this.width >= 12 && this.isActive(item)) put(this.width - 3, y, "✓", 1, accent, back)
    })
    if (!this.footer) return
    const y = this.height - this.footer
    modes.forEach((item, i) => {
      const size = this.width / modes.length
      const x = Math.ceil(size * i)
      const cells = Math.ceil(size * (i + 1)) - x
      const caption = item.label + (!item.available && !item.selected ? " ›" : "")
      const start = x + Math.max(0, Math.floor((cells - width(caption)) / 2))
      const back = item.selected ? accent : bg
      fill(buf, this.x + x, this.y + y - this.step, cells, 1, back)
      put(start, y - this.step, caption, x + cells - start, item.selected ? bg : item.available ? fg : dim, back)
    })
    if (levels || persistent !== undefined) put(1, y, label, controls.start - 2)
    if (levels && controls.end > controls.start) {
      for (let i = 0; i <= levels; i++) {
        const x = controls.start + Math.round((controls.end - controls.start) * i / levels)
        put(x, y, this.level === i ? "●" : "·", 1, this.level >= i ? accent : dim)
      }
    }
    if (persistent !== undefined && persistent > controls.start) put(persistent, y, extended ? "[∞]" : " ∞", 3, extended ? accent : dim)
    if (available && controls.fast > controls.start) put(controls.fast, y, "⚡ " + fast, controls.apply - controls.fast, this.fast ? accent : dim)
    if (this.width >= 10 && this.row) put(this.width - 3, y, "✓", 1, this.dirty ? accent : dim)
  }
}

function logo(ctx: SKRSContext2D, provider: string, x: number, y: number, ink: string, light: boolean): void {
  const icon = usageIcon(provider)
  if (icon) return usageLogo(ctx, icon, x, y, usageInk(icon, ink, light), 24)
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(0.72, 0.72)
  settingsIcon(ctx, "provider", 0, 0, ink)
  ctx.restore()
}

function check(ctx: SKRSContext2D, x: number, y: number, ink: string): void {
  ctx.strokeStyle = ink
  ctx.lineWidth = 2.2
  ctx.beginPath()
  ctx.moveTo(x - 7, y)
  ctx.lineTo(x - 2.5, y + 4.5)
  ctx.lineTo(x + 7, y - 5)
  ctx.stroke()
}
