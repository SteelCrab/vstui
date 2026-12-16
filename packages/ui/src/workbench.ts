// The whole window: layout, open tabs, focus and key routing.

import { BoxRenderable, type CliRenderer, type KeyEvent, type PasteEvent } from "@opentui/core"
import type { BufferState, EditorCommand } from "@vstui/protocol"
import { basename } from "node:path"
import { EditorView } from "./editor-view"
import { FileTree } from "./file-tree"
import { editorAction, explorerAction, globalAction, type ExplorerAction, type GlobalAction } from "./keymap"
import { ActivityBar, ExplorerView, StatusBar, TabBar, type StatusMessage } from "./panels"
import type { RpcClient } from "./rpc"

export type WorkbenchOptions = {
  onQuit: () => void
}

type Focus = "editor" | "explorer"
type Confirm = { kind: "close"; bufferId: number } | { kind: "quit" }

export class Workbench {
  private tabs: BufferState[] = []
  private active = -1
  private focus: Focus = "editor"
  private sidebarOpen = true
  private message: StatusMessage | null = null
  private confirm: Confirm | null = null
  /** Tasks run one after another; see `run`. */
  private queue: Promise<void> = Promise.resolve()
  private textSize = { width: 80, height: 24 }

  private readonly tree: FileTree
  private readonly activity: ActivityBar
  private readonly explorer: ExplorerView
  private readonly tabBar: TabBar
  private readonly editor: EditorView
  private readonly status: StatusBar

  constructor(
    private readonly renderer: CliRenderer,
    private readonly rpc: RpcClient,
    private readonly root: string,
    private readonly options: WorkbenchOptions,
  ) {
    this.tree = new FileTree(root, async (path) => (await rpc.call("fs/list", { path })).entries)

    this.activity = new ActivityBar(renderer, () => this.input(async () => this.toggleSidebar()))
    this.explorer = new ExplorerView(renderer, (row) => this.input(() => this.clickTreeRow(row)))
    this.tabBar = new TabBar(renderer, {
      select: (i) => this.input(() => this.activate(i)),
      close: (i) =>
        this.input(async (confirm) => {
          await this.activate(i)
          await this.closeTab(confirm)
        }),
    })
    this.editor = new EditorView(renderer, {
      click: (row, col, extend) =>
        this.input(async () => {
          this.focus = "editor"
          await this.command({ type: "click", row, col, extend })
        }),
      scroll: (lines) => this.input(() => this.command({ type: "scroll", lines })),
      resize: (width, height) => {
        this.textSize = { width, height }
        this.run(() => this.command({ type: "resize", width, height }))
      },
    })
    this.status = new StatusBar(renderer)
    this.explorer.tree = this.tree

    const editorColumn = new BoxRenderable(renderer, { flexDirection: "column", flexGrow: 1 })
    editorColumn.add(this.tabBar)
    editorColumn.add(this.editor)
    const main = new BoxRenderable(renderer, { flexDirection: "row", flexGrow: 1 })
    main.add(this.activity)
    main.add(this.explorer)
    main.add(editorColumn)
    const window = new BoxRenderable(renderer, { flexDirection: "column", width: "100%", height: "100%" })
    window.add(main)
    window.add(this.status)
    renderer.root.add(window)
  }

  async start(openPath?: string): Promise<void> {
    this.renderer.keyInput.on("keypress", (k: KeyEvent) => this.input((confirm) => this.onKey(k, confirm)))
    this.renderer.keyInput.on("paste", (e: PasteEvent) => this.input(() => this.onPaste(e)))
    this.run(async () => {
      await this.tree.load()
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
    const global = globalAction(k)
    if (global) return this.onGlobal(global, confirm)
    if (this.focus === "explorer") {
      const action = explorerAction(k)
      if (action) await this.onExplorer(action)
      return
    }
    const action = editorAction(k)
    if (action) await this.command(action.command)
  }

  private async onPaste(e: PasteEvent): Promise<void> {
    if (this.focus !== "editor") return
    await this.command({ type: "insert", text: new TextDecoder().decode(e.bytes) })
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
        this.focus = this.focus === "editor" ? "explorer" : "editor"
        if (this.focus === "explorer") this.sidebarOpen = true
        return
      case "nextTab":
        return this.activate(this.active + 1)
      case "prevTab":
        return this.activate(this.active - 1)
    }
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

  private async clickTreeRow(row: number): Promise<void> {
    if (row >= this.tree.rows().length) return
    this.tree.select(row)
    this.focus = "explorer"
    await this.onExplorer({ kind: "activate" })
  }

  /** Sends a command to the active tab. */
  private async command(command: EditorCommand): Promise<void> {
    const tab = this.tabs[this.active]
    if (tab) this.update(await this.rpc.call("buffer/command", { bufferId: tab.bufferId, command }))
  }

  /** Opens a file in a tab, or shows its tab if it is open already. */
  private async openFile(path: string): Promise<void> {
    const existing = this.tabs.findIndex((t) => t.path === path)
    if (existing >= 0) {
      this.active = existing
    } else {
      const state = await this.rpc.call("buffer/open", { path, ...this.textSize })
      this.tabs.push(state)
      this.active = this.tabs.length - 1
    }
    this.focus = "editor"
  }

  private update(state: BufferState): void {
    const i = this.tabs.findIndex((t) => t.bufferId === state.bufferId)
    if (i >= 0) this.tabs[i] = state
  }

  /** Makes another tab active. The index wraps around. */
  private async activate(index: number): Promise<void> {
    if (this.tabs.length === 0) return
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
    this.editor.hasFocus = this.focus === "editor"
    this.explorer.visible = this.sidebarOpen
    this.explorer.hasFocus = this.focus === "explorer"
    this.activity.explorerOpen = this.sidebarOpen
    this.tabBar.tabs = this.tabs.map((t) => ({ title: basename(t.path), dirty: t.dirty }))
    this.tabBar.activeIndex = this.active
    this.status.workspace = basename(this.root)
    this.status.message = this.message
    this.status.rightItems = tab
      ? [
          `Ln ${tab.cursorLine}, Col ${tab.cursorCol}`,
          ...(tab.cursorCount > 1 ? [`${tab.cursorCount} cursors`] : []),
          tab.language ?? "plain text",
          "UTF-8",
        ]
      : []
    this.renderer.requestRender()
  }
}
