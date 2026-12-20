import { createHash } from "node:crypto"
import { lstatSync } from "node:fs"
import { dirname, isAbsolute, join } from "node:path"
import { isChatTitle } from "./chat-title"
import { isAgentProvider } from "./agent-providers"
import { t } from "./l10n"
import { isPrivate, readPrivateJson, writePrivateJson } from "./private-config"
import { projectPath } from "./projects"
import { parseSplitTree, type SplitTree } from "./split-tree"

export type SavedLayout = {
  tabs: { id: string; provider: string; terminal?: true; terminalTitle?: string }[]
  tree: SplitTree
  active: string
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
  const ordered = []
  for (const tab of tabs) {
    if (!record(tab)) invalid(path)
    const { id, provider } = tab
    if (typeof id !== "string" || !tabId.test(id) || ids.has(id) || !isAgentProvider(provider)) invalid(path)
    ids.add(id)
    if (tab.terminal !== undefined && tab.terminal !== true) invalid(path)
    const title = tab.terminalTitle
    if (title !== undefined && (!tab.terminal || !isChatTitle(title))) invalid(path)
    ordered.push({ id, provider, ...(tab.terminal ? { terminal: true as const } : {}), ...(title ? { terminalTitle: title } : {}) })
  }
  const tree = parseSplitTree(value.tree, ids, active)
  if (!tree) invalid(path)
  return { tabs: ordered, tree, active, details, view }
}

/** Keep the last layout and named snapshots independent. Always read the
 * latest file before editing it, including after another window saved. */
export class SavedLayouts {
  private readonly file: string

  constructor(settingsPath: string, root: string) {
    if (!isAbsolute(settingsPath)) invalid(settingsPath)
    const key = createHash("sha256").update(projectPath(root)).digest("hex")
    this.file = join(dirname(settingsPath), "layouts", key + ".json")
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
