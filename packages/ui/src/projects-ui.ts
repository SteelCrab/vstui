import { readdir } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"
import { fit } from "./draw"
import { t } from "./l10n"
import { localPath } from "./local-attachment"
import { pickMenu, type Item, type MenuHost } from "./menu-host"
import type { PickerItem, Prompt } from "./picker"
import { projectColor, projectColors, projectMarks } from "./project-icons"
import { projectPath, type Project, type Projects } from "./projects"

export interface ProjectHost extends MenuHost {
  open(path: string): void
  folders(prompt: Prompt, accept: (item: PickerItem) => Promise<void>): void
  changed(): void
  chatCount(path: string): number
}

/** The same input filters child directories and accepts a pasted path.
 * Only explicit confirmation changes the workspace. */
export async function showProjectFolders(host: ProjectHost, directory: string): Promise<void> {
  const current = projectPath(directory)
  if (current !== directory) throw new Error(t("{0} not found", directory))
  const parent = dirname(current)
  const children = (await readdir(current, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(entry.name))
    .sort((a, b) => Number(a.name.startsWith(".")) - Number(b.name.startsWith(".")) || a.name.localeCompare(b.name))
  const folder = (id: string, label: string, path: string, detail?: string): PickerItem => ({
    id, label, detail, labelMatches: [], projectMark: { icon: "📁", color: projectColor(path) },
  })
  const items: PickerItem[] = [{ ...folder("open", t("Open this folder"), current, current), keys: fit(basename(current), 22) }]
  if (parent !== current) items.push(folder(parent, "..", parent, parent))
  for (const entry of children) {
    const path = join(current, entry.name)
    items.push(folder(path, entry.name + "/", path))
  }
  host.folders({
    placeholder: t("Open Folder") + "  ·  " + t("Path"),
    items,
    typedFirst: true,
    typed: text => {
      // A partial folder name filters the list. An explicit path such as
      // "/" should outrank every child label that ends in a slash.
      if (!text || (!text.includes("/") && text !== "." && text !== "~" && !children.some(entry => entry.name === text))) return null
      const path = text.trim() === "~" ? homedir() : localPath(text, current)
      return path ? folder("typed", t("Open this folder"), path, path) : null
    },
  }, async item => {
    if (item.id === "typed" && item.detail) return host.open(projectPath(item.detail))
    if (item.id !== "open") return showProjectFolders(host, item.id)
    if (projectPath(current) !== current) throw new Error(t("{0} not found", current))
    host.open(current)
  })
}

function choice(project: Project, label: string, icon = project.icon, color = projectColor(project.path, project.iconColor)) {
  return { label, projectMark: { icon, color }, projectLabel: label }
}

function title(project: Project): string {
  return (project.icon || "◇") + "  " + project.name
}

export function showProjects(host: ProjectHost, store: Projects, root: string): void {
  const current = store.visit(root)
  const projects = store.list()
  const back = () => showProjects(host, store, current.path)
  const changed = () => {
    host.changed()
    back()
  }

  function chooseIcon(project: Project): void {
    const save = (icon: string) => {
      store.icon(project.path, icon)
      changed()
    }
    pickMenu(host, t("Project Icon"), [
      {
        ...choice(project, t("Custom") + "…"),
        keys: project.icon && !projectMarks.includes(project.icon) ? t("Active") : undefined,
        run: () => host.input(t("Project Icon"), async value => save(value)),
      },
      { ...choice(project, t("Default"), ""), keys: !project.icon ? t("Active") : undefined, run: () => save("") },
      ...projectMarks.map(icon => ({
        ...choice(project, icon, icon), projectLabel: "", projectColumns: 8,
        keys: project.icon === icon ? t("Active") : undefined, run: () => save(icon),
      })),
    ])
  }

  function chooseColor(project: Project): void {
    const save = (color?: string) => {
      store.iconColor(project.path, color)
      changed()
    }
    const selected = project.iconColor?.toLowerCase()
    const custom = selected && !projectColors.some(color => color.toLowerCase() === selected)
    pickMenu(host, t("Icon Color"), [
      {
        ...choice(project, t("Custom") + "…"), detail: custom ? project.iconColor : undefined,
        keys: custom ? t("Active") : undefined,
        run: () => host.input(t("Icon Color") + "  #RRGGBB", async value => save(value.trim())),
      },
      {
        ...choice(project, t("Default"), project.icon, projectColor(project.path)),
        keys: !selected ? t("Active") : undefined, run: () => save(),
      },
      ...projectColors.map(color => ({
        ...choice(project, color, project.icon, color), projectColumns: 6,
        keys: selected === color.toLowerCase() ? t("Active") : undefined, run: () => save(color),
      })),
    ])
  }

  function openRecent(project: Project): void {
    // A directory replaced by a symlink no longer identifies the saved project.
    if (projectPath(project.path) !== project.path) throw new Error(t("{0} not found", project.path))
    host.open(project.path)
  }

  function edit(project: Project): void {
    const actions: Item[] = [
      { ...choice(project, t("Project Icon")), run: () => chooseIcon(project) },
      { ...choice(project, t("Rename"), "✎"), detail: project.name, run: () => host.input(t("Rename"), async name => {
        store.rename(project.path, name)
        changed()
      }) },
    ]
    if (project.path !== current.path) {
      actions.push({ ...choice(project, t("Open"), ""), detail: project.path, run: () => openRecent(project) })
      actions.push({ ...choice(project, t("Remove"), "−"), run: () => pickMenu(host, t("Remove {0} from the project list?", project.name), [
        { ...choice(project, t("Cancel"), "×"), run: back },
        { ...choice(project, t("Remove"), "−"), detail: project.path, run: () => { store.remove(project.path); changed() } },
      ]) })
    }
    actions.push({ ...choice(project, t("Icon Color")), keys: projectColor(project.path, project.iconColor), run: () => chooseColor(project) })
    pickMenu(host, title(project), actions)
  }

  function rows(editing: boolean): Item[] {
    return projects.map(project => {
      const active = project.path === current.path
      return {
        ...choice(project, project.name), label: title(project), detail: project.path,
        keys: (active ? t("Active") + "  ·  " : "") + t("Chats") + "  " + host.chatCount(project.path),
        run: () => active || editing ? edit(project) : openRecent(project),
      }
    })
  }

  const items = rows(false)
  items.push({ ...choice(current, t("Open Folder"), "+"), label: "+  " + t("Open Folder"), run: () => showProjectFolders(host, current.path) })
  if (projects.length > 1) items.push({ ...choice(current, t("Edit"), "✎"), run: () => pickMenu(host, t("Edit"), rows(true)) })
  pickMenu(host, t("Projects"), items)
}
