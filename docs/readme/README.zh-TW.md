# vstui

一款在終端機中執行、使用方式與 VS Code 相同的程式碼編輯器：命令、按鍵、設定檔和佈景主題都與 VS Code 一致。

[English](../../README.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · **繁體中文** · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Italiano](README.it.md) · [Português (Brasil)](README.pt-BR.md) · [Русский](README.ru.md) · [Türkçe](README.tr.md) · [Polski](README.pl.md) · [Čeština](README.cs.md) · [Magyar](README.hu.md)

![vstui · 對話 · Git](../images/workspace.svg)

## 功能

- **工作台**：檔案總管、編輯器索引標籤、Go to File (Ctrl+P)、命令選擇區 (Ctrl+Shift+P、F1) 和狀態列。也可以使用滑鼠。
- **編輯**：多重游標、復原與取消復原、在檔案中尋找與取代（區分大小寫、全字拼寫相符、規則運算式）、跨檔案搜尋與取代。
- **摺疊、大綱和階層連結**：摺疊程式碼區塊 (範圍來自語言伺服器，否則依縮排和 `#region` 標記)；在檔案總管的大綱區段顯示檔案的符號；在編輯器上方顯示階層連結列。
- **語法醒目提示**：透過 tree-sitter 為 Rust、TypeScript、JavaScript 和 JSON 提供語法醒目提示。
- **語言功能**：由語言伺服器 (LSP) 提供。支援暫留提示、程式碼完成、移至定義、參考、重新命名、格式化、符號和問題。如果 PATH 中有 rust-analyzer、typescript-language-server、pyright、gopls、clangd 和 vscode-json-language-server，vstui 會啟動它們。你也可以新增其他語言伺服器。
- **原始檔控制** (git)：變更、暫存、取消暫存、捨棄變更、提交、狀態列中的分支，以及編輯器邊框中的變更標記。
- **整合式終端**：顯示在面板中，可以開啟多個終端機。
- **執行與偵錯**：使用偵錯配接器 (DAP) 和 `launch.json`。支援中斷點、逐步執行、呼叫堆疊、變數、監看式和偵錯主控台。預設配接器為 lldb-dap、debugpy 和 dlv。
- **工作**：執行 `tasks.json` 中的工作（Run Task、Run Build Task），支援 `$tsc` 和 `$rustc` 等問題比對器。
- **程式碼片段**：使用 VS Code 的格式，分為使用者程式碼片段和工作區程式碼片段。
- **設定**：可在設定檢視和 `settings.json` 中修改，分為使用者設定和工作區設定（也會讀取 `.vscode/settings.json`）。
- **鍵盤快速鍵**：在 `keybindings.json` 中定義，支援 `when` 子句。另有鍵盤快速鍵編輯器。
- **色彩佈景主題**：Dark Modern、Light Modern、Dark+、Light+、Dark (Visual Studio)、Light (Visual Studio)、Dark High Contrast，以及延伸模組提供的佈景主題。
- **延伸模組**：從 Open VSX 或 VSIX 檔案安裝。vstui 使用 `vscode` API 的一個子集（命令、設定、狀態列項目、輸出通道和語言提供者）來執行 VS Code 延伸模組。不支援 Webview、樹狀檢視和自訂編輯器。
- **Remote-SSH**：開啟另一部電腦上的資料夾。vstui 會在那部電腦上安裝自己的伺服器。
- **工作區信任**：在你信任某個資料夾之前，該資料夾中的任何內容都不會執行。語言伺服器會等待，工作和偵錯工作階段會先詢問你。
- **代理程式檢視**：與以命令列程式形式執行的程式碼代理程式聊天（設定 `agents.provider`）。
- **Markdown 預覽** (Ctrl+Shift+V、Ctrl+K V)：支援 `markdown.*` 設定。
- **顯示語言**：除英文外，還支援與 VS Code 語言套件相同的 14 種介面語言 (Configure Display Language、`--locale`)。

## 需求

