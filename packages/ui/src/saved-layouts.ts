import { lstatSync } from "node:fs"
import { dirname, isAbsolute, join } from "node:path"
import type { RemoteFolder } from "@vstui/protocol"
import { isChatTitle } from "./chat-title"
import { isAgentProvider } from "./agent-providers"
import { t } from "./l10n"
import { isPrivate, readPrivateJson, writePrivateJson } from "./private-config"
import { workspaceKey } from "./projects"
import { parseSplitTree, splitTabs, type SplitTree } from "./split-tree"

export type SavedLayout = {
  tabs: {
    id: string; provider: string; selectedAgent?: string
    /** The name of a tab with several members, on the member it shows. */
    tabTitle?: string
    terminal?: true; terminalTitle?: string; terminalOwner?: string
    shells?: string[]; activeShell?: number
  }[]
  tree: SplitTree
  active: string
  hidden?: { tree: SplitTree; active: string }[]
  details: boolean
  view: "chat" | "git"
}

type NamedLayout = { name: string; layout: SavedLayout }
type LayoutFile = { version: 1; current?: SavedLayout; saved: NamedLayout[] }

const tabId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function invalid(path: string): never {
  throw new Error(t("Invalid or unsafe layout storage: {0}", path))
}

function layoutName(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 64 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value)) {
    throw new Error(t("Invalid layout name."))
  }
  return value.trim()
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

/** Rebuild the persisted fields so a chat's text, account and commands can
 * never ride along with the tab metadata. */
function parseLayout(value: unknown, path: string): SavedLayout {
  if (!record(value)) invalid(path)
  const { tabs, active, details, view } = value
  if (!Array.isArray(tabs) || tabs.length < 1 || tabs.length > 32 || typeof active !== "string"
    || typeof details !== "boolean" || (view !== "chat" && view !== "git")) invalid(path)
  const ids = new Set<string>()
  const ordered: SavedLayout["tabs"] = []
  for (const tab of tabs) {
    if (!record(tab)) invalid(path)
    const { id, provider } = tab
    if (typeof id !== "string" || !tabId.test(id) || ids.has(id) || !isAgentProvider(provider)) invalid(path)
    ids.add(id)
    if (tab.terminal !== undefined && tab.terminal !== true) invalid(path)
    const title = tab.terminalTitle
    if (title !== undefined && (!tab.terminal || !isChatTitle(title))) invalid(path)
    const selectedAgent = tab.selectedAgent
    if (selectedAgent !== undefined && (tab.terminal || typeof selectedAgent !== "string" || selectedAgent === id)) invalid(path)
    const tabTitle = tab.tabTitle
    if (tabTitle !== undefined && (tab.terminal || selectedAgent !== undefined || !isChatTitle(tabTitle))) invalid(path)
    const terminalOwner = tab.terminalOwner
    if (terminalOwner !== undefined && (!tab.terminal || typeof terminalOwner !== "string")) invalid(path)
    const { shells, activeShell } = tab
    if (shells !== undefined || activeShell !== undefined) {
      if (tab.terminal || selectedAgent !== undefined || !Array.isArray(shells) || !shells.every(isChatTitle)
        || typeof activeShell !== "number" || !Number.isInteger(activeShell) || activeShell < 0 || activeShell >= shells.length) invalid(path)
    }
    ordered.push({
      id, provider, ...(selectedAgent !== undefined && { selectedAgent }), ...(tabTitle !== undefined && { tabTitle }),
      ...(tab.terminal && { terminal: true as const }), ...(title && { terminalTitle: title }),
      ...(terminalOwner !== undefined && { terminalOwner }),
      ...(shells !== undefined && { shells: [...shells], activeShell }),
    })
  }
  for (const tab of ordered) {
    const owner = tab.terminalOwner ?? tab.selectedAgent
    if (owner === undefined) continue
    const selected = ordered.find(other => other.id === owner)
    if (!selected || selected.terminal || selected.selectedAgent || (tab.selectedAgent && tab.id === active)) invalid(path)
  }
  const tree = parseSplitTree(value.tree, ids, active)
  if (!tree) invalid(path)
  const layout: SavedLayout = { tabs: ordered, tree, active, details, view }
  if (value.hidden !== undefined) {
    if (!Array.isArray(value.hidden) || value.hidden.length >= tabs.length) invalid(path)
    const owners = new Map(ordered.map(tab => [tab.id, tab.terminalOwner ?? tab.selectedAgent ?? tab.id]))
    const used = new Set(splitTabs(tree).map(id => owners.get(id)))
    layout.hidden = value.hidden.map(state => {
      if (!record(state) || typeof state.active !== "string") invalid(path)
      const owner = owners.get(state.active)
      if (!owner || used.has(owner)) invalid(path)
      used.add(owner)
      const members = new Set(ordered.filter(tab => owners.get(tab.id) === owner).map(tab => tab.id))
      const branch = parseSplitTree(state.tree, members, state.active)
      if (!branch) invalid(path)
      return { tree: branch, active: state.active }
    })
  }
  return layout
}

/** Keep the last layout and named snapshots independent. Always read the
 * latest file before editing it, including after another window saved. */
export class SavedLayouts {
  private readonly file: string

  constructor(settingsPath: string, root: string | RemoteFolder) {
    if (!isAbsolute(settingsPath)) invalid(settingsPath)
    this.file = join(dirname(settingsPath), "layouts", workspaceKey(root) + ".json")
  }

  current(): SavedLayout | undefined {
    return this.read().current
  }

  list(): NamedLayout[] {
    return this.read().saved
  }

  saveCurrent(layout: SavedLayout): void {
    const data = this.read()
    data.current = parseLayout(layout, this.file)
    writePrivateJson(this.file, data, invalid)
  }

  save(name: string, layout: SavedLayout): void {
    name = layoutName(name)
    const data = this.read()
    const snapshot = parseLayout(layout, this.file)
    const entry = data.saved.find(row => row.name === name)
    if (entry) entry.layout = snapshot
    else data.saved.push({ name, layout: snapshot })
    writePrivateJson(this.file, data, invalid)
  }

  remove(name: string): void {
    name = layoutName(name)
    const data = this.read()
    const index = data.saved.findIndex(row => row.name === name)
    if (index < 0) return
    data.saved.splice(index, 1)
    writePrivateJson(this.file, data, invalid)
  }

  private read(): LayoutFile {
    const dir = dirname(this.file)
    const config = lstatSync(dirname(dir), { throwIfNoEntry: false })
    if (config && !config.isDirectory()) invalid(dirname(dir))
    const folder = lstatSync(dir, { throwIfNoEntry: false })
    if (folder && (!folder.isDirectory() || !isPrivate(folder))) invalid(dir)
    const value = readPrivateJson(this.file, invalid)
    const data: LayoutFile = { version: 1, saved: [] }
    if (value === undefined) return data
    if (!record(value) || value.version !== 1 || !Array.isArray(value.saved)) invalid(this.file)
    if (value.current !== undefined) data.current = parseLayout(value.current, this.file)
    const names = new Set<string>()
    for (const entry of value.saved) {
      if (!record(entry)) invalid(this.file)
      const name = layoutName(entry.name)
      if (names.has(name)) invalid(this.file)
      names.add(name)
      data.saved.push({ name, layout: parseLayout(entry.layout, this.file) })
    }
    return data
  }
}
