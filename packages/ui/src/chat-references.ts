import { lstat, opendir } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join } from "node:path"
import { fuzzyMatch } from "./fuzzy"
import { t } from "./l10n"
import type { ChatInput } from "./line-input"
import { IMAGE } from "./local-attachment"
import type { RpcClient } from "./rpc"

export type ChatReference = { kind: "skill" | "file"; root: string; path: string; token: string }
type Suggestion = ChatReference & { label: string; detail: string }
type Query = { prefix: "$" | "@"; search: string; length: number }
const MAX_RESULTS = 50
const MAX_SKILLS = 512
const unsafe = /[\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u

/** Called only while completing a marker the user typed. Pasting a sentence,
 * reopening a draft, or moving over a marker does not activate it. */
export function referenceQuery(input: ChatInput): Query | undefined {
  const prefix = input.beforeCursor(258)
  const match = /(?:^|\s)([$@])([^\s$@]{0,255})$/u.exec(prefix)
  if (!match) return
  const search = match[2]!
  if (unsafe.test(search)) return
  if (match[1] === "$") {
    if (search && (!/^[\p{L}][\p{L}\p{M}\p{N}_.-]*$/u.test(search) || /^[A-Z_][A-Z_0-9]*$/.test(search))) return
    return { prefix: "$", search, length: 1 + [...search].length }
  }
  if (search.startsWith("/") || search.includes("..") || search.startsWith("~")) return
  return { prefix: "@", search, length: 1 + [...search].length }
}

function safePath(path: string): boolean {
  return path.length <= 4096 && !unsafe.test(path) && !isAbsolute(path)
    && path.split("/").every(part => part && part !== "." && part !== ".." && part !== ".git")
}

export function fileReference(root: string, path: string): Suggestion | undefined {
  if (!safePath(path) || IMAGE.test(path)) return
  const display = path.normalize()
  const token = "@" + (/[\s"']/.test(display) ? JSON.stringify(display) : display)
  return { root, path, token, kind: "file", label: "@" + basename(display), detail: dirname(display) === "." ? "" : dirname(display) }
}

export type SkillEnvironment = Record<string, string | undefined>

type Folder = { root: string; subdir: string; detail: string }

function skillFolders(root: string, env: SkillEnvironment, account?: string): Folder[] {
  const folders = [".agents", ".codex", ".claude"].map(folder => ({
    root, subdir: folder + "/skills", detail: folder + "/skills",
  }))
  const home = env.HOME || homedir()
  folders.push({ root: home, subdir: ".agents/skills", detail: "~/.agents/skills" })
  if (account) folders.push({ root: account, subdir: "skills", detail: t("Provider Accounts") })
  else {
    folders.push({ root: env.CODEX_HOME || join(home, ".codex"), subdir: "skills", detail: "Codex" })
    folders.push({ root: env.CLAUDE_CONFIG_DIR || join(home, ".claude"), subdir: "skills", detail: "Claude Code" })
  }
  return folders
}

async function isDirectory(root: string, path: string): Promise<boolean> {
  if (!isAbsolute(root) || !safePath(path)) return false
  let dir = root
  if (!(await lstat(dir)).isDirectory()) return false
  for (const part of path.split("/")) {
    dir = join(dir, part)
    if (!(await lstat(dir)).isDirectory()) return false
  }
  return true
}

/** List skill directories only. Do not read instructions until the user selects one. */
export async function localSkills(root: string, env: SkillEnvironment, account?: string): Promise<Suggestion[]> {
  const skills = new Map<string, Suggestion>()
  const folders = skillFolders(root, env, account)
  for (const { root, subdir, detail } of folders) {
    try {
      if (!await isDirectory(root, subdir)) continue
      const dir = await opendir(join(root, subdir))
      let inspected = 0
      for await (const entry of dir) {
        if (++inspected > MAX_SKILLS || skills.size >= MAX_SKILLS) break
        if (!entry.isDirectory()) continue
        if (entry.name === ".system" && !subdir.endsWith("/.system")) {
          folders.push({ root, subdir: subdir + "/.system", detail: detail + " · .system" })
          continue
        }
        const name = entry.name.normalize()
        if (!/^[\p{L}][\p{L}\p{M}\p{N}_.-]{0,127}$/u.test(name)) continue
        const path = subdir + "/" + entry.name + "/SKILL.md"
        const file = join(root, path)
        const stat = await lstat(file).catch(() => undefined)
        if (stat?.isFile() && stat.nlink === 1 && stat.size > 0) {
          skills.set(file, { root, path, kind: "skill", token: "$" + name, label: "$" + name, detail })
        }
      }
    } catch {
      // Most users only have one provider's skill directory.
    }
  }
  return [...skills.values()].sort((a, b) => a.label.localeCompare(b.label))
}

/** Recheck every ancestor at dispatch, including after a queued turn waits. */
export async function referencePath(ref: ChatReference): Promise<string> {
  const { root, path } = ref
  const invalid = () => new Error(t("Skipped changes outside the workspace."))
  if (!isAbsolute(root) || !safePath(path)) throw invalid()
  const parent = dirname(path)
  if (parent === "." ? !(await lstat(root)).isDirectory() : !await isDirectory(root, parent)) throw invalid()
  const file = join(root, path)
  const stat = await lstat(file)
  if (!stat.isFile() || stat.nlink !== 1) throw invalid()
  return file
}

export class ReferenceSearch {
  private skills?: Suggestion[]

  constructor(private rpc: Pick<RpcClient, "call">, private root: string, private env: SkillEnvironment, private account?: string) {}

  async matches({ prefix, search }: Query): Promise<Suggestion[]> {
    if (prefix === "@") {
      const result = await this.rpc.call("files/search", { query: search, limit: MAX_RESULTS })
      return result.items.flatMap(({ path }) => fileReference(this.root, path) ?? [])
    }
    this.skills ??= await localSkills(this.root, this.env, this.account)
    return this.skills.map(skill => ({ skill, match: fuzzyMatch(search, skill.label.slice(1)) }))
      .filter(row => row.match)
      .sort((a, b) => b.match!.score - a.match!.score)
      .slice(0, MAX_RESULTS)
      .map(row => row.skill)
  }
}
