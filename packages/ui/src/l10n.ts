// The display language's messages, as VS Code's `vscode.l10n`: the English
// text is the key, `{0}` placeholders take the arguments, and a message a
// bundle lacks stays English. Bundles are `l10n/bundle.l10n.<locale>.json`
// (`{ "English text": "translation" }`), read once at start and at restart.
//
// Call `t()` with a string literal, where the text is shown, never at module
// load: the catalog test (test/l10n-catalog.test.ts) collects the literals,
// and a restart changes the language.

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

/** A display language: VS Code's locale id and its name in itself. */
export type Locale = { id: string; name: string }

/** VS Code's language packs, in the order of its Configure Display Language. */
export const LOCALES: readonly Locale[] = [
  { id: "zh-cn", name: "简体中文" },
  { id: "zh-tw", name: "繁體中文" },
  { id: "ja", name: "日本語" },
  { id: "ko", name: "한국어" },
  { id: "de", name: "Deutsch" },
  { id: "fr", name: "Français" },
  { id: "es", name: "Español" },
  { id: "it", name: "Italiano" },
  { id: "pt-br", name: "Português (Brasil)" },
  { id: "ru", name: "Русский" },
  { id: "tr", name: "Türkçe" },
  { id: "pl", name: "Polski" },
  { id: "cs", name: "Čeština" },
  { id: "hu", name: "Magyar" },
]

/** English, the language of the keys. */
export const ENGLISH: Locale = { id: "en", name: "English" }

export function localeName(id: string): string {
  return LOCALES.find(locale => locale.id === id)?.name ?? ENGLISH.name
}

/** The folder of the bundles. */
export const L10N_DIR = join(import.meta.dir, "..", "l10n")

/** The bundle file of a locale. */
export function bundlePath(id: string, dir = L10N_DIR): string {
  return join(dir, `bundle.l10n.${id}.json`)
}

/** English, then the language packs that have a bundle. */
export function availableLocales(dir = L10N_DIR): string[] {
  return [ENGLISH.id, ...LOCALES.filter((l) => existsSync(bundlePath(l.id, dir))).map((l) => l.id)]
}

let locale = ENGLISH.id
let messages: Record<string, string> = {}

/** The display language in use. */
export function currentLocale(): string {
  return locale
}

/** Uses `entries` as the messages of `id`; tests use it for a language without a file. */
export function setMessages(id: string, entries: Record<string, string>): void {
  locale = id
  messages = entries
}

/** C0 and C1 control characters: a bundle must not draw on the terminal. */
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/g

/** Loads the bundle of `id`. English, or a locale without a bundle, has no
 * messages. A bundle that cannot be read leaves English and gives the
 * reason; entries that are not text are left out. */
export function loadLocale(id: string, dir = L10N_DIR): string | null {
  setMessages(ENGLISH.id, {})
  const path = bundlePath(id, dir)
  if (id === ENGLISH.id || !LOCALES.some((l) => l.id === id) || !existsSync(path)) return null
  let json: unknown
  try {
    json = JSON.parse(readFileSync(path, "utf8"))
  } catch (e) {
    return `${path}: ${e instanceof Error ? e.message : String(e)}`
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return `${path}: not a JSON object`
  const entries: Record<string, string> = {}
  for (const [key, value] of Object.entries(json)) {
    if (typeof value === "string") entries[key] = value.replace(CONTROLS, "")
  }
  setMessages(id, entries)
  return null
}

/** Puts `args` into the `{0}`, `{1}` … of `text`; a placeholder without an
 * argument stays as it is. */
export function format(text: string, args: readonly unknown[]): string {
  return text.replace(/\{(\d+)\}/g, (all, index: string) => (Number(index) < args.length ? String(args[Number(index)]) : all))
}

/** The message `english` in the display language, with its placeholders
 * filled. Call it with a string literal. */
export function t(english: string, ...args: (string | number)[]): string {
  return format(lookup(english), args)
}

/** The translation of a text that is not a literal in the code: a command
 * title of the registry or a setting's text, which the catalog collects
 * from where they are declared. */
export function translate(english: string): string {
  return lookup(english)
}

/** The bundle's text for a message: own entries only, so a message such as
 * "constructor" is never an object's property. */
function lookup(english: string): string {
  return Object.hasOwn(messages, english) ? messages[english]! : english
}

/** The form for `n`: VS Code has no plural API, each form is its own message. */
export function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many
}

/** The display language as a BCP 47 tag, such as `zh-CN`. */
export function languageTag(id = locale): string {
  const [language, region] = id.split("-")
  return region ? `${language}-${region.toUpperCase()}` : language!
}

/** Upper case by the rules of the display language, as VS Code's view titles. */
export function upper(text: string): string {
  return text.toLocaleUpperCase(languageTag())
}
