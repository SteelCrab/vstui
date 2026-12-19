// Language features in the workbench: completion, hover, go to definition
// and references, rename, format, the problems and the servers' state.

import type { CliRenderer } from "@opentui/core"
import type {
  BufferState,
  CompletionResult,
  DiagnosticsParams,
  EditorCommand,
  LanguageServerStatus,
  LocationItem,
  LocationKind,
} from "@vstui/protocol"
import { basename, relative } from "node:path"
import { CompletionModel, CompletionWidget, isWordChar } from "./completion"
import { HoverModel, HoverWidget, type Cell } from "./hover"
import { LanguageActions } from "./language-actions"
import { LanguageProviders, bufferProvider, serverProvider, type CompletionSet, type LanguageProvider } from "./language-providers"
import type { KeyInput, LanguageCommand } from "./keymap"
import { plural, t } from "./l10n"
import type { PickerItem } from "./picker"
import { ProblemsContent, ProblemsModel, statusProblems } from "./problems"
import { RENAME_WIDTH, RenameModel, RenameWidget } from "./rename"
import type { RpcClient } from "./rpc"

/** The mouse rests this long on a symbol before its hover shows. */
export const HOVER_DELAY_MS = 500
/** Completions are asked for this long after a word char is typed. */
export const SUGGEST_DELAY_MS = 100

/** A rectangle of screen cells. */
export type Area = { x: number; y: number; width: number; height: number }

/** What the language features need from the workbench. */
export interface LanguageHost {
  tab(): BufferState | null
  buffer(id: number): BufferState | undefined
  settings(): Record<string, unknown>
  execute(command: string, args: unknown[]): void
  extensionActions(tab: BufferState): string[] | undefined
  hasSignature(tab: BufferState, ch: string): boolean
  update(state: BufferState): void
  /** Opens a file with a range of a line selected, remembering where the
   * cursor was for Go Back. */
  openAt(path: string, line: number, start: number, end: number): Promise<void>
  flash(text: string, error: boolean): void
  /** Runs a task in the input queue, after earlier ones. */
  run(task: () => Promise<void>): void
  /** Shows a list in the picker; accepting calls `accept` with an index. */
  pick(placeholder: string, items: PickerItem[], accept: (index: number) => Promise<void>): void
  /** The clipboard text, for `$CLIPBOARD` in a snippet. */
  clipboard?(): string
}

/** What Go to Definition and the like say when nothing is found. */
function notFound(kind: LocationKind): string {
  switch (kind) {
    case "definition":
      return t("No definition found")
    case "declaration":
      return t("No declaration found")
    case "typeDefinition":
      return t("No type definition found")
    case "implementation":
      return t("No implementation found")
    case "references":
      return t("No references found")
  }
}

export class LanguageUi {
  readonly actions: LanguageActions
  readonly providers = new LanguageProviders()
  readonly completion = new CompletionModel()
  readonly hover = new HoverModel()
  readonly rename = new RenameModel()
  readonly problems: ProblemsModel
  readonly problemsContent: ProblemsContent
  readonly completionWidget: CompletionWidget
  readonly hoverWidget: HoverWidget
  readonly renameWidget: RenameWidget
  servers: LanguageServerStatus[] = []
  /** The list the completion box shows, to apply an item from it. */
  private completionSet: CompletionSet | null = null
  /** Counts completion requests; an answer to an older one is dropped. */
  private completionSeq = 0
  /** Word chars typed while a completion request was out. */
  private typedSince: string | null = null
  private suggestTimer: ReturnType<typeof setTimeout> | null = null
  private hoverTimer: ReturnType<typeof setTimeout> | null = null
  private hoverSeq = 0

  constructor(
    renderer: CliRenderer,
    private readonly rpc: RpcClient,
    private readonly root: string,
    private readonly host: LanguageHost,
  ) {
    this.providers.add(serverProvider(rpc))
    this.providers.add(bufferProvider(rpc))
    this.actions = new LanguageActions(renderer, rpc, host, this.providers)
    this.problems = new ProblemsModel(root)
    this.problemsContent = new ProblemsContent(this.problems)
    this.completionWidget = new CompletionWidget(renderer, this.completion, {
      accept: (index) =>
        host.run(async () => {
          this.completion.selected = index
          await this.acceptCompletion()
        }),
    })
    this.hoverWidget = new HoverWidget(renderer, this.hover)
    this.renameWidget = new RenameWidget(renderer, this.rename)
    rpc.on("language/diagnostics", (params) => host.run(async () => this.onDiagnostics(params)))
    rpc.on("language/status", (params) =>
      host.run(async () => {
        this.servers = params.servers
      }),
    )
    rpc.on("language/message", (params) => host.run(async () => host.flash(params.text, params.error)))
    rpc.on("language/edited", (params) =>
      host.run(async () => {
        for (const state of params.buffers) host.update(state)
      }),
    )
  }

