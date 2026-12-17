#!/usr/bin/env bun
// The catalog of vstui's English messages, which every bundle in
// packages/ui/l10n translates: the `t("…")` literals of packages/ui/src, the
// command titles of the registry (category and name apart, as the palette
// translates them), and the titles, groups and descriptions of the built-in
// settings, as the server's schema has them. The catalog test uses it too.
//
//   bun packages/ui/scripts/l10n-catalog.ts               the English bundle on stdout
//   bun packages/ui/scripts/l10n-catalog.ts --out FILE    … written to FILE
//   bun packages/ui/scripts/l10n-catalog.ts --where       each message with where it is used
//   bun packages/ui/scripts/l10n-catalog.ts --missing ko  what bundle.l10n.ko.json lacks, in English
//   bun packages/ui/scripts/l10n-catalog.ts --check ko    the problems of bundle.l10n.ko.json (or a file)
//
// The settings come from the debug server: run `cargo build -p vstui-server`
// first (or set VSTUI_SERVER).

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import ts from "typescript"
import { COMMANDS, titleParts } from "../src/commands"
import { bundlePath, LOCALES } from "../src/l10n"
import { spawnServer } from "../src/rpc"
import { tempDir } from "../test/temp"

const UI = join(import.meta.dir, "..")
const SRC = join(UI, "src")
const REPO = join(UI, "../..")

/** Each English message and where it is used, in the order found. */
export type Messages = Map<string, string[]>

/** C0 and C1 controls: a bundle loses them (see l10n.ts), so no message has one. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/

/** The `{n}` placeholders of a text, sorted, each once. */
export function placeholders(text: string): string[] {
  return [...new Set(text.match(/\{\d+\}/g) ?? [])].sort()
}

function add(messages: Messages, key: string, where: string): void {
  const list = messages.get(key)
  if (list) list.push(where)
  else messages.set(key, [where])
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) => (e.isDirectory() ? sourceFiles(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []))
}

/** The `t("…")` literals of the UI's sources, and the calls that are wrong:
 * a message that is no string literal, has a control character, or does
 * not get one argument for each placeholder. */
