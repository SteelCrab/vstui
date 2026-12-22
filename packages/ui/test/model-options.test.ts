import { writeFileSync } from "node:fs"
import { join } from "node:path"
import type { AgentEffort, AgentOptions } from "@vstui/protocol"
import { expect, test } from "bun:test"
import type { MenuHost } from "../src/menu-host"
import { approvalMenu, claudeModel, claudeName, confirmAgentOptions, customModel, effortLabel, modelChoices, savedAgentOptions } from "../src/model-options"
import type { PickerItem } from "../src/picker"
import { tempDir } from "./temp"

class Menu implements MenuHost {
  title = ""
  items: PickerItem[] = []
  updates: AgentOptions[] = []
  sends: AgentOptions[] = []
  accept!: (i: number) => Promise<void>
  type!: (value: string) => Promise<void>
  pick(title: string, items: PickerItem[], accept: (i: number) => Promise<void>) {
    this.title = title
    this.items = items
    this.accept = accept
  }
  input(title: string, type: (value: string) => Promise<void>) {
    this.title = title
    this.type = type
  }
  get labels() { return this.items.map(item => item.label) }
  async click(label: string) {
    const row = this.items.find(item => item.label === label)
    if (!row) throw new Error("Missing item " + label)
    await this.accept(Number(row.id))
  }
  change = (next: AgentOptions) => { this.updates.push(next) }
  send = async (next: AgentOptions) => { this.sends.push(next) }
}

test("Codex advertises only the selected local profile's visible models and their available options", () => {
  const home = tempDir("vstui-models-")
  writeFileSync(join(home, "models_cache.json"), JSON.stringify({ models: [
    { slug: "visible", visibility: "list", supported_reasoning_levels: [{ effort: "medium" }, { effort: "future" }], service_tiers: [{ id: "fast" }] },
    { slug: "limited", visibility: "list", supported_reasoning_levels: [] },
    { slug: "hidden", visibility: "hide" }, { slug: "--config", visibility: "list" },
  ] }))
  const choices = modelChoices("codex", home)
  expect(choices.map(model => model.label)).toEqual(["visible", "limited"])
  expect(choices[0]).toEqual({ id: "visible", label: "visible", efforts: ["medium"], fast: true })
  expect(choices[1]).toEqual({ id: "limited", label: "limited", efforts: [], fast: false })
  expect(effortLabel(choices[0]!.efforts[0])).toBe("Medium")
})

test("Codex profiles vary in their default, effort ceiling and Fast metadata", () => {
  const home = tempDir("vstui-models-")
  const levels: AgentEffort[] = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]
  writeFileSync(join(home, "models_cache.json"), JSON.stringify({ models: [
    { slug: "gpt-6.3-astra", visibility: "list", default_reasoning_level: "medium",
      supported_reasoning_levels: levels.map(effort => ({ effort })), service_tiers: [{ id: "priority" }] },
    { slug: "gpt-6.2-sol", visibility: "list", default_reasoning_level: "low",
      supported_reasoning_levels: levels.slice(0, 6), additional_speed_tiers: ["fast"] },
    { slug: "gpt-6-luna", visibility: "list", default_reasoning_level: "medium",
      supported_reasoning_levels: levels.slice(0, 5), service_tiers: ["priority"] },
  ] }))
  const [astra, sol, luna] = modelChoices("codex", home)
  expect(astra).toMatchObject({ efforts: levels, defaultEffort: "medium", fast: true })
  expect(sol).toMatchObject({ efforts: levels.slice(0, 6), defaultEffort: "low", fast: true })
  expect(luna).toMatchObject({ efforts: levels.slice(0, 5), defaultEffort: "medium", fast: true })
  expect(effortLabel("ultra")).toBe("Ultra")
  expect(effortLabel("persistent")).toBe("Persistent")
})

test("Codex ignores unadvertised defaults, duplicate entries and unrelated service tiers", () => {
  const home = tempDir("vstui-models-")
  writeFileSync(join(home, "models_cache.json"), JSON.stringify({ models: [
    { slug: "limited", visibility: "list", default_reasoning_level: "ultra",
      supported_reasoning_levels: ["medium", null, "medium", "unknown"], service_tiers: [{ id: "standard", name: "Fast" }] },
  ] }))
  expect(modelChoices("codex", home)).toEqual([{ id: "limited", label: "limited", efforts: ["medium"], fast: false }])
})

test("context limits use only a visible model's positive default window from the profile", () => {
  const home = tempDir("vstui-models-")
  writeFileSync(join(home, "models_cache.json"), JSON.stringify({ models: [
    { slug: "astra", visibility: "list", context_window: 272000, max_context_window: 872000, effective_context_window_percent: 95 },
    { slug: "unknown", visibility: "list", max_context_window: 600000 },
    { slug: "broken", visibility: "list", context_window: -1 },
    { slug: "string", visibility: "list", context_window: "1234" },
    { slug: "hidden", visibility: "hide", context_window: 8000 },
  ] }))
  expect(modelChoices("codex", home).map(model => model.contextWindow)).toEqual([272000, undefined, undefined, undefined])
})

