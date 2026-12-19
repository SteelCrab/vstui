// The extension host: loads extensions, starts them on their activation
// events, and gives them the `vscode` API. It runs as a process of its own
// (see `main` below and `client.ts`), so an extension that throws or loops
// cannot stop the UI.

import type { SettingsState, TextChange, TextSelection } from "@vstui/protocol"
import { createHash, randomUUID } from "node:crypto"
import { createRequire } from "node:module"
import { existsSync, readFileSync } from "node:fs"
import { join, sep } from "node:path"
import { currentLocale, loadLocale, t } from "../l10n"
import { MAX_FOLDING_RANGES, MAX_SYMBOL_DEPTH, MAX_SYMBOLS } from "../symbols"
import { EditorProviders } from "./editor-providers"
import { Gallery, DEFAULT_GALLERY } from "./gallery"
import { knownLanguages, languageIdOf } from "./languages"
import { contributedSettings, runsUntrusted, type ExtensionManifest, type LanguageContribution } from "./manifest"
import { Peer } from "./peer"
import type {
  CompletionData,
  DiagnosticData,
  DocumentData,
  ExtensionInfo,
  FoldingRangeData,
  HostInit,
  HostMethods,
  HostNotifications,
  HostState,
  LocationData,
  RunKind,
  SymbolData,
  UiMethods,
  UiNotifications,
} from "./protocol"
import { Memento, SecretFile } from "./storage"
import { ExtensionStore, type InstalledExtension } from "./store"
import { createVscodeApi, type VscodeApi } from "./vscode/api"
import { changedKeys, type ConfigSource } from "./vscode/configuration"
import { HostDocument, HostEditor, toSelection, type DocumentOwner } from "./vscode/documents"
import { installVscodeModule } from "./vscode/module"
import { Disposable, EventEmitter, Position, Uri } from "./vscode/types"
import { readZip } from "./zip"

export type HostPeer = Peer<UiMethods, HostMethods, UiNotifications, HostNotifications>

type Disposer = { dispose(): unknown }

/** An extension and what it holds while it runs. */
export type LoadedExtension = {
  installed: InstalledExtension
  state: "inactive" | "active" | "failed"
  activating: Promise<void> | null
  module: { activate?: (context: unknown) => unknown; deactivate?: () => unknown } | null
  exports: unknown
  context: { subscriptions: Disposer[] } | null
  error: string | null
  /** Commands, status bar items, listeners and providers it made. */
  owned: Set<Disposer>
}

export type Provider = { kind: string; selector: unknown; provider: unknown; values: string[]; owner: string | null }

/** How long `onStartupFinished` waits for `*` activations, and quitting for `deactivate`. */
const ACTIVATE_WAIT_MS = 10_000
const DEACTIVATE_WAIT_MS = 5_000

const settle = (promise: unknown, ms: number) =>
  Promise.race([Promise.resolve(promise).catch(() => {}), new Promise((resolve) => setTimeout(resolve, ms).unref?.())])

/** The activation error of an extension that hung an earlier host. */
const NOT_RESPONDING = "not responding"

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Why a command of an extension that waits for trust does not run. */
const restrictedMessage = () => t("This extension is disabled in Restricted Mode. Trust the folder to use it.")

/** An extension's l10n bundle: its messages and its file. */
export type L10nBundle = { contents: Record<string, string> | undefined; path: string | undefined }

const NO_BUNDLE: L10nBundle = { contents: undefined, path: undefined }

/** Reads `bundle.l10n.<locale>.json`, else that of the locale's language,
 * from the extension's `l10n` folder (`folder` as package.json gives it).
 * Its texts are the extension's own, as its code: `vscode.l10n.t` returns
 * them as they are, line breaks and tabs included, as VS Code does. */
function readL10nBundle(path: string, folder: unknown, locale: string): L10nBundle {
  if (locale === "en" || typeof folder !== "string" || !folder) return NO_BUNDLE
  const dir = join(path, folder)
  // The folder is the extension's own: a path out of it is not read.
  if (!(dir + sep).startsWith(path + sep)) return NO_BUNDLE
  const language = locale.split("-")[0]!
  const file = [locale, language].map((id) => join(dir, `bundle.l10n.${id}.json`)).find((f) => existsSync(f))
  if (!file) return NO_BUNDLE
  try {
    const json: unknown = JSON.parse(readFileSync(file, "utf8"))
    if (typeof json !== "object" || json === null || Array.isArray(json)) return NO_BUNDLE
    const contents: Record<string, string> = {}
    for (const [key, value] of Object.entries(json)) {
      const text = typeof value === "string" ? value : typeof value === "object" && value !== null && typeof value.message === "string" ? value.message : undefined
      if (text !== undefined) contents[key] = text
    }
    return { contents, path: file }
  } catch {
    return NO_BUNDLE
  }
}

export class ExtensionHost implements DocumentOwner, ConfigSource {
  root = ""
  store: ExtensionStore | null = null
  readonly extensions = new Map<string, LoadedExtension>()
  readonly commands = new Map<string, { callback: (...args: unknown[]) => unknown; owner: string | null }>()
  readonly documents = new Map<string, HostDocument>()
  readonly editors = new Map<string, HostEditor>()
  readonly providers = new Set<Provider>()
  /** Counts changes to the symbol and folding range providers. */
  private providerGeneration = 0
  readonly diagnostics = new Map<string, Map<string, unknown[]>>()
  activeUri: string | null = null
  private revision = 0
  /** The manifests whose warnings are in the log, as `key@version`. */
  private readonly warned = new Set<string>()
  private trusted = true
  /** Extensions whose activation waits for the folder's trust. */
  private readonly waitingForTrust = new Set<LoadedExtension>()
  private providerMs = 3000
  /** The display language: `vscode.env.language`. */
  locale = "en"
  /** Each extension's l10n bundle for `locale`, by its folder. */
  private readonly bundles = new Map<string, L10nBundle>()
  settingsState: SettingsState | null = null
  readonly sessionId = randomUUID()
  machineId = ""
  /** Resolves when the startup activations are done. */
  started: Promise<void> = Promise.resolve()

