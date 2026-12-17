// Key bindings: the default keys of the command registry, extensions' keys
// and the user's keybindings.json, and what a key press runs. As in VS Code
// the user's keys win; extensions' keys never take or remove a built-in key.

import { COMMANDS, type CommandSpec } from "./commands"
import { keysLabel, parseKeys, sameChord, sameKeys, type Chord } from "./keys"
import { t } from "./l10n"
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
  if (!keys) return { error: t('"{0}" is not a key', entry.key) }
  const whenText = entry.when?.trim() ?? ""
  let when: When | null = null
  if (whenText) {
    const parsed = parseWhen(whenText)
    if ("error" in parsed) return { error: t('when "{0}": {1}', whenText, parsed.error) }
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
 * the user's entries in file order. An entry whose command starts with `-`
 * removes bindings (see `remove`): an extension's, from extensions' keys
 * only; a user's, from every binding before it. */
export function compileBindings(defaults: Binding[], extension: EntryLike[], user: EntryLike[]): { bindings: Binding[]; errors: string[] } {
  const parsed = (entries: EntryLike[], source: Source) => entries.map((e) => binding(e, source))
  const own = parsed(extension, "extension").flatMap((b) => ("error" in b ? [] : [b]))
  // Extensions' removals apply to extensions' keys: a built-in key such as
  // Ctrl+Q for quit stays.
  const extensionKeys = own.filter((b) => !b.command.startsWith("-"))
  for (const b of own) if (b.command.startsWith("-")) remove(extensionKeys, b)
  const bindings: Binding[] = [...extensionKeys, ...defaults]
  const errors: string[] = []
  for (const b of parsed(user, "user")) {
    if ("error" in b) {
      errors.push(b.error)
      continue
    }
    if (b.command.startsWith("-")) remove(bindings, b)
    else if (b.keys.length > 0) bindings.push(b)
  }
  return { bindings, errors }
}

/** Removes the bindings the `-command` binding `removal` names: that
 * command, with its key (any key when it has none) and its `when` clause
 * (any when it has none). */
function remove(bindings: Binding[], removal: Binding): void {
  const command = removal.command.slice(1)
  const when = sameWhen(removal.whenText)
  for (let i = bindings.length - 1; i >= 0; i--) {
    const old = bindings[i]!
    const same = old.command === command && (removal.keys.length === 0 || sameKeys(old.keys, removal.keys)) && (!removal.whenText || sameWhen(old.whenText) === when)
    if (same) bindings.splice(i, 1)
  }
}

/** A `when` clause without the spaces outside its quoted strings, so that
 * `a&&b` and `a && b` compare equal. */
function sameWhen(text: string): string {
  let out = ""
  let quote = ""
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = ""
    } else if (ch === "'" || ch === '"') quote = ch
    else if (/\s/.test(ch)) continue
    out += ch
  }
  return out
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

/** The key the palette shows for a command, as VS Code: the user's last
 * key for it, else its first default key, else an extension's first. */
export function keyLabelOf(bindings: Binding[], command: string): string | undefined {
  const own = bindings.filter((b) => b.command === command)
  const shown = own.findLast((b) => b.source === "user") ?? own.find((b) => b.source === "default") ?? own[0]
  return shown ? keysLabel(shown.keys) : undefined
}
