// The UI side of extensions: starts the host with the workbench, answers
// its calls (documents and files through the server, messages and pickers
// through the workbench), and keeps what the workbench shows: the
// installed extensions, status bar items and output channels.

import type { BufferState, CellPosition, CharRange, CompletionEntry, LocationKind, SettingsResult, SettingsState } from "@vstui/protocol"
import { readFileSync } from "node:fs"
import { resolve as resolvePath } from "node:path"
import type { RpcClient } from "../rpc"
import type { HostConnection, HostLauncher } from "./client"
import type { GalleryExtension } from "./gallery"
import type { EntryLike } from "../keybindings"
import type { LanguageProvider } from "../language-providers"
import {
  SERVER_PASSTHROUGH,
  type CompletionData,
  type DiagnosticData,
  type DocumentData,
  type ProviderInfo,
  type HostMethods,
  type RunKind, type HostNotifications, type ExtensionInfo, type HostState, type QuickPickItemData, type StatusItemData,
} from "./protocol"
import { Uri } from "./vscode/types"
import { extensionKeybindings, paletteClauses } from "./palette"
import type { When } from "../when"
import { openWithSystem } from "../open-external"
import { currentLocale, t } from "../l10n"

/** What the workbench shows for a host request that waits for the person. */
export type PickRequest =
  | { kind: "items"; title: string | null; placeholder: string | null; items: QuickPickItemData[]; canPickMany: boolean }
  | { kind: "input"; title: string | null; prompt: string | null; placeholder: string | null; value: string; password: boolean; message: string | null }

/** What the service needs from the workbench. */
export interface WorkbenchPort {
  /** Runs a task after the workbench's queued tasks and gives its result. */
  queue<T>(task: () => Promise<T>): Promise<T>
  flash(text: string, error: boolean): void
  /** Shows a picker; resolves with the chosen item indexes, the typed
   * text, or null when it was closed. */
  pick(request: PickRequest): Promise<number[] | string | null>
  textSize(): { width: number; height: number }
  tabs(): BufferState[]
  update(state: BufferState): void
  /** Shows a buffer in a tab (adding the tab) and focuses the editor unless `preserveFocus`. */
  showBuffer(state: BufferState, preserveFocus: boolean): Promise<void>
  clipboardRead(): string
  clipboardWrite(text: string): void
  executeBuiltin(command: string, args: unknown[]): Promise<unknown>
  builtinCommands(): string[]
  settingsChanged(result: SettingsResult): Promise<void>
  /** The installed extensions, status items or output channels changed. */
  changed(): void
  openExternal?(uri: string): boolean
  /** Workspace Trust: code from the folder may run. */
  trusted(): boolean
}

export type ExtensionsOptions = {
  launcher: HostLauncher
  extensionsDir: string
  /** How long an extension's `activate` may run before the host is checked. */
  activationMs?: number
  /** How long a command may run before the host is checked. */
  commandMs?: number
  /** How long a language provider may take before it is left out. */
  providerMs?: number
}

/** Answers that wait longer than this mean the host is stuck. */
const CALL_TIMEOUT_MS = 30_000
const SHUTDOWN_TIMEOUT_MS = 6_000
const ACTIVATION_MS = 10_000
const COMMAND_MS = 30_000
const PROVIDER_MS = 3_000
/** How many completion lists of extensions are kept for their items' insertion. */
const COMPLETION_LISTS = 4
/** A host that does not answer a check in this time is stuck. */
const PING_MS = 2_000

/** Extension code the host runs now, timed to find a host that hangs. */
type Running = { id: string; timer: ReturnType<typeof setTimeout> }

/** The URI the host knows a buffer by. */
export function bufferUri(state: { path: string; isVirtual: boolean }, virtualUris: Map<string, string>): string {
  return state.isVirtual ? (virtualUris.get(state.path) ?? Uri.from({ scheme: "untitled", path: state.path }).toString()) : Uri.file(state.path).toString()
}

