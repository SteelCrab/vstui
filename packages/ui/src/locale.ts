// Display language is a local user preference, even in a remote workspace.

import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { availableLocales, ENGLISH, L10N_DIR, loadLocale, LOCALES, t } from "./l10n"
import { parseJsonc } from "./jsonc"

type Env = Record<string, string | undefined>

/** A locale as LANG, `--locale` or argv.json give it, as VS Code's lower
 * case id: `ko_KR.UTF-8` → `ko`, `zh_TW` → `zh-tw`, `C` → `en`. A language
 * without a pack keeps its own id; nothing is null. */
export function normalizeLocale(value: string): string | null {
  // The encoding (`.UTF-8`) and the modifier (`@euro`) say nothing of the language.
  const name = value.trim().split(/[.@]/)[0]!.toLowerCase().replace(/_/g, "-")
  if (!name) return null
  if (name === "c" || name === "posix") return ENGLISH.id
  const [language, ...rest] = name.split("-")
  if (language === "zh") {
    const traditional = rest.some((part) => ["tw", "hk", "mo", "hant"].includes(part))
    return traditional ? "zh-tw" : "zh-cn"
  }
  if (language === "pt") return "pt-br"
  if (LOCALES.some((l) => l.id === language) || language === ENGLISH.id) return language!
  return language || null
}

export const SYSTEM_LOCALE = "system"

/** A terminal's LANG can describe its encoding rather than its user's display language. */
function desktopLanguages(): string[] {
  if (process.platform === "win32") return [Intl.DateTimeFormat().resolvedOptions().locale]
  if (process.platform !== "darwin") return []
  try {
    const output = execFileSync("/usr/bin/defaults", ["read", "-g", "AppleLanguages"], {
      encoding: "utf8", timeout: 500, stdio: ["ignore", "pipe", "ignore"],
    })
    return output.match(/\b[a-z]{2,3}(?:[-_][a-z0-9]+)*\b/gi) ?? []
  } catch {
    return []
  }
}

type LocaleOptions = { flag?: string | null; env: Env; preferred?: readonly string[] }

/** Explicit choices override system preferences. Missing desktop preferences
 * fall back to the terminal's locale, including on headless Unix hosts. */
export function resolveLocale(options: LocaleOptions & { argv?: string | null; available: string[] }): string {
  const { env, available } = options
  const choice = options.flag?.trim() || options.argv?.trim()
  if (choice && choice.toLowerCase() !== SYSTEM_LOCALE) {
    const id = normalizeLocale(choice)
    return id && available.includes(id) ? id : ENGLISH.id
  }
  const messages = env.LC_ALL?.trim() || env.LC_MESSAGES?.trim()
  const desktop = options.preferred ?? desktopLanguages()
  const languages = !desktop.length && !messages && env.LANGUAGE ? env.LANGUAGE.split(":") : desktop
  for (const value of languages) {
    const id = normalizeLocale(value)
    if (id && available.includes(id)) return id
  }
  const system = messages || env.LANG
  const id = system && normalizeLocale(system)
  return id && available.includes(id) ? id : ENGLISH.id
}

/** Loads the display language at start: of `flag` (`--locale`), argv.json
 * or the system. A malformed argv.json or bundle means English, and
 * `notice` says why. */
export function startLocale(options: LocaleOptions & { dir?: string }): { locale: string; notice: string | null } {
  const dir = options.dir ?? L10N_DIR
  const argv = readArgvLocale(argvPath(options.env))
  const available = availableLocales(dir)
  const locale = argv.error && !options.flag ? ENGLISH.id : resolveLocale({ ...options, argv: argv.locale, available })
  const notice = useLocale(locale, dir)
  if (notice) return { locale: ENGLISH.id, notice }
  if (argv.error && !options.flag) return { locale, notice: t("The display language is English: argv.json could not be read: {0}", argv.error) }
  return { locale, notice: null }
}

/** Loads `locale`'s messages, at start and at a restart. A bundle that
 * cannot be loaded leaves English, and the message says why. */
export function useLocale(locale: string, dir = L10N_DIR): string | null {
  const error = loadLocale(locale, dir)
  return error ? t("The display language could not be loaded: {0}", error) : null
}

/** The user config folder, as the server finds it: `$VSTUI_CONFIG_DIR`,
 * else `$XDG_CONFIG_HOME/vstui`, else `~/.config/vstui`. */
