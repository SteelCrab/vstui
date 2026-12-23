import { expect, test } from "bun:test"
import type { AgentModel, AgentModels, AgentModelsParams } from "@vstui/protocol"
import type { BuiltinProvider } from "../src/agent-providers"
import { providerCatalog, ProviderModels } from "../src/provider-models"

const model = (id: string, more: Partial<AgentModel> = {}): AgentModel => ({ id, fast: false, ...more })
const reply = (...models: AgentModel[]): AgentModels => ({ version: "1.2.3", models })
const labels = (provider: BuiltinProvider, ...models: AgentModel[]) =>
  providerCatalog(provider, reply(...models)).models?.map(row => [row.label, row.id])

test("a Claude row names the model that its alias stands for now", () => {
  expect(labels("claude",
    model("", { resolved: "claude-opus-5-6" }),
    model("opus", { resolved: "claude-opus-5-6" }),
    model("opus[1m]", { resolved: "claude-opus-5-6[1m]" }),
    model("sonnet[1m]", { resolved: "claude-sonnet-5-6" }),
    model("haiku", { resolved: "claude-haiku-4-5-20251001" }),
    model("opusplan", { resolved: "claude-opus-5-6" }),
    model("future", { resolved: "claude-new-9-1" }),
    model("claude-fable-5-2"),
    model("my-gateway:sonnet-v1"),
  )).toEqual([
    ["Default · Opus 5.6", ""],
    ["Claude Opus 5.6", "opus"],
    ["Claude Opus 5.6 [1m]", "opus[1m]"],
    ["Claude Sonnet 5.6 [1m]", "sonnet[1m]"],
    ["Claude Haiku 4.5", "haiku"],
    ["opusplan · Opus 5.6", "opusplan"],
    ["future · New 9.1", "future"],
    ["Claude Fable 5.2", "claude-fable-5-2"],
    ["my-gateway:sonnet-v1", "my-gateway:sonnet-v1"],
  ])
  expect(labels("claude", model(""))).toEqual([["Default", ""]])
})

test("an alias and a full ID of one model share a row", () => {
  const alias = model("opus", { resolved: "claude-opus-5-6" })
  const full = model("claude-opus-5-6")
  expect(labels("claude", full, alias)).toEqual([["Claude Opus 5.6", "opus"]])
  expect(labels("claude", alias, full)).toEqual([["Claude Opus 5.6", "opus"]])
})

test("Claude rows fill in only the options that the CLI leaves out", () => {
  const { models } = providerCatalog("claude", reply(
    model("opus", { resolved: "claude-opus-5-6", efforts: ["max", "low"], defaultEffort: "low", fast: true }),
    model("sonnet", { resolved: "claude-sonnet-4-6" }),
    model("haiku", { resolved: "claude-haiku-5-5", efforts: [] }),
    // The CLI never lists Ultracode. It needs xhigh.
    model("claude-fable-5-2", { efforts: ["xhigh", "high"] }),
    model("claude-sonnet-5-5"),
  ))
  expect(models?.map(({ efforts, defaultEffort, fast }) => ({ efforts, defaultEffort, fast }))).toEqual([
    { efforts: ["low", "max"], defaultEffort: "low", fast: true },
    { efforts: ["low", "medium", "high", "max"], defaultEffort: "high", fast: false },
    { efforts: [], defaultEffort: undefined, fast: false },
    { efforts: ["high", "xhigh", "ultracode"], defaultEffort: undefined, fast: false },
    { efforts: ["low", "medium", "high", "xhigh", "max", "ultracode"], defaultEffort: "medium", fast: false },
  ])
})

test("the other providers keep the names and options of their CLIs", () => {
  const astra = model("gpt-6.3-astra", { efforts: ["high", "persistent", "medium"], defaultEffort: "medium", fast: true, contextWindow: 272000 })
  expect(providerCatalog("codex", reply(astra))).toEqual({
    version: "1.2.3",
    models: [{ ...astra, label: "gpt-6.3-astra", efforts: ["medium", "high", "persistent"] }],
  })
  expect(labels("antigravity", model("gemini-next-high", { name: "Gemini Next (High)" }), model("gemini-next-low")))
    .toEqual([["Gemini Next (High)", "gemini-next-high"], ["gemini-next-low", "gemini-next-low"]])
  expect(labels("opencode", model("zen/big-pickle#high", { name: "unused" }))).toEqual([["zen/big-pickle#high", "zen/big-pickle#high"]])
})

