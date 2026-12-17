import { afterEach, describe, expect, test } from "bun:test"
import { COMMANDS, commandById, commandItems, commandSpec, localTitle, titleParts } from "../src/commands"
import { setMessages } from "../src/l10n"
import { parseKeys } from "../src/keys"
import { parseWhen } from "../src/when"

const title = (t: string) => COMMANDS.find((c) => c.title === t)

test("every command has a unique VS Code style id, parseable default keys and when clauses", () => {
  const ids = COMMANDS.map((c) => c.id)
  expect(new Set(ids).size).toBe(ids.length)
  for (const c of COMMANDS) {
    for (const k of c.keys ?? []) {
      expect(parseKeys(typeof k === "string" ? k : k.key), c.id).not.toBeNull()
      if (typeof k !== "string") expect("when" in parseWhen(k.when), c.id).toBe(true)
    }
    if (c.when) expect("when" in parseWhen(c.when), c.id).toBe(true)
  }
})

test("VS Code's ids run vstui's actions", () => {
  const cases: [string, unknown][] = [
    ["workbench.action.showCommands", { kind: "commandPalette" }],
    ["workbench.action.quickOpen", { kind: "quickOpen" }],
    ["workbench.action.files.save", { kind: "save" }],
    ["workbench.action.files.saveAll", { kind: "saveAll" }],
    ["workbench.action.closeActiveEditor", { kind: "closeTab" }],
    ["workbench.action.nextEditor", { kind: "nextTab" }],
    ["workbench.action.toggleSidebarVisibility", { kind: "toggleSidebar" }],
    ["workbench.action.focusSideBar", { kind: "focusSideBar" }],
    ["workbench.action.focusActiveEditorGroup", { kind: "focusEditor" }],
    ["workbench.view.explorer", { kind: "showView", view: "explorer" }],
    ["workbench.view.search", { kind: "showView", view: "search" }],
    ["workbench.view.scm", { kind: "showView", view: "scm" }],
    ["workbench.view.extensions", { kind: "showView", view: "extensions" }],
    ["workbench.action.findInFiles", { kind: "showView", view: "search" }],
    ["actions.find", { kind: "find" }],
    ["editor.action.startFindReplaceAction", { kind: "replace" }],
    ["editor.action.nextMatchFindAction", { kind: "findNext" }],
    ["closeFindWidget", { kind: "closeFind" }],
    ["undo", { kind: "command", command: { type: "undo" } }],
    ["redo", { kind: "command", command: { type: "redo" } }],
    ["editor.action.selectAll", { kind: "command", command: { type: "selectAll" } }],
    ["editor.action.clipboardCopyAction", { kind: "copy", cut: false }],
    ["editor.action.insertCursorAbove", { kind: "command", command: { type: "addCursorAbove" } }],
    ["cursorWordLeftSelect", { kind: "command", command: { type: "move", motion: "wordLeft", extend: true } }],
    ["cursorTop", { kind: "command", command: { type: "move", motion: "docStart", extend: false } }],
    ["deleteLeft", { kind: "command", command: { type: "backspace" } }],
    ["removeSecondaryCursors", { kind: "command", command: { type: "collapseCursors" } }],
    ["workbench.action.openSettings", { kind: "showView", view: "settings" }],
    ["workbench.action.openSettingsJson", { kind: "openSettingsFile", scope: "user" }],
    ["workbench.action.openGlobalKeybindings", { kind: "openKeybindings" }],
    ["workbench.action.openGlobalKeybindingsFile", { kind: "openKeybindingsFile" }],
    ["workbench.action.selectTheme", { kind: "selectTheme" }],
    ["workbench.action.quit", { kind: "quit" }],
    ["type", { kind: "type" }],
  ]
  for (const [id, action] of cases) expect(commandSpec(id)?.action, id).toEqual(action as never)
})

test("the preferences commands and their keys", () => {
  expect(title("Preferences: Open Settings")).toMatchObject({ id: "workbench.action.openSettings", keys: ["ctrl+,"] })
  expect(title("Preferences: Open Keyboard Shortcuts")).toMatchObject({ id: "workbench.action.openGlobalKeybindings", keys: ["ctrl+k ctrl+s"] })
  expect(title("Preferences: Open Keyboard Shortcuts (JSON)")?.id).toBe("workbench.action.openGlobalKeybindingsFile")
  expect(title("Preferences: Color Theme")).toMatchObject({ id: "workbench.action.selectTheme", keys: ["ctrl+k ctrl+t"] })
  expect(title("Preferences: Open Workspace Settings (JSON)")?.action).toEqual({ kind: "openSettingsFile", scope: "workspace" })
})

