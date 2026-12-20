import type { RemoteFolder } from "@vstui/protocol"
import { createHash } from "node:crypto"
import { realpathSync, statSync } from "node:fs"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"
import { t } from "./l10n"
import { readPrivateJson, writePrivateJson } from "./private-config"

export type Project = { path: string; name: string; icon: string; iconColor?: string }

const maxProjects = 50
const controls = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

function invalid(path: string): never {
  throw new Error(t("Invalid or unsafe project storage: {0}", path))
}

function projectName(name: unknown): string {
  if (typeof name !== "string" || !name.trim() || name.length > 128 || controls.test(name)) {
    throw new Error(t("Invalid project name."))
  }
  return name.trim()
}

function projectIcon(icon: unknown): string {
  if (typeof icon !== "string" || controls.test(icon) || icon.length > 64 || Bun.stringWidth(icon.trim()) > 4) {
    throw new Error(t("Invalid project icon."))
  }
  return icon.trim()
}

function projectIconColor(value: unknown): string {
  if (typeof value !== "string" || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error(t("expected {0}", "#RRGGBB"))
  return value
}

/** Never resolve an SSH path on the client or share it with a local project. */
export function workspaceKey(root: string | RemoteFolder): string {
  const key = typeof root === "string" ? projectPath(root) : JSON.stringify(["ssh", root.host, root.path])
  return createHash("sha256").update(key).digest("hex")
}

/** Resolve a requested local folder only when explicitly visited or opened. */
export function projectPath(path: string): string {
  if (!isAbsolute(path)) invalid(path)
  const root = realpathSync(path)
  if (!statSync(root).isDirectory() || controls.test(root)) invalid(path)
  return root
}

/** Recent local roots, most recent first. Listing never opens or searches
 * project directories. Missing projects can still be renamed or forgotten. */
export class Projects {
  private readonly file: string

  constructor(settingsPath: string) {
    this.file = join(isAbsolute(settingsPath) ? dirname(settingsPath) : "", "projects.json")
  }

  list(): Project[] {
    const value = readPrivateJson(this.file, invalid)
    if (value === undefined) return []
    if (!Array.isArray(value) || value.length > maxProjects) invalid(this.file)
    const paths = new Set<string>()
    return value.map((entry: unknown) => {
      if (!entry || typeof entry !== "object" || !("path" in entry) || !("name" in entry) || !("icon" in entry)) invalid(this.file)
      const { path, name, icon } = entry
      if (typeof path !== "string" || !isAbsolute(path) || resolve(path) !== path || paths.has(path) || controls.test(path)) invalid(this.file)
      paths.add(path)
      const project: Project = { path, name: projectName(name), icon: projectIcon(icon) }
      if ("iconColor" in entry) project.iconColor = projectIconColor(entry.iconColor)
      return project
    })
  }

  visit(path: string): Project {
    const root = projectPath(path)
    const projects = this.list()
    const index = projects.findIndex(row => row.path === root)
    if (index === 0) return projects[0]!
    const project = index < 0
      ? { path: root, name: projectName(basename(root) || root), icon: "" }
      : projects.splice(index, 1)[0]!
    projects.unshift(project)
    writePrivateJson(this.file, projects.slice(0, maxProjects), invalid)
    return project
  }

  rename(path: string, name: string): void {
    this.update(path, { name: projectName(name) })
  }

  icon(path: string, icon: string): void {
    this.update(path, { icon: projectIcon(icon) })
  }

  iconColor(path: string, color?: string): void {
    this.update(path, { iconColor: color === undefined || color === "" ? undefined : projectIconColor(color) })
  }

  remove(path: string): void {
    this.update(path)
  }

  private update(path: string, patch?: Partial<Omit<Project, "path">>): void {
    const projects = this.list()
    const root = projects.some(row => row.path === path) ? path : projectPath(path)
    const index = projects.findIndex(row => row.path === root)
    const project = projects[index]
    if (!project) invalid(path)
    if (patch) Object.assign(project, patch)
    else projects.splice(index, 1)
    writePrivateJson(this.file, projects, invalid)
  }
}
