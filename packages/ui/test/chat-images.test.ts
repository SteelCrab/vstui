import { afterEach, beforeEach, expect, test } from "bun:test"
import { ImageRenderable, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ChatWorkspace, Conversations, type WorkspaceAction } from "../src/agent-workspace"
import { ChatImages, imageMenu } from "../src/chat-images"
import type { MenuHost } from "../src/menu-host"
import { iconSet } from "../src/panels"

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAALSURBVAiZY2BABwAAEgABb/pjtwAAAABJRU5ErkJggg=="
const GIF = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="
let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "chat-images-"))
  await writeFile(join(root, "my shot.png"), Buffer.from(PNG, "base64"))
  await writeFile(join(root, "cat.gif"), Buffer.from(GIF, "base64"))
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

test("local image paths are recognized without treating prose or web addresses as attachments", async () => {
  const images = new ChatImages()
  expect(await images.paste("please explain cat.gif", root)).toBe(false)
  expect(await images.paste("https://example.org/cat.gif", root)).toBe(false)
  expect(await images.paste("cat.gif\nnotes", root)).toBe(false)
  expect(await images.paste(`"my shot.png"\nfile://${root}/cat.gif`, root)).toBe(true)
  expect(await images.paste("my\\ shot.png", root)).toBe(true)
  expect(images.names).toEqual(["my shot.png", "cat.gif"])
  expect(images.describe("review")).toBe("[my shot.png, cat.gif]\nreview")
  expect(JSON.stringify(images)).toBe("{}")
  expect(await images.payload()).toEqual([PNG, GIF])
  images.remove(0)
  expect(await images.payload()).toEqual([GIF])
  images.clear()
  expect(await images.payload()).toBeUndefined()
})

test("bad, swapped, linked, oversized and excessive files leave the current draft intact", async () => {
  const images = new ChatImages()
  await writeFile(join(root, "empty.png"), "")
  await writeFile(join(root, "invalid.png"), "bad data")
  await writeFile(join(root, "large.jpg"), Buffer.alloc(5 * 1024 * 1024 + 1))
  await symlink(join(root, "cat.gif"), join(root, "link.gif"))
  for (const name of ["empty.png", "invalid.png", "large.jpg", "link.gif"]) {
    await expect(images.paste("cat.gif\n" + name, root)).rejects.toThrow("Choose a PNG")
  }
  expect(images.count).toBe(0)
  await images.paste("cat.gif", root)
  await expect(images.paste("1.png\n2.png\n3.png\n4.png", root)).rejects.toThrow("Attach up to 4")
  await writeFile(join(root, "cat.gif"), Buffer.from(PNG, "base64"))
  await expect(images.payload()).rejects.toThrow("Choose a PNG")
  expect(images.count).toBe(1)
})

test("the attachment picker browses local images, accepts a path and removes selected items", async () => {
  const images = new ChatImages()
  let select: (label: string) => Promise<void> = async () => { throw Error("no picker") }
  const host: MenuHost = {
    pick: (_, items, accept) => {
      select = label => {
        const i = items.findIndex(item => item.label === label)
        expect(i).toBeGreaterThanOrEqual(0)
        return accept(i)
      }
    },
    input: (_, accept) => { select = accept },
  }
  imageMenu(host, images, root)
  await select("Choose Image")
  await select("cat.gif")
  imageMenu(host, images, root)
  await select("Image Path")
  await select("my shot.png")
  expect(images.names).toEqual(["cat.gif", "my shot.png"])
  imageMenu(host, images, root)
  await select("Remove cat.gif")
  expect(images.names).toEqual(["my shot.png"])
})

test("image-only drafts survive provider and layout changes and accept Enter", async () => {
  const sessions = new Conversations()
  const draft = sessions.active
  await draft.images.paste("cat.gif", root)
  expect(draft.title()).toBe("cat.gif")
  sessions.configure("codex", [])
  expect(draft.providerId).toBe("claude")
  sessions.start("codex")
  expect(sessions.active).not.toBe(draft)
  sessions.restore([{ id: "restored", provider: "codex" }], "restored", () => undefined)
  expect(sessions.chats).toContain(draft)
  expect(draft.key({ name: "return", sequence: "", ctrl: false, meta: false, option: false, shift: false }))
    .toEqual({ kind: "send", prompt: "Describe the attached image." })
  draft.clear()
  expect(draft.hasDraft).toBe(false)
})

for (const graphics of [false, true]) {
  test(`composer attachment hit target follows the displayed button (graphics=${graphics})`, async () => {
    const t = await createTestRenderer({ width: graphics ? 96 : 38, height: 24 })
    try {
      if (graphics) setRendererCapabilities(t.renderer, { kitty_graphics: true })
      const sessions = new Conversations()
      const actions: WorkspaceAction[] = []
      const view = new ChatWorkspace(t.renderer, sessions, iconSet(undefined), action => actions.push(action))
      view.visible = true
      t.renderer.root.add(view)
      await t.renderOnce()
      await t.renderOnce()
      if (graphics) {
        const icon = (view.getChildren() as Renderable[]).find(c => c instanceof ImageRenderable && c.source && c.height === 2 && c.width === 5)
        expect(icon).toBeDefined()
        await t.mockMouse.click(icon!.x + 2, icon!.y + 1)
      } else {
        const rows = t.captureCharFrame().split("\n")
        const y = rows.findIndex(row => row.includes("▧"))
        expect(y).toBeGreaterThan(0)
        await t.mockMouse.click(rows[y]!.indexOf("▧"), y)
        await t.mockMouse.click(rows[y]!.indexOf("▀▀"), y)
      }
      expect(actions).toEqual(graphics ? ["images"] : ["images", "send"])
      await sessions.active.images.paste("cat.gif", root)
      await t.renderOnce()
      await t.renderOnce()
      if (!graphics) expect(t.captureCharFrame()).toContain("▧ 1")
    } finally {
      await t.dispose()
    }
  })
}