export class ExtensionsService {
  state: HostState = { extensions: [], problems: [], revision: 0 }
  readonly statusItems = new Map<string, StatusItemData>()
  readonly statusMessages = new Map<number, string>()
  readonly outputs = new Map<string, string>()
  /** Output channel tabs: channel name to buffer id. */
  private readonly outputBuffers = new Map<string, number>()
  /** Buffers without a file by name (their path) to their URI. */
  private readonly virtualUris = new Map<string, string>()
  private untitled = 0
  private connection: HostConnection | null = null
  /** The host `stop` is ending, until it ended: `kill` reaches it too. */
  private ending: HostConnection | null = null
  private restarted = false
  private stopping = false
  private settings: SettingsState | null = null
  /** The last version and cursor told to the host, by buffer id. */
  private readonly told = new Map<number, { version: number; cursor: string }>()
  private activeUri: string | null = null
  /** The snippet files last sent to the server, as a key. */
  private snippetFiles = ""
  private readonly runs = new Map<number, Running>()
  /** Extensions that hung a host of this window: they stay off. */
  private readonly unresponsive = new Set<string>()
  /** Why the host was killed, said when it ends. */
  private killedFor: string | null = null
  /** The files each diagnostic collection reported problems for. */
  private readonly reported = new Map<string, Set<string>>()
  private readonly completions = new Map<number, CompletionData[]>()
  private nextCompletion = 1
  /** The host's count of symbol and folding range provider changes. */
  private providerGeneration = 0
  private providers: ProviderInfo[] = []

  private matching(kind: string, tab: BufferState): ProviderInfo[] {
    return this.providers.filter(p => p.kind === kind && (p.languages.includes("*") || p.languages.includes(tab.language ?? "plaintext")))
  }

  actionKinds(tab: BufferState): string[] | undefined {
    const actions = this.matching("codeactions", tab)
    if (!actions.length || !this.connection) return
    return actions.some(p => !p.values.length) ? [] : actions.flatMap(p => p.values)
  }

  triggersSignature(tab: BufferState, ch: string): boolean {
    return this.matching("signaturehelp", tab).some(p => p.values.includes(ch))
  }

  constructor(
    private readonly rpc: RpcClient,
    private readonly root: string,
    private readonly port: WorkbenchPort,
    private readonly options: ExtensionsOptions,
  ) {}

  /** Starts the host and loads the extensions. */
  async start(settings: SettingsState): Promise<void> {
    this.settings = settings
    const connection = this.options.launcher()
    this.connection = connection
    this.answer(connection)
    void connection.exited.then((code) => this.onExit(connection, code))
    const documents = await Promise.all(this.port.tabs().map((t) => this.data(t, true)))
    let state: HostState
    try {
      state = await connection.peer.call(
        "initialize",
        {
          root: this.root,
          extensionsDir: this.options.extensionsDir,
          settings,
          documents,
          activeUri: this.activeUri,
          unresponsive: [...this.unresponsive],
          trusted: this.port.trusted(),
          providerMs: this.providerMs(),
          locale: currentLocale(),
        },
        CALL_TIMEOUT_MS,
      )
    } catch (e) {
      // A host that does not answer is not left running.
      if (this.connection === connection) connection.kill()
      throw e
    }
    for (const tab of this.port.tabs()) this.told.set(tab.bufferId, { version: tab.version, cursor: cursorKey(tab) })
    // The server knows the extensions' settings before any `activate` reads them.
    await this.setState(state)
    await this.activate(null)
  }

  /** Starts the activations of the window's start (`null`) or of the given extensions. */
  private async activate(ids: string[] | null): Promise<void> {
    await this.outbox
    await this.host().call("extensions/activate", { ids }, CALL_TIMEOUT_MS)
  }

  /** Times extension code the host runs. When it runs too long and the host
   * does not answer a check, the host hangs: it is killed and started again
   * without that extension. */
  private onRunning(connection: HostConnection, { token, id, kind, done }: { token: number; id: string; kind: RunKind; done: boolean }): void {
    clearTimeout(this.runs.get(token)?.timer)
    this.runs.delete(token)
    if (done) return
    const limits = { activate: this.options.activationMs ?? ACTIVATION_MS, command: this.options.commandMs ?? COMMAND_MS, provider: this.providerMs() }
    const limit = limits[kind]
    const check = async (): Promise<void> => {
      if (this.connection !== connection || !this.runs.has(token)) return
      try {
        await connection.peer.call("extensions/list", {}, PING_MS)
      } catch {
        if (this.connection === connection && this.runs.has(token)) this.hung(connection, id)
        return
      }
      // It answers: the code waits for something, which is allowed.
      if (this.runs.has(token)) this.runs.set(token, { id, timer: setTimeout(() => void check(), limit) })
    }
    this.runs.set(token, { id, timer: setTimeout(() => void check(), limit) })
  }

