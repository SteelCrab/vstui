import { expect, test } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { installedVersion, providerProgram } from "../src/provider-cli"
import { tempDir } from "./temp"

test("the installed version comes from --version and ignores errors and unexpected output", async () => {
  expect(providerProgram("claude", "./claude")).toBeUndefined()
  const path = join(tempDir("vstui-claude-version-"), "fixture claude")
  const cli = providerProgram("claude", path)!
  expect(await installedVersion(cli)).toBeUndefined()
  const run = (reply: string) => {
    writeFileSync(path, [
      "#!/bin/sh", 'test "$HOME" = "$PWD" || exit 1', 'test "$*" = --version || exit 1',
      'if read -r prompt; then exit 1; fi', reply,
    ].join("\n"), { mode: 0o700 })
    return installedVersion(cli)
  }
  expect(await run('echo "2.1.352 (Claude Code)"')).toBe("2.1.352")
  expect(await run("echo 2.1.354")).toBe("2.1.354")
  expect(await run("echo 2.1.354; exit 1")).toBeUndefined()
  expect(await run("echo 2.1.354; echo private")).toBeUndefined()
})
