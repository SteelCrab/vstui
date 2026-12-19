import { ImageRenderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { afterEach, expect, test } from "bun:test"
import { ComposerMenu } from "../src/composer-menu"
import { currentLocale, loadLocale } from "../src/l10n"
import { slashItems } from "../src/slash-commands"

const original = currentLocale()
afterEach(() => { loadLocale(original) })

test("every slash name selects its exact action before translated matches", () => {
  const actions = {
    new: "new", chats: "chats", rename: "renameChat", clear: "clearChat", compact: "compactChat",
    copy: "copyReply", stop: "stop", queue: "messageQueue", agent: "provider", plan: "plan", parallel: "parallel", orchestrate: "orchestrate", model: "modelOptions", approval: "approval", context: "chatContext", voice: "voice",
    host: "host", history: "chatHistory", attach: "images", git: "git", terminal: "terminal",
    split: "splitMenu", layout: "layouts", tabs: "tabs", markdown: "markdown", files: "files", tree: "tree", search: "search", projects: "projects",
    usage: "accounts", computer: "computerUse", settings: "settings", theme: "theme", dock: "dock", tools: "tools", quit: "quit", help: "commands", welcome: "welcome",
  } as const
  expect(slashItems("/").map(item => item.id)).toEqual(Object.keys(actions))
  for (const [name, action] of Object.entries(actions)) {
    const item = slashItems("/" + name)[0]!
    expect(item).toMatchObject({ label: "/" + name, action })
    expect(item.detail).toBeTruthy()
  }
})

test("localized labels and case-insensitive command names share the same search", () => {
  expect(loadLocale("ko")).toBeNull()
  expect(slashItems("/계획")[0]?.action).toBe("plan")
  expect(slashItems("/압축")[0]?.action).toBe("compactChat")
  expect(slashItems("/설정")[0]).toMatchObject({ label: "/settings", detail: "설정", action: "settings" })
  expect(slashItems("/AGENT")[0]?.action).toBe("provider")
  expect(slashItems("/첨부")[0]?.action).toBe("images")
  expect(slashItems("/탐색기", true)[0]?.action).toBe("tree")
  expect(slashItems("/검색", true)[0]?.action).toBe("search")
  expect(slashItems("/이름")[0]?.action).toBe("renameChat")
})

test("paths, arguments, unknown commands and mid-message slashes have no executable match", () => {
  for (const text of ["", "src/main.ts", "see /git", "/git/", "/tmp/quit", "//host", "/usr", "/my-review  --only staged",
    "/quit now", "/custom.work", "/folder/file.md", "/constructor", "/__proto__"]) {
    expect(slashItems(text)).toEqual([])
  }
  expect(slashItems("/ag")[0]?.action).toBe("provider")
})

test("a remote menu never offers a local-only command", () => {
  const menu = slashItems("/", true)
  for (const name of ["projects", "layout", "computer", "usage", "dock", "welcome"]) {
    expect(menu.some(item => item.id === name)).toBe(false)
    expect(slashItems("/" + name, true)).toEqual([])
  }
  expect(slashItems("/git", true)[0]?.action).toBe("git")
})

for (const images of [false, true]) {
  test((images ? "Kitty" : "cell") + " suggestions stay attached to the composer, scroll and accept the clicked match", async () => {
    const t = await createTestRenderer({ width: 90, height: 26 })
    try {
      if (images) setRendererCapabilities(t.renderer, { kitty_graphics: true })
      const accepted: string[] = []
      const view = new ComposerMenu(t.renderer, images, run => { void run() }, () => {})
      t.renderer.root.add(view)
      const open = async (query: string, y = 16) => {
        const items = slashItems(query)
        view.open("", items, async i => { accepted.push(items[i]!.action) })
        const card = view.place({ x: 15, y, width: 60 }, 90, 26)
        await t.renderOnce()
        await t.renderOnce()
        return card
      }
      const full = await open("/")
      expect(full).toEqual({ left: 15, top: 6, width: 40, height: 10 })
      if (images) expect(view.getChildren().some(child => child instanceof ImageRenderable && child.source)).toBe(true)
      await t.mockMouse.scroll(full.left + 5, full.top + 2, "down")
      await t.renderOnce()
      await t.mockMouse.click(full.left + 5, full.top)
      expect(accepted).toEqual(["chats"])
      const filtered = await open("/term")
      expect(filtered).toEqual({ left: 15, top: 14, width: 40, height: 2 })
      await t.mockMouse.click(filtered.left + 3, filtered.top + 1)
      expect(accepted).toEqual(["chats", "terminal"])
      const small = await open("/", 3)
      expect(small.top + small.height).toBe(3)
      expect(small.height).toBe(3)
      await t.mockMouse.click(small.left + 3, small.top + 2)
      expect(accepted).toEqual(["chats", "terminal", "renameChat"])
    } finally {
      await t.dispose()
    }
  })
}
