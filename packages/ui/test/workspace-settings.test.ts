import { ImageRenderable, type NativeImage } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import { afterEach, expect, test } from "bun:test"
import { width } from "../src/draw"
import type { KeyInput } from "../src/keymap"
import { applyTheme, color, currentTheme } from "../src/theme"
import { WorkspaceSettings, type SettingsAction } from "../src/workspace-settings"

let screen: TestRendererSetup | undefined
const original = currentTheme()
afterEach(async () => {
  await screen?.dispose()
  screen = undefined
  applyTheme(original)
})

const key = (name: string, shift = false): KeyInput => ({ name, sequence: "", ctrl: false, meta: false, option: false, shift })

function position(lines: string[], label: string) {
  const y = lines.findIndex(line => line.includes(label))
  if (y < 0) throw new Error(`Missing ${label} in settings popup\n${lines.join("\n")}`)
  return { y, x: width(lines[y]!.slice(0, lines[y]!.indexOf(label))) }
}

function cell(t: TestRendererSetup, x: number, y: number) {
  for (const span of t.captureSpans().lines[y]!.spans) {
    if (x < span.width) return span
    x -= span.width
  }
  throw new Error("Missing rendered cell")
}

async function setup(columns = 100, rows = 44, local = true, images = false) {
  const t = await createTestRenderer({ width: columns, height: rows })
  screen = t
  const actions: SettingsAction[] = []
  const popup = new WorkspaceSettings(t.renderer, action => actions.push(action), images)
  if (images) setRendererCapabilities(t.renderer, { kitty_graphics: true })
  popup.themeName = "Dark Modern"
  popup.provider = "Codex"
  popup.projectsEnabled = local
  if (local) popup.automaticUpdates = true
  popup.manualUpdateAvailable = local
  t.renderer.root.add(popup)
  async function render(w = columns, h = rows) {
    if (w !== columns || h !== rows) {
      t.resize(w, h)
      columns = w
      rows = h
    }
    const box = popup.place(columns, rows)
    await t.renderOnce()
    if (images) await t.renderOnce()
    return { box, lines: t.captureCharFrame().split("\n") }
  }
  popup.open()
  return { t, popup, actions, render }
}

function card(popup: WorkspaceSettings): NativeImage | undefined {
  const view = popup.getChildren().find(child => child instanceof ImageRenderable)
  if (!(view instanceof ImageRenderable)) throw new Error("Missing settings card")
  return view.source as NativeImage | undefined
}

const typing = (text: string): KeyInput[] =>
  [...text].map(ch => ({ name: ch === " " ? "space" : ch, sequence: ch, ctrl: false, shift: false, meta: false, option: false }))

// A narrow card lists every row: a section title takes one cell, a row `step`.
const LIST: (SettingsAction | null)[] = [
  null, "themeColors", "theme", "themePresets", "font", "dock", "themeJson",
  null, "provider", "accounts", "agentTheme", "agentIcon",
  null, "projects", "layouts", "groupChats", "showMachines",
  null, "language", "automaticUpdates", "updateNow", "welcome", "advanced",
]

/** Each row's cell below the card's top, after the three cell title. */
function rowCells(step = 2): [SettingsAction, number][] {
  const rows: [SettingsAction, number][] = []
  let y = 3
  for (const action of LIST) {
    if (action) rows.push([action, y])
    y += action ? step : 1
  }
  return rows
}

/** The row with this symbol: the Agents row shares its name with a section. */
function rowOf(lines: string[], symbol: string, label: string) {
  const y = lines.findIndex(line => line.includes(symbol) && line.includes(label))
  if (y < 0) throw new Error(`Missing ${symbol} ${label}\n${lines.join("\n")}`)
  return { y, x: width(lines[y]!.slice(0, lines[y]!.indexOf(label))) }
}

/** Pixels of one color in a square around a drawing unit point. */
function inked(raw: { width: number; data: Uint8Array | Buffer }, x: number, y: number, ink: string) {
  const [r, g, b] = color(ink).toInts()
  const pixels: number[] = []
  let left = 34
  let right = -34
  for (let dy = -34; dy < 34; dy++) {
    for (let dx = -34; dx < 34; dx++) {
      const offset = ((y * 2 + dy) * raw.width + x * 2 + dx) * 4
      if (raw.data[offset] === r && raw.data[offset + 1] === g && raw.data[offset + 2] === b) {
        pixels.push(dy * 68 + dx)
        left = Math.min(left, dx)
        right = Math.max(right, dx)
      }
    }
  }
  return { pixels, span: right - left }
}

