import type { AgentEffort, AgentOptions } from "@vstui/protocol"
import { expect, test } from "bun:test"
import type { MenuHost } from "../src/menu-host"
import { agentEfforts, approvalMenu, claudeModel, claudeName, confirmAgentOptions, customModel, effortLabel, savedAgentOptions } from "../src/model-options"
import type { PickerItem } from "../src/picker"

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

test("every effort level has a label of its own", () => {
  expect(agentEfforts.map(level => effortLabel(level))).toEqual(["Low", "Medium", "High", "Very High", "Maximum", "Ultra", "Persistent"])
  expect(effortLabel()).toBe("Default")
})

test("only Claude takes the ID of a model with a context window of 1M tokens", async () => {
  const menu = new Menu()
  for (const [provider, id] of [
    ["codex", "gpt-6.3-astra[1m]"], ["claude", "[1m]"], ["claude", "opus[1m][1m]"], ["claude", "opus[2m]"], ["claude", "a".repeat(125) + "[1m]"],
  ] as const) {
    customModel(menu, model => menu.change({ model }), provider)
    await menu.type(id)
    expect(menu.title).toBe("Invalid model ID.")
    expect(savedAgentOptions(provider, { model: id })).toEqual({})
  }
  expect(menu.updates).toEqual([])
  await menu.type("opus[1m]")
  expect(menu.updates).toEqual([{ model: "opus[1m]" }])
  const saved: AgentOptions = { model: "opus[1m]", effort: "max", speed: "fast" }
  expect(savedAgentOptions("claude", saved)).toEqual(saved)
})

test("model IDs cannot be flags", async () => {
  const menu = new Menu()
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

test("a saved Claude model keeps only the controls it supports", () => {
  const efforts: AgentEffort[] = ["low", "medium", "high", "xhigh", "max", "ultracode"]
  for (const id of ["opus", "opus[1m]", "fable", "claude-opus-5-5", "claude-fable-5-2"]) {
    expect(claudeModel(id)).toMatchObject({ id, efforts, defaultEffort: "medium", fast: true })
  }
  for (const id of ["sonnet", "haiku", "claude-opus-5-6", "claude-sonnet-5-6", "claude-sonnet-5-5", "claude-haiku-5-5"]) {
    expect(claudeModel(id)).toMatchObject({ id, efforts, defaultEffort: "medium", fast: false })
  }
  expect(claudeModel("claude-opus-5")).toMatchObject({ defaultEffort: "high", fast: true })
  expect(claudeModel("claude-opus-4-8")).toMatchObject({ defaultEffort: "high", fast: false })
  expect(claudeModel("claude-opus-4-7").defaultEffort).toBe("xhigh")
  expect(claudeModel("claude-sonnet-4-6")).toMatchObject({ efforts: ["low", "medium", "high", "max"], fast: false })
  expect(claudeModel("unknown")).toMatchObject({ label: "unknown", efforts: [], fast: false })
  expect(claudeModel("opus").label).toBe("Claude Opus")
  expect(claudeModel("claude-opus-5-6[1m]").label).toBe("Claude Opus 5.6 [1m]")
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
  expect(claudeName("claude-haiku-4-5-20251001")).toBe("Haiku 4.5")
  expect(claudeName("claude-sonnet-4-20250514[1m]")).toBe("Sonnet 4 [1m]")
  expect(claudeName("my-model-20250101")).toBe("my-model-20250101")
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