  readonly onDidOpenTextDocument = new EventEmitter<HostDocument>()
  readonly onDidCloseTextDocument = new EventEmitter<HostDocument>()
  readonly onDidChangeTextDocument = new EventEmitter<unknown>()
  readonly onDidSaveTextDocument = new EventEmitter<HostDocument>()
  readonly onDidChangeActiveTextEditor = new EventEmitter<HostEditor | undefined>()
  readonly onDidChangeTextEditorSelection = new EventEmitter<unknown>()
  readonly onDidChangeConfiguration = new EventEmitter<{ affectsConfiguration(section: string): boolean }>()
  readonly onDidChangeExtensions = new EventEmitter<void>()
  readonly onDidChangeDiagnostics = new EventEmitter<{ uris: Uri[] }>()
  readonly onDidGrantWorkspaceTrust = new EventEmitter<void>()
  readonly onFilesChanged = new EventEmitter<string[]>()

  readonly api: VscodeApi
  private secrets: SecretFile | null = null
  private syncing = new Map<string, Promise<void>>()

  constructor(readonly ui: HostPeer) {
    this.api = createVscodeApi(this)
    EventEmitter.onSubscribe = (d) => this.track(d)
    ui.handle("initialize", (p) => this.initialize(p))
    ui.handle("extensions/list", () => this.state())
    ui.handle("extensions/activate", ({ ids }) => this.startActivations(ids))
    ui.handle("extensions/installVsix", ({ path }) => this.install(readFileSync(path), "vsix"))
    ui.handle("extensions/installGallery", async ({ namespace, name }) => {
      const { bytes } = await this.gallery().downloadLatest(namespace, name)
      return this.install(bytes, "gallery")
    })
    ui.handle("extensions/search", ({ query }) => this.gallery().search(query, 30))
    ui.handle("extensions/setEnabled", ({ id, enabled }) => this.setEnabled(id, enabled))
    ui.handle("extensions/uninstall", ({ id }) => this.uninstall(id))
    ui.handle("commands/execute", async ({ command, args }) => {
      await this.synced()
      await this.activateByEvent(`onCommand:${command}`)
      if (!this.commands.has(command) && this.contributors(command).some((e) => this.restricted(e))) throw new Error(restrictedMessage())
      const owner = this.commands.get(command)?.owner
      const ext = owner ? this.extensions.get(owner) : undefined
      const done = ext ? await this.running(ext, "command") : () => {}
      try {
        await this.executeCommand(command, args)
      } finally {
        done()
      }
      return null
    })
    ui.handle("languages/completion", (p) => this.completion(p.uri, new Position(p.line, p.character)))
    ui.handle("languages/hover", (p) => this.hover(p.uri, new Position(p.line, p.character)))
    ui.handle("languages/definition", (p) => this.definition(p.uri, new Position(p.line, p.character)))
    ui.handle("languages/diagnostics", () => this.allDiagnostics())
    ui.handle("languages/documentSymbols", (p) => this.documentSymbols(p.uri))
    ui.handle("languages/foldingRanges", (p) => this.foldingRanges(p.uri))
    new EditorProviders(this).register(ui)
    ui.handle("shutdown", async () => {
      await this.deactivateAll()
      return null
    })
    ui.on("documents/opened", (data) => void this.documentOpened(data))
    ui.on("documents/closed", ({ uri }) => this.documentClosed(uri))
    ui.on("documents/changed", ({ uri, version }) => this.documentChanged(uri, version))
    ui.on("documents/saved", ({ uri }) => void this.documentSaved(uri))
    ui.on("editor/active", ({ uri }) => this.setActive(uri))
    ui.on("editor/selection", ({ uri }) => void this.selectionChanged(uri))
    ui.on("configuration/changed", ({ settings }) => this.applySettings(settings))
    ui.on("files/changed", ({ paths }) => this.onFilesChanged.fire(paths))
    ui.on("workspace/trustChanged", ({ trusted }) => this.setTrusted(trusted))
  }

  // Lifecycle

  async initialize(init: HostInit): Promise<HostState> {
    installVscodeModule(this.api)
    this.root = init.root
    this.locale = init.locale
    // The host's own messages; a host in the UI's process has them already.
    if (currentLocale() !== init.locale) loadLocale(init.locale)
    this.store = new ExtensionStore(init.extensionsDir, init.locale)
    this.secrets = new SecretFile(join(init.extensionsDir, ".storage", "secrets.json"))
    this.machineId = createHash("sha256").update(`${init.extensionsDir}`).digest("hex")
    this.settingsState = init.settings
    this.trusted = init.trusted
    this.providerMs = init.providerMs
    this.reload()
    for (const id of init.unresponsive) {
      const ext = this.extensions.get(id.toLowerCase())
      if (ext) ext.error = NOT_RESPONDING
    }
    for (const data of init.documents) this.register(data)
    this.activeUri = init.activeUri
    return this.state()
  }

  private runs = 0

  /** Tells the UI that extension code starts, so it can time it; the
   * function returned tells it that the code ended. A turn of the event loop
   * sends the notice before code that may never give the loop back. */
  private async running(ext: LoadedExtension, kind: RunKind): Promise<() => void> {
    const token = ++this.runs
    const id = ext.installed.manifest.id
    this.ui.notify("extensions/running", { token, id, kind, done: false })
    await Bun.sleep(0)
    return () => this.ui.notify("extensions/running", { token, id, kind, done: true })
  }

  /** Starts activations without waiting for them; see `extensions/activate`. */
  private startActivations(ids: string[] | null): null {
    const chosen = ids?.map((id) => this.extensions.get(id.toLowerCase())).filter((e): e is LoadedExtension => e !== undefined)
    this.started = this.startup(chosen)
    return null
  }

