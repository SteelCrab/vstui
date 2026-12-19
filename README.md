# vstui

Chat with coding agents, review Git changes and edit files in your terminal.

**English** · [한국어](docs/readme/README.ko.md) · [日本語](docs/readme/README.ja.md) · [简体中文](docs/readme/README.zh-CN.md) · [繁體中文](docs/readme/README.zh-TW.md) · [Deutsch](docs/readme/README.de.md) · [Français](docs/readme/README.fr.md) · [Español](docs/readme/README.es.md) · [Italiano](docs/readme/README.it.md) · [Português (Brasil)](docs/readme/README.pt-BR.md) · [Русский](docs/readme/README.ru.md) · [Türkçe](docs/readme/README.tr.md) · [Polski](docs/readme/README.pl.md) · [Čeština](docs/readme/README.cs.md) · [Magyar](docs/readme/README.hu.md)

![vstui · Chat · Git](docs/images/workspace.svg)

## Features

- **Workbench**: explorer, editor tabs, Go to File (Ctrl+P), the Command Palette (Ctrl+Shift+P, F1) and a status bar. The mouse works too.
- **Editing**: multiple cursors, undo and redo, find and replace in a file (case, whole word, regular expressions), search and replace across files.
- **Folding, Outline and breadcrumbs**: fold blocks of code (ranges from the language server, else indentation and `#region` markers), the file's symbols in the Outline section of the Explorer, and the breadcrumbs bar above the editor.
- **Syntax highlighting** with tree-sitter for Rust, TypeScript, JavaScript and JSON.
- **Language features** from language servers (LSP): hover, completion, go to definition, references, rename, formatting, symbols and problems. vstui starts rust-analyzer, typescript-language-server, pyright, gopls, clangd and vscode-json-language-server when they are on your PATH. You can add others.
- **Source Control** with git: changes, stage, unstage, discard, commit, the branch in the status bar and change marks in the editor gutter.
- **Integrated terminal** in the panel, with several terminals.
- **Run and Debug** with debug adapters (DAP) and `launch.json`: breakpoints, stepping, call stack, variables, watch and the debug console. Defaults: lldb-dap, debugpy and dlv.
- **Tasks** from `tasks.json` (Run Task, Run Build Task) with problem matchers such as `$tsc` and `$rustc`.
- **Snippets** in VS Code's format, for the user and for the workspace.
- **Settings** in a settings view and in `settings.json`, for the user and the workspace (`.vscode/settings.json` too).
- **Keyboard shortcuts** in `keybindings.json` with `when` clauses, and a Keyboard Shortcuts editor.
- **Color themes**: Dark Modern, Light Modern, Dark+, Light+, Dark (Visual Studio), Light (Visual Studio), Dark High Contrast, and themes from extensions.
- **Extensions** from Open VSX or a VSIX file. vstui runs VS Code extensions with a subset of the `vscode` API (commands, settings, status bar items, output channels and language providers). Webviews, tree views and custom editors are not supported.
- **Remote-SSH**: open a folder on another machine. vstui installs its server there.
- **Workspace Trust**: nothing from a folder runs before you trust it. Language servers wait, and tasks and debug sessions ask first.
- **Agents view**: chat with a coding agent that runs as a command-line program (setting `agents.provider`).
- **Markdown preview** (Ctrl+Shift+V, Ctrl+K V), with `markdown.*` settings.
- **Display languages**: the UI in the 14 languages of VS Code's language packs besides English (Configure Display Language, `--locale`).

## Requirements

