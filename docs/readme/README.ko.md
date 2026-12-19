# vstui

VS Code처럼 동작하는 터미널용 코드 편집기입니다. 명령, 키, 설정 파일, 테마가 VS Code와 같습니다.

[English](../../README.md) · **한국어** · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Italiano](README.it.md) · [Português (Brasil)](README.pt-BR.md) · [Русский](README.ru.md) · [Türkçe](README.tr.md) · [Polski](README.pl.md) · [Čeština](README.cs.md) · [Magyar](README.hu.md)

![탐색기, 편집기에 열린 Rust 파일, 상태 표시줄이 보이는 vstui](../images/editor.svg)

## 기능

- **워크벤치**: 탐색기, 편집기 탭, Go to File (Ctrl+P), 명령 팔레트(Ctrl+Shift+P, F1), 상태 표시줄. 마우스도 사용할 수 있습니다.
- **편집**: 다중 커서, 실행 취소와 다시 실행, 파일 안에서 찾기와 바꾸기(대/소문자 구분, 단어 단위, 정규식), 여러 파일에서 검색과 바꾸기.
- **접기, 개요, 이동 경로**: 코드 블록을 접습니다(언어 서버의 범위, 없으면 들여쓰기와 `#region` 표시). 탐색기의 개요 섹션에 파일의 기호를 보여 주고, 편집기 위에 이동 경로 표시줄을 보여 줍니다.
- **구문 강조**: tree-sitter로 Rust, TypeScript, JavaScript, JSON을 강조합니다.
- **언어 기능**: 언어 서버(LSP)가 제공합니다. 가리키기(hover), 자동 완성, 정의로 이동, 참조, 이름 바꾸기, 서식, 기호, 문제를 지원합니다. PATH에 rust-analyzer, typescript-language-server, pyright, gopls, clangd, vscode-json-language-server가 있으면 vstui가 이들을 시작합니다. 다른 언어 서버도 추가할 수 있습니다.
- **소스 제어**(git): 변경 내용, 스테이징, 스테이징 취소, 변경 내용 취소, 커밋, 상태 표시줄의 분기, 편집기 여백의 변경 표시.
- **통합 터미널**: 패널에 있습니다. 터미널을 여러 개 열 수 있습니다.
- **실행 및 디버그**: 디버그 어댑터(DAP)와 `launch.json`을 사용합니다. 중단점, 단계 실행, 호출 스택, 변수, 조사식, 디버그 콘솔을 지원합니다. 기본 어댑터는 lldb-dap, debugpy, dlv입니다.
- **작업**: `tasks.json`의 작업을 실행합니다(Run Task, Run Build Task). `$tsc`, `$rustc` 같은 문제 선택기를 지원합니다.
- **코드 조각**: VS Code 형식입니다. 사용자용과 작업 영역용이 있습니다.
- **설정**: 설정 보기와 `settings.json`에서 바꿉니다. 사용자 설정과 작업 영역 설정이 있습니다(`.vscode/settings.json`도 읽습니다).
- **바로 가기 키**: `keybindings.json`에서 `when` 절과 함께 정의합니다. 바로 가기 키 편집기도 있습니다.
- **색 테마**: Dark Modern, Light Modern, Dark+, Light+, Dark (Visual Studio), Light (Visual Studio), Dark High Contrast, 그리고 확장이 제공하는 테마.
- **확장**: Open VSX 또는 VSIX 파일에서 설치합니다. vstui는 `vscode` API의 일부(명령, 설정, 상태 표시줄 항목, 출력 채널, 언어 공급자)로 VS Code 확장을 실행합니다. 웹뷰, 트리 뷰, 사용자 지정 편집기는 지원하지 않습니다.
- **Remote-SSH**: 다른 컴퓨터의 폴더를 엽니다. vstui가 그 컴퓨터에 자신의 서버를 설치합니다.
- **작업 영역 신뢰**: 폴더를 신뢰하기 전에는 그 폴더의 어떤 것도 실행하지 않습니다. 언어 서버는 기다립니다. 작업과 디버그 세션은 먼저 묻습니다.
- **에이전트 보기**: 명령줄 프로그램으로 실행되는 코딩 에이전트와 채팅합니다(설정 `agents.provider`).
- **Markdown 미리 보기**(Ctrl+Shift+V, Ctrl+K V): `markdown.*` 설정을 지원합니다.
- **화면 표시 언어**: 영어 외에 VS Code 언어 팩과 같은 14개 언어로 UI를 표시합니다(Configure Display Language, `--locale`).

