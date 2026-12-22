import { expect, test } from "bun:test"
import { createCanvas } from "@napi-rs/canvas"
import { ImageRenderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { accountBadge, accountInitial } from "../src/account-badge"
import { accountGlyph } from "../src/account-picker"
import { activeUsage, providerName, showAccounts, signInCommand } from "../src/accounts-ui"
import type { MenuHost } from "../src/menu-host"
import type { ModelUsage } from "../src/model-usage"
import { PickerModel, PickerView, type PickerItem } from "../src/picker"
import { ProviderAccounts, type AccountProvider, type ProviderAccount } from "../src/provider-accounts"
import { tempDir } from "./temp"

class AccountsMenu implements MenuHost {
  readonly store = new ProviderAccounts(join(tempDir("vstui-accounts-ui-"), "settings.json"))
  title = ""
  items: PickerItem[] = []
  signedIn: ProviderAccount[] = []
  changes = 0
  refreshes = 0
  agyLogins: boolean[] = []
  system?: string
  activateSystem(provider: string) { this.system = provider }
  antigravityUsage = () => { this.refreshes++ }
  antigravityLogin = async (manual: boolean) => { this.agyLogins.push(manual) }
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
  expect(host.agyLogins).toEqual([])
  host.open()
  await host.choose("Antigravity")
  await host.choose("Sign In")
  expect(host.agyLogins).toEqual([false])
  host.open()
  await host.choose("Antigravity")
  await host.choose("--no-browser")
  expect(host.agyLogins).toEqual([false, true])
  for (const provider of ["Antigravity", "OpenCode"]) {
    host.open()
    await host.choose(provider)
    await host.choose("Use for New Chats")
    expect(host.system).toBe(provider.toLowerCase())
  }
  host.open()
  await host.choose("Refresh")
  expect(host.refreshes).toBe(2)
  expect(host.signedIn).toEqual([])
})

test("all canonical provider rows carry their own logo and aliases reuse the existing item", () => {
  const host = new AccountsMenu()
  const aliases = ["OpenAI", "Anthropic", "Gemini", "xAI", "OpenCode", "MiniMax", "Cursor", "Copilot", "GLM", "DeepSeek"]
  host.open(aliases.map((name, i) => ({ name, percent: i })))
  const rows = host.items.filter(row => row.account?.kind === "usage" || row.account?.kind === "profile")
  expect(rows.map(row => row.account?.icon)).toEqual([
    "openai", "claude", "antigravity", "grok", "opencode", "minimax", "cursor", "copilot", "glm", "deepseek",
  ])
  expect(rows.map(row => row.account?.quota?.percent)).toEqual(aliases.map((_, i) => i))
  expect(new Set(rows.map(row => accountGlyph(row.account!))).size).toBe(10)
  expect(providerName("Grok")).toBe("Grok (xAI)")
  expect(providerName("OpenCode")).toBe("OpenCode Go")
  expect(providerName("DeepSeek")).toBe("DeepSeek API")
  expect(host.items.filter(row => row.account?.kind === "add").map(row => row.account?.icon)).toEqual(["openai", "claude"])
  expect(activeUsage([{ name: "Grok", percent: 8 }, { name: "xAI", percent: 8 }], {})).toHaveLength(1)
})

test("account names containing another provider never change the logo in quota or account management rows", async () => {
  const host = new AccountsMenu()
  const account = host.store.add("codex", "Claude Studio")
  host.store.select("codex", account.id)
  host.open(["weekly", "5h"].map(window => ({ name: "OpenAI", window, accountId: account.id, percent: 13 })))
  const rows = host.items.filter(row => row.account?.profile?.id === account.id)
  expect(rows).toHaveLength(2)
  for (const row of rows) {
    expect(row.label).toContain("Claude Studio")
    expect(row.account).toMatchObject({ icon: "openai", active: true, profile: account })
  }
  expect(host.row("Codex", "System default").account).toMatchObject({ icon: "openai", active: false })
  await host.choose("Codex", "Claude Studio")
  expect(host.row("Use for New Chats").account).toMatchObject({ kind: "action", icon: "openai", profile: account })
})

test("profile initials follow renames while the color stays with the profile and system defaults remain unmarked", () => {
  const render = (id: string, name: string) => {
    const canvas = createCanvas(48, 48)
    const ctx = canvas.getContext("2d")
    ctx.textBaseline = "middle"
    accountBadge(ctx, 24, 24, id, name, "#111111", 32)
    return ctx.getImageData(10, 24, 1, 1).data
  }
  expect(accountInitial(" studio")).toBe("S")
  expect(accountInitial("개인")).toBe("개")
  expect(render("", "System default")[3]).toBe(0)
  expect(render("A", "Studio")).toEqual(render("A", "Office"))
  expect(render("A", "Studio")).not.toEqual(render("B", "Studio"))
})

test("the text picker and the graphical card both open the chosen profile via its logo", async () => {
  const host = new AccountsMenu()
  const profile = host.store.add("codex", "Studio")
  const t = await createTestRenderer({ width: 90, height: 26 })
  try {
    const model = new PickerModel()
    const clicks: string[] = []
    const view = new PickerView(t.renderer, model, { accept: i => clicks.push(model.items[i]!.id) }, true)
    view.visible = true
    view.width = 80
    t.renderer.root.add(view)
    for (const graphics of [false, true]) {
      setRendererCapabilities(t.renderer, { kitty_graphics: graphics })
      host.open()
      model.showList(host.title, host.items)
      view.layoutFor(true, 26)
      view.height = view.rows()
      await t.renderOnce()
      await t.renderOnce()
      if (graphics) {
        const card = view.getChildren().find(child => child instanceof ImageRenderable)
        expect(card?.source).toBeDefined()
      } else {
        const text = t.captureCharFrame()
        expect(text).toContain("◎  Codex  ·  Studio")
        expect(text).toContain("✳  Claude  ·  System default")
      }
      await t.mockMouse.click(view.x + 4, view.y + (graphics ? 6 : 4))
      expect(clicks.pop()).toBe(host.row("Codex", "Studio").id)
      expect(model.items[1]?.account?.profile?.id).toBe(profile.id)
    }
  } finally {
    await t.dispose()
  }
})

test("provider updates require confirmation and use the selected CLI's own command", async () => {
  const host = new AccountsMenu()
  const updates: string[] = []
  const menu = Object.assign(host, { updateCli: async (provider: string) => { updates.push(provider) } })
  for (const [provider, command] of [
    ["Claude", "claude update"], ["Codex", "codex update"], ["Antigravity", "agy update"], ["OpenCode", "opencode upgrade"],
  ] as const) {
    menu.open()
    await menu.choose(provider)
    expect(menu.row("Update Now").detail).toBe(command)
    await menu.choose("Update Now")
    expect(menu.items[0]?.label).toBe("Cancel")
    await menu.choose("Cancel")
    expect(updates).toBeEmpty()
    await menu.choose(provider)
    await menu.choose("Update Now")
    await menu.choose("Update Now")
    expect(updates.pop()).toBe(provider.toLowerCase())
  }
})
