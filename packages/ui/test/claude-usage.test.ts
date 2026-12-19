import { expect, test } from "bun:test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ClaudeUsage, claudeWindows, readClaudeUsage } from "../src/claude-usage"
import { ProviderAccounts } from "../src/provider-accounts"
import { tempDir } from "./temp"

const report = {
  limits: [
    { kind: "session", group: "session", percent: 8, resets_at: "2100-01-01T00:00:00Z", scope: null },
    { kind: "weekly_all", group: "weekly", percent: 67, resets_at: "2100-01-02T00:00:00Z", scope: { model: null } },
    { kind: "weekly_scoped", group: "weekly", percent: 12, resets_at: null, scope: { model: { display_name: "Fable" } } },
  ],
}

test("Claude queries only the requested profile using an SDK control message, without a prompt", async () => {
  const dir = tempDir("vstui-quota-")
  const accounts = new ProviderAccounts(join(dir, "settings.json"))
  const profile = accounts.add("claude", "offline")
  const home = accounts.directory(profile.id)
  const cli = join(dir, "fixture claude")
  const log = join(dir, "called")
  const response = { type: "control_response", response: {
    subtype: "success", request_id: "quota", response: { rate_limits: report, session: { private: "not quota" } },
  } }
  writeFileSync(cli, [
    "#!/bin/sh", "set -eu", '[ "$HOME" = "$PWD" ]', '[ "$CLAUDE_CONFIG_DIR" = "' + home + '" ]',
    'case "$*" in *"--input-format stream-json --output-format stream-json"*"--strict-mcp-config"*"--no-session-persistence"*) ;; *) exit 1 ;; esac',
    "IFS= read -r line", 'echo "$line" > "' + log + '"',
    "echo '" + JSON.stringify({ type: "control_response", response: { request_id: "other", subtype: "error" } }) + "'",
    "echo '" + JSON.stringify(response) + "'",
  ].join("\n"), { mode: 0o700 })
  expect(await readClaudeUsage(cli, join(dir, "wrong"))).toEqual([])
  expect(await readClaudeUsage("./fixture claude", home)).toEqual([])
  expect(existsSync(log)).toBeFalse()
  expect(await readClaudeUsage(cli, home)).toEqual([
    { window: "5h", percent: 8, resetsAt: 4102444800 },
    { window: "weekly", percent: 67, resetsAt: 4102531200 },
    { window: "Fable · 7d", percent: 12 },
  ])
  expect(JSON.parse(readFileSync(log, "utf8"))).toEqual({
    type: "control_request", request_id: "quota", request: { subtype: "get_usage", skip_behaviors: true },
  })
  writeFileSync(cli, "#!/bin/sh\nread request\necho 'unrelated text'\n", { mode: 0o700 })
  expect(await readClaudeUsage(cli, home)).toEqual([])
})

test("status-line values are percentages, not fractions, and invalid or expired limits stay unknown", () => {
  expect(claudeWindows({
    seven_day: { used_percentage: 87, resets_at: 4102444800 }, five_hour: { used_percentage: 0 },
    seven_day_fable: { utilization: 47.3, resets_at: "2100-01-01T00:00:00Z" },
  })).toEqual([
    { window: "weekly", percent: 87, resetsAt: 4102444800 }, { window: "5h", percent: 0 },
    { window: "Fable · 7d", percent: 47.3, resetsAt: 4102444800 },
  ])
  expect(claudeWindows(null)).toEqual([])
  expect(claudeWindows({ limits: [
    { kind: "weekly_scoped", group: "weekly", percent: 90 },
    { kind: "weekly_all", percent: 101 },
    { kind: "session", percent: 70, resets_at: "bad" },
    { kind: "session", percent: 70, resets_at: 1 },
    { kind: "session", percent: -1 },
    { kind: "session", percent: null },
  ] })).toEqual([])
})

test("Claude quota merges preserve local data, window priority, newer messages and account isolation", () => {
  const cache = new ClaudeUsage()
  const snapshot = { items: [{ name: "Codex", percent: 5 }, { name: "Claude", percent: 31 }], updatedAt: 0 }
  cache.update("a", claudeWindows(report), Date.now() - 2000)
  cache.observe("a", { type: "quota", window: "weekly", basisPoints: 6900, resetsAt: 4102444800 })
  cache.update("a", claudeWindows(report), Date.now() - 1000)
  cache.observe("b", { type: "quota", window: "5h", basisPoints: 700, resetsAt: null })
  cache.observe("c", { type: "quota", window: "5h", basisPoints: 1234, resetsAt: 1 })
  cache.observe("d", { type: "quota", window: "5h", basisPoints: 10100, resetsAt: null })
  const rows = cache.merge(snapshot)
  expect(rows.slice(0, 2)).toEqual(snapshot.items)
  expect(rows.filter(row => row.accountId === "a").map(row => row.percent)).toEqual([69, 8, 12])
  expect(rows.filter(row => row.accountId === "b").map(row => row.percent)).toEqual([7])
  expect(rows).toHaveLength(6)
  expect(snapshot.items).toHaveLength(2)
  expect(cache.expiresAt).toBeGreaterThan(Date.now())
})
