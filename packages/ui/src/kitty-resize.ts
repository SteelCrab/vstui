import { ImageRenderable, NativeImage, type CliRenderer, type Renderable } from "@opentui/core"
import type { EventEmitter } from "node:events"

/** A terminal may drop or reflow Kitty placements while resizing. OpenTUI
 * keeps placements whose cell coordinates didn't change. Rebind the cached
 * bitmap so it retires the old ID and transmits the image and placement in
 * order. This also works when the terminal discarded the image data. */
function refreshImages(node: Renderable): void {
  if (!node.visible || node.isDestroyed) return
  if (node instanceof ImageRenderable) {
    const source = node.source
    if (source instanceof NativeImage && node.effectiveProtocol === "kitty" && !node.loading && node.image) {
      node.source = undefined
      node.source = source
    }
    return
  }
  for (const child of node.getChildren()) refreshImages(child)
}

/** Repaint once when the layout settles, including font changes that leave
 * the row/column count unchanged and therefore emit no renderer resize. */
export function watchKittyResize(renderer: CliRenderer, signals: Pick<EventEmitter, "on" | "off">): void {
  const { clock } = renderer
  let timer: ReturnType<typeof clock.setTimeout> | undefined
  const schedule = (delay: number) => {
    if (timer !== undefined) clock.clearTimeout(timer)
    timer = clock.setTimeout(() => {
      timer = undefined
      if (!renderer.isDestroyed) refreshImages(renderer.root)
    }, delay)
  }
  // OpenTUI debounces SIGWINCH for 100 ms before accepting new dimensions.
  const signal = () => schedule(180)
  const resized = () => schedule(60)
  signals.on("SIGWINCH", signal)
  renderer.on("resize", resized)
  renderer.once("destroy", () => {
    if (timer !== undefined) clock.clearTimeout(timer)
    signals.off("SIGWINCH", signal)
    renderer.off("resize", resized)
  })
}
