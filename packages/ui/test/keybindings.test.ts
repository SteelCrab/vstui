import { describe, expect, test } from "bun:test"
import { compileBindings, defaultBindings, KeyResolver, keyLabelOf, type Binding, type EntryLike } from "../src/keybindings"
import { chordOf, parseKeys } from "../src/keys"
import type { KeyInput } from "../src/keymap"
import { evaluate } from "../src/when"

const key = (name: string, mods: Partial<KeyInput> = {}): KeyInput => ({ name, sequence: "", ctrl: false, shift: false, meta: false, option: false, ...mods })

const EDITOR = { editorTextFocus: true, editorFocus: true }

/** What a key runs with the default keys plus `user` and `extension` entries, in a context. */
function resolver(user: EntryLike[] = [], extension: EntryLike[] = []) {
  const { bindings, errors } = compileBindings(defaultBindings(), extension, user)
  const r = new KeyResolver()
  r.bindings = bindings
  const press = (k: KeyInput, ctx: Record<string, unknown> = {}) => {
    const active = (b: Binding) => !b.when || evaluate(b.when, (name) => ctx[name])
    return r.press(chordOf(k)!, active)
  }
  const command = (k: KeyInput, ctx: Record<string, unknown> = {}) => {
    const res = press(k, ctx)
    return res.kind === "run" ? res.binding.command : null
  }
  return { r, bindings, errors, press, command }
}

describe("default keys", () => {
  const { command } = resolver()
  const global: [string, KeyInput, string | null][] = [
    ["save", key("s", { ctrl: true }), "workbench.action.files.save"],
    ["close tab", key("w", { ctrl: true }), "workbench.action.closeActiveEditor"],
    ["quit", key("q", { ctrl: true }), "workbench.action.quit"],
    ["toggle sidebar", key("b", { ctrl: true }), "workbench.action.toggleSidebarVisibility"],
    ["next tab", key("pagedown", { ctrl: true }), "workbench.action.nextEditor"],
    ["previous tab", key("pageup", { ctrl: true }), "workbench.action.previousEditor"],
    ["find", key("f", { ctrl: true }), "actions.find"],
    ["find in files", key("f", { ctrl: true, shift: true }), "workbench.action.findInFiles"],
    ["show explorer", key("e", { ctrl: true, shift: true }), "workbench.view.explorer"],
    ["show source control", key("g", { ctrl: true, shift: true }), "workbench.view.scm"],
    ["show extensions", key("x", { ctrl: true, shift: true }), "workbench.view.extensions"],
    ["Git workspace", key("g", { ctrl: true }), "vstui.git"],
    ["chat workspace", key("l", { ctrl: true }), "vstui.chat"],
    ["open settings", key(",", { ctrl: true }), "workbench.action.openSettings"],
    ["replace", key("h", { ctrl: true }), "editor.action.startFindReplaceAction"],
    ["open chat", key("i", { ctrl: true, meta: true }), "workbench.action.chat.open"],
    ["open chat with option", key("i", { ctrl: true, option: true }), "workbench.action.chat.open"],
    ["find next", key("f3"), "editor.action.nextMatchFindAction"],
    ["find previous", key("f3", { shift: true }), "editor.action.previousMatchFindAction"],
    ["quick open", key("p", { ctrl: true }), "workbench.action.quickOpen"],
    ["command palette", key("p", { ctrl: true, shift: true }), "workbench.action.showCommands"],
    ["command palette with F1", key("f1"), "workbench.action.showCommands"],
    ["plain letter", key("s"), null],
    ["ctrl+c outside the editor", key("c", { ctrl: true }), null],
    ["ctrl+e from the editor", key("e", { ctrl: true }), "workbench.action.focusSideBar"],
  ]
  for (const [name, input, want] of global) test(name, () => expect(command(input)).toBe(want))

  test("ctrl+e from the sidebar focuses the editor", () => {
    expect(command(key("e", { ctrl: true }), { sideBarFocus: true })).toBe("workbench.action.focusActiveEditorGroup")
  })

  const editor: [string, KeyInput, string][] = [
    ["left", key("left"), "cursorLeft"],
    ["shift right", key("right", { shift: true }), "cursorRightSelect"],
    ["option left", key("left", { option: true }), "cursorWordLeft"],
    ["meta right", key("right", { meta: true }), "cursorWordRight"],
    ["ctrl left", key("left", { ctrl: true }), "cursorWordLeft"],
    ["esc b (macOS option+left)", key("b", { meta: true }), "cursorWordLeft"],
    ["home", key("home"), "cursorHome"],
    ["shift end", key("end", { shift: true }), "cursorEndSelect"],
    ["ctrl home", key("home", { ctrl: true }), "cursorTop"],
    ["page down", key("pagedown"), "cursorPageDown"],
    ["undo", key("z", { ctrl: true }), "undo"],
    ["redo", key("y", { ctrl: true }), "redo"],
    ["redo with shift", key("z", { ctrl: true, shift: true }), "redo"],
    ["select all", key("a", { ctrl: true }), "editor.action.selectAll"],
    ["escape", key("escape"), "removeSecondaryCursors"],
    ["add cursor below", key("down", { ctrl: true, option: true }), "editor.action.insertCursorBelow"],
    ["add cursor above", key("up", { ctrl: true, meta: true }), "editor.action.insertCursorAbove"],
    ["copy", key("c", { ctrl: true }), "editor.action.clipboardCopyAction"],
    ["cut", key("x", { ctrl: true }), "editor.action.clipboardCutAction"],
    ["paste", key("v", { ctrl: true }), "editor.action.clipboardPasteAction"],
    ["backspace", key("backspace"), "deleteLeft"],
    ["delete", key("delete"), "deleteRight"],
    ["tab", key("tab"), "tab"],
  ]
  for (const [name, input, want] of editor) test(`editor: ${name}`, () => expect(command(input, EDITOR)).toBe(want))

  test("editor keys need the editor's focus", () => {
    expect(command(key("left"))).toBeNull()
    expect(command(key("z", { ctrl: true }))).toBeNull()
  })

  test("escape closes the find widget before it drops cursors", () => {
    expect(command(key("escape"), { ...EDITOR, findWidgetVisible: true })).toBe("closeFindWidget")
  })
})

