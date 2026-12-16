// Runs before every UI test file (see bunfig.toml). A server a test starts
// without its own VSTUI_CONFIG_DIR inherits this one, so no test reads or
// writes the real user settings in ~/.config/vstui.

import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

process.env.VSTUI_CONFIG_DIR = mkdtempSync(join(tmpdir(), "vstui-test-config-"))
// Extensions too: no test reads or writes ~/.vstui/extensions.
process.env.VSTUI_EXTENSIONS_DIR = mkdtempSync(join(tmpdir(), "vstui-test-extensions-"))

// Nor the real home folder: a server reads ~/.ssh/config for Remote-SSH,
// and HOME also places the default user settings.
process.env.HOME = mkdtempSync(join(tmpdir(), "vstui-test-home-"))
