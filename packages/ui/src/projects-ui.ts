import { homedir } from "node:os"
import { resolve } from "node:path"
import { t } from "./l10n"
import { pickMenu, type Item, type MenuHost } from "./menu-host"
import { projectPath, type Project, type Projects } from "./projects"

interface ProjectHost extends MenuHost {
  open(path: string): void
  changed(): void
  chatCount(path: string): number
}

const marks = ["◆", "✦", "●", "🐈", "🐶", "🦀", "🌱", "🚀", "🎨", "🔧"]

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
      { label: t("Custom") + "…", run: () => host.input(t("Project Icon"), async value => save(value)) },
      { label: t("Default"), keys: !project.icon ? t("Active") : undefined, run: () => save("") },
      ...marks.map(icon => ({ label: icon, keys: project.icon === icon ? t("Active") : undefined, run: () => save(icon) })),
    ])
  }

  function openRecent(project: Project): void {
    // A directory replaced by a symlink no longer identifies the saved project.
    if (projectPath(project.path) !== project.path) throw new Error(t("{0} not found", project.path))
    host.open(project.path)
  }

  function edit(project: Project): void {
    const actions: Item[] = [
      { label: t("Project Icon"), keys: project.icon, run: () => chooseIcon(project) },
      { label: t("Rename"), detail: project.name, run: () => host.input(t("Rename"), async name => {
        store.rename(project.path, name)
        changed()
      }) },
    ]
    if (project.path !== current.path) {
      actions.push({ label: t("Open"), detail: project.path, run: () => openRecent(project) })
      actions.push({ label: t("Remove"), run: () => pickMenu(host, t("Remove {0} from the project list?", project.name), [
        { label: t("Cancel"), run: back },
        { label: t("Remove"), detail: project.path, run: () => { store.remove(project.path); changed() } },
      ]) })
    }
    pickMenu(host, title(project), actions)
  }

  function rows(editing: boolean): Item[] {
    return projects.map(project => {
      const active = project.path === current.path
      return {
        label: title(project), detail: project.path,
        keys: (active ? t("Active") + "  ·  " : "") + t("Chats") + "  " + host.chatCount(project.path),
        run: () => active || editing ? edit(project) : openRecent(project),
      }
    })
  }

  const openFolder = () => host.input(t("Open Folder"), async value => {
    const path = value.trim()
    if (!path) throw new Error(t("expected {0}", t("Path")))
    const home = path === "~" || path.startsWith("~/")
    const target = projectPath(home ? resolve(homedir(), path.slice(2)) : resolve(current.path, path))
    if (target === current.path) edit(current)
    else host.open(target)
  })
  const items = rows(false)
  items.push({ label: "+  " + t("Open Folder"), run: openFolder })
  if (projects.length > 1) items.push({ label: t("Edit"), run: () => pickMenu(host, t("Edit"), rows(true)) })
  pickMenu(host, t("Projects"), items)
}
