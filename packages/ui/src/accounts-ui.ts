import { isAbsolute } from "node:path"
import type { BuiltinProvider } from "./agent-providers"
import { t } from "./l10n"
import type { ModelUsage } from "./model-usage"
import { pickMenu, type MenuHost, type Item } from "./menu-host"
import { providerCommands } from "./provider-cli"
import type { ProviderStatus, ProviderUpdate } from "./provider-updates"
import type { AccountProvider, ProviderAccount, ProviderAccounts } from "./provider-accounts"
import type { TaskTerminalSpec } from "./task-runner"
import { usageIcon, type UsageIcon } from "./usage-icons"

interface AccountHost extends MenuHost {
  cliStatus?: Partial<Record<BuiltinProvider, ProviderStatus>>
  updateCli?(provider: BuiltinProvider): Promise<void>
  signIn(account: ProviderAccount): Promise<void>
  antigravityLogin(manual: boolean): Promise<void>
  activateSystem(provider: "antigravity" | "opencode"): void
  antigravityUsage(): void
  activate(provider: AccountProvider, account?: ProviderAccount): void
  changed(): void
  refresh(): void
}

const providers = { codex: "Codex", claude: "Claude" }
const providerNames: Record<UsageIcon, string> = {
  openai: providers.codex, claude: providers.claude, antigravity: "Antigravity", grok: "Grok (xAI)",
  opencode: "OpenCode Go", minimax: "MiniMax", cursor: "Cursor", copilot: "GitHub Copilot",
  glm: "GLM Coding Plan", deepseek: "DeepSeek API",
}

export function providerName(name: string): string {
  const kind = usageIcon(name)
  return kind ? providerNames[kind] : name
}

/** The usage strip shows the primary window for each selected account. The account list shows every window. */
export function activeUsage(items: ModelUsage[], selected: Partial<Record<AccountProvider, string>>): ModelUsage[] {
  const shown = new Set<string>()
  return items.filter(item => {
    const name = providerName(item.name)
    const account = name === "Codex" ? selected.codex : name === "Claude" ? selected.claude : undefined
    if (item.accountId !== account || shown.has(name)) return false
    shown.add(name)
    return true
  })
}

function quota(row: ModelUsage) {
  return { window: row.window === "weekly" ? t("Weekly") : row.window ?? "", percent: row.percent }
}

function meter(row: ModelUsage): string {
  const label = quota(row).window
  const value = row.percent
  if (value === null) return (label + "  —").trim()
  const filled = Math.round(value / 12.5)
  const bar = "━".repeat(filled) + "┄".repeat(8 - filled)
  return (label + "  " + bar + "  " + Math.round(value) + "%").trim()
}

