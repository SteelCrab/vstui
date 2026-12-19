import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { MenuHost } from "../src/menu-host"
import type { PickerItem, Prompt } from "../src/picker"
import { projectColor, projectColors, projectMarks } from "../src/project-icons"
import { Projects } from "../src/projects"
import { showProjects } from "../src/projects-ui"

let temporary = ""
afterEach(() => {
  if (temporary) rmSync(temporary, { recursive: true, force: true })
  temporary = ""
})

class Menu implements MenuHost {
  title = ""
  items: PickerItem[] = []
  opened: string[] = []
  changes = 0
  private accept?: (index: number) => Promise<void>
  private browse?: (item: PickerItem) => Promise<void>
  submit?: (value: string) => Promise<void>

  pick(title: string, items: PickerItem[], accept: (index: number) => Promise<void>) {
    this.title = title
    this.items = items
    this.accept = accept
    this.browse = undefined
    this.submit = undefined
  }

  folders(prompt: Prompt, accept: (item: PickerItem) => Promise<void>) {
    this.title = prompt.placeholder
    this.items = prompt.items
    this.browse = accept
    this.submit = async value => {
      const row = prompt.typed?.(value)
      if (!row) throw new Error("Not a path")
      await accept(row)
    }
  }

  input(title: string, accept: (value: string) => Promise<void>) {
    this.title = title
    this.submit = accept
  }

  open(path: string) { this.opened.push(path) }
  changed() { this.changes++ }
  chatCount(path: string) { return path.endsWith("/current") ? 3 : 0 }

  async select(label: string) {
    const row = this.items.find(item => item.label.includes(label))
    if (row && this.browse) return this.browse(row)
    if (!row || !this.accept) throw new Error("Missing menu item " + label)
    await this.accept(Number(row.id))
  }
}

function fixture() {
  temporary = realpathSync(mkdtempSync(join(tmpdir(), "vstui-projects-ui-")))
  const root = join(temporary, "current")
  const recent = join(temporary, "recent")
  mkdirSync(root)
  mkdirSync(recent)
  const store = new Projects(join(temporary, "settings.json"))
  const host = new Menu()
  store.visit(recent)
  store.icon(recent, "✦")
  showProjects(host, store, root)
  return { host, store, root, recent }
}

test("the project picker puts the current project first, keeps path and chat counts, and opens recent roots directly", async () => {
  const { host, root, recent } = fixture()
  expect(host.title).toBe("Projects")
  expect(host.items[0]).toMatchObject({ detail: root, keys: "Active  ·  Chats  3" })
  expect(host.items[1]).toMatchObject({
    label: "✦  recent", detail: recent, keys: "Chats  0",
    projectLabel: "recent", projectMark: { icon: "✦", color: projectColor(recent) },
  })
  await host.select("recent")
  expect(host.opened).toEqual([recent])
})

test("current project supports symbols, custom marks, reset and rename without switching folders", async () => {
  const { host, store } = fixture()
  const icon = async (label: string) => {
    await host.select("current")
    expect(host.items.map(i => i.label)).not.toContain("Remove")
    await host.select("Project Icon")
    await host.select(label)
  }
  await icon("🐈")
  expect(store.list()[0]!.icon).toBe("🐈")
  await icon("Custom")
  await host.submit!("AB")
  expect(host.items[0]!.label).toContain("AB")
  await icon("Default")
  expect(store.list()[0]!.icon).toBe("")
  await host.select("current")
  await host.select("Rename")
  await host.submit!("My app")
  expect(host.items[0]!.label).toContain("My app")
  expect(host.opened).toEqual([])
  expect(host.changes).toBe(4)
})

