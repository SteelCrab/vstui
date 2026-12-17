// The catalog check: every `t("…")` of the UI, every command title and every
// built-in setting text is in each bundle of packages/ui/l10n, with its
// placeholders, and no bundle keeps a message no code uses. Needs the debug
// server (`cargo build -p vstui-server`) for the settings' texts.

import { beforeAll, describe, expect, test } from "bun:test"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { bundleFiles, checkBundle, collectCatalog, placeholders, sourceMessages, type Messages } from "../scripts/l10n-catalog"
import { COMMANDS, titleParts } from "../src/commands"
import { LOCALES } from "../src/l10n"
import { tempDir } from "./temp"

let messages: Messages
let errors: string[]

beforeAll(async () => {
  ;({ messages, errors } = await collectCatalog())
})

describe("the catalog", () => {
  test("every t() takes a literal with one argument per placeholder", () => {
    expect(errors).toEqual([])
  })

  test("has every command title's category and name, and the settings' texts", () => {
    for (const c of COMMANDS) for (const part of titleParts(c.title ?? "")) if (part) expect(messages.has(part), c.id).toBe(true)
    expect(messages.has("Tab Size")).toBe(true)
    expect(messages.has("Editor")).toBe(true)
    expect(messages.has("The columns a tab character takes, and the spaces Tab inserts.")).toBe(true)
  })

  test("finds wrong calls", () => {
    const dir = tempDir("vstui-catalog-")
    writeFileSync(
      join(dir, "a.ts"),
      [
        'import { t } from "./l10n"',
        "const name = 'x'",
        't("Saved {0}", name)',
        "t(name)",
        't("Saved {0}")',
        't("Two\\nlines")',
        "t(`Hi ${name}`)",
        "t(`Plain`)",
        "other.t(name)",
      ].join("\n"),
    )
    const found = sourceMessages(dir)
    expect([...found.messages.keys()]).toEqual(["Saved {0}", "Plain"])
    expect(found.errors).toHaveLength(4)
    expect(found.errors.join("\n")).toContain("a.ts:4: t() takes a string literal")
    expect(found.errors.join("\n")).toContain("needs 1 argument(s), has 0")
    expect(found.errors.join("\n")).toContain("control character")
  })

  test("translate() literals are messages; localTitle() literals must be command titles", () => {
    const dir = tempDir("vstui-catalog-")
    writeFileSync(
      join(dir, "a.ts"),
      [
        'import { t, translate } from "./l10n"',
        'import { localTitle } from "./commands"',
        "const schema = { title: 'x' }",
        't("Run {0}.", localTitle("Tasks: Run Task"))',
        't("Run {0}.", localTitle("Tasks: Run The Task"))',
        'translate("Workspace Folder")',
        "translate(schema.title)",
        "localTitle(schema.title)",
      ].join("\n"),
    )
    const found = sourceMessages(dir)
    expect([...found.messages.keys()]).toEqual(["Run {0}.", "Workspace Folder"])
    expect(found.errors).toEqual(['a.ts:5: localTitle("Tasks: Run The Task") is no command title of the registry'])
  })

  test("t, translate and localTitle are imported under their own names", () => {
    const dir = tempDir("vstui-catalog-")
    writeFileSync(join(dir, "a.ts"), ['import { t as tr } from "./l10n"', 'tr("Hidden")'].join("\n"))
    writeFileSync(join(dir, "b.ts"), ['import * as l10n from "../l10n"', 'l10n.t("Hidden")'].join("\n"))
    writeFileSync(join(dir, "c.ts"), ['import { localTitle as title } from "./commands"', 'title("Tasks: Run Task")'].join("\n"))
    writeFileSync(join(dir, "d.ts"), ['import { t, upper } from "./l10n"', 'upper(t("Shown"))'].join("\n"))
    const found = sourceMessages(dir)
    expect([...found.messages.keys()]).toEqual(["Shown"])
    expect(found.errors).toEqual([
      "a.ts:1: import t from l10n under its own name, so the catalog sees its messages",
      "b.ts:1: import t from l10n under its own name, so the catalog sees its messages",
      "c.ts:1: import localTitle from commands under its own name, so the catalog sees its messages",
    ])
  })
})

describe("bundles", () => {
  test("a bundle must have every message, no other, with the same placeholders", () => {
    const catalog: Messages = new Map([
      ["Saved {0}", ["a.ts:1"]],
      ["Explorer", ["a.ts:2"]],
      ["{0} of {1}", ["a.ts:3"]],
    ])
    expect(checkBundle(catalog, { "Saved {0}": "{0} 저장함", Explorer: "탐색기", "{0} of {1}": "{1}의 {0}" })).toEqual([])
    const problems = checkBundle(catalog, { "Saved {0}": "저장함", Explorer: "탐\u001b색기", Old: "옛것", "{0} of {1}": "" })
    expect(problems).toEqual([
      'placeholders: "Saved {0}" has {0}, the translation none',
      'control character: "Explorer" → "탐\\u001b색기"',
      'unused: "Old"',
      'empty: "{0} of {1}"',
    ])
    expect(checkBundle(catalog, {})).toHaveLength(3)
    // A message spelled like an object's property is still missing.
    const own: Messages = new Map([["constructor", ["a.ts:1"]], ["toString", ["a.ts:2"]]])
    expect(checkBundle(own, {})).toEqual(['missing: "constructor"', 'missing: "toString"'])
    expect(checkBundle(catalog, [])).toEqual(["the bundle is not a JSON object"])
    expect(placeholders("{1} and {0} and {1}")).toEqual(["{0}", "{1}"])
  })

  test("every locale of VS Code's language packs has a bundle", () => {
    const ids = bundleFiles().map((b) => b.id)
    expect(ids.toSorted()).toEqual(LOCALES.map((l) => l.id).toSorted())
  })

  test("every bundle file is a known locale's and complete", () => {
    for (const { id, path } of bundleFiles()) {
      expect(LOCALES.map((l) => l.id), path).toContain(id)
      const problems = checkBundle(messages, JSON.parse(readFileSync(path, "utf8")))
      expect(problems.slice(0, 20), `${path} (${problems.length} problems)`).toEqual([])
    }
  })
})
