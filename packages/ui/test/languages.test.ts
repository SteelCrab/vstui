import { expect, test } from "bun:test"
import { languageName } from "../src/languages"

test("language names as VS Code shows them", () => {
  const ids = ["rust", "typescriptreact", "cpp", "jsonc", "shellscript", "dockerfile", "some-new", undefined]
  expect(ids.map(languageName)).toEqual([
    "Rust",
    "TypeScript JSX",
    "C++",
    "JSON with Comments",
    "Shell Script",
    "Dockerfile",
    "some-new",
    "Plain Text",
  ])
})