  private onDiagnostics(params: DiagnosticsParams): void {
    this.problems.set(params.path, params.problems)
    for (const state of params.buffers) this.host.update(state)
  }

  /** Whether a running server serves the tab's language: typing asks for
   * completions only then. */
  private served(tab: BufferState | null): boolean {
    if (this.alsoServes(tab)) return true
    return !!tab?.language && this.servers.some((s) => s.state === "running" && s.languages.includes(tab.language!))
  }

  /** Another source of completions for a tab, such as snippets. */
  alsoServes: (tab: BufferState | null) => boolean = () => false

  /** Shows items that came from elsewhere (a snippet choice's options) in
   * the completion list; accepting one applies it through `provider`. */
  showItems(bufferId: number, result: CompletionResult, provider: LanguageProvider): void {
    this.cancelCompletion()
    this.completionSet = { result, sources: result.items.map((_, index) => ({ provider, resultId: result.resultId, index })) }
    this.completion.set(bufferId, result, "")
  }

  /** A key while a language box is open; `true` when it took the key. */
  async key(k: KeyInput): Promise<boolean> {
    if (await this.actions.key(k, this.completion.open)) return true
    if (this.rename.open) {
      const intent = this.rename.key(k)
      if (intent === "rename") await this.doRename(this.rename.input.text.trim())
      return true
    }
    if (this.completion.open) {
      const intent = this.completion.key(k)
      if (intent === "accept") {
        await this.acceptCompletion()
        return true
      }
      if (intent === "moved") this.resolveSelected()
      if (intent) return true
    }
    if (this.hover.open) {
      if (this.hover.key(k)) return true
      // Any other key closes a hover the mouse opened, and one that is not
      // focused; the key still does what it does.
      this.closeHover()
    }
    return false
  }

  /** After an editor command: typing filters or asks for completions;
   * other commands close the boxes. */
  afterCommand(command: EditorCommand, pasted = false): void {
    const tab = this.host.tab()
    if (!pasted && command.type === "insert" && tab) return this.typed(tab, command.text)
    if (command.type === "backspace" && this.completion.open) {
      if (this.completion.backspace() && this.completion.incomplete) this.scheduleSuggest(null)
      return
    }
    if (command.type === "resize" || command.type === "scroll") return
    this.cancelCompletion()
    if (!this.hover.focused) this.closeHover()
  }

  private typed(tab: BufferState, text: string): void {
    this.closeHover()
    if (this.typedSince !== null) {
      if ([...text].every(isWordChar)) this.typedSince += text
      else this.cancelCompletion()
    }
    if (this.completion.open) {
      if (this.completion.type(text)) {
        if (this.completion.incomplete) this.scheduleSuggest(null)
        return
      }
    }
    if (!this.served(tab)) return
    const last = [...text].pop() ?? ""
    if (isWordChar(last)) {
      if (!this.completion.open && this.typedSince === null) this.scheduleSuggest(null)
      return
    }
    // The server knows its trigger chars; others get an empty list at once.
    if (text.length === 1 && /[^\s\w]/.test(text)) this.requestCompletion(text)
  }

  private scheduleSuggest(trigger: string | null): void {
    if (this.suggestTimer) clearTimeout(this.suggestTimer)
    this.suggestTimer = setTimeout(() => {
      this.suggestTimer = null
      this.host.run(async () => this.requestCompletion(trigger))
    }, SUGGEST_DELAY_MS)
  }

  /** Asks for completions without waiting: typing goes on meanwhile. */
  private requestCompletion(trigger: string | null): void {
    const tab = this.host.tab()
    if (!tab) return
    const seq = ++this.completionSeq
    this.typedSince = ""
    void this.providers
      .completion(tab, trigger)
      .then((set) =>
        this.host.run(async () => {
          if (seq !== this.completionSeq || this.host.tab()?.bufferId !== tab.bufferId) return
          const typed = this.typedSince ?? ""
          this.typedSince = null
          this.completionSet = set
          this.completion.set(tab.bufferId, set.result, typed)
          this.resolveSelected()
        }),
      )
      .catch(() => {
        if (seq === this.completionSeq) this.typedSince = null
      })
  }

