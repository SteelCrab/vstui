import { describe, expect, test } from "bun:test"
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { openWithSystem } from "../src/open-external"
import { tempDir } from "./temp"

const OPENER = process.platform === "darwin" ? "open" : "xdg-open"

/** A folder with a fake system opener that runs `script`. */
function opener(script: string): string {
  const dir = tempDir("vstui-opener-")
  writeFileSync(join(dir, OPENER), script)
  chmodSync(join(dir, OPENER), 0o755)
  return dir
}

async function waitFor(done: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`never ${what}`)
    await Bun.sleep(10)
  }
}

describe("openWithSystem", () => {
  test("the opener gets the link as one argument word, through no shell", async () => {
    const out = join(tempDir("vstui-opener-out-"), "args")
    const dir = opener(`#!/bin/sh\nprintf '%s\\n' "$#" "$1" > '${out}'\n`)
    const url = "https://example.com/a b;$(touch x)"
    expect(openWithSystem(url, { path: dir })).toBe(true)
    await waitFor(() => existsSync(out) && readFileSync(out, "utf8").endsWith("\n"), "ran the opener")
    expect(readFileSync(out, "utf8")).toBe(`1\n${url}\n`)
  })

  test("a link of another scheme is never opened", () => {
    const dir = opener("#!/bin/sh\nexit 0\n")
    expect(openWithSystem("command:workbench.action.quit", { path: dir })).toBe(false)
    expect(openWithSystem("file:///etc/passwd", { path: dir })).toBe(false)
  })

  test("without the system's opener on the PATH, it could not open", () => {
    expect(openWithSystem("https://example.com", { path: tempDir("vstui-no-opener-") })).toBe(false)
  })

  test("an opener that fails to start says so", async () => {
    const dir = opener("#!/no/such/interpreter\n")
    let failed: Error | null = null
    const started = openWithSystem("https://example.com", { path: dir, failed: (e) => (failed = e) })
    // It fails at once, or it tells soon after.
    if (started) await waitFor(() => failed !== null, "told of the failure")
    expect(started === false || failed !== null).toBe(true)
  })
})