test("an SSH host cannot inject flags, terminal escapes or unknown options", () => {
  const rows: unknown[] = [
    null, 7, "text", {}, { id: 5 }, { id: "--config", efforts: [], fast: false }, { id: "x\u001b[2J" },
    { id: "host", resolved: "--flag", efforts: ["ultra", "medium", "new", "ultracode", null], defaultEffort: "low", fast: "yes", contextWindow: -5 },
    { id: "size", efforts: "high", contextWindow: "1234" },
  ]
  expect(providerCatalog("codex", { version: "1.2.3\u001b[2J", models: rows as AgentModel[] })).toEqual({
    version: undefined,
    models: [
      { id: "host", label: "host", efforts: ["medium", "ultra"], fast: false },
      { id: "size", label: "size", efforts: [], fast: false },
    ],
  })
  expect(labels("antigravity", model("gemini", { name: "\u001b[2J" }))).toEqual([["gemini", "gemini"]])
  expect(labels("opencode", model("no-provider"), model("../x"))).toBeUndefined()
})

test("a CLI without a list and a server of an older release say so", () => {
  const error = "The CLI did not return a model list."
  expect(providerCatalog("codex", reply())).toEqual({ version: "1.2.3", error })
  for (const old of [{ codex: [model("cached")] }, null]) {
    expect(providerCatalog("codex", old as unknown as AgentModels)).toEqual({ version: undefined, error })
  }
})

/** A server whose answers the test gives one by one. */
function server() {
  const asked: AgentModelsParams[] = []
  const answers: PromiseWithResolvers<AgentModels>[] = []
  const models = new ProviderModels(params => {
    const answer = Promise.withResolvers<AgentModels>()
    asked.push(params)
    answers.push(answer)
    return answer.promise
  })
  return { asked, answers, models }
}

test("a CLI that still runs is not asked twice, and a failure keeps the last list", async () => {
  const { asked, answers, models } = server()
  const known = () => models.known("codex")?.models?.map(row => row.id)
  const first = models.read("codex")
  expect(models.read("codex")).toBe(first)
  expect(asked).toEqual([{ provider: "codex" }])
  expect(known()).toBeUndefined()
  answers[0]!.resolve(reply(model("one")))
  expect((await first).models?.[0]?.id).toBe("one")
  expect(known()).toEqual(["one"])
  const second = models.read("codex")
  expect(asked).toHaveLength(2)
  answers[1]!.reject(new Error("codex was not found"))
  expect(await second).toEqual({ error: "codex was not found" })
  expect(known()).toEqual(["one"])
  const third = models.read("codex")
  answers[2]!.resolve(reply())
  expect((await third).models).toBeUndefined()
  expect(known()).toEqual(["one"])
  const fourth = models.read("codex")
  answers[3]!.resolve(reply(model("two")))
  await fourth
  expect(known()).toEqual(["two"])
})

test("each account has its own list, and a late answer of a replaced program is not kept", async () => {
  const { asked, answers, models } = server()
  const old = models.read("claude")
  const second = models.read("claude", "second")
  expect(asked).toEqual([{ provider: "claude" }, { provider: "claude", accountId: "second" }])
  answers[1]!.resolve(reply(model("sonnet")))
  await second
  expect(models.known("claude")).toBeUndefined()
  expect(models.known("claude", "second")?.models?.[0]?.id).toBe("sonnet")
  models.forget("claude")
  expect(models.known("claude", "second")).toBeUndefined()
  const fresh = models.read("claude")
  expect(asked).toHaveLength(3)
  answers[0]!.resolve(reply(model("opus")))
  await old
  expect(models.known("claude")).toBeUndefined()
  answers[2]!.resolve(reply(model("haiku")))
  await fresh
  models.forget("codex")
  expect(models.known("claude")?.models?.[0]?.id).toBe("haiku")
})
