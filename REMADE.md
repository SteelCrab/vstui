# vstui

[English](README.md) · [설치](#설치) · [실행](#실행) · [테마](#테마) · [40초 기능 소개](docs/images/tour/tour-ko.gif)

터미널 한 곳에서 Codex나 Claude Code와 대화하고, 명령을 실행하고, 코드 변경을 확인하세요. 내 컴퓨터의 프로젝트를 열거나 SSH로 원격 머신에 접속할 수 있습니다.

## 프로젝트와 채팅, 터미널

![새 채팅을 열고 하위 작업과 터미널 두 개를 오간 뒤 처음 채팅의 초안으로 돌아가는 모습](docs/images/tour/workspace-ko.gif)

- **왼쪽** · **프로젝트** 옆 **+**로 폴더를 추가합니다. 프로젝트를 펼치면 채팅이 보입니다. 하위 작업을 누르면 부모 채팅 안에서 결과가 열립니다. 부모 채팅을 누르면 대화로 돌아옵니다.
- **위쪽** · **+**로 새 채팅을 엽니다. 탭을 바꾸면 해당 채팅의 초안과 터미널이 함께 돌아옵니다.
- **아래쪽** · **터미널** 옆 **+**로 현재 채팅에 셸을 엽니다. 한 번 더 누르면 두 번째 셸이 열립니다. 탭을 전환해도 두 셸은 계속 실행됩니다.

**Ctrl+B**로 사이드바를 열거나 닫습니다. 프로젝트와 채팅 목록을 따로 보려면 설정에서 **프로젝트별 대화 묶기**를 끄세요.

## 수정 계획 세우기

![배송비가 두 번 더해지는 이유를 묻고 검토 스킬과 계산 파일을 선택하는 모습](docs/images/tour/plan-ko.gif)

`/plan 배송비가 왜 두 번 더해져?`를 보내 원인과 수정 계획을 확인하세요. 편집을 시작하려면 `/plan off`를 입력합니다. `$`로 설치한 스킬을 선택하고 `@`로 파일을 참조합니다.

## 여러 작업을 동시에 확인하기

![두 하위 작업이 계산식과 테스트를 확인하고 Mermaid로 합계 계산 과정을 보여주는 모습](docs/images/tour/parallel-ko.gif)

`/parallel 합계 계산 확인 | 테스트 검토`를 보내면 두 작업이 읽기 전용으로 진행됩니다. 부모 채팅에서 결과를 검토하고 수정까지 하려면 `/orchestrate`를 사용하세요. 계산 흐름을 Mermaid로 그려 달라고 하면 채팅에서 도표를 볼 수 있습니다.

## 테스트와 변경 내용 비교

![분할한 터미널에서 테스트를 실행하고 Git에서 수정 전후의 계산식을 비교하는 모습](docs/images/tour/review-ko.gif)

터미널을 열고 프로젝트의 테스트를 실행하세요. **Ctrl+G**로 변경된 파일을 찾습니다. 파일을 선택하고 **Enter**를 누르면 수정 전후의 코드가 나란히 표시됩니다.

## SSH로 원격 접속하기

![호스트 목록에서 devbox를 선택하고 원격 폴더를 여는 모습](docs/images/tour/ssh-ko.gif)

`/host`에서 **Remote-SSH**를 선택하고 호스트와 폴더를 지정하세요. 사이드바 아래 **머신**에서 호스트를 누르거나 터미널에서 바로 접속할 수도 있습니다.

```sh
./vstui --remote ssh-remote+devbox /srv/basket
```

`devbox`와 폴더를 사용할 SSH 별칭과 원격 경로로 바꾸세요. 먼저 SSH 키나 에이전트로 비밀번호 입력 없이 접속할 수 있게 설정하세요. 운영체제나 CPU가 다르면 [원격 환경에 맞는 서버를 준비하세요](https://github.com/SteelCrab/vstui/blob/main/docs/readme/README.ko.md).

## 설치

[릴리즈](https://github.com/SteelCrab/vstui/releases/tag/v0.1.0)에서 운영체제와 CPU에 맞는 실행 파일 하나를 내려받으세요. 처음 실행하면 사용자 캐시에 Bun과 서버가 설치됩니다. 채팅을 쓰려면 Codex나 Claude Code를 설치하고 로그인하세요.

| 운영체제 | CPU | 선택할 파일 |
| --- | --- | --- |
| Linux | x86_64, ARM64 | Ubuntu는 glibc, Alpine은 musl |
| Windows | x86_64, ARM64 | .exe |
| macOS | Apple Silicon | ARM64 |

Alpine 최소 설치 환경에서는 `apk add libstdc++ libgcc`를 실행하세요.

## 실행

macOS와 Linux에서는 파일 이름을 `vstui`로 바꾸고 `chmod +x vstui`를 실행한 뒤 `./vstui /프로젝트/경로`로 시작하세요. Windows에서는 이름을 `vstui.exe`로 바꾸고 PowerShell에서 `.\vstui.exe C:\projects\demo`를 실행하세요. Kitty 그래픽을 지원하지 않는 터미널에서는 `--text`를 붙이세요.

위의 사이드바와 탭은 v0.1.0 이후에 변경됐습니다. 최신 화면을 소스에서 실행하려면 Bun과 Rust를 설치하고 저장소 최상위 폴더에서 `bun install --frozen-lockfile`과 `bun run dev`를 차례로 실행하세요.

**Enter**로 보내고 **Shift+Enter**로 줄을 바꿉니다. `/`로 명령 목록을 열고 `/tree`로 파일을 찾거나 `/search`로 프로젝트를 검색하세요. **Ctrl+Q**로 종료합니다.

## 테마

로컬 채팅 사이드바에서 **테마 프리셋**을 열어 보세요. **Cat**, **Puppy**, **Coffee**, **Liquid Glass** 등 다양한 스타일을 밝은 버전과 어두운 버전으로 제공합니다. 프리셋을 선택하면 직접 편집할 수 있는 복사본이 만들어집니다.

- **테마 색상**에서 현재 배치를 유지한 채 다른 색 조합을 미리 볼 수 있습니다.
- **테마 JSON**에서 아이콘, 채팅 너비, 메시지 정렬, 도구 모음 위치를 바꿀 수 있습니다. [Daylight](docs/themes/daylight.json)나 [Midnight](docs/themes/midnight.json) 예제를 수정하거나 **AI로 테마 만들기**에서 원하는 모습을 설명해 보세요.

[테마 만들기 가이드](docs/themes/README.md)에서 설정 항목과 예제를 확인하세요.

GIF와 같은 테마를 쓰려면 [Orange Cat Light](https://github.com/SteelCrab/vstui/releases/download/v0.1.0/orange-cat-light.json)를 `~/.config/vstui/themes/`에 저장하세요. **Ctrl+K**를 누른 뒤 **Ctrl+T**를 눌러 **Orange Cat Light**를 선택하세요.

[전체 사용법](https://github.com/SteelCrab/vstui/blob/main/docs/readme/README.ko.md)
