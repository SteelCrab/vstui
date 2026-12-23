import { expect, setSystemTime, test } from "bun:test"
import { existsSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { AppUpdates, releaseLabels, type AppRelease } from "../src/app-updates"
import type { UpdateResult } from "../src/update"
import { tempDir } from "./temp"

test("automatic checks are quiet and remembered across launches for a day", async () => {
  const folder = tempDir("vstui-check-")
  const notices: string[] = []
  let checks = 0
  const open = () => new AppUpdates(async () => {
    checks++
    return { kind: "current" }
  }, folder, message => notices.push(message))
  const app = open()
  app.setAutomatic(true)
  app.setAutomatic(true)
  await Bun.sleep(0)
  await app.stop()
  expect(checks).toBe(1)
  expect(notices).toEqual([])
  const reopened = open()
  reopened.setAutomatic(true)
  await reopened.stop()
  expect(checks).toBe(1)
  const marker = join(folder, "update-check.json")
  utimesSync(marker, new Date(0), new Date(0))
  const later = open()
  later.setAutomatic(true)
  await later.stop()
  expect(checks).toBe(2)
})

test("a successful check in the same millisecond is still recent", async () => {
  const folder = tempDir("vstui-same-ms-")
  const marker = join(folder, "update-check.json")
  const now = 1700000000000
  writeFileSync(marker, JSON.stringify({ checkedAt: now }))
  const seconds = (now + 0.5) / 1000
  utimesSync(marker, seconds, seconds)
  let checks = 0
  const app = new AppUpdates(async () => {
    checks++
    return { kind: "current" }
  }, folder, () => {})
  try {
    setSystemTime(new Date(now))
    app.setAutomatic(true)
  } finally {
    setSystemTime()
    await app.stop()
  }
  expect(checks).toBe(0)
})

test("a new release stays on the indicator from its download until a restart", async () => {
  const seen: (AppRelease | undefined)[] = []
  const download = Promise.withResolvers<void>()
  const app: AppUpdates = new AppUpdates(async (_, found) => {
    found?.("1.2.3")
    await download.promise
    return { kind: "updated", version: "1.2.3" }
  }, tempDir("vstui-release-"), () => {}, () => seen.push(app.release))
  expect(app.release).toBeUndefined()
  app.setAutomatic(true)
  expect(app.release).toEqual({ version: "1.2.3", state: "installing" })
  download.resolve()
  await Bun.sleep(0)
  app.setAutomatic(false)
  app.runNow()
  await app.stop()
  expect(seen).toEqual([{ version: "1.2.3", state: "installing" }, { version: "1.2.3", state: "installed" }])
  expect(app.release).toEqual({ version: "1.2.3", state: "installed" })
})

test("a release that was not installed waits for the user, and one that is gone leaves the indicator", async () => {
  const results: (() => Promise<UpdateResult>)[] = [
    () => Promise.reject(new Error("read-only folder")),
    () => new Promise(() => {}),
    async () => ({ kind: "current" }),
  ]
  const errors: string[] = []
  const app = new AppUpdates((signal, found) => {
    const result = results.shift()!
    if (results.length) found?.("1.2.3")
    const aborted = new Promise<UpdateResult>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))
    return Promise.race([result(), aborted])
  }, tempDir("vstui-waiting-"), (message, error) => { if (error) errors.push(message) })
  app.setAutomatic(true)
  await Bun.sleep(0)
  const waiting = { version: "1.2.3", state: "available" } as const
  expect(app.release).toEqual(waiting)
  // An automatic check fails silently: the indicator is enough.
  expect(errors).toEqual([])
  app.setAutomatic(false)
  app.setAutomatic(true)
  expect(app.release).toEqual({ version: "1.2.3", state: "installing" })
  app.setAutomatic(false)
  await Bun.sleep(0)
  expect(app.release).toEqual(waiting)
  app.runNow()
  await Bun.sleep(0)
  expect(app.release).toBeUndefined()
  await app.stop()
})

test("the indicator says what to do and has a shorter text for a narrow window", () => {
  const labels = (state: AppRelease["state"]) => releaseLabels({ version: "1.2.3", state })
  expect(labels("available")).toEqual(["↑ vstui 1.2.3 · Update Now", "↑ vstui 1.2.3"])
  expect(labels("installing")).toEqual(["↓ vstui 1.2.3…"])
  expect(labels("installed")).toEqual(["↻ vstui 1.2.3 · Restart", "↻ vstui 1.2.3"])
})

test("turning updates off cancels an automatic check but still allows a manual update", async () => {
  const folder = tempDir("vstui-off-")
  const notices: string[] = []
  const signals: AbortSignal[] = []
  const app = new AppUpdates(async signal => {
    signals.push(signal)
    if (signals.length === 1) return new Promise<UpdateResult>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true })
    })
    return { kind: "updated", version: "1.2.3" }
  }, folder, message => notices.push(message))
  app.setAutomatic(false)
  expect(signals).toHaveLength(0)
  app.setAutomatic(true)
  app.setAutomatic(false)
  expect(signals[0]?.aborted).toBe(true)
  expect(existsSync(join(folder, "update-check.json"))).toBe(false)
  app.runNow()
  await Bun.sleep(0)
  expect(signals).toHaveLength(2)
  expect(notices.at(-1)).toBe("Installed vstui 1.2.3. Restart vstui to use it.")
  app.setAutomatic(true)
  app.runNow()
  expect(signals).toHaveLength(2)
  await app.stop()
})

test("a manual request joins an in-flight check and reports a download error once", async () => {
  let calls = 0
  const errors: string[] = []
  const folder = tempDir("vstui-fail-")
  const app = new AppUpdates(async () => {
    calls++
    throw new Error("offline")
  }, folder, (message, error) => { if (error) errors.push(message) })
  app.setAutomatic(true)
  app.runNow()
  app.setAutomatic(false)
  await Bun.sleep(0)
  expect(calls).toBe(1)
  expect(errors).toEqual(["Could not update vstui: offline"])
  expect(existsSync(join(folder, "update-check.json"))).toBe(false)
  await app.stop()
})
