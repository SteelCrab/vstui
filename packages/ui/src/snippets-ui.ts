// Snippets in the workbench: snippet completions, Insert Snippet,
// Configure User Snippets, Tab and Shift+Tab between tab stops, a choice's
// options in the completion list, and `editor.tabCompletion`.

import type { BufferState, CompletionEntry, CompletionResult, EditorCommand, SnippetFileTarget } from "@vstui/protocol"
import type { PickRequest } from "./extensions/service"
import type { KeyInput } from "./keymap"
import type { LanguageProvider } from "./language-providers"
import { knownLanguages, languageName } from "./languages"
import type { RpcClient } from "./rpc"

export type SnippetCommand = "insert" | "configure" | "next" | "prev" | "leave"

/** The snippet commands as VS Code names them. */
export const SNIPPET_COMMANDS: { id: string; title?: string; aliases?: string[]; command: SnippetCommand; keys?: string[]; when?: string }[] = [
  { id: "editor.action.insertSnippet", title: "Snippets: Insert Snippet", command: "insert", when: "editorTextFocus && !editorReadonly" },
  // VS Code's earlier name is still found.
  { id: "workbench.action.openSnippets", title: "Snippets: Configure Snippets", aliases: ["Preferences: Configure User Snippets"], command: "configure" },
  { id: "jumpToNextSnippetPlaceholder", command: "next", keys: ["tab"], when: "editorTextFocus && hasNextTabstop && inSnippetMode" },
  { id: "jumpToPrevSnippetPlaceholder", command: "prev", keys: ["shift+tab"], when: "editorTextFocus && hasPrevTabstop && inSnippetMode" },
  { id: "leaveSnippet", command: "leave", keys: ["escape", "shift+escape"], when: "editorTextFocus && inSnippetMode" },
]

/** The context keys of a buffer's snippet mode. */
export function snippetContext(tab: BufferState | null): { inSnippetMode: boolean; hasNextTabstop: boolean; hasPrevTabstop: boolean } {
  const s = tab?.snippet
  return { inSnippetMode: !!s, hasNextTabstop: !!s?.hasNext, hasPrevTabstop: !!s?.hasPrev }
}

/** LSP's `CompletionItemKind.Value`, for a choice's options. */
const VALUE_KIND = 12

/** What the snippets need from the workbench. Keys run in the input
 * queue; Insert Snippet and Configure Snippets wait for the picker, so they
 * run outside it and change the workbench through `queued`. */
export interface SnippetsHost {
  queued<T>(task: () => Promise<T>): Promise<T>
  tab(): BufferState | null
  update(state: BufferState): void
  pick(request: PickRequest): Promise<number[] | string | null>
  flash(text: string, error: boolean): void
  clipboard(): string
  openFile(path: string): Promise<void>
  /** The workspace folder's name. */
  folderName(): string
  /** Shows items in the completion list. */
  showCompletion(bufferId: number, result: CompletionResult, provider: LanguageProvider): void
}

export class SnippetsUi {
  /** `editor.tabCompletion`: `off`, `on`, `onlySnippets`. */
  tabCompletion = "off"
  /** Whether a language has snippets, as last asked; typing asks for
   * completions in a language with snippets even without a server. */
  private hasSnippets = new Map<string, boolean>()
  /** The last completion list, to insert an item of it. */
  private lists = new Map<number, CompletionEntry[]>()
  private nextList = 1

  constructor(
    private readonly rpc: RpcClient,
    private readonly host: SnippetsHost,
  ) {}

  /** The snippets as a completion provider. */
  readonly provider: LanguageProvider = {
    completion: async (tab) => {
      const result = await this.rpc.call("snippets/completion", { bufferId: tab.bufferId })
      const resultId = this.nextList++
      this.lists.clear()
      this.lists.set(resultId, result.items)
      this.hasSnippets.set(tab.language ?? "", result.items.length > 0)
      return { ...result, resultId }
    },
    applyCompletion: async (bufferId, resultId, index) => {
      const item = this.lists.get(resultId)?.[index]
      if (!item?.snippet) throw new Error("The snippet is gone.")
      return this.insert(bufferId, item.snippet, true)
    },
  }

