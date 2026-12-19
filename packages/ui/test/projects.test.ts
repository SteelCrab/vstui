import { expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { projectPath, Projects } from "../src/projects"
import { tempDir } from "./temp"

function fixture() {
  const root = tempDir("vstui-projects-")
  const settings = join(root, "config", "settings.json")
  const file = join(root, "config", "projects.json")
  const create = (name: string) => {
    const dir = join(root, name)
    mkdirSync(dir)
    return realpathSync(dir)
  }
  return { root, settings, file, create, store: new Projects(settings) }
}

test("visiting a local directory records the canonical root only once and preserves customizations", () => {
  const { root, settings, file, create, store } = fixture()
  expect(store.list()).toEqual([])
  expect(existsSync(file)).toBe(false)
  const project = create("client")
  const alias = join(root, "alias")
  symlinkSync(project, alias)
  expect(projectPath(alias)).toBe(project)
  expect(store.visit(alias)).toEqual({ path: project, name: "client", icon: "" })
  expect(statSync(file).mode & 0o777).toBe(0o600)
  store.rename(alias, " Client UI ")
  store.icon(project, "\u{1F680}")
  const other = store.visit(create("mobile"))
  const expected = { path: project, name: "Client UI", icon: "\u{1F680}" }
  const reopened = new Projects(settings)
  expect(reopened.list()).toEqual([other, expected])
  expect(reopened.visit(project)).toEqual(expected)
  expect(reopened.visit(alias)).toEqual(expected)
  expect(store.list()).toEqual([expected, other])
  store.icon(project, "API")
  expect(store.list()[0]?.icon).toBe("API")
  store.icon(project, "")
  expect(store.list()[0]?.icon).toBe("")
})

test("per-project colors survive rename, icon changes and reopening without altering legacy records", () => {
  const { create, store, file, settings } = fixture()
  const client = store.visit(create("client"))
  const server = store.visit(create("server"))
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([server, client])
  store.iconColor(client.path, "#0aBC42")
  store.rename(client.path, "Client UI")
  store.icon(client.path, "API")
  const reopened = new Projects(settings)
  const updated = { ...client, icon: "API", name: "Client UI" }
  expect(reopened.list()).toEqual([server, { ...updated, iconColor: "#0aBC42" }])
  reopened.iconColor(client.path)
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([server, updated])
  reopened.iconColor(client.path, "#000000")
  reopened.iconColor(client.path, "")
  expect(store.list()).toEqual([server, updated])
})

test("bad color input or malformed saved colors cannot overwrite the project list", () => {
  const { create, store, file } = fixture()
  const project = store.visit(create("client"))
  store.iconColor(project.path, "#abcdef")
  const before = readFileSync(file, "utf8")
  for (const value of ["#fff", "abcdef", "#12345G", "#12345678", "#ffffff\n", "red"]) {
    expect(() => store.iconColor(project.path, value)).toThrow("#RRGGBB")
    expect(readFileSync(file, "utf8")).toBe(before)
  }
  for (const iconColor of ["", null, 123456, "blue", "#ffffgg"]) {
    const bad = JSON.stringify([{ ...project, iconColor }])
    writeFileSync(file, bad)
    expect(() => store.visit(project.path)).toThrow("#RRGGBB")
    expect(readFileSync(file, "utf8")).toBe(bad)
  }
})

test("forgetting a project changes metadata only, even after the project has moved", () => {
  const { create, store } = fixture()
  const path = create("source")
  const file = join(path, "marker")
  writeFileSync(file, "keep")
  store.visit(path)
  store.remove(path)
  expect(readFileSync(file, "utf8")).toBe("keep")
  store.visit(path)
  renameSync(path, path + "-moved")
  expect(store.list()[0]?.path).toBe(path)
  store.remove(path)
  expect(store.list()).toEqual([])
})

test("invalid roots, names and icons leave the original file unchanged", () => {
  const { create, file, store } = fixture()
  const path = create("main")
  store.visit(path)
  const before = readFileSync(file, "utf8")
  for (const input of ["../other", "ssh://host/project", file]) expect(() => store.visit(input)).toThrow()
  for (const name of ["  ", "line\nbreak", "x".repeat(129)]) expect(() => store.rename(path, name)).toThrow()
  for (const icon of ["ABCDE", "\u001b[2m", "a\nb"]) expect(() => store.icon(path, icon)).toThrow()
  expect(() => store.rename(create("other"), "name")).toThrow()
  expect(readFileSync(file, "utf8")).toBe(before)
})

test("recent projects are limited to the latest 50 canonical directories", () => {
  const { create, store } = fixture()
  for (let i = 0; i <= 50; i++) store.visit(create("root-" + i))
  const list = store.list()
  expect(list).toHaveLength(50)
  expect(list[0]?.name).toBe("root-50")
  expect(list[49]?.name).toBe("root-1")
})

test("refuses linked, exposed or malformed projects.json without overwriting it", () => {
  const { file, create, store } = fixture()
  const project = create("example")
  store.visit(project)
  chmodSync(file, 0o644)
  expect(() => store.list()).toThrow()
  chmodSync(file, 0o600)
  writeFileSync(file, '[{"path":"../folder","name":"name","icon":""}]')
  expect(() => store.visit(project)).toThrow()
  renameSync(file, file + "-old")
  symlinkSync(file + "-old", file)
  expect(() => store.visit(project)).toThrow()
})
