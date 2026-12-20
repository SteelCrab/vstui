// End-to-end: the display language in the real app, with the real server and
// the real bundles of packages/ui/l10n. Expected texts are read from the
// bundles, so a better translation does not break a test.

import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import { App } from "../src/app"
import { chars, width } from "../src/draw"
import { availableLocales, bundlePath, currentLocale, loadLocale, setMessages, upper } from "../src/l10n"
import { resolveLocale } from "../src/locale"
import { ACTIVITY_WIDTH, SIDEBAR_WIDTH } from "../src/panels"
import { tempDir } from "./temp"

const SERVER = join(import.meta.dir, "../../../target/debug/vstui-server")

type Env = { t: TestRendererSetup; app: App; root: string; config: string; argv: string }
let env: Env | null = null

afterEach(async () => {
  if (env) {
    await env.app.quit()
    await env.t.dispose()
    env = null
  }
  setMessages("en", {})
})

/** A message of a language's bundle. */
function message(locale: string, english: string): string {
  const bundle = JSON.parse(readFileSync(bundlePath(locale), "utf8")) as Record<string, string>
  const text = bundle[english]
  if (text === undefined) throw new Error(`${english} is not in the ${locale} bundle`)
  return text
}

const FILES = { "a.txt": "alpha\n", "b.txt": "beta\n", "src/main.rs": "fn main() {}\n" }

/** The app in `locale` on a folder with git, showing `open`. */
async function setup(
  locale: string,
  options: { size?: { width: number; height: number }; open?: string; serverBinary?: string } = {},
): Promise<Env> {
  expect(loadLocale(locale)).toBeNull()
  expect(currentLocale()).toBe(locale)
  const root = realpathSync(tempDir("vstui-l10n-ws-"))
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), text)
  }
  for (const args of [["init", "-q", "-b", "main"], ["config", "user.name", "test"], ["config", "user.email", "t@example.com"]]) {
    Bun.spawnSync(["git", ...args], { cwd: root })
  }
  const config = tempDir("vstui-l10n-config-")
  writeFileSync(join(config, "settings.json"), JSON.stringify({ "security.workspace.trust.enabled": false }))
  const t = await createTestRenderer({ ...(options.size ?? { width: 120, height: 32 }), exitOnCtrlC: false })
  const argv = join(config, "argv.json")
  const app = new App(t.renderer, {
    serverBinary: options.serverBinary ?? SERVER,
    localFolder: root,
    logDir: tempDir("vstui-l10n-logs-"),
    env: { VSTUI_CONFIG_DIR: config, HOME: tempDir("vstui-l10n-home-") },
    onQuit: () => {},
    clipboard: { write: () => {} },
    extensions: false,
    argvFile: argv,
  })
  env = { t, app, root, config, argv }
  await app.start({ kind: "local", path: options.open ? join(root, options.open) : undefined })
  return env
}

async function until(t: TestRendererSetup, pred: (frame: string) => boolean, what: string, ms = 10_000): Promise<string> {
  const deadline = Date.now() + ms
  let frame = ""
  while (Date.now() < deadline) {
    await t.renderOnce()
    frame = t.captureCharFrame()
    if (pred(frame)) return frame
    await Bun.sleep(10)
  }
  throw new Error(`screen never showed ${what}:\n${frame}`)
}

/** Escape, then waits for the picker to close: a lone Escape reaches the
 * window only after the terminal's escape timeout. */
async function escape(t: TestRendererSetup, query: string): Promise<void> {
  t.mockInput.pressEscape()
  await until(t, (f) => !f.includes(query), "the picker closed")
}

async function type(t: TestRendererSetup, text: string): Promise<void> {
  for (const ch of text) t.mockInput.pressKey(ch)
  await t.renderOnce()
}

/** The text of a frame row between two screen columns; a wide char that
 * crosses either edge counts as inside. */
function columns(line: string, from: number, to: number): string {
  let x = 0
  let out = ""
  for (const ch of chars(line)) {
    const w = width(ch)
    if (x + w > from && x < to) out += ch
    x += w
  }
  return out
}

/** Whether a char of the row covers column `col` without starting there:
 * the right half of a wide char. */
function splitAt(line: string, col: number): boolean {
  let x = 0
  for (const ch of chars(line)) {
    const w = width(ch)
    if (x < col && x + w > col) return true
    x += w
  }
  return false
}

