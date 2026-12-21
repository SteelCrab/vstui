// The REMOTE view (VS Code's Remote Explorer): the window's connection, the
// hosts of the SSH config file, and remote folders opened before.

import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import type { RemoteFolder } from "@vstui/protocol"
import { fill, text } from "./draw"
import type { KeyInput } from "./keymap"
import { t, upper } from "./l10n"
import { color, rowFg, theme } from "./theme"

export type RemoteRow =
  | { kind: "header"; text: string }
  | { kind: "note"; text: string }
  | { kind: "connect" }
  | { kind: "host"; host: string }
  | { kind: "recent"; folder: RemoteFolder }
  | { kind: "closeRemote" }
  | { kind: "reconnect" }

/** What a key or click in the view asks the workbench to do. */
export type RemoteIntent =
  | { kind: "close" }
  | { kind: "connect" }
  | { kind: "host"; host: string }
  | { kind: "open"; folder: RemoteFolder }
  | { kind: "closeRemote" }
  | { kind: "reconnect" }

const PAGE = 10

export type Machine = { host: string | null; state: "connected" | "reconnecting" | "disconnected" | "idle" }

export function machineStatus(machine: Machine): string {
  if (machine.state === "disconnected") return t("Disconnected")
  if (machine.state === "reconnecting") return t("Reconnecting…")
  if (machine.state === "idle") return machine.host ? t("Connect") : "↩"
  return machine.host ? t("Connected") : t("Active")
}

function selectable(row: RemoteRow | undefined): boolean {
  return row !== undefined && row.kind !== "header" && row.kind !== "note"
}

export class RemoteModel {
  /** The folder this window shows on a remote host; null for a local window. */
  current: RemoteFolder | null = null
  /** The connection to `current` dropped for good. */
  disconnected = false
  /** The connection to `current` dropped, and the app is restoring it. */
  reconnecting = false
  hosts: string[] = []
  configFile = ""
  recent: RemoteFolder[] = []
  /** Index of the selected row; `fix` keeps it on a selectable one. */
  private selectedRow = 1

  /** The server cannot be reached now. */
  get offline(): boolean {
    return this.disconnected || this.reconnecting
  }

  setHosts(hosts: string[], configFile: string): void {
    this.hosts = hosts
    this.configFile = configFile
  }

  setRecent(folders: RemoteFolder[]): void {
    this.recent = folders
  }

  /** An SSH alias or recent folder records a destination, never its reachability. */
  machines(): Machine[] {
    const rows: Machine[] = []
    const current = this.current?.host
    if (current) rows.push({ host: current, state: this.disconnected ? "disconnected" : this.reconnecting ? "reconnecting" : "connected" })
    rows.push({ host: null, state: current ? "idle" : "connected" })
    const hosts = new Set(this.recent.map(folder => folder.host))
    for (const host of this.hosts) hosts.add(host)
    for (const host of hosts) if (host && host !== current) rows.push({ host, state: "idle" })
    return rows
  }

  rows(): RemoteRow[] {
    const rows: RemoteRow[] = []
    if (this.current) {
      const host = this.current.host
      const header = this.disconnected ? t("SSH: {0} (disconnected)", host) : this.reconnecting ? t("SSH: {0} (reconnecting)", host) : `SSH: ${host}`
      rows.push({ kind: "header", text: header })
      rows.push({ kind: "note", text: this.current.path })
      if (this.offline) rows.push({ kind: "reconnect" })
      rows.push({ kind: "closeRemote" })
    }
    rows.push({ kind: "header", text: "SSH" }, { kind: "connect" })
    if (this.hosts.length === 0) {
      rows.push({ kind: "note", text: this.configFile ? t("No hosts in {0}", this.configFile) : t("No hosts in the SSH config file") })
    }
    for (const host of this.hosts) rows.push({ kind: "host", host })
    if (this.recent.length > 0) rows.push({ kind: "header", text: upper(t("Recent")) })
    for (const folder of this.recent) rows.push({ kind: "recent", folder })
    return rows
  }

  /** The selected row's index. */
  get selected(): number {
    return this.fix(this.rows())
  }

  /** Selects the first entry. */
  reset(): void {
    this.selectedRow = 0
  }

  key(k: KeyInput): RemoteIntent | null {
    switch (k.name) {
      case "escape":
        return { kind: "close" }
      case "up":
        return this.move(-1)
      case "down":
        return this.move(1)
      case "pageup":
        return this.move(-PAGE)
      case "pagedown":
        return this.move(PAGE)
      case "return":
      case "enter":
      case "space":
        return this.activate()
    }
    return null
  }

