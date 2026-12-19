// Opening a web or mail link with the system's opener: `open` on macOS,
// `explorer` on Windows, `xdg-open` on Linux. The link is one argument word (no shell), and the
// opener runs in a session of its own without this program's terminal.

import { spawn } from "node:child_process"

/** Whether a link is one the system's opener may get: http, https or mailto. */
export function isExternalLink(uri: string): boolean {
  return /^(https?|mailto):/i.test(uri)
}

export type OpenOptions = {
  /** The PATH the opener is looked up in; the process's by default. */
  path?: string
  /** The opener was found but failed to start; told after the call returned. */
  failed?: (error: Error) => void
}

/** Opens a web or mail link; false when it is none, the system has no
 * opener, or the opener failed to start. */
export function openWithSystem(uri: string, options: OpenOptions = {}): boolean {
  if (!isExternalLink(uri)) return false
  const program = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open"
  const opener = Bun.which(program, { PATH: options.path ?? process.env.PATH ?? "" })
  if (!opener) return false
  try {
    const child = spawn(opener, [uri], { detached: true, stdio: "ignore" })
    child.on("error", (error) => options.failed?.(error))
    child.unref()
    return true
  } catch {
    return false
  }
}
