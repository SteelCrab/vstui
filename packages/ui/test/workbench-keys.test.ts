import { describe, expect, test } from "bun:test"
import type { BufferState } from "@vstui/protocol"
import { compileBindings, defaultBindings } from "../src/keybindings"
import { keysString, parseKeys } from "../src/keys"
import { bindingFilter, contextKeys, keybindingErrors, KeyRecorder, recordedEntries, shortcutItems, type ContextSource } from "../src/workbench-keys"

const tab = { path: "/w/src/main.rs", language: "rust", readOnly: false, cursorCount: 1, frame: { lines: [{ selections: [] }] } } as unknown as BufferState

function source(over: Partial<ContextSource> = {}): ContextSource {
  return {
    focus: "editor",
    pickerOpen: false,
    sidebarOpen: true,
    sidebarView: "explorer",
    sidebarTextInput: false,
    findOpen: false,
    panelOpen: false,
    panelView: null,
    terminalCount: 0,
    suggestOpen: false,
    renameOpen: false,
    hoverOpen: false,
    trusted: true,
    tab,
    settings: {},
    extra: new Map(),
    platform: "linux",
    ...over,
  }
}

describe("context keys", () => {
  test("line deletion applies only to the chat draft and never to the editor, picker or shell", () => {
    const { bindings } = compileBindings(defaultBindings(), [], [])
    const keys = bindings.filter(binding => binding.command === "vstui.chat.deleteLine")
    expect(keys.map(binding => keysString(binding.keys))).toEqual(["ctrl+d", "ctrl+shift+k"])
    const chat = { focus: "chat", chatInputFocus: true } as const
    const enabled = (over: Partial<ContextSource>, terminal = false) =>
      keys.filter(bindingFilter(contextKeys(source(over)), !!over.pickerOpen, terminal))
    expect(enabled(chat)).toHaveLength(2)
    expect(enabled(chat, true)).toHaveLength(0)
    expect(enabled({ ...chat, pickerOpen: true })).toHaveLength(0)
    expect(enabled({ ...chat, chatInputFocus: false })).toHaveLength(0)
    expect(enabled({ focus: "editor" })).toHaveLength(0)
    expect(enabled({ focus: "git" })).toHaveLength(0)
  })

  test("editorLangId is the language id of the tab, plaintext without one", () => {
    expect(contextKeys(source({ tab: { ...tab, path: "/w/a.tsx", language: "typescriptreact" } }))("editorLangId")).toBe("typescriptreact")
    expect(contextKeys(source({ tab: { ...tab, path: "/w/notes", language: undefined } }))("editorLangId")).toBe("plaintext")
    expect(contextKeys(source({ tab: null }))("editorLangId")).toBeUndefined()
  })

  test("the editor's keys", () => {
    const get = contextKeys(source())
    expect([get("editorTextFocus"), get("editorFocus"), get("textInputFocus"), get("inputFocus")]).toEqual([true, true, true, false])
    expect([get("editorLangId"), get("resourceExtname"), get("resourceFilename"), get("editorReadonly")]).toEqual(["rust", ".rs", "main.rs", false])
    expect([get("editorHasSelection"), get("editorHasMultipleSelections")]).toEqual([false, false])
    const many = { ...tab, cursorCount: 2, frame: { lines: [{ selections: [{ start: 0, end: 2 }] }] } } as unknown as BufferState
    const g2 = contextKeys(source({ tab: many }))
    expect([g2("editorHasSelection"), g2("editorHasMultipleSelections")]).toEqual([true, true])
  })

  test("snippet mode and running tasks; Tab moves between stops only in snippet mode, after the completion list", () => {
    const inSnippet = { ...tab, snippet: { stop: 1, hasNext: true, hasPrev: false, choices: null } } as unknown as BufferState
    const get = contextKeys(source({ tab: inSnippet, taskRunning: true }))
    expect([get("inSnippetMode"), get("hasNextTabstop"), get("hasPrevTabstop"), get("taskRunning")]).toEqual([true, true, false, true])
    const plain = contextKeys(source())
    expect([plain("inSnippetMode"), plain("hasNextTabstop"), plain("taskRunning")]).toEqual([false, false, false])
    const { bindings } = compileBindings(defaultBindings(), [], [])
    const tabCommand = (over: Partial<ContextSource>) => {
      const filter = bindingFilter(contextKeys(source(over)), false)
      return bindings.filter((b) => keysString(b.keys) === "tab" && filter(b)).at(-1)?.command
    }
    expect(tabCommand({ tab: inSnippet })).toBe("jumpToNextSnippetPlaceholder")
    expect(tabCommand({ tab })).toBe("tab")
    expect(tabCommand({ tab: inSnippet, suggestOpen: true })).toBe("tab")
  })

  test("editor.tabCompletion: Tab runs insertBestCompletion only at the end of a word with it on", () => {
    const at = (text: string, col: number) =>
      ({ ...tab, frame: { top: 0, left: 0, lineCount: 1, lines: [{ number: 1, text, selections: [] }], cursors: [{ row: 0, col, primary: true }] } }) as unknown as BufferState
    const { bindings } = compileBindings(defaultBindings(), [], [])
    const tabCommand = (over: Partial<ContextSource>) => {
      const filter = bindingFilter(contextKeys(source(over)), false)
      return bindings.filter((b) => keysString(b.keys) === "tab" && filter(b)).at(-1)?.command
    }
    const on = { "editor.tabCompletion": "on" }
    expect(contextKeys(source({ tab: at("x log", 5) }))("atEndOfWord")).toBe(true)
    expect(contextKeys(source({ tab: at("x log", 2) }))("atEndOfWord")).toBe(false)
    expect(contextKeys(source({ tab: at("x lo g", 4) }))("atEndOfWord")).toBe(true)
    expect(contextKeys(source({ tab: at("x log", 3) }))("atEndOfWord")).toBe(false)
    expect(tabCommand({ tab: at("x log", 5), settings: on })).toBe("insertBestCompletion")
    expect(tabCommand({ tab: at("x log", 5), settings: { "editor.tabCompletion": "onlySnippets" } })).toBe("insertBestCompletion")
    // Off, or not after a word: the plain Tab, with no request.
    expect(tabCommand({ tab: at("x log", 5), settings: { "editor.tabCompletion": "off" } })).toBe("tab")
    expect(tabCommand({ tab: at("x log", 2), settings: on })).toBe("tab")
    expect(tabCommand({ tab: at("x log", 5), settings: on, suggestOpen: true })).toBe("tab")
  })

  test("a focused Markdown preview: markdownPreviewFocus and its webview id, and no text editor", () => {
    const get = contextKeys(source({ tab: null, preview: { locked: false } }))
    expect([get("markdownPreviewFocus"), get("activeWebviewPanelId"), get("editorTextFocus"), get("editorLangId")]).toEqual([true, "markdown.preview", false, undefined])
    const sidebar = contextKeys(source({ tab: null, preview: { locked: true }, focus: "sidebar" }))
    expect([sidebar("markdownPreviewFocus"), sidebar("activeWebviewPanelId")]).toEqual([false, "markdown.preview"])
    expect(contextKeys(source({ tab: null, preview: { locked: false }, pickerOpen: true }))("markdownPreviewFocus")).toBe(false)
    expect(contextKeys(source())("markdownPreviewFocus")).toBe(false)
    expect(contextKeys(source())("activeWebviewPanelId")).toBeUndefined()
  })

  test("the active editor's keys: editorIsOpen, activeEditor, resourceLangId", () => {
    const file = contextKeys(source({ editorOpen: true }))
    expect([file("editorIsOpen"), file("activeEditor"), file("resourceLangId")]).toEqual([true, "workbench.editors.files.textFileEditor", "rust"])
    const output = contextKeys(source({ editorOpen: true, tab: { ...tab, isVirtual: true } as BufferState }))
    expect(output("activeEditor")).toBe("workbench.editors.textResourceEditor")
    const preview = contextKeys(source({ editorOpen: true, tab: null, preview: { locked: false } }))
    expect([preview("editorIsOpen"), preview("activeEditor"), preview("resourceLangId")]).toEqual([true, "WebviewEditor", undefined])
    // The welcome page: no editor at all.
    const none = contextKeys(source({ tab: null }))
    expect([none("editorIsOpen"), none("activeEditor"), none("resourceLangId")]).toEqual([false, undefined, undefined])
  })

  test("the window's keys: one workspace folder, remoteName, Go Back and Go Forward", () => {
    const local = contextKeys(source())
    expect([local("workspaceFolderCount"), local("remoteName"), local("canNavigateBack"), local("canNavigateForward")]).toEqual([1, "", false, false])
    const remote = contextKeys(source({ remote: true, navigate: { back: true, forward: false } }))
    expect([remote("remoteName"), remote("canNavigateBack"), remote("canNavigateForward")]).toEqual(["ssh-remote", true, false])
  })

  test("no editor has focus on the welcome page", () => {
    const get = contextKeys(source({ tab: null }))
    expect([get("editorTextFocus"), get("editorFocus"), get("textInputFocus"), get("editorLangId")]).toEqual([false, false, false, undefined])
  })

  test("text fields outside the editor have text input focus", () => {
    const find = contextKeys(source({ focus: "find", findOpen: true }))
    expect([find("textInputFocus"), find("inputFocus"), find("editorTextFocus")]).toEqual([true, true, false])
    const field = contextKeys(source({ focus: "sidebar", sidebarView: "scm", sidebarTextInput: true }))
    expect([field("textInputFocus"), field("inputFocus")]).toEqual([true, true])
    const list = contextKeys(source({ focus: "sidebar", sidebarView: "search", sidebarTextInput: false }))
    expect([list("textInputFocus"), list("inputFocus")]).toEqual([false, false])
    const tree = contextKeys(source({ focus: "sidebar" }))
    expect([tree("textInputFocus"), tree("inputFocus")]).toEqual([false, false])
  })

  test("the sidebar's keys", () => {
    const get = contextKeys(source({ focus: "sidebar", sidebarView: "explorer" }))
    expect([get("sideBarVisible"), get("sideBarFocus"), get("explorerViewletVisible"), get("filesExplorerFocus"), get("editorTextFocus")]).toEqual([true, true, true, true, false])
    expect(get("activeViewlet")).toBe("workbench.view.explorer")
    expect(get("view")).toBe("workbench.explorer.fileView")
    const search = contextKeys(source({ focus: "sidebar", sidebarView: "search", sidebarTextInput: true }))
    expect([search("searchViewletVisible"), search("inputFocus"), search("activeViewlet")]).toEqual([true, true, "workbench.view.search"])
    const hidden = contextKeys(source({ sidebarOpen: false }))
    expect([hidden("sideBarVisible"), hidden("activeViewlet")]).toEqual([false, undefined])
  })

  test("the find widget, the picker and the platform", () => {
    const find = contextKeys(source({ focus: "find", findOpen: true }))
    expect([find("findWidgetVisible"), find("editorFocus"), find("editorTextFocus"), find("inputFocus")]).toEqual([true, true, false, true])
    const picker = contextKeys(source({ pickerOpen: true }))
    expect([picker("inQuickOpen"), picker("editorTextFocus"), picker("inputFocus")]).toEqual([true, false, true])
    const mac = contextKeys(source({ platform: "darwin" }))
    expect([mac("isMac"), mac("isLinux"), mac("isWindows")]).toEqual([true, false, false])
    expect([contextKeys(source())("panelFocus"), contextKeys(source())("terminalFocus"), contextKeys(source())("suggestWidgetVisible")]).toEqual([false, false, false])
  })

  test("the panel, the terminal, the language widgets and trust", () => {
    const closed = contextKeys(source())
    expect([closed("panelVisible"), closed("panelFocus"), closed("terminalFocus"), closed("terminalIsOpen"), closed("activePanel")]).toEqual([false, false, false, false, undefined])
    const term = contextKeys(source({ focus: "panel", panelOpen: true, panelView: "terminal", terminalCount: 2 }))
    expect([term("panelVisible"), term("panelFocus"), term("terminalFocus"), term("terminalIsOpen"), term("problemFocus")]).toEqual([true, true, true, true, false])
    expect([term("activePanel"), term("editorTextFocus"), term("editorFocus")]).toEqual(["terminal", false, false])
    const problems = contextKeys(source({ focus: "panel", panelOpen: true, panelView: "problems" }))
    expect([problems("problemFocus"), problems("terminalFocus"), problems("activePanel")]).toEqual([true, false, "workbench.panel.markers"])
    const shown = contextKeys(source({ panelOpen: true, panelView: "terminal", terminalCount: 1 }))
    expect([shown("panelVisible"), shown("panelFocus"), shown("terminalFocus"), shown("editorTextFocus")]).toEqual([true, false, false, true])
    const widgets = contextKeys(source({ suggestOpen: true, renameOpen: true, hoverOpen: true, trusted: false }))
    expect([widgets("suggestWidgetVisible"), widgets("renameInputVisible"), widgets("editorHoverVisible"), widgets("isWorkspaceTrusted")]).toEqual([true, true, true, false])
    expect(contextKeys(source())("isWorkspaceTrusted")).toBe(true)
  })

  test("config keys, setContext keys and unknown keys", () => {
    const get = contextKeys(source({ settings: { "editor.tabSize": 2 }, extra: new Map<string, unknown>([["myExt.on", true], ["editorTextFocus", false]]) }))
    expect(get("config.editor.tabSize")).toBe(2)
    expect(get("myExt.on")).toBe(true)
    expect(get("editorTextFocus")).toBe(true)
    expect(get("nothing")).toBeUndefined()
  })
})

