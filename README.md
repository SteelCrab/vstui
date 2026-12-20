# vstui

[한국어](REMADE.md) · [Install and run](#install-and-run) · [Linux](#linux) · [macOS](#macos) · [Windows](#windows) · [Themes](#themes) · [40-second tour](docs/images/tour/tour-en.gif)

Chat with Codex or Claude Code, run commands and review changes in one terminal. Open a local project or connect over SSH.

## Projects, chats and terminals

![Open a second chat, inspect a worker, switch between two shells and return to the first chat with its draft intact](docs/images/tour/workspace-en.gif)

- **Left** · Click **+** beside **Projects** to add a folder. Expand a project to see its chats. Pick a worker to inspect its result inside the parent chat. Click the parent to return.
- **Top** · Use **+** to start a chat. Click a tab to restore its draft and terminals.
- **Bottom** · Click **+** beside **Terminal** to start a shell for this chat. Click it again for another shell. Switch between them without stopping either one.

Press **Ctrl+B** to toggle the sidebar. If you prefer separate lists, turn off **Settings > Group Chats by Project**.

## Plan a change

![Ask why shipping is charged twice, then pick a review skill and the file total.ts](docs/images/tour/plan-en.gif)

Try `/plan Why is shipping charged twice?` and inspect the plan. Use `/plan off` to resume editing. Type `$` to pick an installed skill and `@` to reference a file.

## Run checks in parallel

![Two workers check the calculation and the tests, then a Mermaid diagram shows the expected total](docs/images/tour/parallel-en.gif)

`/parallel Check the total | Review the tests` starts two read-only tasks. Use `/orchestrate` if you want the parent chat to verify the findings and act on them. Ask for a Mermaid diagram to see how the calculation works.

## Test and review

![Run bun test in a split terminal and compare the old and new totals in Git](docs/images/tour/review-en.gif)

Open a terminal and run your project's tests. Press **Ctrl+G** to see changed files. Select a file and press **Enter** for a side-by-side diff.

## Connect over SSH

![Choose devbox in the host menu and open the remote folder /srv/basket](docs/images/tour/ssh-en.gif)

Type `/host`, select **Remote-SSH**, choose a host and enter its folder. You can also click a host under **Machines** or connect directly from your shell.

```sh
"$HOME/.local/bin/vstui" --remote ssh-remote+devbox /srv/basket
```

Replace `devbox` and the folder with your SSH alias and remote path. Set up key or agent login first. If the remote OS or CPU differs from yours, [prepare a matching server](https://github.com/SteelCrab/vstui/blob/main/docs/readme/README.en.md#a-folder-on-another-machine-remote-ssh).

## Install and run

Download one [v0.1.0 executable](https://github.com/SteelCrab/vstui/releases/tag/v0.1.0) while signed in to GitHub. The commands below assume you saved it in your Downloads folder. On first launch, vstui unpacks Bun and the server into your user cache. For chat, install and sign in to Codex or Claude Code.

Run the launch command from your project folder. The dot opens the current folder. If your terminal does not support Kitty graphics, add `--text` before the dot.

### Linux

**Install**

Run `uname -m` to check your CPU, then choose the build for your distribution.

| Distribution | x86_64 | aarch64 (ARM64) |
| --- | --- | --- |
| Ubuntu, Debian, Fedora (glibc) | [vstui-x86_64-linux-glibc](https://github.com/SteelCrab/vstui/releases/download/v0.1.0/vstui-x86_64-linux-glibc) | [vstui-aarch64-linux-glibc](https://github.com/SteelCrab/vstui/releases/download/v0.1.0/vstui-aarch64-linux-glibc) |
| Alpine (musl) | [vstui-x86_64-linux-musl](https://github.com/SteelCrab/vstui/releases/download/v0.1.0/vstui-x86_64-linux-musl) | [vstui-aarch64-linux-musl](https://github.com/SteelCrab/vstui/releases/download/v0.1.0/vstui-aarch64-linux-musl) |

On Alpine, run `apk add libstdc++ libgcc` as root and change `glibc` to `musl` in the command below.

```sh
mkdir -p "$HOME/.local/bin"
cp "$HOME/Downloads/vstui-$(uname -m)-linux-glibc" "$HOME/.local/bin/vstui"
chmod +x "$HOME/.local/bin/vstui"
```

**Run**

```sh
"$HOME/.local/bin/vstui" .
```

### macOS

**Install**

Download [vstui-aarch64-macos](https://github.com/SteelCrab/vstui/releases/download/v0.1.0/vstui-aarch64-macos) for Apple Silicon. This release does not support Intel Macs.

```sh
mkdir -p "$HOME/.local/bin"
cp "$HOME/Downloads/vstui-aarch64-macos" "$HOME/.local/bin/vstui"
chmod +x "$HOME/.local/bin/vstui"
```

**Run**

```sh
"$HOME/.local/bin/vstui" --text .
```

In a terminal with Kitty graphics, omit `--text` to enable graphics.

### Windows

**Install**

Check **Settings > System > About > System type**. Download the matching file and open PowerShell.

| CPU | Download |
| --- | --- |
| Intel / AMD (x64) | [vstui-x86_64-windows.exe](https://github.com/SteelCrab/vstui/releases/download/v0.1.0/vstui-x86_64-windows.exe) |
| ARM64 | [vstui-aarch64-windows.exe](https://github.com/SteelCrab/vstui/releases/download/v0.1.0/vstui-aarch64-windows.exe) |

For ARM64, replace `x86_64` with `aarch64` below.

```powershell
New-Item -ItemType Directory -Force "$HOME\bin" | Out-Null
Copy-Item "$HOME\Downloads\vstui-x86_64-windows.exe" "$HOME\bin\vstui.exe"
```

**Run**

```powershell
& "$HOME\bin\vstui.exe" .
```

### Run from source

The sidebar and tab updates shown above came after v0.1.0. To run them from a source checkout with Bun and Rust installed, run `bun install --frozen-lockfile` followed by `bun run dev` in the repository root.

### Keyboard shortcuts

**Enter** sends a message. **Shift+Enter** adds a line. Type `/` for commands, `/tree` to browse files or `/search` to search the project. **Ctrl+Q** quits.

## Themes

![Choose Coffee Dark, save an Indigo copy and switch back to Orange Cat Light](docs/images/tour/themes-en.gif)

Press **Tab** in a local chat to open the menu. Choose a light or dark version of **Cat**, **Puppy**, **Coffee**, **Liquid Glass** or another style from **Theme Presets**. Each preset creates an editable copy.

- **Theme Colors** lets you preview a new palette while keeping your layout.
- **Theme JSON** lets you customize icons, chat width, message alignment and toolbar placement. Start with [Daylight](docs/themes/daylight.json) or [Midnight](docs/themes/midnight.json), or use **Create Theme with Agent** to describe the look you want.

To use the theme in the GIFs, save [Orange Cat Light](https://github.com/SteelCrab/vstui/releases/download/v0.1.0/orange-cat-light.json) in `~/.config/vstui/themes/`. Press **Ctrl+K** then **Ctrl+T** and select **Orange Cat Light**.

[Full guide](https://github.com/SteelCrab/vstui/blob/main/docs/readme/README.en.md)