test("SSH choices cannot inject CLI flags or unsupported options", () => {
  const models = modelChoices("codex", { codex: [
    { id: "--config", efforts: [], fast: false },
    { id: "host", efforts: ["ultra", "medium"], defaultEffort: "low", fast: true, contextWindow: -5 },
  ] })
  expect(models).toEqual([{ id: "host", label: "host", efforts: ["medium", "ultra"], fast: true }])
})

test("a remote machine never inherits the local model cache and model IDs cannot be flags", async () => {
  const menu = new Menu()
  expect(modelChoices("codex", null)).toEqual([])
  customModel(menu, model => menu.change({ model }))
  await menu.type("--dangerously-bypass-approvals-and-sandbox")
  expect(menu.title).toBe("Invalid model ID.")
  expect(menu.updates).toHaveLength(0)
  await menu.type("custom-123")
  expect(menu.updates).toEqual([{ model: "custom-123" }])
})

test("Antigravity and OpenCode only accept their CLI's model IDs and never inherit agent permissions", async () => {
  for (const [provider, model, invalid] of [
    ["antigravity", "Gemini 3.1 Pro (High)", ["--help", "google/gemini", "model\nname", "model; exit"]],
    ["opencode", "provider/org/model-v2#high", ["--help", "model", "/model", "x//model", "x/..", "x/y#", "x/y#a#b", "x/y#z/a"]],
  ] as const) {
    const menu = new Menu()
    customModel(menu, id => menu.change({ model: id }), provider)
    for (const id of [...invalid, "x/" + "a".repeat(127)]) {
      await menu.type(id)
      expect(menu.title).toBe("Invalid model ID.")
      expect(savedAgentOptions(provider, { model: id })).toEqual({})
    }
    expect(menu.updates).toEqual([])
    await menu.type(model)
    expect(menu.updates).toEqual([{ model }])
    const options: AgentOptions = { model, approval: "full", confirmed: true, worker: true, speed: "fast", effort: "max" }
    expect(savedAgentOptions(provider, options)).toEqual({ model })
    await confirmAgentOptions(menu, provider, options, menu.send)
    if (provider === "opencode") {
      expect(menu.sends).toEqual([])
      expect(menu.labels).toEqual(["Cancel", "Full Access"])
      expect(menu.items[1]?.detail).toBe("OpenCode")
      await menu.accept(0)
      await menu.accept(1)
      expect(menu.sends).toEqual([])
      await confirmAgentOptions(menu, provider, options, menu.send)
      await Promise.all([menu.accept(1), menu.accept(1)])
      expect(menu.sends).toEqual([{ model, confirmed: true }])
      await confirmAgentOptions(menu, provider, {}, menu.send)
      expect(menu.sends).toHaveLength(1)
      await menu.accept(1)
      expect(menu.sends[1]).toEqual({ confirmed: true })
    } else {
      expect(menu.sends).toEqual([{ model }])
    }
  }
})

test("Claude and custom agents advertise only supported controls", () => {
  const choices = modelChoices("claude")
  expect(choices.map(row => [row.label, row.id])).toEqual([
    ["Claude Opus 5.6", "claude-opus-5-6"], ["Claude Sonnet 5.6", "claude-sonnet-5-6"],
    ["Claude Haiku 5.5", "claude-haiku-5-5"], ["Claude Fable 5.2", "claude-fable-5-2"],
    ["Claude Opus 5.5", "claude-opus-5-5"], ["Claude Sonnet 5.5", "claude-sonnet-5-5"],
    ["Claude Opus · CLI", "opus"], ["Claude Sonnet · CLI", "sonnet"],
    ["Claude Haiku · CLI", "haiku"], ["Claude Fable · CLI", "fable"],
  ])
  expect(choices.filter(row => row.fast).map(row => row.id)).toEqual(["claude-fable-5-2", "claude-opus-5-5", "opus", "fable"])
  for (const row of choices) {
    expect(row.defaultEffort).toBe("medium")
    expect(row.efforts).toEqual(["low", "medium", "high", "xhigh", "max", "ultracode"])
  }
  for (const id of ["claude-opus-5-5", "claude-fable-5-2", "claude-opus-5"]) expect(claudeModel(id).fast).toBe(true)
  expect(claudeModel("claude-opus-4-8")).toMatchObject({ defaultEffort: "high", fast: false })
  expect(claudeModel("claude-opus-4-7").defaultEffort).toBe("xhigh")
  expect(claudeModel("claude-sonnet-4-6")).toMatchObject({ efforts: ["low", "medium", "high", "max"], fast: false })
  expect(claudeModel("unknown")).toMatchObject({ efforts: [], fast: false })
  expect(modelChoices("custom")).toEqual([])
})

