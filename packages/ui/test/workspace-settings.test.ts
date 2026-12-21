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

test("Kitty draws distinct line icons in the theme colors and reuses an unchanged card", async () => {
  applyTheme({ ...original, workspace: { ...original.workspace, "header.branch": "#98a8b8" } })
  const { popup, render } = await setup(100, 44, true, true)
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
  for (let i = 0; i < 19; i++) {
    const y = (4 + 2 * i) * 36
    const [r, g, b] = color(i === 0 ? "#59cdf3" : "#98a8b8").toInts()
    const pixels: number[] = []
    let left = 34
    let right = -34
    for (let dy = -34; dy < 34; dy++) {
      for (let dx = -34; dx < 34; dx++) {
        const offset = ((y + dy) * raw.width + 90 + dx) * 4
        if (raw.data[offset] === r && raw.data[offset + 1] === g && raw.data[offset + 2] === b) {
          pixels.push(dy * 68 + dx)
          left = Math.min(left, dx)
          right = Math.max(right, dx)
        }
      }
    }
    expect(right - left).toBeGreaterThan(45)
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

test("clicks on the card's icons, chevrons and close control reach their own actions", async () => {
  const { t, popup, actions, render } = await setup(100, 44, true, true)
  const { box } = await render()
  const before = card(popup)
  expect(before).toBeDefined()
  await t.mockMouse.moveTo(box.left + 4, box.top + 6)
  await render()
  expect(card(popup)).not.toBe(before)
  const items: SettingsAction[] = [
    "themeColors", "theme", "themePresets", "agentIcon", "accounts", "provider", "language", "projects", "welcome", "themeJson", "layouts", "font",
    "agentTheme", "dock", "groupChats", "showMachines", "automaticUpdates", "updateNow", "advanced",
  ]
  for (let i = 0; i < items.length; i++) await t.mockMouse.click(box.left + 4, box.top + 4 + i * 2)
  await t.mockMouse.click(box.left + box.width - 5, box.top + 5)
  await t.mockMouse.click(box.left + box.width - 5, box.top + 1)
  await t.mockMouse.click(box.left + 4, box.top + box.height - 1)
  expect(actions).toEqual([...items, "theme", "close"])
})

test("the graphic card fits 80 by 24 and scrolls to the last action", async () => {
  const { t, popup, actions, render } = await setup(80, 24, true, true)
  const { box } = await render()
  expect(box).toEqual({ left: 10, top: 0, width: 60, height: 24 })
  expect(card(popup)).toBeDefined()
  const close = box.left + box.width - 5
  for (const row of [0, 1]) await t.mockMouse.click(close, row)
  await t.mockMouse.click(close - 2, 1)
  await t.mockMouse.click(close + 2, 1)
  await t.mockMouse.click(close, 3)
  await t.mockMouse.click(box.left + 4, 15)
  await t.mockMouse.click(box.left + 4, 19)
  await t.mockMouse.click(box.left + 4, 20)
  await t.mockMouse.click(box.left + 4, 22)
  popup.key(key("end"))
  await render()
  await t.mockMouse.click(box.left + 4, 16)
  await t.mockMouse.click(box.left + 4, 18)
  await t.mockMouse.click(box.left + 4, 20)
  await t.mockMouse.click(box.left + 4, 22)
  expect(actions).toEqual(["close", "close", "close", "close", "themeColors", "language", "welcome", "themeJson", "layouts", "showMachines", "automaticUpdates", "updateNow", "advanced"])
})

test("switching graphics off or shrinking the popup restores clickable terminal symbols", async () => {
  const { t, popup, actions, render } = await setup(100, 44, true, true)
  await render()
  const first = card(popup)
  expect(first).toBeDefined()
  setRendererCapabilities(t.renderer, { kitty_graphics: false })
  const fallback = await render()
  expect(card(popup)).toBeUndefined()
  for (const symbol of ["◉", "◐", "▦", "✦", "◎", "⚇", "⊕", "▱", "?", "{}", "◫", "⚙"]) expect(fallback.lines.join("")).toContain(symbol)
  setRendererCapabilities(t.renderer, { kitty_graphics: true })
  await render()
  expect(card(popup)).toBe(first)
  const compact = await render(42, 15)
  expect(card(popup)).toBeUndefined()
  const agent = position(compact.lines, "⚇")
  await t.mockMouse.click(agent.x, agent.y)
  expect(actions).toEqual(["provider"])
})

test("settings are centered and show the current theme, provider and accent without box glyphs", async () => {
  const { t, popup, render } = await setup()
  popup.appearance = { ...popup.appearance, accent: "#56d4ff" }
  const { box, lines } = await render()
  expect(box).toEqual({ left: 20, top: 1, width: 60, height: 42 })
  expect([popup.x, popup.y, popup.width, popup.height]).toEqual([box.left, box.top, box.width, box.height])
  expect(lines.join("")).not.toMatch(/[╭╮─│╰╯]/)
  expect(position(lines, "Settings").y).toBe(box.top + 1)
  const selected = position(lines, "Theme Colors")
  const theme = position(lines, "Color Theme")
  expect(selected.y).toBe(box.top + 3)
  expect(position(lines, "Advanced Settings").y).toBe(box.top + box.height - 3)
  expect(theme.y - selected.y).toBe(2)
  expect(lines[selected.y]).toContain("›")
  expect(lines[theme.y]).toContain("Dark Modern")
  expect(lines[position(lines, "Agents").y]).toContain("Codex")
  expect(lines[position(lines, "Configure Display Language").y]).toContain("English")
  expect(lines[position(lines, "Getting Started").y]).toContain("/welcome")
  expect(lines[position(lines, "Dock").y]).toContain("Disabled")
  expect(lines[position(lines, "Group Chats by Project").y]).toContain("Enabled")
  expect(lines[position(lines, "Show Machines").y]).toContain("Enabled")
  expect(lines[position(lines, "Automatic Updates").y]).toContain("Enabled")
  popup.appearance = { ...popup.appearance, toolbar: "dock" }
  expect((await render()).lines[position(lines, "Dock").y]).toContain("Enabled")
  const swatch = position(lines, "██ ██ ██ ██")
  expect(swatch.y).toBe(selected.y)
  expect(cell(t, swatch.x + 6, swatch.y).fg.toInts()).toEqual(color("#56d4ff").toInts())
  expect(lines.join("")).not.toContain("Customize Chat")
  expect(lines.join("")).not.toContain("Context")
})

test("all local rows and the close button dispatch their own action", async () => {
  const { t, render, actions } = await setup()
  const { lines } = await render()
  const buttons: [string, SettingsAction][] = [
    ["Theme Colors", "themeColors"], ["Color Theme", "theme"], ["Theme Presets", "themePresets"],
    ["Create Icon with Agent", "agentIcon"], ["Provider Accounts", "accounts"], ["Agents", "provider"],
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
  const { t, popup, actions, render } = await setup()
  const { lines } = await render()
  const active = position(lines, "Theme Colors")
  const other = position(lines, "Agents")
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
  expect(actions).toEqual(["provider", "accounts", "close"])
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

test("remote mode hides local actions and skips them in mouse and keyboard navigation", async () => {
  const { t, popup, actions, render } = await setup(90, 36, false)
  const { box, lines } = await render()
  expect(box.height).toBe(14)
  expect(lines.join("")).not.toMatch(/Theme Colors|Theme Presets|Create Icon|Provider Accounts|Projects|Getting Started|Theme JSON|Layouts|Dock|Automatic Updates|Update Now/)
  const provider = position(lines, "Agents")
  await t.mockMouse.click(provider.x, provider.y)
  for (let i = 0; i < 5; i++) {
    popup.key(key("enter"))
    popup.key(key("tab"))
  }
  expect(actions).toEqual(["provider", "theme", "provider", "language", "showMachines", "advanced"])
})

test("mouse wheel, page keys and resizes keep actions attached to their visible rows", async () => {
  const { t, popup, actions, render } = await setup(34, 5)
  const first = await render()
  expect(first.lines.join("")).toContain("Theme Colors")
  await t.mockMouse.scroll(10, 2, "right")
  expect((await render()).lines).toEqual(first.lines)
  await t.mockMouse.scroll(10, 2, "down")
  const second = await render()
  expect(second.lines.join("")).not.toContain("Theme Colors")
  const theme = position(second.lines, "Color Theme")
  await t.mockMouse.click(theme.x, theme.y)
  popup.key(key("pagedown"))
  const full = await render(100, 34)
  expect(full.lines[position(full.lines, "Agents").y]).toContain("›")
  popup.key(key("enter"))
  await render(34, 5)
  popup.key(key("pageup"))
  popup.key(key("enter"))
  popup.key(key("home"))
  popup.key(key("enter"))
  expect(actions).toEqual(["theme", "provider", "theme", "themeColors"])
})

test("very small windows clip values safely while every action remains reachable", async () => {
  const { popup, render, actions } = await setup()
  popup.themeName = "\u001b[31mTheme\n" + "가".repeat(80)
  popup.provider = "custom\nagent"
  const full = await render()
  expect(full.lines[position(full.lines, "Color Theme").y]).toContain("Theme 가")
  expect(full.lines[position(full.lines, "Agents").y]).toContain("custom agent")
  for (const [w, h] of [[24, 8], [12, 4], [5, 2], [1, 1]] as const) {
    const { box, lines } = await render(w, h)
    expect(box.left + box.width).toBeLessThanOrEqual(w)
    expect(box.top + box.height).toBeLessThanOrEqual(h)
    for (const line of lines) expect(width(line)).toBeLessThanOrEqual(w)
  }
  popup.key(key("end"))
  popup.key(key("return"))
  expect(actions).toEqual(["advanced"])
})
