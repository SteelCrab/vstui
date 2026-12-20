import { expect, test } from "bun:test"
import { createCanvas } from "@napi-rs/canvas"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { clipboardCommand, writeClipboardPng } from "../src/image-clipboard"
import { tempDir } from "./temp"

const png = Buffer.from(createCanvas(17, 26).encodeSync("png"))

test("macOS and Windows resolve system tools without searching the project path", () => {
  const mac = clipboardCommand("darwin", { PATH: "." })
  expect(mac?.[0]).toBe("/usr/bin/osascript")
  const windows = clipboardCommand("win32", { SystemRoot: "D:\\Windows", PATH: "." })
  expect(windows?.[0]).toBe("D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe")
  expect(windows).toContain("-STA")
})

test.skipIf(process.platform === "win32")("Linux clipboard commands receive PNG bytes on stdin and prefer Wayland to X11", async () => {
  const dir = tempDir("vstui-image-clipboard-")
  for (const name of ["wl-copy", "xclip"]) {
    writeFileSync(join(dir, name), '#!/bin/sh\nprintf "%s" "$*" > "$0.args"\n/bin/cat > "$0.bytes"\n', { mode: 0o755 })
  }
  const x11 = { PATH: dir, DISPLAY: ":1" }
  await writeClipboardPng(png, "linux", { ...x11, WAYLAND_DISPLAY: "wayland-1" })
  expect(readFileSync(join(dir, "wl-copy.args"), "utf8")).toBe("--type image/png")
  expect(readFileSync(join(dir, "wl-copy.bytes"))).toEqual(png)
  await writeClipboardPng(png, "linux", x11)
  expect(readFileSync(join(dir, "xclip.args"), "utf8")).toBe("-selection clipboard -t image/png -i")
  expect(readFileSync(join(dir, "xclip.bytes"))).toEqual(png)
})

test.skipIf(process.platform === "win32")("no display, unavailable programs and failed image writes give useful errors", async () => {
  const dir = tempDir("vstui-no-image-clipboard-")
  const env = { PATH: dir, DISPLAY: ":1" }
  await expect(writeClipboardPng(png, "linux", {})).rejects.toThrow("graphical desktop")
  await expect(writeClipboardPng(png, "linux", env)).rejects.toThrow("xclip")
  writeFileSync(join(dir, "xclip"), "#!/bin/sh\nexit 1\n", { mode: 0o755 })
  await expect(writeClipboardPng(png, "linux", env)).rejects.toThrow("Could not copy the image")
})
