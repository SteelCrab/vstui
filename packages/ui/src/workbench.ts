// The whole window: layout, open tabs, focus and key routing.

import { BoxRenderable, type CliRenderer, type KeyEvent, type PasteEvent } from "@opentui/core"
import type {
  AgentsEventParams,
  BufferState,
  EditorCommand,
  FindAction,
  FsChangedParams,
  ScmResult,
  ScmStatus,
  SettingsLayer,
  SettingsScope,
  SettingsState,
  SettingValue,
} from "@vstui/protocol"
import { basename, join } from "node:path"
import { AgentsModel, AgentsView, providerName, type AgentsIntent } from "./agents-view"
import { commandByTitle, commandItems } from "./commands"
import { EditorView } from "./editor-view"
import { FileTree } from "./file-tree"
import { FIND_WIDTH, FindModel, FindWidget, type FindIntent } from "./find-widget"
import {
  chordAction,
  editorAction,
  explorerAction,
  globalAction,
  terminalKeeps,
  type EditorAction,
  type ExplorerAction,
  type GlobalAction,
  type LanguageCommand,
  type TerminalCommand,
} from "./keymap"
import { LanguageUi } from "./language"
import { languageName } from "./languages"
import { PanelView } from "./panel"
import {
  ActivityBar,
  ExplorerView,
  iconSet,
  PlaceholderView,
  SIDEBAR_WIDTH,
  StatusBar,
  TabBar,
  VIEW_TITLES,
  type ActivityItem,
  type Icons,
  type SidebarView,
  type StatusMessage,
} from "./panels"
import { fileItem, filterItems, PICKER_WIDTH, PickerModel, PickerView, symbolItem, type PickerIntent } from "./picker"
import type { SymbolItem } from "@vstui/protocol"
import type { RpcClient } from "./rpc"
import {
  badgeCount,
  branchLabel,
  decorations,
  discardQuestion,
  ScmModel,
  ScmView,
  type ScmAction,
  type ScmIntent,
} from "./scm-view"
import { plural, replaceQuestion, SearchModel, SearchView, type SearchIntent } from "./search-view"
import { SettingsModel, SettingsView, type SettingsIntent } from "./settings-view"
import { TerminalUi } from "./terminal-ui"

export type Clipboard = { write: (text: string) => void }

export type WorkbenchOptions = {
  onQuit: () => void
  /** The system clipboard. By default copies go to the terminal with OSC 52. */
  clipboard?: Clipboard
  /** Activity bar icons; see `iconSet`. */
  icons?: Icons
}

type Focus = "editor" | "sidebar" | "find" | "panel"
/** A place to go back to: a line and char of a file. */
type Location = { path: string; line: number; col: number }
type Confirm =
  | { kind: "close"; bufferId: number }
  | { kind: "quit" }
  | { kind: "replaceAll" }
  | { kind: "discard"; paths: string[] }
  | { kind: "commitAll" }

/** Typing in the search view searches after this long without a key. */
export const SEARCH_DELAY_MS = 250
/** The source control status is read again this long after the last file
 * or git change. */
export const SCM_DELAY_MS = 300

export class Workbench {
  private tabs: BufferState[] = []
  private active = -1
  private focus: Focus = "editor"
  private sidebarOpen = true
  private sidebarView: SidebarView = "explorer"
  private message: StatusMessage | null = null
  private confirm: Confirm | null = null
  /** Tasks run one after another; see `run`. */
  private queue: Promise<void> = Promise.resolve()
  private textSize = { width: 80, height: 24 }
  /** The last copy. Ctrl+V pastes it; it remembers whether it was whole lines. */
  private clip: { text: string; linewise: boolean } | null = null
  private readonly clipboard: Clipboard

  private readonly tree: FileTree
  private readonly activity: ActivityBar
  private readonly explorer: ExplorerView
  /** Shows the views that later stages build. */
  private readonly placeholder: PlaceholderView
  private readonly searchModel = new SearchModel()
  private readonly searchView: SearchView
  private searchTimer: ReturnType<typeof setTimeout> | null = null
  private readonly scmModel = new ScmModel()
  private readonly scmView: ScmView
  private scmTimer: ReturnType<typeof setTimeout> | null = null
  /** The status the explorer's decorations come from. */
  private decorated: ScmStatus | null = null
  private readonly agentsModel = new AgentsModel()
  private readonly agentsView: AgentsView
  /** Redraws the "Working…" seconds while a turn runs. */
  private agentsTimer: ReturnType<typeof setInterval> | null = null
  private readonly settingsModel = new SettingsModel()
  private readonly settingsView: SettingsView
  /** Errors in the settings files already shown in the status bar. */
  private settingsErrors = new Set<string>()
  /** `workbench.sideBar.width`. */
  private sidebarWidth = SIDEBAR_WIDTH
  /** `files.exclude`, to see when the explorer must list again. */
  private exclude = ""
  private readonly icons: Icons
  private readonly tabBar: TabBar
  private readonly editor: EditorView
  private readonly status: StatusBar
  private readonly findModel = new FindModel()
  private readonly findWidget: FindWidget
  private readonly picker = new PickerModel()
  private readonly pickerView: PickerView
  /** What accepting an item of a list in the picker does. */
  private pickList: ((index: number) => Promise<void>) | null = null
  /** What accepting the text of a prompt in the picker does. */
  private pickPrompt: ((text: string) => Promise<void>) | null = null
  /** The symbols the picker's `@` mode lists, and the buffer state they are of. */
  private symbols: { seq: number; bufferId: number; items: SymbolItem[] } | null = null
  private readonly lang: LanguageUi
  private readonly panel: PanelView
  private panelOpen = false
  private readonly term: TerminalUi
  /** Ctrl+K was pressed; the next key completes the chord. */
  private chord = false
  /** Where Go Back and Go Forward go. */
  private back: Location[] = []
  private forward: Location[] = []

