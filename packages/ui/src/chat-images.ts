// Image attachments belong to the local draft, including in a remote workspace.
import { execFile } from "node:child_process"
import { basename, isAbsolute } from "node:path"
import type { ChatFiles } from "./chat-files"
import { browseAttachments, hash, IMAGE, localPath, readAttachment } from "./local-attachment"
import { imageInfo, NativeImage } from "@opentui/core"
import { t } from "./l10n"
import { pickMenu, type Item, type MenuHost } from "./menu-host"

const MAX_IMAGES = 4
const MAX_BYTES = 5 * 1024 * 1024
type Attachment = { name: string } & ({ path: string; hash: string } | { clipboard: Buffer })

function invalid(): Error {
  return new Error(t("Choose a PNG, JPEG, GIF or WebP image up to 5 MB."))
}

function validate(bytes: Buffer): void {
  try {
    if (bytes.length > MAX_BYTES) throw invalid()
    const info = imageInfo(bytes)
    if (!["png", "jpeg", "gif", "webp"].includes(info.format) || info.width * info.height > 4096 * 4096) throw invalid()
    NativeImage.decode(bytes).dispose()
  } catch {
    throw invalid()
  }
}

// Read the system pasteboard only when the user explicitly asks to paste an image.
function pasteboard(): Promise<Buffer> {
  const script = `
    ObjC.import("AppKit")
    const image = $.NSImage.alloc.initWithPasteboard($.NSPasteboard.generalPasteboard)
    if (image.isNil()) throw Error()
    const bitmap = $.NSBitmapImageRep.imageRepWithData(image.TIFFRepresentation)
    const png = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}))
    png.base64EncodedStringWithOptions(0).js
  `
  return new Promise((resolve, reject) => {
    execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], {
      timeout: 5000, maxBuffer: Math.ceil(MAX_BYTES / 3) * 4 + 2, cwd: "/",
    }, (err, stdout) => {
      if (err || !stdout.trim()) reject(new Error(t("The clipboard does not contain an image.")))
      else resolve(Buffer.from(stdout.trim(), "base64"))
    })
  })
}

export class ChatImages {
  #items: Attachment[] = []

  get count(): number { return this.#items.length }
  get references() { return this.#items.map(item => ({ name: item.name, path: "path" in item ? item.path : undefined })) }
  get names(): string[] { return this.#items.map(item => item.name) }
  get retainedBytes(): number {
    return this.#items.reduce((size, item) => size + ("clipboard" in item ? item.clipboard.byteLength : 0), 0)
  }

  copy(): ChatImages {
    const draft = new ChatImages()
    draft.#items = this.#items.slice()
    return draft
  }

  clear(): void { this.#items = [] }
  remove(index: number): void {
    if (index >= 0 && index < this.count) this.#items.splice(index, 1)
  }

  describe(prompt: string): string {
    return this.count ? `[${this.names.join(", ")}]\n${prompt}`.trimEnd() : prompt
  }

  private append(items: Attachment[]): void {
    if (this.count + items.length > MAX_IMAGES) throw new Error(t("Attach up to 4 images."))
    this.#items.push(...items)
  }

  async clipboard(): Promise<void> {
    if (process.platform !== "darwin") throw new Error(t("The clipboard does not contain an image."))
    this.pastePng(await pasteboard())
  }

  pastePng(clipboard: Buffer): void {
    validate(clipboard)
    this.append([{ name: "clipboard.png", clipboard }])
  }

  async paste(text: string, root: string): Promise<boolean> {
    const lines = text.trim().split(/\r?\n/)
    if (!lines.every(line => IMAGE.test(line.trim().replace(/["']$/, "")))) return false
    const paths = lines.map(line => localPath(line, root))
    if (!paths.every((path): path is string => path !== undefined && IMAGE.test(path))) return false
    const unique = [...new Set(paths)].filter(path => !this.#items.some(item => "path" in item && item.path === path))
    if (this.count + unique.length > MAX_IMAGES) throw new Error(t("Attach up to 4 images."))
    const pending: Attachment[] = []
    for (const path of unique) {
      let bytes: Buffer
      try {
        bytes = await readAttachment(path, MAX_BYTES, invalid)
      } catch (err) {
        // Keep sentences ending in a filename as ordinary text.
        if ((err as NodeJS.ErrnoException).code === "ENOENT" && !isAbsolute(lines[0]!)) return false
        throw invalid()
      }
      validate(bytes)
      pending.push({ path, name: basename(path), hash: hash(bytes) })
    }
    this.append(pending)
    return true
  }

  async payload(): Promise<string[] | undefined> {
    if (!this.count) return
    const images: string[] = []
    for (const item of this.#items) {
      if ("clipboard" in item) images.push(item.clipboard.toString("base64"))
      else {
        // Re-read without retaining every draft's bytes. Never send a changed file.
        const bytes = await readAttachment(item.path, MAX_BYTES, invalid).catch(() => { throw invalid() })
        if (hash(bytes) !== item.hash) throw invalid()
        images.push(bytes.toString("base64"))
      }
    }
    return images
  }
}

export function imageMenu(host: MenuHost, images: ChatImages, root: string, files?: ChatFiles): void {
  const items: Item[] = [
    { label: t("Choose Image"), run: () => browseAttachments(host, root, t("Choose Image"), name => IMAGE.test(name), async path => {
      await images.paste(path, root)
    }) },
    { label: t("Image Path"), run: () => host.input(t("Image Path"), async value => {
      if (!await images.paste(value, root)) throw invalid()
    }) },
  ]
  if (process.platform === "darwin") items.push({ label: t("Paste Image"), run: () => images.clipboard() })
  if (files) items.push(...files.menu(host, root))
  images.names.forEach((name, index) => items.push({ label: t("Remove {0}", name), run: () => images.remove(index) }))
  pickMenu(host, files ? t("Attachments") : t("Attach Image"), items)
}