  /** Whether typing in a tab should ask for completions: its language has
   * snippets. The first time it is asked in the background. */
  serves(tab: BufferState | null): boolean {
    if (!tab) return false
    const language = tab.language ?? ""
    const known = this.hasSnippets.get(language)
    if (known !== undefined) return known
    this.hasSnippets.set(language, false)
    void this.rpc
      .call("snippets/completion", { bufferId: tab.bufferId })
      .then((r) => this.hasSnippets.set(language, r.items.length > 0))
      .catch(() => this.hasSnippets.delete(language))
    return false
  }

  /** Snippet files changed (a save, an extension): ask again. */
  forget(): void {
    this.hasSnippets.clear()
  }

  /** Whether a saved file is a snippet file. */
  static isSnippetFile(path: string): boolean {
    return path.endsWith(".code-snippets") || /[\\/]snippets[\\/][^\\/]+\.json$/.test(path)
  }

  private async insert(bufferId: number, snippet: string, replaceWord: boolean): Promise<BufferState> {
    const state = await this.rpc.call("snippets/insert", { bufferId, snippet, replaceWord, clipboard: this.host.clipboard() })
    this.afterMove(state)
    return state
  }

  /** After the cursor moved to a tab stop: a choice shows its options. */
  afterMove(state: BufferState): void {
    const choices = state.snippet?.choices
    if (!choices?.length) return
    const items: CompletionEntry[] = choices.map((c, i) => ({
      label: c,
      kind: VALUE_KIND,
      filterText: c,
      sortText: String(i).padStart(4, "0"),
      insertText: c,
      preselect: i === 0,
    }))
    const resultId = this.nextList++
    const provider: LanguageProvider = {
      applyCompletion: (bufferId, _resultId, index) =>
        this.rpc.call("buffer/command", { bufferId, command: { type: "insert", text: choices[index] ?? "" } }),
    }
    this.host.showCompletion(state.bufferId, { resultId, items, isIncomplete: false, prefix: "" }, provider)
  }

  /** A key in the editor, before the editor's own: Tab and Shift+Tab move
   * between tab stops, Escape leaves snippet mode; with
   * `editor.tabCompletion`, Tab after a snippet's prefix inserts it.
   * `true` when the key was taken. */
  async key(k: KeyInput): Promise<boolean> {
    const tab = this.host.tab()
    if (!tab || tab.readOnly) return false
    const plain = !k.ctrl && !k.meta && !k.option
    if (tab.snippet && plain) {
      if (k.name === "tab") {
        await this.move(tab, k.shift ? "prevTabstop" : "nextTabstop")
        return true
      }
      if (k.name === "escape") {
        await this.move(tab, "leaveSnippet")
        return true
      }
    }
    if (k.name === "tab" && plain && !k.shift && this.tabCompletion !== "off") return this.tabComplete(tab)
    return false
  }

  private async move(tab: BufferState, type: "nextTabstop" | "prevTabstop" | "leaveSnippet"): Promise<void> {
    const command: EditorCommand = { type }
    const state = await this.rpc.call("buffer/command", { bufferId: tab.bufferId, command })
    this.host.update(state)
    if (type !== "leaveSnippet") this.afterMove(state)
  }

  /** Tab after a word that is a snippet's prefix inserts the snippet. */
  private async tabComplete(tab: BufferState): Promise<boolean> {
    const result = await this.rpc.call("snippets/completion", { bufferId: tab.bufferId }).catch(() => null)
    if (!result || result.prefix === "") return false
    const item = result.items.find((i) => i.label === result.prefix)
    if (!item?.snippet) return false
    this.host.update(await this.insert(tab.bufferId, item.snippet, true))
    return true
  }

  /** A command. Insert Snippet and Configure Snippets must not be awaited
   * in the input queue: they wait for the picker. */
  async command(command: SnippetCommand, arg?: unknown): Promise<void> {
    switch (command) {
      case "insert":
        return this.insertCommand(arg).catch((e: unknown) => this.flash(messageOf(e), true))
      case "configure":
        return this.configure().catch((e: unknown) => this.flash(messageOf(e), true))
      case "next":
      case "prev":
      case "leave": {
        const tab = this.host.tab()
        if (tab?.snippet) await this.move(tab, command === "next" ? "nextTabstop" : command === "prev" ? "prevTabstop" : "leaveSnippet")
        return
      }
    }
  }