  private cancelCompletion(): void {
    if (this.suggestTimer) clearTimeout(this.suggestTimer)
    this.suggestTimer = null
    this.completionSeq++
    this.typedSince = null
    this.completion.close()
  }

  private async acceptCompletion(): Promise<void> {
    const accepted = this.completion.accepted()
    const set = this.completionSet
    this.cancelCompletion()
    if (!accepted || !set) return
    const state = await this.providers.applyCompletion(set, accepted.bufferId, accepted.index, this.host.clipboard?.())
    if (state) this.host.update(state)
  }

  /** Fills in the selected item's detail, when its provider can. */
  private resolveSelected(): void {
    const set = this.completionSet
    const shown = this.completion.shown[this.completion.selected]
    if (!set || !shown || (shown.item.detail && shown.item.documentation)) return
    void this.providers.resolveCompletion(set, shown.index).then((resolved) => {
      if (!resolved) return
      this.host.run(async () => {
        if (resolved.detail) shown.item.detail = resolved.detail
        if (resolved.documentation) shown.item.documentation = resolved.documentation
      })
    })
  }

  /** Runs a language command from a key or the palette. */
  async command(command: LanguageCommand): Promise<void> {
    const tab = this.host.tab()
    switch (command) {
      case "definition":
      case "typeDefinition":
      case "implementation":
      case "references":
        if (tab) this.goTo(tab, command)
        return
      case "suggest":
        if (tab) this.requestCompletion(null)
        return
      case "hover":
        if (this.hover.open && this.hover.source === "keyboard") this.hover.focused = true
        else if (tab) this.showHover(tab, null)
        return
      case "rename":
        if (tab) await this.startRename(tab)
        return
      case "format":
        if (tab) this.host.update(await this.rpc.call("language/format", { bufferId: tab.bufferId }))
        return
      case "restart":
        await this.rpc.call("language/restart", { bufferId: tab?.bufferId ?? null })
        this.host.flash(t("Restarting language servers…"), false)
        return
      case "workspaceSymbols":
      case "symbols":
      case "back":
      case "forward":
        // The workbench handles these: they use the picker and its tabs.
        return
      default:
        if (command !== "signature") this.cancelCompletion()
        this.closeHover()
        if (tab) await this.actions.command(tab, command)
    }
  }

  /** Goes to a definition, or lists the choices; references are always
   * listed. The request does not hold up typing. */
  private goTo(tab: BufferState, kind: LocationKind): void {
    void this.providers.locations(tab, kind).then((found) =>
      this.host.run(async () => {
        if (this.host.tab()?.bufferId !== tab.bufferId) return
        if (found.length === 0) return this.host.flash(notFound(kind), false)
        if (found.length === 1 && kind !== "references") return this.open(found[0]!)
        const title = kind === "references" ? t("References ({0})", found.length) : t("Definitions ({0})", found.length)
        this.host.pick(title, found.map((l, i) => this.locationItem(l, i)), (i) => this.open(found[i]!))
      }),
    )
  }

  private open(l: LocationItem): Promise<void> {
    return this.host.openAt(l.path, l.line, l.start, l.end)
  }

  private locationItem(l: LocationItem, index: number): PickerItem {
    const name = `${basename(l.path)}:${l.line + 1}`
    const folder = relative(this.root, l.path)
    return { id: String(index), label: name, labelMatches: [], detail: `${l.preview}  ${folder}`, detailMatches: [] }
  }

  /** The hover for the primary cursor, or (from the mouse) for a cell. */
  private showHover(tab: BufferState, at: Cell | null): void {
    const seq = ++this.hoverSeq
    const cursor = tab.frame.cursors.find((c) => c.primary)
    const anchor = at ?? (cursor ? { row: cursor.row, col: cursor.col } : { row: 0, col: 0 })
    void this.providers.hover(tab, at).then((result) =>
      this.host.run(async () => {
        if (seq !== this.hoverSeq || this.host.tab()?.bufferId !== tab.bufferId) return
        if (!result.text.trim()) {
          if (!at) this.host.flash(t("No hover information."), false)
          else if (this.hover.source === "mouse") this.hover.close()
          return
        }
        this.hover.show(result, anchor, at ? "mouse" : "keyboard")
      }),
    )
  }

