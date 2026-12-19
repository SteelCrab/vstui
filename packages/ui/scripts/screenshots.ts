#!/usr/bin/env bun
// Makes the README screenshots in docs/images: the real server binary and the
// real workbench on a test terminal (as the E2E tests run them), driven with
// keys, each screen saved as an SVG. Run `bun run screenshots` at the repo
// root: it builds the debug server first.
//
// Nothing of the real home folder is read or written: HOME, the user
// settings folder and the extensions folder are temp folders, removed at the
// end with the sample project.

import { mkdirSync, realpathSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import { iconSet } from "../src/panels"
import { spawnServer, type ServerProcess } from "../src/rpc"
import { theme } from "../src/theme"
import { Workbench } from "../src/workbench"
import { removeTempDirs, tempDir } from "../test/temp"
import { frameSvg } from "./frame-svg"

const REPO = join(import.meta.dir, "../../..")
const SERVER = process.env.VSTUI_SERVER || join(REPO, "target/debug/vstui-server")
const OUT = join(REPO, "docs/images")
const SIZE = { width: 120, height: 32 }
const PROJECT = "sample-app"

// The sample project ------------------------------------------------------

const MAIN_RS = `//! Counts the lines, words and bytes of text files.

mod count;

use std::env;
use std::fs;
use std::process::ExitCode;

use count::{count_text, Counts};

/// Prints the counts of each file named on the command line.
fn main() -> ExitCode {
    let paths: Vec<String> = env::args().skip(1).collect();
    if paths.is_empty() {
        eprintln!("usage: wordcount <file>...");
        return ExitCode::FAILURE;
    }

    let mut total = Counts::default();
    for path in &paths {
        match fs::read_to_string(path) {
            Ok(text) => {
                let counts = count_text(&text);
                println!("{counts} {path}");
                total += counts;
            }
            Err(err) => eprintln!("{path}: {err}"),
        }
    }
    if paths.len() > 1 {
        println!("{total} total");
    }
    ExitCode::SUCCESS
}
`

const COUNT_RS = `use std::fmt;
use std::ops::AddAssign;

/// The lines, words and bytes of a text.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Counts {
    pub lines: usize,
    pub words: usize,
    pub bytes: usize,
}

/// Counts a whole text at once.
pub fn count_text(text: &str) -> Counts {
    Counts {
        lines: text.lines().count(),
        words: text.split_whitespace().count(),
        bytes: text.len(),
    }
}

impl AddAssign for Counts {
    fn add_assign(&mut self, other: Counts) {
        self.lines += other.lines;
        self.words += other.words;
        self.bytes += other.bytes;
    }
}

impl fmt::Display for Counts {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:>8} {:>8} {:>8}", self.lines, self.words, self.bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_lines_words_and_bytes() {
        let counts = count_text("one two\\nthree\\n");
        assert_eq!(counts, Counts { lines: 2, words: 3, bytes: 14 });
    }
}
`

/** count.rs with a characters count: the change of the Source Control scene. */
const COUNT_RS_CHANGED = COUNT_RS.replace("    pub bytes: usize,\n}", "    pub bytes: usize,\n    pub chars: usize,\n}")
  .replace("        bytes: text.len(),\n", "        bytes: text.len(),\n        chars: text.chars().count(),\n")
  .replace("        self.bytes += other.bytes;\n", "        self.bytes += other.bytes;\n        self.chars += other.chars;\n")

const REPORT_TS = `// Formats the counts that the wordcount server sends.

export interface Counts {
  lines: number
  words: number
  bytes: number
}

export interface FileReport {
  path: string
  counts: Counts
}

const units = ["B", "KB", "MB", "GB"] as const

/** A byte count for people: 1536 is "1.5 KB". */
export function formatBytes(bytes: number): string {
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return \`\${value.toFixed(unit === 0 ? 0 : 1)} \${units[unit]}\`
}

/** One row of the report table. */
export function reportRow({ path, counts }: FileReport): string {
  const cells = [counts.lines, counts.words].map((n) => String(n).padStart(8))
  return \`\${cells.join(" ")} \${formatBytes(counts.bytes).padStart(9)}  \${path}\`
}

/** The total count of all files. */
export function total(reports: FileReport[]): Counts {
  return reports.reduce(
    (sum, { counts }) => ({
      lines: sum.lines + counts.lines,
      words: sum.words + counts.words,
      bytes: sum.bytes + counts.bytes,
    }),
    { lines: 0, words: 0, bytes: 0 },
  )
}
`

const MAIN_TS = `import { reportRow, total, type FileReport } from "./report"

const list = document.querySelector<HTMLUListElement>("#files")!

/** Shows the counts of the files the server read. */
export async function showReport(): Promise<void> {
  const response = await fetch("/api/count")
  const reports: FileReport[] = await response.json()
  list.replaceChildren(
    ...reports.map((report) => {
      const item = document.createElement("li")
      item.textContent = reportRow(report)
      return item
    }),
  )
  const sum = total(reports)
  document.title = \`\${sum.words} words in \${reports.length} files\`
}

void showReport()
`

const CHART_TS = `import type { FileReport } from "./report"

/** Bars of the word count of each file, the longest 40 cells wide. */
export function wordChart(reports: FileReport[]): string[] {
  const most = Math.max(1, ...reports.map((r) => r.counts.words))
  return reports.map((r) => "#".repeat(Math.round((r.counts.words / most) * 40)))
}
`

const README_MD = `# wordcount

Counts the lines, words and bytes of text files, like \`wc\`.

\`\`\`sh
cargo run -- notes.txt todo.txt
\`\`\`

The \`web\` folder has a small page that shows the counts.
`

/** A longer README: the document of the Markdown preview scene. */
const README_FULL_MD = `# wordcount

Counts the **lines**, **words** and **bytes** of text files, like \`wc\`.

## Usage

\`\`\`rust
let counts = count_text("one two\\nthree\\n");
assert_eq!(counts.words, 3);
\`\`\`

| Column | Counts | Example |
| --- | --- | ---: |
| 1 | lines | 2 |
| 2 | words | 3 |
| 3 | bytes | 14 |

## Roadmap

- [x] Lines, words and bytes
- [x] A total for many files
- [ ] Characters (\`--chars\`)

> The \`web\` folder has a small page that shows the counts.
> See [report.ts](web/report.ts).
`

const SAMPLE: Record<string, string> = {
  "Cargo.toml": `[package]\nname = "wordcount"\nversion = "0.1.0"\nedition = "2024"\n\n[dependencies]\n`,
  "src/main.rs": MAIN_RS,
  "src/count.rs": COUNT_RS,
  "web/main.ts": MAIN_TS,
  "web/report.ts": REPORT_TS,
  "package.json": `{\n  "name": "wordcount-web",\n  "private": true,\n  "type": "module"\n}\n`,
  "README.md": README_MD,
  ".gitignore": "/target\nnode_modules/\n",
  ".vscode/tasks.json": `{\n  "version": "2.0.0",\n  "tasks": [\n    { "label": "cargo build", "type": "shell", "command": "cargo build", "group": { "kind": "build", "isDefault": true }, "problemMatcher": ["$rustc"] }\n  ]\n}\n`,
  ".vscode/launch.json": `{\n  "version": "0.2.0",\n  "configurations": [\n    { "name": "Debug wordcount", "type": "lldb", "request": "launch", "program": "\${workspaceFolder}/target/debug/wordcount", "args": ["README.md"] }\n  ]\n}\n`,
}

/** The commits of the sample history, each with the files it adds. */
const HISTORY: [string, string[]][] = [
  ["Count lines, words and bytes", ["Cargo.toml", "src/main.rs", "src/count.rs", ".gitignore"]],
  ["Add the web report", ["web/main.ts", "web/report.ts", "package.json"]],
  ["Write the README and the VS Code tasks", ["README.md", ".vscode/tasks.json", ".vscode/launch.json"]],
]

/** Runs git with a neutral author and fixed dates, so the commit ids are the same on every run. */
function git(dir: string, ...args: string[]): void {
  const date = "2026-01-15T10:00:00Z"
  const r = Bun.spawnSync(["git", ...args], {
    cwd: dir,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Sample Dev",
      GIT_AUTHOR_EMAIL: "dev@example.com",
      GIT_COMMITTER_NAME: "Sample Dev",
      GIT_COMMITTER_EMAIL: "dev@example.com",
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
    },
  })
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`)
}

function write(root: string, name: string, text: string): void {
  mkdirSync(dirname(join(root, name)), { recursive: true })
  writeFileSync(join(root, name), text)
}

/** A new copy of the sample project, a git repository with its history. */
function sampleProject(): string {
  const root = join(tempDir("vstui-shots-"), PROJECT)
  for (const [name, text] of Object.entries(SAMPLE)) write(root, name, text)
  git(root, "init", "-q", "-b", "main")
  git(root, "config", "commit.gpgsign", "false")
  for (const [message, files] of HISTORY) {
    git(root, "add", ...files)
    git(root, "commit", "-q", "-m", message)
  }
  return root
}

// A window on a test terminal ----------------------------------------------

type Window = { t: TestRendererSetup; wb: Workbench; server: ServerProcess; root: string }

/** Starts the server and the workbench on `root` with these user settings, and opens `open`. */
async function startWindow(root: string, settings: Record<string, unknown>, open?: string): Promise<Window> {
  const config = tempDir("vstui-shots-config-")
  writeFileSync(join(config, "settings.json"), JSON.stringify(settings, null, 2))
  writeFileSync(join(config, "trusted-folders.json"), JSON.stringify({ folders: [realpathSync(root)] }))
  const server = spawnServer(SERVER, root, join(tempDir("vstui-shots-log-"), "server.log"), { VSTUI_CONFIG_DIR: config })
  const { root: served } = await server.client.call("initialize", {})
  const t = await createTestRenderer({ ...SIZE, exitOnCtrlC: false, kittyKeyboard: true })
  const wb = new Workbench(t.renderer, server.client, served, {
    onQuit: () => {},
    clipboard: { write: () => {} },
    extensions: false,
  })
  await wb.start(open ? join(served, open) : undefined)
  // A terminal with Kitty graphics, as the E2E tests make one after the
  // first frame: the activity bar shows its icon images, not glyphs.
  await t.renderOnce()
  setRendererCapabilities(t.renderer, { kitty_graphics: true })
  await until(t, (f) => !f.includes(iconSet("nerd").glyph.explorer), "the activity bar icon images")
  return { t, wb, server, root: served }
}

async function closeWindow(w: Window): Promise<void> {
  w.wb.destroy()
  await w.wb.dispose()
  await w.t.dispose()
  await w.server.stop()
}

/** Renders until the screen matches, or fails after 15 s. */
async function until(t: TestRendererSetup, pred: (frame: string) => boolean, what: string): Promise<string> {
  const deadline = Date.now() + 15_000
  let frame = ""
  while (Date.now() < deadline) {
    await t.renderOnce()
    frame = t.captureCharFrame()
    if (pred(frame)) return frame
    await Bun.sleep(10)
  }
  throw new Error(`the screen never showed ${what}:\n${frame}`)
}

const shows = (t: TestRendererSetup, text: string) => until(t, (f) => f.includes(text), JSON.stringify(text))

/** Waits until the screen stops changing: the same frame for a while. */
async function settle(t: TestRendererSetup): Promise<void> {
  let last = ""
  let same = 0
  const deadline = Date.now() + 15_000
  while (same < 8 && Date.now() < deadline) {
    await Bun.sleep(40)
    await t.renderOnce()
    const now = JSON.stringify(t.captureSpans())
    same = now === last ? same + 1 : 0
    last = now
  }
}

/** Opens a file with Go to File (Ctrl+P). */
async function quickOpen({ t, wb }: Window, name: string, shown: string): Promise<void> {
  const picker = wb["picker"]
  t.mockInput.pressKey("p", { ctrl: true })
  await until(t, () => picker.open, "Go to File")
  await t.mockInput.typeText(name)
  await until(t, () => picker.input.text === name && picker.items[0]?.label === name, name)
  await t.renderOnce()
  t.mockInput.pressEnter()
  await shows(t, shown)
}

/** Expands the explorer folders named, then gives the keys back to the editor. */
async function expandFolders(t: TestRendererSetup, folders: string[]): Promise<void> {
  t.mockInput.pressKey("e", { ctrl: true, shift: true })
  await shows(t, "EXPLORER")
  for (const folder of folders) {
    // The rows under the workspace name, as the explorer lists them.
    const rows = (await until(t, (f) => f.includes(`▸ ${folder}`), `the ${folder} folder`)).split("\n")
    const target = rows.slice(2).findIndex((r) => r.includes(`▸ ${folder}`))
    // Move from the top of the tree to the folder.
    for (let i = 0; i < 40; i++) t.mockInput.pressArrow("up")
    for (let i = 0; i < target; i++) t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await shows(t, `▾ ${folder}`)
  }
  t.mockInput.pressKey("1", { ctrl: true })
  await t.renderOnce()
}

// Scenes ---------------------------------------------------------------

type Scene = {
  name: string
  /** The theme of the window frame. */
  dark: boolean
  /** The user settings.json. */
  settings?: Record<string, unknown>
  /** Omit the file to open the folder in chat. */
  open?: string
  /** Changes made to the project before the window opens. */
  prepare?: (root: string) => void
  /** Drives the window to the screen to take. */
  drive: (w: Window) => Promise<void>
}

const SCENES: Scene[] = [
  {
    name: "workspace",
    dark: true,
    prepare: (root) => write(root, "src/count.rs", COUNT_RS_CHANGED),
    drive: async ({ t }) => {
      await shows(t, "Usage")
    },
  },
  {
    name: "editor",
    dark: true,
    open: "src/count.rs",
    drive: async (window) => {
      const { t } = window
      await shows(t, "pub struct Counts")
      await quickOpen(window, "main.rs", "fn main() -> ExitCode")
      await expandFolders(t, ["web", "src"])
      // The cursor on the loop's first line.
      for (let i = 0; i < 20; i++) t.mockInput.pressArrow("down")
      for (let i = 0; i < 8; i++) t.mockInput.pressArrow("right")
      await shows(t, "Ln 21, Col 9")
    },
  },
  {
    name: "command-palette",
    dark: true,
    open: "src/main.rs",
    drive: async ({ t, wb }) => {
      await shows(t, "fn main() -> ExitCode")
      t.mockInput.pressKey("p", { ctrl: true, shift: true })
      // Graphic picker rows replace the characters in captureCharFrame().
      const picker = wb["picker"]
      await until(t, () => picker.open && picker.mode === "commands", "the command palette")
      await t.mockInput.typeText("toggle")
      await until(t, () => picker.input.text === ">toggle" && picker.items.length > 0, "filtered commands")
    },
  },
  {
    name: "search",
    dark: true,
    // A wider sidebar shows more of each matching line.
    settings: { "workbench.sideBar.width": 40 },
    open: "src/count.rs",
    drive: async ({ t }) => {
      await shows(t, "pub struct Counts")
      t.mockInput.pressKey("f", { ctrl: true, shift: true })
      await shows(t, "SEARCH")
      await t.mockInput.typeText("counts")
      await until(t, (f) => /\d+ results in \d+ files/.test(f), "the results")
    },
  },
  {
    name: "source-control",
    dark: true,
    open: "src/count.rs",
    prepare: (root) => {
      write(root, "src/count.rs", COUNT_RS_CHANGED)
      write(root, "README.md", README_MD.replace("lines, words and bytes", "lines, words, characters and bytes"))
      write(root, "web/chart.ts", CHART_TS)
      git(root, "add", "README.md")
    },
    drive: async ({ t }) => {
      await shows(t, "pub chars: usize")
      t.mockInput.pressKey("g", { ctrl: true, shift: true })
      await shows(t, "SOURCE CONTROL")
      await until(t, (f) => f.includes("Staged Changes") && f.includes("chart.ts") && f.includes("count.rs"), "the changes")
      await t.mockInput.typeText("Count characters too")
      await shows(t, "Count characters too")
    },
  },
  {
    name: "terminal",
    dark: true,
    // /bin/sh with a plain prompt and no startup file; HOME is the temp one.
    settings: {
      "terminal.integrated.shell": "/bin/sh",
      "terminal.integrated.env": { PS1: "$ ", ENV: null, BASH_SILENCE_DEPRECATION_WARNING: "1", GIT_PAGER: "cat" },
    },
    open: "src/main.rs",
    drive: async ({ t }) => {
      await shows(t, "fn main() -> ExitCode")
      t.mockInput.pressKey("`", { ctrl: true })
      await shows(t, "TERMINAL")
      await until(t, (f) => /^\s*\$\s*$/m.test(f.split("\n").map((r) => r.slice(34)).join("\n")), "the prompt")
      await t.mockInput.typeText("git log --oneline")
      t.mockInput.pressEnter()
      await shows(t, "Count lines, words and bytes")
      await t.mockInput.typeText("ls")
      t.mockInput.pressEnter()
      await shows(t, "package.json")
    },
  },
  {
    name: "markdown-preview",
    dark: true,
    open: "README.md",
    prepare: (root) => {
      write(root, "README.md", README_FULL_MD)
      git(root, "commit", "-q", "-am", "Write the usage and the roadmap")
    },
    drive: async ({ t }) => {
      await shows(t, "## Roadmap")
      // More room for the two columns: the sidebar hides.
      t.mockInput.pressKey("b", { ctrl: true })
      await until(t, (f) => !f.includes("EXPLORER"), "the sidebar hidden")
      t.mockInput.pressKey("k", { ctrl: true })
      t.mockInput.pressKey("v")
      await shows(t, "Preview README.md")
      await until(t, (f) => f.includes("Roadmap") && f.includes("[x] Lines, words and bytes") && f.includes("│ lines"), "the preview")
    },
  },
  {
    name: "settings-light",
    dark: false,
    settings: { "workbench.colorTheme": "Light Modern" },
    open: "web/report.ts",
    drive: async ({ t }) => {
      await shows(t, "export function formatBytes")
      t.mockInput.pressKey(",", { ctrl: true })
      await shows(t, "SETTINGS")
      await shows(t, "Search settings")
      await t.mockInput.typeText("editor")
      await until(t, (f) => !f.includes("Agents"), "the editor settings")
    },
  },
]

