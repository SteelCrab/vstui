import { execFile } from "node:child_process"
import { homedir } from "node:os"
import { delimiter, isAbsolute } from "node:path"
import type { AgentEntry } from "./agents-view"
import { t } from "./l10n"

const link = /https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/pull\/([1-9]\d{0,9})(?![\w-])/gi
export type PullRequest = { url?: string; label: string; finished?: boolean }
export type ReadPullRequest = (root: string, url: string | undefined, signal: AbortSignal) => Promise<PullRequest | undefined>

function reference(url: string): PullRequest | undefined {
  let match: RegExpExecArray | undefined
  for (const found of url.matchAll(link)) match = found
  if (match) return { url: match[0], label: "PR #" + match[2] }
}

/** Inspect only the completed turn. User prompts and quoted code are not creation events. */
export function reportedPullRequest(entries: readonly AgentEntry[]): PullRequest | undefined {
  let created = false
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!
    if (entry.kind === "user") break
    if (entry.kind === "agent" && !entry.summary) {
      const pr = reference(entry.text.replace(/^ {0,3}(```|~~~)[^\n]*\n[\s\S]*?^ {0,3}\1[^\n]*$/gm, ""))
      if (pr) return pr
    }
    if (entry.kind === "tool" && /\bgh\s+pr\s+create\b/.test(entry.detail)) created = true
  }
  if (created) return { label: "PR" }
}

export function parsePullRequest(output: string): PullRequest | undefined {
  const data = JSON.parse(output)
  const pr = typeof data?.url === "string" ? reference(data.url) : undefined
  if (!pr || pr.url !== data.url || !["OPEN", "CLOSED", "MERGED"].includes(data.state)) return
  const state = data.state === "OPEN" && data.isDraft ? "DRAFT" : data.state
  const parts = [pr.label, state]
  const checks = Array.isArray(data.statusCheckRollup) ? data.statusCheckRollup : []
  if (checks.length) {
    const results = checks.map((check: { conclusion?: string; state?: string }) => check?.conclusion || check?.state)
    const failed = results.some((s: string) => ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(s))
    const passed = results.every((s: string) => ["SUCCESS", "SKIPPED", "NEUTRAL"].includes(s))
    parts.push(failed ? "CI ✗" : passed ? "CI ✓" : "CI …")
  }
  if (["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"].includes(data.reviewDecision)) {
    parts.push(data.reviewDecision.replaceAll("_", " "))
  }
  parts.push(data.url.split("/").slice(3, 5).join("/"))
  return { url: pr.url, label: parts.join(" · "), finished: data.state !== "OPEN" }
}

export const readPullRequest: ReadPullRequest = async (root, url, signal) => {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  if (token && !/^(gh[op]_|github_pat_)/.test(token)) return
  const path = process.env.PATH?.split(delimiter).filter(isAbsolute).join(delimiter)
  const gh = Bun.which("gh", { PATH: path ?? "" })
  if (!gh || (url && reference(url)?.url !== url)) return
  const env: NodeJS.ProcessEnv = { ...process.env, GH_HOST: "github.com", GH_PROMPT_DISABLED: "1" }
  delete env.GH_REPO
  const run = (args: string[], cwd: string) => new Promise<string>((resolve, reject) => {
    const child = execFile(gh, args, {
      cwd, signal, timeout: 10000, maxBuffer: 512 * 1024, windowsHide: true,
      env,
    }, (error, stdout, stderr) => error ? reject(error) : resolve(args[0] === "auth" ? stdout + stderr : stdout))
    child.stdin?.end()
  })
  try {
    const auth = await run(["auth", "status", "--active", "--hostname", "github.com"], homedir())
    if (!/Token: (gh[op]_|github_pat_)/.test(auth)) return
    const fields = "url,state,isDraft,reviewDecision,statusCheckRollup"
    return parsePullRequest(await run(["pr", "view", ...(url ? [url] : []), "--json", fields], url ? homedir() : root))
  } catch {
    return
  }
}

export class PullRequestStatus {
  current?: PullRequest
  private controller?: AbortController
  private timer?: ReturnType<typeof setTimeout>

  stop(): void {
    this.controller?.abort()
    clearTimeout(this.timer)
    this.current = undefined
  }

  watch(pr: PullRequest, root: string, read: ReadPullRequest, active: () => boolean, render: () => void): void {
    this.stop()
    const controller = this.controller = new AbortController()
    this.current = { ...pr, label: pr.label + " · …" }
    const refresh = async (initial = false) => {
      if (controller.signal.aborted) return
      if (initial || active()) {
        const result = await read(root, pr.url, controller.signal).catch(() => undefined)
        if (controller.signal.aborted) return
        this.current = result ?? { ...pr, label: pr.label + " · " + t("not available") }
        render()
        if (result?.finished || (!result && !pr.url)) return
        if (result?.url) pr = reference(result.url) ?? pr
      }
      this.timer = setTimeout(refresh, 60_000)
      this.timer.unref?.()
    }
    void refresh(true)
  }
}
