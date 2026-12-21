import type { RemoteFolder } from "@vstui/protocol"
import type { Chat, Conversations } from "./agent-workspace"
import { isChatTitle } from "./chat-title"
import { t } from "./l10n"
import { pickMenu, type MenuHost } from "./menu-host"
import { SavedLayouts, type SavedLayout } from "./saved-layouts"
import { MAX_PANES, parentSplit, removeLeaf, replaceLeaf, splitLeaf, splitTabs, type SplitDirection, type SplitTree } from "./split-tree"

function shellName(name: string): string {
  return isChatTitle(name) ? name : t("Terminal")
}

function shellState(chat: Chat) {
  if (chat.terminal || chat.tab.selectedId !== chat.layoutId) return
  const { shells, restoredShells, restoredIndex } = chat.tab
  if (!shells.list.length && !restoredShells.length) return
  return {
    shells: shells.list.map(entry => shellName(entry.name)).concat(restoredShells),
    activeShell: shells.list.length ? shells.active : restoredIndex,
  }
}

function sameShells(chat: Chat, saved: SavedLayout["tabs"][number]): boolean {
  if (chat.terminal || chat.tab.selectedId !== chat.layoutId) return !saved.shells
  const { shells, restoredShells, restoredIndex } = chat.tab
  const live = shells.list
  if (!saved.shells) return !live.length && !restoredShells.length
  return saved.activeShell === (live.length ? shells.active : restoredIndex)
    && saved.shells.length === live.length + restoredShells.length
    && saved.shells.every((name, i) => i < live.length
      ? live[i]!.name === name || shellName(live[i]!.name) === name
      : restoredShells[i - live.length] === name)
}

/** Logical layout is independent of the space available in the terminal. */
export class ChatLayout {
  tree: SplitTree
  private hidden = new WeakMap<Chat["tab"], { tree: SplitTree; active: string }>()
  private store?: SavedLayouts
  private previous?: SavedLayout
  private pending?: ReturnType<typeof setTimeout>

  constructor(private sessions: Conversations, private report: (text: string, error: boolean) => void) {
    this.tree = { tab: sessions.active.layoutId }
  }

  get split(): boolean { return "axis" in this.tree }
  get canDivide(): boolean { return splitTabs(this.tree).length < MAX_PANES }

  get others(): Chat[] {
    const ids = splitTabs(this.tree)
    return this.sessions.chats.filter(chat => chat !== this.sessions.active && ids.includes(chat.layoutId))
  }

  select(chat: Chat): void {
    if (chat === this.sessions.active) return
    this.sessions.active = this.show(this.sessions.active, chat)
  }

  restore(layout: SavedLayout): void {
    this.tree = layout.tree
    this.hidden = new WeakMap()
    for (const slot of layout.tabs) {
      if (!slot.shells) continue
      const chat = this.sessions.chats.find(c => c.layoutId === slot.id)
      if (!chat || chat.terminal || chat.shells.current()) continue
      chat.tab.restoredShells = slot.shells.slice()
      chat.tab.restoredIndex = slot.activeShell ?? 0
    }
    for (const state of layout.hidden ?? []) {
      const chat = this.sessions.chats.find(c => c.layoutId === state.active)
      if (chat) this.hidden.set(chat.workspaceTab, state)
    }
  }

  /** A shell may exit while hidden. Older layouts can also mix panes from several tabs. */
  private tabLayout(tab: Chat["tab"], tree: SplitTree, active: string) {
    const members = this.sessions.chats.filter(c => c.workspaceTab === tab)
    for (const id of splitTabs(tree)) {
      if (members.some(c => c.layoutId === id)) continue
      const next = removeLeaf(tree, id)
      if (!next) return
      tree = next
    }
    const ids = splitTabs(tree)
    if (!ids.includes(active)) active = ids.includes(tab.selectedId) ? tab.selectedId : ids[0]!
    return { tree, active }
  }

