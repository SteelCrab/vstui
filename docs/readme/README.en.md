# vstui

Chat with coding agents, preview files and review Git changes in your terminal.

**English** · [한국어](README.ko.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Italiano](README.it.md) · [Português (Brasil)](README.pt-BR.md) · [Русский](README.ru.md) · [Türkçe](README.tr.md) · [Polski](README.pl.md) · [Čeština](README.cs.md) · [Magyar](README.hu.md)

![vstui · Chat · Git](../images/workspace.svg)

## Features

- **Projects** organize tabs. Each tab can hold several chat panes and terminals.
- **Explorer and Search** open files alongside chat. Source files open in a read-only preview.
- **Markdown** supports writing, editing and live preview.
- **Git** lets you review, stage and commit changes.
- **Settings** in a settings view and in `settings.json`, for the user and the workspace (`.vscode/settings.json` too).
- **Color themes**: Dark Modern, Light Modern, Dark+, Light+, Dark (Visual Studio), Light (Visual Studio), Dark High Contrast, and themes from extensions.
- **Remote-SSH**: open a folder on another machine. vstui installs its server there.
- **Workspace Trust**: nothing from a folder runs before you trust it. Language servers wait, and tasks and debug sessions ask first.
- **Agents view**: chat with a coding agent that runs as a command-line program (setting `agents.provider`).
- **Display languages** · vstui follows the local system language, including over SSH. In **Settings > Configure Display Language**, choose one of 15 languages and restart. Choose **System default** to follow system changes again. The `--locale` flag overrides the saved choice for one run.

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

