import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { extractZip, readZip } from "../src/extensions/zip"
import { zip } from "./zip-writer"

const text = (data: Uint8Array) => new TextDecoder().decode(data)

describe("zip reader", () => {
  test("reads stored and deflated entries", () => {
    const big = "line\n".repeat(1000)
    const entries = readZip(
      zip([
        { name: "a.txt", data: "stored text", method: "store" },
        { name: "dir/", data: "", method: "store" },
        { name: "dir/b.txt", data: big, method: "deflate" },
      ]),
    )
    expect(entries.map((e) => e.name)).toEqual(["a.txt", "dir/b.txt"])
    expect(text(entries[0]!.data)).toBe("stored text")
    expect(text(entries[1]!.data)).toBe(big)
  })

  test("refuses entries that leave the target folder", () => {
    for (const name of ["../evil.txt", "a/../../evil.txt", "/etc/evil", "a\\..\\evil", "C:/evil"]) {
      expect(() => readZip(zip([{ name, data: "x" }]))).toThrow(`unsafe path in the archive: ${name}`)
    }
  })

  test("refuses what is not a zip", () => {
    expect(() => readZip(new TextEncoder().encode("not a zip at all"))).toThrow("not a zip archive")
    const broken = zip([{ name: "a.txt", data: "hello" }]).slice(0, 20)
    expect(() => readZip(broken)).toThrow("not a zip archive")
  })

  test("extracts entries under a prefix into a folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "vstui-zip-"))
    const archive = zip([
      { name: "extension.vsixmanifest", data: "<x/>" },
      { name: "extension/package.json", data: "{}" },
      { name: "extension/out/main.js", data: "code" },
    ])
    const written = extractZip(archive, "extension/", join(dir, "target"))
    expect(written).toBe(2)
    expect(readFileSync(join(dir, "target/out/main.js"), "utf8")).toBe("code")
    expect(existsSync(join(dir, "target/extension.vsixmanifest"))).toBe(false)
  })

  test("an entry that inflates past its stated size is refused without inflating it all", () => {
    // 64 MB of zeros deflate to about 64 KB; the archive says 10 bytes.
    const bomb = zip([{ name: "bomb.bin", data: new Uint8Array(64 * 1024 * 1024), size: 10 }])
    expect(bomb.length).toBeLessThan(1024 * 1024)
    expect(() => readZip(bomb)).toThrow("bomb.bin: it inflates past the size the archive states")
  })
})

