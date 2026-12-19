# vstui

[English](README.md) · [32초 기능 소개 영상](https://github.com/SteelCrab/vstui/releases/download/v0.1.0/vstui-0.1.0-orange-ko.mp4)

[![vstui 기능 소개](docs/images/vstui-ko.jpg)](https://github.com/SteelCrab/vstui/releases/download/v0.1.0/vstui-0.1.0-orange-ko.mp4)

## 설치

[릴리스](https://github.com/SteelCrab/vstui/releases/tag/v0.1.0)에서 운영체제와 CPU에 맞는 파일을 내려받아 폴더 전체를 압축 해제하세요. Linux와 Windows는 x86_64와 ARM64, macOS는 Apple Silicon을 지원합니다. Ubuntu에서는 glibc를, Alpine에서는 musl을 선택하세요. Alpine 최소 설치 환경에서는 `apk add libstdc++ libgcc`를 실행하세요.

Bun과 서버는 포함되어 있습니다. 채팅을 쓰려면 Codex나 Claude Code를 설치하고 로그인하세요.

## 실행

압축을 푼 폴더에서 실행하세요. Kitty 그래픽을 지원하지 않는 터미널에서는 명령 뒤에 `--text`를 붙이세요.

- macOS와 Linux에서 `./vstui /프로젝트/경로`
- Windows PowerShell에서 `.\vstui.exe C:\projects\demo`

## 사용법

영상과 같은 테마를 쓰려면 [Orange Cat Light](https://github.com/SteelCrab/vstui/releases/download/v0.1.0/orange-cat-light.json)를 `~/.config/vstui/themes/`에 저장하세요. Ctrl+K를 누른 뒤 Ctrl+T를 눌러 **Orange Cat Light**를 선택하세요.

- **프로젝트** 옆 **+**로 폴더를 추가합니다. 위쪽에서 채팅 탭을, 아래쪽에서 터미널 탭을 전환합니다.
- Enter로 보내고 Shift+Enter로 줄을 바꿉니다. Tab으로 메뉴를 엽니다.
- `/`로 명령을, `$`로 스킬을, `@`로 파일을 선택합니다. `/plan`으로 계획 모드를 켜거나 끕니다.
- `/tree`로 파일을 열고 `/search`로 검색합니다. Ctrl+Q로 종료합니다.

[상세 사용법](https://github.com/SteelCrab/vstui/blob/v0.1.0/docs/readme/README.ko.md)