  private resume(chat: Chat): Chat {
    const tab = chat.workspaceTab
    const saved = this.hidden.get(tab)
    this.hidden.delete(tab)
    const state = saved && this.tabLayout(tab, saved.tree, saved.active)
    if (!state) {
      this.tree = { tab: chat.layoutId }
      return chat
    }
    this.tree = state.tree
    const ids = splitTabs(this.tree)
    if (ids.includes(chat.layoutId)) return chat
    if (chat.layoutId === tab.selectedId) {
      const focused = this.sessions.chats.find(c => c.layoutId === state.active)
      if (focused?.terminal) return focused
    }
    this.tree = replaceLeaf(this.tree, ids.includes(tab.selectedId) ? tab.selectedId : state.active, chat.layoutId)
    return chat
  }

  private show(previous: Chat, chat: Chat): Chat {
    const ids = splitTabs(this.tree)
    if (ids.includes(chat.layoutId)) return chat
    const visible = this.sessions.chats.filter(c => ids.includes(c.layoutId))
    const members = visible.filter(c => c.workspaceTab === chat.workspaceTab)
    if (members.length) {
      const current = members.find(c => c.layoutId === chat.workspaceTab.selectedId)
        ?? members.find(c => c === previous) ?? members[0]!
      this.tree = replaceLeaf(this.tree, current.layoutId, chat.layoutId)
      return chat
    }
    for (const tab of new Set(visible.map(c => c.workspaceTab))) {
      const state = this.tabLayout(tab, this.tree, previous.layoutId)
      if (state && ("axis" in state.tree || state.active !== tab.selectedId)) this.hidden.set(tab, state)
    }
    return this.resume(chat)
  }

  started(previous: Chat): void {
    const active = this.sessions.active
    if (previous === active) return
    this.show(previous, active)
    this.removeEvicted()
  }

  /** Starting a chat or a terminal pane can evict the oldest of 32 conversations. */
  private removeEvicted(): void {
    const live = new Set(this.sessions.chats.map(chat => chat.layoutId))
    for (const id of splitTabs(this.tree)) {
      if (!live.has(id)) this.tree = removeLeaf(this.tree, id) ?? { tab: this.sessions.active.layoutId }
    }
  }

  divide(direction: SplitDirection | "auto", start: () => void, forceNew = false): void {
    const displayed = splitTabs(this.tree)
    if (displayed.length >= MAX_PANES) return
    const before = this.sessions.active
    const next = !forceNew && this.sessions.members(before).find(chat => !chat.terminal && !displayed.includes(chat.layoutId))
    if (next) this.sessions.active = next
    else start()
    this.tree = splitLeaf(this.tree, before.layoutId, this.sessions.active.layoutId, direction)
    if (!next) this.removeEvicted()
  }

  close(chat: Chat): void {
    const active = this.sessions.active === chat
    if (!this.sessions.close(chat)) return
    const ids = splitTabs(this.tree)
    if (!ids.includes(chat.layoutId)) return
    const siblings = this.sessions.members(chat)
    const selected = siblings.find(c => c.layoutId === chat.workspaceTab.selectedId)
    const visible = (c: Chat) => ids.includes(c.layoutId)
    if (selected && !siblings.some(visible) && (!chat.terminal || !this.sessions.terminalPanes(chat).some(visible))) {
      this.tree = replaceLeaf(this.tree, chat.layoutId, selected.layoutId)
      if (active) this.sessions.active = selected
      return
    }
    const remaining = removeLeaf(this.tree, chat.layoutId)
    if (!remaining) {
      this.sessions.active = this.resume(this.sessions.active)
      return
    }
    const parent = active && parentSplit(this.tree, chat.layoutId)
    this.tree = remaining
    if (!parent) return
    const first = "tab" in parent.first && parent.first.tab === chat.layoutId
    const neighbor = first ? splitTabs(parent.second)[0] : splitTabs(parent.first).at(-1)
    this.sessions.active = this.sessions.chats.find(tab => tab.layoutId === neighbor) ?? this.sessions.active
  }

  single(): void {
    this.hidden.delete(this.sessions.active.workspaceTab)
    this.tree = { tab: this.sessions.active.layoutId }
  }

  open(settingsPath: string, root: string | RemoteFolder): SavedLayout | undefined {
    this.store = new SavedLayouts(settingsPath, root)
    return this.store.current()
  }

