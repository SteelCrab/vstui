import { afterEach, expect, test } from "bun:test"
import { ImageRenderable, type NativeImage } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import { ChatWorkspace, Conversations, type WorkspaceAction } from "../src/agent-workspace"
import { appearance } from "../src/chat-appearance"
import { width } from "../src/draw"
import { currentLocale, loadLocale } from "../src/l10n"
import { iconSet } from "../src/panels"
import { setWorkspaceFont } from "../src/workspace-graphic"

const locale = currentLocale()
let screen: TestRendererSetup | undefined
afterEach(async () => {
  await screen?.dispose()
  screen = undefined
  loadLocale(locale)
  setWorkspaceFont({})
})

async function setup() {
  const t = await createTestRenderer({ width: 100, height: 26 })
  screen = t
  const sessions = new Conversations()
  const actions: WorkspaceAction[] = []
  const view = new ChatWorkspace(t.renderer, sessions, iconSet(undefined), action => actions.push(action))
  view.visible = view.hasFocus = true
  t.renderer.root.add(view)
  async function render(images = true) {
    setRendererCapabilities(t.renderer, { kitty_graphics: images })
    await t.renderOnce()
    await t.renderOnce()
    return t.captureCharFrame()
  }
  const runs = () => view.getChildren().filter((child): child is ImageRenderable =>
    child instanceof ImageRenderable && !!child.source && child.height === 1)
  const row = (y: number) => runs().filter(child => child.y === y)
  return { t, view, chat: sessions.active, render, runs, row, actions }
}

function locate(frame: string, label: string) {
  const lines = frame.split("\n")
  const y = lines.findIndex(line => line.includes(label))
  if (y < 0) throw new Error("Missing " + label)
  const line = lines[y]!
  return { x: width(line.slice(0, line.indexOf(label))), y }
}

test("Korean prompts, Markdown and composer use cell-aligned workspace fonts while code stays selectable", async () => {
  const { t, view, chat, render, row, actions } = await setup()
  chat.begin(1, "내 질문 hello", null, 0)
  chat.apply(1, { type: "text", text: "답변 확인\n\n[웹 링크](https://example.org/guide)\n\n`한글 코드`\n\n~~~ts\nconst 이름 = 2;\n~~~" })
  chat.apply(1, { type: "done", ok: true, stopped: false })
  chat.input.set("다음 문장")
  const plain = await render(false)
  const frame = await render()
  for (const value of ["내 질문 hello", "답변 확인", "웹 링크", "다음 문장"]) {
    const { x, y } = locate(plain, value)
    const textRuns = row(y).filter(run => run.x >= x)
    expect(textRuns).toHaveLength(1)
    expect(textRuns[0]).toMatchObject({ x, y, width: width(value), height: 1 })
  }
  expect(frame).toContain("한글 코드")
  expect(frame).toContain("const 이름 = 2;")
  const link = locate(plain, "웹 링크")
  await t.mockMouse.click(link.x + 4, link.y)
  expect(actions).toEqual([{ openFile: { path: "https://example.org/guide", external: true } }])
  const reply = locate(plain, "답변 확인")
  chat.selection.start(reply.x + 1, reply.y)
  chat.selection.drag(reply.x + 3, reply.y, true)
  expect(await render()).toContain("답변 확인")
  expect(row(reply.y)).toHaveLength(1)
  expect(row(reply.y)[0]).toMatchObject({ x: reply.x - 4, width: 3 })
  expect(chat.selection.selected(chat.transcript())).toBe("답변")
  chat.selection.clear()
  view.popup = { left: reply.x, top: reply.y, width: 10, height: 1 }
  expect(await render()).toContain("답변 확인")
  view.popup = undefined
  await render()
  expect(row(reply.y)).toHaveLength(2)
  expect(await render(false)).toContain("다음 문장")
})

test("one themed reply icon per turn follows live appearance changes and stays outside the text", async () => {
  const { chat, view, render, runs } = await setup()
  chat.begin(1, "hello", null, 1)
  chat.apply(1, { type: "text", text: "First answer" })
  chat.apply(1, { type: "tool", name: "Read", detail: "test" })
  chat.apply(1, { type: "text", text: "After tools" })
  chat.apply(1, { type: "done", ok: true, stopped: false })
  chat.begin(2, "again", null, 2)
  chat.apply(2, { type: "text", text: "# Second answer" })
  const frame = await render(false)
  const replies = ["First answer", "Second answer"].map(value => locate(frame, value))
  expect(frame).not.toContain("Claude Code\n")
  const badges = () => runs().filter(child => child.width === 3 && replies.some(p => p.x === child.x + 4 && p.y === child.y))
  await render()
  expect(badges()).toHaveLength(2)
  expect(chat.transcript().filter(line => line.replyStart)).toHaveLength(2)
  const originals = badges().map(b => b.source)
  await render()
  expect(badges()[0]?.source).toBe(originals[0])
  view.appearance = appearance({ iconStyles: { mark: "puppy" } })
  await render()
  expect(badges()[0]?.source).not.toBe(originals[0])
  view.appearance = appearance({ showMascot: false })
  await render()
  expect(badges()).toHaveLength(0)
})