test("the agents, extensions and remote commands", () => {
  expect(title("Agents: Open Chat")).toMatchObject({ keys: ["ctrl+alt+i"], action: { kind: "showView", view: "agents" } })
  expect(title("Agents: New Chat")?.action).toEqual({ kind: "agentsNew" })
  expect(title("Agents: Stop")?.action).toEqual({ kind: "agentsStop" })
  expect(title("View: Show Extensions")).toMatchObject({ keys: ["ctrl+shift+x"], action: { kind: "showView", view: "extensions" } })
  expect(title("Extensions: Install from VSIX...")?.action).toEqual({ kind: "extensionsInstallVsix" })
  expect(title("Extensions: Show Installed Extensions")?.action).toEqual({ kind: "extensionsShowInstalled" })
  expect(title("Extensions: Enable Extension")?.action).toEqual({ kind: "extensionsPick", action: "enable" })
  expect(title("Extensions: Disable Extension")?.action).toEqual({ kind: "extensionsPick", action: "disable" })
  expect(title("Extensions: Uninstall Extension")?.action).toEqual({ kind: "extensionsPick", action: "uninstall" })
  expect(title("Output: Show Output Channel...")?.action).toEqual({ kind: "showOutput" })
  expect(title("Remote-SSH: Connect to Host...")?.action).toEqual({ kind: "remoteConnect" })
  expect(title("Remote-SSH: Reconnect")?.action).toEqual({ kind: "remoteReconnect" })
  expect(title("Remote: Close Remote Connection")?.action).toEqual({ kind: "remoteClose" })
  expect(title("View: Show Remote Explorer")?.action).toEqual({ kind: "showView", view: "remote" })
})

test("the palette lists commands with the keys it is given; extension commands by their own ids", () => {
  const extra = [{ id: "hello.say", title: "Hello: Say Hello", action: { kind: "extensionCommand" as const, command: "hello.say" } }]
  const items = commandItems("say hello", extra, () => undefined)
  expect(items[0]).toMatchObject({ id: "ext:hello.say", label: "Hello: Say Hello" })
  expect(commandById("ext:hello.say", extra)?.action).toEqual({ kind: "extensionCommand", command: "hello.say" })
  expect(commandById("workbench.action.files.save", extra)?.action).toEqual({ kind: "save" })
  const save = commandItems("file save", [], (id) => (id === "workbench.action.files.save" ? "Ctrl+E" : undefined))
  expect(save[0]).toMatchObject({ id: "workbench.action.files.save", label: "File: Save", keys: "Ctrl+E" })
  // Commands without a title of their own, such as cursor moves, are not listed.
  expect(commandItems("type", [], () => undefined).some((i) => i.id === "type")).toBe(false)
  expect(commandItems("cursor left", [], () => undefined).some((i) => i.id === "cursorLeft")).toBe(false)
})

test("the language, panel, terminal and trust commands have VS Code's ids, titles and keys", () => {
  const lang = (command: string) => ({ kind: "language", command })
  const terminal = (command: string) => ({ kind: "terminal", command })
  const cases: [string, string, string[] | undefined, unknown][] = [
    ["editor.action.revealDefinition", "Go to Definition", ["f12"], lang("definition")],
    ["editor.action.goToTypeDefinition", "Go to Type Definition", undefined, lang("typeDefinition")],
    ["editor.action.goToImplementation", "Go to Implementations", undefined, lang("implementation")],
    ["editor.action.goToReferences", "Go to References", ["shift+f12"], lang("references")],
    ["workbench.action.gotoSymbol", "Go to Symbol in Editor...", ["ctrl+shift+o"], lang("symbols")],
    ["workbench.action.navigateBack", "Go Back", ["ctrl+-", "ctrl+_"], lang("back")],
    ["workbench.action.navigateForward", "Go Forward", ["ctrl+shift+-"], lang("forward")],
    ["editor.action.rename", "Rename Symbol", ["f2"], lang("rename")],
    ["editor.action.formatDocument", "Format Document", ["shift+alt+f"], lang("format")],
    ["editor.action.triggerSuggest", "Trigger Suggest", ["ctrl+space"], lang("suggest")],
    ["editor.action.showHover", "Show or Focus Hover", ["ctrl+k ctrl+i", "ctrl+k tab"], lang("hover")],
    ["vstui.languageServer.restart", "Developer: Restart Language Server", undefined, lang("restart")],
    ["workbench.trust.manage", "Workspaces: Manage Workspace Trust", undefined, { kind: "manageTrust" }],
    ["workbench.action.togglePanel", "View: Toggle Panel", ["ctrl+j"], { kind: "togglePanel" }],
    ["workbench.actions.view.problems", "View: Toggle Problems", ["ctrl+shift+m"], { kind: "toggleProblems" }],
    ["workbench.action.terminal.toggleTerminal", "View: Toggle Terminal", ["ctrl+`"], { kind: "toggleTerminal" }],
    ["workbench.action.terminal.new", "Terminal: Create New Terminal", ["ctrl+shift+`", "ctrl+shift+~"], { kind: "newTerminal" }],
    ["workbench.action.terminal.kill", "Terminal: Kill the Active Terminal Instance", undefined, terminal("kill")],
    ["workbench.action.terminal.focusNext", "Terminal: Focus Next Terminal", undefined, terminal("next")],
    ["workbench.action.terminal.focusPrevious", "Terminal: Focus Previous Terminal", undefined, terminal("previous")],
    ["workbench.action.terminal.clear", "Terminal: Clear", undefined, terminal("clear")],
    ["workbench.action.terminal.rename", "Terminal: Rename", undefined, terminal("rename")],
  ]
  for (const [id, name, keys, action] of cases) {
    const spec = commandSpec(id)
    expect(spec?.title, id).toBe(name)
    expect(spec?.keys?.map((k) => (typeof k === "string" ? k : k.key)), id).toEqual(keys)
    expect(spec?.action, id).toEqual(action as never)
  }
})