  constructor(
    private readonly renderer: CliRenderer,
    private readonly rpc: RpcClient,
    private readonly root: string,
    private readonly options: WorkbenchOptions,
  ) {
    this.tree = new FileTree(root, async (path) => (await rpc.call("fs/list", { path })).entries)
    this.clipboard = options.clipboard ?? { write: (text) => void renderer.copyToClipboardOSC52(text) }

    // A click outside the picker closes it, as focus moves to what was clicked.
    const click = (task: (confirm: Confirm | null) => Promise<void>) =>
      this.input(async (confirm) => {
        this.picker.open = false
        await task(confirm)
      })
    this.icons = options.icons ?? iconSet(undefined)
    this.activity = new ActivityBar(renderer, this.icons, (item) =>
      click(async () => this.onActivity(item)),
    )
    this.explorer = new ExplorerView(renderer, (row) => click(() => this.clickTreeRow(row)))
    this.placeholder = new PlaceholderView(renderer)
    this.searchView = new SearchView(renderer, this.searchModel, {
      focus: (field) =>
        click(async () => {
          this.focus = "sidebar"
          this.searchModel.field = field
        }),
      toggle: (option) =>
        click(async () => {
          this.searchModel.toggle(option)
          await this.searchNow()
        }),
      // The question says "press Enter", so Enter must reach the replace field.
      replaceAll: () =>
        click(async (confirm) => {
          this.focus = "sidebar"
          this.searchModel.field = "replace"
          await this.replaceAll(confirm)
        }),
      row: (index) =>
        click(async () => {
          this.focus = "sidebar"
          this.searchModel.field = "results"
          this.searchModel.selected = index
          const intent = this.searchModel.activate()
          if (intent) await this.onSearch(intent, null)
        }),
    })
    this.scmView = new ScmView(renderer, this.scmModel, {
      focus: () =>
        click(async () => {
          this.focus = "sidebar"
          this.scmModel.field = "message"
        }),
      // The questions say "press Enter", so Enter must reach the message.
      commit: () =>
        click(async (confirm) => {
          this.focus = "sidebar"
          this.scmModel.field = "message"
          await this.commit(confirm)
        }),
      init: () => click(() => this.scmInit()),
      // Delete must reach the list for a discard question.
      action: (index, action) =>
        click(async (confirm) => {
          this.focus = "sidebar"
          this.scmModel.field = "list"
          this.scmModel.selected = index
          await this.scmAction(action, confirm)
        }),
      row: (index) =>
        click(async () => {
          this.focus = "sidebar"
          this.scmModel.field = "list"
          this.scmModel.selected = index
          const intent = this.scmModel.activate()
          if (intent) await this.onScm(intent, null)
        }),
    })
    this.agentsView = new AgentsView(renderer, this.agentsModel, {
      focus: () =>
        click(async () => {
          this.focus = "sidebar"
        }),
    })
    this.settingsView = new SettingsView(renderer, this.settingsModel, {
      focus: (field) =>
        click(async () => {
          this.focus = "sidebar"
          this.settingsModel.field = field
        }),
      scope: (scope) =>
        click(async () => {
          this.focus = "sidebar"
          this.settingsModel.showScope(scope)
        }),
      row: (index) =>
        click(async () => {
          this.focus = "sidebar"
          this.settingsModel.field = "list"
          if (this.settingsModel.rows()[index]?.kind !== "group") this.settingsModel.selected = index
        }),
      value: (index) =>
        click(async () => {
          this.focus = "sidebar"
          this.settingsModel.field = "list"
          this.settingsModel.selected = index
          const intent = this.settingsModel.activate()
          if (intent) await this.onSettings(intent)
        }),
    })
    this.tabBar = new TabBar(renderer, {
      select: (i) => click(() => this.activate(i)),
      close: (i) =>
        click(async (confirm) => {
          await this.activate(i)
          await this.closeTab(confirm)
        }),
    })
    this.editor = new EditorView(renderer, {
      click: (row, col, extend) =>
        click(async () => {
          this.focus = "editor"
          await this.command({ type: "click", row, col, extend })
        }),
      scroll: (lines) => this.input(() => this.command({ type: "scroll", lines })),
      hover: (cell) => this.lang.mouseAt(cell),
      definition: () => this.input(() => this.lang.command("definition")),
      resize: (width, height) => {
        this.textSize = { width, height }
        this.run(() => this.command({ type: "resize", width, height }))
      },
    })
    this.status = new StatusBar(renderer, { problems: () => click(async () => this.showPanel("problems")) })
    this.lang = new LanguageUi(renderer, rpc, root, {
      tab: () => this.tabs[this.active] ?? null,
      update: (state) => this.update(state),
      openAt: (path, line, start, end) => this.openAt(path, line, start, end),
      flash: (text, error) => this.flash(text, error),
      run: (task) => this.run(task),
      pick: (placeholder, items, accept) => {
        this.lang.closeAll()
        this.picker.showList(placeholder, items)
        this.pickList = accept
      },
    })
    this.term = new TerminalUi(rpc, {
      run: (task) => this.run(task),
      flash: (text, error) => this.flash(text, error),
      empty: () => this.leaveEmptyTerminal(),
    })
    this.panel = new PanelView(renderer, {
      click: (row) =>
        click(async () => {
          this.focus = "panel"
          if (this.panel.active()?.id === "terminal") return
          if (this.lang.problemsContent.click(row) === "open") await this.openProblem()
        }),
      scroll: (direction, row, col) =>
        this.input(async () => {
          if (this.panel.active()?.id === "terminal") await this.term.wheel(direction, row, col)
        }),
      action: (id) =>
        click(async () => {
          this.term.select(Number(id))
          this.focus = "panel"
        }),
      select: (id) =>
        click(async () => {
          this.panel.activeId = id
          this.focus = "panel"
        }),
      close: () =>
        click(async () => {
          this.panelOpen = false
          if (this.focus === "panel") this.focus = "editor"
        }),
    })
    this.panel.tabs = [this.lang.problemsContent, this.term.content]
    this.explorer.tree = this.tree
    this.findWidget = new FindWidget(renderer, this.findModel, {
      toggle: (option) =>
        this.input(async () => {
          this.findModel.toggle(option)
          await this.onFind("search")
        }),
      focus: (field) =>
        this.input(async () => {
          this.focus = "find"
          if (field === "find" || this.findModel.replaceMode) this.findModel.field = field
        }),
    })

    this.pickerView = new PickerView(renderer, this.picker, {
      accept: (index) =>
        this.input(async () => {
          this.picker.selected = index
          await this.onPicker("accept")
        }),
    })

    const editorColumn = new BoxRenderable(renderer, { flexDirection: "column", flexGrow: 1 })
    editorColumn.add(this.tabBar)
    editorColumn.add(this.editor)
    editorColumn.add(this.findWidget)
    editorColumn.add(this.panel)
    const main = new BoxRenderable(renderer, { flexDirection: "row", flexGrow: 1 })
    main.add(this.activity)
    main.add(this.explorer)
    main.add(this.placeholder)
    main.add(this.searchView)
    main.add(this.scmView)
    main.add(this.agentsView)
    main.add(this.settingsView)
    main.add(editorColumn)
    const window = new BoxRenderable(renderer, { flexDirection: "column", width: "100%", height: "100%" })
    window.add(main)
    window.add(this.status)
    window.add(this.pickerView)
    window.add(this.lang.hoverWidget)
    window.add(this.lang.completionWidget)
    window.add(this.lang.renameWidget)
    renderer.root.add(window)
  }

