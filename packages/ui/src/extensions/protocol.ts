// Messages between the UI and the extension host process.

import type {
  CharRange, ClientCommand, CodeActionsResult, HighlightItem, SelectionRangesResult, SignatureHelpResult,
} from "@vstui/protocol"
import type { CodeActionAsk, SignatureAsk, WorkspaceSymbol, WorkspaceSymbolList } from "../language-providers"
import type { SettingSchema, SettingsState, TextChange, TextRange, TextSelection } from "@vstui/protocol"
import type { GalleryExtension } from "./gallery"
import type { CommandContribution, KeybindingContribution, LanguageContribution, PaletteEntry } from "./manifest"
import type { InstallSource } from "./store"

/** An installed extension as the UI shows it. */
export type ExtensionInfo = {
  id: string
  key: string
  name: string
  displayName: string
  publisher: string
  version: string
  description: string
  path: string
  enabled: boolean
  active: boolean
  source: InstallSource
  /** Why activation failed, if it did. */
  activationError: string | null
  /** It does not run in Restricted Mode and waits for the folder's trust. */
  restricted: boolean
  commands: CommandContribution[]
  /** `menus.commandPalette`: when the palette lists the commands. */
  commandPalette: PaletteEntry[]
  keybindings: KeybindingContribution[]
  settings: SettingSchema[]
  languages: LanguageContribution[]
  themes: unknown[]
  snippets: unknown[]
  grammars: unknown[]
}

export type HostState = {
  extensions: ExtensionInfo[]
  /** Folders in the extensions folder that are not readable extensions. */
  problems: string[]
  /** Grows with every new state, so an answer that comes late does not undo a newer one. */
  revision: number
}

/** A document as the host keeps it. `text` is left out when not asked for. */
export type DocumentData = {
  uri: string
  path: string
  /** The server's language for the file, such as `rust`; null when it has none. */
  serverLanguage: string | null
  /** The server's VS Code language id, from `files.associations` and the file name. */
  languageId: string | null
  /** The language an untitled document was opened with. */
  language: string | null
  version: number
  dirty: boolean
  eol: string
  isUntitled: boolean
  text?: string
  selections: TextSelection[]
}

export type HostInit = {
  root: string
  extensionsDir: string
  settings: SettingsState
  documents: DocumentData[]
  activeUri: string | null
  /** Extensions that stopped answering in an earlier host of this window: they stay off. */
  unresponsive: string[]
  /** Workspace Trust: code from the folder may run. */
  trusted: boolean
  /** How long a language provider may take; the host answers without it after that. */
  providerMs: number
  /** The display language (VS Code's id, such as `ko`): `vscode.env.language`,
   * the manifests' package.nls texts and the extensions' l10n bundles. */
  locale: string
}

export type QuickPickItemData = { label: string; description?: string; detail?: string; picked?: boolean; separator?: boolean }

export type StatusItemData = {
  id: string
  /** The extension that made it. */
  extension: string
  text: string
  tooltip: string
  command: { command: string; args: unknown[] } | null
  alignment: "left" | "right"
  priority: number
  visible: boolean
}

/** Extension code the UI times: an activation, a command or a language provider. */
export type RunKind = "activate" | "command" | "provider"

/** Results of extensions' language providers. */
export type CompletionData = {
  label: string
  kind: number | null
  detail: string | null
  documentation: string | null
  insertText: string
  /** `insertText` is a snippet (from a `SnippetString`). */
  snippet: boolean
}
export type LocationData = { uri: string; range: TextRange }
export type DiagnosticData = { range: TextRange; message: string; severity: number; source: string | null; code: string | null }
/** A document symbol: chars (not UTF-16 units) of its name's line, the
 * lines of the whole symbol, LSP's kind (VS Code's plus one). */
export type SymbolData = {
  name: string
  detail?: string
  kind: number
  depth: number
  line: number
  start: number
  end: number
  startLine: number
  endLine: number
}
export type FoldingRangeData = { startLine: number; endLine: number; kind?: string }

export type ProviderInfo = { kind: string; languages: string[]; values: string[] }
export type ProviderContext = { uri: string; selections: TextSelection[] }
export type ActionData = { edit?: unknown; command?: ClientCommand }