describe("chords", () => {
  test("the first key waits for the second", () => {
    const { press } = resolver()
    const first = press(key("k", { ctrl: true }))
    expect(first).toEqual({ kind: "chord", first: parseKeys("ctrl+k")![0]! })
    const second = press(key("t", { ctrl: true }))
    expect(second.kind === "run" && second.binding.command).toBe("workbench.action.selectTheme")
    expect(press(key("k", { ctrl: true })).kind).toBe("chord")
    expect(press(key("s", { ctrl: true }))).toMatchObject({ kind: "run", binding: { command: "workbench.action.openGlobalKeybindings" } })
  })

  test("a second key that is no command ends the chord", () => {
    const { r, press } = resolver()
    press(key("k", { ctrl: true }))
    expect(r.pending).not.toBeNull()
    expect(press(key("x"))).toEqual({ kind: "noCommand", keys: parseKeys("ctrl+k x")! })
    expect(r.pending).toBeNull()
    expect(press(key("s", { ctrl: true })).kind).toBe("run")
  })

  test("a user chord", () => {
    const { press } = resolver([{ key: "ctrl+j ctrl+q", command: "workbench.action.quickOpen" }])
    expect(press(key("j", { ctrl: true })).kind).toBe("chord")
    expect(press(key("q", { ctrl: true }))).toMatchObject({ kind: "run", binding: { command: "workbench.action.quickOpen", source: "user" } })
  })
})

