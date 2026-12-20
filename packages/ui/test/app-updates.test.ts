import { expect, setSystemTime, test } from "bun:test"
import { existsSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { AppUpdates } from "../src/app-updates"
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
