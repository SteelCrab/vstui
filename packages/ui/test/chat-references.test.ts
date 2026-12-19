import { expect, test } from "bun:test"
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ChatFiles } from "../src/chat-files"
import { fileReference, localSkills, ReferenceSearch, referenceQuery } from "../src/chat-references"
import { ChatInput } from "../src/line-input"
import type { RpcClient } from "../src/rpc"
import { tempDir } from "./temp"

function fixture() {
  const root = tempDir("vstui-ref-")
  const home = tempDir("vstui-ref-home-")
  const skill = (base: string, path: string, name: string) => {
    const dir = join(base, path, name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "SKILL.md"), "Instructions for " + name)
  }
  return { root, home, skill }
}

test("skill discovery filters approved directories and isolates the chosen account", async () => {
  const { root, home, skill } = fixture()
  skill(root, ".agents/skills", "audit-tests")
  skill(root, ".claude/skills", "format-code")
  skill(home, ".agents/skills", "my-pipeline")
  skill(home, ".codex/skills/.system", "starter")
  skill(home, ".claude/skills", "compose")
  skill(home, "account/skills", "separate")
  symlinkSync(join(home, ".claude/skills/compose"), join(root, ".agents/skills/linked"))
  const env = { HOME: home }
  const found = await localSkills(root, env)
  expect(found.map(s => s.token)).toEqual(["$audit-tests", "$compose", "$format-code", "$my-pipeline", "$starter"])
  const selected = await localSkills(root, env, join(home, "account"))
  expect(selected.map(s => s.token)).toEqual(["$audit-tests", "$format-code", "$my-pipeline", "$separate"])
  const menu = new ReferenceSearch({ call: async () => { throw new Error("Unexpected server call") } }, root, env)
  const suggestions = await menu.matches({ prefix: "$", search: "audt", length: 5 })
  expect(suggestions.map(item => item.label)).toEqual(["$audit-tests"])
})

test("typed triggers use code point cursor positions and skip email, escaped dollars and shell variables", () => {
  const input = new ChatInput()
  for (const literal of ["a@example", "user$money", "$HOME", "$1", "$_", "$$", "${HOME}", "echo $(date)", "\\$name", "@../secret", "@~"]) {
    input.set(literal)
    expect(referenceQuery(input), literal).toBeUndefined()
  }
  input.set("초안 🙂\n@문서 나머지")
  input.cursor = [..."초안 🙂\n@문서"].length
  const query = referenceQuery(input)!
  expect(query).toEqual({ prefix: "@", search: "문서", length: 3 })
  input.replaceBeforeCursor(query.length, "@문서.md")
  expect(input.text).toBe("초안 🙂\n@문서.md 나머지")
  expect(input.beforeCursor(6)).toBe("@문서.md")
})

test("a selection follows its explicit marker through edit, copy, removal and text-file changes", async () => {
  const { root } = fixture()
  const file = join(root, "my notes.md")
  writeFileSync(file, "approved text")
  const input = new ChatInput()
  const files = new ChatFiles()
  const ref = fileReference(root, "my notes.md")!
  input.set("한글 " + ref.token + " review")
  files.syncReferences(input)
  expect(files.count).toBe(0)
  await files.select(ref)
  files.syncReferences(input)
  expect(files.names).toEqual(['@"my notes.md"'])
  expect(await files.prompt(input.text)).toContain("approved text")
  const copy = files.copy()
  files.remove(0)
  expect(input.text).toBe("한글 review")
  expect(files.count).toBe(0)
  await files.select(ref)
  input.set('@"my notes.md"not-selected')
  files.syncReferences(input)
  expect(files.count).toBe(0)
  expect(copy.count).toBe(1)
  writeFileSync(file, "different text")
  await expect(copy.prompt("queued")).rejects.toThrow("changed")
})

test("project references reject absolute paths, arbitrary parent paths, oversized files and links even after a queue delay", async () => {
  const { root, home } = fixture()
  const rpc = { call: async () => ({ items: ["notes.txt", "/etc/hosts", "../x", ".git/config", "photo.png", "a\nb"].map(path => ({ path })) }) } as unknown as Pick<RpcClient, "call">
  const search = new ReferenceSearch(rpc, root, { HOME: home })
  const suggestions = await search.matches({ prefix: "@", search: "", length: 1 })
  expect(suggestions.map(item => item.label)).toEqual(["@notes.txt"])
  const files = new ChatFiles()
  writeFileSync(join(root, "notes.txt"), "x".repeat(32 * 1024 + 1))
  await expect(files.select(suggestions[0]!)).rejects.toThrow("UTF-8")
  mkdirSync(join(root, "src"))
  writeFileSync(join(root, "src", "safe.txt"), "same content")
  const ref = fileReference(root, "src/safe.txt")!
  await files.select(ref)
  renameSync(join(root, "src"), join(home, "src"))
  symlinkSync(join(home, "src"), join(root, "src"))
  await expect(files.prompt("queued")).rejects.toThrow("changed")
  await expect(new ChatFiles().select(ref)).rejects.toThrow("outside")
})
