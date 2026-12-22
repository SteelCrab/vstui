import { isAbsolute } from "node:path"
import type { BuiltinProvider } from "./agent-providers"
import { t } from "./l10n"
import { claudeEfforts, claudeModel, claudeName, codexCatalog, validModel, withUltracode, type ModelChoice } from "./model-options"
import { claudeControl, cliOutput, cliVersion, installedVersion, providerProgram } from "./provider-cli"

export type ProviderCatalog = { version?: string; models?: ModelChoice[] }

function claudeCatalog(models: unknown): ModelChoice[] {
  if (!Array.isArray(models)) return []
  const pins = new Map<string, ModelChoice>()
  const aliases = new Map<string, ModelChoice>()
  let system: ModelChoice | undefined
  for (const entry of models) {
    const value = entry?.value
    if (typeof value !== "string" || !validModel("claude", value)) continue
    const resolved = typeof entry.resolvedModel === "string" && validModel("claude", entry.resolvedModel)
      ? entry.resolvedModel : undefined
    const choice = (id: string) => {
      const model = claudeModel(id)
      if (entry.supportsEffort === false) model.efforts = []
      else if (Array.isArray(entry.supportedEffortLevels)) {
        model.efforts = withUltracode(claudeEfforts.filter(level => entry.supportedEffortLevels.includes(level)))
      } else if (entry.supportsEffort === true && !model.efforts.length) model.efforts = withUltracode(claudeEfforts)
      if (model.efforts.includes(entry.defaultEffort)) model.defaultEffort = entry.defaultEffort
      if (model.defaultEffort && !model.efforts.includes(model.defaultEffort)) delete model.defaultEffort
      // Fast also requires support in the server's Claude launch options.
      model.fast = model.fast && entry.supportsFastMode === true
      delete model.minVersion
      return model
    }
    // Never infer a pin from display text. Only the CLI knows which ID an
    // alias resolves to for this account, installation and release channel.
    if (resolved && resolved !== "default") pins.set(resolved, choice(resolved))
    if (value === "default") {
      system = { ...choice(""), label: t("Default") + (resolved ? " · " + claudeName(resolved) : "") }
    } else if (resolved && resolved !== value) {
      const alias = choice(value)
      const name = claudeName(resolved)
      alias.label = (name.toLowerCase().startsWith(value + " ") ? "Claude " + name : value + " · " + name) + " · CLI"
      aliases.set(value, alias)
    } else if (!pins.has(value)) pins.set(value, choice(value))
  }
  return [...(system ? [system] : []), ...pins.values(), ...aliases.values()]
}

function lineCatalog(provider: "antigravity" | "opencode", output: string): ModelChoice[] {
  const choices = new Map<string, ModelChoice>()
  for (const line of output.split(/\r?\n/)) {
    const [id, display] = line.split("\t")
    if (!id || !validModel(provider, id)) continue
    const label = provider === "antigravity" ? display : id
    if (!label || !validModel(provider, label)) continue
    choices.set(id, { id, label, efforts: [], fast: false })
  }
  return [...choices.values()]
}

/** Query the selected provider on every opening. A failed lookup leaves
 * the menu's offline rows intact. No command here sends a chat message. */
export async function readProviderCatalog(provider: BuiltinProvider, setting?: unknown, directory?: string): Promise<ProviderCatalog> {
  const cli = providerProgram(provider, setting, directory)
  if (!cli) return {}
  const key = provider === "codex" ? "CODEX_HOME" : provider === "claude" ? "CLAUDE_CONFIG_DIR" : undefined
  if (key && !directory && process.env[key] && isAbsolute(process.env[key])) cli.env[key] = process.env[key]
  if (provider === "claude") {
    const result = await claudeControl(cli, "initialize")
    return { version: cliVersion(result?.claude_code_version) ?? await installedVersion(cli), models: claudeCatalog(result?.models) }
  }
  const args = provider === "codex" ? ["debug", "models"] : provider === "opencode" ? ["models", "--standalone"] : ["models"]
  const [release, output] = await Promise.all([installedVersion(cli), cliOutput(cli, args, 8 * 1024 * 1024)])
  const models = provider === "codex" ? codexCatalog(output ?? "") : lineCatalog(provider, output ?? "")
  return { version: release, models }
}