  private flash(text: string, error: boolean): Promise<void> {
    return this.host.queued(async () => this.host.flash(text, error))
  }

  /** Inserts a snippet in a tab that is still the active one. */
  private insertQueued(bufferId: number, snippet: string): Promise<void> {
    return this.host.queued(async () => {
      if (this.host.tab()?.bufferId !== bufferId) return
      this.host.update(await this.insert(bufferId, snippet, false))
    })
  }

  /** Snippets: Insert Snippet. VS Code's arguments name a snippet
   * (`{ name }`) or give one (`{ snippet }`). */
  private async insertCommand(arg: unknown): Promise<void> {
    const tab = this.host.tab()
    if (!tab) return this.flash("Open a file to insert a snippet.", false)
    if (tab.readOnly) return this.flash("The editor is read-only.", false)
    const given = arg && typeof arg === "object" ? (arg as { name?: unknown; snippet?: unknown }) : {}
    if (typeof given.snippet === "string") return this.insertQueued(tab.bufferId, given.snippet)
    const list = await this.rpc.call("snippets/list", { bufferId: tab.bufferId })
    for (const error of list.errors) await this.flash(error, true)
    if (typeof given.name === "string") {
      const named = list.snippets.find((s) => s.name === given.name)
      if (!named) return this.flash(`There is no snippet "${given.name}".`, true)
      return this.insertQueued(tab.bufferId, named.body)
    }
    if (list.snippets.length === 0) {
      return this.flash(`No snippets for ${languageName(tab.language ?? undefined)}. Snippets: Configure Snippets adds some.`, false)
    }
    const answer = await this.host.pick({
      kind: "items",
      title: null,
      placeholder: "Select a snippet",
      items: list.snippets.map((s) => ({
        label: s.prefixes[0] ?? s.name,
        description: s.prefixes[0] ? `${s.name} (${s.source})` : s.source,
        detail: s.description || undefined,
      })),
      canPickMany: false,
    })
    const chosen = Array.isArray(answer) && answer[0] !== undefined ? list.snippets[answer[0]] : undefined
    if (chosen) await this.insertQueued(tab.bufferId, chosen.body)
  }

  /** Snippets: Configure Snippets: a new global or workspace snippets file,
   * or a language's file; the file opens. */
  private async configure(): Promise<void> {
    const languages = knownLanguages()
    const current = this.host.tab()?.language
    const ordered = current && languages.includes(current) ? [current, ...languages.filter((l) => l !== current)] : languages
    const fixed = [
      { label: "New Global Snippets file...", detail: "Snippets for every language, in your user folder" },
      { label: `New Snippets file for '${this.host.folderName()}'...`, detail: "Snippets shared with the workspace, in .vscode" },
    ]
    const answer = await this.host.pick({
      kind: "items",
      title: null,
      placeholder: "Select Snippets File or Create Snippets",
      items: [...fixed, ...ordered.map((id) => ({ label: languageName(id), description: `(${id})` }))],
      canPickMany: false,
    })
    if (!Array.isArray(answer) || answer[0] === undefined) return
    let target: SnippetFileTarget
    if (answer[0] < fixed.length) {
      const name = await this.host.pick({
        kind: "input",
        title: null,
        prompt: "Type snippet file name",
        placeholder: "my-snippets",
        value: "",
        password: false,
        message: null,
      })
      if (typeof name !== "string" || name.trim() === "") return
      target = answer[0] === 0 ? { kind: "global", name: name.trim() } : { kind: "workspace", name: name.trim() }
    } else {
      target = { kind: "language", languageId: ordered[answer[0] - fixed.length]! }
    }
    const { path } = await this.rpc.call("snippets/file", { target })
    this.forget()
    await this.host.queued(() => this.host.openFile(path))
  }
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
