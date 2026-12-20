export const builtinProviders = ["claude", "codex", "antigravity", "opencode"] as const
export type AgentProvider = typeof builtinProviders[number] | "custom"

export function isAgentProvider(value: unknown): value is AgentProvider {
  return value === "custom" || builtinProviders.some(provider => provider === value)
}

export function supportsAgentOptions(provider: string): provider is "claude" | "codex" {
  return provider === "claude" || provider === "codex"
}
