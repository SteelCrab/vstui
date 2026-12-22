import { lstatSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import type { AgentApproval, AgentEffort, AgentModels, AgentOptions, CodexModel } from "@vstui/protocol"
import { supportsAgentOptions } from "./agent-providers"
import { t } from "./l10n"
import { pickMenu, type MenuHost } from "./menu-host"

const modelId = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/

export function validModel(provider: string, id: string): boolean {
  if (provider === "antigravity") return /^[a-zA-Z0-9][a-zA-Z0-9._:() -]{0,127}$/.test(id) && id === id.trim()
  if (provider === "opencode") {
    if (id.length > 128) return false
    const [path, variant, ...extra] = id.split("#")
    const parts = path!.split("/")
    return !extra.length && (variant === undefined || modelId.test(variant)) && parts.length >= 2 && parts.every(part => modelId.test(part))
  }
  return modelId.test(id)
}

export const claudeEfforts: AgentEffort[] = ["low", "medium", "high", "xhigh", "max"]
const codexEfforts: AgentEffort[] = [...claudeEfforts, "ultra", "persistent"]

/** Claude Code never lists Ultracode. It is available wherever xhigh is. */
export function withUltracode(efforts: AgentEffort[]): AgentEffort[] {
  return efforts.includes("xhigh") ? [...efforts, "ultracode"] : efforts
}

export type ModelChoice = CodexModel & { label: string; minVersion?: string }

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
    return codexCatalog(readFileSync(path, "utf8"))
  } catch {
    return []
  }
}

export function codexCatalog(json: string): ModelChoice[] {
  try {
    const { models } = JSON.parse(json)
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
    case "ultracode": return "Ultracode"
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

// Offline fallback for CLIs without model discovery. A live catalog replaces
// these rows, including the alias targets and advertised capabilities.
const claudeChoices = new Map<string, { minVersion?: string; fast?: boolean }>([
  ["claude-opus-5-6", { minVersion: "2.1.354" }],
  ["claude-sonnet-5-6", { minVersion: "2.1.354" }],
  ["claude-haiku-5-5", { minVersion: "2.1.293" }],
  ["claude-fable-5-2", { minVersion: "2.1.321", fast: true }],
  ["claude-opus-5-5", { minVersion: "2.1.280", fast: true }],
  ["claude-sonnet-5-5", { minVersion: "2.1.284" }],
  ["opus", { fast: true }], ["sonnet", {}], ["haiku", {}], ["fable", { fast: true }],
])

export function claudeName(id: string): string {
  const context = id.endsWith("[1m]") ? " [1m]" : ""
  const base = context ? id.slice(0, -4) : id
  const match = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?$/.exec(base)
    ?? /^(opus|sonnet|haiku|fable)$/.exec(base)
  if (!match) return id
  const [, family = "", major, minor] = match
  const name = family.charAt(0).toUpperCase() + family.slice(1)
  return name + (major ? " " + major : "") + (minor ? "." + minor : "") + context
}

export function claudeModel(id: string): ModelChoice {
  const name = claudeName(id)
  const label = name === id ? id : "Claude " + name + (id.startsWith("claude-") ? "" : " · CLI")
  const model: ModelChoice = { id, label, efforts: withUltracode(claudeEfforts), fast: false }
  const choice = claudeChoices.get(id)
  if (choice) return { ...model, defaultEffort: "medium", ...choice }
  switch (id) {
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
    return Array.from(claudeChoices.keys(), claudeModel)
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

export type SavedAgentOptions = Pick<AgentOptions, "model" | "effort" | "speed">

/** Only model preferences survive a restart. Never inherit permissions or worker mode. */
export function savedAgentOptions(provider: string, value: unknown): SavedAgentOptions {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {}
  const { model, effort, speed } = value as Record<string, unknown>
  if (model !== undefined && (typeof model !== "string" || !validModel(provider, model))) return {}
  if (provider === "antigravity" || provider === "opencode") return model ? { model } : {}
  if (!supportsAgentOptions(provider)) return {}
  const claude = provider === "claude" && model ? claudeModel(model) : undefined
  const levels = provider === "codex" ? codexEfforts : claude?.efforts.length ? claude.efforts : withUltracode(claudeEfforts)
  const level = levels.find(candidate => candidate === effort)
  const result: SavedAgentOptions = {}
  if (model) result.model = model
  if (level) result.effort = level
  if (speed === "fast" && (provider === "codex" || claude?.fast)) result.speed = speed
  if (speed === "standard" && claude?.fast) result.speed = speed
  return result
}

export function customModel(host: MenuHost, update: (id: string) => void, provider = "codex"): void {
  const enter = (prompt: string) => host.input(prompt, async value => {
    const id = value.trim()
    if (validModel(provider, id)) update(id)
    else enter(t("Invalid model ID."))
  })
  enter(t("Model ID"))
}

export function approvalMenu(host: MenuHost, provider: string, current: AgentOptions, update: (options: AgentOptions) => void,
  unsafeDefault = false, fullAccessApproved = false): void {
  if (!supportsAgentOptions(provider)) return
  const choices: (AgentApproval | undefined)[] = [undefined, "ask", "auto", "full"]
  pickMenu(host, unsafeDefault ? t("Full access requires confirmation.") : t("Approval"), choices.map(approval => ({
    label: approvalLabel(approval),
    detail: current.approval === approval ? "✓" : "",
    run() {
      const next = { ...current }
      delete next.confirmed
      if (approval) next.approval = approval
      else delete next.approval
      if (approval !== "full" || fullAccessApproved) return update(next)
      pickMenu(host, t("Allow full access for this chat?"), [
        { label: t("Cancel"), run() {} },
        { label: t("Full Access"), detail: provider === "codex" ? "Codex" : "Claude Code", run: () => update(next) },
      ])
    },
  })))
}

/** Only the outgoing request carries the server confirmation flag. */
export async function confirmAgentOptions(host: MenuHost, provider: string, current: AgentOptions,
  send: (options: AgentOptions) => Promise<void>, readOnly = false, fullAccessApproved = false): Promise<void> {
  // OpenCode can edit files and run commands under its own default permissions.
  const openCode = provider === "opencode"
  const options: AgentOptions = supportsAgentOptions(provider) ? { ...current }
    : (openCode || provider === "antigravity") && current.model ? { model: current.model } : {}
  delete options.confirmed
  // The server runs read-only workers in a mode that cannot change anything.
  if (readOnly || (!openCode && options.approval !== "ask" && options.approval !== "full")) return send(options)
  if (fullAccessApproved && options.approval === "full") return send({ ...options, confirmed: true })
  const full = openCode || options.approval === "full"
  const name = openCode ? "OpenCode" : provider === "codex" ? "Codex" : "Claude Code"
  const title = full ? t("Allow unrestricted actions for this turn?") : t("Approve this turn? Tool prompts are blocked.")
  let settled = false
  host.pick(title, [
    { id: "0", label: t("Cancel"), labelMatches: [] },
    { id: "1", label: full ? t("Full Access") : t("Send"), detail: name, labelMatches: [] },
  ], async index => {
    if (settled) return
    settled = true
    if (index === 1) await send({ ...options, confirmed: true })
  })
}
