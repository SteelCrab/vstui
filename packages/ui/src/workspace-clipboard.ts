import { createClipboard, createHostClipboard, createRendererClipboardAdapter, type CliRenderer } from "@opentui/core"
import { writeClipboardPng } from "./image-clipboard"
import type { KeyInput } from "./keymap"
import { t } from "./l10n"

export type Clipboard = {
  write(text: string): void | Promise<boolean>
  read?(images: boolean): Promise<string | Uint8Array | undefined>
  writeImage?(png: Uint8Array): void | Promise<void>
  dispose?(): Promise<void>
}

export function pasteShortcut(key: KeyInput, terminal = false): boolean {
  if (key.meta || key.option) return false
  if (key.name === "insert") return key.shift && !key.ctrl && !key.super
  return key.name.toLowerCase() === "v" && (!!key.super || (key.ctrl && (!terminal || key.shift)))
}

/** The clipboard belongs to the UI, including when the project runs over SSH. */
export function workspaceClipboard(renderer: CliRenderer): Clipboard {
  const terminal = createRendererClipboardAdapter(renderer)
  const service = createClipboard({ host: createHostClipboard(), terminal })
  return {
    async write(text) {
      try {
        const result = await service.writeText(text, { destination: "best-available" })
        return result.host.status === "written" || result.terminal.status === "attempted"
      } catch {
        return false
      }
    },
    async read(images) {
      // When vstui itself is running in an SSH session, use the in-app copy
      // buffer. A native terminal paste arrives separately as bracketed text.
      if (terminal.remote) return
      const result = await service.read({ preferredTypes: images ? ["text/plain", "image/png"] : ["text/plain"] })
      if (result.status === "unsupported") return
      if (result.status === "empty") return ""
      if (result.status !== "read") throw new Error(t("Could not read text from the clipboard."))
      const { mimeType, bytes } = result.representation
      return mimeType === "image/png" ? bytes : new TextDecoder().decode(bytes)
    },
    writeImage: writeClipboardPng,
    dispose: () => service.dispose(),
  }
}