test("Ultracode is restored only for Claude models with the xhigh effort", () => {
  const effort = "ultracode"
  expect(effortLabel(effort)).toBe("Ultracode")
  expect(savedAgentOptions("claude", { model: "opus", effort })).toEqual({ model: "opus", effort })
  expect(savedAgentOptions("claude", { effort })).toEqual({ effort })
  expect(savedAgentOptions("claude", { model: "claude-opus-4-6", effort })).toEqual({ model: "claude-opus-4-6" })
  expect(savedAgentOptions("codex", { model: "gpt-test", effort })).toEqual({ model: "gpt-test" })
})

test("Claude version labels never change saved IDs or retain Fast on a 5.6 pin", () => {
  for (const model of ["claude-opus-5-6", "claude-sonnet-5-6"]) {
    expect(savedAgentOptions("claude", { model, effort: "xhigh", speed: "fast" })).toEqual({ model, effort: "xhigh" })
  }
  expect(claudeName("claude-opus-5-6[1m]")).toBe("Opus 5.6 [1m]")
  expect(claudeName("claude-sonnet-5")).toBe("Sonnet 5")
  expect(claudeName("opus[1m]")).toBe("Opus [1m]")
  expect(savedAgentOptions("claude", { model: "claude-new-9-1", effort: "high", approval: "full" }))
    .toEqual({ model: "claude-new-9-1", effort: "high" })
  expect(claudeName("my-gateway:sonnet-v1")).toBe("my-gateway:sonnet-v1")
})

test("full access needs explicit chat approval and keeps confirmation out of saved options", async () => {
  const menu = new Menu()
  approvalMenu(menu, "claude", { model: "sonnet", confirmed: true }, menu.change, true)
  expect(menu.title).toBe("Full access requires confirmation.")
  expect(menu.labels).toEqual(["Default", "Ask for Approval", "Approve for Me", "Full Access"])
  await menu.click("Full Access")
  expect(menu.title).toBe("Allow full access for this chat?")
  expect(menu.labels).toEqual(["Cancel", "Full Access"])
  await menu.accept(0)
  expect(menu.updates).toHaveLength(0)
  approvalMenu(menu, "claude", { model: "sonnet" }, menu.change)
  await menu.click("Full Access")
  await menu.click("Full Access")
  expect(menu.updates.at(-1)).toEqual({ model: "sonnet", approval: "full" })
  expect(menu.sends).toHaveLength(0)
})

for (const approval of ["ask", "full"] as const) {
  test(approval + " is cancelled by default and only one confirmed turn is sent", async () => {
    const menu = new Menu()
    const send = () => confirmAgentOptions(menu, "codex", { approval, confirmed: true }, menu.send)
    await send()
    expect(menu.labels[0]).toBe("Cancel")
    await menu.accept(0)
    await menu.accept(1)
    expect(menu.sends).toHaveLength(0)
    await send()
    await Promise.all([menu.accept(1), menu.accept(1)])
    expect(menu.sends).toEqual([{ approval, confirmed: true }])
    await send()
    expect(menu.sends).toHaveLength(1)
  })
}

test("defaults and automatic review never forward the confirmation flag", async () => {
  const menu = new Menu()
  approvalMenu(menu, "custom", {}, menu.change)
  expect(menu.items).toHaveLength(0)
  await confirmAgentOptions(menu, "custom", { approval: "full", confirmed: true }, menu.send)
  await confirmAgentOptions(menu, "claude", { approval: "auto", confirmed: true }, menu.send)
  await confirmAgentOptions(menu, "codex", {}, menu.send)
  expect(menu.sends).toEqual([{}, { approval: "auto" }, {}])
})

test("chat approval only confirms explicit full access requests for supported providers", async () => {
  for (const provider of ["codex", "claude"]) {
    const menu = new Menu()
    const current = { approval: "full" } as const
    for (let i = 0; i < 2; i++) await confirmAgentOptions(menu, provider, current, menu.send, false, true)
    expect(menu.items).toHaveLength(0)
    expect(menu.sends).toEqual([{ approval: "full", confirmed: true }, { approval: "full", confirmed: true }])
    expect(current).toEqual({ approval: "full" })
    await confirmAgentOptions(menu, provider, { approval: "ask" }, menu.send, false, true)
    expect(menu.labels).toEqual(["Cancel", "Send"])
    await confirmAgentOptions(menu, "opencode", current, menu.send, false, true)
    expect(menu.title).toBe("Allow unrestricted actions for this turn?")
    expect(menu.sends).toHaveLength(2)
  }
})