  async start(openPath?: string): Promise<void> {
    this.rpc.on("fs/changed", (params) => this.run(() => this.onFsChanged(params)))
    this.rpc.on("settings/changed", (params) =>
      this.run(async () => {
        await this.applySettings(params.state)
        for (const state of params.buffers) this.update(state)
      }),
    )
    this.rpc.on("agents/event", (params) => this.run(async () => this.onAgentEvent(params)))
    this.rpc.on("scm/changed", (params) =>
      this.run(async () => {
        for (const state of params.buffers) this.update(state)
        this.scheduleScm()
      }),
    )
    this.renderer.keyInput.on("keypress", (k: KeyEvent) => this.input((confirm) => this.onKey(k, confirm)))
    this.renderer.keyInput.on("paste", (e: PasteEvent) => this.input(() => this.onPaste(e)))
    this.run(async () => {
      await this.applySettings(await this.rpc.call("settings/get", {}))
      await this.tree.load()
      await this.refreshScm()
      if (openPath) await this.openFile(openPath)
    })
    await this.queue
  }

  /**
   * Runs `task` after all earlier tasks, so it sees their results: the open
   * tabs, the active tab and the buffer states. Only event handlers call this.
   * Tasks call each other directly; a task that queued more work would run
   * that work after input that came later.
   */
  private run(task: () => Promise<void>): void {
    this.queue = this.queue
      .then(task)
      .catch((e: unknown) => this.flash(e instanceof Error ? e.message : String(e), true))
      .finally(() => this.sync())
  }

  /**
   * Runs a task for one user input. A "press again" question is open only
   * until the next input: the task gets it, and any other input drops it.
   */
  private input(task: (confirm: Confirm | null) => Promise<void>): void {
    this.run(async () => {
      const confirm = this.confirm
      this.confirm = null
      if (confirm) this.message = null
      await task(confirm)
    })
  }

  private async onKey(k: KeyEvent, confirm: Confirm | null): Promise<void> {
    if (this.chord) {
      this.chord = false
      this.message = null
      const action = chordAction(k)
      if (action) return this.onGlobal(action, confirm)
      return this.flash("The key combination (Ctrl+K, …) is not a command.", false)
    }
    // The rename box takes every key until Enter or Escape.
    if (this.lang.rename.open && this.focus === "editor" && !this.picker.open) {
      await this.lang.key(k)
      return
    }
    const global = globalAction(k)
    if (this.picker.open) {
      // The picker takes every key but the ones that open it again or quit.
      if (global?.kind === "quickOpen" || global?.kind === "commandPalette" || global?.kind === "quit") {
        return this.onGlobal(global, confirm)
      }
      const intent = this.picker.key(k)
      if (intent) await this.onPicker(intent)
      return
    }
    this.leaveEmptyTerminal()
    // A focused terminal takes every key but the few it keeps.
    if (this.terminalFocused()) return global && terminalKeeps(global) ? this.onGlobal(global, confirm) : this.term.key(k)
    if (global) return this.onGlobal(global, confirm)
    if (this.focus === "sidebar") return this.onSidebarKey(k, confirm)
    if (this.focus === "panel") return this.onPanelKey(k)
    if (this.focus === "find") {
      const intent = this.findModel.key(k)
      if (intent) await this.onFind(intent)
      return
    }
    if (await this.lang.key(k)) return
    const action = editorAction(k)
    if (action) await this.onEditor(action)
  }

  /** A key for the panel's PROBLEMS tab. */
  private async onPanelKey(k: KeyEvent): Promise<void> {
    const intent = this.lang.problems.key(k)
    if (intent === "close") this.focus = "editor"
    if (intent === "open") await this.openProblem()
  }

  /** Opens the selected problem's file at its start. */
  private async openProblem(): Promise<void> {
    const current = this.lang.problems.current()
    if (!current) return
    const { line, column } = current.problem
    await this.openAt(current.path, line, column, column)
  }

  /** The TERMINAL tab without terminals has nothing to type into: the
   * focus goes back to the editor, as VS Code does when the last terminal
   * closes. The tab stays, with how to open one. */
  private leaveEmptyTerminal(): void {
    if (this.focus === "panel" && this.panel.active()?.id === "terminal" && !this.term.model.current()) this.focus = "editor"
  }

  /** The terminal shows in the panel and has the keys. */
  private terminalFocused(): boolean {
    return this.focus === "panel" && this.panelOpen && this.panel.active()?.id === "terminal"
  }

  /** View: Toggle Terminal (VS Code): shows the terminal, with a new one
   * when there is none, and focuses it; when it is focused, hides the panel. */
  private async toggleTerminal(): Promise<void> {
    if (this.terminalFocused()) {
      this.panelOpen = false
      this.focus = "editor"
      return
    }
    this.showPanel("terminal")
    if (!this.term.model.current()) await this.newTerminal()
  }

  /** Terminal: Create New Terminal. */
  private async newTerminal(): Promise<void> {
    this.showPanel("terminal")
    this.term.guessWidth(this.editor.width)
    await this.term.create()
  }

