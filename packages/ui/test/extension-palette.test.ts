import { describe, expect, test } from "bun:test"
import { extensionKeybindings, paletteClauses } from "../src/extensions/palette"
import type { ExtensionInfo } from "../src/extensions/protocol"
import { evaluate } from "../src/when"

/** An installed extension with these contributions. */
function ext(id: string, contributes: Partial<Pick<ExtensionInfo, "commands" | "commandPalette" | "keybindings">>, enabled = true): ExtensionInfo {
  return {
    id,
    key: id.toLowerCase(),
    name: id,
    displayName: id,
    publisher: "test",
    version: "1.0.0",
    description: "",
    path: "/ext",
    enabled,
    active: false,
    source: "folder",
    activationError: null,
    restricted: false,
    commands: [],
    commandPalette: [],
    keybindings: [],
    settings: [],
    languages: [],
    themes: [],
    snippets: [],
    grammars: [],
    ...contributes,
  }
}

const shows = (clauses: ReturnType<typeof paletteClauses>, command: string, context: Record<string, unknown>) => {
  const when = clauses.get(command)
  return !when || evaluate(when, (key) => context[key])
}

describe("extensions' commands in the palette", () => {
  test("menus.commandPalette: shown while any entry holds; an entry without a clause always holds", () => {
    const clauses = paletteClauses([
      ext("a", {
        commands: [
          { command: "a.hidden", title: "Hidden", category: undefined },
          { command: "a.md", title: "Markdown", category: undefined },
          { command: "a.plain", title: "Plain", category: undefined },
          { command: "a.open", title: "Open", category: undefined },
        ],
        commandPalette: [
          { command: "a.hidden", when: "false" },
          { command: "a.md", when: "editorLangId == markdown" },
          { command: "a.md", when: "resourceExtname == .mdx" },
          { command: "a.open", when: "false" },
          { command: "a.open", when: null },
        ],
      }),
    ])
    expect(shows(clauses, "a.hidden", { editorLangId: "markdown" })).toBe(false)
    expect(shows(clauses, "a.md", {})).toBe(false)
    expect(shows(clauses, "a.md", { editorLangId: "markdown" })).toBe(true)
    expect(shows(clauses, "a.md", { resourceExtname: ".mdx" })).toBe(true)
    expect(shows(clauses, "a.plain", {})).toBe(true)
    expect(shows(clauses, "a.open", {})).toBe(true)
  })

  test("enablement: a disabled command is left out, also with a palette entry that holds", () => {
    const clauses = paletteClauses([
      ext("a", {
        commands: [
          { command: "a.run", title: "Run", category: undefined, enablement: "isRunnable" },
          { command: "a.md", title: "Markdown", category: undefined, enablement: "isRunnable" },
        ],
        commandPalette: [{ command: "a.md", when: "editorLangId == markdown" }],
      }),
    ])
    expect(shows(clauses, "a.run", {})).toBe(false)
    expect(shows(clauses, "a.run", { isRunnable: true })).toBe(true)
    expect(shows(clauses, "a.md", { isRunnable: true })).toBe(false)
    expect(shows(clauses, "a.md", { isRunnable: true, editorLangId: "markdown" })).toBe(true)
  })

  test("a disabled extension adds no clauses; a clause that does not parse holds", () => {
    const off = paletteClauses([ext("a", { commands: [{ command: "a.x", title: "X", category: undefined }], commandPalette: [{ command: "a.x", when: "false" }] }, false)])
    expect(off.size).toBe(0)
    const bad = paletteClauses([ext("a", { commandPalette: [{ command: "a.x", when: "(a" }] })])
    expect(shows(bad, "a.x", {})).toBe(true)
  })

  test("a command's keybindings run it only while it is enabled", () => {
    const entries = extensionKeybindings([
      ext("a", {
        commands: [
          { command: "a.run", title: "Run", category: undefined, enablement: "isRunnable || other" },
          { command: "a.free", title: "Free", category: undefined },
        ],
        keybindings: [
          { command: "a.run", key: "alt+r", when: "editorTextFocus", args: undefined },
          { command: "a.run", key: "alt+t", when: undefined, args: undefined },
          { command: "a.free", key: "alt+f", when: "editorTextFocus", args: 1 },
        ],
      }),
      ext("b", { keybindings: [{ command: "b.x", key: "alt+b", when: undefined, args: undefined }] }, false),
    ])
    expect(entries).toEqual([
      { command: "a.run", key: "alt+r", when: "(isRunnable || other) && (editorTextFocus)", args: undefined },
      { command: "a.run", key: "alt+t", when: "isRunnable || other", args: undefined },
      { command: "a.free", key: "alt+f", when: "editorTextFocus", args: 1 },
    ])
  })
})
