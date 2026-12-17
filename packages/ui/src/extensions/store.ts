// The extensions folder: installed extensions, their enabled state, and
// installing from a VSIX or removing them.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { t } from "../l10n"
import { parseManifest, readNls, type ExtensionManifest } from "./manifest"
import { extractZip, readZip } from "./zip"

export type InstallSource = "vsix" | "gallery" | "folder"

export type InstalledExtension = {
  manifest: ExtensionManifest
  enabled: boolean
  source: InstallSource
}

/** One entry of `extensions.json`, in VS Code's shape plus `disabled`. */
type Entry = {
  identifier: { id: string }
  version: string
  relativeLocation: string
  metadata: { installedTimestamp: number; source: InstallSource }
  disabled?: boolean
}

/** `$VSTUI_EXTENSIONS_DIR`, else `~/.vstui/extensions` (VS Code: `~/.vscode/extensions`). */
export function extensionsDir(env: Record<string, string | undefined> = process.env): string {
  return env.VSTUI_EXTENSIONS_DIR || join(homedir(), ".vstui", "extensions")
}

export class ExtensionStore {
  /** Folders that are not readable extensions, as `folder: reason`, from the last `list`. */
  problems: string[] = []

  /** `locale` is the display language of the manifests' package.nls texts. */
  constructor(
    readonly root: string,
    readonly locale = "en",
  ) {}

  /** The installed extensions, by id. A folder without an entry in
   * `extensions.json` (copied in by hand) counts, enabled. */
  list(): InstalledExtension[] {
    this.problems = []
    const entries = this.entries()
    if (!existsSync(this.root)) return []
    const found = new Map<string, InstalledExtension>()
    for (const folder of readdirSync(this.root, { withFileTypes: true })) {
      if (!folder.isDirectory() || folder.name.startsWith(".")) continue
      const path = join(this.root, folder.name)
      try {
        const manifest = parseManifest(JSON.parse(readFileSync(join(path, "package.json"), "utf8")), path, readNls(path, this.locale))
        const entry = entries.find((e) => e.relativeLocation === folder.name)
        const loose = entries.find((e) => e.identifier.id === manifest.key)
        // A folder left over from an older version loses to the one listed.
        if (!entry && loose && found.has(manifest.key)) continue
        found.set(manifest.key, { manifest, enabled: !(entry ?? loose)?.disabled, source: entry?.metadata.source ?? "folder" })
      } catch (e) {
        this.problems.push(`${folder.name}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    return [...found.values()].sort((a, b) => a.manifest.key.localeCompare(b.manifest.key))
  }

  /** Unpacks a VSIX as `<publisher>.<name>-<version>`. An installed
   * version of the same extension is replaced and keeps its enabled state. */
  installVsix(bytes: Uint8Array, source: InstallSource): InstalledExtension {
    const packageJson = readZip(bytes).find((e) => e.name === "extension/package.json")
    if (!packageJson) throw new Error(t("The VSIX has no extension/package.json."))
    const probe = parseManifest(JSON.parse(new TextDecoder().decode(packageJson.data)), "")
    const folder = `${probe.key}-${probe.version}`.toLowerCase()
    const entries = this.entries()
    const old = entries.find((e) => e.identifier.id === probe.key)
    // Checked before anything is written or removed.
    const target = this.child(folder)
    const stale = [...new Set([folder, old?.relativeLocation])].flatMap((f) => (f ? [this.child(f)] : []))
    mkdirSync(this.root, { recursive: true })
    const temp = join(this.root, `.installing-${process.pid}-${Date.now()}`)
    try {
      extractZip(bytes, "extension/", temp)
      for (const path of stale) rmSync(path, { recursive: true, force: true })
      renameSync(temp, target)
      const entry: Entry = {
        identifier: { id: probe.key },
        version: probe.version,
        relativeLocation: folder,
        metadata: { installedTimestamp: Date.now(), source },
        ...(old?.disabled ? { disabled: true } : {}),
      }
      this.writeEntries([...entries.filter((e) => e.identifier.id !== probe.key), entry])
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
    const installed = this.find(probe.key)
    if (!installed) throw new Error(t("{0} was unpacked but cannot be read.", probe.id))
    return installed
  }

  /** Removes the extension's folder and its entry. */
  uninstall(id: string): void {
    const installed = this.require(id)
    rmSync(this.child(basename(installed.manifest.path)), { recursive: true, force: true })
    this.writeEntries(this.entries().filter((e) => e.identifier.id !== installed.manifest.key))
  }

  setEnabled(id: string, enabled: boolean): void {
    const installed = this.require(id)
    const entries = this.entries()
    let entry = entries.find((e) => e.identifier.id === installed.manifest.key)
    if (!entry) {
      const folder = installed.manifest.path.slice(this.root.length + 1)
      entry = { identifier: { id: installed.manifest.key }, version: installed.manifest.version, relativeLocation: folder, metadata: { installedTimestamp: Date.now(), source: "folder" } }
      entries.push(entry)
    }
    if (enabled) delete entry.disabled
    else entry.disabled = true
    this.writeEntries(entries)
  }

  /** A folder right in the extensions folder; throws for any other. */
  private child(folder: string): string {
    const path = resolve(this.root, folder)
    if (!folder || dirname(path) !== resolve(this.root)) throw new Error(t("{0} is outside the extensions folder", folder))
    return path
  }

  find(id: string): InstalledExtension | undefined {
    return this.list().find((e) => e.manifest.key === id.toLowerCase())
  }

  private require(id: string): InstalledExtension {
    const installed = this.find(id)
    if (!installed) throw new Error(t("Extension '{0}' is not installed.", id))
    return installed
  }

  private entries(): Entry[] {
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(this.root, "extensions.json"), "utf8"))
      return Array.isArray(parsed) ? parsed.filter((e): e is Entry => typeof e?.identifier?.id === "string" && typeof e?.relativeLocation === "string") : []
    } catch {
      return []
    }
  }

  private writeEntries(entries: Entry[]): void {
    writeFileSync(join(this.root, "extensions.json"), JSON.stringify(entries, null, 2) + "\n")
  }
}
