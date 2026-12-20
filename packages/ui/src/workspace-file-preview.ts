// A read-only file opened from a chat link. Never pass a workspace path to
// an image renderer: it would resolve on the client instead of the server.
import { BoxRenderable, ImageRenderable, LineNumberRenderable, TextRenderable, NativeImage, type RenderContext } from "@opentui/core"
import { extname } from "node:path"
import { isArtworkPath, previewImage, type InlinePicture } from "./chat-artwork"
import type { KeyInput } from "./keymap"
import { t } from "./l10n"
import { printable } from "./markdown-html"
import { currentTheme, theme } from "./theme"
import type { DocumentAction } from "./workspace-markdown-toolbar"

type Preview = { source?: string; image?: NativeImage; picture?: InlinePicture; notice?: string }

/** Kitty can expose the terminal wallpaper through transparent pixels. Use
 * a neutral checker in this view so both black and white line art remain legible. */
function onCheckerboard(image: NativeImage): NativeImage {
  if (!image.info().hasAlpha) return image
  const pixels = image.takeRaw()
  try {
    const { data, width, height } = pixels
    const tile = Math.ceil(Math.max(width, height) / 32)
    let offset = 0
    for (let y = 0; y < height; y++) {
      const row = Math.floor(y / tile)
      for (let x = 0; x < width; x++, offset += 4) {
        const alpha = data[offset + 3]!
        if (alpha === 255) continue
        const shade = (row + Math.floor(x / tile)) % 2 ? 145 : 120
        for (let i = offset; i < offset + 3; i++) data[i] = Math.round(shade + (data[i]! - shade) * alpha / 255)
        data[offset + 3] = 255
      }
    }
    return NativeImage.fromRgba(data, width, height)
  } finally {
    pixels.dispose()
  }
}

/** Keep the BOM in Markdown so saving a draft preserves the original encoding. */
export function previewText(bytes: Uint8Array): string | undefined {
  try {
    const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
    if (printable(source) === source) return source
  } catch {
    // Invalid UTF-8 has no editable representation.
  }
}

/** Unsupported or unsafe SVG still has a literal source view, never rendered HTML. */
export async function filePreview(path: string, bytes: Uint8Array, images: boolean): Promise<Preview> {
  const extension = extname(path).toLowerCase()
  const artwork = isArtworkPath(path)
  let source: string | undefined
  if (!artwork || extension === ".svg") {
    source = previewText(bytes)?.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")
    if (source === undefined) return { notice: t("Cannot preview binary files.") }
  }
  if (!artwork) return { source }
  const image = images ? await previewImage(bytes, extension) : undefined
  if (image) {
    try {
      return { source, image: onCheckerboard(image), picture: { bytes, extension } }
    } catch {
      image.dispose()
    }
  }
  return { source, notice: t("Image preview unavailable.") }
}

export class WorkspaceFilePreview extends BoxRenderable {
  private readonly picture?: ImageRenderable
  private readonly source?: TextRenderable
  private readonly numbered?: LineNumberRenderable

  constructor(ctx: RenderContext, private readonly preview: Preview, line: number) {
    super(ctx, { flexGrow: 1, width: "100%", minHeight: 0 })
    const palette = currentTheme().workspace
    const fg = palette["chat.foreground"] ?? theme.fg
    const bg = palette["chat.background"] ?? theme.bg
    const muted = palette["chat.context"] ?? theme.dim
    if (preview.image) {
      this.picture = new ImageRenderable(ctx, { width: "100%", height: "100%", fit: "fit", source: preview.image })
      this.add(this.picture)
    }
    if (preview.source !== undefined) {
      this.source = new TextRenderable(ctx, {
        content: preview.source, flexGrow: 1, minWidth: 0, height: "100%", wrapMode: "char", fg, bg, selectionBg: theme.selection,
      })
      this.numbered = new LineNumberRenderable(ctx, {
        target: this.source, visible: !this.picture, flexGrow: 1, minHeight: 0, width: "100%", paddingRight: 2, fg: muted, bg,
      })
      this.numbered.height = "100%"
      this.add(this.numbered)
      if (Number.isSafeInteger(line) && line > 1) {
        const source = this.source
        // Resolve source lines after layout so soft wraps above the target count.
        this.renderBefore = () => {
          if (!source.width || !source.height) return
          this.renderBefore = undefined
          let lo = 0
          let hi = source.virtualLineCount
          while (lo < hi) {
            const mid = Math.floor((lo + hi) / 2)
            if ((source.getLineSources(mid, 1)[0] ?? 0) < line - 1) lo = mid + 1
            else hi = mid
          }
          source.scrollY = lo
        }
      }
    } else if (!this.picture) {
      this.justifyContent = "center"
      this.add(new TextRenderable(ctx, { content: preview.notice, textAlign: "center", wrapMode: "word", fg: muted, bg }))
    }
  }

  protected override destroySelf(): void {
    this.preview.image?.dispose()
    super.destroySelf()
  }

  get note(): string {
    if (this.preview.notice) return this.source ? this.preview.notice : ""
    if (this.picture?.visible && this.preview.image) return this.preview.image.width + " × " + this.preview.image.height
    return t("Read Only")
  }

  get displayedImage(): InlinePicture | undefined {
    return this.picture?.visible ? this.preview.picture : undefined
  }

  actions(): DocumentAction[] {
    if (!this.picture) return ["close"]
    if (!this.picture.visible) return ["preview", "close"]
    return this.numbered ? ["copyImage", "source", "close"] : ["copyImage", "close"]
  }

  toggle(): void {
    if (!this.picture || !this.numbered) return
    this.numbered.visible = this.picture.visible
    this.picture.visible = !this.numbered.visible
    this.requestRender()
  }

  key(k: KeyInput): void {
    if ((k.ctrl || k.super) && k.name === "p") return this.toggle()
    if (!this.source || !this.numbered?.visible) return
    const page = Math.max(1, this.source.height - 1)
    switch (k.name) {
      case "home": this.source.scrollY = 0; break
      case "end": this.source.scrollY = this.source.maxScrollY; break
      case "down": this.source.scrollY++; break
      case "up": this.source.scrollY--; break
      case "pageup": this.source.scrollY -= page; break
      case "space":
      case "pagedown": this.source.scrollY += page; break
    }
  }
}
