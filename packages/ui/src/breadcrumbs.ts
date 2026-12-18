// Breadcrumbs: a row under the editor's tabs with the file's folders, the
// file and the symbols at the cursor. A segment opens a list of its
// siblings, as VS Code's breadcrumbs do.

import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import { chars, fill, width } from "./draw"
import { symbolIcon, symbolIconColor } from "./outline"
import { plainName, type SymbolNode } from "./symbols"
import { color, theme } from "./theme"

/** `breadcrumbs.filePath` and `breadcrumbs.symbolPath`. */
export type BreadcrumbsPathSetting = "on" | "off" | "last"

export type Segment =
  /** A folder or the file, by its absolute path. */
  | { kind: "folder" | "file"; path: string; label: string }
  | { kind: "symbol"; node: SymbolNode; label: string }

/** VS Code's separator between segments. */
export const SEPARATOR = " › "
const ELLIPSIS = "…"

/** The segments of a file and the symbols at its cursor, by the settings.
 * Folders are counted from the workspace folder; a file outside it shows
 * its whole path. */
export function breadcrumbSegments(
  root: string,
  path: string,
  symbols: SymbolNode[],
  filePath: BreadcrumbsPathSetting,
  symbolPath: BreadcrumbsPathSetting,
): Segment[] {
  const base = root.endsWith("/") ? root : `${root}/`
  const inside = path.startsWith(base)
  const parts = (inside ? path.slice(base.length) : path).split("/").filter(Boolean)
  let dir = inside ? root.replace(/\/$/, "") : ""
  const files: Segment[] = parts.map((name, i) => {
    dir = `${dir}/${name}`
    return { kind: i === parts.length - 1 ? "file" : "folder", path: dir, label: plainName(name) }
  })
  const syms: Segment[] = symbols.map((node) => ({ kind: "symbol", node, label: node.item.name }))
  const pick = (list: Segment[], setting: BreadcrumbsPathSetting) => (setting === "off" ? [] : setting === "last" ? list.slice(-1) : list)
  return [...pick(files, filePath), ...pick(syms, symbolPath)]
}

/** A segment as drawn: its index, its text (a symbol's with its icon) and
 * its cells from the bar's left. */
export type PlacedSegment = { index: number; text: string; start: number; end: number }

/** The text of a segment: a symbol's icon comes before its name. */
export function segmentText(segment: Segment, nerd: boolean): string {
  return segment.kind === "symbol" ? `${symbolIcon(segment.node.item.kind, nerd)} ${segment.label}` : segment.label
}

/** The last `max` cells of `s`, after an ellipsis when cut; a wide char is
 * never cut in half. */
function tail(s: string, max: number): string {
  if (width(s) <= max) return s
  if (max <= 0) return ""
  let out = ""
  let used = 1
  for (const ch of chars(s).reverse()) {
    const w = width(ch)
    if (used + w > max) break
    out = ch + out
    used += w
  }
  return ELLIPSIS + out
}

/** Where the segments go: `lead` and `trail` are a "… › " before them and
 * a " › …" after them, for segments left out. */
export type BreadcrumbsLayout = { lead: boolean; trail: boolean; placed: PlacedSegment[] }

/** Lays segments out in `cells`. When they do not fit, the first ones
 * give way to "…": the last segments, the file and the symbols at the
 * cursor, stay. A last segment wider than the bar is cut from the left.
 * The segment with the keyboard focus (`active`) is always placed: when
 * it is one of those left out, the bar starts at it, as VS Code scrolls
 * its breadcrumbs to the focused item. */