Create a new document under **Markdown** in the chat menu and press Ctrl+S to save it.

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
- Agents run on the SSH host. Install and sign in to your CLI there. Check `command -v codex` or `command -v claude` in the remote terminal. If necessary, set `agents.codex.path` or `agents.claude.path` to the absolute executable path in the remote user settings. Reconnect after changing the login shell's PATH.
- Reopen **Model Options** after signing in to reload the remote Codex catalog. On older servers or before the CLI caches its models, select **Codex · SSH** to use that host's CLI configuration or enter a **Model ID**. Local profiles and credentials stay on your computer.
- With `remote.SSH.installServer` on, each connection checks the [latest stable release](https://github.com/SteelCrab/vstui/releases/latest) for the host's OS, CPU and Linux C library. Your computer verifies the package size and SHA-256, then sends only the server over SSH if the installed copy differs. The host checks the checksum and version before replacing `remote.SSH.serverPath` (default `~/.vstui/bin/vstui-server`).
- If GitHub is unavailable, vstui can use a matching installed server or a local build. For cross-platform Linux installs, you can prepare a trusted executable on **your local machine** at `~/.vstui/servers/linux-arm64/vstui-server` or `~/.vstui/servers/linux-x64/vstui-server`. Use a file you own, with no symbolic links below your home folder. The ELF header and version must match the target CPU and local version.
- To manage the server yourself, turn off `remote.SSH.installServer` and put the executable at `remote.SSH.serverPath` on the host. This skips release checks and uploads.
- In the app, use **Remote-SSH: Connect to Host...** in the Command Palette, or click the remote icon at the left of the status bar.
- If the network drops, vstui reconnects to the same session by itself. Agents and terminals keep running on the host. Replies written while you were offline appear once the connection is back. The status bar shows **SSH: devbox (reconnecting)**. Choose **Remote-SSH: Reconnect** to try at once.
- The host keeps a session without a connection for 3 hours, then stops it and its agents. **Close Remote Connection** and **Quit** stop the session at once while connected. With an older `vstui-server` on the host, a drop ends the session as before.

## Usage

Open a folder to start in chat. Pass a file path or select a file with Ctrl+P, Explorer or Search to preview it. Use Ctrl+L to show chat beside the file, Esc to close it, or `--diff` to compare two files.

**Getting Started** appears in chat the first time you open a local folder with no saved preferences. Use the arrows to explore the steps, or click a step to open a project, choose a model, ask a question or browse `/` commands. Typing hides the automatic guide. Closing or finishing it keeps it closed. To replay it without losing a draft, choose **Settings > Getting Started** or **Getting Started** in the Tab menu. You can also enter `/welcome` in an empty chat input.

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
- Drag across chat text and release to copy it. Ctrl+C copies the selection again. Hover over a message for **Copy** and **Add to Chat**. Copy keeps the original Markdown when nothing is selected. Add to Chat appends editable text to your draft.
- Paste into the chat draft with Ctrl+V, Ctrl+Shift+V or Shift+Insert. Cmd+V also works when your terminal forwards it. Text stays editable until you press Enter. A PNG on the clipboard becomes an attachment.
- In an integrated terminal, drag to select output and press Ctrl+C, Ctrl+Shift+C or Cmd+C to copy. Hold Shift while dragging if the running program uses the mouse. With no selection, Ctrl+C reaches the shell. Paste with Ctrl+Shift+V, Shift+Insert or Cmd+V.
- Click a local file link or a code span such as `src/main.ts:12` to open it. Text files open read-only with line numbers. In a graphics terminal, chat previews static SVG, PNG, JPEG, WebP and the first frame of GIF. Click a thumbnail to enlarge it. Ctrl+P toggles SVG source. The viewer skips binary documents and unsafe SVG content.
- Hover over an image in chat and click **Copy Image**. You can also open the image and press Ctrl+C, or Cmd+C if your terminal forwards it. The clipboard receives a PNG. For animated GIFs, it contains the first frame. On Linux, install `wl-clipboard` for Wayland or `xclip` for X11.
- In a trusted local project, visible Markdown images in agent replies load directly from public HTTPS hosts. The host sees your IP address. Requests omit cookies and credentials and stop at redirects, 8 seconds or 5 MiB (2 MiB for SVG). Restricted Mode, Remote-SSH and failed previews keep a clickable link.
- Click a web link to review the destination, then open it or copy the address. When a tool returns a screenshot through Codex or Claude Code, click its preview to enlarge it. Each chat keeps up to four recent captures in memory, up to 10 MiB combined. The images are omitted from saved history.
- Click **Explorer** in the Dock to open the file tree. Click it again to return to chat. You can also open the tree with `/tree` or Ctrl+Shift+E. Use `/search` or Ctrl+Shift+F to search project text. Ctrl+L returns to chat.
- `/plan` toggles planning for the current chat. `/plan fix keyboard navigation` starts with a goal. Codex uses a read-only sandbox and Claude Code uses plan mode with file reading and search. Use `/plan off` and send a new request to implement the plan. Changing modes carries a limited excerpt of the conversation into a separate CLI session for the same account.
- Expand a parent chat in **Projects** to see its latest subagents. Click a worker to inspect its status or a report from VSTUI. The **Subagents** row in the transcript opens previous groups during this session. The top tabs switch conversations. The lower tab bar controls terminals for the selected chat.
- The current theme's mascot marks the beginning of a reply. Hide it with the mascot setting.
- `/parallel inspect parsing | review tests` runs two to four tasks concurrently with the current chat's provider and account: Claude Code, Codex, Antigravity or OpenCode. Each worker starts a separate session that can only read and search the workspace. Claude Code workers get only Read, Glob and Grep. Codex workers run in the read-only sandbox. Antigravity workers run with deny rules for file writes, commands, web pages, MCP, the `.env` file and the `.git` folder. Without commands they cannot list or search files, so vstui adds the workspace file list (up to 1,000 files, without `.env` files) to the task. OpenCode workers run as a separate agent that allows only read, grep, glob and list, and cannot read `.env` files. Because of this, `/parallel` does not ask you to confirm an OpenCode turn. A custom command cannot run workers. A single goal starts two complementary investigations. You get each report in task order.
- `/orchestrate fix keyboard navigation` runs the investigations and passes their reports to the current chat for verification and action under its normal approval policy. Workers receive the task and workspace access. They do not receive attachments, the active editor or chat history. Each worker and the final step use separate model requests. Esc or `/stop` stops the group. If a worker fails, successful reports stay visible and no final action starts.
- `/clear` starts a fresh session with the same account and model options and keeps the previous chat in **Chats**. `/compact` asks the current agent for a summary, which can incur model usage. On success the next request starts a new session with the summary. The transcript stays visible. `/copy` copies the last reply, `/tools` toggles tool details and `/stop` cancels a running turn.
- **Rename a chat** with `/rename` or the pencil in **Chats** (Ctrl+R). You can also right-click a chat or terminal tab, or its entry in the sidebar. Enter saves a single line of up to 256 characters. Esc or an empty name keeps the current title. The tab and sidebar update together. Local chat titles persist across restarts and stay out of agent prompts.
- **Markdown** opens a file picker. Choose **+ Markdown** to create a document. Ctrl+O opens the outline. Use `Ctrl+\` to edit beside a live preview. **Chat** (Ctrl+L) keeps the conversation open beside the document. Narrow windows stack the views. Graphics terminals can display embedded Markdown and HTML images. Enter opens the editor, Ctrl+P switches between source and preview, and Ctrl+S saves. Esc closes the document and asks about unsaved changes. From chat, Ctrl+P also opens Markdown files in this reader.
- In graphics terminals, chat replies and Markdown previews render fenced `mermaid` blocks locally. Click a flowchart, sequence, class, state or entity relationship diagram to enlarge it. Text mode draws smaller diagrams with box characters. Esc returns to the original view. Unsupported or oversized diagrams stay as code.
- In a trusted local project, type `$` to choose a skill or `@` to reference a project file. Type a few letters and click a match, or use the arrow keys and Enter or Tab. Esc keeps the text literal. For example, select `$review` and `@src/main.ts`, then type your request. Confirm before sending. The selected `SKILL.md` supplies instructions and the file supplies reference text. Delete a marker to detach it. The same text file limits apply to both. Skills are discovered in `.agents/skills`, `.codex/skills` and `.claude/skills` in the project and user home, using the selected account’s skills directory when applicable. SSH and restricted workspaces keep these markers as plain text.
- **Attachments** opens directly above the paperclip. Attach up to four UTF-8 text files per message, 32 KiB each and 64 KiB combined. You can review the names and cancel before sending file contents. Select a local file, paste its path or use **Paste Image** on macOS. Claude Code and Codex accept up to four PNG, JPEG, GIF or WebP files per message, up to 5 MiB each. Check the attachment list before sending. Files are sent to the selected agent, including when it runs on a remote host.

Type `/` in an empty composer to see up to five suggestions directly above it. Keep typing a command or its translated name to filter the list. Use the arrow keys and Enter, or scroll and click. Esc dismisses suggestions and keeps your text, clearing a lone slash. Paths such as `/tmp/file.txt` and unknown commands stay editable.

Click the monitor icon beside Git on the sidebar or Dock, choose **Host** from the Tab menu, or enter `/host` to switch between **Local Machine** and **Remote-SSH**. Choose **Quit** in the menu, type `/quit` or press Ctrl+Q to exit. In a shell, `exit` closes just that terminal.

- Click the model name or enter `/model` to search providers and models. Tab switches providers. Enter a model ID manually if needed. The selected row shows the model's advertised default effort when available. Leave the slider at **Default** to keep the CLI's own settings.
  - In trusted local projects, opening a provider in `/model` reads the installed CLI version and models for the selected account. Reopen the picker after an update or sign-in. A failed lookup keeps the offline choices and manual entry available. SSH sessions never query the local CLI. The remote Claude Code version appears after the first reply.
  - In Claude Code, choose **Default** to leave model selection to the CLI. A numbered model pins that version. A row marked **· CLI** keeps the alias and follows the version Claude Code resolves for the account. The composer shows the model reported by the main conversation.
  - For Antigravity and OpenCode, choose **Default**, select a model from the CLI list or enter **Custom · Model ID**. OpenCode uses the full `provider/model` ID. VSTUI remembers the selection for this chat.
  - The local Codex profile determines which [effort levels](https://learn.chatgpt.com/docs/config-file/config-reference) appear, including Max and Ultra. Use the mode buttons to select Max, Ultra or Persistent. If the current model lacks that mode, select a compatible model from the filtered list. On supported models, **∞** also selects [Persistent mode](https://learn.chatgpt.com/docs/long-running-work). It can run longer and use substantially more tokens.
  - [Claude effort](https://code.claude.com/docs/en/model-config) goes up to Max. The **Ultracode** button runs the model at Very High and lets Claude Code split work across [many agents](https://code.claude.com/docs/en/workflows). It can use many more tokens. It needs Claude Code 2.1.203 or later and a model that supports Very High. **Ask for Approval** blocks these workflows. The lightning button enables Fast on supported Codex and [Claude models](https://code.claude.com/docs/en/fast-mode). Fast may cost more.
- In a trusted local project, the bottom of the chat shows the last GitHub PR linked in a completed reply. Click the status line to open the PR. Sign in to the GitHub CLI (`gh`) to see the PR state, checks and review decision. Open PRs refresh every minute in the active chat.
- Use `/agent` or `/model` to switch within the current tab. The transcript and draft stay visible. A line such as **GPT → Opus** marks the change in an ongoing chat. Changing the provider or account starts a fresh session. Its first request carries the recent messages, up to 12 messages or 12,000 characters.
- The shield or `/approval` changes the current chat's permission mode. **Ask for Approval** confirms each turn and blocks interactive tool prompts. **Approve for Me** uses the provider's own automatic approval mode. **Full Access** asks once when you select it. Approval lasts for this chat until you change permission mode, switch providers or accounts, or close the project. The CLI must support the selected options. A change of approval mode starts a new CLI session.
- The **Context** ring and `/context` show context size. The ring shows a percentage when the agent reports both usage and the context limit. If only the context size is known, a token count appears beside the dashed ring. Requests without context measurements leave the percentage unknown. VSTUI does not add up the token costs of tool calls to estimate the context size.
  - Each request includes the active file unless `agents.includeActiveFile` is off in settings. A reopened chat resumes its saved CLI session. If the session cannot resume, the first request carries the recent messages instead.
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

Reopen the same folder after a restart to restore each agent's conversation, draft, provider, model, effort and speed. Local chats also remember their account ID. SSH history is stored on your computer, separately for each host and folder. History includes the CLI session ID when available. VSTUI does not restore permissions or save queued requests, tool logs, shell output or image data.

On the first message after reopening, VSTUI tries to resume the same CLI session with the same provider, account and permission mode. If the session is missing, expired or incompatible, VSTUI starts a new session with up to 12 recent messages (12,000 characters total) as reference. It sends this excerpt once. A provider or account change requires explicit sharing. VSTUI never automatically retries a turn after the agent starts answering or using tools.

Private JSON files in `history/` hold up to 32 conversations per project, with a 1 MiB limit. Treat them as sensitive plain text. Older messages may be shortened to retain the first prompt and most recent replies. Closing a chat removes it from history. The separate `layouts/` files contain no messages.

The **Machines** section at the bottom of the sidebar shows the local machine, the current SSH connection and destinations from your SSH config and recent folders. Click a host to choose its folder, a disconnected host to reconnect, or **Local Machine** to return. Click **Machines** to search all hosts or **+** to enter another host. The list reads local records without probing the network. Toggle **Settings > Show Machines** or set `workbench.chatAppearance.showMachines` to false.

### Accounts and usage

Choose **Provider Accounts** from Tab or click **Usage** at the bottom right. Clicking a percentage shows its provider's used and remaining quota and reset times when available. Esc closes this view. The branch at the bottom left opens Git. Search by provider or account name. For Codex or Claude, select **Add Account**, enter a label and use **Sign In** in the integrated terminal. After login, choose **Use for New Chats**. You can switch back to the system default. Existing chats keep their account. Removing a profile from the list keeps its CLI files on disk.

In a trusted local project, sending a message or opening `/model` checks the selected provider's CLI version. **Provider Accounts** checks all installed providers. **↑ CLI** beside the model name means an update is available. The account list shows **↑** followed by the available version.

1. Click the model name or open `/model`.
2. Click **current version → new version** at the top or press Ctrl+U. You can also select **Update Now · CLI** in the account's menu.
3. Review the command and choose **Update Now · CLI**. The default choice is **Cancel**.
4. When the integrated terminal finishes, reopen `/model` to see the installed version and available models.

vstui runs `claude update`, `codex update`, `agy update` or `opencode upgrade`. The update applies to all accounts sharing that installation. Version checks use public provider release metadata or the Homebrew package version. vstui reuses release information for up to 15 minutes and shows no update notice if the check fails.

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

The left end of the footer shows a new release. `↓ vstui 1.2.3…` means that vstui is downloading it. `↻ vstui 1.2.3 · Restart` means that it is installed and needs a restart. `↑ vstui 1.2.3 · Update Now` means that vstui could not install it. Click the text to try again. SSH windows do not show it. With automatic checks off, it appears only during a manual update.

Select **Settings > Update Now** or run `vstui --update` to update manually. To disable automatic checks, turn off **Automatic Updates** or set `"update.auto": false` in your user `settings.json`. Project settings cannot override this choice. Run updates locally from the installed executable. Running the UI directly with Bun leaves the source tree unchanged.

### Themes, fonts and Dock

Click the sidebar gear, press Ctrl+, or choose **Tab > Settings**. In a wide window, a sidebar lists the sections **Appearance**, **Agents**, **Workspace** and **General**, and the selected section's items appear beside it. Use ← and → or Tab to move between the sidebar and the items. A narrow window lists all items under section titles. Type to search all items. Switches turn options such as **Show Machines** on and off in place. **General > Advanced Settings** lets you search, change and reset user or project settings in a popup. Esc returns to your work.

In **Font**, select an installed family and a size from 85% to 120% for chat messages, the composer, graphical controls, the palette and settings. The Korean interface and lines containing Hangul use the workspace font by default. Markdown code, selected rows, the character under the cursor and plain text mode use the terminal font. Set `showQuickActions` to `false` to hide welcome shortcuts.

Use **Settings > Dock** to enable the bottom Dock and adjust icon size, spacing and alignment. `/dock` toggles it. The project and chat sidebar remains available with Ctrl+B. Only Cat and Folded keep mascot shapes in the navigation bar. Other themes retain their home artwork.

**Theme Colors** previews 11 palettes while preserving the current theme's layout, icons and font. Gray and Black support light and dark themes. Black uses a pure black background in dark mode. Enter saves a separate theme and Esc cancels.

**Theme Presets** shows icon and color samples for 12 designs, including Game, Liquid Glass and Christmas with falling snow and a snowman, in light and dark. Select a row to preview it. Enter saves an editable theme. **Color Theme** lists installed themes. **Theme JSON** opens the file for editing. See [theme settings](../themes/README.md) and [a sample theme](../themes/daylight.json).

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

To reorder the sidebar or Dock, set `iconOrder` to an array containing `new`, `chats`, `chat`, `git`, `host` and `menu` once each. Older five-button orders keep the last action pinned and gain Host just before it. The Dock places Explorer and Settings before the pinned action automatically.

Use `line`, `solid`, `duo`, `puppy`, `cat`, `folded`, `penguin`, `crab`, `monkey` or `snowman` for the icons, 2 to 4 rows for the size and `top`, `center`, `bottom` or `dock` for the position. Chat width ranges from 40 to 160 columns. The accent can be `coral`, `blue`, `green`, `violet`, `gold` or a six-digit hex color. High contrast themes keep their own accent.

### Keyboard shortcuts

| Task | Keys | Command in the palette |
| --- | --- | --- |
| Chat | Ctrl+L | Agents: Workspace |
| Agents | Ctrl+U | Agents: Provider |
| New Chat | Ctrl+N | Agents: New Chat |
| Chats | Ctrl+R | Agents: Chats |
| Changes | Ctrl+G | Git: Changes |
| Open a file by name | Ctrl+P | Go to File |
| Run any command | Ctrl+Shift+P, F1 | Show All Commands |
| Search in all files | Ctrl+Shift+F | Search: Find in Files |
| Explorer | Ctrl+Shift+E | View: Show Explorer |
| Show or hide the sidebar | Ctrl+B | View: Toggle Sidebar |
| Terminal | Ctrl+\` | View: Toggle Terminal |
| New terminal | Ctrl+Shift+\` | Terminal: Create New Terminal |
| Go to Next Change | N | Go to Next Change |
| Go to Previous Change | P | Go to Previous Change |
| Toggle Inline View | Tab | Diff Editor: Toggle Inline View |
| Settings | Ctrl+, | Preferences: Open Settings |
| Color theme | Ctrl+K Ctrl+T | Preferences: Color Theme |
| Display language | | Configure Display Language |
| Quit | Ctrl+Q | Quit |

Press Ctrl+L in a file preview to show chat beside it. In Markdown, use Ctrl+P to switch between source and preview and Ctrl+S to save. In a Git comparison, press Enter to preview the selected line.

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

![Chat, terminals and Git review](../images/tour/review-en.gif)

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