test("Kitty draws distinct line icons in the theme colors and reuses an unchanged card", async () => {
  applyTheme({ ...original, workspace: { ...original.workspace, "header.branch": "#98a8b8" } })
  const { popup, render } = await setup(70, 48, true, true)
  popup.appearance = { ...popup.appearance, accent: "#59cdf3" }
  const { box } = await render()
  const first = card(popup)
  if (!first) throw new Error("No image on a Kitty terminal")
  const raw = first.raw("rgba8")
  expect(raw.width).toBe(box.width * 18)
  expect(raw.height).toBe(box.height * 36)
  const shapes = new Set<string>()
  // The card uses two physical pixels per drawing unit. Read only the
  // pictogram area, not labels that depend on the system font.
  for (const [i, [, cell]] of rowCells().entries()) {
    const { pixels, span } = inked(raw, 45, (cell + 1) * 18, i === 0 ? "#59cdf3" : "#98a8b8")
    expect(span).toBeGreaterThan(45)
    expect(pixels.length).toBeGreaterThan(250)
    shapes.add(pixels.join(","))
  }
  expect(shapes.size).toBe(19)
  await render()
  expect(card(popup)).toBe(first)
  popup.key(key("down"))
  await render()
  expect(card(popup)).toBeDefined()
  expect(card(popup)).not.toBe(first)
  const second = card(popup)
  await render()
  expect(card(popup)).toBe(second)
})

test("clicks on the card's icons, chevrons and close control reach their own actions; section titles do nothing", async () => {
  const { t, popup, actions, render } = await setup(70, 48, true, true)
  const { box } = await render()
  expect(box).toEqual({ left: 5, top: 1, width: 60, height: 46 })
  const before = card(popup)
  expect(before).toBeDefined()
  await t.mockMouse.moveTo(box.left + 4, box.top + 6)
  await render()
  expect(card(popup)).not.toBe(before)
  const rows = rowCells()
  for (const [, cell] of rows) await t.mockMouse.click(box.left + 4, box.top + cell)
  await t.mockMouse.click(box.left + box.width - 5, box.top + 7)
  await t.mockMouse.click(box.left + box.width - 5, box.top + 1)
  await t.mockMouse.click(box.left + 4, box.top + 3)
  await t.mockMouse.click(box.left + 4, box.top + box.height - 1)
  expect(actions).toEqual([...rows.map(([action]) => action), "theme", "close"])
})

test("a wide card lists sections in a sidebar; clicks and arrow keys switch them without resizing the card", async () => {
  applyTheme({ ...original, workspace: { ...original.workspace, "header.branch": "#98a8b8" } })
  const { t, popup, actions, render } = await setup(80, 24, true, true)
  popup.appearance = { ...popup.appearance, accent: "#59cdf3" }
  const { box } = await render()
  expect(box).toEqual({ left: 2, top: 3, width: 76, height: 17 })
  const appearance = card(popup)
  if (!appearance) throw new Error("No image on a Kitty terminal")
  // The section shown has an accent icon; the others are muted, each its own shape.
  const icons = new Set<string>()
  for (let i = 0; i < 4; i++) {
    const { pixels } = inked(appearance.raw("rgba8"), 43, (4 + 2 * i) * 18, i === 0 ? "#59cdf3" : "#98a8b8")
    expect(pixels.length).toBeGreaterThan(150)
    icons.add(pixels.join(","))
  }
  expect(icons.size).toBe(4)
  const tab = (i: number) => ({ x: box.left + 3, y: box.top + 3 + 2 * i })
  await t.mockMouse.click(tab(2).x, tab(2).y)
  expect((await render()).box).toEqual(box)
  expect(card(popup)).not.toBe(appearance)
  // Its title takes the first cell; the first row, Projects, the next.
  await t.mockMouse.click(box.left + 30, box.top + 4)
  popup.key(key("left"))
  popup.key(key("up"))
  popup.key(key("right"))
  popup.key(key("return"))
  expect((await render()).box).toEqual(box)
  await t.mockMouse.click(box.left + box.width - 5, box.top + 1)
  expect(actions).toEqual(["projects", "provider", "close"])
})

