// An extension's package.json: who it is, when it starts, and what it adds.

import type { SettingKind, SettingSchema, SettingValue } from "@vstui/protocol"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { t } from "../l10n"
import { parseWhen } from "../when"

/** A contributed command. `english` is its "Category: Title" from
 * package.nls.json when the display language shows another: the palette
 * finds the command by it too. While its `enablement` clause is false the
 * palette leaves it out and its keybindings do not run it. */
export type CommandContribution = { command: string; title: string; category: string | undefined; english?: string; enablement?: string }
/** An entry of `menus.commandPalette`: the command shows in the palette
 * while any of its entries' clauses holds; `when` null always holds. */
export type PaletteEntry = { command: string; when: string | null }
export type KeybindingContribution = { command: string; key: string; when: string | undefined; args: unknown }
export type LanguageContribution = { id: string; extensions: string[]; filenames: string[] }

export type ExtensionManifest = {
  /** `publisher.name` as the package.json spells it; VS Code's extension id. */
  id: string
  /** The id in lower case: ids compare without case. */
  key: string
  name: string
  publisher: string
  version: string
  displayName: string
  description: string
  /** The folder of the extension. */
  path: string
  /** The absolute path of the module to load; none for a theme-only extension. */
  main: string | undefined
  /** Declared events, then `onCommand:` for each contributed command. */
  activationEvents: string[]
  commands: CommandContribution[]
  /** `contributes.menus.commandPalette`. */
  commandPalette: PaletteEntry[]
  keybindings: KeybindingContribution[]
  languages: LanguageContribution[]
  /** The default of every configuration key, whatever its type. */
  defaults: Record<string, unknown>
  /** `contributes.configuration` as written: a list of sections. */
  configuration: ConfigurationSection[]
  themes: unknown[]
  snippets: unknown[]
  grammars: unknown[]
  /** The whole package.json, as VS Code's `extension.packageJSON`. */
  packageJSON: Record<string, unknown>
  /** What is wrong in the manifest but does not stop the extension, such
   * as a `when` clause that does not parse: for the extension host's log. */
  warnings: string[]
}

type ConfigurationSection = { title?: string; properties?: Record<string, Property> }
type Property = {
  type?: unknown
  default?: unknown
  description?: string
  markdownDescription?: string
  enum?: unknown[]
  minimum?: number
  maximum?: number
  items?: { type?: unknown }
  scope?: string
}

/** The bound of an integer setting without one: what a JavaScript number holds exactly. */
const MAX_SAFE = Number.MAX_SAFE_INTEGER

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : isObject(v) ? [v as T] : [])
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined)

/** The settings the extension lists in `capabilities.untrustedWorkspaces.restrictedConfigurations`:
 * such as a program's path, which a workspace must not choose. */
function restrictedSettings(manifest: ExtensionManifest): string[] {
  const capabilities = manifest.packageJSON.capabilities
  const untrusted = isObject(capabilities) ? capabilities.untrustedWorkspaces : undefined
  const keys = isObject(untrusted) ? untrusted.restrictedConfigurations : undefined
  return Array.isArray(keys) ? keys.filter((k): k is string => typeof k === "string") : []
}

/** Whether the extension may run in Restricted Mode: `false` only when its
 * manifest says `capabilities.untrustedWorkspaces.supported: false`. */
export function runsUntrusted(manifest: ExtensionManifest): boolean {
  const capabilities = manifest.packageJSON.capabilities
  const untrusted = isObject(capabilities) ? capabilities.untrustedWorkspaces : undefined
  return !isObject(untrusted) || untrusted.supported !== false
}

/** A publisher or extension name as VS Code takes it. */
export function isExtensionName(value: string): boolean {
  return /^[a-z0-9][a-z0-9-]*$/i.test(value)
}

/** A semver-like version: numbers with dots, then an optional -prerelease
 * and +build. Never a path. */
export function isVersion(value: string): boolean {
  return /^\d+(\.\d+)*(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.test(value) && !value.includes("..")
}

/** The `package.nls` messages of an extension: those of the display
 * language, and those of package.nls.json (English). */
export type Nls = { localized: Record<string, string>; english: Record<string, string> }

/** C0 and C1 controls but tab and line feed: a manifest's texts must not
 * draw on the terminal, and keep their tabs and paragraphs (a "\r\n" is a
 * line break). */
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g

/** One package.nls file's messages: a text, or `{ message, comment }`. A
 * missing or malformed file has none. */
function readNlsFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {}
  try {
    const json: unknown = JSON.parse(readFileSync(path, "utf8"))
    if (!isObject(json)) return {}
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(json)) {
      const text = typeof value === "string" ? value : isObject(value) ? str(value.message) : undefined
      if (text !== undefined) out[key] = text.replace(CONTROLS, "")
    }
    return out
  } catch {
    return {}
  }
}

/** The package.nls messages in an extension folder for `locale`, as VS Code
 * reads them: package.nls.<locale>.json, else that of its language (zh for
 * zh-tw), over package.nls.json. */
