import { randomInt } from "node:crypto"

/** Probe direct RGB transfer without displaying an image. Neither TERM nor
 * the separate Kitty keyboard protocol establishes graphics support.
 * https://sw.kovidgoyal.net/kitty/graphics-protocol/#querying-support-and-available-transmission-mediums */
export async function supportsKittyGraphics(): Promise<boolean> {
  const { stdin, stdout } = process
  if (!stdout.isTTY || stdin.readableEnded || stdin.destroyed) return false

  const id = randomInt(1, 0x7fffffff)
  const query = "\x1b_Gi=" + id + ",s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\"
  const prefix = "\x1b_Gi=" + id + ";"
  const success = prefix + "OK\x1b\\"
  const { promise, resolve } = Promise.withResolvers<boolean>()
  const failed = () => resolve(false)
  let tail = ""
  const read = (chunk: Buffer) => {
    const input = tail + chunk.toString()
    if (input.includes("\x03")) return failed()
    if (input.includes(success)) return resolve(true)
    const start = input.indexOf(prefix)
    if (start >= 0 && input.indexOf("\x1b\\", start) >= 0) return failed()
    // Replies can be split across reads. Never buffer a whole paste.
    tail = input.slice(1 - success.length)
  }

  const raw = stdin.isTTY && !stdin.isRaw
  const flowing = stdin.readableFlowing
  const signals = ["SIGHUP", "SIGTERM", "SIGINT", "SIGQUIT"] as const
  const timer = setTimeout(failed, 1500)
  try {
    for (const signal of signals) process.once(signal, failed)
    stdin.once("end", failed)
    stdin.once("close", failed)
    stdin.once("error", failed)
    stdout.once("error", failed)
    if (raw) stdin.setRawMode(true)
    stdin.on("data", read)
    stdin.resume()
    stdout.write(query)
    return await promise
  } finally {
    clearTimeout(timer)
    stdin.off("data", read)
    if (!flowing) stdin.pause()
    if (raw && !stdin.destroyed) stdin.setRawMode(false)
    stdin.off("end", failed)
    stdin.off("close", failed)
    stdin.off("error", failed)
    stdout.off("error", failed)
    for (const signal of signals) process.off(signal, failed)
  }
}