  /** Activates what starts with the window: `*`, `workspaceContains:`,
   * `onLanguage:` of open documents, then `onStartupFinished`. */
  private async startup(only?: LoadedExtension[]): Promise<void> {
    // A turn of the event loop first, so the answer to the call goes out.
    await Bun.sleep(0)
    const enabled = (only ?? [...this.extensions.values()]).filter((e) => e.installed.enabled)
    await Promise.all(enabled.map((e) => settle(this.activateIfStarting(e), ACTIVATE_WAIT_MS)))
    await Promise.all(enabled.filter((e) => this.events(e).includes("onStartupFinished")).map((e) => this.activate(e)))
  }

  /** Activates an extension whose events say it starts now. */
  private async activateIfStarting(ext: LoadedExtension): Promise<void> {
    const events = this.events(ext)
    if (events.includes("*")) return this.activate(ext)
    const languages = new Set([...this.documents.values()].map((d) => d.languageId))
    if (events.some((e) => e.startsWith("onLanguage:") && languages.has(e.slice("onLanguage:".length)))) return this.activate(ext)
    for (const event of events.filter((e) => e.startsWith("workspaceContains:"))) {
      const found = (await this.ui.call("server/call", { method: "files/find", params: { include: event.slice(18), exclude: null, maxResults: 1 } })) as {
        paths: string[]
      }
      if (found.paths.length > 0) return this.activate(ext)
    }
  }

  /** It does not run in Restricted Mode, and the folder is not trusted. */
  private restricted(ext: LoadedExtension): boolean {
    return !this.trusted && !runsUntrusted(ext.installed.manifest)
  }

  /** Enabled extensions that contribute `command`. */
  private contributors(command: string): LoadedExtension[] {
    return [...this.extensions.values()].filter((e) => e.installed.enabled && e.installed.manifest.commands.some((c) => c.command === command))
  }

  private events(ext: LoadedExtension): string[] {
    return ext.installed.manifest.activationEvents
  }

  /** Reads the extensions folder again; running extensions stay. */
  private reload(): void {
    if (!this.store) return
    const installed = this.store.list()
    for (const item of installed) {
      this.logWarnings(item.manifest)
      const known = this.extensions.get(item.manifest.key)
      if (known) known.installed = item
      else this.extensions.set(item.manifest.key, { installed: item, state: "inactive", activating: null, module: null, exports: undefined, context: null, error: null, owned: new Set() })
    }
    for (const key of [...this.extensions.keys()]) if (!installed.some((i) => i.manifest.key === key)) this.extensions.delete(key)
  }

  /** Logs what is wrong in a manifest, once for each version of it. */
  private logWarnings(manifest: ExtensionManifest): void {
    const version = `${manifest.key}@${manifest.version}`
    if (this.warned.has(version)) return
    this.warned.add(version)
    for (const warning of manifest.warnings) console.error(`Extension '${manifest.id}': ${warning}`)
  }

  state(): HostState {
    const extensions: ExtensionInfo[] = [...this.extensions.values()].map((e) => {
      const m = e.installed.manifest
      return {
        id: m.id,
        key: m.key,
        name: m.name,
        displayName: m.displayName,
        publisher: m.publisher,
        version: m.version,
        description: m.description,
        path: m.path,
        enabled: e.installed.enabled,
        active: e.state === "active",
        source: e.installed.source,
        activationError: e.error,
        restricted: e.installed.enabled && e.state !== "active" && this.restricted(e),
        commands: m.commands,
        commandPalette: m.commandPalette,
        keybindings: m.keybindings,
        settings: contributedSettings(m),
        languages: m.languages,
        themes: m.themes,
        snippets: m.snippets,
        grammars: m.grammars,
      }
    })
    return { extensions, problems: this.store?.problems ?? [], revision: ++this.revision }
  }

  private changed(): void {
    this.ui.notify("extensions/changed", this.state())
    this.onDidChangeExtensions.fire()
  }

  private find(id: string): LoadedExtension {
    const ext = this.extensions.get(id.toLowerCase())
    if (!ext) throw new Error(t("Extension '{0}' is not installed.", id))
    return ext
  }

  private gallery(): Gallery {
    const url = this.settingsState?.effective["extensions.gallery.serviceUrl"]
    return new Gallery(typeof url === "string" && url ? url : DEFAULT_GALLERY)
  }

  // Install, enable, disable, uninstall

  private async install(bytes: Uint8Array, source: "vsix" | "gallery"): Promise<{ id: string; state: HostState }> {
    const store = this.store!
    const zipManifest = peekManifest(bytes)
    const old = zipManifest ? this.extensions.get(zipManifest.toLowerCase()) : undefined
    if (old) await this.deactivate(old)
    const installed = store.installVsix(bytes, source)
    this.reload()
    this.extensions.get(installed.manifest.key)!.error = null
    this.changed()
    return { id: installed.manifest.id, state: this.state() }
  }

  private async setEnabled(id: string, enabled: boolean): Promise<HostState> {
    const ext = this.find(id)
    if (!enabled) await this.deactivate(ext)
    this.store!.setEnabled(id, enabled)
    this.reload()
    if (ext.error !== NOT_RESPONDING) ext.error = null
    this.changed()
    return this.state()
  }

  private async uninstall(id: string): Promise<HostState> {
    const ext = this.find(id)
    await this.deactivate(ext)
    this.store!.uninstall(id)
    this.reload()
    this.changed()
    return this.state()
  }

  // Activation

  async activate(ext: LoadedExtension): Promise<void> {
    if (ext.state === "active" || !ext.installed.enabled || !ext.installed.manifest.main) return
    // It starts once the folder is trusted.
    if (this.restricted(ext)) {
      this.waitingForTrust.add(ext)
      return
    }
    // It hung an earlier host of this window.
    if (ext.error === NOT_RESPONDING) return
    if (ext.activating) return ext.activating
    ext.activating = this.load(ext).finally(() => {
      ext.activating = null
    })
    return ext.activating
  }

