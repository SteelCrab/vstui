// Key strings in VS Code's format: `ctrl+shift+p`, chords such as
// `ctrl+k ctrl+s`. Most terminals send no Cmd key, so `cmd+` (also `meta+`
// and `win+`) counts as `ctrl+`: a keybindings.json from a Mac works as on
// Linux. For the same reason a Cmd key that does arrive (Kitty protocol,
// `super`) is the key with Ctrl, never the key without a modifier.

import type { KeyInput } from "./keymap"

/** One key press: a key name as VS Code writes it, lower case, and its modifiers. */
export type Chord = { ctrl: boolean; shift: boolean; alt: boolean; key: string }

/** Named keys, by VS Code's name, with the label the palette shows. */
const NAMED: Record<string, string> = {
  escape: "Escape",
  enter: "Enter",
  tab: "Tab",
  space: "Space",
  backspace: "Backspace",
  delete: "Delete",
  insert: "Insert",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
}

/** Other names of keys: VS Code's aliases and OpenTUI's names. */
const ALIASES: Record<string, string> = { esc: "escape", del: "delete", return: "enter", linefeed: "enter", ins: "insert" }

/** A key name as VS Code writes it, or null when it is no key. */
function keyName(raw: string): string | null {
  const name = raw.length === 1 ? raw.toLowerCase() : (ALIASES[raw.toLowerCase()] ?? raw.toLowerCase())
  if (NAMED[name] || /^f([1-9]|1\d|2[0-4])$/.test(name)) return name
  return [...name].length === 1 && /^\S$/u.test(name) && !/[\u0000-\u001f\u007f]/.test(name) ? name : null
}

/** One key of a key string, such as `ctrl+shift+p`; null when it is not one. */
function parseChord(text: string): Chord | null {
  // The key itself may be `+`: `ctrl++`.
  const plus = text.endsWith("++")
  const parts = (plus ? text.slice(0, -2) : text).split("+")
  const raw = plus ? "+" : parts.pop()
  if (plus && parts.at(-1) === "") parts.pop()
  const key = raw ? keyName(raw) : null
  if (!key) return null
  const chord: Chord = { ctrl: false, shift: false, alt: false, key }
  for (const mod of parts) {
    switch (mod.toLowerCase()) {
      case "ctrl":
      case "cmd":
      case "meta":
      case "win":
        chord.ctrl = true
        break
      case "shift":
        chord.shift = true
        break
      case "alt":
      case "option":
        chord.alt = true
        break
      default:
        return null
    }
  }
  return chord
}

/** A key string as one key or a chord of two; null when it is not one. */
export function parseKeys(text: string): Chord[] | null {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (words.length < 1 || words.length > 2) return null
  const chords = words.map(parseChord)
  return chords.every((c): c is Chord => c !== null) ? chords : null
}

/** The key of a key event; null for an event without a key. Alt arrives
 * as `meta` (ESC prefix) or `option` (Kitty protocol). */
export function chordOf(k: KeyInput): Chord | null {
  const raw = k.name || (k.sequence.length === 1 ? k.sequence : "")
  const key = raw ? keyName(raw) : null
  if (!key) return null
  const upper = raw.length === 1 && raw !== raw.toLowerCase()
  return { ctrl: k.ctrl || k.super === true, shift: k.shift || upper, alt: k.meta || k.option, key }
}

export function sameChord(a: Chord, b: Chord): boolean {
  return a.key === b.key && a.ctrl === b.ctrl && a.shift === b.shift && a.alt === b.alt
}

export function sameKeys(a: Chord[], b: Chord[]): boolean {
  return a.length === b.length && a.every((c, i) => sameChord(c, b[i]!))
}

/** The canonical string of a key: VS Code's modifier order, ctrl+shift+alt. */
export function chordString(c: Chord): string {
  return [c.ctrl && "ctrl", c.shift && "shift", c.alt && "alt", c.key].filter(Boolean).join("+")
}

export function keysString(keys: Chord[]): string {
  return keys.map(chordString).join(" ")
}

/** A key as the palette shows it: `Ctrl+Shift+P`. */
export function chordLabel(c: Chord): string {
  const key = NAMED[c.key] ?? c.key.toUpperCase()
  return [c.ctrl && "Ctrl", c.shift && "Shift", c.alt && "Alt", key].filter(Boolean).join("+")
}

/** Keys as the palette shows them: `Ctrl+K Ctrl+S`. */
export function keysLabel(keys: Chord[]): string {
  return keys.map(chordLabel).join(" ")
}