export function sourceMessages(dir = SRC): { messages: Messages; errors: string[] } {
  const messages: Messages = new Map()
  const errors: string[] = []
  for (const path of sourceFiles(dir)) {
    const text = readFileSync(path, "utf8")
    if (!/\bt\(/.test(text)) continue
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
    const name = relative(UI, path)
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "t") {
        const where = `${name}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`
        const first = node.arguments[0]
        if (!first || !(ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first))) {
          errors.push(`${where}: t() takes a string literal as its message`)
        } else {
          const message = first.text
          const holes = placeholders(message)
          const expected = holes.length === 0 ? 0 : Math.max(...holes.map((h) => Number(h.slice(1, -1)))) + 1
          if (CONTROL.test(message)) errors.push(`${where}: the message has a control character: ${JSON.stringify(message)}`)
          else if (!message.trim()) errors.push(`${where}: the message is empty`)
          else if (node.arguments.length - 1 !== expected) {
            errors.push(`${where}: ${JSON.stringify(message)} needs ${expected} argument(s), has ${node.arguments.length - 1}`)
          } else add(messages, message, where)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
  }
  return { messages, errors }
}

/** The palette titles of the registry: each category and name. */
export function commandMessages(): Messages {
  const messages: Messages = new Map()
  for (const command of COMMANDS) {
    if (command.title) for (const part of titleParts(command.title)) add(messages, part, `command ${command.id}`)
  }
  return messages
}

/** The texts of the built-in settings, from the server's schema. */
export async function settingMessages(server = process.env.VSTUI_SERVER || join(REPO, "target/debug/vstui-server")): Promise<Messages> {
  if (!existsSync(server)) throw new Error(`${server} not found: run cargo build -p vstui-server`)
  const dir = tempDir("vstui-l10n-catalog-")
  // Its own config folder: no user setting or extension takes part.
  const proc = spawnServer(server, dir, join(dir, "server.log"), { VSTUI_CONFIG_DIR: dir, VSTUI_NO_DEFAULT_LANGUAGE_SERVERS: "1" })
  try {
    const state = await proc.client.call("settings/get", {})
    const messages: Messages = new Map()
    for (const s of state.schema) {
      add(messages, s.title, `setting ${s.key}`)
      add(messages, s.group, `setting ${s.key}`)
      if (s.description) add(messages, s.description, `setting ${s.key}`)
    }
    return messages
  } finally {
    await proc.stop()
  }
}

/** Every message a bundle translates, with where each is used. */
export async function collectCatalog(options: { src?: string; server?: string } = {}): Promise<{ messages: Messages; errors: string[] }> {
  const source = sourceMessages(options.src)
  const messages: Messages = new Map(source.messages)
  const errors = [...source.errors]
  for (const extra of [commandMessages(), await settingMessages(options.server)]) {
    for (const [key, where] of extra) for (const w of where) add(messages, key, w)
  }
  for (const key of messages.keys()) if (CONTROL.test(key)) errors.push(`${messages.get(key)![0]}: the message has a control character: ${JSON.stringify(key)}`)
  return { messages, errors }
}

/** What is wrong with a bundle: not every message, one no code uses, a
 * placeholder changed or dropped, an empty text, or a control character. */
export function checkBundle(messages: Messages, json: unknown): string[] {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return ["the bundle is not a JSON object"]
  const bundle = json as Record<string, unknown>
  const problems: string[] = []
  for (const key of messages.keys()) if (!(key in bundle)) problems.push(`missing: ${JSON.stringify(key)}`)
  for (const [key, value] of Object.entries(bundle)) {
    if (!messages.has(key)) {
      problems.push(`unused: ${JSON.stringify(key)}`)
      continue
    }
    if (typeof value !== "string") problems.push(`not text: ${JSON.stringify(key)}`)
    else if (!value.trim()) problems.push(`empty: ${JSON.stringify(key)}`)
    else if (CONTROL.test(value)) problems.push(`control character: ${JSON.stringify(key)} → ${JSON.stringify(value)}`)
    else if (placeholders(key).join() !== placeholders(value).join()) {
      problems.push(`placeholders: ${JSON.stringify(key)} has ${placeholders(key).join(" ") || "none"}, the translation ${placeholders(value).join(" ") || "none"}`)
    }
  }
  return problems
}

/** The bundle files of the l10n folder, by locale id. */
export function bundleFiles(dir = join(UI, "l10n")): { id: string; path: string }[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .flatMap((name) => {
      const id = /^bundle\.l10n\.(.+)\.json$/.exec(name)?.[1]
      return id ? [{ id, path: join(dir, name) }] : []
    })
    .sort((a, b) => a.id.localeCompare(b.id))
}

async function main(args: string[]): Promise<number> {
  const { messages, errors } = await collectCatalog()
  if (errors.length > 0) {
    console.error(errors.join("\n"))
    return 1
  }
  const english = (keys: Iterable<string>) => JSON.stringify(Object.fromEntries([...keys].map((k) => [k, k])), null, "\t") + "\n"
  const option = args[0]
  const value = args[1]
  if (option === "--where") {
    console.log(JSON.stringify(Object.fromEntries(messages), null, "\t"))
    return 0
  }
  if (option === "--check" || option === "--missing") {
    if (!value) throw new Error(`${option} needs a locale id or a bundle file`)
    const path = existsSync(value) ? value : bundlePath(value)
    if (!existsSync(path)) throw new Error(`${path} not found`)
    const json = JSON.parse(readFileSync(path, "utf8")) as unknown
    if (option === "--missing") {
      const have = typeof json === "object" && json !== null ? Object.keys(json) : []
      process.stdout.write(english([...messages.keys()].filter((k) => !have.includes(k))))
      return 0
    }
    const problems = checkBundle(messages, json)
    if (!LOCALES.some((l) => path.endsWith(`bundle.l10n.${l.id}.json`))) problems.unshift(`${path}: not the bundle of a known locale (${LOCALES.map((l) => l.id).join(", ")})`)
    console.log(problems.length === 0 ? `${path}: ${messages.size} messages, all translated` : problems.join("\n"))
    return problems.length === 0 ? 0 : 1
  }
  if (option === "--out") {
    if (!value) throw new Error("--out needs a file")
    writeFileSync(value, english(messages.keys()))
    console.error(`${value}: ${messages.size} messages`)
    return 0
  }
  if (option) throw new Error(`unknown option ${option}`)
  process.stdout.write(english(messages.keys()))
  return 0
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      console.error(e instanceof Error ? e.message : e)
      process.exit(1)
    },
  )
}
