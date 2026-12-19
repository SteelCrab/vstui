import type { CliRenderer } from "@opentui/core"
import type { BufferState, CharRange, EditorCommand, HighlightItem, LanguageServerStatus } from "@vstui/protocol"
import { CodeActionMenuModel, CodeActionMenuWidget, bulbActions, kindIn } from "./code-actions"
import type { LightBulb } from "./editor-view"
import type { KeyInput, LanguageCommand } from "./keymap"
import type { LanguageHost } from "./language"
import type { CodeActionSet, LanguageProviders } from "./language-providers"
import { t } from "./l10n"
import type { RpcClient } from "./rpc"
import { SignatureHelpModel, SignatureHelpWidget } from "./signature-help"
import { plainName } from "./symbols"

const ACTION_KINDS = {
  quickFix: "",
  autoFix: "quickfix",
  refactor: "refactor",
  sourceAction: "source",
  organizeImports: "source.organizeImports",
  fixAll: "source.fixAll",
}
type ActionCommand = keyof typeof ACTION_KINDS

/** Save once for each requested kind, without applying a parent's fixes twice. */
export function saveActions(value: unknown): { kinds: string[]; excluded: string[] } {
  const entries = value && typeof value === "object" ? Object.entries(value) : []
  const excluded = entries.filter(([, v]) => v === false || v === "never").map(([kind]) => kind)
  const kinds = entries.filter(([k, v]) => k && (v === true || v === "explicit" || v === "always")).map(([k]) => k)
  const enabled = kinds.filter(k => !excluded.some(e => kindIn(k, e)) && !kinds.some(p => p !== k && kindIn(k, p)))
  enabled.sort((a, b) => Number(kindIn(b, "source.fixAll")) - Number(kindIn(a, "source.fixAll")))
  return { kinds: enabled, excluded }
}

function cursorKey(tab: BufferState): string {
  return [tab.bufferId, tab.version, tab.cursorLine, tab.cursorCol, tab.cursorCount, tab.selection?.startLine, tab.selection?.start].join("/")
}

type SelectionSteps = { key: string; chains: CharRange[][]; depth: number }

/** One sequence per active editor. Never reuse answers from an earlier cursor or document. */
export class LanguageActions {
  readonly menu = new CodeActionMenuModel()
  readonly hints = new SignatureHelpModel()
  readonly menuWidget: CodeActionMenuWidget
  readonly hintsWidget: SignatureHelpWidget
  private actions: CodeActionSet | null = null
  private menuCursor = ""
  private steps: SelectionSteps | null = null
  private hintSeq = 0
  private hintPending = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private last = ""
  private bulbPreferred: boolean | null = null
  private bufferId: number | null = null

  constructor(
    renderer: CliRenderer,
    private readonly rpc: RpcClient,
    private readonly host: LanguageHost,
    private readonly providers: LanguageProviders,
  ) {
    this.menuWidget = new CodeActionMenuWidget(renderer, this.menu, {
      apply: row => host.run(async () => {
        if (this.menu.select(row)) await this.accept()
      }),
    })
    this.hintsWidget = new SignatureHelpWidget(renderer, this.hints)
  }

  close(): void {
    this.hintSeq++
    this.hintPending = false
    this.hints.close()
    this.menu.close()
    this.actions = null
  }

  dispose(): void {
    this.close()
    this.last = ""
    if (this.timer) clearTimeout(this.timer)
  }

  async key(k: KeyInput, completion: boolean): Promise<boolean> {
    if (this.menu.open) {
      if (this.menu.key(k) === "apply") await this.accept()
      return true
    }
    if (this.hints.key(k, completion)) {
      if (!this.hints.open) this.close()
      return true
    }
    if (this.hintPending && k.name === "escape" && !completion) {
      this.close()
      return true
    }
    return false
  }

  kinds(tab: BufferState | null, servers: LanguageServerStatus[]): string[] | undefined {
    if (!tab || tab.readOnly) return
    const kinds = this.host.extensionActions(tab)
    const all = servers.filter(s => s.state === "running" && s.languages.includes(tab.language ?? "") && s.providers?.includes("codeActionProvider"))
    if (!all.length) return kinds
    if (kinds?.length === 0 || all.some(s => !s.codeActionKinds?.length)) return []
    return [...(kinds ?? []), ...all.flatMap(s => s.codeActionKinds ?? [])]
  }

