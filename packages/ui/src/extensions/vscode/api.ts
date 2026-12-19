// The `vscode` module that extensions import: namespaces over the host,
// plus the classes and enums.

import { t } from "../../l10n"
import type { ExtensionHost } from "../host"
import type { QuickPickItemData, StatusItemData } from "../protocol"
import { makeConfiguration } from "./configuration"
import type { HostDocument, HostEditor } from "./documents"
import * as types from "./types"
import {
  CancellationTokenSource,
  Disposable,
  EventEmitter,
  FileSystemError,
  FileType,
  LogLevel,
  Position,
  Range,
  RelativePattern,
  Selection,
  StatusBarAlignment,
  Uri,
  WorkspaceEdit,
  toUri,
  unsupported,
} from "./types"

/** What VS Code version the API stands for. */
export const API_VERSION = "1.95.0"

type Thenable<T> = PromiseLike<T>
type MessageItem = { title: string; isCloseAffordance?: boolean }
type QuickPickItem = { label: string; description?: string; detail?: string; picked?: boolean; kind?: number; alwaysShow?: boolean }
type DocumentFilter = { language?: string; scheme?: string; pattern?: string | RelativePattern; notebookType?: string }
type DocumentSelector = string | DocumentFilter | readonly (string | DocumentFilter)[]

const noop = () => new Disposable(() => {})
const never = <T>() => new EventEmitter<T>().event

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")
const fromBase64 = (text: string) => new Uint8Array(Buffer.from(text, "base64"))

/** A bundle's own message for `key`: none for inherited names such as `constructor`. */
function bundleMessage(bundle: Record<string, string> | undefined, key: string): string | undefined {
  return bundle && Object.hasOwn(bundle, key) ? bundle[key] : undefined
}

/** `vscode.l10n`'s placeholders: `{0}` or `{name}` from `args`; one without
 * an argument stays. */
function formatL10n(text: string, args: Record<string | number, unknown> | unknown[]): string {
  return text.replace(/\{([^}]+)\}/g, (all, key: string) => {
    const value = (args as Record<string, unknown>)[key]
    return value === undefined ? all : String(value)
  })
}

/** A server error such as `FileNotFound: /a: ...` as a FileSystemError. */
function fsError(e: unknown, uri: Uri): Error {
  const text = e instanceof Error ? e.message : String(e)
  const code = /^(FileNotFound|FileExists|FileNotADirectory|FileIsADirectory|NoPermissions|Unavailable):/.exec(text)?.[1]
  return code ? new FileSystemError(uri, code) : new Error(text)
}

/** Status bar text: `$(name)` icons become a symbol or go away. */
const ICONS: Record<string, string> = {
  check: "✓",
  error: "✖",
  warning: "⚠",
  info: "ℹ",
  sync: "⟳",
  "sync~spin": "⟳",
  loading: "⟳",
  "loading~spin": "⟳",
  close: "×",
  add: "+",
  "arrow-up": "↑",
  "arrow-down": "↓",
  "arrow-left": "←",
  "arrow-right": "→",
  bell: "♪",
  "git-branch": "⎇",
  "circle-filled": "●",
  circle: "○",
  "star-full": "★",
  star: "☆",
  "triangle-up": "▲",
  "triangle-down": "▼",
}

export function statusText(text: string): string {
  return text
    .replace(/\$\(([a-z0-9~-]+)\)/g, (_, name: string) => ICONS[name] ?? "")
    .replace(/\s{2,}/g, " ")
    .trim()
}

