# vstui 채팅 테마 만들기

기본 테마는 **Light Modern**과 **Dark Modern**입니다. 로컬 채팅에서 사이드바의 메뉴를 누르거나 `Tab`을 누르면 원하는 작업을 고를 수 있습니다.

| 메뉴 | 사용 방법 |
| --- | --- |
| Theme Presets | 아래의 24개 조합 중 하나를 고르면 편집 가능한 사용자 JSON을 만들고 적용합니다. |
| Theme JSON | 사용자 테마를 열거나 밝은 기본 테마와 어두운 기본 테마 중 하나로 새 파일을 만듭니다. |
| Color Theme | 기본 테마 또는 만든 테마를 선택합니다. `Ctrl+K` 다음 `Ctrl+T`로도 열 수 있습니다. |
| Theme Colors | 테마 모양을 유지하면서 11가지 색 조합 중 하나를 미리 보고 복사본을 저장합니다. |
| Dock | 설정에서 하단 Dock의 크기, 아이콘 간격, 정렬을 조절합니다. |
| Create Theme with Agent | 설명을 입력하고 생성된 테마를 미리 본 뒤 선택한 경우에만 저장합니다. |
| Create Icon with Agent | 아이콘을 설명하고 결과를 미리 봅니다. 적용을 선택하면 새 테마 파일에 아이콘을 저장합니다. |

## 원하는 스타일로 시작하기

[Orange Cat Light](orange-cat-light.json)는 크림색 배경에 주황색 고양이가 보이는 밝은 테마입니다. 파일을 `~/.config/vstui/themes/`에 저장한 뒤 **Color Theme**에서 선택하세요.

각 스타일에는 `Light`와 `Dark` 버전이 있습니다. 예를 들어 `Cat Light`와 `Cat Dark`는 같은 배치에 다른 색을 사용합니다.

**설정 > 테마 색상**에서 **Gray**를 선택하면 회색 바탕에 명도 차이로 입력창과 말풍선을 구분합니다. **Black**은 밝은 테마에서 검정 강조색을 쓰고, 어두운 테마에서 순수 검정 배경(`#000000`)에 밝은 글자를 표시합니다.

| 스타일 | 색과 배치 |
| --- | --- |
| Cat | 살구색과 청록색, 위쪽 도구 모음과 84칸 채팅 |
| Folded | 한쪽 귀가 접힌 고양이, 라벤더색과 분홍색, 가운데 도구 모음과 76칸 채팅 |
| Puppy | 잎사귀색과 금색, 아래쪽 도구 모음과 왼쪽 정렬 메시지 |
| Line | 차분한 회색과 청회색, 96칸 왼쪽 정렬 채팅과 말풍선 없는 메시지 |
| Duo | 청록색과 산호색, 넓은 아이콘 간격과 90칸 채팅 |
| Solid | 코발트색과 보라색, 가운데 도구 모음과 80칸 채팅 |
| Penguin | 빙하색과 주황색, 위쪽 도구 모음과 100칸 채팅 |
| Crab | 산호색과 청록색, 아래쪽 도구 모음과 82칸 채팅 |
| Monkey | 초록색과 바나나색, 가운데 도구 모음과 78칸 채팅 |
| Liquid Glass | 옅은 푸른색과 유리 표면을 표현한 테두리와 반사광 |
| Game | 보라색과 민트색, 게임패드 아이콘과 미니게임 10종 |
| Christmas | 빨간색과 초록색, 눈사람 마스코트, 눈 내리는 배경과 눈 덮인 트리, 가운데 도구 모음과 76칸 채팅 |

직접 파일을 만들 때는 [밝은 예제 Daylight](daylight.json)나 [어두운 예제 Midnight](midnight.json)를 복사해도 됩니다. 두 파일 모두 색마다 별도 항목이 있습니다.

```sh
config="${VSTUI_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/vstui}"
mkdir -p "$config/themes"
cp -n docs/themes/daylight.json docs/themes/midnight.json "$config/themes/"
```

위 명령은 저장소 최상위 폴더에서 실행합니다. 기존 파일은 유지합니다.
테마 위치는 사용자 `settings.json` 옆의 `themes/` 폴더입니다. 기본 경로는 `~/.config/vstui/themes/`입니다. 파일은 창을 열 때, 테마 선택기를 열 때, vstui에서 테마를 저장할 때 다시 읽습니다.

## 고양이와 강아지 도트 애니메이션

