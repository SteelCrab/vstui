# vstui

[English](README.md) · [설치 및 실행](#설치-및-실행) · [Windows](#windows) · [테마](#테마) · [40초 기능 소개](docs/images/tour/tour-ko.gif?raw=true)

터미널 한 곳에서 Codex나 Claude Code와 대화하고, 명령을 실행하고, 코드 변경을 확인하세요. 내 컴퓨터의 프로젝트를 열거나 SSH로 원격 머신에 접속할 수 있습니다.

## 설치 및 실행

**Linux**는 x86_64와 ARM64에서 glibc와 musl을 지원합니다. **macOS**는 Apple Silicon을 지원합니다. curl로 아래 명령을 실행하세요. Alpine에서는 먼저 `libstdc++`와 `libgcc`를 설치하세요.

```sh
curl -fsSL https://raw.githubusercontent.com/SteelCrab/vstui/main/install.sh | sh
```

프로젝트 폴더에서 아래 명령을 실행하세요. Kitty 그래픽을 지원하지 않는 터미널에서는 점 앞에 `--text`를 넣으세요.

```sh
"$HOME/.local/bin/vstui" .
```

설치 스크립트는 최신 릴리스 파일을 받아 `SHA256SUMS`로 검증합니다. 업데이트할 때도 같은 명령을 실행하세요. 채팅을 쓰려면 Codex나 Claude Code를 설치하고 로그인하세요.

vstui는 시스템 언어로 시작합니다. **설정 > 표시 언어 구성**에서 15개 언어 중 하나를 선택하거나 **시스템 기본값**으로 돌아갈 수 있습니다. 이번에만 한국어로 실행하려면 `vstui --locale ko`를 사용하세요.

새로 설치하면 **자동 업데이트**가 켜져 있습니다. 내 컴퓨터의 프로젝트에서 **설정 > 자동 업데이트**를 끄거나 켤 수 있습니다. 자동 업데이트를 꺼도 **지금 업데이트**를 누르거나 `vstui --update`를 실행할 수 있습니다. 새 버전은 앱을 다시 시작하면 적용됩니다.

v0.1.1 이하에서 자동 업데이트를 사용하려면 설치 명령을 한 번 더 실행하세요. Windows에서는 새 실행 파일로 교체하세요.

<details>
<summary>main에서 개발 버전 빌드하기</summary>

최신 릴리스 이후의 변경 사항을 사용하려면 Git, Python 3, Bun 1.4.5, Rust와 Cargo를 설치한 뒤 `--main` 옵션으로 직접 빌드하세요.

```sh
curl -fsSL https://raw.githubusercontent.com/SteelCrab/vstui/main/install.sh | sh -s -- --main
```

</details>

직접 설치하려면 [내 환경에 맞는 실행 파일](https://github.com/SteelCrab/vstui/releases/latest)을 받아 `~/.local/bin/vstui`로 저장하고 `chmod +x "$HOME/.local/bin/vstui"`를 실행하세요.

## 프로젝트와 채팅, 터미널

GIF를 클릭하면 앱 전체 화면을 2016 × 1080 원본 해상도로 볼 수 있습니다.

[![새 채팅을 열고 하위 작업과 터미널 두 개를 오간 뒤 처음 채팅의 초안으로 돌아가는 모습](docs/images/tour/workspace-ko.gif)](docs/images/tour/workspace-ko.gif?raw=true)

- **왼쪽** · **프로젝트** 옆 **+**로 폴더를 추가합니다. 프로젝트를 펼치면 채팅이 보입니다. 하위 작업을 누르면 부모 채팅 안에서 결과가 열립니다. 부모 채팅을 누르면 대화로 돌아옵니다.
- **탭** · **+**로 새 탭을 엽니다. **… → 에이전트 추가**에서 제공자를 고른 뒤 **왼쪽**, **오른쪽**, **위쪽**, **아래쪽** 중 하나를 선택하면 같은 탭에서 현재 창이 분할됩니다. 활성 탭의 숫자를 누르면 에이전트와 터미널을 전환할 수 있습니다. 대화 기록과 초안은 에이전트마다 따로 보관합니다.
- **터미널** · 상단 **… → 터미널**로 대화 아래에 셸을 열거나 숨깁니다. 셸 이름 옆 **+**로 더 추가하세요. 같은 탭의 에이전트는 터미널을 공유하고 다른 탭의 터미널은 분리됩니다.
- **분할** · **… → 창 분할 → 분할 창 추가**로 같은 탭에 대화를 나란히 엽니다. 경계선을 끌어 창 크기를 조절할 수 있습니다.
- **복원** · 같은 로컬 폴더나 SSH 폴더를 다시 열면 배치와 대화, 초안을 복원합니다. 저장된 터미널을 선택하면 새 셸이 열리고 이전 명령은 다시 실행하지 않습니다.

**Ctrl+B**로 사이드바를 열거나 닫습니다. 프로젝트와 채팅 목록을 따로 보려면 설정에서 **프로젝트별 대화 묶기**를 끄세요.

## 수정 계획 세우기

[![배송비가 두 번 더해지는 이유를 묻고 검토 스킬과 계산 파일을 선택하는 모습](docs/images/tour/plan-ko.gif)](docs/images/tour/plan-ko.gif?raw=true)

`/plan 배송비가 왜 두 번 더해져?`를 보내 원인과 수정 계획을 확인하세요. 편집을 시작하려면 `/plan off`를 입력합니다. `$`로 설치한 스킬을 선택하고 `@`로 파일을 참조합니다.

## 여러 작업을 동시에 확인하기

[![두 하위 작업이 계산식과 테스트를 확인하고 Mermaid로 합계 계산 과정을 보여주는 모습](docs/images/tour/parallel-ko.gif)](docs/images/tour/parallel-ko.gif?raw=true)

`/parallel 합계 계산 확인 | 테스트 검토`를 보내면 두 작업이 읽기 전용으로 진행됩니다. 부모 채팅에서 결과를 검토하고 수정까지 하려면 `/orchestrate`를 사용하세요. 계산 흐름을 Mermaid로 그려 달라고 하면 채팅에서 도표를 볼 수 있습니다.

## 테스트와 변경 내용 비교

[![분할한 터미널에서 테스트를 실행하고 Git에서 수정 전후의 계산식을 비교하는 모습](docs/images/tour/review-ko.gif)](docs/images/tour/review-ko.gif?raw=true)

터미널을 열고 프로젝트의 테스트를 실행하세요. **Ctrl+G**로 변경된 파일을 찾습니다. 파일을 선택하고 **Enter**를 누르면 수정 전후의 코드가 나란히 표시됩니다.

## SSH로 원격 접속하기

[![호스트 목록에서 devbox를 선택하고 원격 폴더를 여는 모습](docs/images/tour/ssh-ko.gif)](docs/images/tour/ssh-ko.gif?raw=true)

`/host`에서 **Remote-SSH**를 선택하고 호스트와 폴더를 지정하세요. 사이드바 아래 **머신**에서 호스트를 누르거나 터미널에서 바로 접속할 수도 있습니다.

```sh
"$HOME/.local/bin/vstui" --remote ssh-remote+devbox /srv/basket
```

`devbox`와 폴더를 사용할 SSH 별칭과 원격 경로로 바꾸세요. 먼저 SSH 키나 에이전트로 비밀번호 입력 없이 접속할 수 있게 설정하세요. 운영체제나 CPU가 다르면 [원격 환경에 맞는 서버를 준비하세요](https://github.com/SteelCrab/vstui/blob/main/docs/readme/README.ko.md).

## Windows

**설치 방법**

**설정 > 시스템 > 정보 > 시스템 종류**에서 CPU를 확인하세요. 해당 파일을 내려받고 PowerShell을 여세요.

| CPU | 다운로드 |
| --- | --- |
| Intel / AMD (x64) | [vstui-x86_64-windows.exe](https://github.com/SteelCrab/vstui/releases/latest/download/vstui-x86_64-windows.exe) |
| ARM64 | [vstui-aarch64-windows.exe](https://github.com/SteelCrab/vstui/releases/latest/download/vstui-aarch64-windows.exe) |

ARM64에서는 아래 명령의 `x86_64`를 `aarch64`로 바꾸세요.

```powershell
New-Item -ItemType Directory -Force "$HOME\bin" | Out-Null
Copy-Item "$HOME\Downloads\vstui-x86_64-windows.exe" "$HOME\bin\vstui.exe"
```

**실행 방법**

```powershell
& "$HOME\bin\vstui.exe" .
```

## 단축키

**Enter**로 보내고 **Shift+Enter**로 줄을 바꿉니다. `/`로 명령 목록을 열고 `/tree`로 파일을 찾거나 `/search`로 프로젝트를 검색하세요. **Ctrl+Q**로 종료합니다.

## 테마

[![Folded Dark의 한쪽 귀가 접힌 고양이, Puppy Light에서 공을 물어 오는 강아지, Orange Cat Light에서 손을 흔드는 고양이](docs/images/tour/themes-ko.gif)](docs/images/tour/themes-ko.gif?raw=true)

로컬 채팅에서 **Tab**을 눌러 **테마 프리셋**을 여세요. 한쪽 귀가 접힌 고양이는 **Folded Dark**, 크림색 강아지는 **Puppy Light**를 고르면 됩니다. 프리셋을 선택하면 직접 편집할 수 있는 복사본이 만들어집니다.

Kitty 그래픽을 지원하는 터미널에서 **Puppy Light**나 **Cat Light**를 고르면 채팅 입력창 위에서 동물이 움직입니다.

- **테마 색상**에서 현재 배치를 유지한 채 다른 색 조합을 미리 볼 수 있습니다.
- **테마 JSON**에서 아이콘, 채팅 너비, 메시지 정렬, 도구 모음 위치를 바꿀 수 있습니다. [Daylight](docs/themes/daylight.json)나 [Midnight](docs/themes/midnight.json) 예제를 수정하거나 **AI로 테마 만들기**에서 원하는 모습을 설명해 보세요.

[테마 만들기 가이드](docs/themes/README.md)에서 설정 항목과 예제를 확인하세요.

GIF에 나온 주황색 테마를 쓰려면 [Orange Cat Light](https://github.com/SteelCrab/vstui/releases/latest/download/orange-cat-light.json)를 `~/.config/vstui/themes/`에 저장하세요. **Ctrl+K**를 누른 뒤 **Ctrl+T**를 눌러 **Orange Cat Light**를 선택하세요.

[전체 사용법](https://github.com/SteelCrab/vstui/blob/main/docs/readme/README.ko.md)
