import { lstatSync, readdirSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { t } from "./l10n"
import { writePrivateJson } from "./private-config"

// Each step names the feature as the menus do, says in one line why it helps,
// and shows the slash command that does the same when the guide is gone.
const steps = [
  {
    title: () => t("Open Folder"), detail: () => t("Choose the folder that the agent can read and edit."),
    key: "/projects", action: "projects",
  },
  {
    title: () => t("Model Options"), detail: () => t("Choose which agent and model answer your requests."),
    key: "/model", action: "modelOptions",
  },
  {
    title: (provider: string) => t("Ask {0}", provider),
    detail: () => t("Type a request in the message box and press Enter to send it."), action: "chat",
  },
  {
    title: () => t("Show All Commands"), detail: () => t("Type / in the message box to see every command."),
    action: "slash",
  },
] as const

export type GuideItem = {
  title: string
  detail: string
  /** The slash command that runs the step without the guide. */
  key?: string
  index: number
  count: number
  first: boolean
  last: boolean
}

// A file launch can create these before the first folder opens in chat.
const startupFiles = new Set(["projects.json", "update-check.json"])

/** One guide per local app, shared across project changes. */
export class Onboarding {
  private index = -1
  private replay = false
  private marker?: string

  constructor(dir?: string) {
    if (!dir || !isAbsolute(dir)) return
    try {
      const root = lstatSync(dir, { throwIfNoEntry: false })
      if (root && (!root.isDirectory() || readdirSync(dir).some(name => !startupFiles.has(name)))) return
      this.marker = join(dir, "onboarding.json")
      this.index = 0
    } catch {
      // A missing guide must never prevent the app from starting.
    }
  }

  open(): void {
    this.replay = true
    this.index = 0
  }

  item(provider: string, empty: boolean): GuideItem | undefined {
    const step = steps[this.index]
    if (!step || (!empty && !this.replay)) return
    return {
      title: step.title(provider), detail: step.detail(), key: "key" in step ? step.key : undefined,
      index: this.index, count: steps.length, first: this.index === 0, last: this.index === steps.length - 1,
    }
  }

  previous(): void {
    if (this.index > 0) this.index--
  }

  /** Jump to a step while the guide is open. */
  show(index: number): void {
    if (this.index >= 0 && index >= 0 && index < steps.length) this.index = index
  }

  next() {
    const step = steps[this.index]
    if (!step) return
    if (++this.index === steps.length) this.close()
    return step.action
  }

  close(): void {
    this.index = -1
    if (!this.marker) return
    const marker = this.marker
    this.marker = undefined
    try {
      if (!lstatSync(marker, { throwIfNoEntry: false })) {
        writePrivateJson(marker, { version: 1, dismissed: true }, () => { throw new Error(marker) })
      }
    } catch {
      // Read-only homes still remember dismissal for this app session.
    }
  }
}
