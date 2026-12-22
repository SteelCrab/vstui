import { expect, test } from "bun:test"
import { Chat } from "../src/agent-workspace"
import { parsePullRequest, reportedPullRequest, PullRequestStatus } from "../src/pull-request"

const url = "https://github.com/sample/repo/pull/42"
const pr = { label: "PR #42", url }
const user = { kind: "user", text: url, context: null } as const
const reply = (text: string) => ({ kind: "agent", text } as const)

test("PR detection uses the last turn, canonical GitHub links and a branch fallback", () => {
  expect(reportedPullRequest([reply(url), user, reply("ok")])).toBeUndefined()
  expect(reportedPullRequest([user, reply("Opened [#42](" + url + "/files).")])).toEqual(pr)
  expect(reportedPullRequest([user, reply("```md\n" + url + "\n```")])).toBeUndefined()
  expect(reportedPullRequest([user, reply(url.replace("github.com", "github.com.example.org"))])).toBeUndefined()
  expect(reportedPullRequest([user, { kind: "tool", name: "shell", detail: "gh pr create --fill" }])).toEqual({ label: "PR" })
})

test("PR state, draft, reviews and both check formats are summarized without arbitrary labels", () => {
  const parse = (fields: object) => parsePullRequest(JSON.stringify({ url, state: "OPEN", ...fields }))
  expect(parse({ isDraft: true, statusCheckRollup: [{ status: "QUEUED" }] })?.label).toContain("DRAFT · CI …")
  expect(parse({ reviewDecision: "APPROVED", statusCheckRollup: [{ state: "SUCCESS" }, { conclusion: "SUCCESS" }] })?.label)
    .toBe("PR #42 · OPEN · CI ✓ · APPROVED · sample/repo")
  expect(parse({ reviewDecision: "CHANGES_REQUESTED", statusCheckRollup: [{ state: "PENDING" }, { conclusion: "FAILURE" }] })?.label)
    .toContain("CI ✗ · CHANGES REQUESTED")
  for (const state of ["CLOSED", "MERGED"]) expect(parse({ state })?.finished).toBe(true)
  expect(parse({ state: "unexpected" })).toBeUndefined()
  expect(parse({ url: "https://example.org/owner/repo/pull/42" })).toBeUndefined()
})

test("replacing or clearing a PR cancels stale updates and never changes the transcript", async () => {
  const chat = new Chat(1, "codex")
  chat.entries.push(user, reply(url))
  const status = chat.pullRequest
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  let old!: AbortSignal
  status.watch(pr, ".", async (_, __, signal) => {
    old = signal
    await wait
    return { ...pr, label: "old" }
  }, () => true, () => {})
  const done = Promise.withResolvers<void>()
  status.watch(pr, ".", async () => ({ ...pr, label: "PR #42 · MERGED", finished: true }), () => true, done.resolve)
  await done.promise
  release()
  await Bun.sleep(0)
  expect(old.aborted).toBe(true)
  expect(chat.lines(70, 0).at(-1)?.files?.[0]?.file).toEqual({ path: url, external: true })
  expect(chat.lines(70, 0).at(-1)?.text).toBe("PR #42 · MERGED")
  expect(chat.entries).toHaveLength(2)
  chat.clear()
  expect(status.current).toBeUndefined()
})

test("failed lookups retain a usable link without reporting a false state", async () => {
  const status = new PullRequestStatus()
  const done = Promise.withResolvers<void>()
  status.watch(pr, ".", async () => undefined, () => true, done.resolve)
  await done.promise
  expect(status.current).toEqual({ ...pr, label: "PR #42 · not available" })
  status.stop()
})