  private providerMs(): number {
    return this.options.providerMs ?? PROVIDER_MS
  }

  private hung(connection: HostConnection, id: string): void {
    this.unresponsive.add(id.toLowerCase())
    this.killedFor = this.restarted
      ? t("Extension {0} is not responding; extensions are off until vstui starts again.", id)
      : t("Extension {0} is not responding; the extension host was restarted.", id)
    connection.kill()
  }

  private stopTimers(): void {
    for (const run of this.runs.values()) clearTimeout(run.timer)
    this.runs.clear()
  }

  /** Deactivates the extensions and ends the host. */
  async stop(): Promise<void> {
    this.stopping = true
    const connection = this.connection
    this.connection = null
    this.stopTimers()
    if (!connection) return
    this.ending = connection
    await Promise.race([connection.peer.call("shutdown", {}).catch(() => {}), Bun.sleep(SHUTDOWN_TIMEOUT_MS)])
    connection.kill()
    await Promise.race([connection.exited, Bun.sleep(1000)])
    this.ending = null
  }

  /** Ends the host at once, also one that `stop` is ending: the UI exits. */
  kill(): void {
    this.stopping = true
    this.stopTimers()
    this.connection?.kill()
    this.ending?.kill()
  }

  /** Restarts a host that ended by itself, once. */
  private onExit(connection: HostConnection, code: number | null): void {
    if (this.stopping || this.connection !== connection) return
    this.connection = null
    this.stopTimers()
    this.statusItems.clear()
    this.statusMessages.clear()
    this.clearDiagnostics()
    const killedFor = this.killedFor
    this.killedFor = null
    if (this.restarted) {
      this.port.flash(killedFor ?? t("The extension host stopped (code {0}). Extensions are off until vstui starts again.", String(code)), true)
      this.state = { extensions: this.state.extensions.map((e) => ({ ...e, active: false })), problems: this.state.problems, revision: this.state.revision }
      this.port.changed()
      return
    }
    this.restarted = true
    this.state = { ...this.state, revision: 0 }
    this.port.flash(killedFor ?? t("The extension host stopped (code {0}). Restarting it.", String(code)), true)
    void this.start(this.settings!).catch((e: unknown) => this.port.flash(t("The extension host did not restart: {0}", message(e)), true))
  }

  /** Messages to the host go out in order: a document's opening waits
   * for its text, and what comes after waits for the opening. */
  private outbox: Promise<void> = Promise.resolve()

  private send(message: () => Promise<void> | void): void {
    this.outbox = this.outbox.then(message).catch(() => {})
  }

  private notify<M extends keyof HostNotifications>(method: M, params: HostNotifications[M]): void {
    this.send(() => this.connection?.peer.notify(method, params))
  }

  private host(): HostConnection["peer"] {
    if (!this.connection) throw new Error(t("The extension host is not running."))
    return this.connection.peer
  }

  get running(): boolean {
    return this.connection !== null
  }

  // What the workbench asks for

  extensions(): ExtensionInfo[] {
    return this.state.extensions
  }

  /** Contributed commands of enabled extensions, with the English title
   * (from package.nls.json) when the display language shows another. */
  commands(): { command: string; title: string; english?: string }[] {
    return this.state.extensions
      .filter((e) => e.enabled)
      .flatMap((e) =>
        e.commands.map((c) => {
          const title = c.category ? `${c.category}: ${c.title}` : c.title
          return c.english ? { command: c.command, title, english: c.english } : { command: c.command, title }
        }),
      )
  }

  /** The keybindings of enabled extensions, in VS Code's format; a
   * command's `enablement` joins the `when` of its keys. */
  keybindings(): EntryLike[] {
    return extensionKeybindings(this.state.extensions)
  }

  /** When the palette lists the commands of enabled extensions; see `paletteClauses`. */
  paletteClauses(): Map<string, When> {
    if (this.clauses?.state !== this.state) this.clauses = { state: this.state, clauses: paletteClauses(this.state.extensions) }
    return this.clauses.clauses
  }

  /** `paletteClauses` of the state it was made from. */
  private clauses: { state: HostState; clauses: Map<string, When> } | null = null

  /** Runs a command in the host; the answer does not hold up the workbench. */
  async execute(command: string, args: unknown[] = []): Promise<void> {
    await this.outbox
    await this.host().call("commands/execute", { command, args })
  }

