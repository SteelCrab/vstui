// Makes `require("vscode")` and `import "vscode"` work in extensions.

import type { VscodeApi } from "./api"

let current: VscodeApi | null = null
let installed = false

/** Serves `vscode` from `api`. The module is registered once per process;
 * its namespaces read the latest `api`, so a new host (tests make several)
 * takes over. */
export function installVscodeModule(api: VscodeApi): void {
  current = api
  if (installed) return
  installed = true
  const facade: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(api)) {
    // Namespaces are read live; classes, enums and constants are the same in every host.
    const isNamespace = typeof value === "object" && value !== null && !Array.isArray(value) && name === name.toLowerCase()
    facade[name] = isNamespace
      ? new Proxy({}, { get: (_, prop) => (current as unknown as Record<string, Record<string | symbol, unknown>>)[name]?.[prop], has: (_, prop) => prop in ((current as unknown as Record<string, object>)[name] ?? {}) })
      : value
  }
  facade.default = facade
  Bun.plugin({
    name: "vscode",
    setup(build) {
      build.module("vscode", () => ({ exports: facade, loader: "object" }))
    },
  })
}