test("underlines and click targets on mixed-width user messages cover just the URL", async () => {
  const { chat, render, row, t, actions } = await setup()
  const url = "https://example.org"
  const prefix = "사용자 "
  const message = prefix + url + " 확인"
  chat.begin(1, message, null, 0)
  chat.apply(1, { type: "done", ok: true, stopped: false })
  const { x, y } = locate(await render(false), message)
  await render()
  const image = row(y)[0]!
  const { data, width: pixels, height } = (image.source as NativeImage).raw("rgba8")
  const pixel = (offset: number) => {
    const i = ((height - 1) * pixels + offset) * 4
    return Array.from(data.slice(i, i + 3))
  }
  const start = width(prefix) * 18
  const end = start + width(url) * 18
  expect(pixel(start - 1)).toEqual(pixel(end))
  expect(pixel(start)).not.toEqual(pixel(end))
  expect(pixel(start)).toEqual(pixel(end - 1))
  await t.mockMouse.click(x + width(prefix + url) - 1, y)
  expect(actions).toEqual([{ openFile: { path: url, external: true } }])
})

test("the graphic leaves the whole wide character under the active cursor exposed", async () => {
  const { t, chat, row, render } = await setup()
  chat.input.set("첫 줄\nABC한글")
  chat.input.cursor--
  const plain = await render(false)
  const { x, y } = locate(plain, "ABC한글")
  const frame = await render()
  expect(t.renderer.getCursorState()).toMatchObject({ x: x + 6, y: y + 1, visible: true })
  expect(frame).toContain("글")
  expect(row(y)[0]).toMatchObject({ x, width: width("ABC한") })
  expect(row(y - 1)[0]?.width).toBe(width("첫 줄"))
  chat.input.cursor--
  expect(await render()).toContain("한")
  expect(row(y).map(run => [run.x, run.width])).toEqual([[x, 3], [x + 5, 2]])
  chat.input.set("")
  await render()
  expect(row(y)).toHaveLength(0)
})

test("scroll and streaming move matching images, recycling only rows that left the viewport", async () => {
  const { chat, view, render, runs } = await setup()
  const reply = { kind: "agent" as const, text: Array.from({ length: 40 }, (_, i) => "응답 " + i).join("\n") }
  chat.entries.push(reply)
  const visible = () => runs().sort((a, b) => a.y - b.y).map(image => ({ image, source: image.source }))
  await render()
  const bottom = visible()
  expect(bottom.length).toBeGreaterThan(5)
  const childCount = view.getChildren().length
  chat.scroll(-2)
  await render()
  const earlier = visible()
  expect(earlier).toHaveLength(bottom.length)
  for (let i = 2; i < earlier.length; i++) {
    expect(earlier[i]!.image).toBe(bottom[i - 2]!.image)
    expect(earlier[i]!.source).toBe(bottom[i - 2]!.source)
  }
  chat.scroll(2)
  await render()
  const restored = visible()
  reply.text += "\n새 응답"
  await render()
  const streamed = visible()
  for (let i = 1; i < restored.length; i++) expect(streamed[i - 1]!.source).toBe(restored[i]!.source)
  for (let i = 0; i < 12; i++) {
    reply.text += "\n같은 응답\n같은 응답"
    await render()
  }
  const repeated = visible()
  expect(new Set(repeated.map(item => item.source)).size).toBe(bottom.length)
  expect(view.getChildren()).toHaveLength(childCount)
})

test("font overrides and Korean locale apply to English runs and repaint only changed images", async () => {
  const { view, chat, render, row } = await setup()
  chat.input.set("English 123")
  const { y } = locate(await render(false), chat.input.text)
  loadLocale("ko")
  await render()
  const initial = row(y)[0]?.source
  expect(initial).toBeTruthy()
  await render()
  expect(row(y)[0]?.source).toBe(initial)
  loadLocale("en")
  view.appearance = appearance({ fontScale: 85, fontFamily: "Arial" })
  setWorkspaceFont(view.appearance)
  await render()
  const small = row(y)[0]?.source as NativeImage
  expect(small).toBeTruthy()
  const pixels = Buffer.from(small.raw("rgba8").data)
  view.appearance = appearance({ fontScale: 120, fontFamily: "Arial" })
  setWorkspaceFont(view.appearance)
  await render()
  const large = row(y)[0]?.source as NativeImage
  expect(large).not.toBe(small)
  expect(pixels.equals(Buffer.from(large.raw("rgba8").data))).toBe(false)
  await render()
  expect(row(y)[0]?.source).toBe(large)
})
