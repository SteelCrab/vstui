import type { AgentApproval, AgentEffort, AgentModel, AgentOptions } from "@vstui/protocol"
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
  return id.length <= 128 && modelId.test(provider === "claude" ? claudeBase(id) : id)
}

/** The Claude CLI lists a model with a context window of 1M tokens on its own, such as "opus[1m]". */
function claudeBase(id: string): string {
  return id.endsWith("[1m]") ? id.slice(0, -4) : id
}

const claudeEfforts: AgentEffort[] = ["low", "medium", "high", "xhigh", "max"]
/** The levels a CLI can list. */
export const agentEfforts: AgentEffort[] = [...claudeEfforts, "ultra", "persistent"]

/** Claude Code never lists Ultracode. It is available wherever xhigh is. */
export function withUltracode(efforts: AgentEffort[]): AgentEffort[] {
  return efforts.includes("xhigh") ? [...efforts, "ultracode"] : efforts
}

/** A row of the model menu. Only a provider's CLI lists models; see provider-models.ts. */
export type ModelChoice = AgentModel & { label: string; efforts: AgentEffort[] }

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

export function claudeName(id: string): string {
  const base = claudeBase(id)
  // "claude-haiku-4-5-20251001" is Haiku 4.5 too.
  const match = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(base)
    ?? /^(opus|sonnet|haiku|fable)$/.exec(base)
  if (!match) return id
  const [, family = "", major, minor] = match
  const name = family.charAt(0).toUpperCase() + family.slice(1)
  return name + (major ? " " + major : "") + (minor ? "." + minor : "") + (base === id ? "" : " [1m]")
}

/** The options of one model, for a saved choice and for a CLI that does not
 * report them. This is not a list of what can be chosen. */
export function claudeModel(id: string): ModelChoice {
  const name = claudeName(id)
  const model: ModelChoice = { id, label: name === id ? id : "Claude " + name, efforts: withUltracode(claudeEfforts), fast: false }
  switch (claudeBase(id)) {
    case "opus": case "fable": case "claude-opus-5-5": case "claude-fable-5-2":
      return { ...model, defaultEffort: "medium", fast: true }
    case "sonnet": case "haiku": case "claude-opus-5-6": case "claude-sonnet-5-6": case "claude-sonnet-5-5": case "claude-haiku-5-5":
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

export type SavedAgentOptions = Pick<AgentOptions, "model" | "effort" | "speed">

/** Only model preferences survive a restart. Never inherit permissions or worker mode. */
export function savedAgentOptions(provider: string, value: unknown): SavedAgentOptions {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {}
  const { model, effort, speed } = value as Record<string, unknown>
  if (model !== undefined && (typeof model !== "string" || !validModel(provider, model))) return {}
  if (provider === "antigravity" || provider === "opencode") return model ? { model } : {}
  if (!supportsAgentOptions(provider)) return {}
  const claude = provider === "claude" && model ? claudeModel(model) : undefined
  const levels = provider === "codex" ? agentEfforts : claude?.efforts.length ? claude.efforts : withUltracode(claudeEfforts)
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
