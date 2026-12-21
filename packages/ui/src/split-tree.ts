export const MAX_PANES = 8
export type SplitDirection = "left" | "right" | "up" | "down"

type Branch = {
  axis: "row" | "column" | "auto"
  ratio: number
  first: SplitTree
  second: SplitTree
}
export type SplitTree = { tab: string } | Branch

function validRatio(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 20 && value <= 80
}

export function parseSplitTree(value: unknown, tabIds: ReadonlySet<string>, active: string): SplitTree | undefined {
  const seen = new Set<string>()
  function parse(node: unknown, depth: number): SplitTree | undefined {
    if (depth >= MAX_PANES || !node || typeof node !== "object" || Array.isArray(node)) return
    const fields = Object.keys(node).length
    if ("tab" in node) {
      const tab = node.tab
      if (fields !== 1 || typeof tab !== "string" || !tab || !tabIds.has(tab) || seen.has(tab) || seen.size >= MAX_PANES) return
      seen.add(tab)
      return { tab }
    }
    if (fields !== 4 || !("axis" in node && "ratio" in node && "first" in node && "second" in node)) return
    const { axis, ratio } = node
    if ((axis !== "row" && axis !== "column" && axis !== "auto") || !validRatio(ratio)) return
    const first = parse(node.first, depth + 1)
    if (!first) return
    const second = parse(node.second, depth + 1)
    if (second) return { axis, ratio, first, second }
  }
  const tree = parse(value, 0)
  return seen.has(active) ? tree : undefined
}

export function splitTabs(tree: SplitTree): string[] {
  const tabs: string[] = []
  function collect(node: SplitTree) {
    if ("tab" in node) tabs.push(node.tab)
    else {
      collect(node.first)
      collect(node.second)
    }
  }
  collect(tree)
  return tabs
}

function contains(tree: SplitTree, tab: string): boolean {
  return "tab" in tree ? tree.tab === tab : contains(tree.first, tab) || contains(tree.second, tab)
}

function replace(tree: SplitTree, target: string, next?: SplitTree): SplitTree | undefined {
  if ("tab" in tree) return tree.tab === target ? next : tree
  const first = replace(tree.first, target, next)
  if (!first) return tree.second
  if (first !== tree.first) return { ...tree, first }
  const second = replace(tree.second, target, next)
  if (!second) return tree.first
  return second === tree.second ? tree : { ...tree, second }
}

function axisFor(direction: SplitDirection | "auto"): Branch["axis"] {
  if (direction === "auto") return "auto"
  return direction === "left" || direction === "right" ? "row" : "column"
}

export function splitLeaf(tree: SplitTree, target: string, newTab: string, direction: SplitDirection | "auto"): SplitTree {
  const tabs = splitTabs(tree)
  if (!newTab || tabs.length >= MAX_PANES || tabs.includes(newTab)) return tree
  const before = direction === "left" || direction === "up"
  return replace(tree, target, {
    axis: axisFor(direction), ratio: 50,
    first: { tab: before ? newTab : target },
    second: { tab: before ? target : newTab },
  }) ?? tree
}

export function removeLeaf(tree: SplitTree, tab: string): SplitTree | undefined {
  return replace(tree, tab)
}

export function replaceLeaf(tree: SplitTree, oldTab: string, newTab: string): SplitTree {
  if (!newTab || contains(tree, newTab)) return tree
  return replace(tree, oldTab, { tab: newTab }) ?? tree
}

export function parentSplit(tree: SplitTree, tab: string): Branch | undefined {
  if ("tab" in tree) return
  if (("tab" in tree.first && tree.first.tab === tab) || ("tab" in tree.second && tree.second.tab === tab)) return tree
  return parentSplit(tree.first, tab) ?? parentSplit(tree.second, tab)
}

function editBranch(tree: SplitTree, target: Branch, edit: (parent: Branch) => Branch): SplitTree {
  if ("tab" in tree) return tree
  if (tree === target) return edit(tree)
  const first = editBranch(tree.first, target, edit)
  if (first !== tree.first) return { ...tree, first }
  const second = editBranch(tree.second, target, edit)
  return second === tree.second ? tree : { ...tree, second }
}

export function moveSibling(tree: SplitTree, target: string, direction: SplitDirection): SplitTree {
  const branch = parentSplit(tree, target)
  if (!branch) return tree
  return editBranch(tree, branch, parent => {
    const axis = axisFor(direction)
    const targetFirst = "tab" in parent.first && parent.first.tab === target
    const siblingBefore = direction === "left" || direction === "up"
    if (targetFirst === siblingBefore) {
      return { axis, ratio: 100 - parent.ratio, first: parent.second, second: parent.first }
    }
    return axis === parent.axis ? parent : { ...parent, axis }
  })
}

export function resizeSplit(tree: SplitTree, target: string | Branch, ratio: number): SplitTree {
  if (!validRatio(ratio)) return tree
  const branch = typeof target === "string" ? parentSplit(tree, target) : target
  if (!branch || branch.ratio === ratio) return tree
  return editBranch(tree, branch, parent => ({ ...parent, ratio }))
}

type Rect = { x: number; y: number; width: number; height: number }
export type Pane = Rect & { tab: string }

