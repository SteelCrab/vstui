import { afterEach, describe, expect, test } from "bun:test"
import { Renderable, type OptimizedBuffer } from "@opentui/core"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import { DebugConsoleContent, DebugConsoleModel, MAX_LINE_CHARS, MAX_LINES } from "../src/debug-console"
import type { KeyInput } from "../src/keymap"

const key = (name: string, mods: Partial<KeyInput> = {}): KeyInput => ({ name, sequence: name.length === 1 ? name : "", ctrl: false, shift: false, meta: false, option: false, ...mods })
const texts = (m: DebugConsoleModel) => m.lines.map((l) => `${l.category}:${l.text}`)

describe("the debug console", () => {
  test("output is split into lines; a line without its end goes on with the next output", () => {
    const m = new DebugConsoleModel()
    m.append("stdout", "hello\nwor")
    m.append("stdout", "ld\n")
    m.append("stderr", "oops\n")
    m.append("console", "no end")
    expect(texts(m)).toEqual(["stdout:hello", "stdout:world", "stderr:oops", "console:no end"])
    // Another category starts its own line.
    m.append("stdout", "x\r\n")
    expect(texts(m).slice(-2)).toEqual(["console:no end", "stdout:x"])
  })

  test("keeps the last lines only", () => {
    const m = new DebugConsoleModel()
    m.append("stdout", Array.from({ length: MAX_LINES + 5 }, (_, i) => `l${i}\n`).join(""))
    expect(m.lines.length).toBe(MAX_LINES)
    expect(m.lines[0]!.text).toBe("l5")
  })

  test("Enter evaluates the typed expression and echoes it; Up and Down go through the history", () => {
    const m = new DebugConsoleModel()
    for (const ch of "a+1") m.key(key(ch))
    expect(m.key(key("return"))).toEqual({ kind: "evaluate", expression: "a+1" })
    expect(texts(m)).toEqual(["input:> a+1"])
    expect(m.input.text).toBe("")
    for (const ch of "b") m.key(key(ch))
    m.key(key("return"))
    expect(m.key(key("return"))).toBeNull()
    m.key(key("up"))
    expect(m.input.text).toBe("b")
    m.key(key("up"))
    expect(m.input.text).toBe("a+1")
    m.key(key("up"))
    expect(m.input.text).toBe("a+1")
    m.key(key("down"))
    expect(m.input.text).toBe("b")
    m.key(key("down"))
    expect(m.input.text).toBe("")
  })

  test("Escape leaves the console; Ctrl+L clears it", () => {
    const m = new DebugConsoleModel()
    m.append("stdout", "x\n")
    expect(m.key(key("l", { ctrl: true }))).toBeNull()
    expect(m.lines).toEqual([])
    expect(m.key(key("escape"))).toEqual({ kind: "close" })
  })
})

describe("output as a terminal shows it", () => {
  test("escapes are dropped; a bare carriage return starts its line again", () => {
    const m = new DebugConsoleModel()
    m.append("stdout", "\u001b[31mred\u001b[0m and \u001b]0;title\u0007plain\n")
    m.append("stdout", "10%\r50%")
    m.append("stdout", "\r100%\n")
    m.append("stdout", "a\tb\u0007\n")
    expect(texts(m)).toEqual(["stdout:red and plain", "stdout:100%", "stdout:a    b"])
  })

  test("a line without an end keeps its last chars only", () => {
    const m = new DebugConsoleModel()
    for (let i = 0; i < 100; i++) m.append("stdout", ".".repeat(9_999) + String(i % 10))
    expect(m.lines.length).toBe(1)
    expect(m.lines[0]!.text.length).toBe(MAX_LINE_CHARS)
    expect(m.lines[0]!.text.endsWith("9")).toBe(true)
  })
})

describe("drawing", () => {
  let setup: TestRendererSetup | null = null
  afterEach(() => {
    setup?.renderer.destroy()
    setup = null
  })

  test("a 1 MB line of dots draws fast", async () => {
    const m = new DebugConsoleModel()
    const started = performance.now()
    for (let i = 0; i < 1_000; i++) m.append("stdout", ".".repeat(1_000))
    setup = await createTestRenderer({ width: 80, height: 12 })
    const content = new DebugConsoleContent(m)
    class Host extends Renderable {
      protected override renderSelf(buf: OptimizedBuffer): void {
        content.draw(buf, 0, 0, this.width, this.height, true)
      }
    }
    setup.renderer.root.add(new Host(setup.renderer, { width: 80, height: 12 }))
    for (let i = 0; i < 10; i++) {
      m.append("stdout", ".")
      await setup.renderOnce()
    }
    expect(setup.captureCharFrame()).toContain("........")
    // Under 100 ms here, with the renderer's start.
    expect(performance.now() - started).toBeLessThan(3_000)
  })
})