export function layoutBreadcrumbs(texts: string[], cells: number, active = -1): BreadcrumbsLayout {
  if (texts.length === 0 || cells <= 0) return { lead: false, trail: false, placed: [] }
  const sep = width(SEPARATOR)
  const total = texts.reduce((sum, s) => sum + width(s), 0) + sep * (texts.length - 1)
  // "… › " comes first; segments go from the left until the rest fits.
  const prefix = width(ELLIPSIS) + sep
  let first = 0
  if (total > cells) {
    let used = total
    while (first < texts.length - 1 && prefix + used > cells) {
      used -= width(texts[first]!) + sep
      first++
    }
  }
  if (active >= 0 && active < first) return fromActive(texts, cells, active)
  const lead = total > cells
  const placed: PlacedSegment[] = []
  let x = lead ? prefix : 0
  for (let i = first; i < texts.length; i++) {
    if (i > first) x += sep
    const text = tail(texts[i]!, cells - x)
    placed.push({ index: i, text, start: x, end: x + width(text) })
    x += width(text)
  }
  // Only the last segment is left and even it is cut: no "… › " before it.
  if (lead && first === texts.length - 1 && width(texts[first]!) + prefix > cells) {
    const text = tail(texts[first]!, cells)
    return { lead: false, trail: false, placed: [{ index: first, text, start: 0, end: width(text) }] }
  }
  return { lead, trail: false, placed }
}

/** The bar from the focused segment on: as many segments as fit, then
 * " › …" when some are left out. */
function fromActive(texts: string[], cells: number, active: number): BreadcrumbsLayout {
  const sep = width(SEPARATOR)
  const suffix = sep + width(ELLIPSIS)
  const room = (i: number) => (i < texts.length - 1 ? suffix : 0)
  // No "… › " when it leaves the focused segment no room.
  const lead = active > 0 && width(ELLIPSIS) + sep + 2 + room(active) <= cells
  let x = lead ? width(ELLIPSIS) + sep : 0
  const placed: PlacedSegment[] = []
  for (let i = active; i < texts.length; i++) {
    const gap = i > active ? sep : 0
    if (i > active && x + gap + width(texts[i]!) + room(i) > cells) break
    x += gap
    const text = i === active ? tail(texts[i]!, cells - x - room(i)) : texts[i]!
    placed.push({ index: i, text, start: x, end: x + width(text) })
    x += width(text)
  }
  return { lead, trail: placed.at(-1)!.index < texts.length - 1, placed }
}

/** The breadcrumbs bar. `active` is the segment with the keyboard focus,
 * or -1 when the bar has none. */
export class BreadcrumbsBar extends Renderable {
  segments: Segment[] = []
  active = -1
  nerd = true
  private placed: PlacedSegment[] = []

  constructor(ctx: RenderContext, events: { click: (index: number) => void }) {
    super(ctx, { height: 1, width: "100%", flexShrink: 0 })
    this.onMouseDown = (e) => {
      if (e.button !== 0) return
      const x = e.x - this.x
      const hit = this.placed.find((p) => p.start <= x && x < p.end)
      if (hit) events.click(hit.index)
    }
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const bg = color(theme.breadcrumbBg)
    fill(buf, this.x, this.y, this.width, 1, bg)
    const texts = this.segments.map((s) => segmentText(s, this.nerd))
    // A margin on the left, as the tabs' text has.
    const { lead, trail, placed } = layoutBreadcrumbs(texts, this.width - 2, this.active)
    this.placed = placed.map((p) => ({ ...p, start: p.start + 1, end: p.end + 1 }))
    const dim = color(theme.breadcrumbFg)
    if (lead) buf.drawText(ELLIPSIS + SEPARATOR, this.x + 1, this.y, dim, bg)
    const end = this.placed.at(-1)?.end
    if (trail && end !== undefined) buf.drawText(SEPARATOR + ELLIPSIS, this.x + end, this.y, dim, bg)
    for (const p of this.placed) {
      if (p.index > (placed[0]?.index ?? 0)) buf.drawText(SEPARATOR, this.x + p.start - width(SEPARATOR), this.y, dim, bg)
      const focused = p.index === this.active
      const last = p.index === this.segments.length - 1
      const fg = color(focused ? theme.breadcrumbActiveFg : last ? theme.breadcrumbFocusFg : theme.breadcrumbFg)
      const segBg = focused ? color(theme.treeSelectedFocused) : bg
      buf.drawText(p.text, this.x + p.start, this.y, fg, segBg)
      const segment = this.segments[p.index]
      // The symbol's icon in its kind's color, when it was not cut off.
      if (segment?.kind === "symbol" && p.text.startsWith(symbolIcon(segment.node.item.kind, this.nerd))) {
        buf.drawText(symbolIcon(segment.node.item.kind, this.nerd), this.x + p.start, this.y, color(symbolIconColor(segment.node.item.kind)), segBg)
      }
    }
  }
}