**Theme Presets**에서 **Puppy Light** 또는 **Puppy Dark**를 고르면 크림 포메라니안이, **Cat Light** 또는 **Cat Dark**를 고르면 줄무늬 고양이가 채팅 입력창 윗선에 나타납니다. 지금 쓰는 테마를 유지하려면 `appearance`의 `iconStyles.mark`만 `"puppy"` 또는 `"cat"`으로 지정하세요.

강아지는 공을 물어 오거나 앞발에 턱을 괴고 잠을 잡니다. 고양이는 실뭉치에 뛰어들고, 두 앞발로 꾹꾹이를 하거나 몸을 둥글게 말고 잠듭니다. 두 캐릭터 모두 새 채팅마다 다른 동작으로 시작합니다. 한 동작은 6초이며 각자 25가지 동작을 2분 30초마다 반복합니다. 동작과 동작은 같은 자리에 앉은 자세로 이어집니다.

두 캐릭터 모두 배경 없이 가로 24칸, 세로 18칸의 도트로 그렸습니다. 그래픽 모드에서는 도트 한 칸이 새 채팅에서 3×3픽셀, 첫 메시지를 보낸 뒤에는 2×2픽셀입니다. 텍스트 모드에서는 글자 한 칸을 위아래로 나누어 두 가지 색을 표시합니다.

입력창이 여러 줄로 늘어나면 캐릭터도 같이 올라갑니다. 대화 공간이 좁거나 메뉴, 질문, 메시지 대기열이 자리를 차지하면 잠시 숨었다가 이어서 움직입니다. 탭이나 테마를 바꿔도 대화마다 재생 위치를 기억합니다.

| 크림 포메라니안 | 고양이 |
| --- | --- |
| ![포메라니안의 25가지 반복 동작](../images/pixel-puppy.gif) | ![고양이의 25가지 반복 동작](../images/pixel-cat.gif) |

테마 JSON의 `appearance`나 사용자 설정의 `workbench.chatAppearance`에 `"animateMascot": false`를 넣으면 정적 아이콘이 표시됩니다. 그래픽 모드에서는 이 아이콘과 답변 옆 아이콘에 같은 캐릭터의 앉은 모습을 사용합니다. 직접 그린 `icons.mark`가 있으면 그 아이콘이 우선합니다. 고대비 테마와 그림을 표시할 공간이 부족한 창에서는 정적 아이콘을 사용합니다.

## 미니게임

로컬 채팅에서 `Tab`을 누르고 **테마 프리셋**으로 들어가 **Game Light** 또는 **Game Dark**를 고르세요. `Enter`로 테마를 확정하면 게임 목록이 열립니다. 다음 실행부터는 채팅이 먼저 열립니다. 게임 테마를 쓰는 동안 채팅에서 `F2`를 누르거나 **Tab > 미니게임**을 고르면 언제든 다시 열 수 있습니다. 빈 채팅에서는 게임패드도 클릭할 수 있습니다.

![Game Dark에서 게임 10종을 고르는 화면](../images/mini-games.png)

방향키로 이동한 뒤 `Enter`를 누르거나, 숫자키로 게임을 고르거나, 원하는 그림을 클릭하세요. 시간이 흐르는 게임은 준비 화면에서 `Enter`로 시작합니다. 방향키 대신 `W`, `A`, `S`, `D`를 써도 됩니다. 마우스로 게임판이나 아래쪽 버튼을 눌러도 됩니다.

| 키 | 게임 | 목표 | 조작 |
| --- | --- | --- | --- |
| `1` | 별 받기 | 포메라니안과 함께 빨간 돌을 피하며 별 12개 받기 | 좌우 이동 |
| `2` | 고양이 점프 | 가시덤불 10개 뛰어넘기 | `Space`로 점프 |
| `3` | 보석 튕기기 | 공으로 보석 8개 맞히기 | 좌우로 받침대 이동 |
| `4` | 우주 순찰 | 선을 넘기 전에 운석 15개 맞히기 | 좌우 이동, `Space`로 발사 |
| `5` | 탑 쌓기 | 아래층과 겹치는 부분을 남기며 10층 쌓기 | `Space`로 놓기 |
| `6` | 짝 찾기 | 같은 그림 6쌍 찾기 | 방향키로 선택, `Space`로 뒤집기 |
| `7` | 반딧불이 | 선택한 칸과 상하좌우를 함께 바꿔 모든 칸 켜기 | 방향키로 선택, `Space`로 전환 |
| `8` | 상자 밀기 | 상자를 초록색 칸에 모두 올리기 | 방향키로 밀기, `U`로 되돌리기 |
| `9` | 얼음 길 | 벽까지 미끄러지며 눈송이를 모두 모으고 깃발에서 멈추기 | 방향키로 이동, `U`로 되돌리기 |
| `0` | 따라 치기 | 화살표가 빛난 순서를 기억해 6번 따라 치기 | 내 차례에 방향키로 입력 |