export function readNls(path: string, locale: string): Nls {
  const english = readNlsFile(join(path, "package.nls.json"))
  if (locale === "en") return { localized: english, english }
  const language = locale.split("-")[0]!
  const exact = readNlsFile(join(path, `package.nls.${locale}.json`))
  const own = Object.keys(exact).length > 0 || language === locale ? exact : readNlsFile(join(path, `package.nls.${language}.json`))
  return { localized: { ...english, ...own }, english }
}

/** Whether a text is a `%key%` of package.nls. */
function isNlsKey(value: string): boolean {
  return value.length >= 3 && value.startsWith("%") && value.endsWith("%")
}

/** A `%key%` text's message, or the text itself. */
function nlsText(value: string, messages: Record<string, string>): string {
  if (!isNlsKey(value)) return value
  const key = value.slice(1, -1)
  return Object.hasOwn(messages, key) ? messages[key]! : value
}

function replaceNls(value: unknown, messages: Record<string, string>): unknown {
  if (typeof value === "string") return nlsText(value, messages)
  if (Array.isArray(value)) return value.map((v) => replaceNls(v, messages))
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replaceNls(v, messages)]))
  return value
}

/** The package.json with the `%key%` texts of its display name, its
 * description and its contributions in the display language. */
export function localizeManifest(json: unknown, nls: Nls, which: keyof Nls = "localized"): unknown {
  if (!isObject(json)) return json
  const messages = nls[which]
  if (Object.keys(messages).length === 0) return json
  const out: Record<string, unknown> = { ...json }
  for (const field of ["displayName", "description", "contributes"]) if (field in json) out[field] = replaceNls(json[field], messages)
  return out
}

/** A clause of the manifest when it parses; else null and a warning, as
 * VS Code logs a bad clause and goes on as if it held. */
function clause(text: string, where: string, warnings: string[]): string | null {
  const parsed = parseWhen(text)
  if ("when" in parsed) return text
  const shown = text.length > 80 ? `${text.slice(0, 80)}…` : text
  warnings.push(`${where} ${JSON.stringify(shown)}: ${parsed.error}`)
  return null
}

/** `contributes.menus.commandPalette`: its command entries. */
function paletteEntries(contributes: Record<string, unknown>, warnings: string[]): PaletteEntry[] {
  const menus = isObject(contributes.menus) ? contributes.menus : {}
  return list<unknown>(menus.commandPalette).flatMap((entry) => {
    const command = isObject(entry) ? str(entry.command) : undefined
    if (!command || !isObject(entry)) return []
    const when = str(entry.when)
    return [{ command, when: when === undefined ? null : clause(when, `menus.commandPalette: ${command}: when`, warnings) }]
  })
}

/** A command's palette title: "Category: Title". */
const commandTitle = (c: { title: string; category: string | undefined }) => (c.category ? `${c.category}: ${c.title}` : c.title)

/** Reads a package.json, with `nls` for its `%key%` texts; throws when it
 * lacks what every extension has. */
export function parseManifest(raw: unknown, path: string, nls?: Nls): ExtensionManifest {
  if (!isObject(raw)) throw new Error(t("package.json is not an object"))
  const json = (nls ? localizeManifest(raw, nls) : raw) as Record<string, unknown>
  const englishCommands = nls ? commandsOf(localizeManifest(raw, nls, "english") as Record<string, unknown>) : []
  const need = (field: string): string => {
    const value = str(json[field])
    if (!value) throw new Error(t("package.json has no {0}", field))
    return value
  }
  const name = need("name")
  const publisher = need("publisher")
  const version = need("version")
  // They name the extension's folder: they must not leave the extensions folder.
  for (const [field, value] of [["publisher", publisher], ["name", name]] as const) {
    if (!isExtensionName(value)) throw new Error(t("package.json: the {0} {1} is not a valid extension {0}", field, JSON.stringify(value)))
  }
  if (!isVersion(version)) throw new Error(t("package.json: the version {0} is not a version such as 1.2.3", JSON.stringify(version)))
  const contributes = isObject(json.contributes) ? json.contributes : {}
  const warnings: string[] = []
  const commands: CommandContribution[] = commandsOf(json).map((raw) => {
    const { enablement, ...rest } = raw
    const valid = enablement === undefined ? null : clause(enablement, `contributes.commands: ${raw.command}: enablement`, warnings)
    const c: CommandContribution = valid === null ? rest : { ...rest, enablement: valid }
    const english = englishCommands.find((e) => e.command === c.command)
    // A %key% that package.nls.json lacks is no English title to show.
    if (!english || [english.title, english.category].some((text) => text !== undefined && isNlsKey(text))) return c
    return commandTitle(english) !== commandTitle(c) ? { ...c, english: commandTitle(english) } : c
  })
  const commandPalette = paletteEntries(contributes, warnings)
  const declared = list<unknown>(json.activationEvents).filter((e): e is string => typeof e === "string")
  const implicit = commands.map((c) => `onCommand:${c.command}`).filter((e) => !declared.includes(e))
  const configuration = list<ConfigurationSection>(contributes.configuration).filter(isObject)
  const defaults: Record<string, unknown> = {}
  for (const section of configuration) {
    for (const [key, prop] of Object.entries(section.properties ?? {})) defaults[key] = isObject(prop) ? (prop.default ?? null) : null
  }
  const main = str(json.main)
  return {
    id: `${publisher}.${name}`,
    key: `${publisher}.${name}`.toLowerCase(),
    name,
    publisher,
    version,
    displayName: str(json.displayName) ?? name,
    description: str(json.description) ?? "",
    path,
    main: main ? join(path, main) : undefined,
    activationEvents: [...declared, ...implicit],
    commands,
    commandPalette,
    keybindings: list<Record<string, unknown>>(contributes.keybindings).flatMap((k) => {
      const key = str(process.platform === "darwin" ? (k.mac ?? k.key) : (k.linux ?? k.key))
      const command = str(k.command)
      return key && command ? [{ command, key, when: str(k.when), args: k.args }] : []
    }),
    languages: list<Record<string, unknown>>(contributes.languages).flatMap((l) => {
      const id = str(l.id)
      const strings = (v: unknown) => list<unknown>(v).filter((s): s is string => typeof s === "string")
      return id ? [{ id, extensions: strings(l.extensions), filenames: strings(l.filenames) }] : []
    }),
    defaults,
    configuration,
    themes: list(contributes.themes),
    snippets: list(contributes.snippets),
    grammars: list(contributes.grammars),
    packageJSON: json,
    warnings,
  }
}

