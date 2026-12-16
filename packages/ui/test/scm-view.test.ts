import { describe, expect, test } from "bun:test"
import type { ChangeKind, ScmChange, ScmRepo, ScmStatus } from "@vstui/protocol"
import type { KeyInput } from "../src/keymap"
import {
  badgeCount,
  branchLabel,
  changeLetter,
  decorations,
  discardQuestion,
  ScmModel,
  type ScmRow,
} from "../src/scm-view"

function key(name: string, mods: Partial<KeyInput> = {}): KeyInput {
  return { name, sequence: name.length === 1 ? name : "", ctrl: false, shift: false, meta: false, option: false, ...mods }
}

const c = (path: string, kind: ChangeKind = "modified", origPath: string | null = null): ScmChange => ({ path, kind, origPath })

function repo(over: Partial<ScmRepo> = {}): ScmRepo {
  return { root: "/r", branch: "main", upstream: null, ahead: 0, behind: 0, merge: [], staged: [], changes: [], truncated: false, ...over }
}

const status = (over: Partial<ScmRepo> = {}): ScmStatus => ({ repo: repo(over), gitMissing: false })

function model(over: Partial<ScmRepo> = {}): ScmModel {
  const m = new ScmModel()
  m.setStatus(status(over))
  return m
}

const describeRow = (r: ScmRow | undefined) =>
  !r ? "none" : r.kind === "group" ? `[${r.group} ${r.count}${r.collapsed ? " folded" : ""}]` : `${r.group}:${r.change.path}`

/** A model with the list focused on row `selected`. */
function inList(over: Partial<ScmRepo>, selected: number): ScmModel {
  const m = model(over)
  m.field = "list"
  m.selected = selected
  return m
}

describe("ScmModel rows", () => {
  test("merge, staged and changes in that order, empty groups left out", () => {
    const m = model({ staged: [c("a")], changes: [c("b"), c("n", "untracked")], merge: [c("m", "conflict")] })
    expect(m.rows().map(describeRow)).toEqual([
      "[merge 1]",
      "merge:m",
      "[staged 1]",
      "staged:a",
      "[changes 2]",
      "changes:b",
      "changes:n",
    ])
    expect(model({ changes: [c("b")] }).rows().map(describeRow)).toEqual(["[changes 1]", "changes:b"])
    expect(model().rows()).toEqual([])
  })

  test("Enter on a group folds it; Left and Right fold and unfold", () => {
    const m = inList({ changes: [c("b"), c("n")] }, 0)
    expect(m.key(key("return"))).toBeNull()
    expect(m.rows().map(describeRow)).toEqual(["[changes 2 folded]"])
    m.key(key("right"))
    expect(m.rows().length).toBe(3)
    m.selected = 2
    m.key(key("left"))
    expect(m.selected).toBe(0)
    m.key(key("left"))
    expect(m.rows().map(describeRow)).toEqual(["[changes 2 folded]"])
  })

  test("a group row targets all its changes, a file row one", () => {
    const m = inList({ changes: [c("b"), c("n")] }, 0)
    expect(m.targets()).toEqual({ group: "changes", changes: [c("b"), c("n")] })
    m.selected = 2
    expect(m.targets()).toEqual({ group: "changes", changes: [c("n")] })
  })

  test("actions per group, left to right", () => {
    const m = model({ merge: [c("m", "conflict")], staged: [c("a")], changes: [c("b")] })
    const actions = m.rows().map((r) => `${describeRow(r)} ${m.actions(r).join(",")}`)
    expect(actions).toEqual([
      "[merge 1] stage",
      "merge:m stage",
      "[staged 1] unstage",
      "staged:a unstage",
      "[changes 1] discard,stage",
      "changes:b discard,stage",
    ])
  })
})

describe("ScmModel keys", () => {
  test("Enter in the message commits; other keys edit it; Down goes to the list", () => {
    const m = model({ changes: [c("b")] })
    expect(m.field).toBe("message")
    expect(m.key(key("x"))).toBeNull()
    expect(m.message.text).toBe("x")
    expect(m.key(key("return"))).toBe("commit")
    m.key(key("down"))
    expect(m.field).toBe("list")
  })

  test("Up on the first row goes back to the message", () => {
    const m = inList({ changes: [c("b")] }, 1)
    m.key(key("up"))
    expect(m.selected).toBe(0)
    m.key(key("up"))
    expect(m.field).toBe("message")
  })

  test("Tab moves between the message and the list", () => {
    const m = model({ changes: [c("b")] })
    m.key(key("tab"))
    expect(m.field).toBe("list")
    m.key(key("tab", { shift: true }))
    expect(m.field).toBe("message")
    const empty = model()
    empty.key(key("tab"))
    expect(empty.field).toBe("message")
  })

  test("Space stages or unstages; Delete and Backspace discard only in Changes", () => {
    const m = inList({ staged: [c("a")], changes: [c("b")] }, 3)
    expect(describeRow(m.current())).toBe("changes:b")
    expect(m.key(key("space"))).toBe("toggleStage")
    expect(m.key(key("delete"))).toBe("discard")
    expect(m.key(key("backspace"))).toBe("discard")
    m.selected = 1
    expect(m.key(key("delete"))).toBeNull()
    expect(m.key(key("space"))).toBe("toggleStage")
  })

  test("Enter on a file opens it; Escape closes the view", () => {
    const m = inList({ changes: [c("b")] }, 1)
    expect(m.key(key("return"))).toBe("open")
    expect(m.key(key("escape"))).toBe("close")
    m.field = "message"
    expect(m.key(key("escape"))).toBe("close")
  })

  test("without a repository Enter initializes one; without git nothing", () => {
    const m = new ScmModel()
    m.setStatus({ repo: null, gitMissing: false })
    expect(m.key(key("return"))).toBe("init")
    m.setStatus({ repo: null, gitMissing: true })
    expect(m.key(key("return"))).toBeNull()
  })
})