  private async load(ext: LoadedExtension): Promise<void> {
    const manifest = ext.installed.manifest
    const deps = manifest.packageJSON.extensionDependencies
    for (const dep of Array.isArray(deps) ? deps : []) {
      const other = typeof dep === "string" ? this.extensions.get(dep.toLowerCase()) : undefined
      if (other && other !== ext) await this.activate(other)
    }
    const done = await this.running(ext, "activate")
    try {
      const mod = createRequire(import.meta.path)(manifest.main!) as LoadedExtension["module"]
      ext.module = mod
      const context = this.context(ext)
      ext.context = context
      ext.exports = typeof mod?.activate === "function" ? await mod.activate(context) : undefined
      ext.state = "active"
      ext.error = null
    } catch (e) {
      ext.state = "failed"
      ext.error = message(e)
      console.error(`Activating extension '${manifest.id}' failed:`, e)
      this.ui.notify("extensions/error", { id: manifest.id, message: t("Activating extension '{0}' failed: {1}", manifest.id, message(e)) })
    }
    done()
    this.changed()
  }

  /** Activates every enabled extension that waits for `event`. */
  async activateByEvent(event: string): Promise<void> {
    const waiting = [...this.extensions.values()].filter((e) => e.installed.enabled && e.state !== "active" && this.events(e).includes(event))
    await Promise.all(waiting.map((e) => this.activate(e)))
  }

  /** Calls `deactivate`, then disposes what the extension made, and
   * forgets its modules so enabling it again loads them afresh. */
  async deactivate(ext: LoadedExtension): Promise<void> {
    if (ext.activating) await settle(ext.activating, ACTIVATE_WAIT_MS)
    if (ext.state === "inactive") return
    if (ext.state === "active") {
      try {
        await settle(ext.module?.deactivate?.(), DEACTIVATE_WAIT_MS)
      } catch (e) {
        console.error(e)
      }
    }
    for (const d of [...(ext.context?.subscriptions ?? []), ...ext.owned]) {
      try {
        d?.dispose()
      } catch (e) {
        console.error(e)
      }
    }
    ext.owned.clear()
    const require = createRequire(import.meta.path)
    const folder = ext.installed.manifest.path + sep
    for (const key of Object.keys(require.cache)) if (key.startsWith(folder)) delete require.cache[key]
    ext.state = "inactive"
    ext.module = null
    ext.exports = undefined
    ext.context = null
    this.changed()
  }

  async deactivateAll(): Promise<void> {
    await Promise.all([...this.extensions.values()].map((e) => this.deactivate(e)))
  }

  /** The extension whose code is calling: that of the stack's topmost
   * frame in an extension's folder, so an extension that calls another's
   * API does not take its place. Of nested folders, the deepest wins. */
  callerExtension(): LoadedExtension | null {
    const limit = Error.stackTraceLimit
    Error.stackTraceLimit = 200
    const stack = new Error().stack ?? ""
    Error.stackTraceLimit = limit
    const extensions = [...this.extensions.values()].sort((a, b) => b.installed.manifest.path.length - a.installed.manifest.path.length)
    for (const frame of stack.split("\n")) {
      const ext = extensions.find((e) => frame.includes(e.installed.manifest.path + sep))
      if (ext) return ext
    }
    return null
  }

  /** The l10n bundle of an extension in the display language: the
   * `bundle.l10n.<locale>.json` (or that of its language) in the folder its
   * package.json names as `l10n`. English, and an extension without one,
   * has none; a file that cannot be read gives none. */
  l10nBundle(ext: LoadedExtension | null): L10nBundle {
    if (!ext) return NO_BUNDLE
    const m = ext.installed.manifest
    const known = this.bundles.get(m.path)
    if (known) return known
    const bundle = readL10nBundle(m.path, m.packageJSON.l10n, this.locale)
    this.bundles.set(m.path, bundle)
    return bundle
  }

  /** Remembers a disposable of the calling extension, to dispose it when
   * the extension stops. */
  track<T extends Disposer>(d: T): T {
    this.callerExtension()?.owned.add(d)
    return d
  }

  private context(ext: LoadedExtension): { subscriptions: Disposer[] } & Record<string, unknown> {
    const m = ext.installed.manifest
    const storage = join(this.store!.root, ".storage")
    const workspace = createHash("sha256").update(this.root).digest("hex").slice(0, 16)
    const uri = Uri.file(m.path)
    return {
      subscriptions: [],
      extensionPath: m.path,
      extensionUri: uri,
      asAbsolutePath: (rel: string) => join(m.path, rel),
      globalState: new Memento(join(storage, "state", "global", `${m.key}.json`)),
      workspaceState: new Memento(join(storage, "state", "workspace", workspace, `${m.key}.json`)),
      secrets: this.secrets!.storage(m.key),
      storageUri: Uri.file(join(storage, "workspaceStorage", workspace, m.key)),
      storagePath: join(storage, "workspaceStorage", workspace, m.key),
      globalStorageUri: Uri.file(join(storage, "globalStorage", m.key)),
      globalStoragePath: join(storage, "globalStorage", m.key),
      logUri: Uri.file(join(storage, "logs", m.key)),
      logPath: join(storage, "logs", m.key),
      extensionMode: 1,
      extension: this.extensionObject(ext),
      environmentVariableCollection: environmentVariables(),
      languageModelAccessInformation: { onDidChange: new EventEmitter<void>().event, canSendRequest: () => undefined },
    }
  }

  /** VS Code's `Extension` object. */
  extensionObject(ext: LoadedExtension): Record<string, unknown> {
    const host = this
    const m = ext.installed.manifest
    return {
      id: m.id,
      extensionUri: Uri.file(m.path),
      extensionPath: m.path,
      extensionKind: 1,
      packageJSON: m.packageJSON,
      get isActive() {
        return ext.state === "active"
      },
      get exports() {
        return ext.exports
      },
      activate: async () => {
        await host.activate(ext)
        return ext.exports
      },
    }
  }

  // Commands

  registerCommand(id: string, callback: (...args: unknown[]) => unknown): Disposable {
    if (this.commands.has(id)) throw new Error(`command '${id}' already exists`)
    const owner = this.callerExtension()
    this.commands.set(id, { callback, owner: owner?.installed.manifest.key ?? null })
    const d = new Disposable(() => {
      if (this.commands.get(id)?.callback === callback) this.commands.delete(id)
    })
    owner?.owned.add(d)
    return d
  }