  private async onTerminal(command: TerminalCommand): Promise<void> {
    switch (command) {
      case "kill":
        return this.term.kill()
      case "next":
      case "previous":
        this.showPanel("terminal")
        this.term.model.next(command === "next" ? 1 : -1)
        return
      case "clear":
        return this.term.clear()
      case "rename": {
        const entry = this.term.model.current()
        if (!entry) return
        this.lang.closeAll()
        this.pickList = null
        this.picker.showPrompt("Enter terminal name", entry.name, "Press Enter to rename the terminal, Escape to cancel.")
        this.pickPrompt = async (name) => this.term.rename(name)
        return
      }
    }
  }

  /** Shows the panel with a tab and focuses it. */
  private showPanel(id: string): void {
    this.panelOpen = true
    this.panel.activeId = id
    this.focus = "panel"
  }

  /** View: Toggle Panel, and View: Toggle Problems: shows the tab and
   * focuses it; when it is focused already, hides the panel. */
  private togglePanel(id: string | null): void {
    const tabId = id ?? this.panel.active()?.id ?? "problems"
    if (this.panelOpen && this.focus === "panel" && this.panel.active()?.id === tabId) {
      this.panelOpen = false
      this.focus = "editor"
      return
    }
    this.showPanel(tabId)
  }

  /** Opens a file with a range of a line selected; Go Back returns to
   * where the cursor was. */
  private async openAt(path: string, line: number, start: number, end: number): Promise<void> {
    const here = this.here()
    if (here) {
      this.back.push(here)
      if (this.back.length > 50) this.back.shift()
      this.forward = []
    }
    await this.openFile(path)
    await this.command({ type: "select", line, start, end })
  }

  /** Where the cursor is. */
  private here(): Location | null {
    const tab = this.tabs[this.active]
    return tab ? { path: tab.path, line: tab.cursorLine - 1, col: tab.cursorCol - 1 } : null
  }

  /** Go Back (`back`) or Go Forward. */
  private async navigate(back: boolean): Promise<void> {
    const to = (back ? this.back : this.forward).pop()
    if (!to) return
    const here = this.here()
    if (here) (back ? this.forward : this.back).push(here)
    await this.openFile(to.path)
    await this.command({ type: "select", line: to.line, start: to.col, end: to.col })
  }

  private async onLanguage(command: LanguageCommand): Promise<void> {
    if (command === "symbols") return this.openPicker("@")
    if (command === "back" || command === "forward") return this.navigate(command === "back")
    if (this.focus !== "editor" && command !== "restart") this.focus = "editor"
    return this.lang.command(command)
  }

  /** A key for the focused sidebar view. */
  private async onSidebarKey(k: KeyEvent, confirm: Confirm | null): Promise<void> {
    if (this.sidebarView === "explorer") {
      const action = explorerAction(k)
      if (action) await this.onExplorer(action)
      return
    }
    if (this.sidebarView === "search") {
      const intent = this.searchModel.key(k)
      if (intent) await this.onSearch(intent, confirm)
      return
    }
    if (this.sidebarView === "scm") {
      const intent = this.scmModel.key(k)
      if (intent) await this.onScm(intent, confirm)
      return
    }
    if (this.sidebarView === "settings") {
      const intent = this.settingsModel.key(k)
      if (intent) await this.onSettings(intent)
      return
    }
    if (this.sidebarView === "agents") {
      const intent = this.agentsModel.key(k)
      if (intent) await this.onAgents(intent)
      return
    }
    if (k.name === "escape") this.focus = "editor"
  }

  /** What a key in the agents view asks for. */
  private async onAgents(intent: AgentsIntent): Promise<void> {
    switch (intent.kind) {
      case "close":
        this.focus = "editor"
        return
      case "send":
        return this.agentsSend(intent.prompt)
      case "stop":
        await this.rpc.call("agents/stop", {})
        return
    }
  }

  /** Sends a prompt with the active editor; the server refuses it while a
   * turn runs, and the prompt stays in the input. */
  private async agentsSend(prompt: string): Promise<void> {
    const tab = this.tabs[this.active]
    const result = await this.rpc.call("agents/send", { prompt, bufferId: tab?.bufferId ?? null })
    this.agentsModel.begin(result.turn, prompt, result.context, Date.now())
    this.agentsModel.input.set("")
    if (!this.agentsTimer) {
      this.agentsTimer = setInterval(() => {
        if (this.agentsModel.running) this.renderer.requestRender()
        else this.stopAgentsTimer()
      }, 1000)
      this.agentsTimer.unref?.()
    }
  }

  private stopAgentsTimer(): void {
    if (this.agentsTimer) clearInterval(this.agentsTimer)
    this.agentsTimer = null
  }

  private onAgentEvent(params: AgentsEventParams): void {
    this.agentsModel.apply(params.turn, params.event)
    if (!this.agentsModel.running) this.stopAgentsTimer()
  }

  /** Stops any turn, forgets the session and clears the transcript. */
  private async agentsNew(): Promise<void> {
    await this.rpc.call("agents/new", {})
    this.agentsModel.clear()
    this.stopAgentsTimer()
  }

  private async onSearch(intent: SearchIntent, confirm: Confirm | null): Promise<void> {
    switch (intent) {
      case "close":
        this.focus = "editor"
        return
      case "change":
        return this.scheduleSearch()
      case "searchNow":
        return this.searchNow()
      case "open":
        return this.openMatch()
      case "replaceAll":
        return this.replaceAll(confirm)
    }
  }

