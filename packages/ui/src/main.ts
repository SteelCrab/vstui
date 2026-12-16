#!/usr/bin/env bun
// vstui entry point: `vstui [folder | file]`, or a folder on a remote host.

import { createCliRenderer } from "@opentui/core"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { App } from "./app"
import { parseArgs } from "./cli"
import { iconSet } from "./panels"

const USAGE = `Usage: vstui [folder | file]
       vstui --remote ssh-remote+<host> [remote folder]
       vstui --folder-uri vscode-remote://ssh-remote+<host>/<remote folder>

Opens the folder, or the file and its folder. A file that does not exist
yet is created when you save it.

With --remote or --folder-uri, opens a folder on another machine over SSH
(Remote-SSH). <host> is what ssh takes: user@host or a Host of the SSH config.
vstui-server is installed on the host when it is missing. Without a remote
folder, the remote home folder opens. The current folder shows while it
connects, and stays open if the connection fails.

Environment:
  VSTUI_SERVER      path of the vstui-server binary
  VSTUI_ICONS       "nerd" draws one-cell Nerd Font icons, "unicode" plain
                    symbols; by default the activity bar shows icon images
                    where the terminal has Kitty graphics or Sixel
  VSTUI_CONFIG_DIR  folder of the user settings.json (default ~/.config/vstui)
  VSTUI_EXTENSIONS_DIR
                    folder of the installed extensions
                    (default ~/.vstui/extensions)`

function serverBinary(): string {
  const candidates = [
    process.env.VSTUI_SERVER,
    join(dirname(process.execPath), "vstui-server"),
    join(import.meta.dir, "../../../target/debug/vstui-server"),
    join(import.meta.dir, "../../../target/release/vstui-server"),
  ]
  const found = candidates.find((p): p is string => !!p && existsSync(p))
  if (!found) throw new Error("vstui-server not found. Run `cargo build -p vstui-server` or set VSTUI_SERVER.")
  return found
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  if (args.kind === "help") {
    console.log(USAGE)
    return
  }
  if (args.kind === "error") throw new Error(args.message)
  const target = args.target
  const bin = serverBinary()
  // A remote start shows the current folder while it connects, and Close
  // Remote Connection returns to it. (The home folder would be watched and
  // indexed whole.)
  const localFolder = process.cwd()

  const renderer = await createCliRenderer({ exitOnCtrlC: false, useMouse: true, targetFps: 60 })
  const app = new App(renderer, {
    serverBinary: bin,
    localFolder,
    logDir: tmpdir(),
    icons: iconSet(process.env.VSTUI_ICONS),
    onQuit: () => {
      renderer.destroy()
      process.exit(0)
    },
  })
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
