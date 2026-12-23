import { statSync } from "node:fs"
import { join } from "node:path"
import { t } from "./l10n"
import { writePrivateJson } from "./private-config"
import type { Updater, UpdateResult } from "./update"

const day = 24 * 60 * 60 * 1000

/** A release newer than the running app. An "available" one waits for the
 * user, because vstui could not install it by itself. */
export type AppRelease = { version: string; state: "available" | "installing" | "installed" }

/** What the indicator can say, the longest first, for the room it has. */
export function releaseLabels({ version, state }: AppRelease): string[] {
  const name = "vstui " + version
  switch (state) {
    case "available": return ["↑ " + name + " · " + t("Update Now"), "↑ " + name]
    case "installing": return ["↓ " + name + "…"]
    case "installed": return ["↻ " + name + " · " + t("Restart"), "↻ " + name]
  }
}

export function updateMessage(result: UpdateResult): string {
  return result.kind === "updated" ? t("Installed vstui {0}. Restart vstui to use it.", result.version) : t("vstui is up to date.")
}

export function updateError(error: unknown): string {
  return t("Could not update vstui: {0}", error instanceof Error ? error.message : String(error))
}

/** One local updater per app, shared by all folders and chat windows. */
export class AppUpdates {
  /** What the indicator shows. There is none until a check finds a newer release. */
  release?: AppRelease
  private readonly lastCheck: string
  private enabled = false
  private timer?: ReturnType<typeof setTimeout>
  private running?: { controller: AbortController; manual: boolean; done: Promise<void> }
  private installed?: string

  constructor(
    private readonly update: Updater,
    config: string,
    private readonly notify: (message: string, error: boolean) => void,
    /** `release` changed. */
    private readonly changed: () => void = () => {},
  ) {
    this.lastCheck = join(config, "update-check.json")
  }

  setAutomatic(enabled: boolean): void {
    if (enabled === this.enabled) return
    this.enabled = enabled
    if (!enabled) {
      clearTimeout(this.timer)
      if (!this.running?.manual) this.running?.controller.abort()
      return
    }
    if (this.running || this.installed) return
    let age = day
    try {
      const last = statSync(this.lastCheck, { throwIfNoEntry: false })
      if (last) age = Date.now() - Math.floor(last.mtimeMs)
    } catch {
      // A read-only settings folder must not prevent a check.
    }
    if (age >= 0 && age < day) this.schedule(day - age)
    else this.check(false)
  }

  runNow(): void {
    if (this.installed) return this.notify(this.installed, false)
    this.notify(t("Checking for updates…"), false)
    this.check(true)
  }

  private schedule(delay: number): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.check(false), delay)
    this.timer.unref()
  }

  private show(release?: AppRelease): void {
    this.release = release
    this.changed()
  }

  private check(manual: boolean): void {
    if (this.running) {
      if (manual) this.running.manual = true
      return
    }
    clearTimeout(this.timer)
    const controller = new AbortController()
    const task = { controller, manual, done: Promise.resolve() }
    this.running = task
    task.done = this.update(controller.signal, version => this.show({ version, state: "installing" })).then(result => {
      if (controller.signal.aborted) return
      try {
        writePrivateJson(this.lastCheck, { checkedAt: Date.now() }, () => { throw new Error("Invalid update cache") })
      } catch {
        // The timestamp only limits checks across launches.
      }
      const message = updateMessage(result)
      if (result.kind === "updated") this.installed = message
      this.show(result.kind === "updated" ? { version: result.version, state: "installed" } : undefined)
      if (task.manual || this.installed) this.notify(message, false)
    }).catch(error => {
      if (task.manual && !controller.signal.aborted) this.notify(updateError(error), true)
    }).finally(() => {
      this.running = undefined
      // Not installed, but still there: a click on the indicator tries again.
      if (this.release?.state === "installing") this.show({ ...this.release, state: "available" })
      if (controller.signal.aborted) {
        if (task.manual || this.enabled) this.check(task.manual)
      } else if (this.enabled && !this.installed) this.schedule(day)
    })
  }

  async stop(): Promise<void> {
    this.enabled = false
    clearTimeout(this.timer)
    if (this.running) {
      this.running.manual = false
      this.running.controller.abort()
      await this.running.done
    }
  }
}