describe("display language", () => {
  test("ko: the views, the palette and the status bar are Korean", async () => {
    const { t } = await setup("ko", { open: "a.txt" })
    const explorer = upper(message("ko", "Explorer"))
    let frame = await until(t, (f) => f.includes(explorer), "the Korean explorer title")
    const ln = message("ko", "Ln {0}, Col {1}").replace("{0}", "1").replace("{1}", "1")
    frame = await until(t, (f) => f.includes(ln), "the Korean cursor position")

    t.mockInput.pressKey("F1")
    const toggle = `${message("ko", "View")}: ${message("ko", "Toggle Sidebar")}`
    await type(t, message("ko", "Toggle Sidebar"))
    frame = await until(t, (f) => f.includes(toggle), "the Korean title in the palette")
    await escape(t, `>${message("ko", "Toggle Sidebar")}`)

    t.mockInput.pressKey("F1")
    await type(t, "toggle sidebar")
    // Found by its English title, which shows next to the Korean one.
    frame = await until(t, (f) => f.includes(toggle) && f.includes("View: Toggle Sidebar"), "the English title as detail")
    t.mockInput.pressEnter()
    await until(t, (f) => !f.includes(explorer), "the sidebar hidden by the English-found command")

    // Source Control and Settings.
    // The palette lists the Korean titles too: each view's title is waited
    // for once the palette has closed.
    t.mockInput.pressKey("F1")
    await type(t, "View: Show Source Control")
    t.mockInput.pressEnter()
    const closed = (f: string, query: string) => !f.includes(`>${query}`)
    await until(t, (f) => closed(f, "View: Show Source Control") && f.includes(upper(message("ko", "Source Control"))), "the Korean source control title")
    t.mockInput.pressKey("F1")
    await type(t, "Preferences: Open Settings")
    t.mockInput.pressEnter()
    await until(t, (f) => closed(f, "Preferences: Open Settings") && f.includes(message("ko", "Theme Colors")), "the Korean settings popup")
    t.mockInput.pressKey("END")
    t.mockInput.pressEnter()
    frame = await until(t, (f) => f.includes(message("ko", "Search settings")), "the Korean settings search")
    expect(frame).toContain(message("ko", "Tab Size"))
    expect(frame).toContain(message("ko", "Editor"))
  })

  test("Configure Display Language writes argv.json and restarts in the language, with the folder and tabs", async () => {
    const { t, root, argv } = await setup("en", { open: "a.txt" })
    await until(t, (f) => f.includes("EXPLORER") && f.includes("alpha"), "the English window")
    t.mockInput.pressKey("p", { ctrl: true })
    await type(t, "b.txt")
    await until(t, (f) => f.includes("b.txt") && !f.includes("No results"), "b.txt in quick open")
    t.mockInput.pressEnter()
    await until(t, (f) => f.includes("beta"), "b.txt open")

    t.mockInput.pressKey("F1")
    await type(t, "Configure Display Language")
    await until(t, (f) => f.includes("Configure Display Language"), "the command")
    t.mockInput.pressEnter()
    let frame = await until(t, (f) => f.includes("한국어 (ko)") && f.includes("English (en)"), "the languages")
    expect(frame).toContain("Current")
    await type(t, "ko")
    await until(t, (f) => f.includes("한국어 (ko)") && !f.includes("English (en)"), "the Korean entry selected")
    t.mockInput.pressEnter()
    frame = await until(t, (f) => f.includes("To change the display language, vstui needs to restart."), "the restart question")
    expect(frame).toContain("Restart")
    expect(JSON.parse(readFileSync(argv, "utf8"))).toEqual({ locale: "ko" })
    t.mockInput.pressEnter()

    const explorer = upper(message("ko", "Explorer"))
    frame = await until(t, (f) => f.includes(explorer) && f.includes("beta"), "the Korean window with b.txt")
    expect(currentLocale()).toBe("ko")
    expect(env!.app.current?.root).toBe(root)
    // Both tabs again, b.txt active.
    expect(frame).toContain("a.txt")
    expect(frame).toContain("b.txt")
  })

  test("recently used commands come first again after the restart, in the new language", async () => {
    const { t, config } = await setup("en", { open: "a.txt" })
    await until(t, (f) => f.includes("EXPLORER") && f.includes("alpha"), "the English window")
    const first = (f: string) => f.split("\n")[2] ?? ""
    t.mockInput.pressKey("F1")
    await type(t, "File: Save All")
    await until(t, (f) => first(f).includes("File: Save All"), "Save All first")
    t.mockInput.pressEnter()
    await until(t, (f) => !f.includes(">File: Save All"), "the palette closed")
    t.mockInput.pressKey("F1")
    await type(t, "Configure Display Language")
    await until(t, (f) => first(f).includes("Configure Display Language"), "the command")
    t.mockInput.pressEnter()
    await until(t, (f) => f.includes("한국어 (ko)"), "the languages")
    await type(t, "ko")
    await until(t, (f) => f.includes("한국어 (ko)") && !f.includes("English (en)"), "the Korean entry selected")
    t.mockInput.pressEnter()
    await until(t, (f) => f.includes("To change the display language, vstui needs to restart."), "the restart question")
    t.mockInput.pressEnter()
    await until(t, (f) => f.includes(upper(message("ko", "Explorer"))) && f.includes("alpha"), "the Korean window")
    expect(JSON.parse(readFileSync(join(config, "command-history.json"), "utf8"))).toEqual([
      "workbench.action.configureLocale",
      "workbench.action.files.saveAll",
    ])
    t.mockInput.pressKey("F1")
    const recent = message("ko", "recently used")
    const frame = await until(t, (f) => first(f).includes(recent), "the recently used commands")
    const rows = frame.split("\n")
    expect(rows[2]).toContain(message("ko", "Configure Display Language"))
    expect(rows[3]).toContain(`${message("ko", "File")}: ${message("ko", "Save All")}`)
    expect(rows[4]).toContain(message("ko", "other commands"))
  })

  test("edits made while the new window opens are asked about, not lost", async () => {
    // A server that is slow to start once `slow` exists: the restart's.
    const bin = tempDir("vstui-l10n-bin-")
    const slow = join(bin, "slow")
    const wrapper = join(bin, "server")
    writeFileSync(wrapper, `#!/bin/sh\nif [ -f '${slow}' ]; then sleep 1.5; fi\nexec '${SERVER}' "$@"\n`, { mode: 0o755 })
    const { t, root } = await setup("en", { open: "a.txt", serverBinary: wrapper })
    await until(t, (f) => f.includes("EXPLORER") && f.includes("alpha"), "the English window")
    writeFileSync(slow, "")
    t.mockInput.pressKey("F1")
    await type(t, "Configure Display Language")
    await until(t, (f) => f.includes("Configure Display Language"), "the command")
    t.mockInput.pressEnter()
    await until(t, (f) => f.includes("한국어 (ko)"), "the languages")
    await type(t, "ko")
    await until(t, (f) => f.includes("한국어 (ko)") && !f.includes("English (en)"), "the Korean entry selected")
    t.mockInput.pressEnter()
    await until(t, (f) => f.includes("To change the display language, vstui needs to restart."), "the restart question")
    t.mockInput.pressEnter()
    // No unsaved changes yet: the new server starts. Type while it does.
    await until(t, (f) => !f.includes("vstui needs to restart"), "the question closed")
    await Bun.sleep(300)
    await type(t, "ZZZ")
    await until(t, (f) => f.includes("ZZZalpha"), "the edit in the old window")
    // The window asks about it before it closes.
    await until(t, (f) => f.includes("Save changes to 1 file before leaving this window?"), "the save question", 15_000)
    t.mockInput.pressEnter()
    const explorer = upper(message("ko", "Explorer"))
    await until(t, (f) => f.includes(explorer) && f.includes("ZZZalpha"), "the Korean window with the edit", 15_000)
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("ZZZalpha\n")
  })

  test("choosing the language in use again after a Cancel puts it back in argv.json", async () => {
    const { t, argv } = await setup("ko")
    await until(t, (f) => f.includes(message("ko", "What would you like to work on?")), "the Korean chat workspace")
    const question = message("ko", "To change the display language, vstui needs to restart.")
    const choose = async (id: string) => {
      t.mockInput.pressKey("F1")
      await type(t, "Configure Display Language")
      await until(t, (f) => f.includes(">Configure Display Language") && !f.includes("No results"), "the command")
      t.mockInput.pressEnter()
      await until(t, (f) => f.includes("한국어 (ko)"), "the languages")
      await type(t, id)
      await until(t, (f) => f.includes(`(${id})`) && !f.includes("English (en)"), `${id} selected`)
      t.mockInput.pressEnter()
    }
    await choose("ja")
    await until(t, (f) => f.includes(question), "the restart question")
    expect(JSON.parse(readFileSync(argv, "utf8"))).toEqual({ locale: "ja" })
    // Cancel: this start stays Korean, the next would be Japanese.
    t.mockInput.pressKey("down")
    await until(t, (f) => f.includes(question), "Cancel selected")
    t.mockInput.pressEnter()
    await until(t, (f) => !f.includes(question), "the question closed")
    await choose("ko")
    await until(t, (f) => !f.includes("한국어 (ko)"), "the picker closed")
    // Korean is in use: no restart, but the next start is Korean again.
    expect(JSON.parse(readFileSync(argv, "utf8"))).toEqual({ locale: "ko" })
    expect(t.captureCharFrame()).not.toContain(question)
    expect(currentLocale()).toBe("ko")
  })

  test("choosing the language in use pins it without a restart", async () => {
    const { t, argv } = await setup("en")
    await until(t, (f) => f.includes("Claude Code"), "the chat workspace")
    t.mockInput.pressKey("F1")
    await type(t, "Configure Display Language")
    t.mockInput.pressEnter()
    await until(t, (f) => f.includes("English (en)"), "the languages")
    await type(t, "English")
    t.mockInput.pressEnter()
    await t.renderOnce()
    await Bun.sleep(100)
    const frame = await until(t, (f) => !f.includes("English (en)"), "the picker closed")
    expect(frame).not.toContain("needs to restart")
    expect(JSON.parse(readFileSync(argv, "utf8"))).toEqual({ locale: "en" })
  })

  test("the settings language row can switch back to the system default", async () => {
    const system = resolveLocale({ env: process.env, available: availableLocales() })
    const start = system === "en" ? "ko" : "en"
    const { t, argv } = await setup(start)
    writeFileSync(argv, JSON.stringify({ locale: start, other: true }))
    const label = (key: string) => start === "en" ? key : message(start, key)
    await until(t, f => f.includes(label("What would you like to work on?")), "the chat workspace")
    t.mockInput.pressKey("F1")
    await type(t, "Preferences: Open Settings")
    t.mockInput.pressEnter()
    const title = label("Configure Display Language")
    const settings = await until(t, f => f.includes(title), "the language row")
    const rows = settings.split("\n")
    const y = rows.findIndex(row => row.includes(title))
    const x = width(rows[y]!.slice(0, rows[y]!.indexOf(title)))
    await t.mockMouse.click(x, y)
    const automatic = label("System default")
    await until(t, f => f.includes(automatic), "the system option")
    await type(t, automatic)
    t.mockInput.pressEnter()
    await until(t, f => f.includes(label("To change the display language, vstui needs to restart.")), "the restart question")
    expect(JSON.parse(readFileSync(argv, "utf8"))).toEqual({ locale: "system", other: true })
    t.mockInput.pressEnter()
    await until(t, () => currentLocale() === system, "the system language")
  })

  test("ja at 80 columns: titles, rows, the status bar and a question stay inside their views", async () => {
    const { t } = await setup("ja", { size: { width: 80, height: 24 }, open: "a.txt" })
    const border = ACTIVITY_WIDTH + SIDEBAR_WIDTH - 1
    const inside = (frame: string, what: string) => {
      const lines = frame.split("\n")
      for (const [row, line] of lines.slice(0, -2).entries()) {
        // The sidebar's right border is a cell of its own on every row.
        expect(splitAt(line, border), `${what}, row ${row}: ${line}`).toBe(false)
        expect(columns(line, border, border + 1), `${what}, row ${row}: ${line}`).toBe(" ")
      }
      for (const line of lines) expect(width(line), what).toBeLessThanOrEqual(80)
    }
    let frame = await until(t, (f) => f.includes(upper(message("ja", "Explorer"))), "the Japanese explorer")
    inside(frame, "explorer")
    for (const [command, title] of [
      ["View: Show Search", "Search"],
      ["View: Show Source Control", "Source Control"],
      ["View: Show Extensions", "Extensions"],
      ["View: Show Remote Explorer", "Remote"],
    ] as const) {
      t.mockInput.pressKey("F1")
      await type(t, command)
      t.mockInput.pressEnter()
      // The view's title in its place, and the palette closed.
      const shown = (f: string) => columns(f.split("\n")[0]!, ACTIVITY_WIDTH, border).trim().startsWith(upper(message("ja", title)).slice(0, 2))
      frame = await until(t, (f) => shown(f) && !f.includes(`>${command}`), title)
      inside(frame, title)
    }
    // The status bar keeps its right items whole next to a long message.
    const status = frame.trimEnd().split("\n").at(-1)!
    expect(status, status).toContain("UTF-8")

    // The palette and a question fit the screen.
    t.mockInput.pressKey("F1")
    await type(t, "toggle")
    frame = await until(t, (f) => f.includes(message("ja", "Toggle Sidebar")), "the Japanese palette")
    for (const line of frame.split("\n")) expect(width(line)).toBeLessThanOrEqual(80)
    await escape(t, ">toggle")
    t.mockInput.pressKey("F1")
    await type(t, "Configure Display Language")
    t.mockInput.pressEnter()
    await until(t, (f) => f.includes("日本語 (ja)"), "the languages")
    await type(t, "ko")
    t.mockInput.pressEnter()
    const question = message("ja", "To change the display language, vstui needs to restart.")
    frame = await until(t, (f) => f.includes(question.slice(0, 10)), "the restart question")
    for (const line of frame.split("\n")) expect(width(line)).toBeLessThanOrEqual(80)
    await escape(t, question.slice(0, 10))
  })
})
