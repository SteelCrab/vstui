import type { Chat, Conversations } from "./agent-workspace"
import { t } from "./l10n"
import { pickMenu, type MenuHost } from "./menu-host"
import { SavedLayouts, type SavedLayout } from "./saved-layouts"
import { MAX_PANES, moveSibling, parentSplit, removeLeaf, replaceLeaf, splitLeaf, splitTabs, type SplitDirection, type SplitTree } from "./split-tree"

/** Logical layout is independent of the space available in the terminal. */
export class ChatLayout {
  tree: SplitTree
  private store?: SavedLayouts
  private previous?: SavedLayout
  private pending?: ReturnType<typeof setTimeout>

  constructor(private sessions: Conversations, private report: (text: string, error: boolean) => void) {
    this.tree = { tab: sessions.active.layoutId }
  }

  get split(): boolean { return "axis" in this.tree }

  get others(): Chat[] {
    const ids = splitTabs(this.tree)
    return this.sessions.chats.filter(chat => chat !== this.sessions.active && ids.includes(chat.layoutId))
  }

  select(chat: Chat): void {
    if (chat === this.sessions.active) return
    if (!splitTabs(this.tree).includes(chat.layoutId)) {
      this.tree = replaceLeaf(this.tree, this.sessions.active.layoutId, chat.layoutId)
    }
    this.sessions.active = chat
  }

  started(previous: Chat): void {
    const active = this.sessions.active
    if (previous === active) return
    this.tree = replaceLeaf(this.tree, previous.layoutId, active.layoutId)
    // Conversations may have evicted a tab at the 32-chat limit.
    const live = new Set(this.sessions.chats.map(chat => chat.layoutId))
    for (const id of splitTabs(this.tree)) {
      if (!live.has(id)) this.tree = removeLeaf(this.tree, id) ?? { tab: active.layoutId }
    }
  }

  divide(direction: SplitDirection | "auto", start: () => void, terminal = false): void {
    const displayed = splitTabs(this.tree)
    if (displayed.length >= MAX_PANES) return
    const before = this.sessions.active
    const next = !terminal && this.sessions.chats.find(chat => !chat.terminal && !displayed.includes(chat.layoutId))
    if (next) this.sessions.active = next
    else start()
    this.tree = splitLeaf(this.tree, before.layoutId, this.sessions.active.layoutId, direction)
  }

  move(direction: SplitDirection): void {
    this.tree = moveSibling(this.tree, this.sessions.active.layoutId, direction)
  }

  close(chat: Chat): void {
    const active = this.sessions.active === chat
    if (!this.sessions.close(chat)) return
    const remaining = removeLeaf(this.tree, chat.layoutId)
    if (!remaining) return this.single()
    const parent = active && parentSplit(this.tree, chat.layoutId)
    this.tree = remaining
    if (!parent) return
    const first = "tab" in parent.first && parent.first.tab === chat.layoutId
    const neighbor = first ? splitTabs(parent.second)[0] : splitTabs(parent.first).at(-1)
    this.sessions.active = this.sessions.chats.find(tab => tab.layoutId === neighbor) ?? this.sessions.active
  }

  single(): void {
    this.tree = { tab: this.sessions.active.layoutId }
  }

  open(settingsPath: string, root: string): SavedLayout | undefined {
    this.store = new SavedLayouts(settingsPath, root)
    return this.store.current()
  }

  private snapshot(details: boolean, view: "chat" | "git"): SavedLayout {
    return {
      tabs: this.sessions.chats.map(chat => ({
        id: chat.layoutId,
        provider: chat.providerId,
        ...(chat.terminal && { terminal: true as const, terminalTitle: chat.customTitle }),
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
          return tab.id === chat.layoutId && tab.provider === chat.providerId && !!tab.terminal === !!chat.terminal &&
            (!chat.terminal || tab.terminalTitle === chat.customTitle)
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
