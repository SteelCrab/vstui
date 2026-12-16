// Keys, pastes and the mouse wheel as a program in a terminal reads them:
// the sequences xterm sends.

import type { TerminalModes } from "@vstui/protocol"
import { isPrintable, type KeyInput } from "./keymap"

/** Final letters of the cursor keys. */
const CURSOR: Record<string, string> = { up: "A", down: "B", right: "C", left: "D", home: "H", end: "F" }
/** Numbers of the keys sent as `ESC [ n ~`. */
const TILDE: Record<string, number> = {
  insert: 2,
  delete: 3,
  pageup: 5,
  pagedown: 6,
  f5: 15,
  f6: 17,
  f7: 18,
  f8: 19,
  f9: 20,
  f10: 21,
  f11: 23,
  f12: 24,
}
/** Final letters of F1 to F4, sent as `ESC O P` and so on. */
const SS3: Record<string, string> = { f1: "P", f2: "Q", f3: "R", f4: "S" }
/** Ctrl with a key that is not a letter. */
const CTRL: Record<string, string> = {
  space: "\x00",
  "@": "\x00",
  "2": "\x00",
  "[": "\x1b",
  "3": "\x1b",
  "\\": "\x1c",
  "4": "\x1c",
  "]": "\x1d",
  "5": "\x1d",
  "^": "\x1e",
  "6": "\x1e",
  _: "\x1f",
  "-": "\x1f",
  "/": "\x1f",
  "7": "\x1f",
  "?": "\x7f",
  "8": "\x7f",
}

const ESC = "\x1b"

/** The bytes a key sends to the program; `null` for a key it has none for. */
export function encodeKey(k: KeyInput, modes: TerminalModes): string | null {
  const alt = k.meta || k.option
  // xterm's modifier parameter: 1 + Shift 1 + Alt 2 + Ctrl 4.
  const mod = 1 + (k.shift ? 1 : 0) + (alt ? 2 : 0) + (k.ctrl ? 4 : 0)
  const prefix = alt ? ESC : ""
  const cursor = CURSOR[k.name]
  if (cursor) {
    if (mod > 1) return `${ESC}[1;${mod}${cursor}`
    return `${ESC}${modes.applicationCursor ? "O" : "["}${cursor}`
  }
  const tilde = TILDE[k.name]
  if (tilde) return `${ESC}[${tilde}${mod > 1 ? `;${mod}` : ""}~`
  const ss3 = SS3[k.name]
  if (ss3) return mod > 1 ? `${ESC}[1;${mod}${ss3}` : `${ESC}O${ss3}`
  switch (k.name) {
    case "return":
    case "enter":
      return `${prefix}\r`
    case "linefeed":
      return `${prefix}\n`
    case "tab":
      return k.shift ? `${ESC}[Z` : `${prefix}\t`
    case "escape":
      return ESC
    case "backspace":
      // Without the Kitty protocol Ctrl+H arrives as a backspace.
      return `${prefix}${k.ctrl || k.sequence === "\b" ? "\b" : "\x7f"}`
  }
  if (k.ctrl) {
    const name = k.name.toLowerCase()
    if (/^[a-z]$/.test(name)) return prefix + String.fromCharCode(name.charCodeAt(0) - 96)
    const control = CTRL[k.name]
    return control === undefined ? null : prefix + control
  }
  const text = k.name === "space" ? " " : isPrintable(k.sequence) ? k.sequence : [...k.name].length === 1 ? k.name : ""
  if (!text) return null
  return prefix + (k.shift && !isPrintable(k.sequence) ? text.toUpperCase() : text)
}

/** Pasted text: line breaks as Enter sends them, and inside bracketed
 * paste marks when the program asked for them. Marks in the text itself
 * are removed, so a paste cannot end the bracket early and run the rest;
 * inside the brackets no ESC is left at all, so no mark can be rebuilt
 * from pieces. */
export function encodePaste(text: string, modes: TerminalModes): string {
  let body = text.replace(/\r?\n/g, "\r")
  for (let last = ""; last !== body; ) {
    last = body
    body = body.replace(/\x1b\[20[01]~/g, "")
  }
  if (!modes.bracketedPaste) return body
  return `${ESC}[200~${body.replaceAll(ESC, "")}${ESC}[201~`
}

/** The last cell, from 0, that X10 mouse codes can name here. */
const X10_LAST = 94

/** Lines one wheel step moves. */
const WHEEL_LINES = 3

/** What a wheel step (`-1` up, `1` down) on a cell does: scrolls the
 * scrollback, or sends input to a program that reads the mouse or shows
 * its own screen (as arrow keys, like xterm's alternate scroll). */
export function encodeWheel(direction: number, row: number, col: number, modes: TerminalModes): { scroll: number } | { input: string } {
  if (modes.mouse) {
    const button = direction < 0 ? 64 : 65
    if (modes.mouseSgr) return { input: `${ESC}[<${button};${col + 1};${row + 1}M` }
    // X10 puts each coordinate in one byte, 32 + n. Input goes to the server
    // as UTF-8 text, so only bytes below 128 arrive as one byte: a cell past
    // column or row 95 cannot be sent, and nothing is.
    if (col > X10_LAST || row > X10_LAST) return { input: "" }
    const at = (n: number) => String.fromCharCode(32 + n + 1)
    return { input: `${ESC}[M${String.fromCharCode(32 + button)}${at(col)}${at(row)}` }
  }
  if (modes.alternateScreen) {
    const arrow = `${ESC}${modes.applicationCursor ? "O" : "["}${direction < 0 ? "A" : "B"}`
    return { input: arrow.repeat(WHEEL_LINES) }
  }
  return { scroll: direction * WHEEL_LINES }
}
