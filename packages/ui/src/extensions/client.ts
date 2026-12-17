// Starts the extension host: a Bun process of its own, in its own session
// (setsid), talking JSON-RPC lines over stdin and stdout.

import { spawn } from "node:child_process"
import { closeSync, openSync } from "node:fs"
import { join } from "node:path"
import { t } from "../l10n"
import { Peer } from "./peer"
import type { HostMethods, HostNotifications, UiMethods, UiNotifications } from "./protocol"

export type UiPeer = Peer<HostMethods, UiMethods, HostNotifications, UiNotifications>

export type HostConnection = {
  peer: UiPeer
  /** Resolves with the exit code when the host ends. */
  exited: Promise<number | null>
  /** Ends the host at once. */
  kill: () => void
  /** The host process; none for a host in this process (tests). */
  pid?: number
}

/** Starts a host; tests pass one that runs the host in their own process. */
export type HostLauncher = () => HostConnection

const HOST_SCRIPT = join(import.meta.dir, "host.ts")

/** Runs `host.ts` with this Bun. Its stderr (extensions' console output)
 * goes to `logPath`. */
export function processLauncher(logPath: string, env: Record<string, string | undefined> = {}): HostLauncher {
  return () => {
    const log = openSync(logPath, "a")
    const child = spawn(process.execPath, [HOST_SCRIPT], {
      // A session of its own: no terminal to read from or draw on.
      detached: true,
      stdio: ["pipe", "pipe", log],
      env: { ...process.env, ...env },
    })
    closeSync(log)
    const peer: UiPeer = new Peer((line) => {
      if (child.stdin?.writable) child.stdin.write(line)
    })
    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => peer.receive(chunk))
    child.stdin?.on("error", () => {})
    const exited = new Promise<number | null>((resolve) => {
      child.on("exit", (code) => resolve(code))
      child.on("error", () => resolve(null))
    })
    void exited.then(() => peer.failAll(new Error(t("The extension host stopped."))))
    return {
      peer,
      exited,
      pid: child.pid,
      // The whole process group: the host and the programs its extensions started.
      kill: () => {
        try {
          if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL")
        } catch {
          try {
            child.kill("SIGKILL")
          } catch {
            // Already gone.
          }
        }
      },
    }
  }
}