- macOS or Linux.
- [Bun](https://bun.sh) (CI tests with Bun 1.4.5).
- [Rust](https://www.rust-lang.org/tools/install), stable toolchain (the crates use edition 2024).
- git, for Source Control.
- ssh, for Remote-SSH.
- A terminal with true color. Recommended:
  - The **Kitty keyboard protocol** (Ghostty, Kitty, WezTerm, foot, …). Keys such as Ctrl+Shift+P, Ctrl+, and Ctrl+\` need it. Without it, press F1: the Command Palette runs every command.
  - **Kitty graphics or Sixel** for large icons and Markdown images. Chat uses multi-row symbols in text-only terminals.
  - A **Nerd Font**, for the icons in the status bar. Without one, set `VSTUI_ICONS=unicode`.
- Optional: language servers and debug adapters on your PATH.

## Installation

Build from source:

```sh
git clone https://github.com/SteelCrab/vstui.git
cd vstui
bun install
cargo build --release -p vstui-server
```

To get a `vstui` command, link the UI package:

```sh
cd packages/ui
bun link
```

This puts `vstui` in Bun's global bin folder (`~/.bun/bin` by default; `bun pm bin -g` prints it). That folder must be on your PATH. To remove the command, run `bun unlink` in `packages/ui`.

## Running

```sh
vstui                    # the current folder
vstui ~/projects/app     # a folder
vstui src/main.rs        # a file and its folder
vstui --locale ja        # the UI in Japanese for this run
vstui --diff old.rs new.rs
vstui --help
```

Without `bun link`, run the entry file from the repository folder:

```sh
bun packages/ui/src/main.ts [folder | file]
```

A file that does not exist yet is created when you save it.

The UI starts the server `vstui-server`. It looks for it in this order: `$VSTUI_SERVER`, `target/debug/vstui-server`, `target/release/vstui-server` (in the repository). When both builds exist, the debug build is used.

### A folder on another machine (Remote-SSH)

```sh
vstui --remote ssh-remote+devbox ~/projects/app
vstui --remote ssh-remote+dev@192.0.2.10 /srv/app
vstui --folder-uri vscode-remote://ssh-remote+devbox/home/dev/app
```

- The host is what `ssh` takes: `user@host` or a `Host` of your SSH config.
- ssh must log in without a password prompt (a key or an SSH agent).
- Without a remote folder, the remote home folder opens.
- vstui copies its `vstui-server` to `~/.vstui/bin/vstui-server` on the host when it is missing or has another version. This works when the host has the same OS and CPU type as your machine. Otherwise, put a matching build at that path (setting `remote.SSH.serverPath`).
- In the app, use **Remote-SSH: Connect to Host...** in the Command Palette, or click the remote icon at the left of the status bar.

## Usage

Opening a folder puts the cursor in chat. Pass a file path to open the editor or use `--diff` to compare files directly.

- **Chat** with Claude Code, Codex or a custom command. Install the CLI you want to use and click the agent name to select it. Enter sends a message and Esc stops the agent. Set the default with `agents.provider`.
- **Navigate** with Tab in chat, then the arrow keys and Enter. The left sidebar stays visible in chat, Git and the change viewer. Click an icon or hover to see its name.
- **Review Git changes** with Enter on a file. N and P move between changes and Esc takes you back. In the file list, Space toggles staging and Tab focuses the commit message.

Each local project has its own chat tabs and drafts. Click **+** in the header and choose **New Chat** or **Terminal**. The terminal opens in the workspace. Use `>_` to switch between the shell and your draft. The close button hides the terminal without ending its shell. Type `exit` in the shell to end it. Ctrl+N and the sidebar's new chat button still start a chat directly. Ctrl+PageUp and Ctrl+PageDown switch chat tabs. Ctrl+W asks before closing a chat with messages or a draft. Only one agent can run at a time.

Use the split button next to **+**, or choose **Tab > Tabs > Split Chat**, to put a second chat above, below, left or right of the focused chat. Click a pane to type there. Choose a direction again to move the other chat, or **Single View** to collapse the split. `Ctrl+\` toggles automatic splitting. If space runs out, the panes change orientation or only the focused chat is shown. Widen or enlarge the window to restore the split.

Click the **project name** or choose **Projects** in the Tab menu. The small panel icon next to the name or Ctrl+B toggles the detailed sidebar. It lists recent projects and open conversations. The icon rail stays visible. Choose the current folder to rename it or set its icon. Choose **Open Folder** to add a local project. The list and icons live in `projects.json` beside your settings. Up to 32 chats per project stay in memory until you quit. Returning to a folder restores its transcripts and drafts and starts a fresh CLI session.

### Accounts and usage

Choose **Provider Accounts** from Tab or click **Usage** at the bottom right. Clicking a percentage shows its provider's used and remaining quota and reset times when available. Esc closes this view. The branch at the bottom left opens Git. Search by provider or account name. For Codex or Claude, select **Add Account**, enter a label and use **Sign In** in the integrated terminal. After login, choose **Use for New Chats**. You can switch back to the system default. Existing chats keep their account. Removing a profile from the list keeps its CLI files on disk.

vstui stores account labels and selected IDs in `accounts.json`. The CLIs manage authentication in `accounts/<id>` via `CODEX_HOME` or `CLAUDE_CONFIG_DIR`. Keep those directories private. The refresh button requests the active Codex profile's rate limits. For Antigravity, select the provider in the accounts list and choose Sign In or Refresh to use the system `agy` CLI. Other providers can supply usage in `usage.json` beside your settings. This example shows two formats.

```json
{"providers":[
  {"name":"Claude","window":"weekly","usedPercent":42},
  {"name":"GitHub Copilot","window":"Chat","used":3,"limit":100}
]}
```

Use `accountId` for a named profile and `resetsAt` for the reset time in Unix seconds. An expired or unknown value displays as a dash. The footer shows the first window per provider. Click through to see the others.

### Computer Use

On a local Mac with Orca installed and Accessibility permission enabled, select **Computer Use** from Tab. Choose an open browser or app, its window and a control. Review each click or text change before confirming. **Attach to Chat** previews a short list of control labels for your draft. Review it before sending and avoid entering secrets.

### Customize Chat

In chat or Git, click the sidebar gear, press Ctrl+, or choose **Tab > Settings**. Click an item or use the arrow keys and Enter. Esc and clicks outside the popup dismiss it. **Open Settings** opens the full settings editor.

Terminals with Kitty graphics or Sixel can display a large welcome title, rounded buttons and a graphical settings popup. Other terminals use text controls. Set `showQuickActions` to `false` in the theme's `appearance` or in `workbench.chatAppearance` to hide the welcome shortcuts.

Choose **Customize Chat** in Settings. Click a value to preview it, or use Up and Down to choose a row and Left and Right to change it. Enter saves, Esc cancels and Default previews the original layout. Sidebar icons start at four columns by two rows. The last row switches between A (line), B (solid), C (duo), D (puppy), E (cat, the default) and F (folded ear).

**Theme Presets** previews each style in light and dark. Enter saves a personal JSON theme. **Color Theme** lists the two base themes and your saved themes. **Theme JSON** opens a theme for editing. See [theme settings](docs/themes/README.md) and [a sample theme](docs/themes/daylight.json).

**Create Icon with Agent** asks your selected CLI to draw a single icon. Pick the control and describe the artwork. Review the 16 by 16 pixel preview, then choose Apply to save a new theme or Esc to cancel. The CLI runs with its configured permissions.

vstui saves these options under `workbench.chatAppearance` in your user settings. The example below uses four rows per icon, a centered group of icons, a custom mint accent and a wider chat. Short terminals reduce the icons to fit.

```json
{
  "workbench.chatAppearance": {
    "iconStyle": "duo",
    "iconSize": 4,
    "toolbar": "center",
    "accent": "#69d7ad",
    "chatWidth": 104
  }
}
```

Use `line`, `solid`, `duo`, `puppy`, `cat` or `folded` for the icons, 2 to 4 rows for the size and `top`, `center` or `bottom` for the position. Chat width ranges from 40 to 160 columns. The accent can be `coral`, `blue`, `green`, `violet`, `gold` or a six-digit hex color. High contrast themes keep their own accent.

### Keyboard shortcuts

Press Ctrl+Shift+P in the editor to open the Command Palette. It shows commands available in the current view, with recently used commands first. Clear Command History empties this list.

| Task | Keys | Command in the palette |
| --- | --- | --- |
| Chat | Ctrl+L | Agents: Workspace |
| Agents | Ctrl+U | Agents: Provider |
| New Chat | Ctrl+N | Agents: New Chat |
| Chats | Ctrl+R | Agents: Chats |
| Changes | Ctrl+G | Git: Changes |
| Open a file by name | Ctrl+P | Go to File |
| Run any command | Ctrl+Shift+P, F1 | Show All Commands |
| Save | Ctrl+S | File: Save |
| Close the editor | Ctrl+W | View: Close Editor |
| Next or previous editor | Ctrl+PageDown, Ctrl+PageUp | View: Next Editor, View: Previous Editor |
| Find, replace in the file | Ctrl+F, Ctrl+H | Find, Replace |
| Search in all files | Ctrl+Shift+F | Search: Find in Files |
| Explorer | Ctrl+Shift+E | View: Show Explorer |
| Source Control | Ctrl+Shift+G | View: Show Source Control |
| Show or hide the sidebar | Ctrl+B | View: Toggle Sidebar |
| Move between the sidebar and the editor | Ctrl+E | View: Focus into Primary Side Bar |
| Terminal | Ctrl+\` | View: Toggle Terminal |
| New terminal | Ctrl+Shift+\` | Terminal: Create New Terminal |
| Problems | Ctrl+Shift+M | View: Toggle Problems |
| Go to definition, references | F12, Shift+F12 | Go to Definition, Go to References |
| Rename a symbol | F2 | Rename Symbol |
| Show completions | Ctrl+Space | Trigger Suggest |
| Format the file | Shift+Alt+F | Format Document |
| Quick Fix | Ctrl+. | Quick Fix... |
| Auto Fix | Shift+Alt+. | Auto Fix... |
| Refactor | Ctrl+Shift+R | Refactor... |
| Source Action |  | Source Action... |
| Organize Imports | Shift+Alt+O | Organize Imports |
| Fix All |  | Fix All |
| Trigger Parameter Hints | Ctrl+Shift+Space | Trigger Parameter Hints |
| Go to Next Symbol Highlight | F7 | Go to Next Symbol Highlight |
| Go to Previous Symbol Highlight | Shift+F7 | Go to Previous Symbol Highlight |
| Go to Symbol in Workspace | Ctrl+T | Go to Symbol in Workspace... |
| Expand Selection | Shift+Alt+Right | Expand Selection |
| Shrink Selection | Shift+Alt+Left | Shrink Selection |
| Format Selection | Ctrl+K Ctrl+F | Format Selection |
| Compare Active File With... |  | File: Compare Active File With... |
| Compare Active File with Saved | Ctrl+K D | File: Compare Active File with Saved |
| Select for Compare |  | File: Select for Compare |
| Compare with Selected |  | File: Compare with Selected |
| Go to Next Change | N | Go to Next Change |
| Go to Previous Change | P | Go to Previous Change |
| Toggle Inline View | Tab | Diff Editor: Toggle Inline View |
| Open File | Enter | Git: Open File |
| Add a cursor above or below | Ctrl+Alt+Up, Ctrl+Alt+Down | Edit: Add Cursor Above, Edit: Add Cursor Below |
| Fold, unfold a block | Ctrl+Shift+[, Ctrl+Shift+] | Fold, Unfold |
| Fold all, unfold all | Ctrl+K Ctrl+0, Ctrl+K Ctrl+J | Fold All, Unfold All |
| Go to a file or symbol in the breadcrumbs | Ctrl+Shift+. | Focus and Select Breadcrumbs |
| Start debugging, continue | F5 | Debug: Start Debugging, Debug: Continue |
| Toggle a breakpoint | F9 | Debug: Toggle Breakpoint |
| Step over, into, out | F10, F11, Shift+F11 | Debug: Step Over, Debug: Step Into, Debug: Step Out |
| Stop debugging | Shift+F5 | Debug: Stop |
| Run the build task, any task | Ctrl+Shift+B | Tasks: Run Build Task, Tasks: Run Task |
| Settings | Ctrl+, | Preferences: Open Settings |
| Keyboard shortcuts | Ctrl+K Ctrl+S | Preferences: Open Keyboard Shortcuts |
| Color theme | Ctrl+K Ctrl+T | Preferences: Color Theme |
| Markdown preview, preview to the side | Ctrl+Shift+V, Ctrl+K V | Markdown: Open Preview, Markdown: Open Preview to the Side |
| Display language | | Configure Display Language |
| Extensions | Ctrl+Shift+X | View: Show Extensions |
| Agents | Ctrl+Alt+I | Agents: Open Chat |
| Quit | Ctrl+Q | Quit |

In Go to File, type `>` for commands and `@` for the symbols of the file.

In Go to File, type `#` to search for symbols across the workspace. Click the light bulb beside a line to open Quick Fix. Edits to other files open in unsaved tabs. File creation, renaming and deletion take effect on disk immediately.

`editor.codeActionsOnSave` runs before formatting and saving. The editor waits up to two seconds for action lists and finishes any edit already started. Both `"explicit"` and `"always"` run on each manual save. Use `"never"` to skip a kind.

In Source Control, open a file under Changes to compare the index with the working tree, or under Staged Changes to compare HEAD with the index. Open files include unsaved edits on the working side. Comparisons are read-only. Press Enter to edit the file at the selected line. Each side supports up to 2 MiB and 100,000 lines of UTF-8 text. `∅` marks a missing final newline.

## Configuration

vstui reads VS Code's file formats (JSON with comments).

| File | Where |
| --- | --- |
| User settings | `~/.config/vstui/settings.json` |
| Keyboard shortcuts | `~/.config/vstui/keybindings.json` |
| User snippets | `~/.config/vstui/snippets/<language>.json`, `~/.config/vstui/snippets/*.code-snippets` |
| Trusted folders | `~/.config/vstui/trusted-folders.json` |
| Display language | `~/.config/vstui/argv.json` (`"locale": "ko"`) |
| Command history | `~/.config/vstui/command-history.json` |
| Workspace settings | `.vscode/settings.json`, `.vstui/settings.json` (this one wins when both exist) |
| Tasks | `.vscode/tasks.json`, `.vstui/tasks.json` |
| Launch configurations | `.vscode/launch.json`, `.vstui/launch.json` |
| Workspace snippets | `.vscode/*.code-snippets` |
| Extensions | `~/.vstui/extensions/` |

The user folder is `$VSTUI_CONFIG_DIR`, else `$XDG_CONFIG_HOME/vstui`, else `~/.config/vstui`.

An example `settings.json`:

```jsonc
{
  "editor.tabSize": 2,
  "diffEditor.renderSideBySide": true,
  "diffEditor.useInlineViewWhenSpaceIsLimited": true,
  "diffEditor.ignoreTrimWhitespace": true,
  "git.openDiffOnClick": true,
  "editor.codeActionsOnSave": { "source.organizeImports": "explicit" },
  "editor.formatOnType": false,
  "editor.formatOnPaste": false,
  "editor.lightbulb.enabled": "onCode",
  "editor.parameterHints.enabled": true,
  "editor.parameterHints.cycle": true,
  "editor.occurrencesHighlight": "singleFile",
  "files.trimTrailingWhitespace": true,
  "workbench.colorTheme": "Light Modern",
  "terminal.integrated.shell": "/bin/zsh",
  // Use another server for Python.
  "vstui.languageServers": {
    "python": { "command": ["pylsp"] }
  }
}
```

Settings that choose a program to run (language servers, debug adapters, the terminal shell, ssh, agents) or change a safety setting work only in the user settings. A cloned repository cannot set them.

Environment variables:

| Variable | Use |
| --- | --- |
| `VSTUI_SERVER` | The path of the `vstui-server` binary. |
| `VSTUI_ICONS` | `nerd`: one-cell Nerd Font icons. `unicode`: plain symbols. By default the activity bar shows icon images where the terminal can draw them. |
| `VSTUI_CONFIG_DIR` | The folder of the user `settings.json` (default `~/.config/vstui`). |
| `VSTUI_EXTENSIONS_DIR` | The folder of the installed extensions (default `~/.vstui/extensions`). |

## Screenshots

![vstui with the explorer, a Rust file in the editor and the status bar](docs/images/editor.svg)

The Command Palette (Ctrl+Shift+P):

![The Command Palette with the commands that match "toggle" and their keys](docs/images/command-palette.svg)

Search across files (Ctrl+Shift+F):

![The search view with the matches of "counts" in five files](docs/images/search.svg)

Source Control (Ctrl+Shift+G), with change marks in the gutter:

![The Source Control view with a staged file, two changes and a commit message](docs/images/source-control.svg)

The integrated terminal (Ctrl+\`):

![A terminal under the editor that shows git log and ls](docs/images/terminal.svg)

The Markdown preview to the side (Ctrl+K V):

![A README in the editor and its preview to the side, with a code block, a table and a task list](docs/images/markdown-preview.svg)

Settings with the Light Modern theme (Ctrl+,):

![The settings view filtered to editor settings, with the Light Modern theme](docs/images/settings-light.svg)

## Development

```sh
bun run dev              # builds the debug server, then opens the repository folder in vstui
bun run dev ~/project    # the same, with another folder
```

The checks that CI runs:

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo build -p vstui-server
cargo test --workspace
bun run typecheck
bun test --timeout 30000 packages/ui
```

The UI tests start the debug server, so build it first. `bun run test` runs the build and both test suites.

To make the screenshots in `docs/images` again from the real app, run `bun run screenshots`. It uses a sample project in a temp folder and never reads your own settings.

Project layout:

- `crates/core`: text buffer, documents, undo, syntax highlighting, search and diff.
- `crates/protocol`: the JSON-RPC types of the server and the UI.
- `crates/server`: the `vstui-server` binary (files, git, settings, language servers, terminals, debug adapters, tasks).
- `packages/ui`: the terminal UI (Bun and [OpenTUI](https://github.com/anomalyco/opentui)).
- `packages/protocol`: the TypeScript types made from `crates/protocol`.

## License

MIT. The activity bar icons are [Codicons](packages/ui/assets/icons/README.md) (CC BY 4.0). The built-in color themes come from VS Code ([MIT](packages/ui/themes/LICENSE.txt)).