## 요구 사항

- macOS 또는 Linux.
- [Bun](https://bun.sh) (CI는 Bun 1.4.5로 테스트합니다).
- [Rust](https://www.rust-lang.org/tools/install) stable 툴체인 (크레이트는 edition 2024를 사용합니다).
- git: 소스 제어에 필요합니다.
- ssh: Remote-SSH에 필요합니다.
- 트루 컬러를 지원하는 터미널. 권장 사항:
  - **Kitty 키보드 프로토콜** (Ghostty, Kitty, WezTerm, foot 등). Ctrl+Shift+P와 Ctrl+, 그리고 Ctrl+\` 같은 키에 필요합니다. 이 프로토콜이 없으면 F1을 누르세요. 명령 팔레트에서 모든 명령을 실행할 수 있습니다.
  - **Kitty 그래픽 또는 Sixel**: 작업 표시줄 아이콘과 Markdown 미리 보기의 이미지에 필요합니다. 다른 터미널에서는 한 칸짜리 아이콘이 표시됩니다.
  - **Nerd Font**: 상태 표시줄의 아이콘에 필요합니다. 없으면 `VSTUI_ICONS=unicode`로 설정하세요.
- 선택 사항: PATH에 있는 언어 서버와 디버그 어댑터.

## 설치

소스에서 빌드합니다:

```sh
git clone https://github.com/SteelCrab/vstui.git
cd vstui
bun install
cargo build --release -p vstui-server
```

`vstui` 명령을 사용하려면 UI 패키지를 링크합니다:

```sh
cd packages/ui
bun link
```

이 명령은 `vstui`를 Bun의 전역 bin 폴더에 넣습니다(기본값은 `~/.bun/bin`이고, `bun pm bin -g`로 경로를 볼 수 있습니다). 이 폴더가 PATH에 있어야 합니다. 명령을 제거하려면 `packages/ui`에서 `bun unlink`를 실행하세요.

## 실행

```sh
vstui                    # the current folder
vstui ~/projects/app     # a folder
vstui src/main.rs        # a file and its folder
vstui --locale ja        # the UI in Japanese for this run
vstui --diff old.rs new.rs
vstui --help
```

`bun link`를 하지 않았다면 저장소 폴더에서 진입 파일을 실행합니다:

```sh
bun packages/ui/src/main.ts [folder | file]
```

아직 없는 파일은 저장할 때 만들어집니다.

UI는 서버 `vstui-server`를 시작합니다. UI는 다음 순서로 서버를 찾습니다: `$VSTUI_SERVER`, `target/debug/vstui-server`, `target/release/vstui-server`(저장소 안). 두 빌드가 모두 있으면 디버그 빌드를 사용합니다.

### 다른 컴퓨터의 폴더 (Remote-SSH)

```sh
vstui --remote ssh-remote+devbox ~/projects/app
vstui --remote ssh-remote+dev@192.0.2.10 /srv/app
vstui --folder-uri vscode-remote://ssh-remote+devbox/home/dev/app
```

- 호스트는 `ssh`가 받는 형식으로 씁니다: `user@host` 또는 SSH 구성의 `Host`.
- ssh가 암호 입력 없이 로그인할 수 있어야 합니다(키 또는 SSH 에이전트).
- 원격 폴더를 지정하지 않으면 원격 홈 폴더가 열립니다.
- 호스트에 서버가 없거나 버전이 다르면, vstui가 자신의 `vstui-server`를 호스트의 `~/.vstui/bin/vstui-server`로 복사합니다. 이 방법은 호스트의 OS와 CPU 종류가 내 컴퓨터와 같을 때 동작합니다. 그렇지 않으면 맞는 빌드를 그 경로에 두세요(설정 `remote.SSH.serverPath`).
- 앱에서는 명령 팔레트의 **Remote-SSH: Connect to Host...** 를 사용하거나, 상태 표시줄 왼쪽의 원격 아이콘을 클릭하세요.

## 사용법

vstui는 VS Code의 명령 이름과, Linux 및 Windows용 기본 키(Ctrl 사용)를 사용합니다. 터미널이 Cmd 키를 보내면(Kitty 키보드 프로토콜) Ctrl 대신 Cmd를 사용할 수 있습니다. 모든 명령은 명령 팔레트에 있습니다. F1 또는 Ctrl+Shift+P를 누르고 명령 이름의 일부를 입력하세요. 팔레트는 최근에 사용한 명령을 먼저 보여 주고, 지금 쓸 수 있는 명령만 보여 줍니다(VS Code의 `when` 절). Clear Command History는 이 목록을 지웁니다.

| 할 일 | 키 | 팔레트의 명령 |
| --- | --- | --- |
| 이름으로 파일 열기 | Ctrl+P | Go to File |
| 아무 명령이나 실행 | Ctrl+Shift+P, F1 | Show All Commands |
| 저장 | Ctrl+S | File: Save |
| 편집기 닫기 | Ctrl+W | View: Close Editor |
| 다음 또는 이전 편집기 | Ctrl+PageDown, Ctrl+PageUp | View: Next Editor, View: Previous Editor |
| 파일에서 찾기, 바꾸기 | Ctrl+F, Ctrl+H | Find, Replace |
| 모든 파일에서 검색 | Ctrl+Shift+F | Search: Find in Files |
| 탐색기 | Ctrl+Shift+E | View: Show Explorer |
| 소스 제어 | Ctrl+Shift+G | View: Show Source Control |
| 사이드바 표시 또는 숨기기 | Ctrl+B | View: Toggle Sidebar |
| 사이드바와 편집기 사이 이동 | Ctrl+E | View: Focus into Primary Side Bar |
| 터미널 | Ctrl+\` | View: Toggle Terminal |
| 새 터미널 | Ctrl+Shift+\` | Terminal: Create New Terminal |
| 문제 | Ctrl+Shift+M | View: Toggle Problems |
| 정의로 이동, 참조 | F12, Shift+F12 | Go to Definition, Go to References |
| 기호 이름 바꾸기 | F2 | Rename Symbol |
| 자동 완성 표시 | Ctrl+Space | Trigger Suggest |
| 파일 서식 지정 | Shift+Alt+F | Format Document |
| 빠른 수정 | Ctrl+. | Quick Fix... |
| 자동 수정 | Shift+Alt+. | Auto Fix... |
| 리팩터링 | Ctrl+Shift+R | Refactor... |
| 소스 작업 |  | Source Action... |
| 가져오기 구성 | Shift+Alt+O | Organize Imports |
| 모두 수정 |  | Fix All |
| 매개 변수 힌트 트리거 | Ctrl+Shift+Space | Trigger Parameter Hints |
| 강조 표시된 다음 기호로 이동 | F7 | Go to Next Symbol Highlight |
| 강조 표시된 이전 기호로 이동 | Shift+F7 | Go to Previous Symbol Highlight |
| 작업 영역에서 기호로 이동 | Ctrl+T | Go to Symbol in Workspace... |
| 선택 영역 확장 | Shift+Alt+Right | Expand Selection |
| 선택 영역 축소 | Shift+Alt+Left | Shrink Selection |
| 선택 영역 서식 | Ctrl+K Ctrl+F | Format Selection |
| 활성 파일을 다른 파일과 비교... |  | File: Compare Active File With... |
| 활성 파일을 저장본과 비교 | Ctrl+K D | File: Compare Active File with Saved |
| 비교 대상으로 선택 |  | File: Select for Compare |
| 선택한 파일과 비교 |  | File: Compare with Selected |
| 다음 변경 내용으로 이동 | F7 | Go to Next Change |
| 이전 변경 내용으로 이동 | Shift+F7 | Go to Previous Change |
| 인라인 보기 전환 | Tab | Diff Editor: Toggle Inline View |
| 파일 열기 | Enter | Git: Open File |
| 위 또는 아래에 커서 추가 | Ctrl+Alt+Up, Ctrl+Alt+Down | Edit: Add Cursor Above, Edit: Add Cursor Below |
| 블록 접기, 펼치기 | Ctrl+Shift+[, Ctrl+Shift+] | Fold, Unfold |
| 모두 접기, 모두 펼치기 | Ctrl+K Ctrl+0, Ctrl+K Ctrl+J | Fold All, Unfold All |
| 이동 경로에서 파일이나 기호로 이동 | Ctrl+Shift+. | Focus and Select Breadcrumbs |
| 디버깅 시작, 계속 | F5 | Debug: Start Debugging, Debug: Continue |
| 중단점 설정/해제 | F9 | Debug: Toggle Breakpoint |
| 단계 실행: 건너뛰기, 들어가기, 나가기 | F10, F11, Shift+F11 | Debug: Step Over, Debug: Step Into, Debug: Step Out |
| 디버깅 중지 | Shift+F5 | Debug: Stop |
| 빌드 작업 실행, 아무 작업이나 실행 | Ctrl+Shift+B | Tasks: Run Build Task, Tasks: Run Task |
| 설정 | Ctrl+, | Preferences: Open Settings |
| 바로 가기 키 | Ctrl+K Ctrl+S | Preferences: Open Keyboard Shortcuts |
| 색 테마 | Ctrl+K Ctrl+T | Preferences: Color Theme |
| Markdown 미리 보기, 측면에 미리 보기 | Ctrl+Shift+V, Ctrl+K V | Markdown: Open Preview, Markdown: Open Preview to the Side |
| 표시 언어 변경 | | Configure Display Language |
| 확장 | Ctrl+Shift+X | View: Show Extensions |
| 에이전트 | Ctrl+Alt+I | Agents: Open Chat |
| 종료 | Ctrl+Q | Quit |

Go to File에서 `>`를 입력하면 명령이, `@`를 입력하면 파일의 기호가 나옵니다.

Go to File에서 `#`을 입력하면 작업 영역 전체의 기호를 검색합니다. 줄 옆의 전구를 클릭하면 빠른 수정 메뉴가 열립니다. 다른 파일의 텍스트 변경은 저장하지 않은 탭에 표시됩니다. 파일 생성, 이름 변경, 삭제는 디스크에 바로 반영됩니다.

`editor.codeActionsOnSave`는 서식 지정과 저장 전에 실행됩니다. 편집기는 작업 목록을 최대 2초 동안 기다리고 이미 시작한 편집은 끝까지 처리합니다. `"explicit"`과 `"always"`는 수동으로 저장할 때마다 실행하며 `"never"`는 해당 작업을 건너뜁니다.

소스 제어에서 변경 내용을 열면 인덱스와 작업 트리를, 스테이징된 변경 내용을 열면 마지막 커밋과 인덱스를 비교합니다. 작업 트리 쪽에는 저장하지 않은 편집도 반영됩니다. 비교 화면은 읽기 전용입니다. Enter를 누르면 선택한 줄을 편집기에서 엽니다. 각 파일은 최대 2 MiB, 100,000줄의 UTF-8 텍스트까지 지원합니다. `∅`는 마지막 줄바꿈이 없다는 표시입니다.

## 구성

vstui는 VS Code의 파일 형식(주석을 쓸 수 있는 JSON)을 읽습니다.

| 파일 | 위치 |
| --- | --- |
| 사용자 설정 | `~/.config/vstui/settings.json` |
| 바로 가기 키 | `~/.config/vstui/keybindings.json` |
| 사용자 코드 조각 | `~/.config/vstui/snippets/<language>.json`, `~/.config/vstui/snippets/*.code-snippets` |
| 신뢰하는 폴더 | `~/.config/vstui/trusted-folders.json` |
| 표시 언어 | `~/.config/vstui/argv.json` (`"locale": "ko"`) |
| 명령 기록 | `~/.config/vstui/command-history.json` |
| 작업 영역 설정 | `.vscode/settings.json`, `.vstui/settings.json` (둘 다 있으면 이 파일이 우선합니다) |
| 작업 | `.vscode/tasks.json`, `.vstui/tasks.json` |
| 시작 구성 | `.vscode/launch.json`, `.vstui/launch.json` |
| 작업 영역 코드 조각 | `.vscode/*.code-snippets` |
| 확장 | `~/.vstui/extensions/` |

사용자 폴더는 `$VSTUI_CONFIG_DIR`입니다. 이 값이 없으면 `$XDG_CONFIG_HOME/vstui`, 그것도 없으면 `~/.config/vstui`입니다.

`settings.json` 예시:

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

실행할 프로그램을 고르는 설정(언어 서버, 디버그 어댑터, 터미널 셸, ssh, 에이전트)과 보안 설정을 바꾸는 설정은 사용자 설정에서만 동작합니다. 복제한 저장소는 이 설정을 바꿀 수 없습니다.

환경 변수:

| 변수 | 용도 |
| --- | --- |
| `VSTUI_SERVER` | `vstui-server` 바이너리의 경로. |
| `VSTUI_ICONS` | `nerd`: 한 칸짜리 Nerd Font 아이콘. `unicode`: 일반 기호. 기본값에서는 터미널이 그릴 수 있으면 작업 표시줄에 아이콘 이미지를 표시합니다. |
| `VSTUI_CONFIG_DIR` | 사용자 `settings.json`이 있는 폴더(기본값 `~/.config/vstui`). |
| `VSTUI_EXTENSIONS_DIR` | 설치한 확장이 있는 폴더(기본값 `~/.vstui/extensions`). |

## 스크린샷

명령 팔레트(Ctrl+Shift+P):

!["toggle"과 일치하는 명령과 그 키가 보이는 명령 팔레트](../images/command-palette.svg)

여러 파일에서 검색(Ctrl+Shift+F):

![다섯 파일에서 "counts"와 일치하는 항목을 보여 주는 검색 보기](../images/search.svg)

소스 제어(Ctrl+Shift+G)와 여백의 변경 표시:

![스테이징된 파일 하나, 변경 두 개, 커밋 메시지가 있는 소스 제어 보기](../images/source-control.svg)

통합 터미널(Ctrl+\`):

![편집기 아래에서 git log와 ls를 보여 주는 터미널](../images/terminal.svg)

측면에 연 Markdown 미리 보기(Ctrl+K V):

![편집기의 README와 측면의 미리 보기. 코드 블록, 표, 할 일 목록이 보입니다](../images/markdown-preview.svg)

Light Modern 테마의 설정(Ctrl+,):

![편집기 설정만 걸러서 보여 주는 설정 보기, Light Modern 테마](../images/settings-light.svg)

## 개발

```sh
bun run dev              # builds the debug server, then opens the repository folder in vstui
bun run dev ~/project    # the same, with another folder
```

CI가 실행하는 검사:

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo build -p vstui-server
cargo test --workspace
bun run typecheck
bun test --timeout 30000 packages/ui
```

UI 테스트는 디버그 서버를 시작합니다. 그러므로 먼저 서버를 빌드하세요. `bun run test`는 빌드와 두 테스트 모음을 모두 실행합니다.

`docs/images`의 스크린샷을 실제 앱으로 다시 만들려면 `bun run screenshots`를 실행하세요. 이 명령은 임시 폴더의 샘플 프로젝트를 사용합니다. 내 설정은 절대 읽지 않습니다.

프로젝트 구조:

- `crates/core`: 텍스트 버퍼, 문서, 실행 취소, 구문 강조, 검색, diff.
- `crates/protocol`: 서버와 UI의 JSON-RPC 타입.
- `crates/server`: `vstui-server` 바이너리(파일, git, 설정, 언어 서버, 터미널, 디버그 어댑터, 작업).
- `packages/ui`: 터미널 UI(Bun과 [OpenTUI](https://github.com/anomalyco/opentui)).
- `packages/protocol`: `crates/protocol`에서 만든 TypeScript 타입.

## 라이선스

MIT. 작업 표시줄 아이콘은 [Codicons](../../packages/ui/assets/icons/README.md) (CC BY 4.0)입니다. 기본 제공 색 테마는 VS Code에서 가져왔습니다([MIT](../../packages/ui/themes/LICENSE.txt)).