  /** Schedule read-only requests after the cursor rests. Scroll and resize
   * only change the gutter row, not the underlying symbol. */
  follow(tab: BufferState | null, providers: string, canAct: boolean): LightBulb | null {
    const settings = this.host.settings()
    const light = settings["editor.lightbulb.enabled"]
    const highlight = settings["editor.occurrencesHighlight"] !== "off"
    const row = tab?.frame.cursors.find(c => c.primary)?.row
    if (this.bufferId !== (tab?.bufferId ?? null)) {
      this.close()
      this.steps = null
      this.bufferId = tab?.bufferId ?? null
    }
    if (this.menu.open && (!tab || cursorKey(tab) !== this.menuCursor)) this.close()
    const code = row !== undefined && !!tab?.frame.lines[row]?.text.trim()
    const bulb = canAct && light !== "off" && (light === "on" || code)
    const key = tab ? [cursorKey(tab), providers, highlight, bulb, tab.problem].join("|") : ""
    if (key !== this.last) {
      this.last = key
      this.bulbPreferred = null
      if (this.timer) clearTimeout(this.timer)
      if (tab) {
        this.timer = setTimeout(() => {
          this.timer = null
          if (key !== this.last) return
          const matches = highlight ? this.providers.documentHighlights(tab) : Promise.resolve([])
          void matches.then(items => this.host.run(async () => {
            if (this.last === key) await this.setHighlights(tab, items)
          }))
          if (!bulb || this.menu.open) return
          void this.providers.codeActions(tab, { trigger: "auto" }).then(set => this.host.run(async () => {
            if (key !== this.last) return
            const choices = bulbActions(set.actions)
            this.bulbPreferred = choices.length ? choices.some(a => a.preferred) : null
          }))
        }, 250)
      }
    }
    return row === undefined || this.bulbPreferred === null ? null : { row, autoFix: this.bulbPreferred }
  }

  private async setHighlights(tab: BufferState, highlights: HighlightItem[]): Promise<void> {
    const { bufferId, version } = tab
    this.host.update(await this.rpc.call("buffer/setHighlights", { bufferId, version, highlights }))
  }

  private async select(tab: BufferState, expand: boolean): Promise<void> {
    if (this.steps?.key !== cursorKey(tab)) {
      if (!expand) return
      const result = await this.providers.selectionRanges(tab)
      if (!result?.selections.length) return
      const chains = result.selections.map((s, i) => [s, ...(result.ranges[i] ?? [])])
      this.steps = { key: cursorKey(tab), chains, depth: 0 }
    }
    const steps = this.steps
    const depth = steps.depth + (expand ? 1 : -1)
    if (depth < 0 || steps.chains.every(chain => depth >= chain.length)) return
    const ranges = steps.chains.map(chain => chain[Math.min(depth, chain.length - 1)]!)
    const state = await this.rpc.call("buffer/command", { bufferId: tab.bufferId, command: { type: "selectRanges", ranges } })
    steps.depth = depth
    steps.key = cursorKey(state)
    this.host.update(state)
  }

  private requestHints(tab: BufferState, triggerCharacter?: string): void {
    const seq = ++this.hintSeq
    const retrigger = this.hints.open || this.hintPending
    this.hintPending = true
    const ask = { retrigger, ...(triggerCharacter ? { triggerCharacter } : {}), ...(this.hints.open ? { activeSignature: this.hints.index } : {}) }
    void this.providers.signatureHelp(tab, ask).then(help => this.host.run(async () => {
      if (seq !== this.hintSeq) return
      this.hintPending = false
      const active = this.host.tab()
      if (!help || !active || cursorKey(tab) !== cursorKey(active)) return this.hints.close()
      this.hints.cycle = this.host.settings()["editor.parameterHints.cycle"] !== false
      this.hints.show(tab.bufferId, help, tab.frame.cursors.find(c => c.primary) ?? { row: 0, col: 0 })
    }))
  }

  async afterCommand(command: EditorCommand, paste: boolean, before: BufferState): Promise<void> {
    if (command.type === "resize" || command.type === "scroll" || command.type === "scrollTo") return
    if (this.menu.open) this.close()
    this.steps = null
    let tab = this.host.tab()
    if (!tab) return
    const settings = this.host.settings()
    if (paste && (command.type === "paste" || command.type === "insert")) {
      this.close()
      if (settings["editor.formatOnPaste"] && tab.cursorCount === 1 && command.text) {
        const lines = command.text.replace(/\r\n/g, "\n").split("\n")
        const selection = before.selection
        if (!selection) return
        const { startLine } = selection
        const wholeLine = command.type === "paste" && command.linewise && startLine === selection.endLine && selection.start === selection.end
        const start = wholeLine ? 0 : selection.start
        const endLine = startLine + lines.length - 1
        const end = [...lines.at(-1)!].length + (lines.length === 1 ? start : 0)
        const range = { startLine, start, endLine, end }
        const state = await this.providers.formatRange(tab, range)
        if (state) this.host.update(state)
      }
      return
    }
    const ch = command.type === "insert" ? command.text : command.type === "newline" ? "\n" : undefined
    if (ch && settings["editor.formatOnType"] && tab.cursorCount === 1) {
      const state = await this.providers.formatOnType(tab, ch)
      if (state) {
        tab = state
        this.host.update(state)
      }
    }
    if (this.hints.open || this.hintPending || (ch && settings["editor.parameterHints.enabled"] !== false && this.host.hasSignature(tab, ch))) {
      this.requestHints(tab, ch)
    }
  }

