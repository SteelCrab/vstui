import { describe, expect, test } from "bun:test"
import { formatKeybinding, keyMatches, parseKeybinding } from "../src/extensions/keybinding"
import type { KeyInput } from "../src/keymap"

const key = (name: string, mods: Partial<KeyInput> = {}): KeyInput => ({ name, sequence: "", ctrl: false, shift: false, meta: false, option: false, ...mods })

describe("extension keybindings", () => {
  test("parse VS Code key strings; cmd counts as ctrl", () => {
    expect(parseKeybinding("ctrl+shift+alt+k")).toEqual({ ctrl: true, shift: true, alt: true, name: "k" })
    expect(parseKeybinding("Cmd+K")).toEqual({ ctrl: true, shift: false, alt: false, name: "k" })
    expect(parseKeybinding("ctrl+enter")).toEqual({ ctrl: true, shift: false, alt: false, name: "return" })
    expect(parseKeybinding("f5")).toEqual({ ctrl: false, shift: false, alt: false, name: "f5" })
  })

  test("keys that would take typing or chords are left out", () => {
    expect(parseKeybinding("enter")).toBeNull()
    expect(parseKeybinding("shift+a")).toBeNull()
    expect(parseKeybinding("ctrl+k ctrl+c")).toBeNull()
    expect(parseKeybinding("")).toBeNull()
  })

  test("match a key event", () => {
    const k = parseKeybinding("ctrl+alt+h")!
    expect(keyMatches(k, key("h", { ctrl: true, meta: true }))).toBe(true)
    expect(keyMatches(k, key("h", { ctrl: true, option: true }))).toBe(true)
    expect(keyMatches(k, key("h", { ctrl: true }))).toBe(false)
    expect(keyMatches(parseKeybinding("ctrl+enter")!, key("return", { ctrl: true }))).toBe(true)
    expect(keyMatches(parseKeybinding("f5")!, key("f5"))).toBe(true)
  })

  test("format for the palette", () => {
    expect(formatKeybinding("ctrl+shift+alt+k")).toBe("Ctrl+Shift+Alt+K")
    expect(formatKeybinding("cmd+f5")).toBe("Ctrl+F5")
  })
})
