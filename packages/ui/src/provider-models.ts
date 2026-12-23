import type { AgentModel, AgentModels, AgentModelsParams } from "@vstui/protocol"
import type { BuiltinProvider } from "./agent-providers"
import { t } from "./l10n"
import { agentEfforts, claudeModel, claudeName, validModel, withUltracode, type ModelChoice } from "./model-options"
import { cliVersion } from "./provider-cli"

/** What a provider's CLI said: its models, or why there are none. */
export type ProviderCatalog = { version?: string; models?: ModelChoice[]; error?: string }

/** Name the model an alias or the default stands for now. Only the CLI knows
 * it for this account, installation and release channel. */
function claudeLabel(id: string, resolved?: string): string {
  const target = resolved ? claudeName(resolved) : ""
  if (!id) return t("Default") + (target ? " · " + target : "")
  const own = claudeName(id)
  if (!target) return own === id ? id : "Claude " + own
  const window = own.endsWith(" [1m]") && !target.endsWith(" [1m]") ? " [1m]" : ""
  return (target.startsWith(own.split(" ")[0] + " ") ? "Claude " : id + " · ") + target + window
}

/** The server can be on another machine: keep only what a turn accepts. */
function modelChoice(provider: BuiltinProvider, model: AgentModel): ModelChoice | undefined {
  const valid = (value: unknown): value is string => typeof value === "string" && validModel(provider, value)
  const { id, name } = model
  if (id !== "" && !valid(id)) return
  const resolved = valid(model.resolved) ? model.resolved : undefined
  const label = provider === "claude" ? claudeLabel(id, resolved) : provider === "antigravity" && valid(name) ? name : id
  if (!label) return
  // Some releases of Claude Code do not report what a model supports.
  const usual = provider === "claude" ? claudeModel(resolved ?? id) : undefined
  const reported: unknown = model.efforts
  const listed = Array.isArray(reported) ? agentEfforts.filter(level => reported.includes(level)) : undefined
  const efforts = listed && usual ? withUltracode(listed) : listed ?? usual?.efforts ?? []
  const choice: ModelChoice = { id, label, efforts, fast: model.fast === true }
  if (resolved) choice.resolved = resolved
  const defaultEffort = [model.defaultEffort, usual?.defaultEffort].find(level => level && efforts.includes(level))
  if (defaultEffort) choice.defaultEffort = defaultEffort
  const size = model.contextWindow
  if (size && Number.isSafeInteger(size) && size > 0) choice.contextWindow = size
  return choice
}

export function providerCatalog(provider: BuiltinProvider, reply: AgentModels): ProviderCatalog {
  const version = cliVersion(reply?.version)
  const rows = new Map<string, ModelChoice>()
  // An older server replies without this list.
  for (const model of Array.isArray(reply?.models) ? reply.models : []) {
    const choice = model && modelChoice(provider, model)
    if (!choice) continue
    // An alias and a full ID can name the same model. The alias knows both.
    const same = rows.get(choice.label)
    if (!same || (!same.resolved && choice.resolved)) rows.set(choice.label, choice)
  }
  if (!rows.size) return { version, error: t("The CLI did not return a model list.") }
  return { version, models: [...rows.values()] }
}

/** Asks the CLIs through the server, so a list always comes from the machine
 * and the account that run the chats. The last answers stay in memory only. */
export class ProviderModels {
  private readonly last = new Map<string, ProviderCatalog>()
  private readonly running = new Map<string, Promise<ProviderCatalog>>()

  constructor(private readonly ask: (params: AgentModelsParams) => Promise<AgentModels>) {}

  /** The last list, to show while a new one loads. */
  known(provider: BuiltinProvider, account?: string): ProviderCatalog | undefined {
    return this.last.get(provider + " " + (account ?? ""))
  }

  read(provider: BuiltinProvider, account?: string): Promise<ProviderCatalog> {
    const key = provider + " " + (account ?? "")
    const running = this.running.get(key)
    if (running) return running
    const query: Promise<ProviderCatalog> = this.query(provider, account).then(catalog => {
      // After forget() this is the answer of another program.
      if (this.running.get(key) !== query) return catalog
      this.running.delete(key)
      if (catalog.models) this.last.set(key, catalog)
      return catalog
    })
    this.running.set(key, query)
    return query
  }

  /** The user chose another program for this provider. */
  forget(provider: BuiltinProvider): void {
    for (const map of [this.last, this.running]) {
      for (const key of [...map.keys()]) if (key.startsWith(provider + " ")) map.delete(key)
    }
  }

  private async query(provider: BuiltinProvider, account?: string): Promise<ProviderCatalog> {
    try {
      return providerCatalog(provider, await this.ask(account ? { provider, accountId: account } : { provider }))
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    }
  }
}
