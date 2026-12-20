// The UI owns the clipboard even when the project lives on another machine.
// Only PNG bytes cross stdin. No workspace paths or URLs enter a command.
import { win32 } from "node:path"
import { t } from "./l10n"

const mac = `
  ObjC.import("AppKit")
  const png = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  const board = $.NSPasteboard.generalPasteboard
  board.clearContents
  if (!board.setDataForType(png, $.NSPasteboardTypePNG)) throw Error()
`

const windows = `
  $ErrorActionPreference = "Stop"
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  $buffer = New-Object System.IO.MemoryStream
  [Console]::OpenStandardInput().CopyTo($buffer)
  $buffer.Position = 0
  $image = [System.Drawing.Image]::FromStream($buffer)
  [System.Windows.Forms.Clipboard]::SetImage($image)
`

export function clipboardCommand(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] | undefined {
  if (platform === "darwin") return ["/usr/bin/osascript", "-l", "JavaScript", "-e", mac]
  if (platform === "win32") {
    const shell = win32.join(env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    return [shell, "-NoProfile", "-NonInteractive", "-STA", "-Command", windows]
  }
  if (platform === "linux") {
    const PATH = env.PATH ?? ""
    const wayland = env.WAYLAND_DISPLAY && Bun.which("wl-copy", { PATH })
    if (wayland) return [wayland, "--type", "image/png"]
    const x11 = env.DISPLAY && Bun.which("xclip", { PATH })
    if (x11) return [x11, "-selection", "clipboard", "-t", "image/png", "-i"]
  }
}

export async function writeClipboardPng(png: Uint8Array, platform = process.platform, env = process.env): Promise<void> {
  const command = clipboardCommand(platform, env)
  if (!command && platform === "linux") {
    if (!env.WAYLAND_DISPLAY && !env.DISPLAY) throw new Error(t("Image copying requires a graphical desktop."))
    throw new Error(t("Copying images requires wl-clipboard on Wayland or xclip on X11."))
  }
  if (command) {
    try {
      const helper = Bun.spawn(command, { stdin: png, stdout: "ignore", stderr: "ignore", timeout: 5000, windowsHide: true })
      if (await helper.exited === 0) return
    } catch {
      // Missing executables and spawn errors have the same user-facing result.
    }
  }
  throw new Error(t("Could not copy the image to the clipboard."))
}
