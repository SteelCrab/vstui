import type { SubagentStatus } from "@vstui/protocol"
import { t } from "./l10n"

type WorkerState = SubagentStatus | "unknown"

export class ChatWorker {
  state: WorkerState = "running"
  detail = ""
  error?: string
  readonly report = { kind: "agent" as const, text: "" }

  constructor(readonly turn: number, public title: string, readonly nativeId?: string) {}

  get done(): boolean { return this.state !== "running" }

  get symbol(): string {
    switch (this.state) {
      case "running": return "●"
      case "completed": return "✓"
      case "stopped": return "■"
      case "failed": return "!"
      case "unknown": return "?"
    }
  }

  get status(): string {
    switch (this.state) {
      case "running": return this.detail || t("Working…")
      case "completed": return t("Completed")
      case "stopped": return t("Stopped.")
      case "failed": return t("Failed")
      case "unknown": return t("not available")
    }
  }
}

/** Workers are views of one turn, never separate chats or resumable CLI sessions. */
export class WorkerGroup {
  readonly jobs: ChatWorker[] = []
  folded = false
  expanded = false
  selected?: ChatWorker

  constructor(readonly nativeTurn?: number) {}

  updateNative(id: string, label: string, status: SubagentStatus): void {
    if (this.nativeTurn === undefined || !id) return
    if (status !== "running" && status !== "completed" && status !== "stopped" && status !== "failed") return
    let job = this.jobs.find(item => item.nativeId === id)
    if (!job) {
      if (this.jobs.length >= 128) return
      job = new ChatWorker(this.nativeTurn, label || t("Worker {0}", this.jobs.length + 1), id)
      this.jobs.push(job)
    }
    if (label) job.title = label
    job.state = status
  }

  get title(): string {
    let done = 0
    let issue: ChatWorker | undefined
    for (const job of this.jobs) {
      if (!job.done) continue
      if (job.state === "completed") done++
      else if (!issue || job.state === "failed") issue = job
    }
    return t("Subagents") + "  " + done + "/" + this.jobs.length + (issue ? " · " + issue.status : "")
  }
}
