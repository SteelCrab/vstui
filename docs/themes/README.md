# vstui 채팅 테마 만들기

기본 테마는 **Light Modern**과 **Dark Modern**입니다. 로컬 채팅에서 사이드바의 메뉴를 누르거나 `Tab`을 누르면 원하는 작업을 고를 수 있습니다.

| 메뉴 | 사용 방법 |
| --- | --- |
| Theme Presets | 아래의 12개 조합 중 하나를 고르면 편집 가능한 사용자 JSON을 만들고 적용합니다. |
| Theme JSON | 사용자 테마를 열거나 밝은 기본 테마와 어두운 기본 테마 중 하나로 새 파일을 만듭니다. |
| Color Theme | 기본 테마 또는 만든 테마를 선택합니다. `Ctrl+K` 다음 `Ctrl+T`로도 열 수 있습니다. |
| Customize Chat | 아이콘 크기, 위치, 스타일, 강조색과 채팅 폭을 개인 설정에 저장합니다. |
| Create Icon with Agent | 아이콘을 설명하고 결과를 미리 봅니다. 적용을 선택하면 새 테마 파일에 아이콘을 저장합니다. |

## 원하는 스타일로 시작하기

각 스타일에는 `Light`와 `Dark` 버전이 있습니다. 예를 들어 `Cat Light`와 `Cat Dark`는 같은 배치에 다른 색을 사용합니다.

| 스타일 | 색과 배치 |
| --- | --- |
| Cat | 살구색과 청록색, 위쪽 도구 모음과 84칸 채팅 |
| Folded | 한쪽 귀가 접힌 고양이, 라벤더색과 분홍색, 가운데 도구 모음과 76칸 채팅 |
| Puppy | 잎사귀색과 금색, 아래쪽 도구 모음과 왼쪽 정렬 메시지 |
| Line | 차분한 회색과 청회색, 96칸 왼쪽 정렬 채팅과 말풍선 없는 메시지 |
| Duo | 청록색과 산호색, 넓은 아이콘 간격과 90칸 채팅 |
| Solid | 코발트색과 보라색, 가운데 도구 모음과 80칸 채팅 |

직접 파일을 만들 때는 [밝은 예제 Daylight](daylight.json)나 [어두운 예제 Midnight](midnight.json)를 복사해도 됩니다. 두 파일 모두 색마다 별도 항목이 있습니다.

```sh
config="${VSTUI_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/vstui}"
mkdir -p "$config/themes"
cp -n docs/themes/daylight.json docs/themes/midnight.json "$config/themes/"
```

위 명령은 저장소 최상위 폴더에서 실행합니다. 기존 파일은 유지합니다.
테마 위치는 사용자 `settings.json` 옆의 `themes/` 폴더입니다. 기본 경로는 `~/.config/vstui/themes/`입니다. 파일은 창을 열 때, 테마 선택기를 열 때, vstui에서 테마를 저장할 때 다시 읽습니다.

## 여러 배치 전환하기

배치마다 이름이 다른 테마 JSON을 만드세요. 예를 들어 대화용 테마에는 `"chatWidth": 76`과 `"chatAlign": "center"`를, 검토용 테마에는 `"chatWidth": 112`와 `"chatAlign": "left"`를 각각 `appearance`에 넣습니다. 채팅에서 사이드바 톱니바퀴를 누르고 **색 테마**에서 원하는 배치를 선택하세요. **테마 JSON**에서 각 파일을 수정할 수 있습니다.

테마에 저장할 수 있는 항목은 아래 표에 있습니다. 현재 열린 두 대화의 분할 방향과 상세 사이드바 열림 상태는 테마를 저장해도 파일에 포함되지 않습니다.

## 작은 테마부터 만들기

`themes/peach.json`에 다음 내용을 저장하고 **Color Theme**에서 **Peach**를 선택합니다.

```json
{
  "name": "Peach",
  "type": "light",
  "colors": {
    "vstui.accent": "#ad3d22",
    "vstui.chat.userBackground": "#f8e3d7",
    "vstui.chat.userForeground": "#33201d"
  },
  "appearance": {
    "iconStyle": "cat",
    "iconStyles": { "git": "line", "mark": "folded" },
    "iconSize": 4,
    "chatWidth": 80
  }
}
```

- `name`과 `type`이 필수입니다. 이름이 기본 테마나 다른 사용자 테마와 겹치지 않게 지정하세요. 중복되면 파일명 순서상 첫 파일만 표시합니다.
- `type`이 `light`이면 Light Modern, `dark`이면 Dark Modern의 색과 구문 강조를 물려받습니다. `colors`, `appearance`, `icons`, `tokenColors`는 필요한 항목만 작성합니다.
- 개인 설정 `workbench.chatAppearance`가 같은 이름의 테마 설정보다 우선합니다. 테마의 배치를 그대로 사용하려면 개인 설정에서 해당 항목을 지우세요. `iconStyles`는 동작별로 합칩니다.
- 공통 강조색은 개인 설정의 `accent`, 테마의 `appearance.accent`, `colors["vstui.accent"]`, 기본값 `coral` 순서로 정합니다. 활성 아이콘처럼 별도 색을 지정한 곳에는 해당 색이 표시됩니다.
- 확장자가 `.json`인 일반 파일만 읽습니다. 주석과 마지막 쉼표는 허용합니다. 심볼릭 링크, 외부 파일을 참조하는 `include`와 문자열 형태의 `tokenColors`는 지원하지 않습니다. 잘못된 색이나 배치 옵션은 건너뛰고 해당 항목에 기본값을 사용합니다.

## 색 지정하기