/** Calls the UI makes to the host. */
export type HostMethods = {
  initialize: { params: HostInit; result: HostState }
  "extensions/list": { params: {}; result: HostState }
  /** Starts the activations of the window's start (`ids: null`), or of
   * extensions just installed or enabled. The UI calls it after it gave
   * their settings to the server, so `activate` reads the user's values.
   * It answers at once; the activations run after. */
  "extensions/activate": { params: { ids: string[] | null }; result: null }
  "extensions/installVsix": { params: { path: string }; result: { id: string; state: HostState } }
  "extensions/installGallery": { params: { namespace: string; name: string }; result: { id: string; state: HostState } }
  "extensions/search": { params: { query: string }; result: GalleryExtension[] }
  "extensions/setEnabled": { params: { id: string; enabled: boolean }; result: HostState }
  "extensions/uninstall": { params: { id: string }; result: HostState }
  "commands/execute": { params: { command: string; args: unknown[] }; result: unknown }
  "languages/completion": { params: { uri: string; line: number; character: number }; result: CompletionData[] }
  "languages/hover": { params: { uri: string; line: number; character: number }; result: string[] }
  "languages/definition": { params: { uri: string; line: number; character: number }; result: LocationData[] }
  "languages/diagnostics": { params: {}; result: Record<string, DiagnosticData[]> }
  /** Language providers return plain values across the process boundary. */
  "languages/codeActions": { params: ProviderContext & CodeActionAsk; result: CodeActionsResult }
  "languages/resolveAction": { params: { resultId: number; index: number }; result: ActionData | null }
  "languages/signatureHelp": { params: ProviderContext & SignatureAsk; result: SignatureHelpResult | null }
  "languages/highlights": { params: ProviderContext; result: HighlightItem[] | null }
  "languages/selections": { params: ProviderContext; result: SelectionRangesResult | null }
  "languages/format": { params: ProviderContext & { range?: CharRange; ch?: string }; result: TextChange[] | null }
  "languages/workspaceSymbols": { params: { query: string }; result: WorkspaceSymbolList }
  "languages/resolveSymbol": { params: { resultId: number; index: number }; result: WorkspaceSymbol | null }
  "languages/documentSymbols": { params: { uri: string }; result: SymbolData[] | null }
  "languages/foldingRanges": { params: { uri: string }; result: FoldingRangeData[] | null }
  shutdown: { params: {}; result: null }
}

/** Notifications the UI sends to the host. */
export type HostNotifications = {
  "documents/opened": DocumentData
  "documents/closed": { uri: string }
  "documents/changed": { uri: string; version: number }
  "documents/saved": { uri: string }
  "editor/active": { uri: string | null }
  "editor/selection": { uri: string }
  "configuration/changed": { settings: SettingsState }
  "files/changed": { paths: string[] }
  "workspace/trustChanged": { trusted: boolean }
}

/** Server methods the host may call through the UI. */
export const SERVER_PASSTHROUGH = [
  "fs/stat",
  "fs/readFile",
  "fs/writeFile",
  "fs/readDirectory",
  "fs/createDirectory",
  "fs/delete",
  "fs/rename",
  "files/find",
  "settings/update",
] as const
export type ServerPassthrough = (typeof SERVER_PASSTHROUGH)[number]

/** Calls the host makes to the UI. */
export type UiMethods = {
  "window/message": { params: { severity: "info" | "warning" | "error"; message: string; items: string[]; modal: boolean }; result: number | null }
  "window/quickPick": {
    params: { items: QuickPickItemData[]; canPickMany: boolean; placeHolder: string | null; title: string | null }
    result: number[] | null
  }
  "window/inputBox": {
    params: { prompt: string | null; value: string; placeHolder: string | null; password: boolean; title: string | null; validationMessage: string | null }
    result: string | null
  }
  "window/showDocument": { params: { uri: string; selection: TextSelection | null; preserveFocus: boolean }; result: null }
  "documents/open": { params: { uri: string }; result: DocumentData }
  "documents/openUntitled": { params: { content: string; language: string | null }; result: DocumentData }
  "documents/get": { params: { uri: string; includeText: boolean }; result: DocumentData }
  "documents/edit": { params: { uri: string; edits: TextChange[] }; result: DocumentData }
  "documents/save": { params: { uri: string }; result: boolean }
  "editor/select": { params: { uri: string; selections: TextSelection[] }; result: null }
  "editor/reveal": { params: { uri: string; line: number }; result: null }
  "server/call": { params: { method: ServerPassthrough; params: unknown }; result: unknown }
  "env/clipboardRead": { params: {}; result: string }
  "env/clipboardWrite": { params: { text: string }; result: null }
  "env/openExternal": { params: { uri: string }; result: boolean }
  "commands/builtin": { params: { command: string; args: unknown[] }; result: unknown }
  "commands/builtinList": { params: {}; result: string[] }
}

/** Notifications the host sends to the UI. */
export type UiNotifications = {
  "statusBar/update": StatusItemData
  "statusBar/remove": { id: string }
  /** A status bar message; `text: null` takes message `id` away. */
  "window/statusMessage": { id: number; text: string | null }
  "output/update": { name: string; text: string }
  "output/show": { name: string }
  "output/remove": { name: string }
  "extensions/changed": HostState
  "extensions/error": { id: string; message: string }
  /** Extension code starts (`done: false`) or ends: an `activate`, or a
   * command the UI runs. The UI times it to find a host that hangs. */
  "extensions/running": { token: number; id: string; kind: RunKind; done: boolean }
  /** The diagnostics a collection (`owner`, such as `publisher.name:collection`)
   * has for a document now; an empty list takes them away. */
  "languages/diagnostics": { owner: string; uri: string; diagnostics: DiagnosticData[] }
  /** Symbol or folding range providers were registered or disposed: the
   * UI asks again. */
  "languages/providers": { generation: number; providers: ProviderInfo[] }
}