test("switching graphics off or shrinking the popup restores clickable terminal symbols", async () => {
  const { t, popup, actions, render } = await setup(100, 44, true, true)
  await render()
  const first = card(popup)
  expect(first).toBeDefined()
  setRendererCapabilities(t.renderer, { kitty_graphics: false })
  const fallback = await render()
  expect(card(popup)).toBeUndefined()
  // The sidebar's sections and the rows of Appearance.
  for (const symbol of ["◐", "⚇", "▱", "⚙", "◉", "▦", "Aa", "▰", "{}"]) expect(fallback.lines.join("")).toContain(symbol)
  setRendererCapabilities(t.renderer, { kitty_graphics: true })
  await render()
  expect(card(popup)).toBe(first)
  const compact = await render(42, 15)
  expect(card(popup)).toBeUndefined()
  const agent = position(compact.lines, "⚇")
  await t.mockMouse.click(agent.x, agent.y)
  expect(actions).toEqual(["provider"])
})

test("a narrow card shows sections, values and switches without box glyphs", async () => {
  const { t, popup, render } = await setup(70, 48)
  popup.appearance = { ...popup.appearance, accent: "#56d4ff" }
  const { box, lines } = await render()
  expect(box).toEqual({ left: 5, top: 1, width: 60, height: 46 })
  expect([popup.x, popup.y, popup.width, popup.height]).toEqual([box.left, box.top, box.width, box.height])
  expect(lines.join("")).not.toMatch(/[╭╮─│╰╯]/)
  expect(position(lines, "Settings").y).toBe(box.top + 1)
  expect(lines[box.top + 1]).toContain("⌕ Search")
  const titles = ["Appearance", "Agents", "Workspace", "General"].map(title => lines.findIndex(line => line.trim() === title))
  expect(titles[0]).toBe(box.top + 3)
  expect(titles.every((y, i) => y > (titles[i - 1] ?? 0))).toBe(true)
  const selected = position(lines, "Theme Colors")
  const theme = position(lines, "Color Theme")
  expect(selected.y).toBe(box.top + 4)
  expect(position(lines, "Advanced Settings").y).toBe(box.top + box.height - 3)
  expect(theme.y - selected.y).toBe(2)
  expect(lines[selected.y]).toContain("›")
  expect(lines.filter(line => line.includes("›"))).toHaveLength(1)
  expect(lines[theme.y]).toContain("Dark Modern")
  expect(lines[rowOf(lines, "⚇", "Agents").y]).toContain("Codex")
  expect(lines[position(lines, "Configure Display Language").y]).toContain("English")
  expect(lines[position(lines, "Getting Started").y]).toContain("/welcome")
  expect(lines[position(lines, "Dock").y]).toMatch(/Disabled\s*$/)
  for (const label of ["Group Chats by Project", "Show Machines", "Automatic Updates"]) {
    expect(lines[position(lines, label).y]).toMatch(/Enabled\s+●/)
  }
  popup.appearance = { ...popup.appearance, toolbar: "dock", showMachines: false }
  const changed = (await render()).lines
  expect(changed[position(lines, "Dock").y]).toContain("Enabled")
  expect(changed[position(lines, "Show Machines").y]).toMatch(/Disabled\s+○/)
  const swatch = position(lines, "██ ██ ██ ██")
  expect(swatch.y).toBe(selected.y)
  expect(cell(t, swatch.x + 6, swatch.y).fg.toInts()).toEqual(color("#56d4ff").toInts())
  expect(cell(t, position(changed, "○").x, position(changed, "○").y).fg.toInts()).not.toEqual(color("#56d4ff").toInts())
  expect(lines.join("")).not.toContain("Customize Chat")
  expect(lines.join("")).not.toContain("Context")
})