/** The contributed commands of a package.json. */
function commandsOf(json: Record<string, unknown>): CommandContribution[] {
  const contributes = isObject(json.contributes) ? json.contributes : {}
  return list<Record<string, unknown>>(contributes.commands).flatMap((c) => {
    const command = str(c.command)
    if (!command) return []
    const title = typeof c.title === "string" ? c.title : isObject(c.title) ? (str(c.title.value) ?? command) : command
    const enablement = str(c.enablement)
    const category = typeof c.category === "string" ? c.category : undefined
    return [enablement === undefined ? { command, title, category } : { command, title, category, enablement }]
  })
}

/** VS Code's title of a setting: the last part of its key in words,
 * `hello.greetingText` → `Greeting Text`. */
export function settingTitle(key: string): string {
  const last = key.split(".").pop() ?? key
  const words = last.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** What kind of setting a property is, and its default, when the settings
 * view can edit it; null for other types (objects, unions, mixed enums). */
function settingKind(prop: Property): { kind: SettingKind; default: SettingValue } | null {
  const given = prop.default
  const enumValues = prop.enum
  switch (prop.type) {
    case "boolean":
      return { kind: { type: "boolean" }, default: typeof given === "boolean" ? given : false }
    case "integer": {
      // Bounds past what a number holds exactly are clamped: the server takes 64-bit integers.
      const clamp = (n: number) => Math.max(-MAX_SAFE, Math.min(MAX_SAFE, n))
      const min = typeof prop.minimum === "number" && !Number.isNaN(prop.minimum) ? clamp(Math.ceil(prop.minimum)) : -MAX_SAFE
      const max = typeof prop.maximum === "number" && !Number.isNaN(prop.maximum) ? clamp(Math.floor(prop.maximum)) : MAX_SAFE
      if (min > max) return null
      const value = Number.isInteger(given) ? (given as number) : 0
      return { kind: { type: "integer", min, max }, default: Math.max(min, Math.min(max, value)) }
    }
    case "number": {
      const finite = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : null)
      const min = finite(prop.minimum)
      const max = finite(prop.maximum)
      if (min !== null && max !== null && min > max) return null
      return { kind: { type: "number", min, max }, default: finite(given) ?? min ?? 0 }
    }
    case "string": {
      if (enumValues) {
        if (enumValues.length === 0 || !enumValues.every((o) => typeof o === "string")) return null
        const options = enumValues as string[]
        return { kind: { type: "enum", options }, default: typeof given === "string" && options.includes(given) ? given : options[0]! }
      }
      return { kind: { type: "string" }, default: typeof given === "string" ? given : "" }
    }
    case "array":
      if (prop.items?.type !== "string") return null
      return { kind: { type: "stringList" }, default: Array.isArray(given) ? given.filter((s): s is string => typeof s === "string") : [] }
  }
  return null
}

/** The settings an extension adds that the settings view can edit, under
 * its configuration title. VS Code's machine and application settings
 * are user-only: a workspace must not set them. */
export function contributedSettings(manifest: ExtensionManifest): SettingSchema[] {
  const restricted = restrictedSettings(manifest)
  return manifest.configuration.flatMap((section) =>
    Object.entries(section.properties ?? {}).flatMap(([key, prop]) => {
      if (!isObject(prop)) return []
      const setting = settingKind(prop)
      if (!setting) return []
      return [
        {
          key,
          title: settingTitle(key),
          group: section.title ?? manifest.displayName,
          description: prop.markdownDescription ?? prop.description ?? "",
          kind: setting.kind,
          default: setting.default,
          userOnly: prop.scope === "machine" || prop.scope === "application" || restricted.includes(key),
        },
      ]
    }),
  )
}
