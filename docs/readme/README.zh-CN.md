# vstui

一款在终端中运行、使用方式与 VS Code 相同的代码编辑器：命令、按键、设置文件和主题都与 VS Code 一致。

[English](../../README.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · **简体中文** · [繁體中文](README.zh-TW.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Italiano](README.it.md) · [Português (Brasil)](README.pt-BR.md) · [Русский](README.ru.md) · [Türkçe](README.tr.md) · [Polski](README.pl.md) · [Čeština](README.cs.md) · [Magyar](README.hu.md)

![vstui · 对话 · Git](../images/workspace.svg)

## 功能

- **工作台**：资源管理器、编辑器标签页、Go to File (Ctrl+P)、命令面板 (Ctrl+Shift+P、F1) 和状态栏。也可以使用鼠标。
- **编辑**：多光标、撤消和恢复、在文件中查找和替换（区分大小写、全字匹配、正则表达式）、跨文件搜索和替换。
- **折叠、大纲和痕迹导航**：折叠代码块 (范围来自语言服务器，否则按缩进和 `#region` 标记)；在资源管理器的大纲部分显示文件的符号；在编辑器上方显示痕迹导航栏。
- **语法高亮**：通过 tree-sitter 为 Rust、TypeScript、JavaScript 和 JSON 提供语法高亮。
- **语言功能**：由语言服务器 (LSP) 提供。支持悬停提示、代码补全、转到定义、引用、重命名、格式化、符号和问题。如果 PATH 中有 rust-analyzer、typescript-language-server、pyright、gopls、clangd 和 vscode-json-language-server，vstui 会启动它们。你也可以添加其他语言服务器。
- **源代码管理** (git)：更改、暂存、取消暂存、放弃更改、提交、状态栏中的分支，以及编辑器装订线中的更改标记。
- **集成终端**：显示在面板中，可以打开多个终端。
- **运行和调试**：使用调试适配器 (DAP) 和 `launch.json`。支持断点、单步执行、调用堆栈、变量、监视和调试控制台。默认适配器为 lldb-dap、debugpy 和 dlv。
- **任务**：运行 `tasks.json` 中的任务（Run Task、Run Build Task），支持 `$tsc` 和 `$rustc` 等问题匹配器。
- **代码片段**：使用 VS Code 的格式，分为用户代码片段和工作区代码片段。
- **设置**：可在设置视图和 `settings.json` 中修改，分为用户设置和工作区设置（也会读取 `.vscode/settings.json`）。
- **键盘快捷方式**：在 `keybindings.json` 中定义，支持 `when` 子句。另有键盘快捷方式编辑器。
- **颜色主题**：Dark Modern、Light Modern、Dark+、Light+、Dark (Visual Studio)、Light (Visual Studio)、Dark High Contrast，以及扩展提供的主题。
- **扩展**：从 Open VSX 或 VSIX 文件安装。vstui 使用 `vscode` API 的一个子集（命令、设置、状态栏项、输出通道和语言提供程序）来运行 VS Code 扩展。不支持 Webview、树视图和自定义编辑器。
- **Remote-SSH**：打开另一台计算机上的文件夹。vstui 会在那台计算机上安装自己的服务器。
- **工作区信任**：在你信任某个文件夹之前，该文件夹中的任何内容都不会运行。语言服务器会等待，任务和调试会话会先询问你。
- **代理视图**：与以命令行程序形式运行的编码代理聊天（设置 `agents.provider`）。
- **Markdown 预览** (Ctrl+Shift+V、Ctrl+K V)：支持 `markdown.*` 设置。
- **显示语言**：除英语外，还支持与 VS Code 语言包相同的 14 种界面语言 (Configure Display Language、`--locale`)。

## 要求

- macOS 或 Linux。
- [Bun](https://bun.sh)（CI 使用 Bun 1.4.5 进行测试）。
- [Rust](https://www.rust-lang.org/tools/install)，stable 工具链（这些 crate 使用 edition 2024）。
- git：源代码管理需要它。
- ssh：Remote-SSH 需要它。
- 支持真彩色的终端。推荐：
  - **Kitty 键盘协议**（Ghostty、Kitty、WezTerm、foot 等）。Ctrl+Shift+P、Ctrl+, 和 Ctrl+\` 等按键需要它。如果没有该协议，请按 F1：命令面板可以运行所有命令。
  - **Kitty 图形协议或 Sixel**：活动栏图标和 Markdown 预览中的图片需要它。其他终端会显示一个单元格宽的图标。
  - **Nerd Font**：状态栏中的图标需要它。如果没有，请设置 `VSTUI_ICONS=unicode`。
- 可选：PATH 中的语言服务器和调试适配器。

## 安装

从源代码构建：

```sh
git clone https://github.com/SteelCrab/vstui.git
cd vstui
bun install
cargo build --release -p vstui-server
```

要获得 `vstui` 命令，请链接 UI 包：

```sh
cd packages/ui
bun link
```

此命令会把 `vstui` 放入 Bun 的全局 bin 文件夹（默认是 `~/.bun/bin`，运行 `bun pm bin -g` 可以输出该路径）。该文件夹必须在 PATH 中。要删除这个命令，请在 `packages/ui` 中运行 `bun unlink`。

## 运行

```sh
vstui                    # the current folder
vstui ~/projects/app     # a folder
vstui src/main.rs        # a file and its folder
vstui --locale ja        # the UI in Japanese for this run
vstui --diff old.rs new.rs
vstui --help
```

如果没有运行 `bun link`，请在仓库文件夹中运行入口文件：

```sh
bun packages/ui/src/main.ts [folder | file]
```

尚不存在的文件会在你保存时创建。

UI 会启动服务器 `vstui-server`。它按以下顺序查找服务器：`$VSTUI_SERVER`、`target/debug/vstui-server`、`target/release/vstui-server`（在仓库中）。如果两种构建都存在，则使用调试构建。

### 另一台计算机上的文件夹 (Remote-SSH)

```sh
vstui --remote ssh-remote+devbox ~/projects/app
vstui --remote ssh-remote+dev@192.0.2.10 /srv/app
vstui --folder-uri vscode-remote://ssh-remote+devbox/home/dev/app
```

- 主机使用 `ssh` 接受的写法：`user@host`，或 SSH 配置中的某个 `Host`。
- ssh 必须能在不提示输入密码的情况下登录（使用密钥或 SSH 代理）。
- 如果不指定远程文件夹，则会打开远程主目录。
- 如果主机上没有 `vstui-server` 或版本不同，vstui 会把自己的 `vstui-server` 复制到主机的 `~/.vstui/bin/vstui-server`。当主机的操作系统和 CPU 类型与你的计算机相同时，这种方式有效。否则，请把匹配的构建放在该路径下（设置 `remote.SSH.serverPath`）。
- 在应用中，请使用命令面板中的 **Remote-SSH: Connect to Host...**，或者单击状态栏左侧的远程图标。

## 使用方法

vstui 使用 VS Code 的命令名称，以及它在 Linux 和 Windows 上的默认按键（使用 Ctrl）。如果你的终端会发送 Cmd 键（Kitty 键盘协议），可以用 Cmd 代替 Ctrl。所有命令都在命令面板中：按 F1 或 Ctrl+Shift+P，然后输入命令名称的一部分。命令面板会先列出最近使用的命令，并且只列出当前可用的命令 (VS Code 的 `when` 子句)。Clear Command History 会清空此列表。

| 操作 | 按键 | 面板中的命令 |
| --- | --- | --- |
| 对话 | Ctrl+L | Agents: Workspace |
| 代理 | Ctrl+U | Agents: Provider |
| 新建聊天 | Ctrl+N | Agents: New Chat |
| 对话列表 | Ctrl+R | Agents: Chats |
| 更改 | Ctrl+G | Git: Changes |
| 按名称打开文件 | Ctrl+P | Go to File |
| 运行任意命令 | Ctrl+Shift+P, F1 | Show All Commands |
| 保存 | Ctrl+S | File: Save |
| 关闭编辑器 | Ctrl+W | View: Close Editor |
| 下一个或上一个编辑器 | Ctrl+PageDown, Ctrl+PageUp | View: Next Editor, View: Previous Editor |
| 在文件中查找、替换 | Ctrl+F, Ctrl+H | Find, Replace |
| 在所有文件中搜索 | Ctrl+Shift+F | Search: Find in Files |
| 资源管理器 | Ctrl+Shift+E | View: Show Explorer |
| 源代码管理 | Ctrl+Shift+G | View: Show Source Control |
| 显示或隐藏侧边栏 | Ctrl+B | View: Toggle Sidebar |
| 在侧边栏和编辑器之间切换 | Ctrl+E | View: Focus into Primary Side Bar |
| 终端 | Ctrl+\` | View: Toggle Terminal |
| 新建终端 | Ctrl+Shift+\` | Terminal: Create New Terminal |
| 问题 | Ctrl+Shift+M | View: Toggle Problems |
| 转到定义、引用 | F12, Shift+F12 | Go to Definition, Go to References |
| 重命名符号 | F2 | Rename Symbol |
| 显示代码补全 | Ctrl+Space | Trigger Suggest |
| 格式化文件 | Shift+Alt+F | Format Document |
| 快速修复 | Ctrl+. | Quick Fix... |
| 自动修复 | Shift+Alt+. | Auto Fix... |
| 重构 | Ctrl+Shift+R | Refactor... |
| 源代码操作 |  | Source Action... |
| 整理 import 语句 | Shift+Alt+O | Organize Imports |
| 全部修复 |  | Fix All |
| 触发参数提示 | Ctrl+Shift+Space | Trigger Parameter Hints |
| 转到下一个突出显示的符号 | F7 | Go to Next Symbol Highlight |
| 转到上一个突出显示的符号 | Shift+F7 | Go to Previous Symbol Highlight |
| 转到工作区中的符号 | Ctrl+T | Go to Symbol in Workspace... |
| 展开选择 | Shift+Alt+Right | Expand Selection |
| 收起选择 | Shift+Alt+Left | Shrink Selection |
| 格式化选定内容 | Ctrl+K Ctrl+F | Format Selection |
| 将活动文件与其他文件比较... |  | File: Compare Active File With... |
| 将活动文件与已保存的文件比较 | Ctrl+K D | File: Compare Active File with Saved |
| 选择以进行比较 |  | File: Select for Compare |
| 与已选项进行比较 |  | File: Compare with Selected |
| 转到下一处更改 | N | Go to Next Change |
| 转到上一处更改 | P | Go to Previous Change |
| 切换内联视图 | Tab | Diff Editor: Toggle Inline View |
| 打开文件 | Enter | Git: Open File |
| 在上方或下方添加光标 | Ctrl+Alt+Up, Ctrl+Alt+Down | Edit: Add Cursor Above, Edit: Add Cursor Below |
| 折叠、展开代码块 | Ctrl+Shift+[, Ctrl+Shift+] | Fold, Unfold |
| 全部折叠、全部展开 | Ctrl+K Ctrl+0, Ctrl+K Ctrl+J | Fold All, Unfold All |
| 在痕迹导航中转到文件或符号 | Ctrl+Shift+. | Focus and Select Breadcrumbs |
| 开始调试、继续 | F5 | Debug: Start Debugging, Debug: Continue |
| 切换断点 | F9 | Debug: Toggle Breakpoint |
| 单步跳过、单步调试、单步跳出 | F10, F11, Shift+F11 | Debug: Step Over, Debug: Step Into, Debug: Step Out |
| 停止调试 | Shift+F5 | Debug: Stop |
| 运行生成任务、运行任意任务 | Ctrl+Shift+B | Tasks: Run Build Task, Tasks: Run Task |
| 设置 | Ctrl+, | Preferences: Open Settings |
| 键盘快捷方式 | Ctrl+K Ctrl+S | Preferences: Open Keyboard Shortcuts |
| 颜色主题 | Ctrl+K Ctrl+T | Preferences: Color Theme |
| Markdown 预览、在侧边打开预览 | Ctrl+Shift+V, Ctrl+K V | Markdown: Open Preview, Markdown: Open Preview to the Side |
| 更改显示语言 | | Configure Display Language |
| 扩展 | Ctrl+Shift+X | View: Show Extensions |
| 代理 | Ctrl+Alt+I | Agents: Open Chat |
| 退出 | Ctrl+Q | Quit |

在 Go to File 中，输入 `>` 可以查看命令，输入 `@` 可以查看文件中的符号。

在 Go to File 中输入 `#` 可在整个工作区搜索符号。单击行旁的灯泡可打开快速修复菜单。对其他文件的文本更改会显示在未保存的选项卡中。创建、重命名和删除文件会立即生效。

在源代码管理中，打开更改可比较索引与工作树，包括未保存的编辑。打开暂存的更改可比较 HEAD 与索引。比较视图为只读。按 Enter 在编辑器中打开所选行。每侧最多支持 2 MiB、100,000 行 UTF-8 文本。`∅` 表示文件末尾没有换行符。

## 配置

vstui 读取 VS Code 的文件格式（带注释的 JSON）。

| 文件 | 位置 |
| --- | --- |
| 用户设置 | `~/.config/vstui/settings.json` |
| 键盘快捷方式 | `~/.config/vstui/keybindings.json` |
| 用户代码片段 | `~/.config/vstui/snippets/<language>.json`, `~/.config/vstui/snippets/*.code-snippets` |
| 受信任的文件夹 | `~/.config/vstui/trusted-folders.json` |
| 显示语言 | `~/.config/vstui/argv.json` (`"locale": "ko"`) |
| 命令历史记录 | `~/.config/vstui/command-history.json` |
| 工作区设置 | `.vscode/settings.json`, `.vstui/settings.json`（两者都存在时，以后者为准） |
| 任务 | `.vscode/tasks.json`, `.vstui/tasks.json` |
| 启动配置 | `.vscode/launch.json`, `.vstui/launch.json` |
| 工作区代码片段 | `.vscode/*.code-snippets` |
| 扩展 | `~/.vstui/extensions/` |

用户文件夹是 `$VSTUI_CONFIG_DIR`。如果未设置，则为 `$XDG_CONFIG_HOME/vstui`；再没有，则为 `~/.config/vstui`。

`settings.json` 示例：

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

用于选择要运行的程序的设置（语言服务器、调试适配器、终端 shell、ssh、代理），以及会更改安全设置的设置，只在用户设置中有效。克隆的仓库无法设置它们。

环境变量：

| 变量 | 用途 |
| --- | --- |
| `VSTUI_SERVER` | `vstui-server` 二进制文件的路径。 |
| `VSTUI_ICONS` | `nerd`：一个单元格宽的 Nerd Font 图标。`unicode`：普通符号。默认情况下，只要终端能够绘制，活动栏就会显示图标图片。 |
| `VSTUI_CONFIG_DIR` | 用户 `settings.json` 所在的文件夹（默认为 `~/.config/vstui`）。 |
| `VSTUI_EXTENSIONS_DIR` | 已安装扩展所在的文件夹（默认为 `~/.vstui/extensions`）。 |

## 屏幕截图

![显示资源管理器、编辑器中的 Rust 文件和状态栏的 vstui](../images/editor.svg)

命令面板 (Ctrl+Shift+P)：

![显示与“toggle”匹配的命令及其按键的命令面板](../images/command-palette.svg)

跨文件搜索 (Ctrl+Shift+F)：

![显示“counts”在五个文件中的匹配项的搜索视图](../images/search.svg)

源代码管理 (Ctrl+Shift+G)，以及装订线中的更改标记：

![显示一个已暂存的文件、两处更改和一条提交消息的源代码管理视图](../images/source-control.svg)

集成终端 (Ctrl+\`)：

![编辑器下方显示 git log 和 ls 的终端](../images/terminal.svg)

在侧边打开的 Markdown 预览 (Ctrl+K V)：

![编辑器中的 README 及其在侧边的预览，其中有代码块、表格和任务列表](../images/markdown-preview.svg)

使用 Light Modern 主题的设置 (Ctrl+,)：

![筛选为编辑器设置的设置视图，使用 Light Modern 主题](../images/settings-light.svg)

## 开发

```sh
bun run dev              # builds the debug server, then opens the repository folder in vstui
bun run dev ~/project    # the same, with another folder
```

CI 运行的检查：

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo build -p vstui-server
cargo test --workspace
bun run typecheck
bun test --timeout 30000 packages/ui
```

UI 测试会启动调试服务器，因此请先构建它。`bun run test` 会运行构建和两个测试套件。

要用真实的应用重新生成 `docs/images` 中的屏幕截图，请运行 `bun run screenshots`。它使用临时文件夹中的示例项目，绝不会读取你自己的设置。

项目结构：

- `crates/core`：文本缓冲区、文档、撤消、语法高亮、搜索和 diff。
- `crates/protocol`：服务器和 UI 的 JSON-RPC 类型。
- `crates/server`：`vstui-server` 二进制文件（文件、git、设置、语言服务器、终端、调试适配器、任务）。
- `packages/ui`：终端 UI（Bun 和 [OpenTUI](https://github.com/anomalyco/opentui)）。
- `packages/protocol`：由 `crates/protocol` 生成的 TypeScript 类型。

## 许可证

MIT。活动栏图标是 [Codicons](../../packages/ui/assets/icons/README.md) (CC BY 4.0)。内置的颜色主题来自 VS Code ([MIT](../../packages/ui/themes/LICENSE.txt))。