test("the project palette previews the selected icon and supports direct color entry and reset", async () => {
  const { host, store, recent } = fixture()
  const open = async () => {
    await host.select("Edit")
    await host.select("recent")
    expect(host.items.map(i => i.label)).toEqual(["Project Icon", "Rename", "Open", "Remove", "Icon Color"])
    await host.select("Icon Color")
  }
  await open()
  expect(projectColors.length).toBeGreaterThanOrEqual(10)
  expect(host.items[1]).toMatchObject({ label: "Default", keys: "Active", projectMark: { icon: "✦", color: projectColor(recent) } })
  expect(host.items.slice(2).map(i => i.projectMark)).toEqual(projectColors.map(color => ({ icon: "✦", color })))
  const color = projectColors[2]!
  await host.select(color)
  expect(host.items[1]?.projectMark).toEqual({ icon: "✦", color })
  await open()
  expect(host.items.find(i => i.keys === "Active")?.label).toBe(color)
  await host.select("Custom")
  expect(host.title).toContain("#RRGGBB")
  await expect(host.submit!("invalid")).rejects.toThrow("#RRGGBB")
  expect(store.list()[1]?.iconColor).toBe(color)
  await host.submit!("  #0011cC ")
  expect(host.items[1]?.projectMark).toEqual({ icon: "✦", color: "#0011cC" })
  await open()
  expect(host.items[0]).toMatchObject({ keys: "Active", detail: "#0011cC" })
  await host.select("Default")
  expect(host.items[1]?.projectMark).toEqual({ icon: "✦", color: projectColor(recent) })
  expect(store.list()[1]).not.toHaveProperty("iconColor")
  expect(host.changes).toBe(3)
  expect(host.opened).toEqual([])
})

test("every preset has a selectable colored mark and a text fallback without a second graphical label", async () => {
  const { host, store, root } = fixture()
  const color = "#aa0088"
  store.iconColor(root, color)
  showProjects(host, store, root)
  await host.select("current")
  await host.select("Project Icon")
  expect(projectMarks.length).toBeGreaterThan(10)
  const icons = host.items.slice(2)
  expect(icons.map(i => i.label)).toEqual([...projectMarks])
  expect(icons.map(i => i.projectMark)).toEqual(projectMarks.map(icon => ({ icon, color })))
  expect(icons.every(i => i.projectLabel === "")).toBe(true)
  const icon = projectMarks.at(-1)!
  await host.select(icon)
  expect(host.items[0]).toMatchObject({ label: icon + "  current", projectLabel: "current", projectMark: { icon, color } })
  await host.select("current")
  await host.select("Project Icon")
  await host.select("Default")
  expect(host.items[0]?.projectMark).toEqual({ icon: "", color })
})

test("editing recent metadata and confirming removal never touches the project files", async () => {
  const { host, recent, store } = fixture()
  const file = join(recent, "notes")
  writeFileSync(file, "keep")
  await host.select("Edit")
  await host.select("recent")
  await host.select("Rename")
  await host.submit!("Old app")
  for (const choice of ["Cancel", "Remove"]) {
    await host.select("Edit")
    await host.select("Old app")
    await host.select("Remove")
    expect(host.title).toContain("Old app")
    expect(host.items[0]!.label).toBe("Cancel")
    expect(store.list()).toHaveLength(2)
    await host.select(choice)
  }
  expect(store.list()).toHaveLength(1)
  expect(host.opened).toEqual([])
  expect(readFileSync(file, "utf8")).toBe("keep")
})

test("open folder lists only directories and supports nested navigation before confirmation", async () => {
  const { host, root } = fixture()
  const child = join(root, "sub folder")
  mkdirSync(join(child, "nested"), { recursive: true })
  mkdirSync(join(root, ".hidden"))
  writeFileSync(join(root, "notes"), "text")
  symlinkSync(child, join(root, "link"), "dir")
  await host.select("Open Folder")
  expect(host.items.map(item => item.label)).toEqual(["Open this folder", "..", "sub folder/", ".hidden/"])
  expect(host.items[0]?.detail).toBe(root)
  await host.select("sub folder/")
  expect(host.items[0]?.detail).toBe(child)
  expect(host.items[1]?.detail).toBe(root)
  expect(host.items[2]?.label).toBe("nested/")
  await host.select("..")
  expect(host.items[0]?.detail).toBe(root)
  expect(host.opened).toEqual([])
  await host.select("sub folder/")
  await host.select("Open this folder")
  expect(host.opened).toEqual([child])
})

test("typed roots resolve relative to the current folder, reject files and missing targets, and never follow replaced recent roots", async () => {
  const { host, root, recent, store } = fixture()
  const child = join(root, "sub folder")
  mkdirSync(child)
  writeFileSync(join(root, "notes"), "text")
  await host.select("Open Folder")
  for (const bad of ["", "notes", "nowhere"]) await expect(host.submit!(bad)).rejects.toThrow()
  expect(host.opened).toEqual([])
  await host.submit!("sub folder")
  expect(host.opened).toEqual([child])
  await host.submit!("/")
  expect(host.opened.pop()).toBe("/")
  rmSync(recent, { recursive: true })
  symlinkSync(child, recent, "dir")
  showProjects(host, store, root)
  await expect(host.select("recent")).rejects.toThrow("not found")
  expect(host.opened).toEqual([child])
})
