#!/usr/bin/env bun
// vstui entry point: `vstui [folder | file]`.

import { createCliRenderer } from "@opentui/core"
import { existsSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { iconSet } from "./panels"
import { spawnServer } from "./rpc"
import { Workbench } from "./workbench"

const USAGE = `Usage: vstui [folder | file]

Opens the folder, or the file and its folder. A file that does not exist
yet is created when you save it.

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

/** The workspace folder and the file to open, from the command line. */
function target(arg: string | undefined): { root: string; file?: string } {
  const path = resolve(arg ?? ".")
  if (existsSync(path) && statSync(path).isDirectory()) return { root: path }
  return { root: dirname(path), file: path }
}

async function main(): Promise<void> {
  const arg = process.argv[2]
  if (arg === "-h" || arg === "--help") {
    console.log(USAGE)
    return
  }
  const { root, file } = target(arg)
  const logPath = join(tmpdir(), `vstui-server-${process.pid}.log`)
  const server = spawnServer(serverBinary(), root, logPath)
  const init = await server.client.call("initialize", { root })

  const renderer = await createCliRenderer({ exitOnCtrlC: false, useMouse: true, targetFps: 60 })
  let quitting = false
  const quit = async () => {
    if (quitting) return
    quitting = true
    renderer.destroy()
    await server.stop()
    process.exit(0)
  }
  const workbench = new Workbench(renderer, server.client, init.root, {
    onQuit: () => void quit(),
    icons: iconSet(process.env.VSTUI_ICONS),
  })
  await workbench.start(file)
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
