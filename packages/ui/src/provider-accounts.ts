import { randomUUID } from "node:crypto"
import { lstatSync, mkdirSync, rmdirSync } from "node:fs"
import { dirname, isAbsolute, join } from "node:path"
import { t } from "./l10n"
import { isPrivate, readPrivateJson, writePrivateJson } from "./private-config"

export type AccountProvider = "codex" | "claude"
export type ProviderAccount = { id: string; provider: AccountProvider; label: string }
type Accounts = { accounts: ProviderAccount[]; active: Partial<Record<AccountProvider, string>> }

export const accountIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function provider(value: unknown): value is AccountProvider {
  return value === "codex" || value === "claude"
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function invalid(path: string): never {
  throw new Error(t("Invalid or unsafe account storage: {0}", path))
}

function checkDirectory(path: string): void {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat?.isDirectory() || !isPrivate(stat)) invalid(path)
}

function accountName(value: unknown, accounts: ProviderAccount[] = [], kind?: AccountProvider): string {
  const label = typeof value === "string" ? value.trim() : ""
  if (!label || label.length > 64 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(label)
    || accounts.some(a => a.provider === kind && a.label.toLowerCase() === label.toLowerCase())) {
    throw new Error(t("Invalid account name."))
  }
  return label
}

/** Only display names, provider names and local IDs live in accounts.json.
 * The CLI owns everything inside each private profile directory. */
export class ProviderAccounts {
  private readonly root: string
  private readonly profiles: string
  private readonly file: string

  constructor(settingsPath: string) {
    this.root = isAbsolute(settingsPath) ? dirname(settingsPath) : ""
    this.profiles = join(this.root, "accounts")
    this.file = join(this.root, "accounts.json")
  }

  list(): ProviderAccount[] {
    return this.read().accounts
  }

  add(kind: AccountProvider, label: string): ProviderAccount {
    if (!provider(kind)) invalid(this.file)
    const data = this.read()
    const account = { id: randomUUID(), provider: kind, label: accountName(label, data.accounts, kind) }
    mkdirSync(this.root, { mode: 0o700, recursive: true })
    mkdirSync(this.profiles, { mode: 0o700, recursive: true })
    checkDirectory(this.profiles)
    const path = join(this.profiles, account.id)
    mkdirSync(path, { mode: 0o700 })
    data.accounts.push(account)
    try {
      this.write(data)
    } catch (error) {
      // Only a newly created, still empty directory can be removed here.
      rmdirSync(path)
      throw error
    }
    return account
  }

  rename(id: string, label: string): void {
    const data = this.read()
    const account = data.accounts.find(row => row.id === id)
    if (!account) invalid(this.file)
    account.label = accountName(label, data.accounts.filter(row => row.id !== id), account.provider)
    this.write(data)
  }

  /** Forget the profile without accessing or deleting the CLI's files. */
  remove(id: string): void {
    const data = this.read()
    const index = data.accounts.findIndex(row => row.id === id)
    const account = data.accounts[index]
    if (!account) invalid(this.file)
    data.accounts.splice(index, 1)
    if (data.active[account.provider] === id) delete data.active[account.provider]
    this.write(data)
  }

  directory(id: string): string {
    if (!this.list().some(account => account.id === id)) invalid(this.file)
    const path = join(this.profiles, id)
    checkDirectory(path)
    return path
  }

  active(kind: AccountProvider): ProviderAccount | undefined {
    if (!provider(kind)) invalid(this.file)
    const { accounts, active } = this.read()
    return accounts.find(row => row.id === active[kind])
  }

  select(kind: AccountProvider, id?: string): void {
    if (!provider(kind)) invalid(this.file)
    const data = this.read()
    if (id === undefined) {
      if (!data.active[kind]) return
      delete data.active[kind]
    } else {
      if (!data.accounts.some(row => row.id === id && row.provider === kind)) invalid(this.file)
      checkDirectory(join(this.profiles, id))
      data.active[kind] = id
    }
    this.write(data)
  }

  private read(): Accounts {
    const value = readPrivateJson(this.file, invalid)
    const profiles = lstatSync(this.profiles, { throwIfNoEntry: false })
    if (profiles && (!profiles.isDirectory() || !isPrivate(profiles))) invalid(this.profiles)
    const data: Accounts = { accounts: [], active: {} }
    if (value === undefined) return data
    if (!record(value) || !Array.isArray(value.accounts) || !record(value.active)) invalid(this.file)
    const ids = new Set<string>()
    const labels = new Set<string>()
    for (const entry of value.accounts) {
      if (!record(entry) || typeof entry.id !== "string" || !accountIdPattern.test(entry.id)
        || ids.has(entry.id) || !provider(entry.provider)) invalid(this.file)
      const label = accountName(entry.label)
      const key = entry.provider + ":" + label.toLowerCase()
      if (labels.has(key)) invalid(this.file)
      labels.add(key)
      data.accounts.push({ id: entry.id, provider: entry.provider, label })
      ids.add(entry.id)
    }
    for (const [kind, id] of Object.entries(value.active)) {
      if (!provider(kind) || typeof id !== "string"
        || !data.accounts.some(row => row.id === id && row.provider === kind)) invalid(this.file)
      data.active[kind] = id
    }
    return data
  }

  private write(data: Accounts): void {
    writePrivateJson(this.file, data, invalid)
  }
}