describe("keyboard shortcuts", () => {
  const { bindings } = compileBindings(defaultBindings(), [{ key: "alt+h", command: "hello.say" }], [{ key: "ctrl+e", command: "workbench.action.quickOpen" }])
  const items = shortcutItems(bindings, [{ id: "hello.say", title: "Hello: Say" }])

  test("one row per binding, with key, when and source; commands without keys too", () => {
    const quick = items.filter((i) => i.label === "Go to File")
    expect(quick.map((i) => i.keys)).toEqual(["Ctrl+E", "Ctrl+P"])
    expect(quick[0]!.detail).toBe("workbench.action.quickOpen  User")
    const focus = items.find((i) => i.label === "View: Focus into Primary Side Bar" && i.keys === "Ctrl+E")!
    expect(focus.detail).toBe("workbench.action.focusSideBar  when: !sideBarFocus  Default")
    expect(items.find((i) => i.label === "Hello: Say")).toMatchObject({ keys: "Alt+H", detail: "hello.say  Extension" })
    expect(items.find((i) => i.label === "Preferences: Open User Settings (JSON)")?.keys).toBeUndefined()
    expect(items.some((i) => i.label === "cursorLeft" && i.keys === "Left")).toBe(true)
  })

  test("the list has every command, also those the palette leaves out", () => {
    expect(items.some((i) => i.label === "Terminal: Send Custom Sequence to Terminal")).toBe(true)
    expect(items.some((i) => i.label === "Markdown: Toggle Preview Locking")).toBe(true)
    expect(items.some((i) => i.label === "Debug: Continue" && i.keys === "F5")).toBe(true)
  })

  test("a recorded key replaces the one of the row: the old one is removed first", () => {
    const row = items.find((i) => i.label === "Go to File" && i.keys === "Ctrl+P")!
    expect(recordedEntries(row.id, parseKeys("ctrl+k ctrl+o")!)).toEqual([
      { key: "ctrl+p", command: "-workbench.action.quickOpen", when: null, args: null },
      { key: "ctrl+k ctrl+o", command: "workbench.action.quickOpen", when: null, args: null },
    ])
    const focus = items.find((i) => i.label === "View: Focus into Primary Side Bar" && i.keys === "Ctrl+E")!
    expect(recordedEntries(focus.id, parseKeys("alt+e")!)[1]).toEqual({ key: "alt+e", command: "workbench.action.focusSideBar", when: "!sideBarFocus", args: null })
    const none = items.find((i) => i.label === "Preferences: Open User Settings (JSON)")!
    expect(recordedEntries(none.id, parseKeys("f9")!)).toEqual([{ key: "f9", command: "workbench.action.openSettingsJson", when: null, args: null }])
  })

  test("the recorder keeps a key or a chord of two", () => {
    const r = new KeyRecorder()
    expect(r.label()).toBe("")
    r.press(parseKeys("ctrl+k")![0]!)
    r.press(parseKeys("ctrl+s")![0]!)
    expect(r.label()).toBe("Ctrl+K Ctrl+S")
    r.press(parseKeys("f2")![0]!)
    expect(r.label()).toBe("F2")
    expect(r.keys).toEqual(parseKeys("f2")!)
  })
})