  /** Runs an extension's command, activating it first, else a built-in one. */
  async executeCommand(id: string, args: unknown[]): Promise<unknown> {
    await this.synced()
    await this.activateByEvent(`onCommand:${id}`)
    const command = this.commands.get(id)
    if (command) return command.callback(...args)
    return this.ui.call("commands/builtin", { command: id, args: jsonSafe(args) as unknown[] })
  }

  // Documents

  languageId(path: string, serverLanguage: string | null): string {
    return languageIdOf(path, serverLanguage, this.contributedLanguages())
  }

  contributedLanguages(): LanguageContribution[] {
    return [...this.extensions.values()].filter((e) => e.installed.enabled).flatMap((e) => e.installed.manifest.languages)
  }

  knownLanguages(): string[] {
    return knownLanguages([...this.contributedLanguages(), ...[...this.documents.values()].map((d) => ({ id: d.languageId, extensions: [], filenames: [] }))])
  }

  /** The host's document for what the UI sent, made when new. */
  register(data: DocumentData): HostDocument {
    let doc = this.documents.get(data.uri)
    if (!doc) {
      const uri = Uri.parse(data.uri)
      const language = data.isUntitled ? (data.language ?? "plaintext") : (data.languageId ?? this.languageId(data.path, data.serverLanguage))
      doc = new HostDocument(this, uri, language, data.isUntitled)
      this.documents.set(data.uri, doc)
      this.editors.set(data.uri, new HostEditor(this, doc))
    }
    doc.apply(data)
    if (data.selections.length > 0) this.editors.get(data.uri)!.selections = data.selections.map(toSelection)
    return doc
  }

  private async documentOpened(data: DocumentData): Promise<void> {
    const fresh = !this.documents.has(data.uri)
    const doc = this.register(data)
    if (data.text === undefined) await this.refresh(data.uri)
    if (!fresh) return
    this.onDidOpenTextDocument.fire(doc)
    // Let the editor that shows it become active first, as in VS Code.
    await Bun.sleep(0)
    await this.activateByEvent(`onLanguage:${doc.languageId}`)
  }

  private documentClosed(uri: string): void {
    const doc = this.documents.get(uri)
    if (!doc) return
    this.documents.delete(uri)
    this.editors.delete(uri)
    doc.isClosed = true
    if (this.activeUri === uri) this.setActive(null)
    this.onDidCloseTextDocument.fire(doc)
  }

  /** Reads a document's text and selections again, after the reads
   * before it; fires the change event when the text changed. */
  refresh(uri: string): Promise<void> {
    const task = (this.syncing.get(uri) ?? Promise.resolve())
      .then(async () => {
        const doc = this.documents.get(uri)
        if (!doc) return
        const data = await this.ui.call("documents/get", { uri, includeText: true })
        const editor = this.editors.get(uri)
        if (editor) editor.selections = data.selections.map(toSelection)
        this.applyText(doc, data)
      })
      .catch((e: unknown) => console.error(`Reading ${uri} failed:`, e))
    this.syncing.set(uri, task)
    void task.then(() => {
      if (this.syncing.get(uri) === task) this.syncing.delete(uri)
    })
    return task
  }

  /** Takes new text and fires the change event when it changed. */
  private applyText(doc: HostDocument, data: DocumentData): void {
    const before = doc.text
    const oldEnd = doc.positionAt(before.length)
    if (!doc.apply(data)) return
    const range = new this.api.Range(0, 0, oldEnd.line, oldEnd.character)
    this.onDidChangeTextDocument.fire({ document: doc, contentChanges: [{ range, rangeOffset: 0, rangeLength: before.length, text: doc.text }], reason: undefined })
  }

  /** Waits for the document reads in flight, so extensions see the text the person sees. */
  async synced(): Promise<void> {
    while (this.syncing.size > 0) await Promise.all(this.syncing.values())
  }

  private documentChanged(uri: string, version: number): void {
    const doc = this.documents.get(uri)
    if (doc && doc.version !== version) void this.refresh(uri)
  }

  private async documentSaved(uri: string): Promise<void> {
    const doc = this.documents.get(uri)
    if (!doc) return
    doc.apply(await this.ui.call("documents/get", { uri, includeText: false }))
    this.onDidSaveTextDocument.fire(doc)
  }

  private setActive(uri: string | null): void {
    if (this.activeUri === uri) return
    this.activeUri = uri
    this.onDidChangeActiveTextEditor.fire(this.activeEditor())
  }

  activeEditor(): HostEditor | undefined {
    return this.activeUri ? this.editors.get(this.activeUri) : undefined
  }

  private async selectionChanged(uri: string): Promise<void> {
    const editor = this.editors.get(uri)
    if (!editor) return
    const data = await this.ui.call("documents/get", { uri, includeText: false })
    editor.selections = data.selections.map(toSelection)
    this.onDidChangeTextEditorSelection.fire({ textEditor: editor, selections: editor.selections, kind: undefined })
  }

  /** Opens a document by URI; the UI opens its buffer without a tab. */
  async openDocument(uri: Uri): Promise<HostDocument> {
    const key = uri.toString()
    const known = this.documents.get(key)
    if (known) return known
    if (uri.scheme !== "file") throw new Error(`cannot open ${key}: vstui opens file: URIs only`)
    const data = await this.ui.call("documents/open", { uri: key })
    const fresh = !this.documents.has(data.uri)
    const doc = this.register(data)
    if (fresh) {
      this.onDidOpenTextDocument.fire(doc)
      void this.activateByEvent(`onLanguage:${doc.languageId}`)
    }
    return doc
  }

  async openUntitled(content: string, language: string | null): Promise<HostDocument> {
    const data = await this.ui.call("documents/openUntitled", { content, language })
    const doc = this.register(data)
    this.onDidOpenTextDocument.fire(doc)
    return doc
  }