describe("keybindings.json", () => {
  test("a user key wins over the default key", () => {
    const { command } = resolver([{ key: "ctrl+e", command: "workbench.action.quickOpen" }])
    expect(command(key("e", { ctrl: true }))).toBe("workbench.action.quickOpen")
    expect(command(key("p", { ctrl: true }))).toBe("workbench.action.quickOpen")
  })

  test("-command removes a default binding of that key", () => {
    const { command, bindings } = resolver([{ key: "ctrl+p", command: "-workbench.action.quickOpen" }])
    expect(command(key("p", { ctrl: true }))).toBeNull()
    expect(bindings.some((b) => b.command.startsWith("-"))).toBe(false)
    // Without a key every binding of the command goes.
    const all = resolver([{ key: "", command: "-workbench.action.showCommands" }])
    expect(all.command(key("f1"))).toBeNull()
    expect(all.command(key("p", { ctrl: true, shift: true }))).toBeNull()
  })

  test("-command removes only the binding with the same when clause when it has one", () => {
    const { command } = resolver([{ key: "ctrl+e", command: "-workbench.action.focusSideBar", when: "!sideBarFocus" }])
    expect(command(key("e", { ctrl: true }))).toBeNull()
    const other = resolver([{ key: "ctrl+e", command: "-workbench.action.focusSideBar", when: "editorFocus" }])
    expect(other.command(key("e", { ctrl: true }))).toBe("workbench.action.focusSideBar")
  })

  test("later entries win", () => {
    const { command } = resolver([
      { key: "ctrl+e", command: "workbench.action.quickOpen" },
      { key: "ctrl+e", command: "workbench.action.files.save" },
    ])
    expect(command(key("e", { ctrl: true }))).toBe("workbench.action.files.save")
  })

  test("when clauses choose between entries", () => {
    const { command } = resolver([
      { key: "ctrl+e", command: "workbench.action.quickOpen", when: "editorLangId == rust" },
      { key: "ctrl+e", command: "workbench.action.files.save", when: "editorLangId == typescript" },
    ])
    expect(command(key("e", { ctrl: true }), { editorLangId: "rust" })).toBe("workbench.action.quickOpen")
    expect(command(key("e", { ctrl: true }), { editorLangId: "typescript" })).toBe("workbench.action.files.save")
    expect(command(key("e", { ctrl: true }), { editorLangId: "go" })).toBe("workbench.action.focusSideBar")
  })

  test("args go with the binding", () => {
    const { press } = resolver([{ key: "alt+x", command: "type", args: { text: "hi" } }])
    expect(press(key("x", { meta: true }))).toMatchObject({ kind: "run", binding: { command: "type", args: { text: "hi" } } })
  })

  test("bad keys and when clauses are errors; the other entries count", () => {
    const { errors, command } = resolver([
      { key: "ctrl+nosuchkey", command: "a" },
      { key: "ctrl+e", command: "b", when: "a &&" },
      { key: "ctrl+e", command: "workbench.action.quickOpen" },
    ])
    expect(errors).toEqual(["\"ctrl+nosuchkey\" is not a key", "when \"a &&\": the clause ends too soon"])
    expect(command(key("e", { ctrl: true }))).toBe("workbench.action.quickOpen")
  })
})

describe("extension keys", () => {
  test("an extension key works where no built-in key is", () => {
    const { command } = resolver([], [{ key: "alt+x", command: "hello.say" }])
    expect(command(key("x", { meta: true }), EDITOR)).toBe("hello.say")
  })

  test("never take a built-in key", () => {
    const { command } = resolver([], [{ key: "ctrl+s", command: "hello.say" }, { key: "left", command: "hello.left" }])
    expect(command(key("s", { ctrl: true }), EDITOR)).toBe("workbench.action.files.save")
    expect(command(key("left"), EDITOR)).toBe("cursorLeft")
  })

  test("their -command entries remove extension keys only, never a built-in key", () => {
    const ext = [
      { key: "alt+x", command: "hello.say" },
      { key: "alt+x", command: "-hello.say" },
      { key: "ctrl+q", command: "-workbench.action.quit" },
      { key: "", command: "-workbench.action.files.save" },
    ]
    const { command } = resolver([], ext)
    expect(command(key("x", { meta: true }), EDITOR)).toBeNull()
    expect(command(key("q", { ctrl: true }), EDITOR)).toBe("workbench.action.quit")
    expect(command(key("s", { ctrl: true }), EDITOR)).toBe("workbench.action.files.save")
  })

  test("the user's keys win over them and can remove them", () => {
    const user = resolver([{ key: "alt+x", command: "workbench.action.quickOpen" }], [{ key: "alt+x", command: "hello.say" }])
    expect(user.command(key("x", { meta: true }), EDITOR)).toBe("workbench.action.quickOpen")
    const removed = resolver([{ key: "alt+x", command: "-hello.say" }], [{ key: "alt+x", command: "hello.say" }])
    expect(removed.command(key("x", { meta: true }), EDITOR)).toBeNull()
  })
})

test("the palette shows the key that wins: the user's", () => {
  const { bindings } = resolver([{ key: "ctrl+e", command: "workbench.action.files.save" }])
  expect(keyLabelOf(bindings, "workbench.action.files.save")).toBe("Ctrl+E")
  expect(keyLabelOf(bindings, "workbench.action.selectTheme")).toBe("Ctrl+K Ctrl+T")
  expect(keyLabelOf(bindings, "workbench.action.openSettingsJson")).toBeUndefined()
})

test("the palette shows a command's first default key, as VS Code does", () => {
  const { bindings } = resolver()
  expect(keyLabelOf(bindings, "workbench.action.showCommands")).toBe("Ctrl+Shift+P")
  expect(keyLabelOf(bindings, "redo")).toBe("Ctrl+Y")
  expect(keyLabelOf(bindings, "editor.action.insertCursorAbove")).toBe("Ctrl+Alt+Up")
  // A user key comes first; the last user key wins.
  const user = resolver([{ key: "f5", command: "redo" }, { key: "f6", command: "redo" }]).bindings
  expect(keyLabelOf(user, "redo")).toBe("F6")
  // An extension's key shows when there is no other.
  expect(keyLabelOf(resolver([], [{ key: "alt+h", command: "hello.say" }]).bindings, "hello.say")).toBe("Alt+H")
})