export function configDir(env: Env = process.env): string {
  if (env.VSTUI_CONFIG_DIR) return env.VSTUI_CONFIG_DIR
  if (env.XDG_CONFIG_HOME) return join(env.XDG_CONFIG_HOME, "vstui")
  return join(env.HOME || homedir(), ".config", "vstui")
}

/** VS Code keeps the display language in argv.json, not in settings.json. */
export function argvPath(env: Env = process.env): string {
  return join(configDir(env), "argv.json")
}

/** The `"locale"` of argv.json; a file that is not JSON with comments, or a
 * locale that is not text, gives none and the reason. */
export function readArgvLocale(path: string): { locale: string | null; error: string | null } {
  if (!existsSync(path)) return { locale: null, error: null }
  let json: unknown
  try {
    json = parseJsonc(readFileSync(path, "utf8"))
  } catch (e) {
    return { locale: null, error: `${path}: ${e instanceof Error ? e.message : String(e)}` }
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return { locale: null, error: `${path}: not a JSON object` }
  const value = (json as Record<string, unknown>).locale
  if (value === undefined) return { locale: null, error: null }
  if (typeof value !== "string") return { locale: null, error: `${path}: "locale" must be text, such as "ko"` }
  return { locale: value, error: null }
}

/** Sets `"locale"` in argv.json. Other keys and the comments stay; a file
 * that is not JSON with comments is not touched (it throws). */
export function writeArgvLocale(path: string, locale: string): void {
  const value = JSON.stringify(locale)
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, `{\n\t"locale": ${value}\n}\n`)
    return
  }
  const text = readFileSync(path, "utf8")
  const read = readArgvLocale(path)
  if (read.error && !read.error.includes('"locale"')) throw new Error(read.error)
  const members = topLevelMembers(text)
  if (!members) throw new Error(`${path}: not a JSON object`)
  // JSON keeps the last of two equal keys: that is the one to change.
  const own = members.list.filter((m) => m.key === "locale").at(-1)
  const next = own
    ? text.slice(0, own.valueStart) + value + text.slice(own.valueEnd)
    : `${text.slice(0, members.open + 1)}\n\t"locale": ${value}${members.list.length > 0 ? "," : ""}${text.slice(members.open + 1)}`
  writeFileSync(path, next)
}

/** Where the top-level object opens, and each member's key and value range. */
function topLevelMembers(text: string): { open: number; list: { key: string; valueStart: number; valueEnd: number }[] } | null {
  let open = -1
  const list: { key: string; valueStart: number; valueEnd: number }[] = []
  let depth = 0
  let key: string | null = null
  let valueStart = -1
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++
      continue
    }
    if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2)
      i = end < 0 ? text.length : end + 1
      continue
    }
    if (c === '"') {
      let j = i + 1
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1
      const token = text.slice(i, j + 1)
      if (depth === 1 && key === null && valueStart < 0) key = JSON.parse(token) as string
      else if (depth === 1 && valueStart === i) close(j + 1)
      i = j
      continue
    }
    if (c === "{" || c === "[") {
      if (depth === 0 && c === "{" && open < 0) open = i
      depth++
      continue
    }
    if (c === "}" || c === "]") {
      depth--
      if (depth === 1 && valueStart >= 0) close(i + 1)
      continue
    }
    if (depth === 1 && c === ":" && key !== null) {
      valueStart = skipTrivia(text, i + 1)
      continue
    }
    // A number, true, false or null ends before the next separator.
    if (depth === 1 && valueStart === i && !/\s/.test(c)) {
      let j = i
      while (j < text.length && !/[\s,}/]/.test(text[j]!)) j++
      close(j)
      i = j - 1
    }
  }
  function close(end: number): void {
    list.push({ key: key!, valueStart, valueEnd: end })
    key = null
    valueStart = -1
  }
  return open < 0 ? null : { open, list }
}

/** The index of the first char from `i` on that is no white space or comment. */
function skipTrivia(text: string, i: number): number {
  while (i < text.length) {
    if (/\s/.test(text[i]!)) i++
    else if (text.startsWith("//", i)) i = text.includes("\n", i) ? text.indexOf("\n", i) : text.length
    else if (text.startsWith("/*", i)) i = text.includes("*/", i + 2) ? text.indexOf("*/", i + 2) + 2 : text.length
    else break
  }
  return i
}