test("all local rows and the close button dispatch their own action", async () => {
  const { t, render, actions } = await setup(70, 48)
  const { lines } = await render()
  const buttons: [string, SettingsAction][] = [
    ["Theme Colors", "themeColors"], ["Color Theme", "theme"], ["Theme Presets", "themePresets"],
    ["Create Icon with Agent", "agentIcon"], ["Provider Accounts", "accounts"], ["⚇", "provider"],
    ["Configure Display Language", "language"],
    ["Projects", "projects"], ["Getting Started", "welcome"], ["Theme JSON", "themeJson"], ["Layouts", "layouts"],
    ["Font", "font"], ["Create Theme with Agent", "agentTheme"], ["Dock", "dock"],
    ["Group Chats by Project", "groupChats"], ["Show Machines", "showMachines"], ["Automatic Updates", "automaticUpdates"],
    ["Update Now", "updateNow"], ["Advanced Settings", "advanced"], ["×", "close"],
  ]
  for (const [label] of buttons) {
    const { x, y } = position(lines, label)
    await t.mockMouse.click(x, y)
  }
  expect(actions).toEqual(buttons.map(([, action]) => action))
})

test("hover and keyboard navigation share one highlighted row and Enter follows it", async () => {
  const palette = { "chat.userBackground": "#512536", "chat.userForeground": "#fae3ed", "sidebar.hoverBackground": "#352636" }
  applyTheme({ ...original, workspace: { ...original.workspace, ...palette } })
  const { t, popup, actions, render } = await setup(70, 48)
  const { lines } = await render()
  const active = position(lines, "Theme Colors")
  const other = rowOf(lines, "⚇", "Agents")
  const unselected = cell(t, other.x, other.y).bg.toInts()
  await t.mockMouse.moveTo(other.x, other.y)
  const moved = await render()
  const selected = cell(t, other.x, other.y)
  expect(selected.bg.toInts()).toEqual(color(palette["chat.userBackground"]).toInts())
  expect(selected.fg.toInts()).toEqual(color(palette["chat.userForeground"]).toInts())
  expect(cell(t, active.x, active.y).bg.toInts()).toEqual(unselected)
  expect(moved.lines.filter(line => line.includes("›"))).toHaveLength(1)
  popup.key(key("return"))
  popup.key(key("up"))
  await render()
  expect(cell(t, other.x, other.y).bg.toInts()).toEqual(unselected)
  popup.key(key("return"))
  const close = position(lines, "×")
  await t.mockMouse.moveTo(close.x, close.y)
  expect((await render()).lines[close.y]).toContain("Esc")
  popup.key(key("escape"))
  expect(actions).toEqual(["provider", "themeJson", "close"])
})

test("keyboard navigation wraps and opening again resets selection and scroll", async () => {
  const { popup, render, actions } = await setup(45, 6)
  await render()
  popup.key(key("up"))
  popup.key(key("enter"))
  popup.key(key("down"))
  popup.key(key("tab"))
  popup.key(key("return"))
  popup.key(key("tab", true))
  popup.key(key("return"))
  popup.key(key("end"))
  expect((await render()).lines.join("")).toContain("Advanced Settings")
  popup.visible = false
  popup.key(key("enter"))
  popup.open()
  const top = (await render()).lines
  expect(top.join("")).toContain("Theme Colors")
  expect(top.join("")).not.toContain("Advanced Settings")
  popup.key(key("enter"))
  expect(actions).toEqual(["advanced", "theme", "themeColors", "themeColors"])
})

test("typing searches every section; Backspace edits the search and a section click ends it", async () => {
  const { t, popup, actions, render } = await setup()
  const { box } = await render()
  for (const k of typing("the")) popup.key(k)
  let frame = await render()
  let all = frame.lines.join("\n")
  expect(all).toContain("⌕ the▏")
  for (const label of ["Theme Colors", "Color Theme", "Theme Presets", "Theme JSON", "Create Theme with Agent"]) expect(all).toContain(label)
  expect(all).not.toMatch(/Font|Dock|Provider Accounts|Projects|Advanced Settings/)
  expect(frame.box).toEqual(box)
  popup.key(key("return"))
  for (const k of typing("zzz")) popup.key(k)
  expect((await render()).lines.join("")).toContain("No results")
  popup.key(key("return"))
  for (let i = 0; i < 6; i++) popup.key(key("backspace"))
  all = (await render()).lines.join("")
  expect(all).toContain("⌕ Search")
  expect(all).toContain("Theme Presets")
  for (const k of typing("SHOW ma ")) popup.key(k)
  frame = await render()
  all = frame.lines.join("")
  expect(all).toContain("Show Machines")
  expect(all).not.toContain("Theme Colors")
  popup.key(key("return"))
  const general = position(frame.lines, "General")
  await t.mockMouse.click(general.x, general.y)
  all = (await render()).lines.join("")
  expect(all).toContain("⌕ Search")
  expect(all).toContain("Advanced Settings")
  expect(all).not.toContain("Show Machines")
  expect(actions).toEqual(["themeColors", "showMachines"])
})