test("an extension's -command entry removes a binding instead of binding \"-command\"", () => {
  const { bindings, command } = resolver([], [{ key: "ctrl+p", command: "-workbench.action.quickOpen" }, { key: "alt+q", command: "-hello.old" }])
  expect(bindings.some((b) => b.command.startsWith("-"))).toBe(false)
  // It cannot remove a built-in key.
  expect(command(key("p", { ctrl: true }))).toBe("workbench.action.quickOpen")
})

test("a removal matches a when clause written with other spaces", () => {
  const { command } = resolver([{ key: "ctrl+e", command: "-workbench.action.focusSideBar", when: "!sideBarFocus" }, { key: "ctrl+z", command: "-undo", when: " editorTextFocus " }])
  expect(command(key("e", { ctrl: true }))).toBeNull()
  expect(command(key("z", { ctrl: true }), EDITOR)).toBeNull()
  const spaced = resolver([{ key: "ctrl+x", command: "a", when: "editorTextFocus&&!editorReadonly" }, { key: "ctrl+x", command: "-a", when: "editorTextFocus && ! editorReadonly" }])
  expect(spaced.command(key("x", { ctrl: true }), EDITOR)).toBe("editor.action.clipboardCutAction")
  const quoted = resolver([{ key: "ctrl+x", command: "a", when: "resourceFilename == 'a b'" }, { key: "ctrl+x", command: "-a", when: "resourceFilename == 'ab'" }])
  expect(quoted.bindings.some((b) => b.command === "a")).toBe(true)
})

describe("language, panel and terminal keys", () => {
  const { command } = resolver()
  const cases: [string, KeyInput, string | null][] = [
    ["F12 goes to the definition", key("f12"), "editor.action.revealDefinition"],
    ["Shift+F12 finds references", key("f12", { shift: true }), "editor.action.goToReferences"],
    ["F2 renames", key("f2"), "editor.action.rename"],
    ["Ctrl+Space suggests", key("space", { ctrl: true }), "editor.action.triggerSuggest"],
    ["Shift+Alt+F formats (Kitty)", key("f", { shift: true, meta: true, option: true }), "editor.action.formatDocument"],
    ["Ctrl+Shift+O lists symbols (Kitty)", key("o", { ctrl: true, shift: true }), "workbench.action.gotoSymbol"],
    ["Ctrl+- goes back (Kitty)", key("-", { ctrl: true }), "workbench.action.navigateBack"],
    ["Ctrl+- goes back (legacy Ctrl+_)", key("_", { ctrl: true }), "workbench.action.navigateBack"],
    ["Ctrl+Shift+- goes forward (Kitty)", key("-", { ctrl: true, shift: true }), "workbench.action.navigateForward"],
    ["Ctrl+J toggles the panel", key("j", { ctrl: true }), "workbench.action.togglePanel"],
    ["a line feed does nothing (Shift+Enter in some terminals)", key("linefeed"), null],
    ["Ctrl+Shift+M shows problems (Kitty)", key("m", { ctrl: true, shift: true }), "workbench.actions.view.problems"],
    ["Ctrl+` toggles the terminal", key("`", { ctrl: true }), "workbench.action.terminal.toggleTerminal"],
    ["Ctrl+Shift+` makes a terminal", key("`", { ctrl: true, shift: true }), "workbench.action.terminal.new"],
    ["Ctrl+~ makes a terminal", key("~", { ctrl: true, shift: true }), "workbench.action.terminal.new"],
  ]
  for (const [name, input, want] of cases) test(name, () => expect(command(input, EDITOR)).toBe(want))

  test("Ctrl+K Ctrl+I shows the hover; Ctrl+I may come as Tab", () => {
    for (const second of [key("i", { ctrl: true }), key("tab")]) {
      const r = resolver()
      expect(r.press(key("k", { ctrl: true }), EDITOR).kind).toBe("chord")
      expect(r.command(second, EDITOR)).toBe("editor.action.showHover")
    }
  })
})

describe("Cmd (super)", () => {
  test("a key with Cmd is the key with Ctrl, as `cmd+` in key strings", () => {
    expect(chordOf(key("p", { super: true }))).toEqual(chordOf(key("p", { ctrl: true })))
    const { command } = resolver([{ key: "cmd+g", command: "workbench.action.quickOpen" }])
    expect(command(key("g", { super: true }), EDITOR)).toBe("workbench.action.quickOpen")
    expect(command(key("g"), EDITOR)).toBeNull()
    expect(command(key("s", { super: true }), EDITOR)).toBe("workbench.action.files.save")
  })
})
