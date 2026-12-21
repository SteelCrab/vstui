// Runs before every UI test file (see bunfig.toml). A server a test starts
// without its own VSTUI_CONFIG_DIR inherits this one, so no test reads or
// writes the real user settings in ~/.config/vstui. No server starts the
// real language servers on PATH (such as rust-analyzer): a test that needs
// one configures a fake in `vstui.languageServers`. Workspace Trust is off
// in these settings, so no test gets a trust prompt it does not expect.

import { afterAll } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { setMessages } from "../src/l10n"
import { normalizeLocale } from "../src/locale"
import { removeTempDirs, tempDir } from "./temp"

// bun test has no exit event: a hook of the preload runs once, after the
// last test of the run, and removes the temp folders of every test file.
afterAll(removeTempDirs)

// Many tests wait on real servers, shells and extension hosts: bun's 5 s
// per test is too short on a slow, loaded CI machine. The run gives each
// test 30 s with `bun test --timeout 30000` (package.json, CI): bun applies
// a preload's setDefaultTimeout to one test file only.

process.env.VSTUI_CONFIG_DIR = tempDir("vstui-test-config-")
writeFileSync(join(process.env.VSTUI_CONFIG_DIR, "settings.json"), JSON.stringify({ "security.workspace.trust.enabled": false }))
process.env.VSTUI_NO_DEFAULT_LANGUAGE_SERVERS = "1"
// Extensions too: no test reads or writes ~/.vstui/extensions.
process.env.VSTUI_EXTENSIONS_DIR = tempDir("vstui-test-extensions-")

// A Remote-SSH session waits 3 hours for its window to come back. A test
// that drops a connection for good leaves its session on the fake host:
// it ends after 15 s instead.
process.env.VSTUI_RECONNECT_GRACE_SECS = "15"

// Nor the real home folder: a server reads ~/.ssh/config for Remote-SSH,
// and HOME also places the default user settings.
process.env.HOME = tempDir("vstui-test-home-")

// The display language is English in every test, whatever the machine's
// locale: in this process, and in a UI a test starts (main.ts reads LC_ALL,
// LC_MESSAGES and LANG). A variable naming another language becomes
// C.UTF-8 (on Ubuntu and macOS), which keeps UTF-8 for shells. A test of
// another language sets its own.
setMessages("en", {})
for (const name of ["LC_ALL", "LC_MESSAGES", "LANG"]) {
  const value = process.env[name]
  if (value && normalizeLocale(value) !== "en") process.env[name] = "C.UTF-8"
}