  async installVsix(path: string): Promise<string> {
    const result = await this.host().call("extensions/installVsix", { path }, CALL_TIMEOUT_MS)
    // A new install gets a new chance, also after a hang.
    this.unresponsive.delete(result.id.toLowerCase())
    await this.setState(result.state)
    await this.activate([result.id])
    return result.id
  }

  async installGallery(namespace: string, name: string): Promise<string> {
    const result = await this.host().call("extensions/installGallery", { namespace, name }, 5 * CALL_TIMEOUT_MS)
    this.unresponsive.delete(result.id.toLowerCase())
    await this.setState(result.state)
    await this.activate([result.id])
    return result.id
  }

  search(query: string): Promise<GalleryExtension[]> {
    return this.host().call("extensions/search", { query }, CALL_TIMEOUT_MS)
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    await this.setState(await this.host().call("extensions/setEnabled", { id, enabled }, CALL_TIMEOUT_MS))
    if (enabled) await this.activate([id])
  }

  async uninstall(id: string): Promise<void> {
    await this.setState(await this.host().call("extensions/uninstall", { id }, CALL_TIMEOUT_MS))
  }

  /** Takes a new list of extensions: their settings go to the server. */
  /** States apply one after another, so a caller that waits for one also
   * waits for the settings an earlier one gave the server. */
  private applying: Promise<void> = Promise.resolve()

  private setState(state: HostState): Promise<void> {
    const next = this.applying.then(() => this.applyState(state))
    this.applying = next.catch(() => {})
    return next
  }

  private async applyState(state: HostState): Promise<void> {
    if (state.revision < this.state.revision) return
    const before = JSON.stringify(this.state.extensions.filter((e) => e.enabled).map((e) => e.settings))
    this.state = state
    const enabled = state.extensions.filter((e) => e.enabled)
    for (const [id, item] of this.statusItems) if (!enabled.some((e) => e.key === item.extension)) this.statusItems.delete(id)
    await this.contributeSnippets(enabled)
    if (JSON.stringify(enabled.map((e) => e.settings)) !== before) {
      const result = await this.rpc.call("settings/contribute", { settings: enabled.flatMap((e) => e.settings) })
      this.settingsChanged(result.state)
      await this.port.settingsChanged(result)
    }
    this.port.changed()
  }

  /** Sends the enabled extensions' snippet files (`contributes.snippets`)
   * to the server when the list changed. */
  private async contributeSnippets(enabled: ExtensionInfo[]): Promise<void> {
    const entries = enabled.flatMap((e) =>
      e.snippets.flatMap((s) => {
        const entry = s as { language?: unknown; path?: unknown }
        if (typeof entry?.path !== "string") return []
        const language = typeof entry.language === "string" ? entry.language : undefined
        return [{ extension: e.displayName || e.name, language, file: resolvePath(e.path, entry.path) }]
      }),
    )
    const key = JSON.stringify(entries)
    if (key === this.snippetFiles) return
    this.snippetFiles = key
    const files = entries.flatMap(({ extension, language, file }) => {
      try {
        return [{ extension, language, text: readFileSync(file, "utf8") }]
      } catch {
        return []
      }
    })
    await this.rpc.call("snippets/contribute", { files }).catch(() => {})
  }

  // What happened in the workbench

  settingsChanged(state: SettingsState): void {
    this.settings = state
    this.notify("configuration/changed", { settings: state })
  }

  opened(state: BufferState): void {
    if (!this.connection) return
    this.told.set(state.bufferId, { version: state.version, cursor: cursorKey(state) })
    this.send(async () => this.connection?.peer.notify("documents/opened", await this.data(state, true)))
  }

  closed(state: BufferState): void {
    this.told.delete(state.bufferId)
    const name = [...this.outputBuffers].find(([, id]) => id === state.bufferId)?.[0]
    if (name !== undefined) this.outputBuffers.delete(name)
    this.notify("documents/closed", { uri: this.uri(state) })
  }

  saved(state: BufferState): void {
    this.notify("documents/saved", { uri: this.uri(state) })
  }

  /** A new state of a buffer: tells the host of text and cursor changes. */
  updated(state: BufferState, active: boolean): void {
    const told = this.told.get(state.bufferId)
    if (!told || !this.connection) return
    const cursor = cursorKey(state)
    if (told.version !== state.version) this.notify("documents/changed", { uri: this.uri(state), version: state.version })
    if (told.cursor !== cursor && active) this.notify("editor/selection", { uri: this.uri(state) })
    this.told.set(state.bufferId, { version: state.version, cursor })
  }

