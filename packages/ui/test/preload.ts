// Runs before every UI test file (see bunfig.toml). A server a test starts
// without its own VSTUI_CONFIG_DIR inherits this one, so no test reads or
// writes the real user settings in ~/.config/vstui. No server starts the
// real language servers on PATH (such as rust-analyzer): a test that needs
// one configures a fake in `vstui.languageServers`. Workspace Trust is off
// in these settings, so no test gets a trust prompt it does not expect.

import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

process.env.VSTUI_CONFIG_DIR = mkdtempSync(join(tmpdir(), "vstui-test-config-"))
writeFileSync(join(process.env.VSTUI_CONFIG_DIR, "settings.json"), JSON.stringify({ "security.workspace.trust.enabled": false }))
process.env.VSTUI_NO_DEFAULT_LANGUAGE_SERVERS = "1"
