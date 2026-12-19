# vstui

VS Code のように動作するターミナル用のコード エディターです。コマンド、キー、設定ファイル、テーマが VS Code と同じです。

[English](../../README.md) · [한국어](README.ko.md) · **日本語** · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Italiano](README.it.md) · [Português (Brasil)](README.pt-BR.md) · [Русский](README.ru.md) · [Türkçe](README.tr.md) · [Polski](README.pl.md) · [Čeština](README.cs.md) · [Magyar](README.hu.md)

![vstui · チャット · Git](../images/workspace.svg)

## 機能

- **ワークベンチ**: エクスプローラー、エディターのタブ、Go to File (Ctrl+P)、コマンド パレット (Ctrl+Shift+P、F1)、ステータス バー。マウスも使えます。
- **編集**: マルチ カーソル、元に戻すとやり直し、ファイル内の検索と置換 (大文字と小文字の区別、単語単位、正規表現)、複数ファイルの検索と置換。
- **折りたたみ、アウトライン、階層リンク**: コードのブロックを折りたたみます (言語サーバーの範囲、なければインデントと `#region` マーカー)。エクスプローラーのアウトライン セクションにファイルのシンボルを表示し、エディターの上に階層リンクのバーを表示します。
- **構文の強調表示**: Rust、TypeScript、JavaScript、JSON を tree-sitter で強調表示します。
- **言語機能**: 言語サーバー (LSP) が提供します。ホバー、入力候補、定義へ移動、参照、名前の変更、書式設定、シンボル、問題に対応しています。rust-analyzer、typescript-language-server、pyright、gopls、clangd、vscode-json-language-server が PATH にあると、vstui がそれらを起動します。ほかの言語サーバーも追加できます。
- **ソース管理** (git): 変更、ステージ、ステージ解除、破棄、コミット、ステータス バーのブランチ、エディターの余白の変更マーク。
- **統合ターミナル**: パネルに表示されます。ターミナルを複数開けます。
- **実行とデバッグ**: デバッグ アダプター (DAP) と `launch.json` を使います。ブレークポイント、ステップ実行、呼び出し履歴、変数、ウォッチ、デバッグ コンソールに対応しています。既定のアダプターは lldb-dap、debugpy、dlv です。
- **タスク**: `tasks.json` のタスクを実行します (Run Task、Run Build Task)。`$tsc` や `$rustc` などの問題マッチャーに対応しています。
- **スニペット**: VS Code の形式です。ユーザー用とワークスペース用があります。
- **設定**: 設定ビューと `settings.json` で変更します。ユーザー設定とワークスペース設定があります (`.vscode/settings.json` も読み込みます)。
- **キーボード ショートカット**: `keybindings.json` で `when` 句と共に定義します。キーボード ショートカット エディターもあります。
- **配色テーマ**: Dark Modern、Light Modern、Dark+、Light+、Dark (Visual Studio)、Light (Visual Studio)、Dark High Contrast、および拡張機能が提供するテーマ。
- **拡張機能**: Open VSX または VSIX ファイルからインストールします。vstui は `vscode` API の一部 (コマンド、設定、ステータス バー項目、出力チャネル、言語プロバイダー) を使って VS Code の拡張機能を実行します。Webview、ツリー ビュー、カスタム エディターには対応していません。
- **Remote-SSH**: 別のマシン上のフォルダーを開きます。vstui がそのマシンに自身のサーバーをインストールします。
- **ワークスペースの信頼**: フォルダーを信頼するまで、そのフォルダーの内容は何も実行されません。言語サーバーは待機します。タスクとデバッグ セッションは先に確認を求めます。
- **エージェント ビュー**: コマンド ライン プログラムとして動作するコーディング エージェントとチャットします (設定 `agents.provider`)。
- **Markdown プレビュー** (Ctrl+Shift+V、Ctrl+K V): `markdown.*` 設定に対応しています。
- **表示言語**: 英語のほか、VS Code の言語パックと同じ 14 言語で UI を表示します (Configure Display Language、`--locale`)。

## 要件