  private snapshot(details: boolean, view: "chat" | "git"): SavedLayout {
    const visible = splitTabs(this.tree)
    const hidden = []
    for (const chat of this.sessions.tabs) {
      const saved = this.hidden.get(chat.tab)
      if (!saved || this.sessions.chats.some(c => c.workspaceTab === chat.tab && visible.includes(c.layoutId))) continue
      const state = this.tabLayout(chat.tab, saved.tree, saved.active)
      if (state) hidden.push(state)
    }
    return {
      ...(hidden.length && { hidden }),
      tabs: this.sessions.chats.map(chat => ({
        id: chat.layoutId,
        provider: chat.providerId,
        ...shellState(chat),
        ...(chat.tab.selectedId !== chat.layoutId && { selectedAgent: chat.tab.selectedId }),
        ...(!chat.terminal && chat.tab.selectedId === chat.layoutId && chat.tab.customTitle && { tabTitle: chat.tab.customTitle }),
        ...(chat.terminal && {
          terminal: true as const, terminalTitle: chat.customTitle, terminalOwner: chat.terminal.owner?.selectedId,
        }),
      })),
      tree: this.tree, active: this.sessions.active.layoutId, details, view,
    }
  }

  /** Compare metadata only. Text input, streaming output and resize never cause a disk write. */
  track(details: boolean, view: "chat" | "git" | undefined): void {
    if (!this.store) return
    const old = this.previous
    const page = view ?? old?.view ?? "chat"
    if (old && old.tree === this.tree && old.active === this.sessions.active.layoutId &&
        old.details === details && old.view === page && old.tabs.length === this.sessions.chats.length &&
        old.tabs.every((tab, i) => {
          const chat = this.sessions.chats[i]!
          return tab.id === chat.layoutId && tab.provider === chat.providerId &&
            (tab.selectedAgent ?? tab.id) === chat.tab.selectedId && !!tab.terminal === !!chat.terminal &&
            tab.tabTitle === (!chat.terminal && chat.tab.selectedId === chat.layoutId ? chat.tab.customTitle : undefined) &&
            sameShells(chat, tab) &&
            (!chat.terminal || (tab.terminalTitle === chat.customTitle && tab.terminalOwner === chat.terminal.owner?.selectedId))
        })) return
    this.previous = this.snapshot(details, page)
    if (!old) return
    if (this.pending) clearTimeout(this.pending)
    this.pending = setTimeout(() => this.flush(), 150)
  }

  flush(): void {
    if (!this.pending || !this.previous) return
    clearTimeout(this.pending)
    this.pending = undefined
    try {
      this.store?.saveCurrent(this.previous)
    } catch (error) {
      this.report(error instanceof Error ? error.message : String(error), true)
    }
  }

  menu(host: MenuHost, details: boolean, apply: (layout: SavedLayout) => void): void {
    const store = this.store
    if (!store) return
    const entries = store.list()
    const back = () => this.menu(host, details, apply)
    const save = (name: string) => {
      store.save(name, this.snapshot(details, this.previous?.view ?? "chat"))
      this.report(t("Saved {0}", name), false)
    }
    const items = entries.map(({ name, layout }) => ({
      label: name, keys: t("Chats") + "  " + layout.tabs.length,
      run: () => apply(layout),
    }))
    const remove = () => pickMenu(host, t("Remove Layout"), entries.map(({ name }) => ({
      label: name, run: () => pickMenu(host, t("Remove layout {0}?", name), [
        { label: t("Cancel"), run: back },
        { label: t("Remove"), run: () => { store.remove(name); back() } },
      ]),
    })))
    pickMenu(host, t("Layouts"), [
      ...items,
      { label: "+  " + t("Save Layout"), run: () => host.input(t("Layout Name"), async value => {
        const name = value.trim()
        if (!store.list().some(entry => entry.name === name)) return save(name)
        pickMenu(host, t("Replace layout {0}?", name), [
          { label: t("Cancel"), run: back }, { label: t("Replace"), run: () => save(name) },
        ])
      }) },
      ...(entries.length ? [{ label: t("Remove Layout"), run: remove }] : []),
    ])
  }
}
