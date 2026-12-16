// What extensions keep between runs: Mementos (globalState,
// workspaceState) and secrets.

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { EventEmitter } from "./vscode/types"

function readJson(path: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"))
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** VS Code's Memento: a key-value store kept in one JSON file. */
export class Memento {
  private readonly data: Record<string, unknown>

  constructor(private readonly path: string) {
    this.data = readJson(path)
  }

  keys(): readonly string[] {
    return Object.keys(this.data)
  }

  get<T>(key: string, defaultValue?: T): T | undefined {
    return key in this.data ? (structuredClone(this.data[key]) as T) : defaultValue
  }

  /** `undefined` removes the key. */
  async update(key: string, value: unknown): Promise<void> {
    if (value === undefined) delete this.data[key]
    else this.data[key] = structuredClone(value)
    mkdirSync(dirname(this.path), { recursive: true })
    writeFileSync(this.path, JSON.stringify(this.data, null, 2))
  }

  setKeysForSync(): void {}
}

/** Secrets of every extension in one file only its owner can read (mode
 * 0600). vstui has no system keychain: the file is not encrypted. */
export class SecretFile {
  constructor(private readonly path: string) {}

  /** The secrets of one extension. */
  storage(extension: string): {
    get(key: string): Promise<string | undefined>
    store(key: string, value: string): Promise<void>
    delete(key: string): Promise<void>
    keys(): Promise<string[]>
    onDidChange: EventEmitter<{ key: string }>["event"]
  } {
    const changed = new EventEmitter<{ key: string }>()
    const all = () => readJson(this.path) as Record<string, Record<string, string>>
    const write = (data: Record<string, Record<string, string>>) => {
      mkdirSync(dirname(this.path), { recursive: true })
      if (!existsSync(this.path)) writeFileSync(this.path, "{}", { mode: 0o600 })
      chmodSync(this.path, 0o600)
      writeFileSync(this.path, JSON.stringify(data, null, 2), { mode: 0o600 })
    }
    return {
      get: async (key) => all()[extension]?.[key],
      store: async (key, value) => {
        const data = all()
        data[extension] = { ...data[extension], [key]: String(value) }
        write(data)
        changed.fire({ key })
      },
      delete: async (key) => {
        const data = all()
        if (!data[extension] || !(key in data[extension])) return
        delete data[extension][key]
        write(data)
        changed.fire({ key })
      },
      keys: async () => Object.keys(all()[extension] ?? {}),
      onDidChange: changed.event,
    }
  }
}