describe("ScmModel.setStatus", () => {
  test("keeps the selected file when rows move", () => {
    const m = inList({ changes: [c("a"), c("b"), c("c")] }, 2)
    m.setStatus(status({ staged: [c("x")], changes: [c("a"), c("b"), c("c")] }))
    expect(describeRow(m.current())).toBe("changes:b")
  })

  test("a file that left its group hands the selection to the next one, else the one before", () => {
    const m = inList({ changes: [c("a"), c("b"), c("c")] }, 1)
    m.setStatus(status({ staged: [c("a")], changes: [c("b"), c("c")] }))
    expect(describeRow(m.current())).toBe("changes:b")
    const last = inList({ changes: [c("a"), c("b")] }, 2)
    last.setStatus(status({ staged: [c("b")], changes: [c("a")] }))
    expect(describeRow(last.current())).toBe("changes:a")
  })

  test("no rows left: focus goes back to the message", () => {
    const m = inList({ changes: [c("a")] }, 1)
    m.setStatus(status())
    expect(m.field).toBe("message")
  })
})

describe("helpers", () => {
  test("changeLetter", () => {
    const kinds: ChangeKind[] = ["modified", "added", "deleted", "renamed", "copied", "typeChanged", "untracked", "conflict"]
    expect(kinds.map(changeLetter).join("")).toBe("MADRCTU!")
  })

  test("discardQuestion", () => {
    expect(discardQuestion([c("a.rs", "untracked")])).toBe("Press Delete again to delete untracked file a.rs.")
    expect(discardQuestion([c("src/a.rs")])).toBe("Press Delete again to discard changes in a.rs.")
    expect(discardQuestion([c("a"), c("b"), c("n", "untracked")])).toBe(
      "Press Delete again to discard 2 changes and delete 1 untracked file.",
    )
    expect(discardQuestion([c("n", "untracked"), c("m", "untracked")])).toBe("Press Delete again to delete 2 untracked files.")
  })

  test("branchLabel", () => {
    expect(branchLabel(repo(), "@")).toBe("@ main")
    expect(branchLabel(repo({ ahead: 2, behind: 1 }), "@")).toBe("@ main ↓1 ↑2")
    expect(branchLabel(repo({ ahead: 3 }), "@")).toBe("@ main ↓0 ↑3")
  })

  test("badgeCount counts every entry", () => {
    expect(badgeCount(null)).toBe(0)
    expect(badgeCount({ repo: null, gitMissing: false })).toBe(0)
    expect(badgeCount(status({ staged: [c("a")], changes: [c("a"), c("b")] }))).toBe(3)
  })

  test("decorations: files, folders, priority, NFC keys", () => {
    const korean = "한글.txt".normalize("NFD")
    const d = decorations(
      status({
        staged: [c("src/a.rs", "added")],
        changes: [c("src/a.rs", "modified"), c("b.txt", "untracked"), c(`k/${korean}`, "untracked")],
        merge: [c("x/y/m.txt", "conflict")],
      }),
    )
    expect(d.get("/r/src/a.rs")).toBe("modified")
    expect(d.get("/r/b.txt")).toBe("untracked")
    expect(d.get("/r/src")).toBe("modified")
    expect(d.get("/r/x/y/m.txt")).toBe("conflict")
    expect(d.get("/r/x")).toBe("conflict")
    expect(d.get("/r/x/y")).toBe("conflict")
    expect(d.get("/r/k/한글.txt".normalize("NFC"))).toBe("untracked")
    expect(d.has("/r")).toBe(false)
    expect(decorations(null).size).toBe(0)
  })

  test("a folder with a conflict anywhere below is a conflict", () => {
    const d = decorations(status({ merge: [c("x/m.txt", "conflict")], changes: [c("x/a.txt")] }))
    expect(d.get("/r/x")).toBe("conflict")
  })
})