  activeChanged(state: BufferState | null): void {
    const uri = state ? this.uri(state) : null
    if (uri === this.activeUri) return
    this.activeUri = uri
    this.notify("editor/active", { uri })
  }

  filesChanged(paths: string[]): void {
    this.notify("files/changed", { paths })
  }

  trustChanged(trusted: boolean): void {
    this.notify("workspace/trustChanged", { trusted })
  }

  // Language features of extensions

  /** The extensions' hover, definition and completion providers, for the
   * workbench's language features; their results join the language servers'. */
  languageProvider(): LanguageProvider {
    return {
      hover: async (tab, at) => {
        const answer = await this.askProviders("languages/hover", tab, at)
        const text = (answer?.result ?? []).filter((t) => t.trim() !== "").join("\n\n")
        return text ? { text, markdown: true } : null
      },
      locations: async (tab, kind) => this.definitions(tab, kind),
      completion: async (tab) => {
        const answer = await this.askProviders("languages/completion", tab, null)
        if (!answer || answer.result.length === 0) return null
        const resultId = this.nextCompletion++
        this.completions.set(resultId, answer.result)
        this.completions.delete(resultId - COMPLETION_LISTS)
        return { resultId, items: answer.result.map(completionEntry), isIncomplete: false, prefix: answer.prefix }
      },
      applyCompletion: (bufferId, resultId, index, clipboard) => this.applyCompletion(bufferId, resultId, index, clipboard),
      documentSymbols: async (tab) => {
        const symbols = await this.askDocument("languages/documentSymbols", tab)
        return symbols && symbols.length > 0 ? symbols : null
      },
      foldingRanges: (tab) => this.askDocument("languages/foldingRanges", tab),
      codeActions: async (tab, ask) => {
        if (!this.actionKinds(tab)) return null
        const params = { ...await this.context(tab), ...ask }
        return this.host().call("languages/codeActions", params, this.providerMs() + PING_MS)
      },
      applyCodeAction: async (resultId, index, allowOutside) => {
        const action = await this.host().call("languages/resolveAction", { resultId, index }, this.providerMs() + PING_MS)
        if (!action) throw new Error(t("No code actions available."))
        const edit = action.edit ? await this.rpc.call("language/applyWorkspaceEdit", { edit: action.edit, allowOutside })
          : { errors: [], buffers: [], files: 0 }
        return { edit, command: action.command }
      },
      signatureHelp: async (tab, ask) => {
        if (!this.matching("signaturehelp", tab).length) return null
        return this.host().call("languages/signatureHelp", { ...await this.context(tab), ...ask }, this.providerMs() + PING_MS)
      },
      documentHighlights: async tab => {
        if (!this.matching("documenthighlight", tab).length) return null
        return this.host().call("languages/highlights", await this.context(tab), this.providerMs() + PING_MS)
      },
      selectionRanges: async tab => {
        if (!this.matching("selectionrange", tab).length) return null
        const result = await this.host().call("languages/selections", await this.context(tab), this.providerMs() + PING_MS)
        return result?.ranges ? { selections: result.selections, ranges: result.ranges } : null
      },
      workspaceSymbols: async query => {
        if (!this.providers.some(p => p.kind === "workspacesymbol")) return null
        await this.outbox
        return this.host().call("languages/workspaceSymbols", { query }, this.providerMs() + PING_MS)
      },
      resolveWorkspaceSymbol: async (resultId, index) =>
        this.host().call("languages/resolveSymbol", { resultId, index }, this.providerMs() + PING_MS),
      formatRange: (tab, range) => this.format(tab, { range: range ?? undefined }),
      formatOnType: (tab, ch) => this.format(tab, { ch }),
    }
  }

  private async context(tab: BufferState) {
    await this.outbox
    const { selections } = await this.rpc.call("buffer/text", { bufferId: tab.bufferId, includeText: false })
    return { uri: this.uri(tab), selections }
  }

  private async format(tab: BufferState, ask: { range?: CharRange; ch?: string }) {
    const kind = ask.ch ? "ontypeformattingedit" : "documentrangeformattingedit"
    if (!this.matching(kind, tab).some(p => !ask.ch || p.values.includes(ask.ch))) return null
    const edits = await this.host().call("languages/format", { ...await this.context(tab), ...ask }, this.providerMs() + PING_MS)
    if (!edits) return null
    if (!edits.length) return tab
    return this.rpc.call("buffer/edit", { bufferId: tab.bufferId, edits })
  }

