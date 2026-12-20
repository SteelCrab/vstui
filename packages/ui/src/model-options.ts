import { lstatSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import type { AgentModels, CodexModel } from "@vstui/protocol"
import type { AgentApproval, AgentEffort, AgentOptions } from "@vstui/protocol"
import { t } from "./l10n"
import { pickMenu, type MenuHost } from "./menu-host"

const modelId = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/
const claudeEfforts: AgentEffort[] = ["low", "medium", "high", "xhigh", "max"]
const codexEfforts: AgentEffort[] = [...claudeEfforts, "ultra", "persistent"]
export type ModelChoice = CodexModel & { label: string }

function fastTier(tier: unknown): boolean {
  const id = tier && typeof tier === "object" && "id" in tier ? tier.id : tier
  return id === "fast" || id === "priority"
}

// Use only the model list the selected CLI profile advertises. Ignore cached
// instructions, labels and any entries that cannot be passed as a model ID.
function codexModels(home: string | null): ModelChoice[] {
  if (!home || !isAbsolute(home)) return []
  try {
    const path = join(home, "models_cache.json")
    const file = lstatSync(path)
    if (!file.isFile() || file.size > 8 * 1024 * 1024) return []
    const { models } = JSON.parse(readFileSync(path, "utf8"))
    if (!Array.isArray(models)) return []
    const choices = new Map<string, ModelChoice>()
    for (const entry of models) {
      const id = entry?.slug
      if (entry?.visibility !== "list" || typeof id !== "string" || !modelId.test(id)) continue
      const levels: unknown[] = Array.isArray(entry.supported_reasoning_levels) ? entry.supported_reasoning_levels : []
      const tiers: unknown[] = Array.isArray(entry.service_tiers) ? entry.service_tiers : []
      const efforts = codexEfforts.filter(key => levels.some(level => level === key ||
        (level && typeof level === "object" && "effort" in level && level.effort === key)))
      const fast = tiers.some(fastTier) || (Array.isArray(entry.additional_speed_tiers) && entry.additional_speed_tiers.some(fastTier))
      const model: ModelChoice = { id, label: id, efforts, fast }
      if (efforts.includes(entry.default_reasoning_level)) model.defaultEffort = entry.default_reasoning_level
      // The advertised window is not the measured size of an active session.
      if (Number.isSafeInteger(entry.context_window) && entry.context_window > 0) model.contextWindow = entry.context_window
      choices.set(id, model)
    }
    return [...choices.values()]
  } catch {
    // A new profile has no cache yet. A model ID can still be entered manually.
    return []
  }
}

export function effortLabel(value?: AgentEffort): string {
  switch (value) {
    case "low": return t("Low")
    case "medium": return t("Medium")
    case "high": return t("High")
    case "xhigh": return t("Very High")
    case "max": return t("Maximum")
    case "ultra": return t("Ultra")
    case "persistent": return t("Persistent")
    default: return t("Default")
  }
}

function approvalLabel(value?: AgentApproval): string {
  switch (value) {
    case "ask": return t("Ask for Approval")
    case "auto": return t("Approve for Me")
    case "full": return t("Full Access")
    default: return t("Default")
  }
}

// Aliases use the current Claude Code defaults. A pinned model may support
// fewer levels or a different fast mode, even within the same family.
export function claudeModel(id: string, label = id): ModelChoice {
  const model: ModelChoice = { id, label, efforts: [...claudeEfforts], fast: false }
  switch (id) {
    case "opus": case "claude-opus-5-5":
    case "fable": case "claude-fable-5-2":
      return { ...model, defaultEffort: "medium", fast: true }
    case "sonnet": case "claude-sonnet-5-5":
    case "haiku": case "claude-haiku-5-5":
      return { ...model, defaultEffort: "medium" }
    case "claude-opus-5":
      return { ...model, defaultEffort: "high", fast: true }
    case "claude-sonnet-5": case "claude-fable-5": case "claude-fable-5-1": case "claude-opus-4-8":
      return { ...model, defaultEffort: "high" }
    case "claude-opus-4-7":
      return { ...model, defaultEffort: "xhigh" }
    case "claude-opus-4-6": case "claude-sonnet-4-6":
      return { ...model, defaultEffort: "high", efforts: claudeEfforts.filter(level => level !== "xhigh") }
    default:
      return { ...model, efforts: [] }
  }
}

export function modelChoices(provider: string, home: string | null | AgentModels = process.env.CODEX_HOME || join(homedir(), ".codex")): ModelChoice[] {
  if (provider === "claude") {
    return ["Opus", "Sonnet", "Haiku", "Fable"].map(name => claudeModel(name.toLowerCase(), "Claude " + name))
  }
  if (provider !== "codex") return []
  if (!home || typeof home === "string") return codexModels(home)
  const choices: ModelChoice[] = []
  for (const model of home.codex) {
    if (typeof model?.id !== "string" || !modelId.test(model.id)) continue
    const efforts = codexEfforts.filter(e => Array.isArray(model.efforts) && model.efforts.includes(e))
    const choice: ModelChoice = { id: model.id, label: model.id, efforts, fast: model.fast === true }
    if (model.defaultEffort && efforts.includes(model.defaultEffort)) choice.defaultEffort = model.defaultEffort
    if (typeof model.contextWindow === "number" && Number.isSafeInteger(model.contextWindow) && model.contextWindow > 0) {
      choice.contextWindow = model.contextWindow
    }
    choices.push(choice)
  }
  // An older host or a new profile can still run Codex without a model override.
  return choices.length ? choices : [{ id: "", label: "Codex · SSH", efforts: [], fast: false }]
}

export function customModel(host: MenuHost, update: (id: string) => void): void {
  const enter = (prompt: string) => host.input(prompt, async value => {
    const id = value.trim()
    if (modelId.test(id)) update(id)
    else enter(t("Invalid model ID."))
  })
  enter(t("Model ID"))
}

export function approvalMenu(host: MenuHost, provider: string, current: AgentOptions, update: (options: AgentOptions) => void,
  unsafeDefault = false): void {
  if (provider !== "codex" && provider !== "claude") return
  const choices: (AgentApproval | undefined)[] = [undefined, "ask", "auto", "full"]
  pickMenu(host, unsafeDefault ? t("Full access requires confirmation.") : t("Approval"), choices.map(approval => ({
    label: approvalLabel(approval),
    detail: current.approval === approval ? "✓" : "",
    run() {
      const next = { ...current }
      delete next.confirmed
      if (approval) next.approval = approval
      else delete next.approval
      update(next)
    },
  })))
}

/** Confirmation belongs to one send, never to a saved preference or a restored chat. */
export async function confirmAgentOptions(host: MenuHost, provider: string, current: AgentOptions,
  send: (options: AgentOptions) => Promise<void>): Promise<void> {
  if (provider !== "codex" && provider !== "claude") return send({})
  const options = { ...current }
  delete options.confirmed
  if (options.approval !== "ask" && options.approval !== "full") return send(options)
  const full = options.approval === "full"
  const title = full ? t("Allow unrestricted actions for this turn?") : t("Approve this turn? Tool prompts are blocked.")
  let settled = false
  host.pick(title, [
    { id: "0", label: t("Cancel"), labelMatches: [] },
    { id: "1", label: full ? t("Full Access") : t("Send"), detail: provider === "codex" ? "Codex" : "Claude Code", labelMatches: [] },
  ], async index => {
    if (settled) return
    settled = true
    if (index === 1) await send({ ...options, confirmed: true })
  })
}
