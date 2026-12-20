# vstui

Chat with coding agents, review Git changes and edit files in your terminal.

**English** · [한국어](README.ko.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Italiano](README.it.md) · [Português (Brasil)](README.pt-BR.md) · [Русский](README.ru.md) · [Türkçe](README.tr.md) · [Polski](README.pl.md) · [Čeština](README.cs.md) · [Magyar](README.hu.md)

![vstui · Chat · Git](../images/workspace.svg)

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
- A true-color terminal with **Kitty graphics**. On startup vstui checks for a reply to a graphics query. Use `vstui --text` for a text-only terminal.
  - The **Kitty keyboard protocol** enables shortcuts such as Ctrl+Shift+P and `Ctrl+,`. The chat menu also opens with Tab.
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
- With `remote.SSH.installServer` on, each connection checks the [latest stable release](https://github.com/SteelCrab/vstui/releases/latest) for the host's OS, CPU and Linux C library. Your computer verifies the package size and SHA-256, then sends only the server over SSH if the installed copy differs. The host checks the checksum and version before replacing `remote.SSH.serverPath` (default `~/.vstui/bin/vstui-server`).
- If GitHub is unavailable, vstui can use a matching installed server or a local build. For cross-platform Linux installs, you can prepare a trusted executable on **your local machine** at `~/.vstui/servers/linux-arm64/vstui-server` or `~/.vstui/servers/linux-x64/vstui-server`. Use a file you own, with no symbolic links below your home folder. The ELF header and version must match the target CPU and local version.
- To manage the server yourself, turn off `remote.SSH.installServer` and put the executable at `remote.SSH.serverPath` on the host. This skips release checks and uploads.
- In the app, use **Remote-SSH: Connect to Host...** in the Command Palette, or click the remote icon at the left of the status bar.

## Usage

Opening a folder puts the cursor in chat. Pass a file path to open the editor or use `--diff` to compare files directly.

**Getting Started** appears in chat the first time you open a local folder with an empty configuration. Follow the arrows to open a project, choose a model, ask a question and explore `/` commands. Click a step to try it, or start typing to hide the guide. Closing or finishing the guide keeps it closed. To replay it, enter `/welcome` or choose **Getting Started** from the Tab menu in an empty chat input.

- **Chat** with Claude Code, Codex, Antigravity, OpenCode or a custom command. Install the CLI you want to use and click the agent name to select it. Enter sends a message and Esc stops the agent. Set the default with `agents.provider`.
- **Navigate** with Tab in chat, then the arrow keys and Enter. The left sidebar stays visible in chat, Git and the change viewer. Click an icon or hover to see its name.
- **Review Git changes** with Enter on a file. N and P move between changes and Esc takes you back. In the file list, Space toggles staging and Tab focuses the commit message.

Click **+** beside the chat tabs for a separate tab. Choose **… → Add Agent**, pick a provider, then select **Left**, **Right**, **Up** or **Down** to open a new conversation next to the focused pane in the current tab. Press Esc to cancel before opening the pane. Click the tab count to switch between its agents and terminals. In chat, Ctrl+N starts a conversation, Ctrl+PageUp and Ctrl+PageDown switch tabs, and Ctrl+W asks before discarding messages or a draft.

- Enter sends the message. Shift+Enter, Alt+Enter and Ctrl+J insert a line break. Use Ctrl+J if the terminal sends Shift+Enter as Enter.
- If the agent ends a reply with a question and 2–8 numbered options, click an answer or press Enter in an empty input and use the arrows and Enter. With a draft, open **Choose an answer** from the Tab menu. You can also type your own reply. Selecting an option sends just that choice as the next message and preserves your draft and attachments. The usual approval rules still apply.
- **Choosing** marks the chat and its project, even when folded. Its queue waits for your answer. Esc closes the picker. **Dismiss question** clears the question and leaves the queue paused until you resume it. A final single-choice Claude Code question is also supported.
- While an agent is working, press Enter to queue a follow-up. Click the queue above the input or type `/queue` to edit, remove or pause messages. Enter saves an edit in its original position and Esc cancels it. Both restore your other draft.
- Each chat keeps up to 16 queued messages in memory. Ready messages run in submission order after a successful reply, including the final step of an orchestration. Each keeps its model, account and attachments. Stop or failure pauses waiting queues. Choose **Resume Queue** in each chat to continue. Quitting discards pending messages.
- Click the ticks at the right of a chat or type `/history` to jump to a question. Filter by question number or text, then click a result or press Enter. The highlighted tick follows your scroll position. Dates appear only for questions with a recorded time.
- Ctrl+D or **Tab → Delete Current Line** removes the current line from your draft. Ctrl+Shift+K also works in terminals that distinguish it. On macOS, Cmd+Backspace deletes back to the start of the line when the terminal forwards Cmd.
- Drag across a reply to select text and press Ctrl+C to copy it. Hover over a message for **Copy** and **Add to Chat**. Copy keeps the original Markdown when nothing is selected. Add to Chat appends editable text to your draft.
- Click a local file link or a code span such as `src/main.ts:12` to open it. Text files open read-only with line numbers. In a graphics terminal, chat previews static SVG, PNG, JPEG, WebP and the first frame of GIF. Click a thumbnail to enlarge it. Ctrl+P toggles SVG source. The viewer skips binary documents and unsafe SVG content.
- Hover over an image in chat and click **Copy Image**. You can also open the image and press Ctrl+C, or Cmd+C if your terminal forwards it. The clipboard receives a PNG. For animated GIFs, it contains the first frame. On Linux, install `wl-clipboard` for Wayland or `xclip` for X11.
- In a trusted local project, visible Markdown images in agent replies load directly from public HTTPS hosts. The host sees your IP address. Requests omit cookies and credentials and stop at redirects, 8 seconds or 5 MiB (2 MiB for SVG). Restricted Mode, Remote-SSH and failed previews keep a clickable link.
- Click a web link to review the destination, then open it or copy the address. When a tool returns a screenshot through Codex or Claude Code, click its preview to enlarge it. Each chat keeps up to four recent captures in memory, up to 10 MiB combined. The images are omitted from saved history.
- Open the file tree with `/tree` or Ctrl+Shift+E. Use `/search` or Ctrl+Shift+F to search project text. Ctrl+L returns to chat.
- `/plan` toggles planning for the current chat. `/plan fix keyboard navigation` starts with a goal. Codex uses a read-only sandbox and Claude Code uses plan mode with file reading and search. Use `/plan off` and send a new request to implement the plan. Changing modes carries a limited excerpt of the conversation into a separate CLI session for the same account.
- Expand a parent chat in **Projects** to see its latest subagents. Click a worker to inspect its status or a report from VSTUI. The **Subagents** row in the transcript opens previous groups during this session. The top tabs switch conversations. The lower tab bar controls terminals for the selected chat.
- The current theme's mascot marks the beginning of a reply. Hide it with the mascot setting.
- `/parallel inspect parsing | review tests` runs two to four tasks concurrently using the current Codex or Claude Code profile. Each worker starts a separate session with read-only tools. A single goal starts two complementary investigations. You get each report in task order.
- `/orchestrate fix keyboard navigation` runs the investigations and passes their reports to the current chat for verification and action under its normal approval policy. Workers receive the task and workspace access. They do not receive attachments, the active editor or chat history. Each worker and the final step use separate model requests. Esc or `/stop` stops the group. If a worker fails, successful reports stay visible and no final action starts.
- `/clear` starts a fresh session with the same account and model options and keeps the previous chat in **Chats**. `/compact` asks the current agent for a summary, which can incur model usage. On success the next request starts a new session with the summary. The transcript stays visible. Enable **Restored Messages** in **Settings > Context** before compressing a restored chat. `/copy` copies the last reply, `/tools` toggles tool details and `/stop` cancels a running turn.
- **Rename a chat** with `/rename` or the pencil in **Chats** (Ctrl+R). You can also right-click a chat or terminal tab, or its entry in the sidebar. Enter saves a single line of up to 256 characters. Esc or an empty name keeps the current title. The tab and sidebar update together. Local chat titles persist across restarts and stay out of agent prompts.
- **Markdown** opens a file picker. Choose **+ Markdown** to create a document. Ctrl+O opens the outline. Use `Ctrl+\` to edit beside a live preview. **Chat** (Ctrl+L) keeps the conversation open beside the document. Narrow windows stack the views. Graphics terminals can display embedded Markdown and HTML images. Enter opens the editor, Ctrl+P switches between source and preview, and Ctrl+S saves. Esc closes the document and asks about unsaved changes. From chat, Ctrl+P also opens Markdown files in this reader.
- In graphics terminals, chat replies and Markdown previews render fenced `mermaid` blocks locally. Click a flowchart, sequence, class, state or entity relationship diagram to enlarge it. Text mode draws smaller diagrams with box characters. Esc returns to the original view. Unsupported or oversized diagrams stay as code.
- In a trusted local project, type `$` to choose a skill or `@` to reference a project file. Type a few letters and click a match, or use the arrow keys and Enter or Tab. Esc keeps the text literal. For example, select `$review` and `@src/main.ts`, then type your request. Confirm before sending. The selected `SKILL.md` supplies instructions and the file supplies reference text. Delete a marker to detach it. The same text file limits apply to both. Skills are discovered in `.agents/skills`, `.codex/skills` and `.claude/skills` in the project and user home, using the selected account’s skills directory when applicable. SSH and restricted workspaces keep these markers as plain text.
- **Attachments** opens directly above the paperclip. Attach up to four UTF-8 text files per message, 32 KiB each and 64 KiB combined. You can review the names and cancel before sending file contents. Select a local file, paste its path or use **Paste Image** on macOS. Claude Code and Codex accept up to four PNG, JPEG, GIF or WebP files per message, up to 5 MiB each. Check the attachment list before sending. Files are sent to the selected agent, including when it runs on a remote host.

Type `/` in an empty composer to see up to five suggestions directly above it. Keep typing a command or its translated name to filter the list. Use the arrow keys and Enter, or scroll and click. Esc dismisses suggestions and keeps your text, clearing a lone slash. Paths such as `/tmp/file.txt` and unknown commands stay editable.

Click the monitor icon beside Git on the sidebar or Dock, choose **Host** from the Tab menu, or enter `/host` to switch between **Local Machine** and **Remote-SSH**. Choose **Quit** in the menu, type `/quit` or press Ctrl+Q to exit. In a shell, `exit` closes just that terminal.

- Click the model name or enter `/model` to search providers and models. Tab switches providers. Enter a model ID manually if needed. The selected row shows the model's advertised default effort when available. Leave the slider at **Default** to keep the CLI's own settings.
  - For Antigravity and OpenCode, choose **Default** to let the CLI select a model or **Custom · Model ID** to pin one for this chat. Use [`agy models`](https://antigravity.google/docs/cli/reference/) to find an Antigravity model. In OpenCode, run [`/models`](https://opencode.ai/docs/models/) and copy the full `provider/model` ID. VSTUI remembers this choice when you reopen the chat. Effort, speed and approval controls are available for compatible Claude Code and Codex models.
  - The local Codex profile determines which [effort levels](https://learn.chatgpt.com/docs/config-file/config-reference) appear, including Max and Ultra. Use the mode buttons to select Max, Ultra or Persistent. If the current model lacks that mode, select a compatible model from the filtered list. On supported models, **∞** also selects [Persistent mode](https://learn.chatgpt.com/docs/long-running-work). It can run longer and use substantially more tokens.
  - [Claude effort](https://code.claude.com/docs/en/model-config) goes up to Max. The lightning button enables Fast on supported Codex and [Claude models](https://code.claude.com/docs/en/fast-mode). Fast may cost more.
- Use `/agent` or `/model` to switch within the current tab. The transcript and draft stay visible. A line such as **GPT → Opus** marks the change in an ongoing chat. Changing the provider or account starts a fresh session. To share earlier text, review and enable **Restored Messages** in **Settings > Context**.
- The shield or `/approval` changes the current chat's permission mode. **Ask for Approval** confirms each turn and blocks interactive tool prompts. **Approve for Me** uses the provider's own automatic approval mode. **Full Access** asks before each unrestricted turn. The CLI must support the selected options. A change of approval mode starts a new CLI session.
- The **Context** ring and `/context` show context size. The ring shows a percentage when the agent reports both usage and the context limit. If only the context size is known, a token count appears beside the dashed ring. Requests without context measurements leave the percentage unknown. VSTUI does not add up the token costs of tool calls to estimate the context size.
  - In **Settings > Context**, choose whether to include the active file if file sharing is enabled in settings. After reopening a chat, you can preview the last 12 messages, up to 12,000 characters, and include them once in the next request. This option is off by default.
- On a local Mac, use Ctrl+Space in chat or a search field to switch between enabled Korean and English input sources. If the shortcut is intercepted, choose **Switch Korean / English** from the Tab menu.
- On macOS, click the microphone or enter `/voice` to record. Press again to stop, or Esc to cancel. On-device recognition inserts an editable draft and stops after 55 seconds. Install Xcode Command Line Tools and allow microphone and speech recognition access. The speech language follows the UI and must be available on device.

**Each chat tab has its own terminals.** Choose **… → Terminal** to open or hide a shell below the conversation. All agents in this tab share the tab's terminals. Switch tabs by clicking a title or pressing Ctrl+PageUp or Ctrl+PageDown. Each tab remembers its draft, running shells, selected shell and whether the panel is open.

- Click the composer or shell to move keyboard focus. Choose **… → Create New Terminal**, click **+** on the shell strip or press Ctrl+Shift+\` to add another shell. Click a numbered name, scroll over the strip or open **▾** to switch. With shell focus, Ctrl+Tab and Ctrl+Shift+Tab cycle through this tab’s shells.
- The top strip shows chat tabs. Shell tabs stay below the conversation. Click **✎** to rename the active shell or **×** on a shell to close it after confirmation. In narrow windows, **⊗** closes the selected shell. **−** folds the panel to one row. Select a shell or press **▴** to reopen it. Closing the chat asks before stopping its shells. Shell processes end when you leave the project or quit.

Choose **… → Split Chat → Add Pane** for automatic placement within the tab. Drag a tab onto another tab title to reorder it. Drop it at a pane edge to split there or in the middle to swap two visible panes. Choose **Terminal** to put a shell beside a chat. In a running terminal, choosing a direction keeps that shell alive and adds another. Click a pane to focus it. Drag a horizontal or vertical divider to resize adjacent panes. Use **Add Pane**, **Split Ratio** and **Single View** to arrange up to eight panes. Smaller windows temporarily fit fewer panes.

**Settings > Layouts** saves, restores, replaces and removes named arrangements. The last layout reopens automatically for the same local folder or SSH host and folder. It includes tab order, split positions, ratios, selected tab and sidebar state. Restored terminal panes wait for a click or Enter to start a fresh shell.

Click the **project name** or choose **Projects** from the Tab menu. The panel icon or Ctrl+B shows conversations under each project. Turn off **Settings > Group Chats by Project** to show the lists separately. Select a project to rename it, choose from 32 icons and 12 colors, or enter a custom symbol and hex color. These choices live in `projects.json` beside your settings.

Click **+** beside **Projects** or choose **Projects > Open Folder**. Select a child folder to enter it or **..** to go up. Type to filter, paste a path directly, or select **Open this folder**. Esc cancels without switching projects. Switching asks before stopping running terminals.

On a wide screen, the project tree opens automatically unless a saved layout overrides it. Expand a chat to see workers from its different turns. Select a worker to inspect it inside that conversation. Click the parent to return. Local history keeps worker names and statuses. Reopening a project does not restart workers.

Expand a project with its arrow to see tabs in order, including empty chats and terminal panes. The check mark identifies the last active tab of another project. Choose a tab to open it directly, or click **✎** on a project row to add a chat there. With the sidebar focused, Left and Right collapse and expand projects, and **+** opens the folder picker.

Reopen the same folder after a restart to restore each agent's conversation, draft, provider, model, effort and speed. Local chats also remember their account ID. SSH history is stored on your computer, separately for each host and folder. Each agent starts a fresh CLI session. Approval choices, pending requests, tool logs, shell output and image data stay out of history.

Private JSON files in `history/` hold up to 32 conversations per project, with a 1 MiB limit. Treat them as sensitive plain text. Older messages may be shortened to retain the first prompt and most recent replies. Closing a chat removes it from history. The separate `layouts/` files contain no messages.

The **Machines** section at the bottom of the sidebar shows the local machine, the current SSH connection and destinations from your SSH config and recent folders. Click a host to choose its folder, a disconnected host to reconnect, or **Local Machine** to return. Click **Machines** to search all hosts or **+** to enter another host. The list reads local records without probing the network. Toggle **Settings > Show Machines** or set `workbench.chatAppearance.showMachines` to false.

### Accounts and usage

Choose **Provider Accounts** from Tab or click **Usage** at the bottom right. Clicking a percentage shows its provider's used and remaining quota and reset times when available. Esc closes this view. The branch at the bottom left opens Git. Search by provider or account name. For Codex or Claude, select **Add Account**, enter a label and use **Sign In** in the integrated terminal. After login, choose **Use for New Chats**. You can switch back to the system default. Existing chats keep their account. Removing a profile from the list keeps its CLI files on disk.

vstui stores account labels and selected IDs in `accounts.json`. The CLIs manage authentication in `accounts/<id>` via `CODEX_HOME` or `CLAUDE_CONFIG_DIR`. Keep those directories private. Refresh checks the selected Codex and Claude accounts. Claude Code also reports usage during chats. A dash means the CLI did not provide a current percentage.

- **Antigravity** uses the system `agy` CLI. In **Provider Accounts**, select **Antigravity** and **Sign In**. If the browser cannot open automatically, choose **Sign In · --no-browser** and follow the [CLI instructions](https://antigravity.google/docs/install/?tab=cli) in the terminal. VSTUI checks usage after sign-in. Choose **Use for New Chats** to start chatting.
- **OpenCode** uses the system `opencode` CLI. Open it in the project and run [`/connect`](https://opencode.ai/docs/providers/) to connect your provider. In VSTUI, press Ctrl+U and select **OpenCode**. OpenCode can [change files and run commands](https://opencode.ai/docs/permissions/#defaults) by default. VSTUI asks for confirmation before each request.

Set `agents.antigravity.path` or `agents.opencode.path` in user settings to use a specific executable. Use an absolute path for a nonstandard installation. For Remote-SSH, install and sign in to the CLI on the remote host.

Other providers can supply usage in `usage.json` beside your settings. This example shows two formats.

```json
{"providers":[
  {"name":"Claude","window":"weekly","usedPercent":42},
  {"name":"GitHub Copilot","window":"Chat","used":3,"limit":100}
]}
```

Use `accountId` for a named profile and `resetsAt` for the reset time in Unix seconds. An expired or unknown value displays as a dash. The footer shows the first window per provider. Click through to see the others.

### Computer Use

On a local Mac with Orca installed and Accessibility permission enabled, select **Computer Use** from Tab. Choose an open browser or app, its window and a control. Review each click or text change before confirming. **Attach to Chat** previews a short list of control labels for your draft. Review it before sending and avoid entering secrets.

### Updates

New installations enable **Settings > Automatic Updates** by default. The installed app checks GitHub for a new stable release at startup and once a day while running. It skips the startup check if it checked successfully in the last 24 hours. It verifies the download against GitHub’s SHA256 digest before replacing the executable. Your current session stays open. Restart vstui to use the new version.

Select **Settings > Update Now** or run `vstui --update` to update manually. To disable automatic checks, turn off **Automatic Updates** or set `"update.auto": false` in your user `settings.json`. Project settings cannot override this choice. Run updates locally from the installed executable. Running the UI directly with Bun leaves the source tree unchanged.

### Themes, fonts and Dock

Click the sidebar gear, press Ctrl+, or choose **Tab > Settings**. **Advanced Settings** lets you search, change and reset user or project settings in a popup. Esc returns to your work.

In **Font**, select an installed family and a size from 85% to 120% for chat messages, the composer, graphical controls, the palette and settings. The Korean interface and lines containing Hangul use the workspace font by default. Markdown code, selected rows, the character under the cursor and plain text mode use the terminal font. Set `showQuickActions` to `false` to hide welcome shortcuts.

Use **Settings > Dock** to enable the bottom Dock and adjust icon size, spacing and alignment. `/dock` toggles it. The project and chat sidebar remains available with Ctrl+B. Only Cat and Folded keep mascot shapes in the navigation bar. Other themes retain their home artwork.

**Theme Colors** previews 11 palettes while preserving the current theme's layout, icons and font. Gray and Black support light and dark themes. Black uses a pure black background in dark mode. Enter saves a separate theme and Esc cancels.

**Theme Presets** shows icon and color samples for 11 designs, including Game and Liquid Glass, in light and dark. Select a row to preview it. Enter saves an editable theme. **Color Theme** lists installed themes. **Theme JSON** opens the file for editing. See [theme settings](../themes/README.md) and [a sample theme](../themes/daylight.json).

Choose **Game Light** or **Game Dark** to open [ten mini games](../images/mini-games.png). Pick a game with the number keys or mouse. Press `P` to pause, `R` to restart and `Esc` to go back. Press `F2` in chat to reopen the games, or during a game to return directly to chat. The games work in `--text` mode and need at least 56 columns and 19 rows.

**Create Theme with Agent** turns a description into a theme. Review the preview and choose Apply to save, or Esc to cancel.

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

To reorder the sidebar or Dock, set `iconOrder` to an array containing `new`, `chats`, `chat`, `git`, `host` and `menu` once each. Older five-button orders keep the last action pinned and gain Host just before it.

Use `line`, `solid`, `duo`, `puppy`, `cat`, `folded`, `penguin`, `crab` or `monkey` for the icons, 2 to 4 rows for the size and `top`, `center`, `bottom` or `dock` for the position. Chat width ranges from 40 to 160 columns. The accent can be `coral`, `blue`, `green`, `violet`, `gold` or a six-digit hex color. High contrast themes keep their own accent.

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

![vstui with the explorer, a Rust file in the editor and the status bar](../images/editor.svg)

The Command Palette (Ctrl+Shift+P):

![The Command Palette with the commands that match "toggle" and their keys](../images/command-palette.svg)

Search across files (Ctrl+Shift+F):

![The search view with the matches of "counts" in five files](../images/search.svg)

Source Control (Ctrl+Shift+G), with change marks in the gutter:

![The Source Control view with a staged file, two changes and a commit message](../images/source-control.svg)

The integrated terminal (Ctrl+\`):

![A terminal under the editor that shows git log and ls](../images/terminal.svg)

The Markdown preview to the side (Ctrl+K V):

![A README in the editor and its preview to the side, with a code block, a table and a task list](../images/markdown-preview.svg)

Settings with the Light Modern theme (Ctrl+,):

![The settings view filtered to editor settings, with the Light Modern theme](../images/settings-light.svg)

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

MIT. The activity bar icons are [Codicons](../../packages/ui/assets/icons/README.md) (CC BY 4.0). The built-in color themes come from VS Code ([MIT](../../packages/ui/themes/LICENSE.txt)).