`colors`에 `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa` 형식으로 입력합니다. 투명도는 해당 영역의 배경색과 섞어 표시합니다.
아래 표에서 접두사와 항목을 점으로 연결하세요. 예를 들어 사이드바 선택 색은 `"vstui.sidebar.activeIcon": "#9e341f"`입니다.

| 접두사 | 항목 |
| --- | --- |
| `vstui` | `accent` 공통 강조색, `border` 구분선 |
| `vstui.sidebar` | `background` 배경, `icon` 기본 아이콘, `activeIcon` 선택 아이콘, `hoverBackground` 포인터 아래 배경, `hoverIcon` 포인터 아래 아이콘, `badge` 변경 개수 |
| `vstui.header` | `background` 상단과 하단 배경, `foreground` 프로젝트, `branch` 하단 브랜치, `running` 실행 상태, `usage` 하단 사용량, `refresh` 새로고침 |
| `vstui.chat` | `background` 배경, `foreground` 답변, `agent` 에이전트 이름과 진행 상태, `tool` 도구, `context` 첨부 정보, `note` 안내, `error` 오류, `userBackground` 말풍선, `userForeground` 내 메시지, `mark` 첫 화면 아이콘 |
| `vstui.composer` | `background` 배경, `foreground` 입력 글자, `placeholder` 안내 글자, `provider` 제공자, `context` 첨부 정보, `send` 보내기, `stop` 중지 |
| `vstui.git` | `background` 배경, `foreground` 목록 글자, `border` 구분선, `header` 제목, `branch` 브랜치, `selectionBackground` 선택 배경, `selectionForeground` 선택 글자, `buttonBackground` 버튼 배경, `buttonForeground` 버튼 글자, `inputBackground` 입력 배경, `inputForeground` 입력 글자, `placeholder` 입력 안내 |

편집기 색에는 `editor.background`, `editor.foreground`, `sideBar.background`, `input.background` 등 [vstui에서 지원하는 VS Code 색 이름](../../packages/ui/src/color-theme.ts)을 함께 쓸 수 있습니다. 구문 강조는 `tokenColors` 배열에 TextMate 범위와 글자색, 글꼴 스타일을 지정합니다.

```json
{
  "name": "Ink",
  "type": "dark",
  "tokenColors": [
    { "scope": "comment", "settings": { "foreground": "#afbdd3", "fontStyle": "italic" } }
  ]
}
```

## 배치와 표시 항목

`appearance` 안에 넣습니다. 크기는 터미널의 열과 행 단위이며, 화면이 작으면 공간에 맞춰 줄어듭니다. 사이드바는 항상 표시합니다.

| 항목 | 허용값 | 기본값 |
| --- | --- | --- |
| `iconStyle` | `cat`, `folded`, `puppy`, `line`, `duo`, `solid` | `cat` |
| `iconStyles` | `new`, `chats`, `chat`, `git`, `menu`, `mark` 중 원하는 항목을 위 스타일에 연결한 객체 | 공통 스타일 |
| `iconOrder` | 다음 다섯 동작을 한 번씩 넣은 배열 | `["new","chats","chat","git","menu"]` |
| `iconSize` | 2에서 4 | 2 |
| `iconGap` | 0에서 5 | 1 |
| `sidebarWidth` | 5에서 32 | 자동 |
| `toolbar` | `top`, `center`, `bottom` | `top` |
| `accent` | `coral`, `blue`, `green`, `violet`, `gold`, `#rrggbb` | `vstui.accent` 또는 `coral` |
| `headerHeight` | 1에서 5 | 3 |
| `chatWidth` | 40에서 160 | 84 |
| `chatAlign` | `left`, `center`, `right` | `center` |
| `chatPadding` | 0에서 12 | 4 |
| `messagePadding` | 0에서 8 | 2 |
| `userAlign` | `left`, `right` | `right` |
| `userBubble` | `true`, `false` | `true` |
| `composerPadding` | 0에서 8 | 3 |
| `composerMargin` | 0에서 6 | 1 |
| `welcomePosition` | `center`, `bottom` | `center` |

`iconOrder`의 마지막 동작은 아래쪽에 고정됩니다. `new`는 새 채팅, `chats`는 대화 목록, `chat`은 현재 대화, `git`은 변경 사항, `menu`는 메뉴입니다. `mark`는 빈 채팅의 첫 화면 아이콘입니다.

다음 항목은 모두 기본값이 `true`입니다. 숨길 항목만 `false`로 바꾸세요.

- 사이드바와 상단에는 `showBadge` 변경 개수, `showProject` 프로젝트, `showBranch` 브랜치가 있습니다.
- 대화에는 `showMascot` 첫 화면 아이콘, `showQuickActions` 첫 화면 바로 가기, `showAgentName` 에이전트 이름이 있습니다.
- 입력창에는 `showPlaceholder` 입력 안내, `showProvider` 제공자, `showContext` 첨부 정보, `showSendButton` 보내기 버튼이 있습니다.

## 아이콘 직접 그리기

최상위 `icons` 객체에서 `new`, `chats`, `chat`, `git`, `menu`, `mark` 중 바꿀 항목만 선택하세요. 각 그림은 16글자짜리 문자열 16개입니다. `#`은 아이콘 색, `.`은 배경색입니다. 두 문자를 모두 사용하세요. 이미지 경로나 실행 코드는 허용하지 않습니다.

```json
{
  "name": "Plus",
  "type": "light",
  "icons": {
    "new": [
      "................",
      "................",
      "......####......",
      "......####......",
      "......####......",
      "......####......",
      "..############..",
      "..############..",
      "..############..",
      "..############..",
      "......####......",
      "......####......",
      "......####......",
      "......####......",
      "................",
      "................"
    ]
  }
}
```
