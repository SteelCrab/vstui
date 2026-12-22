export const builtinProviders = ["claude", "codex", "antigravity", "opencode"] as const
export type BuiltinProvider = typeof builtinProviders[number]
export type AgentProvider = BuiltinProvider | "custom"

export function isAgentProvider(value: unknown): value is AgentProvider {
  return value === "custom" || builtinProviders.some(provider => provider === value)
}

export function supportsAgentOptions(provider: string): provider is "claude" | "codex" {
  return provider === "claude" || provider === "codex"
}

/** The server runs workers of these providers read-only. A custom command has no such mode. */
export function supportsWorkers(provider: string): provider is typeof builtinProviders[number] {
  return builtinProviders.some(builtin => builtin === provider)
}
