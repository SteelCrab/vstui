import { expect, test } from "bun:test"
import { Conversations } from "../src/agent-workspace"
import { ChatLayout } from "../src/chat-layout"
import { MAX_PANES, resizeSplit, splitLeaf, splitTabs } from "../src/split-tree"

function workspace() {
  const sessions = new Conversations()
  const layout = new ChatLayout(sessions, message => { throw new Error(message) })
  const first = sessions.active
  const add = (sameTab: boolean) => {
    const previous = sessions.active
    if (sameTab) sessions.addAgent("codex")
    else sessions.start("claude", undefined, true)
    layout.started(previous)
    return sessions.active
  }
  const split = () => layout.divide("right", () => { throw new Error("Expected an existing agent") })
  return { sessions, layout, first, add, split }
}

test("two splits show all three agents from the same tab and preserve their sizes on return", () => {
  const { sessions, layout, first, add, split } = workspace()
  const second = add(true)
  const third = add(true)
  const other = add(false)
  layout.select(first)
  split()
  expect(sessions.active).toBe(second)
  split()
  expect(sessions.active).toBe(third)
  expect(sessions.tabs).toEqual([other, third])
  expect(splitTabs(layout.tree)).toEqual([first.layoutId, second.layoutId, third.layoutId])
  layout.tree = resizeSplit(layout.tree, third.layoutId, 35)
  const original = layout.tree
  layout.select(second)
  expect(layout.tree).toBe(original)
  layout.select(other)
  expect(layout.tree).toEqual({ tab: other.layoutId })
  layout.select(second)
  expect(layout.tree).toEqual(original)
  expect(sessions.active).toBe(second)
  layout.single()
  layout.select(other)
  layout.select(second)
  expect(layout.tree).toEqual({ tab: second.layoutId })
})

test("opening and closing a new top tab restores the other tab's split without reopening closed agents", () => {
  const { sessions, layout, first, add, split } = workspace()
  const second = add(true)
  const third = add(true)
  split()
  split()
  const other = add(false)
  expect(layout.tree).toEqual({ tab: other.layoutId })
  layout.close(first)
  expect(sessions.active).toBe(other)
  layout.close(other)
  expect(splitTabs(layout.tree)).toEqual([third.layoutId, second.layoutId])
  expect(sessions.active).toBe(second)
  layout.close(second)
  expect(sessions.active).toBe(third)
  expect(layout.tree).toEqual({ tab: third.layoutId })
})

test("a split starts a new agent in its tab even when another tab has a draft", () => {
  const { sessions, layout, first, add } = workspace()
  first.input.set("private draft")
  const other = add(false)
  layout.divide("down", () => sessions.addAgent("codex"))
  const second = sessions.active
  expect(second.tab).toBe(other.tab)
  expect(second.input.empty).toBe(true)
  expect(splitTabs(layout.tree)).toEqual([other.layoutId, second.layoutId])
  layout.select(first)
  expect(layout.tree).toEqual({ tab: first.layoutId })
  expect(first.input.text).toBe("private draft")
})

test("a new tab isolates older mixed layouts and restores only the returning tab's panes", () => {
  const { layout, first, add, split } = workspace()
  const other = add(false)
  const sibling = add(true)
  split()
  const grouped = layout.tree
  layout.tree = splitLeaf(layout.tree, other.layoutId, first.layoutId, "down")
  const extra = add(false)
  expect(layout.tree).toEqual({ tab: extra.layoutId })
  layout.select(other)
  expect(layout.tree).toEqual(grouped)
  expect(splitTabs(layout.tree)).toEqual([sibling.layoutId, other.layoutId])
  layout.select(first)
  expect(layout.tree).toEqual({ tab: first.layoutId })
})

test("closing a tab's last terminal returns to its own agent", () => {
  const { sessions, layout, first, add } = workspace()
  const other = add(false)
  layout.select(first)
  sessions.addTerminalPane(7)
  const shell = sessions.active
  layout.started(first)
  expect(layout.tree).toEqual({ tab: shell.layoutId })
  layout.select(other)
  layout.select(first)
  expect(sessions.active).toBe(shell)
  layout.close(shell)
  expect(sessions.active).toBe(first)
  expect(layout.tree).toEqual({ tab: first.layoutId })
})

test("a terminal split keeps its owner and closes in the background without affecting the active tab", () => {
  const { sessions, layout, first, add } = workspace()
  add(true)
  layout.divide("down", () => sessions.addTerminalPane(7), true)
  const terminal = sessions.active
  layout.select(first)
  expect(splitTabs(layout.tree)).toEqual([first.layoutId, terminal.layoutId])
  layout.select(terminal)
  const other = add(false)
  expect(layout.tree).toEqual({ tab: other.layoutId })
  layout.select(first)
  expect(splitTabs(layout.tree)).toEqual([first.layoutId, terminal.layoutId])
  layout.select(other)
  layout.close(terminal)
  expect(sessions.active).toBe(other)
  layout.select(first)
  expect(layout.tree).toEqual({ tab: first.layoutId })
})

test("the pane limit blocks new agents until a pane closes", () => {
  const { sessions, layout } = workspace()
  const add = () => layout.divide("right", () => sessions.addAgent("codex"), true)
  for (let i = 1; i < MAX_PANES; i++) add()
  expect(layout.canDivide).toBe(false)
  const active = sessions.active
  add()
  expect(sessions.active).toBe(active)
  expect(sessions.chats).toHaveLength(MAX_PANES)
  layout.close(active)
  expect(layout.canDivide).toBe(true)
  add()
  expect(splitTabs(layout.tree)).toHaveLength(MAX_PANES)
})

test("splitting at the session limit removes only an evicted pane", () => {
  const { sessions, layout, first, add } = workspace()
  for (let i = 1; i < 32; i++) add(false)
  const active = sessions.active
  layout.tree = splitLeaf(layout.tree, active.layoutId, first.layoutId, "left")
  layout.divide("down", () => sessions.addTerminalPane(7), true)
  expect(sessions.chats).not.toContain(first)
  expect(splitTabs(layout.tree)).toEqual([active.layoutId, sessions.active.layoutId])
  expect(sessions.active.workspaceTab).toBe(active.tab)
})