- macOS 或 Linux。
- [Bun](https://bun.sh)（CI 使用 Bun 1.4.5 進行測試）。
- [Rust](https://www.rust-lang.org/tools/install)，stable 工具鏈（這些 crate 使用 edition 2024）。
- git：原始檔控制需要它。
- ssh：Remote-SSH 需要它。
- 支援全彩 (true color) 的終端機。建議：
  - **Kitty 鍵盤通訊協定**（Ghostty、Kitty、WezTerm、foot 等）。Ctrl+Shift+P、Ctrl+, 和 Ctrl+\` 等按鍵需要它。如果沒有該通訊協定，請按 F1：命令選擇區可以執行所有命令。
  - **Kitty 圖形通訊協定或 Sixel**：活動列圖示和 Markdown 預覽中的圖片需要它。其他終端機會顯示一個儲存格寬的圖示。
  - **Nerd Font**：狀態列中的圖示需要它。如果沒有，請設定 `VSTUI_ICONS=unicode`。
- 選用：PATH 中的語言伺服器和偵錯配接器。

## 安裝

從原始碼建置：

```sh
git clone https://github.com/SteelCrab/vstui.git
cd vstui
bun install
cargo build --release -p vstui-server
```

若要取得 `vstui` 命令，請連結 UI 套件：

```sh
cd packages/ui
bun link
```

此命令會把 `vstui` 放入 Bun 的全域 bin 資料夾（預設是 `~/.bun/bin`，執行 `bun pm bin -g` 可以印出該路徑）。該資料夾必須在 PATH 中。若要移除這個命令，請在 `packages/ui` 中執行 `bun unlink`。

## 執行

```sh
vstui                    # the current folder
vstui ~/projects/app     # a folder
vstui src/main.rs        # a file and its folder
vstui --locale ja        # the UI in Japanese for this run
vstui --diff old.rs new.rs
vstui --help
```

如果沒有執行 `bun link`，請在存放庫資料夾中執行進入點檔案：

```sh
bun packages/ui/src/main.ts [folder | file]
```

尚不存在的檔案會在你儲存時建立。

UI 會啟動伺服器 `vstui-server`。它依下列順序尋找伺服器：`$VSTUI_SERVER`、`target/debug/vstui-server`、`target/release/vstui-server`（在存放庫中）。如果兩種建置都存在，則使用偵錯建置。

### 另一部電腦上的資料夾 (Remote-SSH)

```sh
vstui --remote ssh-remote+devbox ~/projects/app
vstui --remote ssh-remote+dev@192.0.2.10 /srv/app
vstui --folder-uri vscode-remote://ssh-remote+devbox/home/dev/app
```

- 主機使用 `ssh` 接受的寫法：`user@host`，或 SSH 設定中的某個 `Host`。
- ssh 必須能在不提示輸入密碼的情況下登入（使用金鑰或 SSH 代理程式）。
- 如果不指定遠端資料夾，則會開啟遠端的主目錄。
- 如果主機上沒有 `vstui-server` 或版本不同，vstui 會把自己的 `vstui-server` 複製到主機的 `~/.vstui/bin/vstui-server`。當主機的作業系統和 CPU 類型與你的電腦相同時，這種方式有效。否則，請把相符的建置放在該路徑下（設定 `remote.SSH.serverPath`）。
- 在應用程式中，請使用命令選擇區中的 **Remote-SSH: Connect to Host...**，或者按一下狀態列左側的遠端圖示。

## 使用方式

vstui 使用 VS Code 的命令名稱，以及它在 Linux 和 Windows 上的預設按鍵（使用 Ctrl）。如果你的終端機會傳送 Cmd 鍵（Kitty 鍵盤通訊協定），可以用 Cmd 取代 Ctrl。所有命令都在命令選擇區中：按 F1 或 Ctrl+Shift+P，然後輸入命令名稱的一部分。命令選擇區會先列出最近使用的命令，並且只列出目前可用的命令 (VS Code 的 `when` 子句)。Clear Command History 會清除此清單。

| 操作 | 按鍵 | 選擇區中的命令 |
| --- | --- | --- |
| 對話 | Ctrl+L | Agents: Workspace |
| 代理程式 | Ctrl+U | Agents: Provider |
| 新增聊天 | Ctrl+N | Agents: New Chat |
| 對話清單 | Ctrl+R | Agents: Chats |
| 變更 | Ctrl+G | Git: Changes |
| 依名稱開啟檔案 | Ctrl+P | Go to File |
| 執行任意命令 | Ctrl+Shift+P, F1 | Show All Commands |
| 儲存 | Ctrl+S | File: Save |
| 關閉編輯器 | Ctrl+W | View: Close Editor |
| 下一個或上一個編輯器 | Ctrl+PageDown, Ctrl+PageUp | View: Next Editor, View: Previous Editor |
| 在檔案中尋找、取代 | Ctrl+F, Ctrl+H | Find, Replace |
| 在所有檔案中搜尋 | Ctrl+Shift+F | Search: Find in Files |
| 檔案總管 | Ctrl+Shift+E | View: Show Explorer |
| 原始檔控制 | Ctrl+Shift+G | View: Show Source Control |
| 顯示或隱藏側邊欄 | Ctrl+B | View: Toggle Sidebar |
| 在側邊欄和編輯器之間切換 | Ctrl+E | View: Focus into Primary Side Bar |
| 終端機 | Ctrl+\` | View: Toggle Terminal |
| 新增終端機 | Ctrl+Shift+\` | Terminal: Create New Terminal |
| 問題 | Ctrl+Shift+M | View: Toggle Problems |
| 移至定義、參考 | F12, Shift+F12 | Go to Definition, Go to References |
| 重新命名符號 | F2 | Rename Symbol |
| 顯示程式碼完成 | Ctrl+Space | Trigger Suggest |
| 格式化檔案 | Shift+Alt+F | Format Document |
| 快速修正 | Ctrl+. | Quick Fix... |
| 自動修正 | Shift+Alt+. | Auto Fix... |
| 重構 | Ctrl+Shift+R | Refactor... |
| 原始程式碼動作 |  | Source Action... |
| 組織匯入 | Shift+Alt+O | Organize Imports |
| 全部修正 |  | Fix All |
| 觸發參數提示 | Ctrl+Shift+Space | Trigger Parameter Hints |
| 移至下一個反白顯示的符號 | F7 | Go to Next Symbol Highlight |
| 移至上一個反白顯示的符號 | Shift+F7 | Go to Previous Symbol Highlight |
| 移至工作區中的符號 | Ctrl+T | Go to Symbol in Workspace... |
| 展開選取範圍 | Shift+Alt+Right | Expand Selection |
| 縮小選取範圍 | Shift+Alt+Left | Shrink Selection |
| 格式化選取範圍 | Ctrl+K Ctrl+F | Format Selection |
| 將使用中檔案與其他檔案比較... |  | File: Compare Active File With... |
| 將使用中檔案與已儲存的檔案比較 | Ctrl+K D | File: Compare Active File with Saved |
| 選取以進行比較 |  | File: Select for Compare |
| 與選取的項目比較 |  | File: Compare with Selected |
| 移至下一個變更 | N | Go to Next Change |
| 移至上一個變更 | P | Go to Previous Change |
| 切換行內檢視 | Tab | Diff Editor: Toggle Inline View |
| 開啟檔案 | Enter | Git: Open File |
| 在上方或下方新增游標 | Ctrl+Alt+Up, Ctrl+Alt+Down | Edit: Add Cursor Above, Edit: Add Cursor Below |
| 摺疊、展開程式碼區塊 | Ctrl+Shift+[, Ctrl+Shift+] | Fold, Unfold |
| 全部摺疊、全部展開 | Ctrl+K Ctrl+0, Ctrl+K Ctrl+J | Fold All, Unfold All |
| 在階層連結中移至檔案或符號 | Ctrl+Shift+. | Focus and Select Breadcrumbs |
| 開始偵錯、繼續 | F5 | Debug: Start Debugging, Debug: Continue |
| 切換中斷點 | F9 | Debug: Toggle Breakpoint |
| 逐程序、逐步執行、跳離 | F10, F11, Shift+F11 | Debug: Step Over, Debug: Step Into, Debug: Step Out |
| 停止偵錯 | Shift+F5 | Debug: Stop |
| 執行建置工作、執行任意工作 | Ctrl+Shift+B | Tasks: Run Build Task, Tasks: Run Task |
| 設定 | Ctrl+, | Preferences: Open Settings |
| 鍵盤快速鍵 | Ctrl+K Ctrl+S | Preferences: Open Keyboard Shortcuts |
| 色彩佈景主題 | Ctrl+K Ctrl+T | Preferences: Color Theme |
| Markdown 預覽、在側邊開啟預覽 | Ctrl+Shift+V, Ctrl+K V | Markdown: Open Preview, Markdown: Open Preview to the Side |
| 變更顯示語言 | | Configure Display Language |
| 延伸模組 | Ctrl+Shift+X | View: Show Extensions |
| 代理程式 | Ctrl+Alt+I | Agents: Open Chat |
| 結束 | Ctrl+Q | Quit |

在 Go to File 中，輸入 `>` 可以查看命令，輸入 `@` 可以查看檔案中的符號。

在 Go to File 中輸入 `#` 可搜尋整個工作區的符號。按一下行旁的燈泡即可開啟快速修正。其他檔案的文字變更會顯示在尚未儲存的索引標籤中。建立、重新命名與刪除檔案會立即生效。

在原始檔控制中，開啟變更可比較索引與工作樹，包括未儲存的編輯。開啟暫存的變更可比較 HEAD 與索引。比較檢視為唯讀。按 Enter 在編輯器中開啟選取的行。每側最多支援 2 MiB、100,000 行 UTF-8 文字。`∅` 表示檔案結尾沒有換行字元。

## 設定檔

vstui 讀取 VS Code 的檔案格式（可含註解的 JSON）。

| 檔案 | 位置 |
| --- | --- |
| 使用者設定 | `~/.config/vstui/settings.json` |
| 鍵盤快速鍵 | `~/.config/vstui/keybindings.json` |
| 使用者程式碼片段 | `~/.config/vstui/snippets/<language>.json`, `~/.config/vstui/snippets/*.code-snippets` |
| 信任的資料夾 | `~/.config/vstui/trusted-folders.json` |
| 顯示語言 | `~/.config/vstui/argv.json` (`"locale": "ko"`) |
| 命令歷程記錄 | `~/.config/vstui/command-history.json` |
| 工作區設定 | `.vscode/settings.json`, `.vstui/settings.json`（兩者都存在時，以後者為準） |
| 工作 | `.vscode/tasks.json`, `.vstui/tasks.json` |
| 啟動設定 | `.vscode/launch.json`, `.vstui/launch.json` |
| 工作區程式碼片段 | `.vscode/*.code-snippets` |
| 延伸模組 | `~/.vstui/extensions/` |

使用者資料夾是 `$VSTUI_CONFIG_DIR`。如果未設定，則為 `$XDG_CONFIG_HOME/vstui`；再沒有，則為 `~/.config/vstui`。

`settings.json` 範例：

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

用於選擇要執行的程式的設定（語言伺服器、偵錯配接器、終端機 shell、ssh、代理程式），以及會變更安全性設定的設定，只在使用者設定中有效。複製下來的存放庫無法設定它們。

環境變數：

| 變數 | 用途 |
| --- | --- |
| `VSTUI_SERVER` | `vstui-server` 二進位檔的路徑。 |
| `VSTUI_ICONS` | `nerd`：一個儲存格寬的 Nerd Font 圖示。`unicode`：一般符號。預設情況下，只要終端機能夠繪製，活動列就會顯示圖示圖片。 |
| `VSTUI_CONFIG_DIR` | 使用者 `settings.json` 所在的資料夾（預設為 `~/.config/vstui`）。 |
| `VSTUI_EXTENSIONS_DIR` | 已安裝延伸模組所在的資料夾（預設為 `~/.vstui/extensions`）。 |

## 螢幕擷圖

![顯示檔案總管、編輯器中的 Rust 檔案和狀態列的 vstui](../images/editor.svg)

命令選擇區 (Ctrl+Shift+P)：

![顯示與「toggle」相符的命令及其按鍵的命令選擇區](../images/command-palette.svg)

跨檔案搜尋 (Ctrl+Shift+F)：

![顯示「counts」在五個檔案中的相符項目的搜尋檢視](../images/search.svg)

原始檔控制 (Ctrl+Shift+G)，以及邊框中的變更標記：

![顯示一個已暫存的檔案、兩項變更和一則提交訊息的原始檔控制檢視](../images/source-control.svg)

整合式終端 (Ctrl+\`)：

![編輯器下方顯示 git log 和 ls 的終端機](../images/terminal.svg)

在側邊開啟的 Markdown 預覽 (Ctrl+K V)：

![編輯器中的 README 及其在側邊的預覽，其中有程式碼區塊、表格和工作清單](../images/markdown-preview.svg)

使用 Light Modern 佈景主題的設定 (Ctrl+,)：

![篩選為編輯器設定的設定檢視，使用 Light Modern 佈景主題](../images/settings-light.svg)

## 開發

```sh
bun run dev              # builds the debug server, then opens the repository folder in vstui
bun run dev ~/project    # the same, with another folder
```

CI 執行的檢查：

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo build -p vstui-server
cargo test --workspace
bun run typecheck
bun test --timeout 30000 packages/ui
```

UI 測試會啟動偵錯伺服器，因此請先建置它。`bun run test` 會執行建置和兩個測試套件。

若要用真實的應用程式重新產生 `docs/images` 中的螢幕擷圖，請執行 `bun run screenshots`。它使用暫存資料夾中的範例專案，絕不會讀取你自己的設定。

專案結構：

- `crates/core`：文字緩衝區、文件、復原、語法醒目提示、搜尋和 diff。
- `crates/protocol`：伺服器和 UI 的 JSON-RPC 型別。
- `crates/server`：`vstui-server` 二進位檔（檔案、git、設定、語言伺服器、終端機、偵錯配接器、工作）。
- `packages/ui`：終端機 UI（Bun 和 [OpenTUI](https://github.com/anomalyco/opentui)）。
- `packages/protocol`：由 `crates/protocol` 產生的 TypeScript 型別。

## 授權

MIT。活動列圖示是 [Codicons](../../packages/ui/assets/icons/README.md) (CC BY 4.0)。內建的色彩佈景主題來自 VS Code ([MIT](../../packages/ui/themes/LICENSE.txt))。
