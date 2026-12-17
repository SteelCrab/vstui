// When the palette lists extensions' commands and when their keys run
// them: `menus.commandPalette` and the commands' `enablement`, as VS Code's
// menus and keybindings take them. The manifest has checked the clauses;
// one that still does not parse holds, as VS Code goes on without it.

import type { EntryLike } from "../keybindings"
import { parseWhen, type When } from "../when"
import type { ExtensionInfo } from "./protocol"

const ALWAYS: When = { type: "true" }

function parsed(text: string | null): When {
  if (text === null) return ALWAYS
  const result = parseWhen(text)
  return "when" in result ? result.when : ALWAYS
}

/** The clause under which the palette lists each command of the enabled
 * extensions that has one: any of its `menus.commandPalette` entries (from
 * any extension) holds, and its `enablement` holds. Commands without
 * either are always listed. */
export function paletteClauses(extensions: ExtensionInfo[]): Map<string, When> {
  const enabled = extensions.filter((e) => e.enabled)
  const entries = new Map<string, When[]>()
  for (const e of enabled) {
    for (const entry of e.commandPalette) entries.set(entry.command, [...(entries.get(entry.command) ?? []), parsed(entry.when)])
  }
  const enablement = new Map<string, When>()
  for (const e of enabled) {
    for (const c of e.commands) if (c.enablement && !enablement.has(c.command)) enablement.set(c.command, parsed(c.enablement))
  }
  const clauses = new Map<string, When>()
  for (const command of new Set([...entries.keys(), ...enablement.keys()])) {
    const parts: When[] = []
    const shown = entries.get(command)
    if (shown) parts.push(shown.length === 1 ? shown[0]! : { type: "or", exprs: shown })
    const enabled = enablement.get(command)
    if (enabled) parts.push(enabled)
    clauses.set(command, parts.length === 1 ? parts[0]! : { type: "and", exprs: parts })
  }
  return clauses
}

/** The keybindings of the enabled extensions, in VS Code's format. A
 * command's `enablement` joins the `when` of its keys, as VS Code adds a
 * command's precondition to its contributed keybindings: a disabled
 * command's keys do not run it. */
export function extensionKeybindings(extensions: ExtensionInfo[]): EntryLike[] {
  const enabled = extensions.filter((e) => e.enabled)
  const enablement = new Map<string, string>()
  for (const e of enabled) for (const c of e.commands) if (c.enablement && !enablement.has(c.command)) enablement.set(c.command, c.enablement)
  return enabled.flatMap((e) =>
    e.keybindings.map((k) => {
      const condition = enablement.get(k.command)
      if (!condition) return k
      return { ...k, when: k.when ? `(${condition}) && (${k.when})` : condition }
    }),
  )
}