describe("which bindings apply", () => {
  const { bindings } = compileBindings(defaultBindings(), [{ key: "alt+h", command: "hello.say" }, { key: "alt+w", command: "hello.when", when: "myExt.on" }], [])
  const find = (command: string) => bindings.find((b) => b.command === command)!

  test("when clauses are tested against the context keys", () => {
    const editor = bindingFilter(contextKeys(source()), false)
    expect(editor(find("undo"))).toBe(true)
    expect(editor(find("workbench.action.focusActiveEditorGroup"))).toBe(false)
    expect(bindingFilter(contextKeys(source({ focus: "sidebar" })), false)(find("undo"))).toBe(false)
  })

  test("extensions' keys apply in the editor only, with their own when clause", () => {
    expect(bindingFilter(contextKeys(source()), false)(find("hello.say"))).toBe(true)
    expect(bindingFilter(contextKeys(source({ focus: "find", findOpen: true })), false)(find("hello.say"))).toBe(false)
    expect(bindingFilter(contextKeys(source()), false)(find("hello.when"))).toBe(false)
    const on = contextKeys(source({ extra: new Map([["myExt.on", true]]) }))
    expect(bindingFilter(on, false)(find("hello.when"))).toBe(true)
  })

  test("with the picker open only the keys that open it again or quit apply", () => {
    const get = contextKeys(source({ pickerOpen: true }))
    expect(bindingFilter(get, true)(find("workbench.action.showCommands"))).toBe(true)
    expect(bindingFilter(get, true)(find("workbench.action.quit"))).toBe(true)
    expect(bindingFilter(get, true)(find("workbench.action.files.save"))).toBe(false)
  })

  test("with the picker open, the user's keys whose when clause holds there apply too", () => {
    const user = [
      { key: "ctrl+j", command: "workbench.action.quickOpenSelectNext", when: "inQuickOpen" },
      { key: "ctrl+k", command: "workbench.action.quickOpenSelectPrevious" },
      { key: "ctrl+g", command: "workbench.action.files.save", when: "editorTextFocus" },
    ]
    const own = compileBindings(defaultBindings(), [], user).bindings
    const get = contextKeys(source({ pickerOpen: true }))
    const applies = (command: string) => own.filter((b) => b.command === command).some(bindingFilter(get, true))
    expect(applies("workbench.action.quickOpenSelectNext")).toBe(true)
    // The picker's own commands apply with or without a when clause.
    expect(applies("workbench.action.quickOpenSelectPrevious")).toBe(true)
    expect(own.filter((b) => keysString(b.keys) === "ctrl+g").some(bindingFilter(get, true))).toBe(false)
  })
})

