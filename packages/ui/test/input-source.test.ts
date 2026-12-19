import { KeyEvent, parseKeypress } from "@opentui/core"
import { expect, test } from "bun:test"
import { runInNewContext } from "node:vm"
import { Chat } from "../src/agent-workspace"
import { committedKey, inputSourceKey, sourceScript } from "../src/input-source"
import { encodeKey } from "../src/terminal-keys"

function key(raw: string): KeyEvent {
  const value = parseKeypress(raw, { useKittyKeyboard: true })
  if (!value) throw new Error("Missing keyboard event")
  return new KeyEvent(value)
}

test("Kitty IME commits take precedence over Space, Enter and Tab in chats and terminals", () => {
  const modes = { applicationCursor: false, bracketedPaste: false, mouse: false, mouseSgr: false, alternateScreen: false }
  const chat = new Chat(1, "codex")
  for (const n of [32, 13, 9, 0]) {
    const event = committedKey(key("\x1b[" + n + ";1;54620:44544u"))
    expect(chat.key(event)).toBeNull()
    expect(encodeKey(event, modes)).toBe("한글")
  }
  expect(chat.input.text).toBe("한글".repeat(4))
  for (const raw of ["\r", "\x1b[13u", "ㄹ", "f", "\x1b[102;5;12601u"]) {
    const event = key(raw)
    expect(committedKey(event)).toBe(event)
  }
})

test("Ctrl+Space fallback ignores repeats and other macOS shortcuts", () => {
  expect(inputSourceKey(key("\x00"))).toBe(true)
  expect(inputSourceKey(key("\x1b[32;5u"))).toBe(true)
  for (const raw of [" ", "\x1b[32;9u", "\x1b[32;7u", "\x1b[32;5:2u", "\x1b[32;5:3u", "\x1b[57358u"]) {
    expect(inputSourceKey(key(raw))).toBe(false)
  }
})

// Mock Carbon functions. The test must never change the active macOS keyboard.
test("only an explicit switch selects an enabled, selectable keyboard in the target language", () => {
  const selected: string[] = []
  const current = { languages: ["en-US"] }
  const next = { languages: ["ko-KR"], enabled: true, selectable: true, category: "keyboard" }
  const $ = Object.assign((value: string) => value, {
    kTISPropertyInputSourceLanguages: "languages", kTISCategoryKeyboardInputSource: "keyboard",
    kTISPropertyInputSourceIsSelectCapable: "selectable", kTISPropertyInputSourceIsEnabled: "enabled",
    kTISPropertyInputSourceCategory: "category",
    TISCopyCurrentKeyboardInputSource: () => current,
    TISCopyInputSourceForLanguage: () => next,
    TISGetInputSourceProperty: (source: Record<string, unknown>, name: string) => source[name],
    TISSelectInputSource: (source: typeof next) => { selected.push(source.languages[0]!); return 0 },
  })
  const ObjC = { import() {}, castRefToObject: (value: unknown) => ({ value, isNil: () => !value }),
    deepUnwrap: (object: { value: unknown }) => object.value }
  const run = runInNewContext(sourceScript + "\nrun", { $, ObjC }) as (args: string[]) => string
  expect(run(["check"])).toBe("ko")
  expect(run([])).toBe("failed")
  next.enabled = false
  expect(run(["switch"])).toBe("missing")
  next.enabled = true
  next.selectable = false
  expect(run(["switch"])).toBe("missing")
  next.selectable = true
  next.category = "palette"
  expect(run(["switch"])).toBe("missing")
  expect(selected).toEqual([])
  next.category = "keyboard"
  expect(run(["switch"])).toBe("ko")
  current.languages = ["ko"]
  expect(run(["switch"])).toBe("missing")
  next.languages = ["en"]
  expect(run(["switch"])).toBe("en")
  expect(selected).toEqual(["ko-KR", "en"])
})
