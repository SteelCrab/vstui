import { describe, expect, test } from "bun:test"
import { fileIcon } from "../src/file-icons"

const glyph = (name: string) => fileIcon(name, false, false, false).glyph

describe("fileIcon", () => {
  test("knows a file by its whole name before its extension", () => {
    expect(glyph("package.json")).not.toBe(glyph("data.json"))
    expect(glyph("Cargo.toml")).toBe(glyph("main.rs"))
    expect(glyph("Cargo.lock")).toBe(glyph("yarn.lock"))
    expect(glyph(".gitignore")).toBe(glyph(".gitattributes"))
  })

  test("ignores case", () => {
    expect(glyph("README.md")).toBe(glyph("readme.md"))
    expect(glyph("LICENSE")).toBe(glyph("license"))
    expect(glyph("PHOTO.PNG")).toBe(glyph("photo.png"))
  })

  test("uses the last extension", () => {
    expect(glyph("app.test.ts")).toBe(glyph("app.ts"))
    expect(glyph("backup.tar.gz")).toBe(glyph("x.zip"))
  })

  test("every .env file is a key", () => {
    expect(glyph(".env.local")).toBe(glyph(".env"))
    expect(glyph("prod.env")).toBe(glyph(".env"))
  })

  test("an unknown kind is a plain file", () => {
    const plain = glyph("notes")
    expect(glyph("data.xyz")).toBe(plain)
    expect(glyph(".bashrc")).toBe(plain)
    expect(plain).not.toBe(glyph("main.ts"))
  })

  test("a folder shows whether it is open", () => {
    const closed = fileIcon("src", true, false, false)
    const open = fileIcon("src", true, true, false)
    expect(open.glyph).not.toBe(closed.glyph)
    expect(open.color).toBe(closed.color)
    // A folder named like a file kind is still a folder.
    expect(fileIcon("package.json", true, false, false).glyph).toBe(closed.glyph)
  })

  test("each icon is one cell, in a darker color on light themes", () => {
    for (const name of ["a.ts", "a.rs", "a.md", "a.png", "Dockerfile", "x", "LICENSE"]) {
      const dark = fileIcon(name, false, false, false)
      const light = fileIcon(name, false, false, true)
      expect(Bun.stringWidth(dark.glyph)).toBe(1)
      expect(light.glyph).toBe(dark.glyph)
      expect(light.color).not.toBe(dark.color)
      expect(dark.color).toMatch(/^#[0-9a-f]{6}$/)
    }
  })
})