  async saveDocument(doc: HostDocument): Promise<boolean> {
    const ok = await this.ui.call("documents/save", { uri: doc.uri.toString() })
    if (ok) await this.documentSaved(doc.uri.toString())
    return ok
  }

  async editDocument(doc: HostDocument, edits: TextChange[]): Promise<boolean> {
    try {
      const uri = doc.uri.toString()
      const data = await this.ui.call("documents/edit", { uri, edits })
      const editor = this.editors.get(uri)
      if (editor) editor.selections = data.selections.map(toSelection)
      this.applyText(doc, data)
      return true
    } catch (e) {
      console.error(`Edit of ${doc.uri.toString()} failed:`, e)
      return false
    }
  }

  selectInEditor(doc: HostDocument, selections: TextSelection[]): void {
    void this.ui.call("editor/select", { uri: doc.uri.toString(), selections }).catch((e) => console.error(e))
  }

  revealInEditor(doc: HostDocument, line: number): void {
    void this.ui.call("editor/reveal", { uri: doc.uri.toString(), line }).catch((e) => console.error(e))
  }

  editorOptions(): { tabSize: number; insertSpaces: boolean } {
    const e = this.settingsState?.effective
    return { tabSize: typeof e?.["editor.tabSize"] === "number" ? e["editor.tabSize"] : 4, insertSpaces: e?.["editor.insertSpaces"] !== false }
  }

  /** Whether the workspace is trusted, for `workspace.isTrusted`. */
  workspaceTrusted(): boolean {
    return this.trusted
  }

  /** Takes the folder's trust. Granting it fires `onDidGrantWorkspaceTrust`
   * and starts the extensions that waited for it. */
  private setTrusted(trusted: boolean): void {
    const granted = trusted && !this.trusted
    this.trusted = trusted
    this.changed()
    if (!granted) return
    this.onDidGrantWorkspaceTrust.fire()
    const waiting = [...this.waitingForTrust]
    this.waitingForTrust.clear()
    for (const ext of waiting) void this.activate(ext).then(() => this.changed())
  }

  // Configuration

  settings(): SettingsState | null {
    return this.settingsState
  }

  defaults(): Record<string, unknown> {
    return Object.assign({}, ...[...this.extensions.values()].filter((e) => e.installed.enabled).map((e) => e.installed.manifest.defaults))
  }

  async write(key: string, value: unknown, global: boolean): Promise<void> {
    if (!this.settingsState?.schema.some((s) => s.key === key)) {
      throw new Error(`Unable to write ${key}: vstui keeps only settings of the kinds its SETTINGS view edits.`)
    }
    const result = (await this.ui.call("server/call", {
      method: "settings/update",
      params: { scope: global ? "user" : "workspace", key, value: value === undefined ? null : value },
    })) as { state: SettingsState; error: string | null }
    if (result.error) throw new Error(result.error)
    this.applySettings(result.state)
  }

  applySettings(settings: SettingsState): void {
    const keys = changedKeys(this.settingsState, settings)
    this.settingsState = settings
    if (keys.length === 0) return
    this.onDidChangeConfiguration.fire({
      affectsConfiguration: (section: string) => keys.some((k) => k === section || k.startsWith(`${section}.`) || section.startsWith(`${k}.`)),
    })
  }

  // Languages: the UI asks for results

  addProvider(kind: string, selector: unknown, provider: unknown, values: string[] = []): Disposable {
    const entry: Provider = { kind, selector, provider, values, owner: this.callerExtension()?.installed.manifest.key ?? null }
    this.providers.add(entry)
    const notify = () => {
      const providers = [...this.providers].map(({ kind, selector, values }) => {
        const list = Array.isArray(selector) ? selector : [selector]
        const languages = list.map(s => typeof s === "string" ? s : s?.language ?? "*")
        return { kind, languages, values }
      })
      this.ui.notify("languages/providers", { generation: ++this.providerGeneration, providers })
    }
    notify()
    return this.track(
      new Disposable(() => {
        if (this.providers.delete(entry)) notify()
      }),
    )
  }

  /** Providers of `kind` whose selector matches the document, best first. */
  providersFor(kind: string, doc: HostDocument): Provider[] {
    return [...this.providers].filter((p) => p.kind === kind && this.api.languages.match(p.selector as never, doc as never) > 0)
  }

  /** Time one call and attribute a stalled provider to its extension. */
  async runProvider<T>(p: Provider, call: () => T | Promise<T>): Promise<T | undefined> {
    const ext = p.owner ? this.extensions.get(p.owner) : undefined
    const done = ext ? await this.running(ext, "provider") : () => {}
    try {
      const result = await within(Promise.resolve().then(call), this.providerMs)
      return result === TIMED_OUT ? undefined : result
    } catch {
      return undefined
    } finally {
      done()
    }
  }

  /** Asks every provider of `kind` that matches the document, at once. The
   * UI times each one; one that takes longer than the limit, or fails, is
   * left out of the answer. */
  private async fromProviders<T>(kind: string, uri: string, ask: (provider: never, doc: HostDocument, token: unknown) => unknown, take: (result: unknown) => T[]): Promise<T[]> {
    await this.synced()
    const doc = this.documents.get(uri)
    if (!doc) return []
    const token = new this.api.CancellationTokenSource().token
    const answers = this.providersFor(kind, doc).map(async (p) => {
      return await this.runProvider(p, async () => take(await ask(p.provider as never, doc, token))) ?? []
    })
    return (await Promise.all(answers)).flat()
  }

  private completion(uri: string, position: Position): Promise<CompletionData[]> {
    type Ask = { provideCompletionItems: (...a: unknown[]) => unknown }
    return this.fromProviders("completion", uri, (p: Ask, doc, token) => p.provideCompletionItems(doc, position, token, { triggerKind: 0 }), (result) => {
      const items = (Array.isArray(result) ? result : ((result as { items?: unknown[] } | null)?.items ?? [])) as Record<string, unknown>[]
      return items.map((item) => {
        const label = typeof item.label === "string" ? item.label : String((item.label as { label: string }).label)
        const insert = item.insertText
        return {
          label,
          kind: typeof item.kind === "number" ? item.kind : null,
          detail: typeof item.detail === "string" ? item.detail : null,
          documentation: markdownText(item.documentation),
          insertText: typeof insert === "string" ? insert : insert && typeof insert === "object" ? String((insert as { value: string }).value) : label,
          // A `SnippetString` is the one kind of object `insertText` may be.
          snippet: !!insert && typeof insert === "object",
        }
      })
    })
  }

