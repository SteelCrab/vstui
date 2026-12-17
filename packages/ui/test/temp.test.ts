import { describe, expect, test } from "bun:test"
import { existsSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tempDir } from "./temp"

/** Runs `body` in a new bun process that imported temp.ts; returns the
 * folders it printed, one per line. */
async function run(body: string): Promise<string[]> {
  const temp = join(import.meta.dir, "temp.ts")
  const script = `import { writeFileSync, mkdirSync } from "node:fs"
import { tempDir } from ${JSON.stringify(temp)}
${body}`
  const proc = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "ignore" })
  const out = await new Response(proc.stdout).text()
  await proc.exited
  return out.split("\n").filter((line) => line !== "")
}

describe("tempDir", () => {
  test("its folders, and what is in them, are gone when the process ends", async () => {
    const dirs = await run(`const a = tempDir("vstui-temp-test-")
mkdirSync(a + "/sub/deep", { recursive: true })
writeFileSync(a + "/sub/deep/f.txt", "x")
const b = tempDir("vstui-temp-test-")
console.log(a); console.log(b)`)
    expect(dirs).toHaveLength(2)
    for (const dir of dirs) expect(existsSync(dir)).toBe(false)
  })

  test("also when the process fails", async () => {
    const dirs = await run(`console.log(tempDir("vstui-temp-test-"))
throw new Error("boom")`)
    expect(dirs).toHaveLength(1)
    expect(existsSync(dirs[0]!)).toBe(false)
  })

  test("under bun test (which has no exit event), the preload removes them after the last test, also a failed one", async () => {
    const dir = tempDir("vstui-temp-test-run-")
    const file = join(dir, "made.test.ts")
    writeFileSync(
      file,
      `import { expect, test } from "bun:test"
import { tempDir } from ${JSON.stringify(join(import.meta.dir, "temp.ts"))}
test("makes folders", () => {
  console.log("DIR " + tempDir("vstui-temp-test-"))
  console.log("DIR " + process.env.HOME)
  expect(1).toBe(2)
})`,
    )
    const proc = Bun.spawn([process.execPath, "test", "--preload", join(import.meta.dir, "preload.ts"), file], { cwd: dir, stdout: "pipe", stderr: "pipe" })
    const out = (await new Response(proc.stdout).text()) + (await new Response(proc.stderr).text())
    expect(await proc.exited).toBe(1)
    const dirs = out.split("\n").flatMap((line) => (line.startsWith("DIR ") ? [line.slice(4)] : []))
    expect(dirs).toHaveLength(2)
    for (const made of dirs) expect(existsSync(made)).toBe(false)
  })

  test("a folder already removed is no error", async () => {
    const dirs = await run(`import { rmSync } from "node:fs"
const a = tempDir("vstui-temp-test-")
const b = tempDir("vstui-temp-test-")
rmSync(a, { recursive: true })
console.log(a); console.log(b)`)
    expect(dirs).toHaveLength(2)
    for (const dir of dirs) expect(existsSync(dir)).toBe(false)
  })
})