  async command(tab: BufferState, command: LanguageCommand): Promise<void> {
    switch (command) {
      case "signature":
        return this.requestHints(tab)
      case "expand":
      case "shrink":
        return this.select(tab, command === "expand")
      case "highlightNext":
      case "highlightPrev":
        if (this.host.settings()["editor.occurrencesHighlight"] === "off") return
        await this.setHighlights(tab, await this.providers.documentHighlights(tab))
        this.host.update(await this.rpc.call("buffer/command", { bufferId: tab.bufferId, command: { type: "moveToHighlight", forward: command === "highlightNext" } }))
        return
      case "formatSelection": {
        if (tab.readOnly) return
        const state = await this.providers.formatRange(tab, null)
        if (state) this.host.update(state)
        else this.host.flash(t("No formatter available."), false)
        return
      }
      default:
        if (command in ACTION_KINDS && !tab.readOnly) await this.show(tab, command as ActionCommand)
    }
  }

  private async show(tab: BufferState, command: ActionCommand): Promise<void> {
    this.close()
    const kind = ACTION_KINDS[command]
    const set = await this.providers.codeActions(tab, { trigger: "invoke", ...(kind ? { only: [kind] } : {}) })
    const choices: CodeActionSet = { actions: [], sources: [] }
    for (const [i, action] of set.actions.entries()) {
      if (kind ? !kindIn(action.kind, kind) : kindIn(action.kind, "source") || kindIn(action.kind, "refactor")) continue
      if (command === "autoFix" && !action.preferred) continue
      choices.actions.push(action)
      choices.sources.push(set.sources[i]!)
    }
    if (!choices.actions.length) return this.host.flash(t("No code actions available."), false)
    if (command === "autoFix" || command === "organizeImports" || command === "fixAll") {
      const first = choices.actions.findIndex(a => !a.disabled)
      if (first >= 0) return this.apply(choices, first)
    }
    this.menuCursor = cursorKey(tab)
    this.actions = choices
    this.menu.show(tab.bufferId, choices.actions, tab.frame.cursors.find(c => c.primary) ?? { row: 0, col: 0 })
  }

  private async accept(): Promise<void> {
    const selected = this.menu.current()
    const actions = this.actions
    if (!selected || selected.action.disabled || !actions) return
    this.close()
    await this.apply(actions, selected.index)
  }

  private async apply(set: CodeActionSet, index: number, allowOutside = false, saving = false): Promise<void> {
    const result = await this.providers.applyCodeAction(set, index, allowOutside)
    if (!result) return
    const { edit, command } = result
    if (edit.outside?.length) {
      if (saving || allowOutside) return this.host.flash(t("Skipped changes outside the workspace."), true)
      const paths = edit.outside.map(plainName).join(", ")
      const labels = [t("Cancel"), t("Apply")]
      this.host.pick(t("Apply changes outside the workspace? {0}", paths), labels.map((label, i) => ({ id: String(i), label, labelMatches: [] })), async i => {
        if (i === 1) await this.apply(set, index, true)
      })
      return
    }
    for (const state of edit.buffers) this.host.update(state)
    if (edit.errors.length) return this.host.flash(edit.errors.map(plainName).join("; "), true)
    if (command) this.host.execute(command.command, command.arguments)
  }

  /** Limit the wait for providers. Once an edit starts, finish it before
   * saving so a slow action cannot change the document after a save. */
  async beforeSave(tab: BufferState): Promise<void> {
    const { kinds, excluded } = saveActions(this.host.settings()["editor.codeActionsOnSave"])
    const deadline = Date.now() + 2000
    for (const kind of kinds) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), remaining) })
      const range = { startLine: 0, start: 0, endLine: tab.frame.lineCount, end: 0 }
      const request = this.providers.codeActions(tab, { trigger: "auto", only: [kind], range })
      const set = await Promise.race([request, timeout]).finally(() => clearTimeout(timer))
      if (!set) break
      for (const [i, action] of set.actions.entries()) {
        if (Date.now() >= deadline) break
        if (action.disabled || !kindIn(action.kind, kind) || excluded.some(k => kindIn(action.kind, k))) continue
        await this.apply(set, i, false, true)
        tab = this.host.buffer(tab.bufferId) ?? tab
      }
    }
  }
}
