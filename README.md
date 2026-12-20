# vstui

[한국어](REMADE.md) · [Install and run](#install-and-run) · [Windows](#windows) · [Themes](#themes) · [40-second tour](docs/images/tour/tour-en.gif?raw=true)

Chat with Codex or Claude Code, run commands and review changes in one terminal. Open a local project or connect over SSH.

## Install and run

On **Linux** (x86_64 or ARM64, glibc or musl) and **macOS** (Apple Silicon), run the following command with curl. On Alpine, install `libstdc++` and `libgcc` first.

```sh
curl -fsSL https://raw.githubusercontent.com/SteelCrab/vstui/main/install.sh | sh
```

Run this in your project folder. Add `--text` before the dot if your terminal lacks Kitty graphics.

```sh
"$HOME/.local/bin/vstui" .
```

The installer checks the latest release against `SHA256SUMS`. Run it again to update. For chat, install and sign in to Codex or Claude Code.

vstui follows your system language. Open **Settings > Configure Display Language** to choose one of 15 languages or return to **System default**. Use `vstui --locale en` for a single session in English.

**Automatic Updates** is on by default in new installations. In a local workspace, open **Settings > Automatic Updates** to turn it off. You can still choose **Update Now** or run `vstui --update`. Restart vstui to use the new version.

If you use v0.1.1 or earlier, run the installer once more or replace the Windows executable to get automatic updates.

<details>
<summary>Build the development version from main</summary>

To try changes since the latest release, install Git, Python 3, Bun 1.4.5 and Rust with Cargo, then run the installer with `--main`.

```sh
curl -fsSL https://raw.githubusercontent.com/SteelCrab/vstui/main/install.sh | sh -s -- --main
```

</details>

For a manual install, [download the executable for your platform](https://github.com/SteelCrab/vstui/releases/latest), save it as `~/.local/bin/vstui` and run `chmod +x "$HOME/.local/bin/vstui"`.

## Projects, chats and terminals

Click any GIF to view the full window at 2016 × 1080.

[![Open a second chat, inspect a worker, switch between two shells and return to the first chat with its draft intact](docs/images/tour/workspace-en.gif)](docs/images/tour/workspace-en.gif?raw=true)

- **Left** · Click **+** beside **Projects** to add a folder. Expand a project to see its chats. Pick a worker to inspect its result inside the parent chat. Click the parent to return.
- **Tabs** · Click **+** for a new tab. Choose **… → Add Agent**, pick a provider, then choose **Left**, **Right**, **Up** or **Down** to split the focused pane in this tab. Click the count on the active tab to switch agents or shells. Each agent keeps its own draft and history.
- **Terminals** · Choose **… → Terminal** to open or hide a shell below the chat. Use **+** beside the shell name to add more. Agents in the same tab share these shells. Other tabs keep their own.
- **Split** · Choose **… → Split Chat → Add Pane** for a second conversation. Drag the divider to resize the panes.
- **Restore** · Reopen the same local or SSH folder to restore the layout, chats and drafts. Select a saved terminal to start a fresh shell. Commands are never replayed.

Press **Ctrl+B** to toggle the sidebar. If you prefer separate lists, turn off **Settings > Group Chats by Project**.

## Plan a change

[![Ask why shipping is charged twice, then pick a review skill and the file total.ts](docs/images/tour/plan-en.gif)](docs/images/tour/plan-en.gif?raw=true)

Try `/plan Why is shipping charged twice?` and inspect the plan. Use `/plan off` to resume editing. Type `$` to pick an installed skill and `@` to reference a file.

## Run checks in parallel

[![Two workers check the calculation and the tests, then a Mermaid diagram shows the expected total](docs/images/tour/parallel-en.gif)](docs/images/tour/parallel-en.gif?raw=true)

`/parallel Check the total | Review the tests` starts two read-only tasks. Use `/orchestrate` if you want the parent chat to verify the findings and act on them. Ask for a Mermaid diagram to see how the calculation works.

## Test and review

[![Run bun test in a split terminal and compare the old and new totals in Git](docs/images/tour/review-en.gif)](docs/images/tour/review-en.gif?raw=true)

Open a terminal and run your project's tests. Press **Ctrl+G** to see changed files. Select a file and press **Enter** for a side-by-side diff.

## Connect over SSH

[![Choose devbox in the host menu and open the remote folder /srv/basket](docs/images/tour/ssh-en.gif)](docs/images/tour/ssh-en.gif?raw=true)

Type `/host`, select **Remote-SSH**, choose a host and enter its folder. You can also click a host under **Machines** or connect directly from your shell.

```sh
"$HOME/.local/bin/vstui" --remote ssh-remote+devbox /srv/basket
```

Replace `devbox` and the folder with your SSH alias and remote path. Set up key or agent login first. If the remote OS or CPU differs from yours, [prepare a matching server](https://github.com/SteelCrab/vstui/blob/main/docs/readme/README.en.md#a-folder-on-another-machine-remote-ssh).

## Windows

**Install**

Check **Settings > System > About > System type**. Download the matching file and open PowerShell.

| CPU | Download |
| --- | --- |
| Intel / AMD (x64) | [vstui-x86_64-windows.exe](https://github.com/SteelCrab/vstui/releases/latest/download/vstui-x86_64-windows.exe) |
| ARM64 | [vstui-aarch64-windows.exe](https://github.com/SteelCrab/vstui/releases/latest/download/vstui-aarch64-windows.exe) |

For ARM64, replace `x86_64` with `aarch64` below.

```powershell
New-Item -ItemType Directory -Force "$HOME\bin" | Out-Null
Copy-Item "$HOME\Downloads\vstui-x86_64-windows.exe" "$HOME\bin\vstui.exe"
```

**Run**

```powershell
& "$HOME\bin\vstui.exe" .
```

## Keyboard shortcuts

**Enter** sends a message. **Shift+Enter** adds a line. Type `/` for commands, `/tree` to browse files or `/search` to search the project. **Ctrl+Q** quits.

## Themes

[![Switch from Folded Dark to Puppy Light, watch the puppy fetch a ball, then see the orange cat wave in Orange Cat Light](docs/images/tour/themes-en.gif)](docs/images/tour/themes-en.gif?raw=true)

In a local chat, press **Tab** and open **Theme Presets**. Choose **Folded Dark** for the cat with one folded ear or **Puppy Light** for the cream puppy. Each preset creates an editable copy.

**Puppy Light** and **Cat Light** show an animated pet above the chat input in terminals with Kitty graphics support.

- **Theme Colors** lets you preview a new palette while keeping your layout.
- **Theme JSON** lets you customize icons, chat width, message alignment and toolbar placement. Start with [Daylight](docs/themes/daylight.json) or [Midnight](docs/themes/midnight.json), or use **Create Theme with Agent** to describe the look you want.

For the orange theme shown in the demos, save [Orange Cat Light](https://github.com/SteelCrab/vstui/releases/latest/download/orange-cat-light.json) in `~/.config/vstui/themes/`. Press **Ctrl+K** then **Ctrl+T** and select **Orange Cat Light**.

[Full guide](https://github.com/SteelCrab/vstui/blob/main/docs/readme/README.en.md)