  private hover(uri: string, position: Position): Promise<string[]> {
    type Ask = { provideHover: (...a: unknown[]) => unknown }
    return this.fromProviders("hover", uri, (p: Ask, doc, token) => p.provideHover(doc, position, token), (result) =>
      ((result as { contents?: unknown[] } | null)?.contents ?? []).map((c) => markdownText(c) ?? ""),
    )
  }

  private definition(uri: string, position: Position): Promise<LocationData[]> {
    type Ask = { provideDefinition: (...a: unknown[]) => unknown }
    return this.fromProviders("definition", uri, (p: Ask, doc, token) => p.provideDefinition(doc, position, token), (result) => {
      const list = (Array.isArray(result) ? result : result ? [result] : []) as Record<string, unknown>[]
      return list.flatMap((loc) => {
        const target = (loc.targetUri ?? loc.uri) as Uri | undefined
        const range = (loc.targetRange ?? loc.range) as { start: Position; end: Position } | undefined
        return target && range ? [{ uri: target.toString(), range: rangeData(range) }] : []
      })
    })
  }

  /** The document's symbols, nested by depth; `null` when no provider
   * matches it. Positions become chars of their lines. */
  private async documentSymbols(uri: string): Promise<SymbolData[] | null> {
    type Ask = { provideDocumentSymbols: (...a: unknown[]) => unknown }
    if (!(await this.hasProviders("documentsymbol", uri))) return null
    // Each provider's symbols stay a tree of their own, after the ones before.
    return this.fromProviders("documentsymbol", uri, (p: Ask, doc, token) => p.provideDocumentSymbols(doc, token), (result) => {
      const doc = this.documents.get(uri)
      return doc && Array.isArray(result) ? symbolData(result, doc) : []
    })
  }

  /** The document's folding ranges; `null` when no provider matches it. */
  private async foldingRanges(uri: string): Promise<FoldingRangeData[] | null> {
    type Ask = { provideFoldingRanges: (...a: unknown[]) => unknown }
    if (!(await this.hasProviders("foldingrange", uri))) return null
    const kinds: Record<number, string> = { 1: "comment", 2: "imports", 3: "region" }
    return this.fromProviders("foldingrange", uri, (p: Ask, doc, token) => p.provideFoldingRanges(doc, {}, token), (result) =>
      (Array.isArray(result) ? (result as Record<string, unknown>[]) : []).slice(0, MAX_FOLDING_RANGES).flatMap((r) => {
        const start = r?.start
        const end = r?.end
        if (typeof start !== "number" || typeof end !== "number" || !Number.isFinite(start) || !Number.isFinite(end)) return []
        const kind = typeof r.kind === "number" ? kinds[r.kind] : undefined
        return [{ startLine: Math.max(0, Math.floor(start)), endLine: Math.max(0, Math.floor(end)), ...(kind ? { kind } : {}) }]
      }),
    )
  }

  private async hasProviders(kind: string, uri: string): Promise<boolean> {
    await this.synced()
    const doc = this.documents.get(uri)
    return doc !== undefined && this.providersFor(kind, doc).length > 0
  }

  /** Sends a collection's diagnostics for a document to the UI. */
  publishDiagnostics(owner: string, uri: string, list: unknown[]): void {
    this.ui.notify("languages/diagnostics", { owner, uri, diagnostics: list.map(diagnosticData) })
  }

  private allDiagnostics(): Record<string, DiagnosticData[]> {
    const out: Record<string, DiagnosticData[]> = {}
    for (const collection of this.diagnostics.values()) {
      for (const [uri, list] of collection) (out[uri] ??= []).push(...list.map(diagnosticData))
    }
    return out
  }
}

const TIMED_OUT = Symbol("timed out")

type RangeLike = { start: { line: number; character: number }; end: { line: number; character: number } }

type SymbolLike = { name?: unknown; detail?: unknown; kind?: unknown; range?: RangeLike; selectionRange?: RangeLike; children?: unknown }

const before = (a: RangeLike["start"], b: RangeLike["start"]) => a.line - b.line || a.character - b.character
const holds = (outer: RangeLike, inner: RangeLike) => before(outer.start, inner.start) <= 0 && before(inner.end, outer.end) <= 0
const isRange = (r: unknown): r is RangeLike => {
  const p = r as RangeLike | undefined
  return Number.isFinite(p?.start?.line) && Number.isFinite(p?.start?.character) && Number.isFinite(p?.end?.line) && Number.isFinite(p?.end?.character)
}

/** `SymbolInformation`s as a tree, as VS Code makes one: in order of their
 * ranges, each in the last symbol whose range holds it. */
function nestInformation(list: Record<string, unknown>[]): SymbolLike[] {
  const items = list.flatMap((s) => {
    const range = (s.location as { range?: unknown } | undefined)?.range
    return isRange(range) ? [{ ...s, range, selectionRange: range, children: [] as SymbolLike[] }] : []
  })
  items.sort((a, b) => before(a.range.start, b.range.start))
  const roots: SymbolLike[] = []
  const open: (typeof items)[number][] = []
  for (const item of items) {
    while (open.length > 0 && !holds(open.at(-1)!.range, item.range)) open.pop()
    ;(open.at(-1)?.children ?? roots).push(item)
    open.push(item)
  }
  return roots
}

/** A provider's `DocumentSymbol`s (nested) or `SymbolInformation`s (flat)
 * as symbol data: in document order at each level, nested by depth. Lines
 * are clamped to the document; UTF-16 positions become chars of their lines. */