  /** Changes when extensions register or dispose symbol and folding range
   * providers: the window asks for them again. */
  providersKey(): string {
    return String(this.providerGeneration)
  }

  /** Asks the host's providers about a whole document; `null` when no
   * host runs, or no provider takes the document. */
  private async askDocument<M extends "languages/documentSymbols" | "languages/foldingRanges">(
    method: M,
    tab: BufferState,
  ): Promise<HostMethods[M]["result"] | null> {
    const connection = this.connection
    if (!connection) return null
    // The host has the text the person sees before it is asked.
    await this.outbox
    return connection.peer.call(method, { uri: this.uri(tab) } as HostMethods[M]["params"], this.providerMs() + PING_MS)
  }

  /** Asks the host's providers about a buffer at its cursor or a cell; `null`
   * when no host runs or the cell has no text. A provider that does not
   * answer in time is left out (the host's limit); a host that does not
   * answer at all gives nothing. */
  private async askProviders<M extends "languages/hover" | "languages/completion" | "languages/definition">(
    method: M,
    tab: BufferState,
    at: CellPosition | null,
  ): Promise<{ result: HostMethods[M]["result"]; prefix: string } | null> {
    const connection = this.connection
    if (!connection) return null
    const where = await this.rpc.call("language/position", at ? { bufferId: tab.bufferId, at } : { bufferId: tab.bufferId })
    if (!where.position) return null
    // The host has the text the person sees before it is asked.
    await this.outbox
    const params = { uri: this.uri(tab), line: where.position.line, character: where.position.character }
    const result = await connection.peer.call(method, params as HostMethods[M]["params"], this.providerMs() + PING_MS)
    return { result, prefix: where.prefix }
  }

  private async definitions(tab: BufferState, kind: LocationKind) {
    if (kind !== "definition") return []
    const answer = await this.askProviders("languages/definition", tab, null)
    if (!answer || answer.result.length === 0) return []
    return (await this.rpc.call("language/describeLocations", { locations: answer.result })).locations
  }

  /** Puts an item of an extension's list in place of the word before the
   * cursor; the server turns a snippet into text. */
  private async applyCompletion(bufferId: number, resultId: number, index: number, clipboard?: string): Promise<BufferState> {
    const item = this.completions.get(resultId)?.[index]
    if (!item) throw new Error(t("The completion list is gone."))
    const params = { bufferId, text: item.insertText, snippet: item.snippet }
    return this.rpc.call("language/insertCompletion", clipboard === undefined ? params : { ...params, clipboard })
  }

  /** A diagnostic collection's problems for a document, to the server,
   * which shows them with the language servers' problems. */
  private async setDiagnostics(owner: string, uri: string, diagnostics: DiagnosticData[]): Promise<void> {
    const parsed = Uri.parse(uri)
    // Problems belong to files; documents without one have none.
    if (parsed.scheme !== "file") return
    const path = parsed.fsPath
    const paths = this.reported.get(owner) ?? new Set<string>()
    if (diagnostics.length > 0) paths.add(path)
    else paths.delete(path)
    if (paths.size > 0) this.reported.set(owner, paths)
    else this.reported.delete(owner)
    const list = diagnostics.map((d) => ({
      range: d.range,
      severity: d.severity,
      message: d.message,
      ...(d.source === null ? {} : { source: d.source }),
      ...(d.code === null ? {} : { code: d.code }),
    }))
    await this.rpc.call("language/setDiagnostics", { source: owner, path, diagnostics: list })
  }

  /** Takes away the problems of a host that ended. */
  private clearDiagnostics(): void {
    const reported = [...this.reported]
    this.reported.clear()
    for (const [owner, paths] of reported) {
      for (const path of paths) void this.rpc.call("language/setDiagnostics", { source: owner, path, diagnostics: [] }).catch(() => {})
    }
  }