async function main(): Promise<void> {
  // Never the real home folder: no ~/.config/vstui, ~/.vstui, ~/.ssh or
  // ~/.gitconfig. Servers and shells inherit this environment.
  process.env.HOME = tempDir("vstui-shots-home-")
  process.env.VSTUI_EXTENSIONS_DIR = tempDir("vstui-shots-extensions-")
  // Language servers on this machine would make the screens differ.
  process.env.VSTUI_NO_DEFAULT_LANGUAGE_SERVERS = "1"
  process.env.GIT_CONFIG_NOSYSTEM = "1"
  delete process.env.XDG_CONFIG_HOME

  const only = process.argv.slice(2)
  mkdirSync(OUT, { recursive: true })
  for (const scene of SCENES) {
    if (only.length && !only.includes(scene.name)) continue
    console.log(`${scene.name}…`)
    const root = sampleProject()
    scene.prepare?.(root)
    const w = await startWindow(root, scene.settings ?? {}, scene.open)
    try {
      await scene.drive(w)
      await settle(w.t)
      const svg = frameSvg(w.t, { title: `${PROJECT} - vstui`, dark: scene.dark, cursor: theme.cursor })
      writeFileSync(join(OUT, `${scene.name}.svg`), svg)
      console.log(`  docs/images/${scene.name}.svg (${Math.round(svg.length / 1024)} KB)`)
    } finally {
      await closeWindow(w)
    }
  }
}

try {
  await main()
} finally {
  removeTempDirs()
}
