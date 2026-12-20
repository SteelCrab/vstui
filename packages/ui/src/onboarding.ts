import { lstatSync, readdirSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { t } from "./l10n"
import { writePrivateJson } from "./private-config"

const steps = [
  { title: () => t("Open Folder"), key: "/projects", action: "projects" },
  { title: () => t("Model Options"), key: "/model", action: "modelOptions" },
  { title: (provider: string) => t("Ask {0}", provider), key: "Enter", action: "chat" },
  { title: () => t("Show All Commands"), key: "/", action: "slash" },
] as const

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

  item(provider: string, empty: boolean) {
    const step = steps[this.index]
    if (!step || (!empty && !this.replay)) return
    return { title: step.title(provider), key: step.key, progress: `${this.index + 1}/${steps.length}`,
      first: this.index === 0, last: this.index === steps.length - 1 }
  }

  previous(): void {
    if (this.index > 0) this.index--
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