test("word deletes, insert line and the picker's and the terminal's commands", () => {
  const spec = (id: string) => commandSpec(id)!
  expect(spec("deleteWordLeft")).toMatchObject({ keys: ["ctrl+backspace", "alt+backspace"], when: "editorTextFocus" })
  expect(spec("deleteWordLeft").action).toEqual({ kind: "command", command: { type: "deleteWordLeft" } })
  expect(spec("deleteWordRight")).toMatchObject({ keys: ["ctrl+delete", "alt+delete"], when: "editorTextFocus" })
  expect(spec("deleteWordRight").action).toEqual({ kind: "command", command: { type: "deleteWordRight" } })
  expect(spec("editor.action.insertLineAfter")).toMatchObject({ keys: ["ctrl+enter"], when: "editorTextFocus" })
  expect(spec("editor.action.insertLineAfter").action).toEqual({ kind: "command", command: { type: "insertLineAfter" } })
  expect(spec("editor.action.insertLineBefore")).toMatchObject({ keys: ["ctrl+shift+enter"], when: "editorTextFocus" })
  expect(spec("editor.action.insertLineBefore").action).toEqual({ kind: "command", command: { type: "insertLineBefore" } })
  expect(spec("workbench.action.quickOpenSelectNext").action).toEqual({ kind: "pickerKey", key: "down" })
  expect(spec("workbench.action.quickOpenSelectPrevious").action).toEqual({ kind: "pickerKey", key: "up" })
  expect(spec("workbench.action.acceptSelectedQuickOpenItem").action).toEqual({ kind: "pickerKey", key: "return" })
  expect(spec("workbench.action.closeQuickOpen").action).toEqual({ kind: "pickerKey", key: "escape" })
  expect(spec("workbench.action.terminal.sendSequence").action).toEqual({ kind: "terminalSend" })
})

test("Configure User Snippets finds Snippets: Configure Snippets", () => {
  const labels = commandItems("configure user snippets", [], () => undefined).map((i) => i.label)
  expect(labels[0]).toBe("Snippets: Configure Snippets")
  expect(commandItems("configure snippets", [], () => undefined)[0]?.labelMatches.length).toBeGreaterThan(0)
})

test("the task and snippet commands, their keys and when clauses", () => {
  const spec = (id: string) => commandSpec(id)!
  expect(spec("workbench.action.tasks.build")).toMatchObject({ title: "Tasks: Run Build Task", keys: ["ctrl+shift+b"], action: { kind: "tasks", command: "build" } })
  expect(spec("editor.action.insertSnippet").action).toEqual({ kind: "snippets", command: "insert" })
  expect(spec("jumpToNextSnippetPlaceholder")).toMatchObject({ keys: ["tab"], when: "editorTextFocus && inSnippetMode && !suggestWidgetVisible && hasNextTabstop" })
  expect(spec("jumpToPrevSnippetPlaceholder")).toMatchObject({ keys: ["shift+tab"], when: "editorTextFocus && inSnippetMode && !suggestWidgetVisible && hasPrevTabstop" })
  expect(spec("leaveSnippet")).toMatchObject({ keys: ["escape", "shift+escape"], when: "editorTextFocus && inSnippetMode && !suggestWidgetVisible" })
})

