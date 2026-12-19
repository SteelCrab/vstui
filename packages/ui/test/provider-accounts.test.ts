import { expect, test } from "bun:test"
import { chmodSync, existsSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { accountIdPattern, ProviderAccounts } from "../src/provider-accounts"
import { tempDir } from "./temp"

function fixture() {
  const root = tempDir("vstui-accounts-")
  const settings = join(root, "settings.json")
  const file = join(root, "accounts.json")
  return { root, settings, file, store: new ProviderAccounts(settings) }
}

test("adding a private profile leaves the selected account untouched", () => {
  const { file, root, settings, store } = fixture()
  expect(store.list()).toEqual([])
  expect(existsSync(file)).toBe(false)
  const first = store.add("codex", " Work ")
  expect(first.id).toMatch(accountIdPattern)
  expect(first.label).toBe("Work")
  expect(store.active("codex")).toBeUndefined()
  store.select("codex", first.id)
  const second = store.add("codex", "Home")
  const claude = store.add("claude", "Work")
  expect(store.active("codex")).toEqual(first)
  expect(store.active("claude")).toBeUndefined()
  expect(store.directory(first.id)).toBe(join(root, "accounts", first.id))
  expect(statSync(store.directory(first.id)).mode & 0o777).toBe(0o700)
  expect(statSync(join(root, "accounts")).mode & 0o777).toBe(0o700)
  expect(statSync(file).mode & 0o777).toBe(0o600)
  expect(readdirSync(root).sort()).toEqual(["accounts", "accounts.json"])
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ accounts: [first, second, claude], active: { codex: first.id } })
  const reopened = new ProviderAccounts(settings)
  reopened.select("claude", claude.id)
  reopened.rename(first.id, "Office")
  expect(store.active("codex")?.label).toBe("Office")
  expect(store.active("claude")).toEqual(claude)
  store.select("codex")
  expect(reopened.active("codex")).toBeUndefined()
  expect(reopened.active("claude")).toEqual(claude)
})

test("forgetting a selected account keeps its private files intact", () => {
  const { store } = fixture()
  const profile = store.add("claude", "Private")
  const marker = join(store.directory(profile.id), "marker")
  writeFileSync(marker, "keep")
  store.select("claude", profile.id)
  store.remove(profile.id)
  expect(store.active("claude")).toBeUndefined()
  expect(store.list()).toEqual([])
  expect(() => store.directory(profile.id)).toThrow()
  expect(readFileSync(marker, "utf8")).toBe("keep")
})

test("rejects invalid labels, paths and cross-provider selections without writing", () => {
  const { file, store } = fixture()
  const profile = store.add("codex", "Work")
  const before = readFileSync(file, "utf8")
  for (const label of ["  ", "woRK", "x".repeat(65), "unsafe\u001b[2m"]) expect(() => store.add("codex", label)).toThrow()
  expect(() => store.select("claude", profile.id)).toThrow()
  expect(() => store.directory("../other")).toThrow()
  expect(() => store.remove("../other")).toThrow()
  expect(() => store.rename("removed", "Work")).toThrow()
  expect(() => new ProviderAccounts("").add("codex", "Work")).toThrow()
  expect(readFileSync(file, "utf8")).toBe(before)
})

test("never follows a profile, accounts folder or metadata symlink", () => {
  const { root, file, store } = fixture()
  const account = store.add("codex", "Home")
  const profile = store.directory(account.id)
  const directory = join(root, "accounts")
  renameSync(profile, profile + "-old")
  symlinkSync(profile + "-old", profile)
  expect(() => store.directory(account.id)).toThrow()
  expect(() => store.select("codex", account.id)).toThrow()
  renameSync(directory, directory + "-old")
  symlinkSync(directory + "-old", directory)
  expect(() => store.add("codex", "New")).toThrow()
  const other = fixture()
  symlinkSync(file, other.file)
  expect(() => other.store.list()).toThrow()
})

test("refuses corrupted, public or forged metadata and leaves it untouched", () => {
  const { store, file } = fixture()
  const profile = store.add("codex", "Valid")
  chmodSync(file, 0o644)
  expect(() => store.list()).toThrow()
  chmodSync(file, 0o600)
  for (const text of [
    "{", "null", JSON.stringify({ accounts: [{ ...profile, id: "../other" }], active: {} }),
    JSON.stringify({ accounts: [profile], active: { claude: profile.id } }),
    JSON.stringify({ accounts: [profile, profile], active: {} }),
  ]) {
    writeFileSync(file, text)
    expect(() => store.add("claude", "Other")).toThrow()
    expect(readFileSync(file, "utf8")).toBe(text)
  }
})