  /** Opens an output channel's text in a read-only tab. */
  async showOutput(name: string): Promise<void> {
    const text = this.outputs.get(name) ?? ""
    const open = this.outputBuffers.get(name)
    const tab = this.port.tabs().find((t) => t.bufferId === open)
    if (tab) return this.port.showBuffer(tab, false)
    const path = t("Output - {0}", name)
    this.virtualUris.set(path, Uri.from({ scheme: "output", path: name }).toString())
    const state = await this.rpc.call("buffer/openVirtual", { name: path, text, language: null, readOnly: true, ...this.port.textSize() })
    this.outputBuffers.set(name, state.bufferId)
    await this.port.showBuffer(state, false)
  }

  // Calls from the host

  private uri(state: { path: string; isVirtual: boolean }): string {
    return bufferUri(state, this.virtualUris)
  }

  private async data(state: BufferState, includeText: boolean): Promise<DocumentData> {
    const text = await this.rpc.call("buffer/text", { bufferId: state.bufferId, includeText })
    return {
      uri: this.uri(state),
      path: state.path,
      serverLanguage: text.language,
      languageId: text.languageId,
      language: null,
      version: text.version,
      dirty: text.dirty,
      eol: text.eol,
      isUntitled: state.isVirtual,
      ...(text.text === null ? {} : { text: text.text }),
      selections: text.selections,
    }
  }

  /** The buffer of a URI: an open tab, else the file opened without a tab. */
  private async buffer(uri: string): Promise<BufferState> {
    const parsed = Uri.parse(uri)
    if (parsed.scheme !== "file") {
      const name = [...this.virtualUris].find(([, u]) => u === uri)?.[0]
      const tab = this.port.tabs().find((t) => t.isVirtual && t.path === name)
      if (tab) return tab
      const id = this.hidden.get(uri)
      if (id === undefined) throw new Error(`${uri} is closed`)
      return this.rpc.call("buffer/command", { bufferId: id, command: { type: "scroll", lines: 0 } })
    }
    const path = parsed.fsPath
    const tab = this.port.tabs().find((t) => t.path === path)
    if (tab) return tab
    return this.rpc.call("buffer/open", { path, ...this.port.textSize() })
  }

  /** Untitled buffers that have no tab yet, by URI. */
  private readonly hidden = new Map<string, number>()

