import { describe, expect, test } from "bun:test"
import type { DirEntry } from "@vstui/protocol"
import { FileTree } from "../src/file-tree"

const dir = (path: string): DirEntry => ({ name: path.split("/").pop()!, path, isDir: true })
const file = (path: string): DirEntry => ({ name: path.split("/").pop()!, path, isDir: false })

/** An in-memory folder listing standing in for the server's fs/list. */
function listing(): { list: (path: string) => Promise<DirEntry[]>; calls: string[] } {
  const fsMap: Record<string, DirEntry[]> = {
    "/w": [dir("/w/src"), file("/w/README.md")],
    "/w/src": [dir("/w/src/deep"), file("/w/src/main.rs")],
    "/w/src/deep": [file("/w/src/deep/x.rs")],
  }
  const calls: string[] = []
  return {
    calls,
    list: async (path) => {
      calls.push(path)
      return fsMap[path] ?? []
    },
  }
}

function shape(tree: FileTree): string[] {
  return tree.rows().map((r) => `${"  ".repeat(r.depth)}${r.entry.isDir ? (r.expanded ? "v " : "> ") : ""}${r.entry.name}`)
}

describe("FileTree", () => {
  test("shows root children after load", async () => {
    const tree = new FileTree("/w", listing().list)
    await tree.load()
    expect(shape(tree)).toEqual(["> src", "README.md"])
  })

  test("activating a folder expands it and loads children once", async () => {
    const l = listing()
    const tree = new FileTree("/w", l.list)
    await tree.load()
    expect(await tree.activate()).toBeNull()
    expect(shape(tree)).toEqual(["v src", "  > deep", "  main.rs", "README.md"])
    await tree.activate() // collapse
    await tree.activate() // expand again from cache
    expect(l.calls).toEqual(["/w", "/w/src"])
  })

  test("activating a file returns it", async () => {
    const tree = new FileTree("/w", listing().list)
    await tree.load()
    tree.move(1)
    expect(await tree.activate()).toEqual(file("/w/README.md"))
  })

  test("move stays inside the rows", async () => {
    const tree = new FileTree("/w", listing().list)
    await tree.load()
    tree.move(-5)
    expect(tree.selected).toBe(0)
    tree.move(99)
    expect(tree.selected).toBe(1)
  })

  test("collapse on a file selects its parent folder", async () => {
    const tree = new FileTree("/w", listing().list)
    await tree.load()
    await tree.activate() // expand src
    tree.move(2) // main.rs
    tree.collapse()
    expect(tree.selected).toBe(0)
    tree.collapse()
    expect(shape(tree)).toEqual(["> src", "README.md"])
  })

  test("select by row index from a mouse click", async () => {
    const tree = new FileTree("/w", listing().list)
    await tree.load()
    tree.select(1)
    expect(tree.rows()[tree.selected]!.entry.name).toBe("README.md")
  })
})

describe("FileTree.refresh", () => {
  /** A folder listing that can change and fails for missing folders. */
  function fakeFs(map: Record<string, DirEntry[]>) {
    const calls: string[] = []
    const list = async (path: string) => {
      calls.push(path)
      const entries = map[path]
      if (!entries) throw new Error(`no folder ${path}`)
      return entries
    }
    return { list, calls }
  }

  const start = () => ({ "/w": [dir("/w/src"), file("/w/README.md")], "/w/src": [file("/w/src/main.rs")] }) as Record<string, DirEntry[]>

  test("re-lists the folder of a changed path", async () => {
    const map = start()
    const tree = new FileTree("/w", fakeFs(map).list)
    await tree.load()
    map["/w"] = [dir("/w/src"), file("/w/README.md"), file("/w/new.txt")]
    await tree.refresh(["/w/new.txt"])
    expect(shape(tree)).toEqual(["> src", "README.md", "new.txt"])
  })

  test("keeps the selected entry selected", async () => {
    const map = start()
    const tree = new FileTree("/w", fakeFs(map).list)
    await tree.load()
    tree.select(1)
    map["/w"] = [dir("/w/src"), file("/w/AAA.md"), file("/w/README.md")]
    await tree.refresh(["/w/AAA.md"])
    expect(tree.rows()[tree.selected]?.entry.name).toBe("README.md")
  })

  test("forgets a deleted folder", async () => {
    const map = start()
    const tree = new FileTree("/w", fakeFs(map).list)
    await tree.load()
    await tree.activate() // opens src
    expect(shape(tree)).toEqual(["v src", "  main.rs", "README.md"])
    map["/w"] = [file("/w/README.md")]
    delete map["/w/src"]
    await tree.refresh(["/w/src"])
    expect(shape(tree)).toEqual(["README.md"])
    map["/w"] = [dir("/w/src"), file("/w/README.md")]
    map["/w/src"] = [file("/w/src/main.rs")]
    await tree.refresh(["/w/src"])
    expect(shape(tree)).toEqual(["> src", "README.md"])
  })

  test("leaves folders that were never opened alone", async () => {
    const fs = fakeFs(start())
    const tree = new FileTree("/w", fs.list)
    await tree.load()
    await tree.refresh(["/w/src/main.rs"])
    expect(fs.calls).toEqual(["/w"])
  })
})

