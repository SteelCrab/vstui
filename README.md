# vstui

[한국어](REMADE.md) · [Watch the 32-second tour](https://github.com/SteelCrab/vstui/releases/download/v0.1.0/vstui-0.1.0-orange-en.mp4)

[![vstui feature tour](docs/images/vstui-en.jpg)](https://github.com/SteelCrab/vstui/releases/download/v0.1.0/vstui-0.1.0-orange-en.mp4)

## Install

Download the archive for your system from [Releases](https://github.com/SteelCrab/vstui/releases/tag/v0.1.0) and extract the whole folder. Linux and Windows support x86_64 and ARM64. On Linux, choose glibc for Ubuntu or musl for Alpine. Minimal Alpine installations need `apk add libstdc++ libgcc`. On macOS, use Apple Silicon.

For chat, install and sign in to Codex or Claude Code. The archive includes Bun and the vstui server.

## Run

From the extracted folder, run `./vstui /path/to/project` on macOS or Linux, or `.\vstui.exe C:\path\to\project` in PowerShell. Use `--text` if your terminal lacks Kitty graphics.

## Usage

To match the video, save [Orange Cat Light](https://github.com/SteelCrab/vstui/releases/download/v0.1.0/orange-cat-light.json) in `~/.config/vstui/themes/`. Press Ctrl+K then Ctrl+T and choose **Orange Cat Light**.

- Click **+** in Projects to add a folder. Chat tabs are above the conversation and terminal tabs are below it.
- Press Enter to send, Shift+Enter for a new line and Tab for the menu.
- Type `/` for actions, `$` for skills or `@` for files. Use `/plan` to toggle planning.
- Open files with `/tree`, search with `/search` and quit with Ctrl+Q.

[Full guide](https://github.com/SteelCrab/vstui/blob/v0.1.0/docs/readme/README.en.md)