/** The middle swaps visible panes. The closest outer quarter splits along that edge. */
export function paneDrop(panes: Pane[], x: number, y: number) {
  const p = panes.find(p => x >= p.x && y >= p.y && x < p.x + p.width && y < p.y + p.height)
  if (!p) return
  const dx = (x + 0.5 - p.x) / p.width - 0.5
  const dy = (y + 0.5 - p.y) / p.height - 0.5
  const rect: Rect = { ...p }
  let direction: SplitDirection | undefined
  if (Math.max(Math.abs(dx), Math.abs(dy)) >= 0.25) {
    if (Math.abs(dx) >= Math.abs(dy)) {
      direction = dx < 0 ? "left" : "right"
      rect.width = Math.floor(p.width / 2)
      if (dx > 0) rect.x += p.width - rect.width
    } else {
      direction = dy < 0 ? "up" : "down"
      rect.height = Math.floor(p.height / 2)
      if (dy > 0) rect.y += p.height - rect.height
    }
  }
  return { tab: p.tab, rect, direction }
}

export function dropTab(tree: SplitTree, tab: string, target: string, direction?: SplitDirection): SplitTree {
  if (!tab || tab === target || !contains(tree, target)) return tree
  if (direction) return splitLeaf(removeLeaf(tree, tab) ?? tree, target, tab, direction)
  if (!contains(tree, tab)) return replaceLeaf(tree, target, tab)
  function swap(node: SplitTree): SplitTree {
    if ("tab" in node) return node.tab === target ? { tab } : node.tab === tab ? { tab: target } : node
    return { ...node, first: swap(node.first), second: swap(node.second) }
  }
  return swap(tree)
}

export type Divider = Rect & { branch: Branch; origin: number; available: number; low: number; high: number }

/** Convert a pointer inside the pane area to the first child's share of its own branch. */
export function dragSplit(tree: SplitTree, divider: Divider, x: number, y: number): SplitTree {
  const { branch, origin, available, low, high } = divider
  const vertical = divider.width === 1
  const size = Math.min(high, Math.max(low, (vertical ? x : y) - origin))
  if (size + origin === (vertical ? divider.x : divider.y)) return tree
  // The grid floors each candidate. Pick whichever puts the divider closer to the pointer.
  const lower = Math.floor(size * 100 / available)
  const below = size - Math.floor(available * lower / 100)
  const above = Math.floor(available * (lower + 1) / 100) - size
  const ratio = above < below ? lower + 1 : lower
  return resizeSplit(tree, branch, Math.min(80, Math.max(20, ratio)))
}

const minWidth = 27
const minHeight = 7

function rowWidth(tree: Branch): number {
  return tree.axis === "auto" ? 86 : 56
}

// Reserve space for nested branches, including those forced onto our axis by a narrow or short window.
function minimum(tree: SplitTree, axis: "row" | "column", width: number, canStack: boolean): number {
  if ("tab" in tree) return axis === "row" ? minWidth : minHeight
  const a = minimum(tree.first, axis, width, canStack)
  const b = minimum(tree.second, axis, width, canStack)
  const otherAxisFits = axis === "row" ? canStack : width >= rowWidth(tree)
  if (tree.axis !== axis && otherAxisFits) return Math.max(a, b)
  return axis === "row" ? Math.max(a + b + 1, rowWidth(tree)) : a + b + 1
}

export function placeSplits(tree: SplitTree, active: string, width: number, height: number, windowHeight = height) {
  const panes: Pane[] = []
  const dividers: Divider[] = []
  function place(node: SplitTree, rect: Rect) {
    if ("tab" in node) {
      panes.push({ tab: node.tab, ...rect })
      return
    }
    const { x, y, width, height } = rect
    const beside = width >= rowWidth(node) && height >= minHeight
    const stacked = windowHeight >= 20 && height >= 2 * minHeight + 1 && width >= minWidth
    if (!beside && !stacked) {
      place(contains(node.second, active) ? node.second : node.first, rect)
      return
    }
    const row = beside && (!stacked || node.axis !== "column")
    const axis = row ? "row" : "column"
    const available = (row ? width : height) - 1
    const a = minimum(node.first, axis, width, stacked)
    const b = minimum(node.second, axis, width, stacked)
    const limit = row ? minWidth : minHeight
    const low = a + b <= available ? a : limit
    const high = available - (a + b <= available ? b : limit)
    const size = Math.max(low, Math.min(high, Math.floor(available * node.ratio / 100)))
    const handle = { branch: node, origin: row ? x : y, available, low, high }
    if (row) {
      place(node.first, { ...rect, width: size })
      dividers.push({ x: x + size, y, width: 1, height, ...handle })
      place(node.second, { ...rect, x: x + size + 1, width: available - size })
    } else {
      place(node.first, { ...rect, height: size })
      dividers.push({ x, y: y + size, width, height: 1, ...handle })
      place(node.second, { ...rect, y: y + size + 1, height: available - size })
    }
  }
  place(tree, { x: 0, y: 0, width: Math.max(0, width), height: Math.max(0, height) })
  return { panes, dividers }
}

/** The visible pane that shares the edge on one side of `tab`, the one
 * overlapping it most, so "Move Pane Left" swaps with what the user sees. */
export function paneNeighbor(panes: Pane[], tab: string, direction: SplitDirection): string | undefined {
  const p = panes.find(pane => pane.tab === tab)
  if (!p) return
  let best: { tab: string; overlap: number } | undefined
  for (const other of panes) {
    if (other === p) continue
    const across = direction === "left" ? other.x + other.width + 1 === p.x
      : direction === "right" ? p.x + p.width + 1 === other.x
      : direction === "up" ? other.y + other.height + 1 === p.y
      : p.y + p.height + 1 === other.y
    if (!across) continue
    const horizontal = direction === "left" || direction === "right"
    const overlap = horizontal
      ? Math.min(p.y + p.height, other.y + other.height) - Math.max(p.y, other.y)
      : Math.min(p.x + p.width, other.x + other.width) - Math.max(p.x, other.x)
    if (overlap > 0 && (!best || overlap > best.overlap)) best = { tab: other.tab, overlap }
  }
  return best?.tab
}
