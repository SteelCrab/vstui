// Extension keybindings: VS Code key strings such as `ctrl+shift+alt+k`.

import type { KeyInput } from "../keymap"

export type ParsedKey = { ctrl: boolean; shift: boolean; alt: boolean; name: string }

/** VS Code key names that OpenTUI names otherwise. */
const NAMES: Record<string, string> = { enter: "return", esc: "escape", del: "delete" }

/** A key string as a key, or null for what vstui does not bind: chords
 * (`ctrl+k ctrl+c`) and keys without Ctrl, Alt or Cmd, which typing needs
 * (F-keys are fine). Terminals have no Cmd key: `cmd` counts as `ctrl`. */
export function parseKeybinding(text: string): ParsedKey | null {
  const trimmed = text.trim().toLowerCase()
  if (!trimmed || /\s/.test(trimmed)) return null
  const parts = trimmed.split("+")
  const raw = parts.pop()
  if (!raw) return null
  const key: ParsedKey = { ctrl: false, shift: false, alt: false, name: NAMES[raw] ?? raw }
  for (const mod of parts) {
    if (mod === "ctrl" || mod === "cmd" || mod === "meta" || mod === "win") key.ctrl = true
    else if (mod === "shift") key.shift = true
    else if (mod === "alt" || mod === "option") key.alt = true
    else return null
  }
  const fkey = /^f\d{1,2}$/.test(key.name)
  return key.ctrl || key.alt || fkey ? key : null
}

export function keyMatches(key: ParsedKey, k: KeyInput): boolean {
  return k.name === key.name && k.ctrl === key.ctrl && (k.meta || k.option) === key.alt && k.shift === key.shift
}

/** A key string as the palette shows keys: `Ctrl+Shift+K`. */
export function formatKeybinding(text: string): string {
  return text
    .split("+")
    .map((p) => (p.toLowerCase() === "cmd" ? "ctrl" : p))
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join("+")
}