- macOS または Linux。
- [Bun](https://bun.sh) (CI は Bun 1.4.5 でテストします)。
- [Rust](https://www.rust-lang.org/tools/install) の stable ツールチェーン (クレートは edition 2024 を使います)。
- git: ソース管理に必要です。
- ssh: Remote-SSH に必要です。
- トゥルー カラー対応のターミナル。推奨事項:
  - **Kitty キーボード プロトコル** (Ghostty、Kitty、WezTerm、foot など)。Ctrl+Shift+P、Ctrl+, 、Ctrl+\` などのキーに必要です。このプロトコルがない場合は F1 を押してください。コマンド パレットですべてのコマンドを実行できます。
  - **Kitty グラフィックスまたは Sixel**: アクティビティ バーのアイコンと、Markdown プレビューの画像に必要です。ほかのターミナルでは 1 セル幅のアイコンが表示されます。
  - **Nerd Font**: ステータス バーのアイコンに必要です。ない場合は `VSTUI_ICONS=unicode` を設定してください。
- 任意: PATH 上の言語サーバーとデバッグ アダプター。

## インストール

ソースからビルドします:

```sh
git clone https://github.com/SteelCrab/vstui.git
cd vstui
bun install
cargo build --release -p vstui-server
```

`vstui` コマンドを使うには、UI パッケージをリンクします:

```sh
cd packages/ui
bun link
```

このコマンドは `vstui` を Bun のグローバル bin フォルダーに置きます (既定は `~/.bun/bin` で、`bun pm bin -g` でパスを確認できます)。このフォルダーが PATH に含まれている必要があります。コマンドを削除するには、`packages/ui` で `bun unlink` を実行してください。

## 実行

```sh
vstui                    # the current folder
vstui ~/projects/app     # a folder
vstui src/main.rs        # a file and its folder
vstui --locale ja        # the UI in Japanese for this run
vstui --diff old.rs new.rs
vstui --help
```

`bun link` をしていない場合は、リポジトリのフォルダーからエントリ ファイルを実行します:

```sh
bun packages/ui/src/main.ts [folder | file]
```

まだ存在しないファイルは、保存するときに作成されます。

UI はサーバー `vstui-server` を起動します。UI は次の順序でサーバーを探します: `$VSTUI_SERVER`、`target/debug/vstui-server`、`target/release/vstui-server` (リポジトリ内)。両方のビルドがある場合は、デバッグ ビルドを使います。

### 別のマシン上のフォルダー (Remote-SSH)

```sh
vstui --remote ssh-remote+devbox ~/projects/app
vstui --remote ssh-remote+dev@192.0.2.10 /srv/app
vstui --folder-uri vscode-remote://ssh-remote+devbox/home/dev/app
```

- ホストは `ssh` が受け付ける形式で指定します: `user@host`、または SSH 構成の `Host`。
- ssh がパスワードの入力なしでログインできる必要があります (キーまたは SSH エージェント)。
- リモート フォルダーを指定しない場合は、リモートのホーム フォルダーが開きます。
- ホストにサーバーがない場合、またはバージョンが異なる場合、vstui は自身の `vstui-server` をホストの `~/.vstui/bin/vstui-server` にコピーします。この方法は、ホストの OS と CPU の種類が自分のマシンと同じ場合に動作します。そうでない場合は、対応するビルドをそのパスに置いてください (設定 `remote.SSH.serverPath`)。
- アプリでは、コマンド パレットの **Remote-SSH: Connect to Host...** を使うか、ステータス バーの左端にあるリモート アイコンをクリックしてください。

## 使い方

vstui は VS Code のコマンド名と、Linux と Windows 向けの既定のキー (Ctrl を使用) を採用しています。ターミナルが Cmd キーを送信する場合 (Kitty キーボード プロトコル)、Ctrl の代わりに Cmd を使えます。すべてのコマンドはコマンド パレットにあります。F1 または Ctrl+Shift+P を押して、コマンド名の一部を入力してください。パレットには最近使用したコマンドが先に表示され、今使えるコマンドだけが表示されます (VS Code の `when` 句)。Clear Command History でこの一覧を消去します。

| 操作 | キー | パレットのコマンド |
| --- | --- | --- |
| チャット | Ctrl+L | Agents: Workspace |
| エージェント | Ctrl+U | Agents: Provider |
| 新しいチャット | Ctrl+N | Agents: New Chat |
| チャット一覧 | Ctrl+R | Agents: Chats |
| 変更 | Ctrl+G | Git: Changes |
| 名前でファイルを開く | Ctrl+P | Go to File |
| 任意のコマンドを実行 | Ctrl+Shift+P, F1 | Show All Commands |
| 保存 | Ctrl+S | File: Save |
| エディターを閉じる | Ctrl+W | View: Close Editor |
| 次または前のエディター | Ctrl+PageDown, Ctrl+PageUp | View: Next Editor, View: Previous Editor |
| ファイル内の検索、置換 | Ctrl+F, Ctrl+H | Find, Replace |
| すべてのファイルを検索 | Ctrl+Shift+F | Search: Find in Files |
| エクスプローラー | Ctrl+Shift+E | View: Show Explorer |
| ソース管理 | Ctrl+Shift+G | View: Show Source Control |
| サイド バーの表示と非表示 | Ctrl+B | View: Toggle Sidebar |
| サイド バーとエディターの間を移動 | Ctrl+E | View: Focus into Primary Side Bar |
| ターミナル | Ctrl+\` | View: Toggle Terminal |
| 新しいターミナル | Ctrl+Shift+\` | Terminal: Create New Terminal |
| 問題 | Ctrl+Shift+M | View: Toggle Problems |
| 定義へ移動、参照へ移動 | F12, Shift+F12 | Go to Definition, Go to References |
| シンボルの名前を変更 | F2 | Rename Symbol |
| 入力候補を表示 | Ctrl+Space | Trigger Suggest |
| ファイルを整形 | Shift+Alt+F | Format Document |
| クイック フィックス | Ctrl+. | Quick Fix... |
| 自動修正 | Shift+Alt+. | Auto Fix... |
| リファクター | Ctrl+Shift+R | Refactor... |
| ソース アクション |  | Source Action... |
| インポートを整理 | Shift+Alt+O | Organize Imports |
| すべて修正 |  | Fix All |
| パラメーター ヒントをトリガー | Ctrl+Shift+Space | Trigger Parameter Hints |
| 次のシンボルの強調表示に移動 | F7 | Go to Next Symbol Highlight |
| 前のシンボルの強調表示に移動 | Shift+F7 | Go to Previous Symbol Highlight |
| ワークスペース内のシンボルへ移動 | Ctrl+T | Go to Symbol in Workspace... |
| 選択範囲を拡張 | Shift+Alt+Right | Expand Selection |
| 選択範囲を縮小 | Shift+Alt+Left | Shrink Selection |
| 選択範囲のフォーマット | Ctrl+K Ctrl+F | Format Selection |
| アクティブ ファイルの比較対象を選択... |  | File: Compare Active File With... |
| アクティブ ファイルを保存済みファイルと比較 | Ctrl+K D | File: Compare Active File with Saved |
| 比較対象に選択 |  | File: Select for Compare |
| 選択項目と比較 |  | File: Compare with Selected |
| 次の変更に移動 | N | Go to Next Change |
| 前の変更に移動 | P | Go to Previous Change |
| インライン表示の切り替え | Tab | Diff Editor: Toggle Inline View |
| ファイルを開く | Enter | Git: Open File |
| 上または下にカーソルを追加 | Ctrl+Alt+Up, Ctrl+Alt+Down | Edit: Add Cursor Above, Edit: Add Cursor Below |
| ブロックの折りたたみ、展開 | Ctrl+Shift+[, Ctrl+Shift+] | Fold, Unfold |
| すべて折りたたみ、すべて展開 | Ctrl+K Ctrl+0, Ctrl+K Ctrl+J | Fold All, Unfold All |
| 階層リンクからファイルやシンボルに移動 | Ctrl+Shift+. | Focus and Select Breadcrumbs |
| デバッグの開始、続行 | F5 | Debug: Start Debugging, Debug: Continue |
| ブレークポイントの切り替え | F9 | Debug: Toggle Breakpoint |
| ステップ オーバー、ステップ イン、ステップ アウト | F10, F11, Shift+F11 | Debug: Step Over, Debug: Step Into, Debug: Step Out |
| デバッグの停止 | Shift+F5 | Debug: Stop |
| ビルド タスクの実行、任意のタスクの実行 | Ctrl+Shift+B | Tasks: Run Build Task, Tasks: Run Task |
| 設定 | Ctrl+, | Preferences: Open Settings |
| キーボード ショートカット | Ctrl+K Ctrl+S | Preferences: Open Keyboard Shortcuts |
| 配色テーマ | Ctrl+K Ctrl+T | Preferences: Color Theme |
| Markdown プレビュー、横にプレビュー | Ctrl+Shift+V, Ctrl+K V | Markdown: Open Preview, Markdown: Open Preview to the Side |
| 表示言語の変更 | | Configure Display Language |
| 拡張機能 | Ctrl+Shift+X | View: Show Extensions |
| エージェント | Ctrl+Alt+I | Agents: Open Chat |
| 終了 | Ctrl+Q | Quit |

Go to File で `>` を入力するとコマンドが、`@` を入力するとファイルのシンボルが表示されます。

Go to File で `#` を入力すると、ワークスペースのシンボルを検索できます。行の横の電球をクリックするとクイック フィックスが開きます。ほかのファイルへのテキスト変更は未保存のタブに表示されます。ファイルの作成、名前変更、削除はすぐにディスクに反映されます。

ソース管理の変更では、インデックスと作業ツリーを比較します。未保存の編集も含まれます。ステージされている変更では、HEAD とインデックスを比較します。比較画面は読み取り専用です。Enter で選択した行をエディターで開きます。各ファイルは UTF-8 テキストで最大 2 MiB、100,000 行までです。`∅` は末尾に改行がないことを示します。

## 構成

vstui は VS Code のファイル形式 (コメントを書ける JSON) を読み込みます。

| ファイル | 場所 |
| --- | --- |
| ユーザー設定 | `~/.config/vstui/settings.json` |
| キーボード ショートカット | `~/.config/vstui/keybindings.json` |
| ユーザー スニペット | `~/.config/vstui/snippets/<language>.json`, `~/.config/vstui/snippets/*.code-snippets` |
| 信頼するフォルダー | `~/.config/vstui/trusted-folders.json` |
| 表示言語 | `~/.config/vstui/argv.json` (`"locale": "ko"`) |
| コマンド履歴 | `~/.config/vstui/command-history.json` |
| ワークスペース設定 | `.vscode/settings.json`, `.vstui/settings.json` (両方ある場合はこちらが優先されます) |
| タスク | `.vscode/tasks.json`, `.vstui/tasks.json` |
| 起動構成 | `.vscode/launch.json`, `.vstui/launch.json` |
| ワークスペース スニペット | `.vscode/*.code-snippets` |
| 拡張機能 | `~/.vstui/extensions/` |

ユーザー フォルダーは `$VSTUI_CONFIG_DIR` です。これがない場合は `$XDG_CONFIG_HOME/vstui`、それもない場合は `~/.config/vstui` です。

`settings.json` の例:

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

実行するプログラムを選ぶ設定 (言語サーバー、デバッグ アダプター、ターミナルのシェル、ssh、エージェント) と、セキュリティ設定を変更する設定は、ユーザー設定でのみ動作します。クローンしたリポジトリはこれらを設定できません。

環境変数:

| 変数 | 用途 |
| --- | --- |
| `VSTUI_SERVER` | `vstui-server` バイナリのパス。 |
| `VSTUI_ICONS` | `nerd`: 1 セル幅の Nerd Font アイコン。`unicode`: 通常の記号。既定では、ターミナルが描画できる場合にアクティビティ バーにアイコン画像を表示します。 |
| `VSTUI_CONFIG_DIR` | ユーザーの `settings.json` があるフォルダー (既定は `~/.config/vstui`)。 |
| `VSTUI_EXTENSIONS_DIR` | インストールした拡張機能があるフォルダー (既定は `~/.vstui/extensions`)。 |

## スクリーンショット

![エクスプローラー、エディターで開いた Rust ファイル、ステータス バーが表示された vstui](../images/editor.svg)

コマンド パレット (Ctrl+Shift+P):

![「toggle」に一致するコマンドとそのキーが表示されたコマンド パレット](../images/command-palette.svg)

複数ファイルの検索 (Ctrl+Shift+F):

![5 つのファイルで「counts」に一致した項目を表示する検索ビュー](../images/search.svg)

ソース管理 (Ctrl+Shift+G) と、余白の変更マーク:

![ステージ済みのファイル 1 つ、変更 2 つ、コミット メッセージがあるソース管理ビュー](../images/source-control.svg)

統合ターミナル (Ctrl+\`):

![エディターの下で git log と ls を表示しているターミナル](../images/terminal.svg)

横に開いた Markdown プレビュー (Ctrl+K V):

![エディターの README と、横に表示されたそのプレビュー。コード ブロック、表、タスク リストが見えます](../images/markdown-preview.svg)

Light Modern テーマの設定 (Ctrl+,):

![エディター設定だけに絞り込んだ設定ビュー、Light Modern テーマ](../images/settings-light.svg)

## 開発

```sh
bun run dev              # builds the debug server, then opens the repository folder in vstui
bun run dev ~/project    # the same, with another folder
```

CI が実行するチェック:

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo build -p vstui-server
cargo test --workspace
bun run typecheck
bun test --timeout 30000 packages/ui
```

UI テストはデバッグ サーバーを起動します。そのため、先にサーバーをビルドしてください。`bun run test` は、ビルドと 2 つのテスト スイートをすべて実行します。

`docs/images` のスクリーンショットを実際のアプリから作り直すには、`bun run screenshots` を実行してください。このコマンドは、一時フォルダー内のサンプル プロジェクトを使います。自分の設定は読み込みません。

プロジェクトの構成:

- `crates/core`: テキスト バッファー、ドキュメント、元に戻す、構文の強調表示、検索、diff。
- `crates/protocol`: サーバーと UI の JSON-RPC 型。
- `crates/server`: `vstui-server` バイナリ (ファイル、git、設定、言語サーバー、ターミナル、デバッグ アダプター、タスク)。
- `packages/ui`: ターミナル UI (Bun と [OpenTUI](https://github.com/anomalyco/opentui))。
- `packages/protocol`: `crates/protocol` から生成した TypeScript の型。

## ライセンス

MIT。アクティビティ バーのアイコンは [Codicons](../../packages/ui/assets/icons/README.md) (CC BY 4.0) です。組み込みの配色テーマは VS Code から取り入れています ([MIT](../../packages/ui/themes/LICENSE.txt))。