  /** Searches once typing pauses. The search runs in the queue and reads
   * the fields then, so it always uses the latest query. */
  private scheduleSearch(): void {
    if (this.searchTimer) clearTimeout(this.searchTimer)
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null
      this.run(() => this.searchNow())
    }, SEARCH_DELAY_MS)
  }

  private async searchNow(): Promise<void> {
    if (this.searchTimer) clearTimeout(this.searchTimer)
    this.searchTimer = null
    const model = this.searchModel
    if (!model.query.text) return model.setResult(null)
    model.setResult(await this.rpc.call("workspace/search", model.params()))
  }

  /** Opens the selected match with it selected. */
  private async openMatch(): Promise<void> {
    const row = this.searchModel.current()
    if (row?.kind !== "match") return
    await this.openFile(join(this.root, row.path))
    const { line, start, end } = row.match
    await this.command({ type: "select", line, start, end })
  }

  /** Replaces every match in the workspace. The first press searches again
   * and asks; the second replaces, then searches again. */
  private async replaceAll(confirm: Confirm | null): Promise<void> {
    const model = this.searchModel
    if (confirm?.kind !== "replaceAll") {
      await this.searchNow()
      const r = model.result
      if (!r || r.error || r.matchCount === 0) return
      this.confirm = { kind: "replaceAll" }
      return this.flash(replaceQuestion(r, model.replace.text), false)
    }
    const params = model.params()
    const done = await this.rpc.call("workspace/replace", { ...params, replacement: model.replace.text })
    for (const state of done.buffers) this.update(state)
    if (done.errors.length > 0) this.flash(`Could not write ${done.errors.join(", ")}`, true)
    else this.flash(`Replaced ${plural(done.replaced, "match", "matches")} in ${plural(done.files, "file")}`, false)
    await this.searchNow()
  }

  private async onScm(intent: ScmIntent, confirm: Confirm | null): Promise<void> {
    switch (intent) {
      case "close":
        this.focus = "editor"
        return
      case "commit":
        return this.commit(confirm)
      case "open":
        return this.openChange()
      case "toggleStage":
        return this.scmAction(this.scmModel.targets()?.group === "staged" ? "unstage" : "stage", confirm)
      case "discard":
        return this.scmAction("discard", confirm)
      case "init":
        return this.scmInit()
    }
  }

  /** Reads the status after files or git's folder stop changing. */
  private scheduleScm(): void {
    if (this.scmTimer) clearTimeout(this.scmTimer)
    this.scmTimer = setTimeout(() => {
      this.scmTimer = null
      this.run(() => this.refreshScm())
    }, SCM_DELAY_MS)
  }

  private async refreshScm(): Promise<void> {
    if (this.scmTimer) clearTimeout(this.scmTimer)
    this.scmTimer = null
    this.scmModel.setStatus(await this.rpc.call("scm/status", {}))
  }

  /** Shows what a source control action did. */
  private applyScm(result: ScmResult): void {
    this.scmModel.setStatus(result.status)
    for (const state of result.buffers) this.update(state)
    this.reportConflicts(result.conflicts)
    if (result.error) this.flash(result.error, true)
  }

  /** Stages, unstages or discards the selected row's changes. A discard
   * asks first; the same discard again confirms. */
  private async scmAction(action: ScmAction, confirm: Confirm | null): Promise<void> {
    const targets = this.scmModel.targets()
    if (!targets || targets.changes.length === 0) return
    // A renamed file's old path comes back to the index with it.
    const paths = targets.changes.flatMap((c) => (action === "unstage" && c.origPath ? [c.path, c.origPath] : [c.path]))
    if (action !== "discard") {
      return this.applyScm(await this.rpc.call(action === "stage" ? "scm/stage" : "scm/unstage", { paths }))
    }
    if (targets.group !== "changes") return
    if (confirm?.kind !== "discard" || confirm.paths.join("\0") !== paths.join("\0")) {
      this.confirm = { kind: "discard", paths }
      return this.flash(discardQuestion(targets.changes), false)
    }
    this.applyScm(await this.rpc.call("scm/discard", { paths }))
  }

  /** Commits the message (VS Code): with nothing staged it asks to commit
   * every change. */
  private async commit(confirm: Confirm | null): Promise<void> {
    const repo = this.scmModel.status?.repo
    if (!repo) return
    const message = this.scmModel.message.text.trim()
    if (!message) {
      this.scmModel.field = "message"
      return this.flash("Type a commit message first.", true)
    }
    let all = false
    if (repo.staged.length === 0) {
      if (repo.changes.length === 0) return this.flash("There are no changes to commit.", false)
      if (confirm?.kind !== "commitAll") {
        this.confirm = { kind: "commitAll" }
        return this.flash(`No staged changes. Press Enter again to commit all ${plural(repo.changes.length, "change")}.`, false)
      }
      all = true
    }
    const result = await this.rpc.call("scm/commit", { message, all })
    this.applyScm(result)
    if (result.error) return
    this.scmModel.message.set("")
    this.flash(`Committed to ${result.status.repo?.branch ?? repo.branch}.`, false)
  }

  /** Opens the selected change's file. A deleted file has nothing to open. */
  private async openChange(): Promise<void> {
    const row = this.scmModel.current()
    const repo = this.scmModel.status?.repo
    if (row?.kind !== "file" || !repo) return
    if (row.change.kind === "deleted") return this.flash(`${basename(row.change.path)} is deleted.`, true)
    await this.openFile(join(repo.root, row.change.path))
  }

  private async scmInit(): Promise<void> {
    this.applyScm(await this.rpc.call("scm/init", {}))
  }

  /** What a key or click in the settings view asks for. */
  private async onSettings(intent: SettingsIntent): Promise<void> {
    switch (intent.kind) {
      case "close":
        this.focus = "editor"
        return
      case "set":
        return this.setSetting(intent.scope, intent.key, intent.value)
      case "openFile":
        return this.openSettingsFile(intent.scope)
      case "notSet":
        return this.flash(intent.message, false)
      case "invalid":
        return this.flash(intent.message, true)
    }
  }

  /** Writes one setting to a settings file; `null` removes it there. */
  private async setSetting(scope: SettingsScope, key: string, value: SettingValue | null): Promise<void> {
    const result = await this.rpc.call("settings/update", { scope, key, value })
    await this.applySettings(result.state)
    for (const state of result.buffers) this.update(state)
    if (result.error) this.flash(result.error, true)
  }

  /** Opens a settings.json in a tab; the server creates a missing one. */
  private async openSettingsFile(scope: SettingsScope): Promise<void> {
    const { path } = await this.rpc.call("settings/file", { scope })
    await this.openFile(path)
  }

  /** Shows new settings and applies what the UI owns: line numbers,
   * change marks, the sidebar width, and `files.exclude` in the explorer.
   * Each error in a settings file is flashed once, when it appears. */
  private async applySettings(state: SettingsState): Promise<void> {
    this.settingsModel.setState(state)
    const value = state.effective
    this.editor.lineNumbers = value["editor.lineNumbers"] !== "off"
    this.editor.changeMarks = value["scm.diffDecorations"] !== false
    const width = value["workbench.sideBar.width"]
    this.sidebarWidth = typeof width === "number" ? width : SIDEBAR_WIDTH
    const command = value["agents.customCommand"]
    this.agentsModel.provider = providerName(String(value["agents.provider"] ?? "claude"), Array.isArray(command) ? command : [])
    // The status bar is narrow: the file's scope instead of its path.
    const named = (name: string, layer: SettingsLayer | null) =>
      (layer?.errors ?? []).map((e) => `${name} settings: ${e.startsWith(`${layer!.path}: `) ? e.slice(layer!.path.length + 2) : e}`)
    const errors = [...named("User", state.user), ...named("Workspace", state.workspace)]
    const fresh = errors.find((e) => !this.settingsErrors.has(e))
    this.settingsErrors = new Set(errors)
    if (fresh) this.flash(fresh, true)
    const exclude = JSON.stringify(value["files.exclude"] ?? [])
    if (exclude !== this.exclude) {
      const first = this.exclude === ""
      this.exclude = exclude
      if (!first) await this.tree.refresh([this.root])
    }
  }

  /** A click on the activity bar (VS Code): the showing view's icon hides
   * the sidebar, another icon, the gear too, shows its view. */
  private async onActivity(item: ActivityItem): Promise<void> {
    if (this.sidebarOpen && this.sidebarView === item) return this.toggleSidebar()
    return this.showView(item)
  }

  /** Shows the sidebar with `view` and focuses it. Search focuses its query. */
  private async showView(view: SidebarView): Promise<void> {
    this.sidebarOpen = true
    this.sidebarView = view
    this.focus = "sidebar"
    if (view === "search") this.searchModel.field = "query"
    if (view === "settings") this.settingsModel.field = "query"
    if (view === "scm") {
      this.scmModel.field = "message"
      await this.refreshScm()
    }
  }

  private async onEditor(action: EditorAction): Promise<void> {
    switch (action.kind) {
      case "command":
        // Escape closes the find bar before it drops extra cursors.
        if (action.command.type === "collapseCursors" && this.findModel.open) return this.onFind("close")
        return this.command(action.command)
      case "copy":
        return this.copy(action.cut)
      case "paste":
        if (this.clip) await this.command({ type: "paste", ...this.clip })
        return
    }
  }

  /** Copies, or cuts, to the system clipboard and to `clip`. */
  private async copy(cut: boolean): Promise<void> {
    const tab = this.tabs[this.active]
    if (!tab) return
    const result = await this.rpc.call("buffer/copy", { bufferId: tab.bufferId, cut })
    this.update(result.state)
    this.clip = { text: result.text, linewise: result.linewise }
    this.clipboard.write(result.text)
  }

  private async onPaste(e: PasteEvent): Promise<void> {
    const text = new TextDecoder().decode(e.bytes)
    if (this.picker.open) {
      this.picker.input.insert(text)
      return this.onPicker("change")
    }
    if (this.focus === "find") {
      const field = this.findModel.field
      ;(field === "find" ? this.findModel.find : this.findModel.replace).insert(text)
      if (field === "find") await this.onFind("search")
      return
    }
    if (this.focus === "sidebar" && this.sidebarView === "scm") {
      if (this.scmModel.field === "message") this.scmModel.message.insert(text)
      return
    }
    if (this.focus === "sidebar" && this.sidebarView === "agents") {
      this.agentsModel.input.insert(text)
      return
    }
    if (this.focus === "sidebar" && this.sidebarView === "settings") {
      const field = this.settingsModel.field
      if (field !== "list") (field === "query" ? this.settingsModel.query : this.settingsModel.edit).insert(text)
      return
    }
    if (this.focus === "sidebar" && this.sidebarView === "search") {
      const input = this.searchModel.input()
      input?.insert(text)
      if (input && this.searchModel.field !== "replace") this.scheduleSearch()
      return
    }
    this.leaveEmptyTerminal()
    if (this.terminalFocused()) return this.term.paste(text)
    if (this.focus === "panel") {
      this.lang.problems.filter.insert(text)
      this.lang.problems.move(0)
      return
    }
    if (this.lang.rename.open) {
      this.lang.rename.input.insert(text)
      return
    }
    if (this.focus !== "editor") return
    await this.command({ type: "insert", text })
  }

  private async onGlobal(action: GlobalAction, confirm: Confirm | null): Promise<void> {
    switch (action.kind) {
      case "save":
        return this.save()
      case "closeTab":
        return this.closeTab(confirm)
      case "quit":
        return this.quit(confirm)
      case "toggleSidebar":
        return this.toggleSidebar()
      case "toggleFocus":
        this.focus = this.focus === "editor" ? "sidebar" : "editor"
        if (this.focus === "sidebar") this.sidebarOpen = true
        return
      case "showView":
        return this.showView(action.view)
      case "openSettingsFile":
        return this.openSettingsFile(action.scope)
      case "agentsNew":
        return this.agentsNew()
      case "agentsStop":
        await this.rpc.call("agents/stop", {})
        return
      case "language":
        return this.onLanguage(action.command)
      case "togglePanel":
        return this.togglePanel(null)
      case "toggleProblems":
        return this.togglePanel("problems")
      case "toggleTerminal":
        return this.toggleTerminal()
      case "newTerminal":
        return this.newTerminal()
      case "terminal":
        return this.onTerminal(action.command)
      case "chord":
        this.chord = true
        return this.flash("(Ctrl+K) was pressed. Waiting for second key of chord...", false)
      case "nextTab":
        return this.activate(this.active + 1)
      case "prevTab":
        return this.activate(this.active - 1)
      case "find":
        return this.openFind(false)
      case "replace":
        return this.openFind(true)
      case "findNext":
        return this.onFind("next")
      case "findPrevious":
        return this.onFind("previous")
      case "quickOpen":
        return this.openPicker("")
      case "commandPalette":
        return this.openPicker(">")
    }
  }

  private async openPicker(text: string): Promise<void> {
    this.lang.closeAll()
    this.pickList = null
    this.picker.show(text)
    await this.onPicker("change")
  }

  /** The symbols of the active editor, asked for once per state. */
  private async editorSymbols(): Promise<SymbolItem[]> {
    const tab = this.tabs[this.active]
    if (!tab) return []
    if (this.symbols?.bufferId !== tab.bufferId || this.symbols.seq !== tab.seq) {
      const { symbols } = await this.rpc.call("language/symbols", { bufferId: tab.bufferId })
      this.symbols = { seq: tab.seq, bufferId: tab.bufferId, items: symbols }
    }
    return this.symbols.items
  }

  private async onPicker(intent: PickerIntent): Promise<void> {
    const picker = this.picker
    switch (intent) {
      case "close":
        picker.open = false
        return
      case "change":
        if (picker.mode === "commands") return picker.setItems(commandItems(picker.query()))
        if (picker.mode === "list") return picker.setItems(picker.filterList())
        if (picker.mode === "prompt") return picker.setItems([])
        if (picker.mode === "symbols") return picker.setItems(filterItems(picker.query(), (await this.editorSymbols()).map(symbolItem)))
        return picker.setItems((await this.rpc.call("files/search", { query: picker.query(), limit: 50 })).items.map(fileItem))
      case "accept": {
        const item = picker.current()
        const mode = picker.mode
        picker.open = false
        if (mode === "prompt") return this.pickPrompt?.(picker.input.text)
        if (!item) return
        if (mode === "files") return this.openFile(join(this.root, item.id))
        if (mode === "list") return this.pickList?.(Number(item.id))
        if (mode === "symbols") {
          const symbol = this.symbols?.items[Number(item.id)]
          const tab = this.tabs[this.active]
          if (symbol && tab) await this.openAt(tab.path, symbol.line, symbol.start, symbol.end)
          return
        }
        const command = commandByTitle(item.id)
        if (!command) return
        const action = command.action
        if (action.kind === "command" || action.kind === "copy" || action.kind === "paste") return this.onEditor(action)
        return this.onGlobal(action, null)
      }
    }
  }

  private async openFind(replace: boolean): Promise<void> {
    if (!this.tabs[this.active]) return
    this.findModel.show(replace)
    this.focus = "find"
    if (this.findModel.find.text) await this.onFind("search")
  }

  /** Runs a find bar request on the active tab. */
  private async onFind(intent: FindIntent): Promise<void> {
    const tab = this.tabs[this.active]
    if (intent === "close") {
      this.findModel.open = false
      this.focus = "editor"
      // Other tabs may still hold matches from before a tab switch.
      for (const t of this.tabs.filter((t) => t.find)) await this.find(t, { type: "close" })
      return
    }
    if (!tab || (intent !== "search" && !this.findModel.find.text)) return
    const query = this.findModel.query()
    const replacement = this.findModel.replace.text
    // This tab may not have the query yet, for example after a tab switch.
    if (intent !== "search" && !tab.find) {
      await this.find(tab, { type: "search", query })
      // The search selects the first match from the cursor on: that is "next".
      if (intent === "next") return
    }
    const actions: Record<Exclude<FindIntent, "close">, FindAction> = {
      search: { type: "search", query },
      next: { type: "next" },
      previous: { type: "previous" },
      replace: { type: "replace", replacement },
      replaceAll: { type: "replaceAll", replacement },
      selectAll: { type: "selectAll" },
    }
    await this.find(tab, actions[intent])
    if (intent === "selectAll") this.focus = "editor"
  }

  private async find(tab: BufferState, action: FindAction): Promise<void> {
    this.update(await this.rpc.call("buffer/find", { bufferId: tab.bufferId, action }))
  }

  private async onExplorer(action: ExplorerAction): Promise<void> {
    switch (action.kind) {
      case "move":
        return this.tree.move(action.delta)
      case "collapse":
        return this.tree.collapse()
      case "toggleFocus":
        this.focus = "editor"
        return
      case "activate": {
        const file = await this.tree.activate()
        if (file) await this.openFile(file.path)
        return
      }
    }
  }

  /** Files changed on disk: refresh the explorer and show reloaded buffers. */
  private async onFsChanged(params: FsChangedParams): Promise<void> {
    await this.tree.refresh(params.paths)
    for (const state of params.buffers) this.update(state)
    this.reportConflicts(params.conflicts)
    this.scheduleScm()
  }

  /** Names open buffers whose file changed while they had unsaved changes. */
  private reportConflicts(ids: number[]): void {
    const names = ids.flatMap((id) => {
      const tab = this.tabs.find((t) => t.bufferId === id)
      return tab ? [basename(tab.path)] : []
    })
    if (names.length > 0) this.flash(`${names.join(", ")} changed on disk. Your unsaved changes are kept.`, true)
  }

  private async clickTreeRow(row: number): Promise<void> {
    if (row >= this.tree.rows().length) return
    this.tree.select(row)
    this.focus = "sidebar"
    await this.onExplorer({ kind: "activate" })
  }

  /** Sends a command to the active tab. */
  private async command(command: EditorCommand): Promise<void> {
    const tab = this.tabs[this.active]
    if (!tab) return
    this.update(await this.rpc.call("buffer/command", { bufferId: tab.bufferId, command }))
    this.lang.afterCommand(command)
  }

  /** Opens a file in a tab, or shows its tab if it is open already. */
  private async openFile(path: string): Promise<void> {
    const existing = this.tabs.findIndex((t) => t.path === path)
    if (existing >= 0) {
      this.active = existing
    } else {
      const state = await this.rpc.call("buffer/open", { path, ...this.textSize })
      // Another name for an open file (a symlink) gets the same buffer back.
      const same = this.tabs.findIndex((t) => t.bufferId === state.bufferId)
      if (same >= 0) {
        this.tabs[same] = state
        this.active = same
      } else {
        this.tabs.push(state)
        this.active = this.tabs.length - 1
      }
    }
    this.focus = "editor"
  }

  /** Shows a new state of an open buffer. An older one is dropped: a file
   * change notification can arrive after a newer reply. */
  private update(state: BufferState): void {
    const i = this.tabs.findIndex((t) => t.bufferId === state.bufferId)
    if (i >= 0 && state.seq >= this.tabs[i]!.seq) this.tabs[i] = state
  }

  /** Makes another tab active. The index wraps around. */
  private async activate(index: number): Promise<void> {
    if (this.tabs.length === 0) return
    this.lang.closeAll()
    this.active = (index + this.tabs.length) % this.tabs.length
    this.focus = "editor"
    // The tab may have been drawn at another size.
    await this.command({ type: "resize", ...this.textSize })
  }

  private async save(): Promise<void> {
    const tab = this.tabs[this.active]
    if (!tab) return
    this.update(await this.rpc.call("buffer/save", { bufferId: tab.bufferId }))
    this.flash(`Saved ${basename(tab.path)}`, false)
  }

  private async closeTab(confirm: Confirm | null): Promise<void> {
    const tab = this.tabs[this.active]
    if (!tab) return
    const confirmed = confirm?.kind === "close" && confirm.bufferId === tab.bufferId
    if (tab.dirty && !confirmed) {
      this.confirm = { kind: "close", bufferId: tab.bufferId }
      return this.flash(`Unsaved changes in ${basename(tab.path)}. Press Ctrl+W again to close without saving.`, true)
    }
    await this.rpc.call("buffer/close", { bufferId: tab.bufferId })
    this.tabs = this.tabs.filter((t) => t.bufferId !== tab.bufferId)
    this.active = Math.min(this.active, this.tabs.length - 1)
    this.message = null
  }

  private async quit(confirm: Confirm | null): Promise<void> {
    const dirty = this.tabs.filter((t) => t.dirty).length
    if (dirty > 0 && confirm?.kind !== "quit") {
      this.confirm = { kind: "quit" }
      return this.flash(`Unsaved changes in ${dirty} file(s). Press Ctrl+Q again to quit without saving.`, true)
    }
    this.options.onQuit()
  }

  private toggleSidebar(): void {
    this.sidebarOpen = !this.sidebarOpen
    if (!this.sidebarOpen) this.focus = "editor"
  }

  /** Shows a message in the status bar. The next sync draws it. */
  private flash(text: string, error: boolean): void {
    this.message = { text, error }
  }

  /** Copies state into the views and asks for a new frame. */
  private sync(): void {
    const tab = this.tabs[this.active] ?? null
    this.editor.state = tab
    this.editor.hasFocus = this.focus === "editor" && !this.picker.open
    this.findWidget.visible = this.findModel.open && tab !== null
    this.findWidget.hasFocus = this.focus === "find" && !this.picker.open
    this.pickerView.visible = this.picker.open
    // Read back, `width` is the last layout's value, so keep the new one here.
    const pickerWidth = Math.max(20, Math.min(PICKER_WIDTH, this.renderer.width - 4))
    this.pickerView.width = pickerWidth
    this.pickerView.left = Math.max(0, Math.floor((this.renderer.width - pickerWidth) / 2))
    this.pickerView.height = this.pickerView.rows()
    this.findWidget.status = tab?.find ?? null
    this.findWidget.height = this.findWidget.rows()
    this.findWidget.width = Math.max(24, Math.min(FIND_WIDTH, this.editor.width - 2))
    this.explorer.visible = this.sidebarOpen && this.sidebarView === "explorer"
    this.explorer.hasFocus = this.focus === "sidebar"
    const built = ["explorer", "search", "scm", "agents", "settings"].includes(this.sidebarView)
    this.placeholder.visible = this.sidebarOpen && !built
    this.agentsView.visible = this.sidebarOpen && this.sidebarView === "agents"
    this.agentsView.hasFocus = this.focus === "sidebar" && !this.picker.open
    this.settingsView.visible = this.sidebarOpen && this.sidebarView === "settings"
    this.settingsView.hasFocus = this.focus === "sidebar" && !this.picker.open
    // Read back, `width` is the last layout's value, so keep the new one here.
    for (const view of [this.explorer, this.placeholder, this.searchView, this.scmView, this.agentsView, this.settingsView]) {
      view.width = this.sidebarWidth
    }
    this.searchView.visible = this.sidebarOpen && this.sidebarView === "search"
    this.searchView.hasFocus = this.focus === "sidebar" && !this.picker.open
    this.scmView.visible = this.sidebarOpen && this.sidebarView === "scm"
    this.scmView.hasFocus = this.focus === "sidebar" && !this.picker.open
    const scm = this.scmModel.status
    if (this.decorated !== scm) {
      this.decorated = scm
      this.explorer.decorations = decorations(scm)
    }
    this.activity.badges = { scm: badgeCount(scm) }
    this.status.branch = scm?.repo ? branchLabel(scm.repo, this.icons.glyph.scm) : ""
    this.placeholder.title = VIEW_TITLES[this.sidebarView]
    this.activity.active = this.sidebarOpen ? this.sidebarView : null
    this.tabBar.tabs = this.tabs.map((t) => ({ title: basename(t.path), dirty: t.dirty }))
    this.tabBar.activeIndex = this.active
    this.status.workspace = basename(this.root)
    // With nothing flashed, the problem at the cursor shows (VS Code's
    // status bar does this with `problems.showCurrentInStatus`).
    this.status.message = this.message ?? (tab?.problem ? { text: tab.problem, error: false } : null)
    this.status.problems = this.lang.statusProblems()
    this.status.hint = this.lang.statusHint(tab)
    this.status.rightItems = tab
      ? [
          `Ln ${tab.cursorLine}, Col ${tab.cursorCol}`,
          ...(tab.cursorCount > 1 ? [`${tab.cursorCount} cursors`] : []),
          languageName(tab.language),
          "UTF-8",
        ]
      : []
    this.panel.visible = this.panelOpen
    this.panel.hasFocus = this.focus === "panel" && !this.picker.open
    if (this.focus === "panel" && !this.panelOpen) this.focus = "editor"
    const editorFocused = this.focus === "editor" && !this.picker.open
    const gutter = this.editor.gutter()
    const area = { x: this.editor.x + gutter, y: this.editor.y, width: this.editor.textArea().width, height: this.editor.height }
    const primary = tab?.frame.cursors.find((c) => c.primary)
    const cursor = primary ? { x: area.x + primary.col, y: area.y + primary.row } : null
    this.lang.place(tab, cursor, area, editorFocused)
    this.editor.hasFocus = editorFocused && !this.lang.rename.open
    this.renderer.requestRender()
  }
}
