# vstui

터미널에서 에이전트와 대화하고 Git 변경 내용을 검토하세요. 파일을 열면 바로 편집할 수 있습니다.

[English](../../README.md) · **한국어** · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Italiano](README.it.md) · [Português (Brasil)](README.pt-BR.md) · [Русский](README.ru.md) · [Türkçe](README.tr.md) · [Polski](README.pl.md) · [Čeština](README.cs.md) · [Magyar](README.hu.md)

![vstui · 채팅 · Git](../images/workspace.svg)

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
- 트루 컬러와 **Kitty 그래픽 프로토콜**을 지원하는 터미널이 필요합니다. 시작할 때 그래픽 요청에 대한 응답을 확인합니다. 그래픽을 지원하지 않는 터미널에서는 `vstui --text`로 실행하세요.
  - **Kitty 키보드 프로토콜**은 일부 키 조합에 필요합니다. 채팅에서 Tab을 누르면 명령을 선택할 수 있습니다.
  - **테마 프리셋** 미리 보기와 그래픽 버튼은 설치된 시스템 글꼴을 사용합니다.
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
- `remote.SSH.installServer`를 켜면 접속할 때마다 원격 호스트의 운영체제와 CPU, Linux C 라이브러리에 맞는 [최신 안정 버전](https://github.com/SteelCrab/vstui/releases/latest)을 확인합니다. 내 컴퓨터에서 패키지 크기와 SHA256을 검증한 뒤 원격에 설치된 파일과 다를 때만 서버를 SSH로 전송합니다. 호스트는 체크섬과 버전을 확인한 뒤 `remote.SSH.serverPath`의 파일을 교체합니다. 기본 경로는 `~/.vstui/bin/vstui-server`입니다.
- GitHub에 접속할 수 없으면 호스트에 설치된 서버나 내 컴퓨터에 준비된 빌드를 사용할 수 있습니다. 원격 Linux 환경이 내 컴퓨터와 다르면 **내 컴퓨터**의 `~/.vstui/servers/linux-arm64/vstui-server` 또는 `~/.vstui/servers/linux-x64/vstui-server`에 신뢰할 수 있는 실행 파일을 준비하세요. 본인 소유의 파일이어야 하며 홈 폴더 아래 경로에 심볼릭 링크가 없어야 합니다. ELF 헤더는 원격 CPU에 맞아야 하고 버전은 로컬 서버와 같아야 합니다.
- 서버를 직접 관리하려면 `remote.SSH.installServer`를 끄고 원격 호스트의 `remote.SSH.serverPath`에 실행 파일을 설치하세요. 이 경우 릴리스 확인과 파일 전송을 건너뜁니다.
- 앱에서는 명령 팔레트의 **Remote-SSH: Connect to Host...** 를 사용하거나, 상태 표시줄 왼쪽의 원격 아이콘을 클릭하세요.

## 사용법

폴더를 열면 채팅 입력창에 커서가 놓입니다. 파일 경로를 지정하면 편집기가 열리고, `--diff`로 실행하면 비교 화면이 열립니다.

설정 폴더가 비어 있는 상태에서 처음 로컬 프로젝트를 열면 채팅에 **시작 안내**가 나타납니다. 화살표로 프로젝트 열기, 모델 선택, 질문 보내기, `/` 명령을 차례로 살펴보세요. 안내 문구를 누르면 해당 기능이 열리고, 채팅을 입력하면 안내가 숨겨집니다. 닫거나 끝까지 본 안내는 자동으로 다시 열리지 않습니다. 다시 보려면 빈 채팅 입력창에 `/welcome`을 입력하거나 Tab 메뉴에서 **시작 안내**를 선택하세요.

- **채팅**에서 아래쪽 에이전트 이름을 눌러 설치된 Claude Code, Codex, Antigravity, OpenCode 또는 사용자 명령을 선택하세요. Enter로 보내고 Esc로 실행을 중지합니다. 기본 에이전트는 `agents.provider`로 설정합니다.
- **메뉴**는 Tab으로 엽니다. 방향키와 Enter로 선택하거나 왼쪽 아이콘을 클릭하세요. 채팅, Git, 변경 비교 화면에서 사이드바가 계속 보입니다. 아이콘 위에 마우스를 올리면 이름이 표시됩니다.
- **Git**에서 파일을 선택하고 Enter를 누르면 변경 내용을 볼 수 있습니다. N과 P로 이동하고 Esc로 돌아옵니다. Space로 스테이징을 전환하고 Tab으로 커밋 메시지를 입력합니다.

상단 채팅 탭 옆의 **+**로 새 탭을 엽니다. **… → 에이전트 추가**에서 제공자를 고른 뒤 **왼쪽**, **오른쪽**, **위쪽**, **아래쪽** 중 하나를 선택합니다. 현재 탭에서 선택한 방향으로 창이 나뉘고 새 대화가 열립니다. 방향을 고르기 전에 Esc를 누르면 취소됩니다. 탭의 숫자를 누르면 에이전트와 터미널을 전환할 수 있습니다. 채팅에서 Ctrl+N은 새 대화를 열고 Ctrl+PageUp과 Ctrl+PageDown은 탭을 전환합니다. Ctrl+W로 메시지나 초안이 있는 채팅을 닫으면 먼저 확인을 요청합니다.

- Enter로 전송하고 Shift+Enter, Alt+Enter 또는 Ctrl+J로 줄을 바꿉니다. 터미널에서 Shift+Enter와 Enter를 구별하지 못하면 Ctrl+J를 사용하세요.
- 답변 끝에 질문과 번호가 붙은 선택지 2~8개가 나오면 원하는 답을 클릭하세요. 빈 입력창에서 Enter를 누른 뒤 방향키와 Enter로 고르거나 직접 답을 입력할 수도 있습니다. 초안이 있다면 Tab 메뉴의 **답변 선택**을 여세요. 선택한 답만 다음 메시지로 보내고 초안과 첨부파일은 유지합니다. 기존 승인 설정도 적용됩니다.
- 사이드바에서 해당 채팅과 프로젝트에 **선택 중**이 표시되며 프로젝트를 접어도 상태를 볼 수 있습니다. 해당 채팅의 대기열은 답할 때까지 기다립니다. Esc는 선택창만 닫고 **질문 닫기**는 질문을 지우고 대기열을 일시 중지합니다. Claude Code가 응답 끝에 보낸 단일 선택 질문도 지원합니다.
- 에이전트가 작업 중일 때 Enter를 누르면 후속 메시지가 대기열에 들어갑니다. 입력창 위 대기열을 클릭하거나 `/queue`를 입력해 메시지를 편집하거나 제거하고 대기열을 일시 중지할 수 있습니다. 편집 중 Enter는 원래 순서에 저장하고 Esc는 편집을 취소합니다. 두 경우 모두 작성 중이던 초안으로 돌아옵니다.
- 채팅마다 최대 16개까지 메모리에 보관합니다. 답변이나 병렬 작업의 최종 단계가 성공하면 등록한 순서대로 전송하며 각 메시지의 모델, 계정과 첨부를 유지합니다. 중지하거나 실패하면 대기열이 멈춥니다. 계속하려면 각 채팅에서 **대기열 재개**를 선택하세요. 앱을 종료하면 대기 중인 메시지는 사라집니다.
- 채팅 오른쪽의 눈금을 클릭하거나 `/history`를 입력하면 해당 채팅에서 보낸 질문이 표시됩니다. 번호나 내용으로 검색한 뒤 결과를 클릭하거나 Enter를 누르면 그 질문으로 이동합니다. 강조된 눈금은 현재 위치를 나타냅니다. 전송 시각이 기록된 질문에만 날짜가 표시됩니다.
- Ctrl+D 또는 **Tab → 현재 줄 삭제**로 작성 중인 줄을 지웁니다. 터미널이 키 조합을 구별하면 Ctrl+Shift+K도 사용할 수 있습니다. Cmd 키를 전달하는 macOS 터미널에서는 Cmd+Backspace로 커서부터 줄 시작까지 지웁니다.
- 답변을 드래그하고 Ctrl+C를 누르면 선택한 내용이 복사됩니다. 메시지에 마우스를 올리면 **복사**와 **채팅에 추가**가 표시됩니다. 선택 영역이 없으면 원본 Markdown을 복사합니다. **채팅에 추가**는 편집 가능한 텍스트를 초안 뒤에 붙입니다.
- 프로젝트 파일 링크나 `src/main.ts:12`처럼 코드로 표시된 경로를 누르면 파일이 열립니다. 텍스트는 줄 번호와 함께 읽기 전용으로 표시합니다. 그래픽 터미널에서는 정적 SVG, PNG, JPEG, WebP, GIF 첫 장을 채팅에서 미리 보고 눌러서 확대할 수 있습니다. Ctrl+P로 SVG 원문을 확인하세요. 바이너리 문서와 안전하게 표시할 수 없는 SVG 요소는 그리지 않습니다.
- 채팅 이미지에 마우스를 올리고 **이미지 복사**를 누르세요. 이미지를 확대하고 Ctrl+C를 눌러도 됩니다. Cmd 키를 전달하는 터미널에서는 Cmd+C도 쓸 수 있습니다. 이미지는 PNG로 복사되며 움직이는 GIF는 첫 화면만 복사됩니다. Linux에서는 Wayland용 `wl-clipboard` 또는 X11용 `xclip`을 설치하세요.
- 신뢰한 로컬 프로젝트에서는 에이전트 답변의 Markdown 이미지가 화면에 보일 때 공개 HTTPS 호스트에서 직접 불러옵니다. 호스트는 접속한 IP 주소를 볼 수 있습니다. 쿠키나 인증 정보는 보내지 않고 리디렉션을 따르지 않습니다. 제한은 8초와 5 MiB이며 SVG는 2 MiB입니다. 제한 모드와 Remote-SSH에서 작업하거나 미리보기에 실패하면 링크를 눌러 열 수 있습니다.
- `/tree` 또는 Ctrl+Shift+E로 파일 트리를 엽니다. `/search` 또는 Ctrl+Shift+F로 프로젝트 안의 내용을 검색합니다. Ctrl+L로 채팅에 돌아갑니다.
- `/plan`으로 현재 채팅의 계획 모드를 켜거나 끕니다. `/plan 키보드 이동 문제 수정`처럼 목표를 함께 보낼 수도 있습니다. Codex는 읽기 전용으로 실행하고 Claude Code는 계획 모드에서 파일 읽기와 검색만 허용합니다. 계획을 실행하려면 `/plan off`로 끄고 새 요청을 보내세요. 모드를 바꿀 때 같은 계정의 별도 세션으로 최근 대화 일부를 전달합니다.
- **프로젝트**에서 채팅을 펼치면 최근 서브 에이전트가 표시됩니다. 항목을 누르면 진행 상태와 VSTUI에서 실행한 작업의 결과를 확인할 수 있습니다. 이전 작업은 앱을 닫기 전까지 대화 속 **서브 에이전트**에서 다시 펼칠 수 있습니다. 위쪽 탭은 채팅을 전환하고 아래쪽 탭은 해당 채팅에 연결된 터미널을 관리합니다.
- 답변 첫 줄에 현재 테마의 마스코트를 표시합니다. 마스코트 설정에서 숨길 수 있습니다.
- `/parallel 파서 분석 | 테스트 검토`처럼 작업을 두 개부터 네 개까지 구분하면 병렬로 실행합니다. 목표 하나만 입력하면 원인 분석과 해결 방안 검토를 나눠서 진행합니다. 각 작업자는 현재 Codex 또는 Claude Code 계정으로 독립 세션에서 조사합니다. 결과는 입력 순서대로 표시됩니다.
- 웹 링크를 클릭하면 주소를 확인한 뒤 브라우저에서 열거나 주소를 복사할 수 있습니다. Codex와 Claude Code에서 도구가 돌려준 화면 캡처는 채팅에서 눌러 확대할 수 있습니다. 대화마다 최근 4장까지 합계 10 MiB 이내로 보관하며 저장된 대화 기록에는 이미지를 남기지 않습니다.
- `/orchestrate 키보드 이동 문제 수정`은 병렬 조사 결과를 현재 대화에 전달합니다. 결과를 검증하고 수정할 때 기존 승인 방식을 적용합니다. 작업자는 프로젝트를 읽고 지정된 작업만 전달받습니다. 첨부 파일, 활성 파일 정보, 대화 기록은 자동으로 공유하지 않습니다. 작업자마다 모델을 호출하고 종합 단계에서 한 번 더 호출합니다. Esc 또는 `/stop`으로 모두 중지할 수 있습니다. 하나라도 실패하면 성공한 결과만 남기고 종합 단계는 시작하지 않습니다.
- `/clear`는 같은 계정과 모델 옵션으로 새 세션을 열고 이전 기록은 **대화 목록**에 남깁니다. `/compact`는 현재 에이전트에 요약을 요청하므로 모델 사용량이 발생할 수 있습니다. 요약에 성공하면 이전 기록을 그대로 보면서 다음 요청을 요약과 함께 새 세션에서 시작합니다. 복원한 대화는 먼저 **설정 > 컨텍스트**에서 **복원한 메시지**를 켜세요. `/copy`는 마지막 답변을 복사하고 `/tools`는 도구 세부 정보를 표시하거나 숨깁니다. `/stop`은 진행 중인 요청을 중단합니다.
- **대화 이름 바꾸기**는 `/rename` 또는 **대화 목록**(Ctrl+R)의 연필 버튼으로 엽니다. 채팅이나 터미널 탭, 사이드바의 해당 항목을 마우스 오른쪽 버튼으로 눌러도 됩니다. 한 줄에 최대 256자까지 입력하고 Enter로 저장하세요. Esc를 누르거나 빈칸으로 두면 기존 이름이 유지됩니다. 탭과 사이드바 이름이 함께 바뀝니다. 로컬 대화 이름은 앱을 다시 열어도 유지되며 에이전트에게 전송되지 않습니다.
- **Markdown**에서 문서를 고르거나 **+ Markdown**으로 새 문서를 만드세요. Ctrl+O로 목차를 엽니다. `Ctrl+\`로 원문을 편집하면서 미리 보기를 확인하세요. **채팅** 버튼이나 Ctrl+L로 대화와 문서를 나란히 볼 수 있습니다. 창이 좁으면 위아래로 배치합니다. 그래픽을 지원하는 터미널에서 Markdown과 HTML에 삽입한 이미지를 볼 수 있습니다. Enter로 편집하고 Ctrl+P로 원문과 미리 보기를 전환합니다. Ctrl+S로 저장합니다. Esc로 닫을 때 수정 사항이 있으면 저장 여부를 묻습니다. 채팅에서 Ctrl+P로 Markdown 파일을 골라도 같은 화면에서 열립니다.
- 그래픽 터미널에서는 채팅 답변과 Markdown 미리 보기의 `mermaid` 코드 블록을 로컬에서 그립니다. 순서도, 시퀀스, 클래스, 상태, 개체 관계 다이어그램을 누르면 확대되고 Esc로 돌아옵니다. 텍스트 모드에서는 작은 다이어그램을 문자로 그립니다. 지원 범위를 벗어나거나 너무 큰 다이어그램은 원문으로 표시합니다.
- 신뢰한 로컬 프로젝트에서 `$`를 입력하면 스킬을, `@`를 입력하면 프로젝트 파일을 찾습니다. 일부 글자를 입력한 뒤 항목을 클릭하거나 방향키로 고르고 Enter 또는 Tab을 누르세요. Esc를 누르면 입력한 글자만 남습니다. 예를 들어 `$review`와 `@src/main.ts`를 고르고 요청을 작성한 뒤 전송을 확인하세요. 선택한 `SKILL.md`는 지침으로, 파일은 참고 자료로 전달합니다. 입력창에서 표시를 지우면 첨부도 해제됩니다. 둘 다 아래 텍스트 파일 제한을 따릅니다. 프로젝트와 사용자 홈의 `.agents/skills`, `.codex/skills`, `.claude/skills`에서 스킬을 찾으며 별도 계정 사용 시 해당 계정의 스킬 폴더를 사용합니다. SSH와 제한 모드에서는 일반 텍스트로 입력됩니다.
- 클립이나 **첨부 파일**에서 이미지 또는 UTF-8 텍스트 파일을 고르세요. 채팅에 파일 경로를 붙여 넣어도 됩니다. 텍스트는 한 번에 4개, 파일당 32 KiB, 합계 64 KiB까지 지원하며 보내기 전에 내용을 공유할지 확인합니다. macOS는 **이미지 붙여넣기**도 지원합니다. Claude Code와 Codex에 PNG, JPEG, GIF, WebP 파일을 한 번에 4개까지 보낼 수 있습니다. 파일당 최대 5 MiB입니다. 원격 작업 시 이미지가 원격 호스트로 전송되므로 보내기 전에 첨부 목록을 확인하세요.

빈 채팅 입력창에 `/`를 입력하면 바로 위에 명령어가 최대 5개 표시됩니다. 명령어나 한글 이름을 이어서 입력해 목록을 좁히세요. 방향키와 Enter로 선택하거나 스크롤한 뒤 클릭하면 됩니다. Esc를 누르면 목록이 닫히고 입력한 내용은 남습니다. `/`만 입력한 경우에는 지워집니다. `/tmp/file.txt` 같은 경로나 등록되지 않은 명령은 초안으로 남습니다.

사이드바나 Dock의 Git 옆 모니터를 누르면 **내 컴퓨터**와 **Remote-SSH**를 선택할 수 있습니다. Tab 메뉴의 **호스트** 또는 `/host`로도 엽니다. 앱을 끝내려면 메뉴에서 **끝내기**를 누르거나 `/quit` 또는 Ctrl+Q를 사용하세요. 셸에 `exit`를 입력하면 그 터미널만 닫힙니다.

- 모델 이름을 누르거나 `/model`을 입력해서 에이전트와 모델을 검색하세요. Tab으로 공급자를 바꾸고 모델 ID를 직접 입력할 수도 있습니다. 선택한 행에는 모델이 제공하는 기본 강도가 표시됩니다. 슬라이더를 **기본값**에 두면 CLI 설정을 유지합니다.
  - Antigravity와 OpenCode에서 **기본값**을 고르면 CLI가 모델을 선택합니다. 대화마다 모델을 지정하려면 **사용자 지정 · 모델 ID**를 선택하세요. Antigravity는 [`agy models`](https://antigravity.google/docs/cli/reference/)로 모델 이름을 확인할 수 있습니다. OpenCode에서는 [`/models`](https://opencode.ai/docs/models/)를 실행해 `provider/model` 형식의 전체 ID를 복사하세요. 채팅을 다시 열면 선택한 모델이 복원됩니다. 강도와 속도, 승인 설정은 이 기능을 지원하는 Claude Code와 Codex 모델에서 사용할 수 있습니다.
  - Codex는 로컬 계정에 저장된 모델 정보에 따라 최대와 울트라 등 [지원하는 강도](https://learn.chatgpt.com/docs/config-file/config-reference)를 표시합니다. 버튼으로 최대, 울트라, 지속 실행을 선택할 수 있습니다. 선택한 모델이 해당 강도를 지원하지 않으면 호환되는 모델 목록에서 직접 고르세요. 지원 모델에서는 슬라이더 옆 **∞**를 눌러도 [지속 실행](https://learn.chatgpt.com/docs/long-running-work)을 선택합니다. 작업 시간이 길어지고 토큰 사용량이 크게 늘 수 있습니다.
  - [Claude 강도](https://code.claude.com/docs/en/model-config)는 최대까지 선택할 수 있습니다. 지원하는 Codex와 [Claude 모델](https://code.claude.com/docs/en/fast-mode)에서 번개 버튼을 누르면 빠른 모드가 켜지며 추가 요금이 발생할 수 있습니다.
- `/agent`나 `/model`로 모델을 바꾸면 같은 탭에 대화와 초안이 남습니다. 대화 중에는 **GPT → Opus**처럼 변경 전후를 표시합니다. 공급자나 계정을 바꾸면 새 세션이 시작됩니다. 앞선 내용을 공유하려면 **설정 > 컨텍스트**에서 복원한 메시지를 확인하고 포함하도록 선택하세요.
- 방패 아이콘 또는 `/approval`로 대화별 승인 방식을 선택하세요. **승인 요청**은 보낼 때마다 확인하고 실행 중 도구의 추가 승인 요청을 차단합니다. **대신 승인**은 공급자의 자동 승인 기능을 사용합니다. **전체 액세스**는 요청마다 확인한 뒤 제한을 해제합니다. 설치한 CLI가 해당 옵션을 지원해야 합니다. 승인 방식을 바꾸면 새 CLI 세션이 시작됩니다.
- 입력창의 원형 표시를 누르거나 `/context`를 입력하면 컨텍스트 크기를 확인할 수 있습니다. 사용량과 한도를 모두 확인할 수 있을 때만 비율을 표시합니다. 한도를 모르면 점선 옆에 확인된 토큰 수를 보여 줍니다. 도구 호출을 포함한 요청 전체의 누적 토큰 수는 컨텍스트 크기에서 제외합니다.
  - **설정 > 컨텍스트**에서 현재 파일을 포함할지 선택하세요. 설정에서 파일 공유가 꺼져 있으면 그 설정을 따릅니다. 대화를 다시 열면 최근 메시지 최대 12개를 12,000자 이내로 미리 보고 다음 요청에 한 번만 포함할 수 있습니다. 기본값은 꺼짐입니다.
- 로컬 Mac에서는 채팅과 검색창에서 Ctrl+Space로 한영을 전환할 수 있습니다. 단축키가 앱에 전달되지 않으면 Tab 메뉴에서 **한영 전환**을 선택하세요. macOS 키보드 설정에 한국어와 영어 입력 소스가 모두 있어야 합니다.
- macOS에서 마이크 또는 `/voice`로 녹음을 시작합니다. 다시 누르면 입력창에 글로 옮기며 Esc로 취소합니다. 최대 55초이며 자동 전송하지 않습니다. Xcode Command Line Tools와 마이크 및 음성 인식 권한이 필요합니다. 선택한 화면 언어의 기기 내 음성 인식이 지원되어야 합니다.

**채팅 탭마다 터미널을 따로 관리합니다.** 상단 **… → 터미널**로 대화 아래에 셸을 열거나 숨깁니다. 같은 탭의 에이전트는 해당 탭의 터미널을 공유합니다. 탭 제목을 누르거나 Ctrl+PageUp 또는 Ctrl+PageDown으로 탭을 옮겨도 각 탭의 초안, 실행 중인 셸, 선택한 셸과 패널 열림 상태가 유지됩니다.

- 채팅 입력창과 셸 중 입력할 곳을 클릭하세요. 상단 **… → 새 터미널 만들기**, 터미널 이름 옆의 **+** 또는 Ctrl+Shift+\`로 셸을 추가합니다. 번호가 붙은 이름을 누르거나 이름 위에서 마우스 휠을 굴리거나 **▾** 목록에서 셸을 전환하세요. 셸에 입력 중일 때는 Ctrl+Tab과 Ctrl+Shift+Tab으로 현재 탭의 셸을 오갈 수 있습니다.
- 상단에는 채팅 탭이, 대화 아래에는 셸 탭이 표시됩니다. **✎**로 선택한 셸의 이름을 바꿉니다. 각 셸의 **×**를 누르면 종료 여부를 묻고 좁은 창에서는 **⊗**로 선택한 셸을 종료합니다. **−**로 패널을 한 줄로 접고 셸 이름이나 **▴**를 눌러 다시 펼칩니다. 채팅 탭을 닫을 때는 해당 탭의 셸을 모두 종료할지 묻습니다. 프로젝트를 떠나거나 앱을 종료하면 실행 중인 셸도 종료됩니다.

**… → 창 분할 → 분할 창 추가**를 누르면 같은 탭 안에 창을 자동으로 배치합니다. 탭을 다른 탭 제목으로 끌면 순서가 바뀝니다. 창 가장자리에 놓으면 그 방향으로 분할되고 가운데에 놓으면 두 창의 위치가 바뀝니다. 채팅 옆에 셸을 열려면 **터미널**을 먼저 고르세요. 실행 중인 터미널에서 방향을 선택하면 기존 셸을 유지하면서 새 셸을 엽니다. 가로 또는 세로 경계선을 드래그하면 양쪽 창 크기가 바뀝니다. **분할 창 추가**, **분할 비율**, **단일 보기**로 최대 8개 영역을 배치할 수 있습니다. 창이 작아지면 일부 영역을 잠시 숨깁니다.

**설정 > 레이아웃**에서 배치에 이름을 붙여 저장하고 불러오거나 교체하고 삭제할 수 있습니다. 같은 로컬 폴더나 같은 SSH 호스트의 폴더를 다시 열면 마지막 탭 순서와 분할 방향, 비율, 선택한 탭, 상세 사이드바 상태를 복원합니다. 터미널 칸을 누르거나 Enter를 누르면 새 셸을 시작합니다.

상단 **프로젝트 이름**을 누르거나 Tab 메뉴에서 **프로젝트**를 선택하세요. 이름 옆 버튼이나 Ctrl+B로 프로젝트별 대화를 엽니다. **설정 > 프로젝트별 대화 묶기**를 끄면 두 목록을 따로 볼 수 있습니다. 프로젝트 이름을 바꾸거나 아이콘 32종과 색상 12종을 조합할 수 있습니다. 원하는 기호나 색상 코드도 직접 입력할 수 있습니다. 설정 옆 `projects.json`에 저장합니다.

**프로젝트** 제목 옆 **+**를 누르거나 **프로젝트 > 폴더 열기**를 선택하세요. 하위 폴더 이름을 누르면 안으로 들어가고 **..**을 누르면 위로 이동합니다. 이름을 검색하거나 경로를 직접 입력할 수도 있습니다. **이 폴더 열기**로 선택하고 Esc로 취소합니다. 실행 중인 터미널이 있으면 프로젝트 전환 전에 종료 여부를 묻습니다.

넓은 화면에서는 프로젝트 목록이 기본으로 열립니다. 저장된 화면 배치가 있으면 그 설정을 따릅니다. 채팅을 펼치면 여러 요청에서 실행한 하위 작업이 표시됩니다. 하위 작업을 누르면 해당 대화에서 결과를 볼 수 있습니다. 부모 채팅을 누르면 대화로 돌아갑니다. 로컬 기록에는 작업 이름과 상태가 남습니다. 프로젝트를 다시 열어도 작업이 다시 실행되지는 않습니다.

프로젝트 옆 화살표를 누르면 빈 채팅과 터미널을 포함한 탭이 저장된 순서대로 펼쳐집니다. 다른 프로젝트에서 마지막으로 보던 탭에는 체크 표시가 붙습니다. 탭을 누르면 바로 열리고 프로젝트 이름 옆 **✎**를 누르면 해당 프로젝트에 채팅이 추가됩니다. 사이드바에서 좌우 방향키로 접고 펼치거나 **+**로 폴더 선택 창을 열 수도 있습니다.

앱이나 컴퓨터를 다시 시작한 뒤 같은 폴더를 열면 에이전트마다 대화와 초안, 공급자, 모델, 강도, 속도를 복원합니다. 로컬 대화는 계정 식별자도 기억합니다. SSH 대화 기록은 내 컴퓨터에 호스트와 폴더별로 구분해 저장합니다. 에이전트 CLI는 새 세션으로 시작합니다. 승인 설정, 대기 중인 요청, 도구 로그, 터미널 출력, 이미지 원본은 대화 기록에 저장하지 않습니다.

`history/`의 사용자 전용 JSON 파일에 프로젝트별로 대화를 최대 32개까지 저장합니다. 평문이므로 민감한 정보에 유의하세요. 프로젝트당 1 MiB 안에서 첫 질문과 최근 답변을 유지하며 오래된 내용은 줄어들 수 있습니다. 직접 닫은 대화는 기록에서 제거합니다. 배치를 저장하는 `layouts/`에는 대화 내용을 넣지 않습니다.

사이드바 하단의 **머신**에는 내 컴퓨터, 현재 SSH 연결, SSH 설정과 최근 원격 폴더에서 찾은 호스트가 표시됩니다. 호스트를 클릭하면 열 폴더를 고르고, 연결이 끊긴 호스트를 클릭하면 다시 연결합니다. **내 컴퓨터**를 누르면 로컬로 돌아옵니다. **머신** 제목을 누르면 전체 목록을 검색하고 **+**를 누르면 새 호스트를 입력할 수 있습니다. 목록을 열 때는 로컬 기록만 읽으며 네트워크 접속을 시도하지 않습니다. **설정 > 머신 표시**에서 켜고 끄거나 `workbench.chatAppearance.showMachines`를 false로 설정하세요.

### 계정과 사용량

Tab 메뉴에서 **공급자 계정**을 선택하거나 오른쪽 아래 **사용**을 누르세요. 퍼센트를 누르면 해당 공급자의 기간별 사용량, 남은 비율과 확인 가능한 초기화 시각이 표시됩니다. Esc를 눌러 닫으세요. 왼쪽 아래 브랜치 이름을 누르면 Git이 열립니다. 공급자나 계정 이름으로 검색할 수 있습니다. Codex 또는 Claude에서 **계정 추가**를 선택하고 표시 이름을 입력하세요. **로그인**을 선택하면 통합 터미널에서 공급자의 로그인 절차가 열립니다. 로그인 후 **새 채팅에 사용**을 선택하세요. 시스템 기본값으로 돌아갈 수 있으며, 기존 대화의 계정은 그대로 유지됩니다. 목록에서 계정을 제거해도 로컬 프로필 파일은 남습니다.

`accounts.json`에는 표시 이름과 공급자, 계정 식별자와 선택 정보가 들어갑니다. 로그인은 각 CLI가 `CODEX_HOME` 또는 `CLAUDE_CONFIG_DIR`로 지정된 `accounts/<id>`에서 관리합니다. 이 폴더는 공유하지 마세요. 새로 고침을 누르면 선택한 Codex와 Claude 계정의 사용량을 조회합니다. Claude Code가 대화 중에 보내는 사용량도 반영합니다. CLI에서 현재 비율을 제공하지 않으면 가로줄이 표시됩니다.

- **Antigravity**는 시스템의 `agy` CLI를 사용합니다. **공급자 계정**에서 **Antigravity**를 선택한 뒤 **로그인**을 누르세요. 브라우저가 자동으로 열리지 않으면 **로그인 · --no-browser**를 선택하고 터미널의 [CLI 안내](https://antigravity.google/docs/install/?tab=cli)를 따르세요. 로그인이 끝나면 사용량을 자동으로 조회합니다. **새 채팅에 사용**을 눌러 대화를 시작하세요.
- **OpenCode**는 시스템의 `opencode` CLI를 사용합니다. 프로젝트 폴더에서 OpenCode를 실행하고 [`/connect`](https://opencode.ai/docs/providers/)로 공급자에 연결하세요. VSTUI에서 Ctrl+U를 누르고 **OpenCode**를 선택하세요. OpenCode의 [기본 권한](https://opencode.ai/docs/permissions/#defaults)으로 파일을 변경하고 명령을 실행할 수 있어 VSTUI에서 요청마다 승인을 받습니다.

기본 설치 위치가 다르면 사용자 설정의 `agents.antigravity.path` 또는 `agents.opencode.path`에 실행 파일의 절대 경로를 지정하세요. Remote-SSH에서는 원격 호스트에 CLI를 설치하고 로그인하세요.

다른 공급자의 사용량은 사용자 설정 옆 `usage.json`에서 읽습니다.

```json
{"providers":[
  {"name":"Claude","window":"weekly","usedPercent":42},
  {"name":"GitHub Copilot","window":"Chat","used":3,"limit":100}
]}
```

특정 계정에는 `accountId`를 넣습니다. 초기화 시각인 `resetsAt`은 유닉스 시간의 초 단위 값입니다. 만료된 값이나 알 수 없는 수치에는 가로줄을 표시합니다. 하단에는 공급자별 첫 번째 사용량이 보이며, 누르면 다른 기간도 확인할 수 있습니다.

### Computer Use

Orca가 설치되고 손쉬운 사용 권한이 허용된 로컬 Mac에서 Tab 메뉴의 **Computer Use**를 선택하세요. 열려 있는 브라우저나 앱, 창, 조작할 항목을 차례로 고르고 클릭이나 입력 내용을 확인한 뒤 승인하세요. 채팅 첨부를 선택하면 일부 항목의 이름을 미리 보고 초안에 넣을 수 있습니다. 보내기 전에 내용을 확인하고 비밀번호 등 민감한 정보는 입력하지 마세요.

### 업데이트

새로 설치하면 **설정 > 자동 업데이트**가 기본으로 켜집니다. 앱을 시작할 때와 실행 중 하루에 한 번 GitHub에서 새 정식 릴리스를 확인합니다. 지난 24시간 안에 확인했다면 시작할 때는 건너뜁니다. 내려받은 파일의 SHA256 값이 GitHub가 제공한 값과 일치하면 실행 파일을 교체합니다. 현재 작업은 그대로 이어지고 다음 실행부터 새 버전이 적용됩니다.

수동으로 업데이트하려면 **설정 > 지금 업데이트**를 선택하거나 `vstui --update`를 실행하세요. 자동 확인을 끄려면 **자동 업데이트**를 끄거나 사용자 `settings.json`에 `"update.auto": false`를 지정하세요. 프로젝트 설정은 이 값을 바꿀 수 없습니다. 업데이트는 로컬에 설치한 실행 파일에서만 동작하며 Bun으로 직접 실행한 소스는 변경하지 않습니다.

### 테마와 글꼴, Dock

사이드바 톱니바퀴, Ctrl+, 또는 **Tab > 설정**으로 팝업을 여세요. **고급 설정**에서 사용자 또는 프로젝트 설정을 검색하고 값을 바꾸거나 초기화합니다. Esc로 닫으면 작업하던 화면으로 돌아갑니다.

**글꼴**에서 설치된 글꼴과 크기를 85%에서 120%까지 고를 수 있습니다. 채팅 본문과 입력창, 그래픽 버튼, 팔레트, 설정에 함께 적용합니다. 한국어 화면과 한글이 포함된 줄은 기본으로 화면 글꼴을 사용합니다. 마크다운 코드, 선택한 줄, 커서 아래 글자와 일반 텍스트 화면은 터미널 글꼴을 따릅니다. 첫 화면의 바로 가기를 숨기려면 `showQuickActions`를 `false`로 지정하세요.

**설정 > Dock**에서 하단 Dock을 켜고 끄거나 아이콘 크기, 간격, 정렬을 변경합니다. `/dock`으로도 전환할 수 있습니다. 프로젝트와 대화 목록은 Ctrl+B로 엽니다. 사이드바 아이콘은 고양이와 접힌 귀 강아지에서만 캐릭터 모양을 유지합니다.

**테마 색상**에서 현재 테마의 배치, 아이콘, 글꼴을 유지하면서 11가지 색 조합을 미리 볼 수 있습니다. Gray와 Black은 밝은 테마와 어두운 테마 모두에서 사용할 수 있습니다. 어두운 테마에서 Black을 선택하면 배경이 완전한 검정으로 바뀝니다. Enter로 별도 테마로 저장하고 Esc로 취소합니다.

**테마 프리셋**에서 Game과 Liquid Glass를 포함한 11가지 스타일의 밝은 버전과 어두운 버전을 볼 수 있습니다. 아이콘과 색상을 비교하고 원하는 테마를 미리 본 뒤 Enter로 저장하세요. **색 테마**에서 저장한 테마를 선택하고 **테마 JSON**에서 편집할 수 있습니다. [테마 설정 안내](../themes/README.md)와 [예제](../themes/daylight.json)를 참고하세요.

**Game Light** 또는 **Game Dark**를 고르면 [미니게임 10종](../themes/README.md#미니게임)이 열립니다. 숫자키나 마우스로 게임을 고르세요. `P`로 일시 정지하고 `R`로 다시 시작합니다. `F2`로 게임 목록을 다시 열거나 채팅으로 돌아갈 수 있습니다.

**AI로 테마 만들기**에서 원하는 화면을 설명하고 미리 보기를 확인하세요. 적용하면 새 테마가 저장됩니다. Esc로 취소할 수 있습니다.

**AI로 아이콘 만들기**에서 바꾸려는 항목을 고르고 원하는 모양을 설명하세요. 선택한 에이전트가 그린 16 x 16 픽셀 아이콘을 미리 보고 적용하면 새 테마로 저장됩니다. Esc로 취소할 수 있습니다. CLI에는 평소 설정한 권한이 적용됩니다.

사용자 설정의 `workbench.chatAppearance`에 저장한 예시입니다. 대화 폭은 104칸이며, 4줄 높이의 듀오톤 아이콘을 왼쪽 사이드바 가운데에 배치합니다.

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

사이드바와 Dock 버튼의 순서를 바꾸려면 `iconOrder` 배열에 `new`, `chats`, `chat`, `git`, `host`, `menu`를 원하는 순서로 한 번씩 넣으세요. 기존 버튼 5개의 순서를 지정한 경우 마지막 고정 버튼 바로 앞에 호스트가 추가됩니다.

아이콘 모양은 `line`, `solid`, `duo`, `puppy`, `cat`, `folded`, `penguin`, `crab`, `monkey` 중에서 선택하세요. 크기는 2줄에서 4줄, 위치는 `top`, `center`, `bottom`, `dock`으로 지정할 수 있습니다. 대화 폭은 40칸에서 160칸까지 설정할 수 있습니다. 강조색에는 `coral`, `blue`, `green`, `violet`, `gold` 또는 여섯 자리 색상 코드를 쓸 수 있습니다. 고대비 테마는 테마 자체의 강조색을 유지합니다.

### 단축키

편집기에서는 Ctrl+Shift+P로 명령 팔레트를 엽니다. 현재 사용할 수 있는 명령 중 최근 사용한 명령이 먼저 나옵니다. Clear Command History로 목록을 지울 수 있습니다.

| 할 일 | 키 | 팔레트의 명령 |
| --- | --- | --- |
| 채팅 | Ctrl+L | Agents: Workspace |
| 에이전트 | Ctrl+U | Agents: Provider |
| 새 채팅 | Ctrl+N | Agents: New Chat |
| 대화 목록 | Ctrl+R | Agents: Chats |
| 변경 내용 | Ctrl+G | Git: Changes |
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
| 다음 변경 내용으로 이동 | N | Go to Next Change |
| 이전 변경 내용으로 이동 | P | Go to Previous Change |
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

![탐색기, 편집기에 열린 Rust 파일, 상태 표시줄이 보이는 vstui](../images/editor.svg)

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
