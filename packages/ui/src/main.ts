#!/usr/bin/env bun
// vstui entry point: `vstui [folder | file]`, or a folder on a remote host;
// see `usage` in cli.ts.

import { createCliRenderer } from "@opentui/core"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { version } from "../package.json"
import { App } from "./app"
import { updateError, updateMessage } from "./app-updates"
import { createUpdater } from "./update"
import { localeArg, parseArgs, usage } from "./cli"
import { exitCode, RENDERER_EXIT_SIGNALS, watchHangup, type Hangup } from "./hangup"
import { supportsKittyGraphics } from "./kitty-graphics"
import { watchKittyResize } from "./kitty-resize"
import { t } from "./l10n"
import { startLocale } from "./locale"
import { iconSet } from "./panels"

function serverBinary(): string {
  const name = process.platform === "win32" ? "vstui-server.exe" : "vstui-server"
  const candidates = [
    process.env.VSTUI_SERVER,
    join(dirname(process.execPath), name),
    join(import.meta.dir, "../../../target/debug", name),
    join(import.meta.dir, "../../../target/release", name),
  ]
  const found = candidates.find((p): p is string => !!p && existsSync(p))
  if (!found) throw new Error(t("vstui-server not found. Run `cargo build -p vstui-server` or set VSTUI_SERVER."))
  return found
}

/** How long servers and extension hosts get to stop when the terminal goes
 * away or SIGTERM comes, before they are killed. */
const END_GRACE_MS = 2000

async function main(): Promise<void> {
  // Only the bundled launcher supplies an install path. Do not pass it
  // through to terminals, extensions or other child processes.
  const launcher = process.env.VSTUI_LAUNCHER
  delete process.env.VSTUI_LAUNCHER
  const argv = process.argv.slice(2)
  // The display language first: the other messages come in it.
  const { notice } = startLocale({ flag: localeArg(argv), env: process.env })
  const args = parseArgs(argv)
  if (args.kind === "version") {
    console.log("vstui " + version)
    return
  }
  if (args.kind === "help") {
    console.log(usage())
    return
  }
  if (args.kind === "error") throw new Error(args.message)
  const bundled = import.meta.dir === join(dirname(process.execPath), "../app/src")
  const update = launcher && bundled ? createUpdater(launcher) : undefined
  if (args.kind === "update") {
    if (!update) throw new Error(t("Updates require the installed vstui executable."))
    try {
      console.log(updateMessage(await update(new AbortController().signal)))
    } catch (error) {
      throw new Error(updateError(error))
    }
    return
  }
  const graphics = !args.textOnly && await supportsKittyGraphics()
  if (!graphics && (!process.stdin.isTTY || !process.stdout.isTTY || (!args.textOnly && process.platform !== "win32"))) {
    throw new Error(t("Use a terminal with the Kitty graphics protocol or run vstui --text."))
  }
  const target = args.target
  const bin = serverBinary()
  // A remote start shows the current folder while it connects, and Close
  // Remote Connection returns to it. (The home folder would be watched and
  // indexed whole.)
  const localFolder = process.cwd()

  // SIGHUP and SIGTERM are not the renderer's: its handler takes the screen
  // down and leaves the process, its servers and their shells running.
  const renderer = await createCliRenderer({
    exitOnCtrlC: false, useMouse: true, targetFps: 60, exitSignals: RENDERER_EXIT_SIGNALS,
    kittyImageTransport: "zlib",
  })
  watchKittyResize(renderer, process)
  const app = new App(renderer, {
    serverBinary: bin,
    update,
    localFolder,
    logDir: tmpdir(),
    icons: iconSet(graphics ? process.env.VSTUI_ICONS : "unicode"),
    notice,
    onQuit: () => {
      renderer.destroy()
      process.exit(0)
    },
  })
  watchHangup({ signals: process, stdin: process.stdin, stdout: process.stdout }, (hangup) => void end(hangup))

  /** Ends like a terminal program that lost its terminal or got SIGTERM:
   * the servers stop (or are killed after `END_GRACE_MS`), and the screen
   * is restored only if the terminal is still there. */
  async function end(hangup: Hangup): Promise<void> {
    const code = exitCode(hangup)
    // Whatever hangs, the process ends.
    setTimeout(() => process.exit(code), END_GRACE_MS + 1000)
    await app.terminate(END_GRACE_MS)
    if (!hangup.terminalGone) renderer.destroy()
    process.exit(code)
  }

  try {
    await app.start(target)
  } catch (e) {
    renderer.destroy()
    throw e
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
