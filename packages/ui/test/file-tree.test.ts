import { describe, expect, test } from "bun:test"
import type { DirEntry } from "@vstui/protocol"
import { FileTree, TYPE_AHEAD_MS } from "../src/file-tree"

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

describe("FileTree type-ahead", () => {
  /** Root rows: docs/, scripts/, src/, notes.md, readme.md, setup.sh. */
  function wide(): (path: string) => Promise<DirEntry[]> {
    const fsMap: Record<string, DirEntry[]> = {
      "/w": [dir("/w/docs"), dir("/w/scripts"), dir("/w/src"), file("/w/notes.md"), file("/w/readme.md"), file("/w/setup.sh")],
      "/w/src": [file("/w/src/main.rs")],
    }
    return async (path) => fsMap[path] ?? []
  }
  const name = (tree: FileTree) => tree.rows()[tree.selected]!.entry.name

  test("keys typed together select the first name that starts with them", async () => {
    const tree = new FileTree("/w", wide())
    await tree.load()
    expect(tree.type("s", 0)).toBe(true)
    expect(name(tree)).toBe("scripts")
    expect(tree.type("r", 100)).toBe(true)
    expect(name(tree)).toBe("src")
  })

  test("the same key again goes on to the next match and wraps", async () => {
    const tree = new FileTree("/w", wide())
    await tree.load()
    for (const [at, want] of [[0, "scripts"], [100, "src"], [200, "setup.sh"], [300, "scripts"]] as const) {
      tree.type("s", at)
      expect(name(tree)).toBe(want)
    }
  })

  test("ignores case and starts a new name after a pause", async () => {
    const tree = new FileTree("/w", wide())
    await tree.load()
    tree.type("R", 0)
    expect(name(tree)).toBe("readme.md")
    tree.type("n", 100 + TYPE_AHEAD_MS)
    expect(name(tree)).toBe("notes.md")
  })

  test("another key ends the name, and no match keeps the selection", async () => {
    const tree = new FileTree("/w", wide())
    await tree.load()
    tree.type("s", 0)
    tree.move(1)
    expect(name(tree)).toBe("src")
    tree.type("d", 10)
    expect(name(tree)).toBe("docs")
    expect(tree.type("x", 20)).toBe(false)
    expect(name(tree)).toBe("docs")
  })

  test("finds names in open folders", async () => {
    const tree = new FileTree("/w", wide())
    await tree.load()
    tree.type("s", 0)
    tree.type("r", 10)
    await tree.activate()
    tree.type("m", 20)
    expect(tree.rows()[tree.selected]!.entry.path).toBe("/w/src/main.rs")
  })
})

describe("FileTree.collapseAll", () => {
  test("closes every folder and selects the top-level folder that held the selection", async () => {
    const tree = new FileTree("/w", listing().list)
    await tree.load()
    expect(tree.canCollapse()).toBe(false)
    await tree.activate() // src
    tree.move(1)
    await tree.activate() // src/deep
    tree.move(1) // x.rs
    expect(tree.canCollapse()).toBe(true)
    tree.collapseAll()
    expect(shape(tree)).toEqual(["> src", "README.md"])
    expect(tree.selected).toBe(0)
    expect(tree.canCollapse()).toBe(false)
    await tree.activate()
    expect(shape(tree)).toEqual(["v src", "  > deep", "  main.rs", "README.md"])
  })

  test("keeps a top-level file selected", async () => {
    const tree = new FileTree("/w", listing().list)
    await tree.load()
    await tree.activate()
    tree.move(9)
    tree.collapseAll()
    expect(tree.rows()[tree.selected]!.entry.name).toBe("README.md")
  })

  test("is not loaded until the root folder is listed", async () => {
    const tree = new FileTree("/w", async () => [])
    expect(tree.loaded).toBe(false)
    await tree.load()
    expect(tree.loaded).toBe(true)
    expect(tree.rows()).toEqual([])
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

