// The helper runs on the UI machine, never inside a remote workspace. Build
// it only on explicit use; its identity stays stable across recording sessions.
import { execFile, spawn, type ChildProcessByStdio } from "node:child_process"
import type { Readable, Writable } from "node:stream"
import { createHash } from "node:crypto"
import { chmod, lstat, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { isPrivate } from "./private-config"

export type VoiceError = "unavailable" | "unsupported" | "permission" | "speechPermission" | "device" | "speech" | "timeout" | "empty" | "failed"
export type VoiceEvent = { event: "recording" | "finishing" } | { event: VoiceError; code?: number | NodeJS.Signals } | { event: "transcript"; text: string }
type Controls = { stop(): void; cancel(): void }
export type Recorder = (locale: string, emit: (value: VoiceEvent) => void) => Controls

const run = promisify(execFile)
const identity = "dev.vstui.voice-input"

function environment() {
  return { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: homedir(), TMPDIR: tmpdir() }
}

async function executable(signal: AbortSignal): Promise<string> {
  const source = join(import.meta.dir, "../native/voice-input.swift")
  const plist = join(import.meta.dir, "../native/voice-input.plist")
  const cache = join(homedir(), "Library", "Caches", identity)
  await mkdir(cache, { mode: 0o700, recursive: true })
  const folder = await lstat(cache)
  if (!folder.isDirectory() || !isPrivate(folder)) throw new Error("Unsafe helper cache")
  const key = createHash("sha256").update(process.arch).update(await readFile(source)).update(await readFile(plist)).digest("hex")
  const target = join(cache, key)
  const previous = await lstat(target).catch(error => {
    if (error.code !== "ENOENT") throw error
  })
  if (previous) {
    if (!previous.isFile() || previous.nlink !== 1 || !isPrivate(previous)) throw new Error("Unsafe helper")
    return target
  }

  const dir = await mkdtemp(join(cache, "build-"))
  const binary = join(dir, "vstui-voice")
  const options = { cwd: "/", env: environment(), timeout: 60000, signal }
  try {
    await run("/usr/bin/xcode-select", ["-p"], options)
    await run("/usr/bin/xcrun", ["--sdk", "macosx", "swiftc", "-swift-version", "5", source,
      "-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist", "-Xlinker", plist,
      "-o", binary], options)
    await run("/usr/bin/codesign", ["--force", "--sign", "-", "--identifier", identity, binary], options)
    await chmod(binary, 0o700)
    await rename(binary, target)
    return target
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** The helper emits one JSON object per line. Only a numeric OS error code may cross
 * this boundary alongside a failure, never device identifiers, audio or stderr. */
export function voiceChannel(child: ChildProcessByStdio<Writable, Readable, null>, emit: (value: VoiceEvent) => void): Controls {
  let finished = false
  const finish = (result: VoiceEvent) => {
    if (finished) return
    finished = true
    emit(result)
  }
  const fail = () => finish({ event: "failed" })
  child.on("error", fail)
  child.on("close", (code, signal) => finish({ event: "failed", code: signal ?? code ?? undefined }))
  child.stdin.on("error", (error: NodeJS.ErrnoException) => {
    // A stop may race the helper's own timer. Drain its queued result before reporting an exit.
    if (error.code !== "EPIPE") fail()
  })
  child.stdout.on("error", fail)
  child.stdout.setEncoding("utf8")
  let partial = ""
  child.stdout.on("data", (chunk: string) => {
    if (finished) return
    partial += chunk
    const lines = partial.split("\n")
    partial = lines.pop()!
    if (partial.length > 65536) return fail()
    for (const line of lines) {
      if (finished) return
      if (line.length > 65536) return fail()
      let data
      try {
        data = JSON.parse(line)
      } catch {
        return fail()
      }
      switch (data?.event) {
        case "recording": case "finishing":
          emit({ event: data.event })
          break
        case "transcript":
          return typeof data.text === "string" ? finish({ event: "transcript", text: data.text }) : fail()
        case "permission": case "speechPermission": case "device": case "speech":
        case "unsupported": case "empty": case "timeout":
          return finish({ event: data.event, code: Number.isSafeInteger(data.code) ? data.code : undefined })
        default:
          return fail()
      }
    }
  })
  return {
    stop: () => { if (!finished && child.stdin.writable) child.stdin.write("S") },
    cancel: () => {
      finished = true
      child.stdin.destroy()
      if (child.exitCode === null && !child.killed) child.kill()
    },
  }
}

export const macOSRecorder: Recorder = (locale, emit) => {
  const controller = new AbortController()
  const { signal } = controller
  let channel: Controls | undefined
  async function launch() {
    if (process.platform !== "darwin") return emit({ event: "unavailable" })
    const program = await executable(signal)
    if (signal.aborted) return
    const child = spawn(program, ["--record", locale], { cwd: "/", env: environment(), stdio: ["pipe", "pipe", "ignore"] })
    channel = voiceChannel(child, emit)
  }
  void launch().catch(() => { if (!signal.aborted) emit({ event: "unavailable" }) })
  return { stop: () => channel?.stop(), cancel: () => { controller.abort(); channel?.cancel() } }
}