test("the Markdown preview commands have VS Code's ids, titles and keys", () => {
  const spec = (id: string) => commandSpec(id)!
  const md = "editorLangId == markdown"
  expect(spec("markdown.showPreview")).toMatchObject({ title: "Markdown: Open Preview", keys: [{ key: "ctrl+shift+v", when: md }], action: { kind: "markdown", command: "showPreview" } })
  expect(spec("markdown.showPreviewToSide")).toMatchObject({
    title: "Markdown: Open Preview to the Side",
    keys: [{ key: "ctrl+k v", when: `${md} || markdownPreviewFocus` }],
    action: { kind: "markdown", command: "showPreviewToSide" },
  })
  expect(spec("markdown.showLockedPreviewToSide")).toMatchObject({ title: "Markdown: Open Locked Preview to the Side", action: { kind: "markdown", command: "showLockedPreviewToSide" } })
  expect(spec("markdown.showSource")).toMatchObject({ title: "Markdown: Show Source", keys: [{ key: "ctrl+shift+v", when: "markdownPreviewFocus" }] })
  expect(spec("markdown.preview.toggleLock")).toMatchObject({ title: "Markdown: Toggle Preview Locking", action: { kind: "markdown", command: "toggleLock" } })
  expect(spec("markdown.preview.refresh")).toMatchObject({ title: "Markdown: Refresh Preview", action: { kind: "markdown", command: "refresh" } })
})

test("Ctrl+1 and Ctrl+2 focus the first and the second editor group", () => {
  expect(commandSpec("workbench.action.focusFirstEditorGroup")).toMatchObject({ title: "View: Focus First Editor Group", keys: ["ctrl+1"], action: { kind: "focusGroup", index: 0 } })
  expect(commandSpec("workbench.action.focusSecondEditorGroup")).toMatchObject({ title: "View: Focus Second Editor Group", keys: ["ctrl+2"], action: { kind: "focusGroup", index: 1 } })
})

describe("display language", () => {
  afterEach(() => setMessages("en", {}))

  test("a title's category and name are translated apart", () => {
    expect(titleParts("View: Toggle Sidebar")).toEqual(["View", "Toggle Sidebar"])
    expect(titleParts("Go to File")).toEqual(["Go to File"])
    setMessages("ko", { View: "보기", "Toggle Sidebar": "사이드바 전환", "Go to File": "파일로 이동" })
    expect(localTitle("View: Toggle Sidebar")).toBe("보기: 사이드바 전환")
    expect(localTitle("Go to File")).toBe("파일로 이동")
    expect(localTitle("View: Untranslated Name")).toBe("보기: Untranslated Name")
  })

  test("the palette shows the translated title with the English one as detail, and finds both", () => {
    setMessages("ko", { View: "보기", "Toggle Sidebar": "사이드바 전환" })
    const keys = () => undefined
    const korean = commandItems("사이드바", [], keys)
    expect(korean[0]).toMatchObject({ id: "workbench.action.toggleSidebarVisibility", label: "보기: 사이드바 전환", detail: "View: Toggle Sidebar" })
    expect(korean[0]!.labelMatches.length).toBeGreaterThan(0)
    const english = commandItems("toggle sidebar", [], keys)
    expect(english[0]).toMatchObject({ id: "workbench.action.toggleSidebarVisibility", label: "보기: 사이드바 전환", detail: "View: Toggle Sidebar" })
    expect(english[0]!.labelMatches).toEqual([])
    expect(english[0]!.detailMatches!.length).toBeGreaterThan(0)
  })

  test("in English there is no detail; an extension's original title is its alias", () => {
    expect(commandItems("toggle sidebar", [], () => undefined)[0]).toMatchObject({ label: "View: Toggle Sidebar", detail: undefined })
    const ext = [{ id: "hello.say", title: "인사: 말하기", english: "Hello: Say", action: { kind: "extensionCommand", command: "hello.say" } as const }]
    expect(commandItems("hello say", ext, () => undefined)[0]).toMatchObject({ id: "ext:hello.say", label: "인사: 말하기", detail: "Hello: Say" })
  })

  test("every listed command's title is translated through the bundle", () => {
    // A pseudo-language that marks every message: a title that bypasses the
    // bundle would show unmarked.
    const marked: Record<string, string> = {}
    for (const c of COMMANDS) for (const part of titleParts(c.title ?? "")) marked[part] = `«${part}»`
    setMessages("ko", marked)
    for (const item of commandItems("", [], () => undefined)) {
      for (const part of item.label.split(": ")) expect(part, item.id).toMatch(/^«.*»$/)
    }
  })
})
