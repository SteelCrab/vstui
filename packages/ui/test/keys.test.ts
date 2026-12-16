import { describe, expect, test } from "bun:test"
import { chordLabel, chordOf, keysLabel, keysString, parseKeys, sameChord } from "../src/keys"
import type { KeyInput } from "../src/keymap"

const key = (name: string, mods: Partial<KeyInput> = {}): KeyInput => ({ name, sequence: "", ctrl: false, shift: false, meta: false, option: false, ...mods })

describe("key strings", () => {
  test("a key with modifiers in any order and case", () => {
    expect(parseKeys("ctrl+shift+p")).toEqual([{ ctrl: true, shift: true, alt: false, key: "p" }])
    expect(parseKeys("Shift+Alt+Ctrl+K")).toEqual([{ ctrl: true, shift: true, alt: true, key: "k" }])
    expect(parseKeys("f1")).toEqual([{ ctrl: false, shift: false, alt: false, key: "f1" }])
    expect(parseKeys("shift+f12")).toEqual([{ ctrl: false, shift: true, alt: false, key: "f12" }])
    expect(parseKeys("alt+up")).toEqual([{ ctrl: false, shift: false, alt: true, key: "up" }])
  })

  test("a chord is two keys", () => {
    expect(parseKeys("ctrl+k ctrl+s")).toEqual([
      { ctrl: true, shift: false, alt: false, key: "k" },
      { ctrl: true, shift: false, alt: false, key: "s" },
    ])
    expect(parseKeys("  ctrl+k   t ")).toEqual([
      { ctrl: true, shift: false, alt: false, key: "k" },
      { ctrl: false, shift: false, alt: false, key: "t" },
    ])
  })

  test("cmd, meta and win count as ctrl: terminals send no cmd key", () => {
    expect(parseKeys("cmd+p")).toEqual(parseKeys("ctrl+p"))
    expect(parseKeys("meta+p")).toEqual(parseKeys("ctrl+p"))
    expect(parseKeys("win+p")).toEqual(parseKeys("ctrl+p"))
    expect(parseKeys("option+p")).toEqual(parseKeys("alt+p"))
  })

  test("VS Code's key names and their aliases", () => {
    expect(parseKeys("ctrl+`")?.[0]?.key).toBe("`")
    expect(parseKeys("ctrl+=")?.[0]?.key).toBe("=")
    expect(parseKeys("ctrl+enter")?.[0]?.key).toBe("enter")
    expect(parseKeys("esc")?.[0]?.key).toBe("escape")
    expect(parseKeys("del")?.[0]?.key).toBe("delete")
    expect(parseKeys("ctrl+pagedown")?.[0]?.key).toBe("pagedown")
    expect(parseKeys("ctrl++")?.[0]).toEqual({ ctrl: true, shift: false, alt: false, key: "+" })
  })

  test("bad key strings are refused", () => {
    expect(parseKeys("")).toBeNull()
    expect(parseKeys("ctrl+")).toBeNull()
    expect(parseKeys("hyper+k")).toBeNull()
    expect(parseKeys("ctrl+nosuchkey")).toBeNull()
    expect(parseKeys("a b c")).toBeNull()
  })

  test("the canonical string has VS Code's modifier order", () => {
    expect(keysString(parseKeys("shift+alt+ctrl+k ctrl+s")!)).toBe("ctrl+shift+alt+k ctrl+s")
    expect(keysString(parseKeys("cmd+p")!)).toBe("ctrl+p")
  })

  test("labels as the palette shows them", () => {
    expect(keysLabel(parseKeys("ctrl+shift+p")!)).toBe("Ctrl+Shift+P")
    expect(keysLabel(parseKeys("ctrl+k ctrl+t")!)).toBe("Ctrl+K Ctrl+T")
    expect(keysLabel(parseKeys("ctrl+alt+up")!)).toBe("Ctrl+Alt+Up")
    expect(keysLabel(parseKeys("ctrl+pagedown")!)).toBe("Ctrl+PageDown")
    expect(keysLabel(parseKeys("shift+f3")!)).toBe("Shift+F3")
    expect(keysLabel(parseKeys("escape")!)).toBe("Escape")
    expect(keysLabel(parseKeys("ctrl+`")!)).toBe("Ctrl+`")
    expect(chordLabel(parseKeys("ctrl+,")![0]!)).toBe("Ctrl+,")
  })
})

describe("key events", () => {
  test("a key event as a key", () => {
    expect(chordOf(key("p", { ctrl: true, shift: true }))).toEqual({ ctrl: true, shift: true, alt: false, key: "p" })
    expect(chordOf(key("return"))).toEqual({ ctrl: false, shift: false, alt: false, key: "enter" })
    expect(chordOf(key("h", { ctrl: true, meta: true }))?.alt).toBe(true)
    expect(chordOf(key("h", { ctrl: true, option: true }))?.alt).toBe(true)
    expect(chordOf(key("P", { shift: true }))?.key).toBe("p")
    expect(chordOf(key("space"))?.key).toBe("space")
    expect(chordOf(key(""))).toBeNull()
  })

  test("a typed character without a name is its own key", () => {
    expect(chordOf({ ...key(""), sequence: "," , ctrl: true })?.key).toBe(",")
  })

  test("match parsed keys", () => {
    const [k] = parseKeys("ctrl+alt+h")!
    expect(sameChord(k!, chordOf(key("h", { ctrl: true, meta: true }))!)).toBe(true)
    expect(sameChord(k!, chordOf(key("h", { ctrl: true }))!)).toBe(false)
    expect(sameChord(parseKeys("ctrl+enter")![0]!, chordOf(key("return", { ctrl: true }))!)).toBe(true)
  })
})
