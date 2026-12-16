// An extension's package.json: who it is, when it starts, and what it adds.

import type { SettingKind, SettingSchema, SettingValue } from "@vstui/protocol"
import { join } from "node:path"

export type CommandContribution = { command: string; title: string; category: string | undefined }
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

/** Reads a package.json; throws when it lacks what every extension has. */
export function parseManifest(json: unknown, path: string): ExtensionManifest {
  if (!isObject(json)) throw new Error("package.json is not an object")
  const need = (field: string): string => {
    const value = str(json[field])
    if (!value) throw new Error(`package.json has no ${field}`)
    return value
  }
  const name = need("name")
  const publisher = need("publisher")
  const version = need("version")
  // They name the extension's folder: they must not leave the extensions folder.
  for (const [field, value] of [["publisher", publisher], ["name", name]] as const) {
    if (!isExtensionName(value)) throw new Error(`package.json: the ${field} ${JSON.stringify(value)} is not a valid extension ${field}`)
  }
  if (!isVersion(version)) throw new Error(`package.json: the version ${JSON.stringify(version)} is not a version such as 1.2.3`)
  const contributes = isObject(json.contributes) ? json.contributes : {}
  const commands = list<Record<string, unknown>>(contributes.commands).flatMap((c) => {
    const command = str(c.command)
    if (!command) return []
    const title = typeof c.title === "string" ? c.title : isObject(c.title) ? (str(c.title.value) ?? command) : command
    return [{ command, title, category: typeof c.category === "string" ? c.category : undefined }]
  })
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
  }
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