test("a narrow card ends after the search results and keeps its top, so the field stays put", async () => {
  const { popup, render } = await setup(70, 48)
  const { box } = await render()
  for (const k of typing("machines")) popup.key(k)
  const found = await render()
  expect(found.box).toEqual({ ...box, height: 3 + 1 + 2 + 1 })
  expect(found.lines[box.top + 4]).toContain("Show Machines")
  for (let i = 0; i < 8; i++) popup.key(key("backspace"))
  expect((await render()).box).toEqual(box)
})

test("remote mode hides local actions; its sidebar and keys reach every remaining row", async () => {
  const { t, popup, actions, render } = await setup(90, 36, false)
  const { box, lines } = await render()
  expect(box.height).toBe(12)
  const all = lines.join("")
  expect(all).not.toMatch(/Theme Colors|Theme Presets|Create Icon|Provider Accounts|Projects|Getting Started|Theme JSON|Layouts|Dock|Automatic Updates|Update Now/)
  for (const title of ["Appearance", "Agents", "Workspace", "General"]) expect(all).toContain(title)
  const agents = position(lines, "Agents")
  await t.mockMouse.click(agents.x, agents.y)
  expect((await render()).lines.join("")).toContain("Codex")
  popup.key(key("enter"))
  popup.key(key("enter"))
  popup.key(key("left"))
  popup.key(key("down"))
  popup.key(key("right"))
  popup.key(key("enter"))
  popup.key(key("tab"))
  popup.key(key("down"))
  popup.key(key("tab"))
  popup.key(key("down"))
  popup.key(key("enter"))
  expect(actions).toEqual(["provider", "showMachines", "advanced"])
})

test("mouse wheel, page keys and resizes keep actions attached to their visible rows", async () => {
  const { t, popup, actions, render } = await setup(34, 5)
  const first = await render()
  expect(first.lines.join("")).toContain("Theme Colors")
  await t.mockMouse.scroll(10, 2, "right")
  expect((await render()).lines).toEqual(first.lines)
  await t.mockMouse.scroll(10, 2, "down")
  await t.mockMouse.scroll(10, 2, "down")
  const second = await render()
  expect(second.lines.join("")).not.toContain("Theme Colors")
  const theme = position(second.lines, "Color Theme")
  await t.mockMouse.click(theme.x, theme.y)
  popup.key(key("pagedown"))
  // A wide window shows the selected row's section beside the sidebar.
  const full = await render(100, 34)
  expect(full.lines[position(full.lines, "Theme JSON").y]).toContain("›")
  popup.key(key("enter"))
  popup.key(key("left"))
  popup.key(key("down"))
  popup.key(key("right"))
  popup.key(key("down"))
  const narrow = await render(34, 5)
  expect(narrow.lines.join("")).toContain("Provider Accounts")
  popup.key(key("enter"))
  popup.key(key("pageup"))
  popup.key(key("home"))
  popup.key(key("enter"))
  expect(actions).toEqual(["theme", "themeJson", "accounts", "themeColors"])
})

test("very small windows clip values safely while every action remains reachable", async () => {
  const { popup, render, actions } = await setup(70, 48)
  popup.themeName = "\u001b[31mTheme\n" + "가".repeat(80)
  popup.provider = "custom\nagent"
  const full = await render()
  expect(full.lines[position(full.lines, "Color Theme").y]).toContain("Theme 가")
  expect(full.lines[rowOf(full.lines, "⚇", "Agents").y]).toContain("custom agent")
  for (const [w, h] of [[100, 44], [24, 8], [12, 4], [5, 2], [1, 1]] as const) {
    const { box, lines } = await render(w, h)
    expect(box.left + box.width).toBeLessThanOrEqual(w)
    expect(box.top + box.height).toBeLessThanOrEqual(h)
    for (const line of lines) expect(width(line)).toBeLessThanOrEqual(w)
  }
  popup.key(key("end"))
  popup.key(key("return"))
  expect(actions).toEqual(["advanced"])
})
