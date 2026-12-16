// Runs before every UI test file (see bunfig.toml). A server a test starts
// without its own VSTUI_CONFIG_DIR inherits this one, so no test reads or
// writes the real user settings in ~/.config/vstui. No server starts the
// real language servers on PATH (such as rust-analyzer): a test that needs
// one configures a fake in `vstui.languageServers`.

import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

process.env.VSTUI_CONFIG_DIR = mkdtempSync(join(tmpdir(), "vstui-test-config-"))
process.env.VSTUI_NO_DEFAULT_LANGUAGE_SERVERS = "1"