/** The CLI owns sign-in. The profile name is a display label, never a command argument or directory. */
export function signInCommand(account: ProviderAccount, directory: string, setting: unknown): TaskTerminalSpec {
  const codex = account.provider === "codex"
  const program = typeof setting === "string" && setting ? setting : account.provider
  if (program !== account.provider && !isAbsolute(program)) throw new Error(t("expected {0}", account.provider))
  const env: Record<string, string | null> = {}
  for (const key of [
    "OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN",
    "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS",
    "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_REFRESH_TOKEN", "CLAUDE_CODE_OAUTH_SCOPES",
    "CLAUDE_CODE_USE_ANTHROPIC_AWS", "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD", "CLAUDE_CODE_USE_MANTLE",
    "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CODE_USE_VERTEX",
  ]) env[key] = null
  env[codex ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR"] = directory
  return {
    name: providers[account.provider] + " · " + account.label,
    command: codex ? [program, "login"] : [program, "auth", "login"],
    cwd: directory, env, focus: true,
  }
}

export function confirmProviderUpdate(host: MenuHost, provider: BuiltinProvider, run: () => Promise<void>,
  update?: ProviderUpdate, cancel: () => void = () => {}): void {
  const { binary, update: command } = providerCommands[provider]
  const detail = binary + " " + command
  const title = update ? detail + " · " + update.installed + " → " + update.latest : detail
  pickMenu(host, title, [
    { label: t("Cancel"), run: cancel },
    { label: t("Update Now") + " · CLI", detail, run },
  ])
}

export function showAccounts(host: AccountHost, store: ProviderAccounts, usage: ModelUsage[]): void {
  const pick = (title: string, items: Item[]) => pickMenu(host, title, items)
  const manage = (title: string, items: Item[], icon: UsageIcon, profile?: ProviderAccount) =>
    pick(title, items.map(item => ({ ...item, account: { kind: "action", icon, profile, cli: item.account?.cli } })))
  const open = () => showAccounts(host, store, usage)
  const addUpdate = (items: Item[], provider: BuiltinProvider) => {
    const update = host.updateCli
    if (!update) return
    const { binary, update: command } = providerCommands[provider]
    const cli = host.cliStatus?.[provider]
    items.push({
      label: t("Update Now") + " · CLI", detail: binary + " " + command, account: { kind: "action", cli },
      run: () => confirmProviderUpdate(host, provider, () => update(provider), cli?.update, open),
    })
  }
  const accounts = store.list()
  const rows: Item[] = []
  for (const provider of ["codex", "claude"] as const) {
    const name = providers[provider]
    const icon = provider === "codex" ? "openai" : "claude"
    const current = store.active(provider)
    const profiles = accounts.filter(account => account.provider === provider)
    const add = () => host.input(t("Account name"), async label => {
      const account = store.add(provider, label)
      actions(account)
    })
    function actions(account?: ProviderAccount): void {
      const items: Item[] = []
      const label = name + " · " + (account?.label ?? t("System default"))
      if (account) items.push({ label: t("Sign In"), run: () => host.signIn(account) })
      items.push({ label: t("Use for New Chats"), run: () => host.activate(provider, account) })
      items.push({ label: "+  " + t("Add Account"), run: add })
      if (account) {
        items.push({ label: t("Rename"), run: () => host.input(t("Account name"), async value => {
          store.rename(account.id, value)
          host.changed()
          open()
        }) })
        items.push({ label: t("Remove Account"), run: () => pick(t("Remove {0} from the list? The local profile will be kept.", account.label), [
          { label: t("Cancel"), run: open },
          { label: t("Remove Account"), run: () => { store.remove(account.id); host.changed(); open() } },
        ]) })
      }
      addUpdate(items, provider)
      manage(label, items, icon, account)
    }
    for (const account of [undefined, ...profiles]) {
      const active = account?.id === current?.id
      const quotas = usage.filter(item => providerName(item.name) === name && item.accountId === account?.id)
      const label = account?.label ?? t("System default")
      for (const row of quotas.length ? quotas : [null]) rows.push({
        label: name + "  ·  " + label, detail: active ? t("Active") : undefined,
        account: { kind: "profile", icon, profile: account, active, cli: host.cliStatus?.[provider], quota: row ? quota(row) : undefined },
        keys: row ? meter(row) : undefined, run: () => actions(account),
      })
    }
    rows.push({ label: name + "  ·  + " + t("Add Account"), account: { kind: "add", icon }, detail: String(profiles.length), run: add })
  }
  const names = new Set([...Object.values(providerNames), ...usage.filter(row => !row.accountId).map(row => providerName(row.name))])
  for (const name of names) {
    if (name === "Codex" || name === "Claude") continue
    const quotas = usage.filter(item => providerName(item.name) === name && !item.accountId)
    for (const row of quotas.length ? quotas : [null]) {
      const icon = usageIcon(name)
      const selectable = icon === "antigravity" || icon === "opencode"
      rows.push({
        label: name, detail: selectable ? t("System default") : t("Usage only"), keys: row ? meter(row) : "—",
        account: { kind: "usage", icon, cli: selectable ? host.cliStatus?.[icon] : undefined, quota: row ? quota(row) : undefined },
        run: selectable ? () => {
          const items: Item[] = []
          if (icon === "antigravity") {
            items.push({ label: t("Sign In"), detail: t("System default"), run: () => host.antigravityLogin(false) })
            items.push({ label: t("Sign In") + " · --no-browser", run: () => host.antigravityLogin(true) })
          }
          items.push({ label: t("Use for New Chats"), run: () => host.activateSystem(icon) })
          items.push({ label: t("Refresh"), run: icon === "antigravity" ? host.antigravityUsage : host.refresh })
          addUpdate(items, icon)
          manage(name, items, icon)
        } : host.refresh,
      })
    }
  }
  rows.push({ label: t("Refresh"), account: { kind: "refresh" }, run: host.refresh })
  pick(t("Search providers and accounts"), rows)
}