`P`는 일시 정지와 계속하기, `R`은 처음부터 다시 시작하기입니다. `Esc`를 누르면 게임에서 목록으로, 목록에서 채팅으로 돌아갑니다. `F2`를 누르면 바로 채팅으로 돌아갑니다. 게임을 나가면 진행 중이던 판은 종료되고 채팅 초안은 그대로 남습니다.

`--text`에서도 가로 56칸, 세로 19줄 이상이면 플레이할 수 있습니다. 창 크기를 바꾸거나 터미널에서 포커스 이탈을 알리면 게임이 일시 정지됩니다. 다른 테마에서도 `appearance`에 `"showGames": true`를 넣으면 미니게임을 켤 수 있습니다.

## 크리스마스 배경과 눈

**Theme Presets**에서 **Christmas Light** 또는 **Christmas Dark**를 고르면 채팅 배경에 눈이 내립니다. 아래쪽에는 눈 덮인 트리, 눈사람, 선물 상자가 보입니다. 트리의 전구는 눈이 내리는 동안 깜박입니다.

![Christmas Dark에서 눈사람이 입력창 위에서 손을 흔드는 화면](../images/christmas-theme.png)

마스코트는 산타 모자를 쓴 눈사람입니다. 입력창 윗선에서 손을 흔들고, 폴짝 뛰고, 춤추고, 눈덩이를 던지고, 모자를 벗어 인사하고, 미끄러지고, 녹았다가 되돌아오고, 잠을 잡니다. 새 채팅마다 다른 동작으로 시작하며 한 동작은 6초입니다. 다른 테마에서도 `appearance`의 `iconStyles.mark`를 `"snowman"`으로 지정하면 나타납니다. `"animateMascot": false`를 넣으면 움직이지 않습니다.

눈과 풍경은 대화와 입력창 뒤에는 그리지 않습니다. 대화를 시작하면 양옆 여백과 입력창 아래에만 보입니다. 창이 좁으면 작은 나무만 남거나 눈 덮인 땅만 보입니다. 그래픽 모드와 `--text`에서 똑같이 보이며, 고대비 테마에서는 표시하지 않습니다.

다른 테마에서도 `appearance`에 `"showSnow": true`나 `"showWinterScene": true`를 넣어 켤 수 있습니다. 움직임 없이 풍경만 보려면 `"showSnow": false`로 바꾸세요.

## 여러 배치 전환하기

배치마다 이름이 다른 테마 JSON을 만드세요. 예를 들어 대화용 테마에는 `"chatWidth": 76`과 `"chatAlign": "center"`를, 검토용 테마에는 `"chatWidth": 112`와 `"chatAlign": "left"`를 각각 `appearance`에 넣습니다. 채팅에서 사이드바 톱니바퀴를 누르고 **색 테마**에서 원하는 배치를 선택하세요. **테마 JSON**에서 각 파일을 수정할 수 있습니다.

테마에 저장할 수 있는 항목은 아래 표에 있습니다. 대화의 분할 방향과 상세 사이드바 열림 상태는 테마 파일에 포함되지 않습니다.

분할 화면은 **설정 > 레이아웃**에서 이름을 붙여 저장하세요. 현재 프로젝트의 탭, 분할 방향과 비율, 선택된 탭, 상세 사이드바 상태를 함께 복원합니다.

`appearance.toolbar`를 `"dock"`으로 지정하면 본문 하단에 가로형 Dock이 표시됩니다. `colors`에서 `"vstui.glass": "#ffffff66"`을 지정하면 유리 표면처럼 빛이 반사되는 효과를 냅니다. 이 키를 지우면 효과가 꺼집니다.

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
    "fontFamily": "Apple SD Gothic Neo",
    "fontScale": 110,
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

## 글꼴 바꾸기

**설정 > 글꼴**에서 첫 화면 제목, 탭, 설정 팝업과 에이전트 선택창의 그래픽 글꼴을 바꿀 수 있습니다. 위 예시는 이 컴퓨터에 설치된 `Apple SD Gothic Neo`로 글자를 원래 크기의 110%로 표시합니다. 한글과 영문을 함께 지원하는 글꼴을 고르면 두 언어의 모양을 맞추기 쉽습니다.

