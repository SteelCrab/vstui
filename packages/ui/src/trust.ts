// Workspace Trust, as in VS Code: language servers (and later tasks and
// debugging) run code from the folder, so they start only once the person
// trusts it. The server keeps the trusted folders; this asks the person.

import type { TrustState } from "@vstui/protocol"
import { t } from "./l10n"
import type { PickerItem } from "./picker"
import type { RpcClient } from "./rpc"

/** The question before code from the folder runs. */
export function trustQuestion(): string {
  return t("Do you trust the authors of the files in this folder? Language servers and debuggers can run code from it.")
}

/** What the trust prompt needs from the workbench. */
export interface TrustHost {
  run(task: () => Promise<void>): void
  pick(placeholder: string, items: PickerItem[], accept: (index: number) => Promise<void>): void
  flash(text: string, error: boolean): void
  /** The trust changed (Workspace Trust turned off counts as trusted). */
  trustChanged(trusted: boolean): void
  /** A picker or question is open: a question of its own would close it. */
  busy(): boolean
}

const item = (label: string, index: number): PickerItem => ({ id: String(index), label, labelMatches: [] })

export class WorkspaceTrust {
  state: TrustState | null = null
  /** The person was asked in this window: a server that waits for trust
   * does not ask again. */
  private asked = false

  constructor(
    private readonly rpc: RpcClient,
    private readonly host: TrustHost,
  ) {
    rpc.on("workspace/trustRequired", (params) =>
      host.run(async () => {
        this.state = params
        if (this.asked) return
        if (host.busy()) {
          // The person is answering something else; the status item asks later.
          this.asked = true
          host.flash(t("Restricted Mode: click Restricted Mode in the status bar to trust this folder."), false)
          return
        }
        this.ask()
      }),
    )
    rpc.on("workspace/trustChanged", (params) =>
      host.run(async () => {
        this.state = params
        host.trustChanged(params.trusted)
      }),
    )
  }

  async load(): Promise<void> {
    this.state = await this.rpc.call("workspace/trust", {})
  }

  /** Code from the folder may not run: the status bar shows Restricted Mode. */
  get restricted(): boolean {
    return this.state !== null && !this.state.trusted
  }

  /** Code from the folder may run; not while the trust is unknown. */
  get trusted(): boolean {
    return this.state?.trusted === true
  }

  /** Asks whether to trust the folder; `after` runs once it is trusted,
   * such as the debug session that asked. */
  ask(after?: () => Promise<void>): void {
    this.asked = true
    const items = [item(t("Yes, I trust the authors"), 0), item(t("No, stay in Restricted Mode"), 1)]
    this.host.pick(trustQuestion(), items, async (index) => {
      if (index !== 0) return
      await this.set(true)
      if (this.trusted) await after?.()
    })
  }

  /** Workspaces: Manage Workspace Trust, and a click on Restricted Mode. */
  manage(): void {
    if (this.state && !this.state.enabled) {
      this.host.flash(t("Workspace Trust is off (security.workspace.trust.enabled): every folder is trusted."), false)
      return
    }
    if (this.restricted) return this.ask()
    // Trust from a folder above: only that folder's trust can be stopped, and
    // the person sees which folder it is.
    const parent = this.state?.trustedBy && this.state.trustedBy !== this.state.folder ? this.state.trustedBy : null
    if (parent) {
      const items = [item(t("Keep trusting {0}", parent), 0), item(t("Stop trusting {0} (Restricted Mode)", parent), 1)]
      this.host.pick(t("This folder is trusted because {0} is trusted.", parent), items, async (index) => {
        if (index === 1) await this.set(false, parent)
      })
      return
    }
    const items = [item(t("Keep trusting this folder"), 0), item(t("Stop trusting this folder (Restricted Mode)"), 1)]
    this.host.pick(t("This folder is trusted. Language servers and debuggers can run code from it."), items, async (index) => {
      if (index === 1) await this.set(false)
    })
  }

  private async set(trusted: boolean, folder?: string): Promise<void> {
    this.state = await this.rpc.call("workspace/setTrust", folder ? { trusted, folder } : { trusted })
  }
}
