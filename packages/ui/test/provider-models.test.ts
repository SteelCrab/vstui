import { expect, test } from "bun:test"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { readProviderCatalog } from "../src/provider-models"
import { ProviderAccounts } from "../src/provider-accounts"
import { tempDir } from "./temp"

test("Claude version fallback uses --version and ignores errors and unexpected output", async () => {
  const dir = tempDir("vstui-claude-version-")
  const cli = join(dir, "fixture claude")
  expect((await readProviderCatalog("claude", "./claude")).version).toBeUndefined()
  expect((await readProviderCatalog("claude", cli)).version).toBeUndefined()
  const run = (reply: string) => {
    writeFileSync(cli, [
      "#!/bin/sh", 'test "$HOME" = "$PWD" || exit 1', 'test "$*" = --version || exit 1',
      'if read -r prompt; then exit 1; fi', reply,
    ].join("\n"), { mode: 0o700 })
    return readProviderCatalog("claude", cli).then(info => info.version)
  }
  expect(await run('echo "2.1.352 (Claude Code)"')).toBe("2.1.352")
  expect(await run("echo 2.1.354")).toBe("2.1.354")
  expect(await run("echo 2.1.354; exit 1")).toBeUndefined()
  expect(await run("echo 2.1.354; echo private")).toBeUndefined()
})

test("Claude refreshes pins, aliases and effort from the active CLI profile on every lookup", async () => {
  const root = tempDir("vstui-catalog-")
  const accounts = new ProviderAccounts(join(root, "settings.json"))
  const directory = accounts.directory(accounts.add("claude", "Test").id)
  const cli = join(root, "fixture claude")
  const log = join(root, "request")
  const install = (version: string, resolved: string) => {
    const reply = { type: "control_response", response: { request_id: "models", subtype: "success", response: {
      claude_code_version: version, account: { email: "private" }, models: [
        { value: "default", resolvedModel: resolved },
        { value: "opus", resolvedModel: resolved, supportedEffortLevels: ["high", "unknown", "low"], defaultEffort: "high" },
        { value: "future", resolvedModel: "claude-new-9-1", supportsEffort: false },
        { value: "claude-fable-5-2", supportsFastMode: true },
        { value: "claude-sonnet-9-1", supportedEffortLevels: ["high", "xhigh"] },
        { value: "--flag", displayName: "unsafe" }, { value: "injected\ntext" }, null,
      ],
    } } }
    writeFileSync(cli, [
      "#!/bin/sh", "set -eu", '[ "$HOME" = "$PWD" ]', '[ "$CLAUDE_CONFIG_DIR" = "' + directory + '" ]',
      '[ "$DISABLE_AUTOUPDATER" = 1 ]', 'case "$*" in *--safe-mode*) ;; *) exit 1 ;; esac',
      'cat > "' + log + '"', "printf '%s\\n' '" + JSON.stringify(reply) + "'",
    ].join("\n"), { mode: 0o700 })
  }
  install("9.1.0", "claude-opus-9-1")
  expect(await readProviderCatalog("claude", cli, root)).toEqual({})
  const first = await readProviderCatalog("claude", cli, directory)
  expect(JSON.parse(readFileSync(log, "utf8"))).toEqual({
    type: "control_request", request_id: "models", request: { subtype: "initialize" },
  })
  expect(first.version).toBe("9.1.0")
  expect(first.models?.map(model => model.id)).toEqual(["", "claude-opus-9-1", "claude-new-9-1", "claude-fable-5-2", "claude-sonnet-9-1", "opus", "future"])
  expect(first.models?.[1]).toEqual({ id: "claude-opus-9-1", label: "Claude Opus 9.1", efforts: ["low", "high"], defaultEffort: "high", fast: false })
  expect(first.models?.[2]?.efforts).toEqual([])
  expect(first.models?.[2]?.label).toBe("Claude New 9.1")
  expect(first.models?.[3]?.fast).toBe(true)
  // The CLI never lists Ultracode. It needs xhigh.
  expect(first.models?.[4]?.efforts).toEqual(["high", "xhigh", "ultracode"])
  expect(first.models?.[5]?.label).toBe("Claude Opus 9.1 · CLI")
  expect(JSON.stringify(first)).not.toContain("private")
  install("9.2.0", "claude-opus-9-2")
  const second = await readProviderCatalog("claude", cli, directory)
  expect(second.version).toBe("9.2.0")
  expect(second.models?.[1]?.id).toBe("claude-opus-9-2")
  expect(second.models?.some(model => model.id === "claude-opus-9-1")).toBe(false)
})

test("Codex reads only listed models and capabilities from the requested profile", async () => {
  const root = tempDir("vstui-catalog-codex-")
  const accounts = new ProviderAccounts(join(root, "settings.json"))
  const directory = accounts.directory(accounts.add("codex", "Test").id)
  const cli = join(root, "codex")
  const models = [
    { slug: "future", visibility: "list", supported_reasoning_levels: ["medium", "max", "unknown"],
      default_reasoning_level: "medium", service_tiers: ["priority"], context_window: 240000, instructions: "private" },
    { slug: "hidden", visibility: "hide" }, { slug: "--flag", visibility: "list" },
  ]
  writeFileSync(cli, [
    "#!/bin/sh", "set -eu", '[ "$CODEX_HOME" = "' + directory + '" ]',
    'if [ "$*" = --version ]; then echo "codex-cli 1.2.3"; exit 0; fi',
    '[ "$*" = "debug models" ]', "echo '" + JSON.stringify({ models }) + "'",
  ].join("\n"), { mode: 0o700 })
  expect(await readProviderCatalog("codex", cli, directory)).toEqual({
    version: "1.2.3", models: [{ id: "future", label: "future", efforts: ["medium", "max"],
      defaultEffort: "medium", fast: true, contextWindow: 240000 }],
  })
})

test("line catalogs use Antigravity slugs and full OpenCode paths without terminal escapes", async () => {
  const cli = join(tempDir("vstui-catalog-lines-"), "provider")
  writeFileSync(cli, [
    "#!/bin/sh", "set -eu", 'case "$*" in',
    '  --version) echo "opencode v2.4.5" ;;',
    '  models) [ "$AGY_CLI_DISABLE_AUTO_UPDATE" = true ]; printf "gemini-next-high\\tGemini Next (High)\\ninvalid\\n--bad\\tBad\\n" ;;',
    '  "models --standalone") printf "new/model\\nnew/model\\nwrong\\n--bad/path\\na/b\\033[2J\\n" ;;',
    '  *) exit 1 ;;', "esac",
  ].join("\n"), { mode: 0o700 })
  expect((await readProviderCatalog("antigravity", cli)).models).toEqual([
    { id: "gemini-next-high", label: "Gemini Next (High)", efforts: [], fast: false },
  ])
  expect(await readProviderCatalog("opencode", cli)).toEqual({
    version: "2.4.5", models: [{ id: "new/model", label: "new/model", efforts: [], fast: false }],
  })
})