  private answer(connection: HostConnection): void {
    const peer = connection.peer
    const port = this.port
    peer.handle("window/message", async ({ severity, message: text, items }) => {
      if (items.length === 0) {
        port.flash(text, severity === "error")
        return null
      }
      const choice = await port.pick({ kind: "items", title: text, placeholder: null, items: items.map((label) => ({ label })), canPickMany: false })
      return Array.isArray(choice) ? (choice[0] ?? null) : null
    })
    peer.handle("window/quickPick", async ({ items, canPickMany, placeHolder, title }) => {
      const choice = await port.pick({ kind: "items", title, placeholder: placeHolder, items, canPickMany })
      return Array.isArray(choice) ? choice : null
    })
    peer.handle("window/inputBox", async (p) => {
      const choice = await port.pick({ kind: "input", title: p.title, prompt: p.prompt, placeholder: p.placeHolder, value: p.value, password: p.password, message: p.validationMessage })
      return typeof choice === "string" ? choice : null
    })
    peer.handle("window/showDocument", ({ uri, selection, preserveFocus }) =>
      port.queue(async () => {
        let state = await this.buffer(uri)
        this.hidden.delete(uri)
        if (selection) state = await this.rpc.call("buffer/select", { bufferId: state.bufferId, selections: [selection] })
        await port.showBuffer(state, preserveFocus)
        return null
      }),
    )
    peer.handle("documents/open", ({ uri }) => port.queue(async () => this.data(await this.buffer(uri), true)))
    peer.handle("documents/openUntitled", ({ content, language }) =>
      port.queue(async () => {
        const name = `Untitled-${++this.untitled}`
        const uri = Uri.from({ scheme: "untitled", path: name }).toString()
        this.virtualUris.set(name, uri)
        const state = await this.rpc.call("buffer/openVirtual", { name, text: content, language, readOnly: false, ...port.textSize() })
        this.hidden.set(uri, state.bufferId)
        return { ...(await this.data(state, true)), language }
      }),
    )
    peer.handle("documents/get", ({ uri, includeText }) => {
      // Providers can run during an editor command. A read of its open
      // document must not wait for that same command to finish.
      const open = port.tabs().find(t => this.uri(t) === uri)
      if (open) return this.data(open, includeText)
      return port.queue(async () => this.data(await this.buffer(uri), includeText))
    })
    peer.handle("documents/edit", ({ uri, edits }) =>
      port.queue(async () => {
        const state = await this.rpc.call("buffer/edit", { bufferId: (await this.buffer(uri)).bufferId, edits })
        port.update(state)
        this.told.set(state.bufferId, { version: state.version, cursor: cursorKey(state) })
        return this.data(state, true)
      }),
    )
    peer.handle("documents/save", ({ uri }) =>
      port.queue(async () => {
        try {
          const state = await this.rpc.call("buffer/save", { bufferId: (await this.buffer(uri)).bufferId })
          port.update(state)
          return true
        } catch (e) {
          port.flash(message(e), true)
          return false
        }
      }),
    )
    peer.handle("editor/select", ({ uri, selections }) =>
      port.queue(async () => {
        const state = await this.rpc.call("buffer/select", { bufferId: (await this.buffer(uri)).bufferId, selections })
        this.told.set(state.bufferId, { version: state.version, cursor: cursorKey(state) })
        port.update(state)
        return null
      }),
    )
    peer.handle("editor/reveal", ({ uri, line }) =>
      port.queue(async () => {
        port.update(await this.rpc.call("buffer/reveal", { bufferId: (await this.buffer(uri)).bufferId, line }))
        return null
      }),
    )
    peer.handle("server/call", async ({ method, params }) => {
      if (!SERVER_PASSTHROUGH.includes(method)) throw new Error(`${method} is not open to extensions`)
      const result = await this.rpc.call(method, params as never)
      if (method === "settings/update") await port.queue(() => port.settingsChanged(result as SettingsResult))
      return result
    })
    peer.handle("env/clipboardRead", async () => port.clipboardRead())
    peer.handle("env/clipboardWrite", async ({ text }) => {
      port.clipboardWrite(text)
      return null
    })
    peer.handle("env/openExternal", async ({ uri }) => (port.openExternal ?? openWithSystem)(uri))
    peer.handle("commands/builtin", ({ command, args }) => port.queue(() => port.executeBuiltin(command, args)))
    peer.handle("commands/builtinList", async () => port.builtinCommands())

    peer.on("statusBar/update", (item) => {
      this.statusItems.set(item.id, item)
      port.changed()
    })
    peer.on("statusBar/remove", ({ id }) => {
      this.statusItems.delete(id)
      port.changed()
    })
    peer.on("window/statusMessage", ({ id, text }) => {
      if (text === null) this.statusMessages.delete(id)
      else this.statusMessages.set(id, text)
      port.changed()
    })
    peer.on("output/update", ({ name, text }) => {
      this.outputs.set(name, text)
      const id = this.outputBuffers.get(name)
      if (id !== undefined) {
        void port.queue(async () => port.update(await this.rpc.call("buffer/setText", { bufferId: id, text }))).catch(() => this.outputBuffers.delete(name))
      }
      port.changed()
    })
    peer.on("output/show", ({ name }) => void port.queue(() => this.showOutput(name)).catch((e: unknown) => port.flash(message(e), true)))
    peer.on("output/remove", ({ name }) => {
      this.outputs.delete(name)
      port.changed()
    })
    peer.on("extensions/changed", (state) => void this.setState(state).catch((e: unknown) => port.flash(message(e), true)))
    peer.on("extensions/error", ({ message: text }) => port.flash(text, true))
    peer.on("extensions/running", (run) => this.onRunning(connection, run))
    peer.on("languages/providers", ({ generation, providers }) => {
      if (this.connection !== connection) return
      this.providers = providers
      this.providerGeneration = generation
      port.changed()
    })
    peer.on("languages/diagnostics", ({ owner, uri, diagnostics }) => {
      if (this.connection !== connection) return
      void this.setDiagnostics(owner, uri, diagnostics).catch((e: unknown) => port.flash(message(e), true))
    })
  }
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** An extension's completion item as the completion list shows it. */
function completionEntry(item: CompletionData): CompletionEntry {
  return {
    label: item.label,
    // VS Code's kinds count from 0, LSP's from 1.
    kind: item.kind === null ? 0 : item.kind + 1,
    ...(item.detail ? { detail: item.detail } : {}),
    ...(item.documentation ? { documentation: item.documentation } : {}),
    filterText: item.label,
    sortText: item.label,
    insertText: item.insertText,
    preselect: false,
  }
}

function cursorKey(state: BufferState): string {
  return `${state.cursorLine}:${state.cursorCol}:${state.cursorCount}`
}