글꼴 이름은 한 개만 입력하세요. 해당 글꼴이 없거나 일부 글자를 지원하지 않으면 시스템 글꼴을 함께 사용합니다. 글꼴 파일을 내려받지 않습니다. 채팅 본문과 입력창에도 지정한 글꼴과 크기를 적용합니다. 마크다운 코드, 선택한 줄, 커서 아래 글자와 일반 텍스트 화면은 터미널 글꼴을 따릅니다.

## 배치와 표시 항목

`appearance` 안에 넣습니다. 크기는 터미널의 열과 행 단위이며, 화면이 작으면 공간에 맞춰 줄어듭니다. 사이드바는 항상 표시합니다.

| 항목 | 허용값 | 기본값 |
| --- | --- | --- |
| `fontFamily` | 설치된 글꼴 이름 하나, 최대 96자 | 시스템 글꼴 |
| `fontScale` | 85에서 120 사이의 정수, 퍼센트 단위 | 100 |
| `iconStyle` | `cat`, `folded`, `puppy`, `line`, `duo`, `solid`, `penguin`, `crab`, `monkey`, `snowman` | `cat` |
| `iconStyles` | `new`, `chats`, `chat`, `git`, `menu`, `mark` 중 원하는 항목을 위 스타일에 연결한 객체 | 공통 스타일 |
| `iconOrder` | 다음 다섯 동작을 한 번씩 넣은 배열 | `["new","chats","chat","git","menu"]` |
| `iconSize` | 2에서 4 | 160칸 40줄 이상이면 3, 그 외에는 2 |
| `iconGap` | 0에서 5 | 1 |
| `sidebarWidth` | 5에서 32 | 자동 |
| `toolbar` | `top`, `center`, `bottom`, `dock` | `top` |
| `dockSize` | 2에서 4 | `iconSize` |
| `dockGap` | 0에서 5 | `iconGap` |
| `dockAlign` | `left`, `center`, `right` | `center` |
| `sidebarPosition` | Dock을 끌 때 복원할 위치 | 사용자 지정 위치 |
| `accent` | `coral`, `blue`, `green`, `violet`, `gold`, `#rrggbb` | `vstui.accent` 또는 `coral` |
| `headerHeight` | 1에서 5 | 3 |
| `chatWidth` | 40에서 160 | 84 |
| `chatAlign` | `left`, `center`, `right` | `center` |
| `chatPadding` | 0에서 12 | 4 |
| `messagePadding` | 0에서 8 | 2 |
| `userAlign` | `left`, `right` | `right` |
| `groupChatsByProject` | 프로젝트별 대화 묶기 | `true` |
| `showAgentName` | 답변 위에 에이전트 이름과 아이콘 표시 | `false` |
| `userBubble` | `true`, `false` | `true` |
| `composerPadding` | 0에서 8 | 3 |
| `composerMargin` | 0에서 6 | 1 |
| `welcomePosition` | `center`, `bottom` | `center` |
| `animateMascot` | `true`, `false`로 고양이와 강아지 동작 켜기와 끄기 | `true` |
| `showGames` | 채팅에서 미니게임 목록과 `F2` 단축키 사용 | `false` |
| `showSnow` | 채팅 배경에 내리는 눈 표시 | `false` |
| `showWinterScene` | 채팅 배경 아래쪽에 눈 덮인 풍경 표시 | `false` |

세로 사이드바에서는 `iconOrder`의 마지막 동작이 아래쪽에 고정됩니다. `cat`과 `folded`는 탐색 버튼에 캐릭터를 표시합니다. `new`는 새 채팅, `chats`는 대화 목록, `chat`은 현재 대화, `git`은 변경 사항, `menu`는 메뉴입니다. `mark`는 첫 화면과 답변의 아이콘을 정합니다. `mark`에 `cat`이나 `puppy`를 지정하면 입력창 위의 캐릭터도 바뀝니다.

다음 항목은 모두 기본값이 `true`입니다. 숨길 항목만 `false`로 바꾸세요.

- 사이드바와 상단에는 `showBadge` 변경 개수, `showProject` 프로젝트, `showBranch` 브랜치가 있습니다.
- 대화에는 `showMascot` 첫 화면과 답변의 아이콘 및 입력창 위 캐릭터, `showQuickActions` 첫 화면 바로 가기가 있습니다.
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