  /** The mouse moved over the editor: a hover shows once it rests. */
  mouseAt(cell: Cell | null): void {
    if (this.hoverTimer) clearTimeout(this.hoverTimer)
    this.hoverTimer = null
    if (!cell) {
      if (this.hover.source === "mouse") this.closeHover()
      return
    }
    this.hoverTimer = setTimeout(() => {
      this.hoverTimer = null
      this.host.run(async () => {
        const tab = this.host.tab()
        if (tab && !this.completion.open && !this.rename.open) this.showHover(tab, cell)
      })
    }, HOVER_DELAY_MS)
  }

  private closeHover(): void {
    this.hoverSeq++
    this.hover.close()
  }

  private async startRename(tab: BufferState): Promise<void> {
    const prepared = await this.rpc.call("language/prepareRename", { bufferId: tab.bufferId })
    if (prepared.error || prepared.placeholder === null) return this.host.flash(prepared.error ?? t("The element can't be renamed."), true)
    this.cancelCompletion()
    this.closeHover()
    this.rename.show(prepared.placeholder)
  }

  private async doRename(name: string): Promise<void> {
    const tab = this.host.tab()
    if (!tab) return
    const result = await this.rpc.call("language/rename", { bufferId: tab.bufferId, newName: name })
    for (const state of result.buffers) this.host.update(state)
    if (result.outside?.length) return this.host.flash(t("Skipped changes outside the workspace."), true)
    if (result.errors.length > 0) return this.host.flash(result.errors.join("; "), true)
    const files = result.buffers.length + result.files
    this.host.flash(plural(files, t("Renamed to {0} in {1} file.", name, files), t("Renamed to {0} in {1} files.", name, files)), false)
  }

  /** Closes the boxes, as the tab changed or the picker opened. */
  closeAll(): void {
    this.cancelCompletion()
    this.closeHover()
    this.actions.close()
    this.rename.open = false
  }

  /** Whether a box takes the keys. */
  hasBox(): boolean {
    return this.actions.menu.open || this.rename.open || this.completion.open || this.hover.focused
  }

  /** The status bar's problem counts: shown once a language server runs
   * or a problem is known. */
  statusProblems(): string {
    const counts = this.problems.counts()
    const known = counts.errors + counts.warnings + counts.infos > 0 || this.servers.length > 0
    return known ? statusProblems(counts) : ""
  }

  /** A dim note for the tab's language server: its work in progress, or
   * why it does not run. */
  statusHint(tab: BufferState | null): string {
    const server = tab?.language ? this.servers.find((s) => s.languages.includes(tab.language!)) : undefined
    if (!server) return ""
    if (server.progress) return `⟳ ${server.progress}`
    if (server.state === "missing") return t("{0} not found", server.name)
    if (server.state === "crashed" || server.state === "stopped") return t("{0} stopped", server.name)
    if (server.state === "starting") return t("{0} starting…", server.name)
    return ""
  }

  /** Puts the boxes next to the cursor (screen cell `cursor`) in the
   * editor's text area. */
  place(tab: BufferState | null, cursor: { x: number; y: number } | null, area: Area, editorFocused: boolean): void {
    const showing = tab !== null && cursor !== null && editorFocused
    this.completionWidget.visible = showing && this.completion.open && this.completion.bufferId === tab?.bufferId
    if (this.completionWidget.visible && cursor) this.completionWidget.place(cursor.x, cursor.y, area)
    this.renameWidget.visible = showing && this.rename.open
    if (this.renameWidget.visible && cursor) {
      this.renameWidget.width = Math.min(RENAME_WIDTH, area.width)
      this.renameWidget.left = Math.max(area.x, Math.min(cursor.x, area.x + area.width - this.renameWidget.width))
      this.renameWidget.top = cursor.y + 1 < area.y + area.height - 1 ? cursor.y + 1 : cursor.y - 2
    }
    const { menuWidget, menu, hintsWidget, hints } = this.actions
    menuWidget.visible = showing && menu.open && menu.bufferId === tab?.bufferId
    if (menuWidget.visible && cursor) menuWidget.place(cursor.x, cursor.y, area)
    hintsWidget.visible = showing && hints.open && !this.rename.open && hints.bufferId === tab?.bufferId
    if (hintsWidget.visible && cursor) {
      const list = this.completionWidget
      const avoid = list.visible ? { top: Number(list.top), height: list.height } : null
      hintsWidget.place(cursor.x, cursor.y, area, avoid)
    }
    this.hoverWidget.visible = !menu.open && !hints.open && tab !== null && this.hover.open && !this.rename.open && !this.completion.open
    if (this.hoverWidget.visible) {
      const a = this.hover.anchor
      this.hoverWidget.place(area.x + a.col, area.y + a.row, area)
    }
  }
}
