import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { activeUsage, showAccounts, signInCommand } from "../src/accounts-ui"
import type { MenuHost } from "../src/menu-host"
import type { ModelUsage } from "../src/model-usage"
import type { PickerItem } from "../src/picker"
import { ProviderAccounts, type AccountProvider, type ProviderAccount } from "../src/provider-accounts"
import { tempDir } from "./temp"

class AccountsMenu implements MenuHost {
  readonly store = new ProviderAccounts(join(tempDir("vstui-accounts-ui-"), "settings.json"))
  title = ""
  items: PickerItem[] = []
  signedIn: ProviderAccount[] = []
  changes = 0
  refreshes = 0
  agyLogins = 0
  antigravityUsage = () => { this.refreshes++ }
  antigravityLogin = async () => { this.agyLogins++ }
  private accept?: (index: number) => Promise<void>
  private submit?: (value: string) => Promise<void>

  open(usage: ModelUsage[] = []) {
    showAccounts(this, this.store, usage)
  }

  pick(title: string, items: PickerItem[], accept: (index: number) => Promise<void>) {
    this.title = title
    this.items = items
    this.accept = accept
    this.submit = undefined
  }

  input(title: string, accept: (value: string) => Promise<void>) {
    this.title = title
    this.submit = accept
  }

  async signIn(account: ProviderAccount) { this.signedIn.push(account) }
  activate(kind: AccountProvider, account?: ProviderAccount) { this.store.select(kind, account?.id) }
  changed() { this.changes++ }
  refresh = () => { this.refreshes++ }

  row(...labels: string[]): PickerItem {
    const row = this.items.find(item => labels.every(label => item.label.includes(label)))
    if (!row) throw new Error("Missing menu item " + labels.join(" "))
    return row
  }

  async choose(...labels: string[]) {
    if (!this.accept) throw new Error("No menu")
    await this.accept(Number(this.row(...labels).id))
  }

  async enter(value: string) {
    if (!this.submit) throw new Error("No input")
    await this.submit(value)
  }
}

test("sign-in specs isolate provider profile paths from account names and inherited credentials", () => {
  const { store } = new AccountsMenu()
  const codex = store.add("codex", "Work account")
  const claude = store.add("claude", "A label with spaces")
  const codexDir = store.directory(codex.id)
  const claudeDir = store.directory(claude.id)
  const command = signInCommand(codex, codexDir, undefined)
  const other = signInCommand(claude, claudeDir, "/an absolute path/claude")
  expect(command).toMatchObject({ command: ["codex", "login"], cwd: codexDir, focus: true, env: { CODEX_HOME: codexDir } })
  expect(other).toMatchObject({
    command: ["/an absolute path/claude", "auth", "login"], cwd: claudeDir, focus: true, env: { CLAUDE_CONFIG_DIR: claudeDir },
  })
  for (const spec of [command, other]) {
    expect(spec.env).toMatchObject({
      OPENAI_API_KEY: null, OPENAI_BASE_URL: null, CODEX_API_KEY: null, CODEX_ACCESS_TOKEN: null,
      ANTHROPIC_API_KEY: null, ANTHROPIC_AUTH_TOKEN: null, ANTHROPIC_BASE_URL: null, CLAUDE_CODE_OAUTH_TOKEN: null,
    })
  }
  expect(signInCommand(claude, claudeDir, "").command).toEqual(["claude", "auth", "login"])
  expect(() => signInCommand(codex, codexDir, "./codex")).toThrow()
  expect(() => signInCommand(claude, claudeDir, "claude --print")).toThrow()
})

test("adding and signing in are separate from activating a profile for new chats", async () => {
  const host = new AccountsMenu()
  host.open()
  await host.choose("Codex", "Add Account")
  expect(host.title).toBe("Account name")
  await host.enter("Studio")
  const account = host.store.list()[0]!
  expect(account).toMatchObject({ provider: "codex", label: "Studio" })
  expect(host.store.active("codex")).toBeUndefined()
  await host.choose("Sign In")
  expect(host.signedIn).toEqual([account])
  expect(host.store.active("codex")).toBeUndefined()
  host.open()
  await host.choose("Codex", "Studio")
  await host.choose("Use for New Chats")
  expect(host.store.active("codex")).toEqual(account)
  host.open()
  expect(host.row("Codex", "Studio").detail).toBe("Active")
  await host.choose("Codex", "System default")
  expect(host.items.map(item => item.label)).not.toContain("Remove Account")
  await host.choose("Use for New Chats")
  expect(host.store.active("codex")).toBeUndefined()
})

test("renaming, cancelling removal and forgetting an active profile preserve its directory", async () => {
  const host = new AccountsMenu()
  const account = host.store.add("claude", "Home")
  const directory = host.store.directory(account.id)
  host.store.select("claude", account.id)
  host.open()
  await host.choose("Claude", "Home")
  await host.choose("Rename")
  await host.enter("Personal")
  expect(host.store.active("claude")?.label).toBe("Personal")
  await host.choose("Claude", "Personal")
  await host.choose("Remove Account")
  await host.choose("Cancel")
  expect(host.store.active("claude")?.id).toBe(account.id)
  expect(host.changes).toBe(1)
  await host.choose("Claude", "Personal")
  await host.choose("Remove Account")
  await host.choose("Remove Account")
  expect(host.store.list()).toEqual([])
  expect(host.store.active("claude")).toBeUndefined()
  expect(existsSync(directory)).toBe(true)
  expect(host.changes).toBe(2)
})

test("the header filters account IDs while the picker shows every window for each profile", async () => {
  const host = new AccountsMenu()
  const team = host.store.add("codex", "Team")
  const personal = host.store.add("claude", "Personal")
  const usage: ModelUsage[] = [
    { name: "Codex", percent: 17 },
    { name: "OpenAI", percent: 43, accountId: team.id, window: "5h" },
    { name: "OpenAI", percent: 82, accountId: team.id, window: "weekly" },
    { name: "Claude", percent: null },
    { name: "Anthropic", percent: 39, accountId: personal.id, window: "5h" },
    { name: "Copilot", percent: 0 },
  ]
  expect(activeUsage(usage, {})).toEqual([usage[0]!, usage[3]!, usage[5]!])
  expect(activeUsage(usage, { codex: team.id, claude: personal.id })).toEqual([usage[1]!, usage[4]!, usage[5]!])
  host.open(usage)
  expect(host.row("Codex", "System default").keys).toContain("17%")
  expect(host.row("Codex", "Team").keys).toContain("43%")
  expect(host.items.some(item => item.keys?.includes("Weekly") && item.keys.includes("82%"))).toBe(true)
  expect(host.row("Claude", "Personal").keys).toContain("39%")
  expect(host.row("Claude", "System default").keys).not.toContain("%")
  expect(host.row("GitHub Copilot").keys).toContain("0%")
  expect(host.row("Antigravity").detail).toBe("System default")
  await host.choose("Antigravity")
  await host.choose("Refresh")
  expect(host.agyLogins).toBe(0)
  host.open()
  await host.choose("Antigravity")
  await host.choose("Sign In")
  expect(host.agyLogins).toBe(1)
  host.open()
  await host.choose("Refresh")
  expect(host.refreshes).toBe(2)
  expect(host.signedIn).toEqual([])
})