export function createVscodeApi(host: ExtensionHost) {
  const ui = host.ui
  const server = async <T>(method: Parameters<typeof ui.call<"server/call">>[1]["method"], params: unknown): Promise<T> =>
    (await ui.call("server/call", { method, params })) as T

  // window

  async function message(severity: "info" | "warning" | "error", text: string, rest: unknown[]): Promise<unknown> {
    let modal = false
    let items = rest
    const first = rest[0]
    if (first && typeof first === "object" && !("title" in first)) {
      modal = Boolean((first as { modal?: boolean }).modal)
      items = rest.slice(1)
    }
    const labels = items.map((i) => (typeof i === "string" ? i : (i as MessageItem).title))
    const index = await ui.call("window/message", { severity, message: String(text), items: labels, modal })
    return index === null ? undefined : items[index]
  }

  async function quickPick(items: readonly (string | QuickPickItem)[] | Thenable<readonly (string | QuickPickItem)[]>, options: Record<string, unknown> = {}) {
    const list = await items
    const data: QuickPickItemData[] = list.map((i) =>
      typeof i === "string"
        ? { label: i }
        : { label: i.label, description: i.description, detail: i.detail, picked: i.picked, separator: i.kind === types.QuickPickItemKind.Separator },
    )
    const canPickMany = Boolean(options.canPickMany)
    const picked = await ui.call("window/quickPick", {
      items: data,
      canPickMany,
      placeHolder: typeof options.placeHolder === "string" ? options.placeHolder : null,
      title: typeof options.title === "string" ? options.title : null,
    })
    if (picked === null) return undefined
    return canPickMany ? picked.map((i) => list[i]) : list[picked[0]!]
  }

  /** Asks again with the message while `validateInput` rejects the value. */
  async function inputBox(options: Record<string, unknown> = {}): Promise<string | undefined> {
    let value = typeof options.value === "string" ? options.value : ""
    let validationMessage: string | null = null
    for (;;) {
      const answer: string | null = await ui.call("window/inputBox", {
        prompt: typeof options.prompt === "string" ? options.prompt : null,
        value,
        placeHolder: typeof options.placeHolder === "string" ? options.placeHolder : null,
        password: Boolean(options.password),
        title: typeof options.title === "string" ? options.title : null,
        validationMessage,
      })
      if (answer === null) return undefined
      const validate = options.validateInput as ((v: string) => unknown) | undefined
      const verdict: unknown = validate ? await validate(answer) : undefined
      const text: string | undefined = typeof verdict === "string" ? verdict : verdict && typeof verdict === "object" ? (verdict as { message?: string }).message : undefined
      if (!text) return answer
      value = answer
      validationMessage = text
    }
  }

  let statusCount = 0
  function createStatusBarItem(a?: string | StatusBarAlignment, b?: StatusBarAlignment | number, c?: number) {
    const owner = host.callerExtension()?.installed.manifest.key ?? "unknown"
    const [id, alignment, priority] = typeof a === "string" ? [a, b as StatusBarAlignment | undefined, c] : [undefined, a, b as number | undefined]
    const itemId = `${owner}.${id ?? `item${++statusCount}`}`
    const state: StatusItemData = {
      id: itemId,
      extension: owner,
      text: "",
      tooltip: "",
      command: null,
      alignment: alignment === StatusBarAlignment.Right ? "right" : "left",
      priority: priority ?? 0,
      visible: false,
    }
    let command: unknown
    let tooltip: unknown
    let disposed = false
    let pending = false
    const push = () => {
      if (pending || disposed) return
      pending = true
      queueMicrotask(() => {
        pending = false
        if (!disposed) ui.notify("statusBar/update", { ...state, text: statusText(state.text) })
      })
    }
    const item = {
      id: id ?? itemId,
      name: undefined as string | undefined,
      color: undefined as unknown,
      backgroundColor: undefined as unknown,
      accessibilityInformation: undefined as unknown,
      get alignment() {
        return state.alignment === "right" ? StatusBarAlignment.Right : StatusBarAlignment.Left
      },
      get priority() {
        return state.priority
      },
      get text() {
        return state.text
      },
      set text(v: string) {
        state.text = String(v ?? "")
        push()
      },
      get tooltip() {
        return tooltip
      },
      set tooltip(v: unknown) {
        tooltip = v
        state.tooltip = typeof v === "string" ? v : v && typeof v === "object" && "value" in v ? String((v as { value: string }).value) : ""
        push()
      },
      get command() {
        return command
      },
      set command(v: unknown) {
        command = v
        state.command =
          typeof v === "string" ? { command: v, args: [] } : v && typeof v === "object" ? { command: String((v as { command: string }).command), args: ((v as { arguments?: unknown[] }).arguments ?? []) as unknown[] } : null
        push()
      },
      show() {
        state.visible = true
        push()
      },
      hide() {
        state.visible = false
        push()
      },
      dispose() {
        if (disposed) return
        disposed = true
        ui.notify("statusBar/remove", { id: itemId })
      },
    }
    host.track(item)
    return item
  }

  let statusMessages = 0
  function statusMessage(text: string): { id: number; clear: () => void } {
    const id = ++statusMessages
    ui.notify("window/statusMessage", { id, text: statusText(text) })
    return { id, clear: () => ui.notify("window/statusMessage", { id, text: null }) }
  }

  const outputNames = new Set<string>()
  function createOutputChannel(name: string, options?: string | { log: true }) {
    let shown = name
    for (let n = 2; outputNames.has(shown); n++) shown = `${name} (${n})`
    outputNames.add(shown)
    let text = ""
    let pending = false
    let disposed = false
    const push = () => {
      if (pending || disposed) return
      pending = true
      queueMicrotask(() => {
        pending = false
        // Keep the last megabyte, as a log grows without end.
        if (text.length > 1_000_000) text = text.slice(text.length - 1_000_000)
        if (!disposed) ui.notify("output/update", { name: shown, text })
      })
    }
    const channel = {
      name: shown,
      append(value: string) {
        text += value
        push()
      },
      appendLine(value: string) {
        text += `${value}\n`
        push()
      },
      replace(value: string) {
        text = value
        push()
      },
      clear() {
        text = ""
        push()
      },
      show() {
        push()
        queueMicrotask(() => ui.notify("output/show", { name: shown }))
      },
      hide() {},
      dispose() {
        if (disposed) return
        disposed = true
        outputNames.delete(shown)
        ui.notify("output/remove", { name: shown })
      },
    }
    host.track(channel)
    if (typeof options !== "object" || !options?.log) return channel
    const levels = ["trace", "debug", "info", "warning", "error"] as const
    const log = (level: (typeof levels)[number]) => (msg: unknown, ...args: unknown[]) => {
      const stamp = new Date().toISOString().replace("T", " ").slice(0, 23)
      const extra = args.map((a) => (a instanceof Error ? a.stack : typeof a === "string" ? a : JSON.stringify(a))).join(" ")
      channel.appendLine(`${stamp} [${level}] ${msg instanceof Error ? msg.stack : String(msg)}${extra ? ` ${extra}` : ""}`)
    }
    return {
      ...channel,
      logLevel: LogLevel.Info,
      onDidChangeLogLevel: never<LogLevel>(),
      trace: log("trace"),
      debug: log("debug"),
      info: log("info"),
      warn: log("warning"),
      error: log("error"),
    }
  }

  async function showTextDocument(target: HostDocument | Uri | HostEditor, options?: unknown, preserve?: boolean): Promise<HostEditor> {
    const doc = target instanceof Uri ? await host.openDocument(target) : "document" in target ? target.document : target
    const opts = (typeof options === "object" && options ? options : {}) as { selection?: Range; preserveFocus?: boolean }
    const selection = opts.selection
      ? { anchor: { line: opts.selection.start.line, character: opts.selection.start.character }, active: { line: opts.selection.end.line, character: opts.selection.end.character } }
      : null
    await ui.call("window/showDocument", { uri: doc.uri.toString(), selection, preserveFocus: Boolean(opts.preserveFocus ?? preserve) })
    return host.editors.get(doc.uri.toString())!
  }

  function createQuickPick() {
    const accept = new EventEmitter<void>()
    const hide = new EventEmitter<void>()
    const changeValue = new EventEmitter<string>()
    const changeSelection = new EventEmitter<QuickPickItem[]>()
    const changeActive = new EventEmitter<QuickPickItem[]>()
    const qp = {
      items: [] as QuickPickItem[],
      selectedItems: [] as QuickPickItem[],
      activeItems: [] as QuickPickItem[],
      value: "",
      placeholder: undefined as string | undefined,
      title: undefined as string | undefined,
      canSelectMany: false,
      matchOnDescription: false,
      matchOnDetail: false,
      busy: false,
      enabled: true,
      ignoreFocusOut: false,
      buttons: [] as unknown[],
      onDidAccept: accept.event,
      onDidHide: hide.event,
      onDidChangeValue: changeValue.event,
      onDidChangeSelection: changeSelection.event,
      onDidChangeActive: changeActive.event,
      onDidTriggerButton: never<unknown>(),
      onDidTriggerItemButton: never<unknown>(),
      show() {
        void quickPick(qp.items, { canPickMany: qp.canSelectMany, placeHolder: qp.placeholder, title: qp.title }).then((picked) => {
          if (picked === undefined) return hide.fire()
          qp.selectedItems = (Array.isArray(picked) ? picked : [picked]) as QuickPickItem[]
          qp.activeItems = qp.selectedItems
          changeActive.fire(qp.activeItems)
          changeSelection.fire(qp.selectedItems)
          accept.fire()
        })
      },
      hide() {
        hide.fire()
      },
      dispose() {},
    }
    return qp
  }

  function createInputBox() {
    const accept = new EventEmitter<void>()
    const hide = new EventEmitter<void>()
    const changeValue = new EventEmitter<string>()
    const box = {
      value: "",
      placeholder: undefined as string | undefined,
      prompt: undefined as string | undefined,
      title: undefined as string | undefined,
      password: false,
      validationMessage: undefined as string | undefined,
      busy: false,
      enabled: true,
      ignoreFocusOut: false,
      buttons: [] as unknown[],
      onDidAccept: accept.event,
      onDidHide: hide.event,
      onDidChangeValue: changeValue.event,
      onDidTriggerButton: never<unknown>(),
      show() {
        void inputBox({ value: box.value, placeHolder: box.placeholder, prompt: box.prompt, title: box.title, password: box.password }).then((value) => {
          if (value === undefined) return hide.fire()
          box.value = value
          changeValue.fire(value)
          accept.fire()
        })
      },
      hide() {
        hide.fire()
      },
      dispose() {},
    }
    return box
  }

  const window = {
    get activeTextEditor() {
      return host.activeEditor()
    },
    get visibleTextEditors() {
      const active = host.activeEditor()
      return active ? [active] : []
    },
    get terminals() {
      return []
    },
    get activeTerminal() {
      return undefined
    },
    state: { focused: true, active: true },
    activeColorTheme: { kind: types.ColorThemeKind.Dark },
    tabGroups: { all: [], activeTabGroup: undefined, onDidChangeTabs: never(), onDidChangeTabGroups: never() },
    onDidChangeActiveTextEditor: host.onDidChangeActiveTextEditor.event,
    onDidChangeVisibleTextEditors: never<HostEditor[]>(),
    onDidChangeTextEditorSelection: host.onDidChangeTextEditorSelection.event,
    onDidChangeTextEditorVisibleRanges: never(),
    onDidChangeTextEditorOptions: never(),
    onDidChangeTextEditorViewColumn: never(),
    onDidChangeWindowState: never(),
    onDidChangeActiveColorTheme: never(),
    onDidOpenTerminal: never(),
    onDidCloseTerminal: never(),
    onDidChangeActiveTerminal: never(),
    showInformationMessage: (text: string, ...rest: unknown[]) => message("info", text, rest),
    showWarningMessage: (text: string, ...rest: unknown[]) => message("warning", text, rest),
    showErrorMessage: (text: string, ...rest: unknown[]) => message("error", text, rest),
    showQuickPick: quickPick,
    showInputBox: inputBox,
    createQuickPick,
    createInputBox,
    createStatusBarItem,
    createOutputChannel,
    showTextDocument,
    setStatusBarMessage(text: string, hideAfter?: number | Thenable<unknown>): Disposable {
      const msg = statusMessage(text)
      if (typeof hideAfter === "number") setTimeout(msg.clear, hideAfter)
      else if (hideAfter) Promise.resolve(hideAfter).finally(msg.clear)
      return new Disposable(msg.clear)
    },
    async withProgress<R>(
      options: { title?: string; cancellable?: boolean },
      task: (progress: { report: (v: { message?: string; increment?: number }) => void }, token: unknown) => Thenable<R>,
    ): Promise<R> {
      const title = options.title ?? ""
      const id = ++statusMessages
      const show = (detail?: string) =>
        ui.notify("window/statusMessage", { id, text: statusText(`$(sync~spin) ${[title, detail].filter(Boolean).join(": ")}`) })
      show()
      const source = new CancellationTokenSource()
      try {
        return await task({ report: (v) => v.message !== undefined && show(v.message) }, source.token)
      } finally {
        ui.notify("window/statusMessage", { id, text: null })
      }
    },
    createTextEditorDecorationType: () => ({ key: `decoration${++statusCount}`, dispose() {} }),
    registerTreeDataProvider: noop,
    registerUriHandler: noop,
    registerFileDecorationProvider: noop,
    registerTerminalLinkProvider: noop,
    registerTerminalProfileProvider: noop,
    createTreeView: () => unsupported("window.createTreeView"),
    createWebviewPanel: () => unsupported("window.createWebviewPanel"),
    registerWebviewViewProvider: () => unsupported("window.registerWebviewViewProvider"),
    registerWebviewPanelSerializer: noop,
    registerCustomEditorProvider: () => unsupported("window.registerCustomEditorProvider"),
    createTerminal: () => unsupported("window.createTerminal"),
    showNotebookDocument: () => unsupported("window.showNotebookDocument"),
    async showOpenDialog(options: { title?: string; defaultUri?: Uri } = {}) {
      const path = await inputBox({ prompt: options.title ?? t("Path of the file to open"), value: options.defaultUri?.fsPath ?? host.root })
      return path ? [Uri.file(path)] : undefined
    },
    async showSaveDialog(options: { title?: string; defaultUri?: Uri } = {}) {
      const path = await inputBox({ prompt: options.title ?? t("Path to save to"), value: options.defaultUri?.fsPath ?? host.root })
      return path ? Uri.file(path) : undefined
    },
    async showWorkspaceFolderPick() {
      return workspace.workspaceFolders?.[0]
    },
  }

  // workspace

  const fs = {
    async stat(uri: Uri) {
      try {
        const s = await server<{ isFile: boolean; isDir: boolean; isSymlink: boolean; size: number; mtime: number; ctime: number }>("fs/stat", { path: uri.fsPath })
        const type = (s.isFile ? FileType.File : s.isDir ? FileType.Directory : FileType.Unknown) | (s.isSymlink ? FileType.SymbolicLink : 0)
        return { type, size: s.size, mtime: s.mtime, ctime: s.ctime }
      } catch (e) {
        throw fsError(e, uri)
      }
    },
    async readFile(uri: Uri): Promise<Uint8Array> {
      try {
        return fromBase64((await server<{ data: string }>("fs/readFile", { path: uri.fsPath })).data)
      } catch (e) {
        throw fsError(e, uri)
      }
    },
    async writeFile(uri: Uri, content: Uint8Array): Promise<void> {
      try {
        await server("fs/writeFile", { path: uri.fsPath, data: toBase64(content) })
      } catch (e) {
        throw fsError(e, uri)
      }
    },
    async readDirectory(uri: Uri): Promise<[string, FileType][]> {
      try {
        const list = await server<{ entries: { name: string; isFile: boolean; isDir: boolean; isSymlink: boolean }[] }>("fs/readDirectory", { path: uri.fsPath })
        return list.entries.map((e) => [e.name, (e.isFile ? FileType.File : e.isDir ? FileType.Directory : FileType.Unknown) | (e.isSymlink ? FileType.SymbolicLink : 0)])
      } catch (e) {
        throw fsError(e, uri)
      }
    },
    async createDirectory(uri: Uri): Promise<void> {
      try {
        await server("fs/createDirectory", { path: uri.fsPath })
      } catch (e) {
        throw fsError(e, uri)
      }
    },
    async delete(uri: Uri, options: { recursive?: boolean } = {}): Promise<void> {
      try {
        await server("fs/delete", { path: uri.fsPath, recursive: Boolean(options.recursive) })
      } catch (e) {
        throw fsError(e, uri)
      }
    },
    async rename(source: Uri, target: Uri, options: { overwrite?: boolean } = {}): Promise<void> {
      try {
        await server("fs/rename", { from: source.fsPath, to: target.fsPath, overwrite: Boolean(options.overwrite) })
      } catch (e) {
        throw fsError(e, source)
      }
    },
    async copy(source: Uri, target: Uri, options: { overwrite?: boolean } = {}): Promise<void> {
      const stat = await fs.stat(source)
      if (!options.overwrite && (await fs.stat(target).then(() => true, () => false))) throw FileSystemError.FileExists(target)
      if (stat.type & FileType.Directory) {
        await fs.createDirectory(target)
        for (const [name] of await fs.readDirectory(source)) await fs.copy(Uri.joinPath(source, name), Uri.joinPath(target, name), options)
        return
      }
      await fs.writeFile(target, await fs.readFile(source))
    },
    isWritableFileSystem: (scheme: string) => (scheme === "file" ? true : undefined),
  }

  /** A glob pattern relative to the workspace folder, or null when it points elsewhere. */
  function relativeGlob(pattern: string | RelativePattern): string | null {
    if (typeof pattern === "string") return pattern
    const rel = host.root === pattern.base ? "" : pattern.base.startsWith(`${host.root}/`) ? pattern.base.slice(host.root.length + 1) : null
    if (rel === null) return null
    return rel ? `${rel}/${pattern.pattern}` : pattern.pattern
  }

  async function applyEdit(edit: WorkspaceEdit): Promise<boolean> {
    try {
      for (const op of edit.operations) {
        const exists = (uri: Uri) => fs.stat(uri).then(() => true, () => false)
        if (op.kind === "create") {
          if (await exists(op.uri)) {
            if (op.options.ignoreIfExists) continue
            if (!op.options.overwrite) return false
          }
          await fs.writeFile(op.uri, op.options.contents ?? new Uint8Array())
        } else if (op.kind === "delete") {
          if (!(await exists(op.uri))) {
            if (op.options.ignoreIfNotExists) continue
            return false
          }
          await fs.delete(op.uri, { recursive: op.options.recursive })
        } else {
          if ((await exists(op.to)) && op.options.ignoreIfExists) continue
          await fs.rename(op.from, op.to, { overwrite: op.options.overwrite })
        }
      }
      for (const [uri, edits] of edit.entries()) {
        const doc = await host.openDocument(uri)
        const { toChange } = await import("./documents")
        if (!(await host.editDocument(doc, edits.map((e) => toChange(doc, e))))) return false
      }
      return true
    } catch (e) {
      console.error("applyEdit failed:", e)
      return false
    }
  }

  const watchers = new Set<{ glob: InstanceType<typeof Bun.Glob>; base: string; change: EventEmitter<Uri>; remove: EventEmitter<Uri>; ignoreChange: boolean; ignoreDelete: boolean }>()
  host.onFilesChanged.event((paths) => {
    for (const w of watchers) {
      for (const path of paths) {
        if (!path.startsWith(w.base) || !w.glob.match(path.slice(w.base.length).replace(/^\//, ""))) continue
        void fs.stat(Uri.file(path)).then(
          () => !w.ignoreChange && w.change.fire(Uri.file(path)),
          () => !w.ignoreDelete && w.remove.fire(Uri.file(path)),
        )
      }
    }
  })

  const workspace = {
    get workspaceFolders() {
      return [{ uri: Uri.file(host.root), name: host.root.split("/").filter(Boolean).pop() ?? host.root, index: 0 }]
    },
    get rootPath() {
      return host.root
    },
    get name() {
      return host.root.split("/").filter(Boolean).pop() ?? host.root
    },
    get workspaceFile() {
      return undefined
    },
    get textDocuments() {
      return [...host.documents.values()]
    },
    get isTrusted() {
      return host.workspaceTrusted()
    },
    fs,
    onDidGrantWorkspaceTrust: host.onDidGrantWorkspaceTrust.event,
    onDidChangeConfiguration: host.onDidChangeConfiguration.event,
    onDidOpenTextDocument: host.onDidOpenTextDocument.event,
    onDidCloseTextDocument: host.onDidCloseTextDocument.event,
    onDidChangeTextDocument: host.onDidChangeTextDocument.event,
    onDidSaveTextDocument: host.onDidSaveTextDocument.event,
    onWillSaveTextDocument: never(),
    onDidChangeWorkspaceFolders: never(),
    onDidCreateFiles: never(),
    onDidDeleteFiles: never(),
    onDidRenameFiles: never(),
    onWillCreateFiles: never(),
    onWillDeleteFiles: never(),
    onWillRenameFiles: never(),
    getConfiguration: (section?: string) => makeConfiguration(host, section),
    getWorkspaceFolder: (uri: Uri) => (uri.scheme === "file" && (uri.fsPath === host.root || uri.fsPath.startsWith(`${host.root}/`)) ? workspace.workspaceFolders[0] : undefined),
    asRelativePath(pathOrUri: string | Uri): string {
      const path = typeof pathOrUri === "string" ? pathOrUri : pathOrUri.fsPath
      return path.startsWith(`${host.root}/`) ? path.slice(host.root.length + 1) : path
    },
    async openTextDocument(target?: Uri | string | { content?: string; language?: string }) {
      if (target === undefined || (typeof target === "object" && !(target instanceof Uri))) {
        const options = (target ?? {}) as { content?: string; language?: string }
        return host.openUntitled(options.content ?? "", options.language ?? null)
      }
      return host.openDocument(toUri(target))
    },
    async findFiles(include: string | RelativePattern, exclude?: string | RelativePattern | null, maxResults?: number): Promise<Uri[]> {
      const glob = relativeGlob(include)
      if (glob === null) return []
      const excluded = exclude ? relativeGlob(exclude) : null
      const found = await server<{ paths: string[] }>("files/find", { include: glob, exclude: excluded, maxResults: maxResults ?? null })
      return found.paths.map((p) => Uri.file(p))
    },
    applyEdit,
    async saveAll(): Promise<boolean> {
      for (const doc of host.documents.values()) if (doc.isDirty && !doc.isUntitled) await doc.save()
      return true
    },
    createFileSystemWatcher(pattern: string | RelativePattern, ignoreCreate = false, ignoreChange = false, ignoreDelete = false) {
      const base = typeof pattern === "string" ? host.root : pattern.base
      const w = { glob: new Bun.Glob(typeof pattern === "string" ? pattern : pattern.pattern), base, change: new EventEmitter<Uri>(), remove: new EventEmitter<Uri>(), ignoreChange, ignoreDelete }
      watchers.add(w)
      return host.track({
        ignoreCreateEvents: ignoreCreate,
        ignoreChangeEvents: ignoreChange,
        ignoreDeleteEvents: ignoreDelete,
        onDidCreate: never<Uri>(),
        onDidChange: w.change.event,
        onDidDelete: w.remove.event,
        dispose: () => void watchers.delete(w),
      })
    },
    registerTextDocumentContentProvider: noop,
    registerFileSystemProvider: () => unsupported("workspace.registerFileSystemProvider"),
    registerTaskProvider: noop,
    updateWorkspaceFolders: () => false,
  }

  // commands

  const commands = {
    registerCommand: (id: string, callback: (...args: unknown[]) => unknown, thisArg?: unknown) =>
      host.registerCommand(id, thisArg ? callback.bind(thisArg) : callback),
    registerTextEditorCommand: (id: string, callback: (editor: HostEditor, edit: unknown, ...args: unknown[]) => unknown, thisArg?: unknown) =>
      host.registerCommand(id, async (...args: unknown[]) => {
        const editor = host.activeEditor()
        if (!editor) return
        const { TextEditorEdit } = await import("./documents")
        const builder = new TextEditorEdit()
        await callback.call(thisArg, editor, builder, ...args)
        if (builder.edits.length > 0) await editor.edit((b) => builder.edits.forEach((e) => b.replace(e.range, e.newText)))
      }),
    executeCommand: (id: string, ...args: unknown[]) => host.executeCommand(id, args),
    async getCommands(filterInternal = false): Promise<string[]> {
      const builtin = await ui.call("commands/builtinList", {})
      const all = [...new Set([...host.commands.keys(), ...builtin])]
      return filterInternal ? all.filter((c) => !c.startsWith("_")) : all
    },
    registerDiagnosticsCommand: noop,
  }

  // env

  const env = {
    appName: "vstui",
    appRoot: process.cwd(),
    appHost: "terminal",
    /** The display language vstui shows, never the system's `$LANG`. */
    get language() {
      return host.locale
    },
    get machineId() {
      return host.machineId
    },
    get sessionId() {
      return host.sessionId
    },
    uriScheme: "vstui",
    shell: process.env.SHELL ?? "/bin/sh",
    uiKind: types.UIKind.Desktop,
    remoteName: undefined,
    isNewAppInstall: false,
    isTelemetryEnabled: false,
    logLevel: LogLevel.Info,
    onDidChangeTelemetryEnabled: never<boolean>(),
    onDidChangeLogLevel: never<LogLevel>(),
    onDidChangeShell: never<string>(),
    clipboard: {
      readText: () => ui.call("env/clipboardRead", {}),
      writeText: async (text: string) => void (await ui.call("env/clipboardWrite", { text: String(text) })),
    },
    openExternal: (uri: Uri | string) => ui.call("env/openExternal", { uri: uri.toString() }),
    asExternalUri: async (uri: Uri) => uri,
    createTelemetryLogger: () => ({ logUsage() {}, logError() {}, dispose() {}, isUsageEnabled: false, isErrorsEnabled: false, onDidChangeEnableStates: never() }),
  }

  // languages

  function matchScore(selector: DocumentSelector, doc: HostDocument): number {
    if (Array.isArray(selector)) return Math.max(0, ...selector.map((s) => matchScore(s, doc)))
    const filter: DocumentFilter = typeof selector === "string" ? { language: selector } : (selector as DocumentFilter)
    let score = 0
    if (filter.language) {
      if (filter.language === doc.languageId) score = 10
      else if (filter.language === "*") score = 5
      else return 0
    }
    if (filter.scheme) {
      if (filter.scheme === doc.uri.scheme) score = Math.max(score, 10)
      else if (filter.scheme === "*") score = Math.max(score, 5)
      else return 0
    }
    if (filter.pattern) {
      const pattern = typeof filter.pattern === "string" ? filter.pattern : `${filter.pattern.base}/${filter.pattern.pattern}`
      const path = doc.fileName
      const relativePath = path.startsWith(`${host.root}/`) ? path.slice(host.root.length + 1) : path
      if (new Bun.Glob(pattern).match(path) || new Bun.Glob(pattern).match(relativePath)) score = Math.max(score, 10)
      else return 0
    }
    return score
  }

  function createDiagnosticCollection(name?: string) {
    const collectionName = name ?? `diagnostics${host.diagnostics.size + 1}`
    // The UI knows it by the extension and the name.
    const owner = `${host.callerExtension()?.installed.manifest.id ?? "vstui"}:${collectionName}`
    let key = owner
    for (let n = 2; host.diagnostics.has(key); n++) key = `${owner}#${n}`
    const entries = new Map<string, unknown[]>()
    host.diagnostics.set(key, entries)
    let disposed = false
    const changed = (uris: string[]) => {
      const unique = [...new Set(uris)]
      for (const uri of unique) host.publishDiagnostics(key, uri, entries.get(uri) ?? [])
      host.onDidChangeDiagnostics.fire({ uris: unique.map((u) => Uri.parse(u)) })
    }
    const collection = {
      name: collectionName,
      set(a: Uri | [Uri, unknown[] | undefined][], diags?: unknown[]) {
        if (disposed) return
        if (Array.isArray(a)) {
          // The list replaces what the collection had for its documents.
          for (const [uri] of a) entries.delete(uri.toString())
          for (const [uri, list] of a) {
            if (list) entries.set(uri.toString(), [...(entries.get(uri.toString()) ?? []), ...list])
            else entries.delete(uri.toString())
          }
          return changed(a.map(([u]) => u.toString()))
        }
        if (diags && diags.length > 0) entries.set(a.toString(), [...diags])
        else entries.delete(a.toString())
        changed([a.toString()])
      },
      delete(uri: Uri) {
        entries.delete(uri.toString())
        changed([uri.toString()])
      },
      clear() {
        const uris = [...entries.keys()]
        entries.clear()
        changed(uris)
      },
      forEach(cb: (uri: Uri, diags: unknown[], c: unknown) => void) {
        entries.forEach((d, u) => cb(Uri.parse(u), d, collection))
      },
      get: (uri: Uri) => entries.get(uri.toString()),
      has: (uri: Uri) => entries.has(uri.toString()),
      dispose() {
        if (disposed) return
        disposed = true
        const uris = [...entries.keys()]
        entries.clear()
        host.diagnostics.delete(key)
        changed(uris)
      },
      [Symbol.iterator]: () => [...entries].map(([u, d]) => [Uri.parse(u), d])[Symbol.iterator](),
    }
    return host.track(collection)
  }

  const provider = (kind: string) => (selector: DocumentSelector, p: unknown) => host.addProvider(kind, selector, p)
  const languages = {
    getLanguages: async () => host.knownLanguages(),
    match: matchScore,
    registerCompletionItemProvider: provider("completion"),
    registerHoverProvider: provider("hover"),
    registerWorkspaceSymbolProvider: (p: unknown) => host.addProvider("workspacesymbol", "*", p),
    registerCodeActionsProvider: (selector: DocumentSelector, p: unknown, metadata?: { providedCodeActionKinds?: types.CodeActionKind[] }) =>
      host.addProvider("codeactions", selector, p, metadata?.providedCodeActionKinds?.map(k => k.value)),
    registerSignatureHelpProvider: (selector: DocumentSelector, p: unknown, ...triggers: (string | { triggerCharacters: string[]; retriggerCharacters?: string[] })[]) => {
      const meta = triggers[0]
      const chars = typeof meta === "object" ? meta.triggerCharacters : triggers.filter((c): c is string => typeof c === "string")
      return host.addProvider("signaturehelp", selector, p, chars)
    },
    registerOnTypeFormattingEditProvider: (selector: DocumentSelector, p: unknown, ...chars: string[]) =>
      host.addProvider("ontypeformattingedit", selector, p, chars),
    registerDefinitionProvider: provider("definition"),
    createDiagnosticCollection,
    getDiagnostics(uri?: Uri) {
      const all = new Map<string, unknown[]>()
      for (const c of host.diagnostics.values()) for (const [u, d] of c) all.set(u, [...(all.get(u) ?? []), ...d])
      if (uri) return all.get(uri.toString()) ?? []
      return [...all].map(([u, d]) => [Uri.parse(u), d])
    },
    onDidChangeDiagnostics: host.onDidChangeDiagnostics.event,
    setTextDocumentLanguage: () => unsupported("languages.setTextDocumentLanguage"),
    setLanguageConfiguration: noop,
    createLanguageStatusItem: (id: string) => ({ id, text: "", severity: 0, dispose() {} }),
    ...Object.fromEntries(
      [
        "registerCodeLensProvider",
        "registerDocumentFormattingEditProvider",
        "registerDocumentRangeFormattingEditProvider",
        "registerDocumentSymbolProvider",
        "registerReferenceProvider",
        "registerRenameProvider",
        "registerDocumentHighlightProvider",
        "registerDocumentLinkProvider",
        "registerColorProvider",
        "registerFoldingRangeProvider",
        "registerSelectionRangeProvider",
        "registerTypeDefinitionProvider",
        "registerImplementationProvider",
        "registerDeclarationProvider",
        "registerCallHierarchyProvider",
        "registerTypeHierarchyProvider",
        "registerInlayHintsProvider",
        "registerDocumentSemanticTokensProvider",
        "registerDocumentRangeSemanticTokensProvider",
        "registerInlineCompletionItemProvider",
        "registerEvaluatableExpressionProvider",
        "registerLinkedEditingRangeProvider",
      ].map((name) => [name, provider(name.replace(/^register|Provider$/g, "").toLowerCase())]),
    ),
  }

  // extensions

  const extensions = {
    getExtension(id: string) {
      const ext = host.extensions.get(id.toLowerCase())
      return ext?.installed.enabled ? host.extensionObject(ext) : undefined
    },
    get all() {
      return [...host.extensions.values()].filter((e) => e.installed.enabled).map((e) => host.extensionObject(e))
    },
    onDidChange: host.onDidChangeExtensions.event,
  }

  // l10n: each extension gets its own bundle. The namespaces are shared by
  // the extensions of this host, so the caller is found from the stack, as
  // for the disposables it makes (see `callerExtension`).
  const l10n = {
    t(...params: unknown[]): string {
      const bundle = host.l10nBundle(host.callerExtension()).contents
      const first = params[0]
      if (typeof first === "string") {
        const rest = params.slice(1)
        // Rest args, or one object of named args.
        const args = typeof rest[0] === "object" && rest[0] !== null ? (rest[0] as Record<string, unknown>) : rest
        return formatL10n(bundleMessage(bundle, first) ?? first, args)
      }
      const options = (first ?? {}) as { message?: unknown; args?: Record<string | number, unknown> | unknown[]; comment?: string | string[] }
      const text = typeof options.message === "string" ? options.message : ""
      const key = options.comment ? `${text}/${Array.isArray(options.comment) ? options.comment.join("") : options.comment}` : text
      return formatL10n(bundleMessage(bundle, key) ?? text, options.args ?? [])
    },
    get bundle() {
      return host.l10nBundle(host.callerExtension()).contents
    },
    get uri() {
      const path = host.l10nBundle(host.callerExtension()).path
      return path ? Uri.file(path) : undefined
    },
  }

  return {
    version: API_VERSION,
    ...types,
    Uri,
    Position,
    Range,
    Selection,
    Disposable,
    EventEmitter,
    CancellationTokenSource,
    WorkspaceEdit,
    RelativePattern,
    window,
    workspace,
    commands,
    env,
    languages,
    extensions,
    l10n,
    debug: {
      activeDebugSession: undefined,
      breakpoints: [],
      onDidStartDebugSession: never(),
      onDidTerminateDebugSession: never(),
      onDidChangeActiveDebugSession: never(),
      onDidChangeBreakpoints: never(),
      onDidReceiveDebugSessionCustomEvent: never(),
      registerDebugConfigurationProvider: noop,
      registerDebugAdapterDescriptorFactory: noop,
      registerDebugAdapterTrackerFactory: noop,
      startDebugging: () => unsupported("debug.startDebugging"),
    },
    tasks: {
      registerTaskProvider: noop,
      taskExecutions: [],
      onDidStartTask: never(),
      onDidEndTask: never(),
      onDidStartTaskProcess: never(),
      onDidEndTaskProcess: never(),
      fetchTasks: async () => [],
      executeTask: () => unsupported("tasks.executeTask"),
    },
    scm: { createSourceControl: () => unsupported("scm.createSourceControl") },
    comments: { createCommentController: () => unsupported("comments.createCommentController") },
    authentication: {
      getSession: () => unsupported("authentication.getSession"),
      registerAuthenticationProvider: noop,
      onDidChangeSessions: never(),
    },
    notebooks: { createNotebookController: () => unsupported("notebooks.createNotebookController"), registerNotebookCellStatusBarItemProvider: noop },
    tests: { createTestController: () => unsupported("tests.createTestController") },
  }
}

export type VscodeApi = ReturnType<typeof createVscodeApi>
