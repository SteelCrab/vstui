import { expect, test } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { antigravityProgram, readAntigravityUsage } from "../src/antigravity-usage"
import { tempDir } from "./temp"

function executable(body: string): string {
  const path = join(tempDir("vstui-agy-"), "fake agy")
  writeFileSync(path, `#!/bin/sh
set -eu
[ "$#" = 2 ] && [ "$1" = usage ] && [ "$2" = --json ] || exit 1
[ "$PWD" = "$HOME" ] || exit 2
[ "$AGY_CLI_DISABLE_AUTO_UPDATE" = true ] || exit 3
${body}
`, { mode: 0o700 })
  return path
}

function fixture(response: string, status = "SUCCESS"): string {
  return executable(`printf '%s' '${JSON.stringify({ status, response })}'`)
}

const future = "2099-12-15T07:45:43Z"
const resetsAt = Date.parse(future) / 1000

test("a configured Antigravity executable never falls back to another installation or a workspace path", () => {
  const path = executable("exit 0")
  expect(antigravityProgram(path)).toBe(path)
  for (const invalid of ["./agy", "../agy", "agy --help", path + "-missing", tempDir("vstui-agy-dir-")]) {
    expect(antigravityProgram(invalid)).toBeUndefined()
  }
})

test("only the requested CLI is launched with the usage flags, returning used quota per group and window", async () => {
  const path = fixture([
    "Gemini Models\t Weekly Limit Remaining\t 42%\t " + future,
    " Gemini Models\t Five Hour Limit Remaining\t 92%\t " + future,
    " Claude and GPT models\t Weekly Limit Remaining\t 50%\t " + future,
  ].join("\n"))
  expect(await readAntigravityUsage(path)).toEqual([
    { name: "Antigravity", percent: 58, window: "Gemini Models · weekly", resetsAt },
    { name: "Antigravity", percent: 8, window: "Gemini Models · 5h", resetsAt },
    { name: "Antigravity", percent: 50, window: "Claude and GPT models · weekly", resetsAt },
  ])
})

test("expired limits are unknown and counts or malformed rows never become percentages", async () => {
  const row = "Gemini Models\tWeekly Limit Remaining\t"
  const path = fixture([
    row + "82%\t2001-01-01T00:00:00Z",
    row + "22\t" + future,
    row + "101%\t" + future,
    row + "80%\tinvalid",
    "Unsafe\u001b[2m\tWeekly Limit Remaining\t80%\t" + future,
    "Claude and GPT models\tFive Hour Limit Remaining\t0%\t" + future,
    "Gemini Models\tFive Hour Limit Remaining\t100%\t" + future,
  ].join("\n"))
  const items = await readAntigravityUsage(path)
  expect(items.map(row => row.percent)).toEqual([null, 100, 0])
  expect(items[0]?.resetsAt).toBe(978307200)
})

test("failed, oversized, untrusted and malformed responses disclose no raw data", async () => {
  const row = "Gemini Models\tWeekly Limit Remaining\t82%\t" + future
  const programs = [
    "./agy", join(tempDir("vstui-no-agy-"), "missing"),
    fixture(row, "ERROR"), fixture(row + "\n" + "x".repeat(65536)),
    executable("echo private-output >&2; exit 1"), executable("echo invalid"),
  ]
  for (const path of programs) expect(await readAntigravityUsage(path)).toEqual([])
})