  /** What the selected row does. */
  activate(): RemoteIntent | null {
    const rows = this.rows()
    const row = rows[this.fix(rows)]
    switch (row?.kind) {
      case "connect":
        return { kind: "connect" }
      case "host":
        return { kind: "host", host: row.host }
      case "recent":
        return { kind: "open", folder: row.folder }
      case "closeRemote":
        return { kind: "closeRemote" }
      case "reconnect":
        return { kind: "reconnect" }
    }
    return null
  }

  /** A click on row `index`: selects and activates it. */
  click(index: number): RemoteIntent | null {
    if (!selectable(this.rows()[index])) return null
    this.selectedRow = index
    return this.activate()
  }

  /** Moves by `delta` selectable rows, stopping at the ends. */
  private move(delta: number): null {
    const rows = this.rows()
    let at = this.fix(rows)
    for (let step = 0; step < Math.abs(delta); step++) {
      let next = at + Math.sign(delta)
      while (next >= 0 && next < rows.length && !selectable(rows[next])) next += Math.sign(delta)
      if (next < 0 || next >= rows.length) break
      at = next
    }
    this.selectedRow = at
    return null
  }

  /** The selected row, moved to the next selectable one when the rows
   * changed under it. */
  private fix(rows: RemoteRow[]): number {
    let at = Math.min(this.selectedRow, rows.length - 1)
    while (at < rows.length - 1 && !selectable(rows[at])) at++
    while (at > 0 && !selectable(rows[at])) at--
    this.selectedRow = at
    return at
  }
}

export class RemoteView extends Renderable {
  hasFocus = false
  private scrollTop = 0
  /** Rows above the list: the title. */
  private static readonly HEADER = 1

  constructor(
    ctx: RenderContext,
    private readonly model: RemoteModel,
    events: { row: (index: number) => void },
    /** The remote icon before each host. */
    private readonly glyph: string,
  ) {
    super(ctx, { width: 28, height: "100%", visible: false })
    this.onMouseDown = (e) => {
      const row = e.y - this.y - RemoteView.HEADER
      if (e.button === 0 && row >= 0) events.row(row + this.scrollTop)
    }
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const bg = color(theme.panel)
    const w = this.width - 1
    fill(buf, this.x, this.y, this.width, this.height, bg)
    fill(buf, this.x + w, this.y, 1, this.height, color(theme.border))
    text(buf, this.x + 1, this.y, upper(t("Remote")), w - 1, color(theme.fg), bg, true)

    const rows = this.model.rows()
    const selected = this.model.selected
    const visible = this.height - RemoteView.HEADER
    if (selected < this.scrollTop) this.scrollTop = selected
    if (selected >= this.scrollTop + visible) this.scrollTop = selected - visible + 1
    for (let i = 0; i < visible; i++) {
      const index = this.scrollTop + i
      const row = rows[index]
      if (!row) break
      const y = this.y + RemoteView.HEADER + i
      const on = index === selected
      const rowBg = on ? color(this.hasFocus ? theme.treeSelectedFocused : theme.treeSelected) : bg
      fill(buf, this.x, y, w, 1, rowBg)
      const focusedRow = on && this.hasFocus
      const fg = rowFg(focusedRow, on ? theme.bright : theme.fg)
      const dim = rowFg(focusedRow, theme.dim)
      switch (row.kind) {
        case "header":
          text(buf, this.x + 1, y, `▾ ${row.text}`, w - 1, rowFg(focusedRow, theme.fg), rowBg, true)
          break
        case "note":
          text(buf, this.x + 3, y, row.text, w - 3, dim, rowBg)
          break
        case "connect":
          text(buf, this.x + 3, y, t("Connect to Host..."), w - 3, fg, rowBg)
          break
        case "host":
          text(buf, this.x + 3, y, `${this.glyph} ${row.host}`, w - 3, fg, rowBg)
          break
        case "recent": {
          const used = text(buf, this.x + 3, y, row.folder.host, w - 3, fg, rowBg)
          text(buf, this.x + 3 + used + 1, y, row.folder.path, w - 4 - used, dim, rowBg)
          break
        }
        case "closeRemote":
          text(buf, this.x + 3, y, t("Close Remote Connection"), w - 3, fg, rowBg)
          break
        case "reconnect":
          text(buf, this.x + 3, y, t("Reconnect"), w - 3, fg, rowBg)
          break
      }
    }
  }
}
