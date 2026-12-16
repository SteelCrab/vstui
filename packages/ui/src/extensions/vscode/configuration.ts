// `vscode.workspace.getConfiguration`: settings values for extensions.

import type { SettingsState } from "@vstui/protocol"
import { ConfigurationTarget } from "./types"

/** Where values come from: the server's settings and the defaults of
 * every enabled extension (also of keys the settings view does not edit). */
export interface ConfigSource {
  settings(): SettingsState | null
  defaults(): Record<string, unknown>
  /** Writes a value to user (`global`) or workspace settings; undefined removes it. */
  write(key: string, value: unknown, global: boolean): Promise<void>
}

/** The value of a full key, or an object of the keys under it. */
export function configValue(source: ConfigSource, key: string): unknown {
  const state = source.settings()
  const defaults = source.defaults()
  if (state && key in state.effective) return state.effective[key]
  if (key in defaults) return defaults[key]
  const prefix = `${key}.`
  const keys = [...new Set([...Object.keys(state?.effective ?? {}), ...Object.keys(defaults)])].filter((k) => k.startsWith(prefix))
  if (keys.length === 0) return undefined
  const out: Record<string, unknown> = {}
  for (const k of keys) {
    const parts = k.slice(prefix.length).split(".")
    let node = out
    for (const part of parts.slice(0, -1)) {
      if (typeof node[part] !== "object" || node[part] === null) node[part] = {}
      node = node[part] as Record<string, unknown>
    }
    node[parts.at(-1)!] = configValue(source, k)
  }
  return out
}

/** The keys whose effective value differs between two states. */
export function changedKeys(before: SettingsState | null, after: SettingsState): string[] {
  const keys = new Set([...Object.keys(before?.effective ?? {}), ...Object.keys(after.effective)])
  return [...keys].filter((k) => JSON.stringify(before?.effective[k]) !== JSON.stringify(after.effective[k]))
}

/** Whether a change of `keys` affects `section`, as VS Code's `affectsConfiguration`. */
export function affects(keys: string[], section: string): boolean {
  return keys.some((k) => k === section || k.startsWith(`${section}.`) || section.startsWith(`${k}.`))
}

export function makeConfiguration(source: ConfigSource, section?: string): Record<string, unknown> {
  const full = (key: string) => (section ? `${section}.${key}` : key)
  const config: Record<string, unknown> = {}
  const whole = section ? configValue(source, section) : undefined
  if (whole && typeof whole === "object") Object.assign(config, structuredClone(whole))
  Object.assign(config, {
    get: (key: string, defaultValue?: unknown) => {
      const value = configValue(source, full(key))
      return value === undefined ? defaultValue : structuredClone(value)
    },
    has: (key: string) => configValue(source, full(key)) !== undefined,
    inspect: (key: string) => {
      const k = full(key)
      const state = source.settings()
      const schema = state?.schema.find((s) => s.key === k)
      const defaults = source.defaults()
      if (!schema && !(k in defaults)) return undefined
      return {
        key: k,
        defaultValue: schema ? schema.default : defaults[k],
        globalValue: state?.user?.values[k],
        workspaceValue: state?.workspace.values[k],
        workspaceFolderValue: undefined,
      }
    },
    /** `true` or Global writes user settings; anything else workspace
     * settings, as VS Code does for a setting that is not per resource. */
    update: (key: string, value: unknown, target?: ConfigurationTarget | boolean | null) => {
      const global = target === true || target === ConfigurationTarget.Global
      return source.write(full(key), value, global)
    },
  })
  return config
}