function symbolData(list: unknown[], doc: HostDocument): SymbolData[] {
  const out: SymbolData[] = []
  const lineOf = (n: number) => Math.max(0, Math.min(doc.lineCount - 1, Math.floor(n)))
  const text = (line: number) => doc.lineAt(line).text
  const chars = (line: number, character: number) => [...text(line).slice(0, Math.max(0, character))].length
  const visit = (level: unknown[], depth: number) => {
    const symbols = level.filter((s): s is SymbolLike => !!s && typeof s === "object" && typeof (s as SymbolLike).name === "string" && isRange((s as SymbolLike).range))
    symbols.sort((a, b) => before((isRange(a.selectionRange) ? a.selectionRange : a.range!).start, (isRange(b.selectionRange) ? b.selectionRange : b.range!).start))
    for (const s of symbols) {
      if (out.length >= MAX_SYMBOLS || depth > MAX_SYMBOL_DEPTH) return
      const range = s.range!
      const selection = isRange(s.selectionRange) ? s.selectionRange : range
      const line = lineOf(selection.start.line)
      out.push({
        name: s.name as string,
        ...(typeof s.detail === "string" && s.detail ? { detail: s.detail } : {}),
        kind: (typeof s.kind === "number" ? s.kind : 0) + 1,
        depth,
        line,
        start: chars(line, selection.start.character),
        end: lineOf(selection.end.line) === line ? chars(line, selection.end.character) : [...text(line)].length,
        startLine: Math.min(line, lineOf(range.start.line)),
        endLine: Math.max(line, lineOf(range.end.line)),
      })
      if (Array.isArray(s.children)) visit(s.children, depth + 1)
    }
  }
  const objects = list.filter((s): s is Record<string, unknown> => !!s && typeof s === "object")
  // SymbolInformation has a location and no range of its own.
  const information = objects.length > 0 && objects.every((s) => s.location !== undefined && s.range === undefined)
  visit(information ? nestInformation(objects) : objects, 0)
  return out
}

/** The promise's value, or `TIMED_OUT` once `ms` pass. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms)
  })
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer))
}

function rangeData(range: { start: Position; end: Position }): DiagnosticData["range"] {
  return { start: { line: range.start.line, character: range.start.character }, end: { line: range.end.line, character: range.end.character } }
}

/** A `vscode.Diagnostic` as the UI takes it. */
function diagnosticData(value: unknown): DiagnosticData {
  const d = value as { range: { start: Position; end: Position }; message: string; severity?: number; source?: string; code?: unknown }
  return {
    range: rangeData(d.range),
    message: d.message,
    severity: d.severity ?? 0,
    source: d.source ?? null,
    code: d.code === undefined ? null : typeof d.code === "object" ? String((d.code as { value: unknown }).value) : String(d.code),
  }
}

/** Plain text of a hover or documentation value. */
function markdownText(value: unknown): string | null {
  if (typeof value === "string") return value
  if (value && typeof value === "object" && "value" in value) {
    const v = value as { value: string; language?: string }
    return v.language ? `\`\`\`${v.language}\n${v.value}\n\`\`\`` : v.value
  }
  return null
}

/** Args for the UI: what JSON cannot hold becomes its JSON form. */
function jsonSafe(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value ?? null))
  } catch {
    return null
  }
}

/** The id in a VSIX's package.json, without unpacking it. */
function peekManifest(bytes: Uint8Array): string | null {
  try {
    const entry = readZip(bytes).find((e) => e.name === "extension/package.json")
    const json = entry ? (JSON.parse(new TextDecoder().decode(entry.data)) as { publisher?: string; name?: string }) : null
    return json?.publisher && json.name ? `${json.publisher}.${json.name}` : null
  } catch {
    return null
  }
}

/** `context.environmentVariableCollection`: kept, not applied: the integrated terminal does not take extensions' variables yet. */
function environmentVariables(): Record<string, unknown> {
  const vars = new Map<string, unknown>()
  return {
    persistent: true,
    description: undefined,
    replace: (name: string, value: string) => void vars.set(name, { value, type: 1 }),
    append: (name: string, value: string) => void vars.set(name, { value, type: 2 }),
    prepend: (name: string, value: string) => void vars.set(name, { value, type: 3 }),
    get: (name: string) => vars.get(name),
    forEach: (cb: (name: string, value: unknown) => void) => vars.forEach((v, k) => cb(k, v)),
    delete: (name: string) => void vars.delete(name),
    clear: () => vars.clear(),
    getScoped: () => environmentVariables(),
    [Symbol.iterator]: () => vars.entries(),
  }
}

/** Runs the host on stdin and stdout. Extensions' console output goes to
 * stderr, as stdout carries the messages. */
function main(): void {
  Error.stackTraceLimit = 50
  const write = process.stdout.write.bind(process.stdout)
  const toErr = (...args: unknown[]) => process.stderr.write(args.map((a) => (typeof a === "string" ? a : Bun.inspect(a))).join(" ") + "\n")
  console.log = toErr
  console.info = toErr
  console.debug = toErr
  console.warn = toErr
  process.stdout.write = ((chunk: string | Uint8Array) => process.stderr.write(chunk)) as typeof process.stdout.write
  const peer: HostPeer = new Peer((line) => void write(line))
  const host = new ExtensionHost(peer)
  process.on("uncaughtException", (e) => console.error("Uncaught error in an extension:", e))
  process.on("unhandledRejection", (e) => console.error("Unhandled rejection in an extension:", e))
  void (async () => {
    const decoder = new TextDecoder()
    for await (const chunk of Bun.stdin.stream()) peer.receive(decoder.decode(chunk, { stream: true }))
    // The UI is gone: stop the extensions and leave.
    await settle(host.deactivateAll(), DEACTIVATE_WAIT_MS)
    // The programs extensions started are in this process group: they go too.
    try {
      process.kill(-process.pid, "SIGKILL")
    } catch {
      // Not a group leader (run by hand).
    }
    process.exit(0)
  })()
}

if (import.meta.main) main()
