import { expect, test } from "bun:test"
import type { SignatureHelpResult } from "@vstui/protocol"
import { CodeActionMenuModel, bulbActions, kindIn } from "../src/code-actions"
import { width } from "../src/draw"
import type { KeyInput } from "../src/keymap"
import { saveActions } from "../src/language-actions"
import { SignatureHelpModel, signatureView } from "../src/signature-help"

function key(name: string, meta = false): KeyInput {
  return { name, sequence: "", ctrl: false, shift: false, meta, option: false }
}

test("groups keep original indices and a disabled fix cannot be applied", () => {
  const menu = new CodeActionMenuModel()
  const actions = [
    { title: "Extract", kind: "refactor.extract", preferred: false },
    { title: "Fix", kind: "quickfix", preferred: false, disabled: "read only" },
    { title: "Import", kind: "source.organizeImports", preferred: false },
    { title: "Better", kind: "quickfix", preferred: true },
  ]
  menu.show(1, actions, { row: 0, col: 0 })
  expect(menu.rows.flatMap(r => r.kind === "action" ? [r.index] : [])).toEqual([3, 1, 0, 2])
  expect(menu.current()?.index).toBe(3)
  menu.key(key("down"))
  expect(menu.current()?.action.disabled).toBe("read only")
  expect(menu.key(key("return"))).not.toBe("apply")
  menu.key(key("down"))
  expect(menu.current()?.index).toBe(0)
  expect(menu.key(key("return"))).toBe("apply")
  menu.key(key("escape"))
  expect(menu.open).toBe(false)
  expect(bulbActions(actions).map(a => a.title)).toEqual(["Better"])
})

test("save actions respect excluded sub-kinds and legacy booleans, and run fixAll first", () => {
  expect(saveActions({
    "source.organizeImports": true, "source.fixAll": "always", "source.fixAll.lint": "explicit",
    "source.fixAll.other": false, quickfix: "never", "quickfix.hidden": "explicit",
  })).toEqual({ kinds: ["source.fixAll", "source.organizeImports"], excluded: ["source.fixAll.other", "quickfix"] })
  expect(kindIn("source.fixAll.other", "source.fixAll")).toBe(true)
  expect(kindIn("source.fixAllExtra", "source.fixAll")).toBe(false)
  expect(saveActions(undefined).kinds).toEqual([])
})

const help: SignatureHelpResult = {
  signatures: [
    { label: "함수(가나다,  다음)", parameters: [{ start: 3, end: 6 }, { start: 9, end: 11, documentation: { text: "**argument**", markdown: true } }] },
    { label: "call()", parameters: [] },
  ],
  activeSignature: 0,
  activeParameter: 1,
}

test("signature help preserves wide parameter offsets across spaces and wrapping", () => {
  for (const max of [16, 80]) {
    const view = signatureView(help, 0, max)!
    expect(view.counter).toBe("1/2")
    expect(view.label.flat().filter(p => p.active).map(p => p.text).join("")).toBe("다음")
    expect(view.docs[0]?.text).toBe("argument")
    for (const line of view.label) expect(width(line.map(p => p.text).join(""))).toBeLessThanOrEqual(max)
  }
})

test("signature help lets completion take plain arrows and Escape, and respects cycle", () => {
  const hints = new SignatureHelpModel()
  hints.show(2, help, { row: 1, col: 0 })
  expect(hints.key(key("down"), true)).toBe(false)
  expect(hints.key(key("up", true), true)).toBe(true)
  expect(hints.index).toBe(1)
  expect(hints.key(key("escape"), true)).toBe(false)
  hints.cycle = false
  expect(hints.key(key("down"), false)).toBe(true)
  expect(hints.open).toBe(false)
})
