// Opening a web or mail link with the system's opener: `open` on macOS,
// `xdg-open` elsewhere. The link is one argument word (no shell), and the
// opener runs in a session of its own without this program's terminal.

import { spawn } from "node:child_process"

/** Whether a link is one the system's opener may get: http, https or mailto. */
export function isExternalLink(uri: string): boolean {
  return /^(https?|mailto):/i.test(uri)
}

/** Opens a web or mail link; false when it is none, or the opener failed to start. */
export function openWithSystem(uri: string): boolean {
  if (!isExternalLink(uri)) return false
  const opener = process.platform === "darwin" ? "open" : "xdg-open"
  try {
    const child = spawn(opener, [uri], { detached: true, stdio: "ignore" })
    child.on("error", () => {})
    child.unref()
    return true
  } catch {
    return false
  }
}
