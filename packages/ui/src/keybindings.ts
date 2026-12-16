// Key bindings: the default keys of the command registry, extensions' keys
// and the user's keybindings.json, and what a key press runs. As in VS Code
// the user's keys win; extensions' keys never take a built-in key.

import { COMMANDS, type CommandSpec } from "./commands"
import { keysLabel, parseKeys, sameChord, sameKeys, type Chord } from "./keys"
import { parseWhen, type When } from "./when"

export type Source = "default" | "extension" | "user"

export type Binding = {
  keys: Chord[]
  command: string
  when: When | null
  /** The clause as written; empty without one. */
  whenText: string
  args: unknown
  source: Source
}

/** An entry as keybindings.json and extension manifests have it. */
export type EntryLike = { key: string; command: string; when?: string | null; args?: unknown }

/** A binding of an entry, or why it is not one. */
function binding(entry: EntryLike, source: Source): Binding | { error: string } {
  const keys = entry.key.trim() ? parseKeys(entry.key) : []
  if (!keys) return { error: `"${entry.key}" is not a key` }
  const whenText = entry.when?.trim() ?? ""
  let when: When | null = null
  if (whenText) {
    const parsed = parseWhen(whenText)
    if ("error" in parsed) return { error: `when "${whenText}": ${parsed.error}` }
    when = parsed.when
  }
  return { keys, command: entry.command.trim(), when, whenText, args: entry.args, source }
}

/** The registry's default keys, in registry order. */
export function defaultBindings(commands: CommandSpec[] = COMMANDS): Binding[] {
  return commands.flatMap((c) =>
    (c.keys ?? []).flatMap((k) => {
      const b = binding(typeof k === "string" ? { key: k, command: c.id, when: c.when } : { key: k.key, command: c.id, when: k.when }, "default")
      return "error" in b ? [] : [b]
    }),
  )
}

/** Every binding, lowest priority first: extensions', the defaults, then
 * the user's entries in file order. A user entry whose command starts with
 * `-` removes the bindings before it of that command, with that key (any
 * key when it has none) and that `when` clause when it has one. */
export function compileBindings(defaults: Binding[], extension: EntryLike[], user: EntryLike[]): { bindings: Binding[]; errors: string[] } {
  const bindings: Binding[] = [...extension.flatMap((e) => {
    const b = binding(e, "extension")
    return "error" in b ? [] : [b]
  }), ...defaults]
  const errors: string[] = []
  for (const entry of user) {
    const b = binding(entry, "user")
    if ("error" in b) {
      errors.push(b.error)
      continue
    }
    if (!b.command.startsWith("-")) {
      if (b.keys.length > 0) bindings.push(b)
      continue
    }
    const command = b.command.slice(1)
    for (let i = bindings.length - 1; i >= 0; i--) {
      const old = bindings[i]!
      const same = old.command === command && (b.keys.length === 0 || sameKeys(old.keys, b.keys)) && (!b.whenText || old.whenText === b.whenText)
      if (same) bindings.splice(i, 1)
    }
  }
  return { bindings, errors }
}

export type Resolution =
  | { kind: "run"; binding: Binding }
  /** The first key of a chord: the next key finishes it. */
  | { kind: "chord"; first: Chord }
  /** A chord that runs nothing. */
  | { kind: "noCommand"; keys: Chord[] }
  | { kind: "none" }

/** Turns key presses into commands, keeping the first key of a chord. */
export class KeyResolver {
  bindings: Binding[] = []
  private first: Chord | null = null

  get pending(): Chord | null {
    return this.first
  }

  cancel(): void {
    this.first = null
  }

  /** What `chord` runs; `active` says whether a binding's `when` holds. */
  press(chord: Chord, active: (b: Binding) => boolean): Resolution {
    const first = this.first
    if (first) {
      this.first = null
      const keys = [first, chord]
      const hit = this.find((b) => sameKeys(b.keys, keys) && active(b))
      return hit ? { kind: "run", binding: hit } : { kind: "noCommand", keys }
    }
    if (this.bindings.some((b) => b.keys.length === 2 && sameChord(b.keys[0]!, chord) && active(b))) {
      this.first = chord
      return { kind: "chord", first: chord }
    }
    const hit = this.find((b) => b.keys.length === 1 && sameChord(b.keys[0]!, chord) && active(b))
    return hit ? { kind: "run", binding: hit } : { kind: "none" }
  }

  /** The last binding that matches: the one with the highest priority. */
  private find(match: (b: Binding) => boolean): Binding | undefined {
    for (let i = this.bindings.length - 1; i >= 0; i--) if (match(this.bindings[i]!)) return this.bindings[i]
    return undefined
  }
}

/** The key the palette shows for a command: its binding with the highest priority. */
export function keyLabelOf(bindings: Binding[], command: string): string | undefined {
  for (let i = bindings.length - 1; i >= 0; i--) if (bindings[i]!.command === command) return keysLabel(bindings[i]!.keys)
  return undefined
}