describe("keys a focused terminal keeps", () => {
  const user = [
    { key: "ctrl+t", command: "workbench.action.terminal.focusNext", when: "terminalFocus" },
    { key: "ctrl+g", command: "workbench.action.quickOpen" },
    { key: "ctrl+y", command: "workbench.action.terminal.toggleTerminal" },
  ]
  const { bindings } = compileBindings(defaultBindings(), [{ key: "alt+h", command: "hello.say" }], user)
  const get = contextKeys(source({ focus: "panel", panelOpen: true, panelView: "terminal", terminalCount: 1 }))
  const keeps = bindingFilter(get, false, true)
  const kept = (keys: string) => bindings.filter((b) => keysString(b.keys) === keys).some(keeps)

  test("the terminal's own commands, the palette and quit", () => {
    for (const keys of ["ctrl+`", "ctrl+shift+`", "f1", "ctrl+shift+p", "ctrl+j", "ctrl+shift+m", "ctrl+q"]) expect(kept(keys), keys).toBe(true)
  })

  test("other keys go to the shell", () => {
    for (const keys of ["ctrl+p", "ctrl+c", "ctrl+w", "f12", "ctrl+k ctrl+s", "ctrl+k ctrl+i", "ctrl+z", "alt+h", "ctrl+g"]) expect(kept(keys), keys).toBe(false)
  })

  test("a user key with a when clause that holds in the terminal, and the user's keys for kept commands", () => {
    expect(kept("ctrl+t")).toBe(true)
    expect(kept("ctrl+y")).toBe(true)
    // The terminal override leaves the editor's default binding intact.
    const editor = bindingFilter(contextKeys(source()), false, false)
    const commands = bindings.filter(b => keysString(b.keys) === "ctrl+t" && editor(b)).map(b => b.command)
    expect(commands).toEqual(["workbench.action.showAllSymbols"])
  })
})

test("keybindings errors are shown without the file's path", () => {
  const state = { path: "/c/keybindings.json", entries: [], errors: ['/c/keybindings.json: line 2: "key" is missing'] }
  expect(keybindingErrors(state, ['"ctrl+x+y" is not a key'])).toEqual(['Keybindings: line 2: "key" is missing', 'Keybindings: "ctrl+x+y" is not a key'])
})

