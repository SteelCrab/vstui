import type { AgentsSendParams } from "@vstui/protocol"
import { expect, test } from "bun:test"
import { AgentTeam, teamPlan } from "../src/agent-team"
import { Chat } from "../src/agent-workspace"
import type { RpcClient } from "../src/rpc"
import { defaults } from "../src/chat-appearance"

test("the workspace omits redundant provider headers by default", () => {
  const chat = new Chat(1, "claude")
  chat.provider = "Claude Code"
  chat.begin(1, "hello", null, 0)
  chat.apply(1, { type: "text", text: "answer" })
  expect(chat.lines(48, 0, true, { ...defaults, workspace: true }).map(l => l.text)).not.toContain("Claude Code")
})

test("a goal gets two roles and manual assignments respect the four worker limit", () => {
  expect(teamPlan("/orchestrate investigate a bug")?.tasks).toHaveLength(2)
  expect(teamPlan("/parallel a | b | c | d")?.tasks).toEqual(["a", "b", "c", "d"])
  expect(() => teamPlan("/parallel a | b | c | d | e")).toThrow()
  expect(() => teamPlan("/orchestrate")).toThrow()
  expect(teamPlan("/orchestrated example")).toBeUndefined()
})

function setup(fail = false) {
  const chat = new Chat(1, "codex")
  chat.input.set("draft")
  const calls: AgentsSendParams[] = []
  let stops = 0
  const rpc = { call: async (method: string, params: AgentsSendParams) => {
    if (method === "agents/stop") return stops++
    const turn = calls.push(params)
    if (fail && turn === 2) throw new Error("unable to start")
    return { turn, context: null }
  } } as Pick<RpcClient, "call">
  const team = new AgentTeam(rpc, chat, teamPlan("/orchestrate a | b")!, { model: "test", approval: "full", confirmed: true })
  const finish = (turn: number, ok = true) => team.event({ turn, event: { type: "done", ok, stopped: false } })
  return { team, chat, calls, stops: () => stops, finish }
}

test("only worker text goes into synthesis while screenshots stay visible in the live chat", async () => {
  const { team, chat, calls, finish } = setup()
  await team.start("request")
  const data = Buffer.from("image bytes").toString("base64")
  await team.event({ turn: 2, event: { type: "image", data, mimeType: "image/png" } })
  await team.event({ turn: 2, event: { type: "text", text: '::browser-complete{title="Viewed page"}' } })
  await finish(2)
  await team.event({ turn: 1, event: { type: "text", text: "no issues" } })
  await finish(1)
  expect(chat.entries.filter(entry => entry.kind === "image")).toHaveLength(1)
  expect(calls[2]?.prompt).toContain("Viewed page")
  expect(calls[2]?.prompt).not.toContain("::browser-complete")
  expect(calls[2]?.prompt).not.toContain(data)
})

test("a worker can be inspected in the parent without inserting private reports into the conversation", async () => {
  const { team, chat, finish } = setup()
  await team.start("/orchestrate a | b")
  const group = chat.latestGroup!
  expect(group.jobs.map(job => job.title)).toEqual(["a", "b"])
  expect(chat.sidebarTitle()).toBe("a | b")
  await team.event({ turn: 2, event: { type: "text", text: "second report" } })
  await finish(2)
  expect(group.title).toContain("1/2")
  chat.showWorkers(group, group.jobs[1])
  const lines = () => chat.lines(60, 0, true, { ...defaults, workspace: true })
  expect(lines().some(line => line.text === "second report")).toBe(true)
  await team.event({ turn: 1, event: { type: "text", text: "first report" } })
  await finish(1)
  expect(group.title).toContain("2/2")
  expect(chat.entries.some(entry => entry.kind === "agent")).toBe(false)
  chat.showWorkers(group)
  expect(lines().some(line => line.text === "second report")).toBe(false)
  chat.clear()
  expect(chat.latestGroup).toBeUndefined()
})

test("native subagent updates stay with their parent turn and never leak identifiers into its replies", () => {
  const chat = new Chat(1, "codex")
  chat.begin(5, "Investigate", null, 0)
  const spawn = { type: "subagent", id: "secret-id", label: "Inspect tabs", status: "running" } as const
  chat.apply(4, spawn)
  expect(chat.latestGroup).toBeUndefined()
  chat.apply(5, spawn)
  chat.apply(5, { ...spawn, id: "b", label: "" })
  chat.apply(5, { ...spawn, label: "", status: "completed" })
  chat.apply(5, { ...spawn, label: "", status: "completed" })
  const group = chat.latestGroup!
  expect(group.jobs.map(j => [j.title, j.state])).toEqual([["Inspect tabs", "completed"], ["Worker 2", "running"]])
  chat.showWorkers(group)
  expect(chat.lines(100, 0).map(l => l.text).join("\n")).not.toContain("secret-id")
  chat.apply(5, { type: "done", ok: false, stopped: true })
  expect(group.jobs.map(j => j.state)).toEqual(["completed", "stopped"])
  chat.begin(6, "Follow up", null, 0)
  chat.apply(6, spawn)
  expect(chat.latestGroup).not.toBe(group)
  expect(chat.latestGroup?.jobs).toHaveLength(1)
  chat.apply(6, { type: "done", ok: true, stopped: false })
  expect(chat.latestGroup?.jobs[0]?.state).toBe("unknown")
  expect(chat.entries.filter(entry => entry.kind === "note" && entry.group)).toHaveLength(2)
})

test("read-only workers never start their own Ultracode workflows", async () => {
  const chat = new Chat(1, "claude")
  const calls: AgentsSendParams[] = []
  const rpc = { call: async (_method: string, params: AgentsSendParams) => ({ turn: calls.push(params) }) } as unknown as RpcClient
  await new AgentTeam(rpc, chat, teamPlan("/parallel a | b")!, { model: "opus", effort: "ultracode" }).start("request")
  expect(calls.map(call => call.options?.effort)).toEqual(["xhigh", "xhigh"])
})

test("partial launch failure cancels siblings and preserves the draft", async () => {
  const { team, chat, stops } = setup(true)
  await expect(team.start("request")).rejects.toThrow("unable to start")
  expect(stops()).toBe(1)
  expect(chat.input.text).toBe("draft")
  expect(chat.running).toBeNull()
})

for (const cancel of [true, false]) {
  test(cancel ? "stop suppresses synthesis even if the last completion races" : "failed work never starts an editing turn", async () => {
    const { team, calls, finish, chat } = setup()
    await team.start("request")
    expect(calls[0]?.options).toMatchObject({ worker: true, model: "test" })
    expect(calls[0]?.options?.approval).toBeUndefined()
    await team.event({ turn: 2, event: { type: "text", text: "other report" } })
    expect(await finish(2)).toBe(false)
    expect(await finish(2)).toBe(false)
    await team.event({ turn: 1, event: { type: "text", text: "report" } })
    if (cancel) team.cancel()
    expect(await finish(1, cancel)).toBe(true)
    expect(calls).toHaveLength(2)
    expect(chat.running).toBeNull()
    expect(chat.entries).toContainEqual({ kind: "agent", text: "### Worker 2\n\nother report" })
  })
}
