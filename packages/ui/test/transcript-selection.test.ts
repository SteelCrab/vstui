import { expect, test } from "bun:test"
import { ImageRenderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { ChatWorkspace, Conversations, type WorkspaceAction } from "../src/agent-workspace"
import { iconSet } from "../src/panels"
import { AgentsModel } from "../src/agents-view"
import { TranscriptSelection } from "../src/transcript-selection"

function transcript(text: string, width: number) {
  const model = new AgentsModel()
  model.entries.push({ kind: "agent", text })
  const lines = model.visible(width, 100, 0, true, { workspace: true, showAgentName: false, showContext: false })
  const selection = new TranscriptSelection()
  selection.frame(0, 5, width)
  for (const line of lines) selection.row(2, line)
  return { lines, selection }
}

test("selecting across soft wraps keeps spaces and explicit newlines", () => {
  for (const markdown of ["hello **world**", "hello world"]) {
    const { lines, selection } = transcript(markdown + "\nabcdefghijkl", 6)
    selection.start(2, 5)
    selection.drag(100, 5 + lines.length - 1, true)
    expect(selection.selected(lines)).toBe("hello world\nabcdefghijkl")
  }
})

test("backwards drags on wide cells select complete graphemes and reset on reflow", () => {
  const { lines, selection } = transcript("한글 e\u0301 test", 30)
  selection.start(7, 5)
  selection.drag(5, 5, true)
  expect(selection.selected(lines)).toBe("글 e\u0301")
  selection.frame(0, 5, 15)
  expect(selection.selected(lines)).toBe("")
})

test("selection survives scrolling across messages and skips provider headers", () => {
  const chat = new AgentsModel()
  chat.entries = [{ kind: "user", context: null, text: "hello" }, { kind: "agent", text: "world" }]
  const lines = chat.lines(40, 0, true, { workspace: true, showAgentName: true, showContext: true })
  const selection = new TranscriptSelection()
  selection.frame(0, 2, 40)
  selection.row(12, lines[0]!)
  selection.start(14, 2)
  expect(selection.drag(15, 3, false)).toBe(1)
  selection.frame(lines.length - 1, 2, 40)
  selection.row(4, lines.at(-1)!)
  selection.drag(6, 2, true)
  expect(selection.selected(lines)).toBe("llo\n\nwor")
})

test("Kitty reuses one two-button control for the hovered message and removes it when leaving", async () => {
  const screen = await createTestRenderer({ width: 128, height: 30 })
  try {
    setRendererCapabilities(screen.renderer, { kitty_graphics: true })
    const sessions = new Conversations()
    const entries = sessions.active.entries
    entries.push({ kind: "user", context: null, text: "question" }, { kind: "agent", text: "answer\nmore lines" })
    const actions: WorkspaceAction[] = []
    const chat = new ChatWorkspace(screen.renderer, sessions, iconSet(undefined), action => actions.push(action))
    chat.visible = chat.hasFocus = true
    screen.renderer.root.add(chat)
    const render = async () => {
      await screen.renderOnce()
      await screen.renderOnce()
      return chat.getChildren().filter((v): v is ImageRenderable =>
        v instanceof ImageRenderable && !!v.source && v.width === 6 && v.height === 1)
    }
    expect(await render()).toHaveLength(0)
    const rows = screen.captureCharFrame().split("\n")
    const hover = async (text: string) => {
      const y = rows.findIndex(row => row.includes(text))
      await screen.mockMouse.moveTo(rows[y]!.indexOf(text), y)
      return render()
    }
    const userTools = await hover("question")
    expect(userTools).toHaveLength(1)
    const tools = (await hover("more lines"))[0]!
    expect(tools).toBe(userTools[0]!)
    expect(rows[tools.y]).toContain("answer")
    await screen.mockMouse.moveTo(tools.x + 1, tools.y)
    expect(await render()).toHaveLength(1)
    await screen.mockMouse.click(tools.x + 1, tools.y)
    await screen.mockMouse.click(tools.x + 4, tools.y)
    expect(actions).toEqual([{ message: "copy", entry: entries[1]! }, { message: "add", entry: entries[1]! }])
    await screen.mockMouse.moveTo(1, 23)
    expect(await render()).toHaveLength(0)
  } finally {
    await screen.dispose()
  }
})
