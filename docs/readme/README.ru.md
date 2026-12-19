# vstui

Редактор кода для терминала, который работает как VS Code: те же команды, клавиши, файлы настроек и темы.

[English](../../README.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Italiano](README.it.md) · [Português (Brasil)](README.pt-BR.md) · **Русский** · [Türkçe](README.tr.md) · [Polski](README.pl.md) · [Čeština](README.cs.md) · [Magyar](README.hu.md)

![vstui · Чат · Git](../images/workspace.svg)

## Возможности

- **Интерфейс**: проводник, вкладки редактора, Go to File (Ctrl+P), палитра команд (Ctrl+Shift+P, F1) и строка состояния. Мышь тоже работает.
- **Редактирование**: несколько курсоров, отмена и повтор, поиск и замена в файле (с учетом регистра, по целому слову, регулярные выражения), поиск и замена по нескольким файлам.
- **Сворачивание, структура и элементы навигации**: сворачивание блоков кода (диапазоны от языкового сервера, иначе по отступам и меткам `#region`), символы файла в разделе «Структура» проводника и панель элементов навигации над редактором.
- **Подсветка синтаксиса** с помощью tree-sitter для Rust, TypeScript, JavaScript и JSON.
- **Языковые функции** от языковых серверов (LSP): подсказки при наведении, автодополнение, переход к определению, ссылки, переименование, форматирование, символы и проблемы. vstui запускает rust-analyzer, typescript-language-server, pyright, gopls, clangd и vscode-json-language-server, если они есть в PATH. Можно добавить и другие.
- **Система управления версиями** с git: изменения, индексирование и его отмена, отмена изменений, фиксация, ветка в строке состояния и метки изменений на полях редактора.
- **Встроенный терминал** на панели, можно открыть несколько терминалов.
- **Запуск и отладка** с адаптерами отладки (DAP) и `launch.json`: точки останова, пошаговое выполнение, стек вызовов, переменные, контрольные значения и консоль отладки. По умолчанию: lldb-dap, debugpy и dlv.
- **Задачи** из `tasks.json` (Run Task, Run Build Task) с сопоставителями проблем, например `$tsc` и `$rustc`.
- **Фрагменты кода** в формате VS Code, для пользователя и для рабочей области.
- **Параметры** в окне параметров и в `settings.json`, для пользователя и для рабочей области (также `.vscode/settings.json`).
- **Сочетания клавиш** в `keybindings.json` с условиями `when` и редактор сочетаний клавиш.
- **Цветовые темы**: Dark Modern, Light Modern, Dark+, Light+, Dark (Visual Studio), Light (Visual Studio), Dark High Contrast и темы из расширений.
- **Расширения** из Open VSX или из файла VSIX. vstui запускает расширения VS Code с частью API `vscode` (команды, параметры, элементы строки состояния, каналы вывода и языковые поставщики). Webview, представления в виде дерева и пользовательские редакторы не поддерживаются.
- **Remote-SSH**: открывайте папку на другом компьютере. vstui устанавливает туда свой сервер.
- **Доверие рабочей области**: ничего из папки не запускается, пока вы ей не доверяете. Языковые серверы ждут, а задачи и сеансы отладки сначала спрашивают разрешение.
- **Агенты**: чат с агентом для программирования, который работает как программа командной строки (параметр `agents.provider`).
- **Предварительный просмотр Markdown** (Ctrl+Shift+V, Ctrl+K V) с параметрами `markdown.*`.
- **Языки интерфейса**: интерфейс на 14 языках языковых пакетов VS Code, кроме английского (Configure Display Language, `--locale`).

## Требования

- macOS или Linux.
- [Bun](https://bun.sh) (CI тестирует с Bun 1.4.5).
- [Rust](https://www.rust-lang.org/tools/install), стабильный набор инструментов (крейты используют редакцию 2024).
- git — для системы управления версиями.
- ssh — для Remote-SSH.
- Терминал с поддержкой true color. Рекомендуется:
  - **Протокол клавиатуры Kitty** (Ghostty, Kitty, WezTerm, foot, …). Он нужен для таких клавиш, как Ctrl+Shift+P, Ctrl+, и Ctrl+\`. Без него нажмите F1: палитра команд запускает любую команду.
  - **Графика Kitty или Sixel** — для значков панели действий и изображений в предварительном просмотре Markdown. В других терминалах значки занимают одну ячейку.
  - Шрифт **Nerd Font** — для значков в строке состояния. Без него задайте `VSTUI_ICONS=unicode`.
- Необязательно: языковые серверы и адаптеры отладки в PATH.

## Установка

Сборка из исходного кода:

```sh
git clone https://github.com/SteelCrab/vstui.git
cd vstui
bun install
cargo build --release -p vstui-server
```

Чтобы получить команду `vstui`, свяжите пакет UI:

```sh
cd packages/ui
bun link
```

Команда `vstui` появится в глобальной папке bin для Bun (по умолчанию `~/.bun/bin`; путь выводит `bun pm bin -g`). Эта папка должна быть в PATH. Чтобы удалить команду, выполните `bun unlink` в `packages/ui`.

## Запуск

```sh
vstui                    # the current folder
vstui ~/projects/app     # a folder
vstui src/main.rs        # a file and its folder
vstui --locale ja        # the UI in Japanese for this run
vstui --diff old.rs new.rs
vstui --help
```

Без `bun link` запускайте входной файл из папки репозитория:

```sh
bun packages/ui/src/main.ts [folder | file]
```

Файл, которого еще нет, создается при сохранении.

UI запускает сервер `vstui-server`. Сервер ищется в таком порядке: `$VSTUI_SERVER`, `target/debug/vstui-server`, `target/release/vstui-server` (в репозитории). Если есть обе сборки, используется отладочная.

### Папка на другом компьютере (Remote-SSH)

```sh
vstui --remote ssh-remote+devbox ~/projects/app
vstui --remote ssh-remote+dev@192.0.2.10 /srv/app
vstui --folder-uri vscode-remote://ssh-remote+devbox/home/dev/app
```

- Хост указывается так же, как для `ssh`: `user@host` или `Host` из вашей конфигурации SSH.
- ssh должен входить без запроса пароля (по ключу или через SSH-агент).
- Если удаленная папка не указана, открывается домашняя папка на удаленном компьютере.
- vstui копирует свой `vstui-server` в `~/.vstui/bin/vstui-server` на хосте, если его там нет или там другая версия. Это работает, когда у хоста та же ОС и тот же тип процессора, что и у вашего компьютера. Иначе положите подходящую сборку по этому пути (параметр `remote.SSH.serverPath`).
- В приложении выберите **Remote-SSH: Connect to Host...** в палитре команд или нажмите значок удаленного подключения слева в строке состояния.

## Использование

vstui использует названия команд VS Code и его стандартные клавиши для Linux и Windows, с Ctrl. Если терминал передает клавишу Cmd (протокол клавиатуры Kitty), Cmd работает вместо Ctrl. Все команды есть в палитре команд: нажмите F1 или Ctrl+Shift+P и введите часть названия. Палитра команд сначала показывает недавно использованные команды и только те команды, которые доступны сейчас (условия `when` из VS Code). Clear Command History очищает этот список.

| Задача | Клавиши | Команда в палитре |
| --- | --- | --- |
| Чат | Ctrl+L | Agents: Workspace |
| Агенты | Ctrl+U | Agents: Provider |
| Новый чат | Ctrl+N | Agents: New Chat |
| Чаты | Ctrl+R | Agents: Chats |
| Изменения | Ctrl+G | Git: Changes |
| Открыть файл по имени | Ctrl+P | Go to File |
| Выполнить любую команду | Ctrl+Shift+P, F1 | Show All Commands |
| Сохранить | Ctrl+S | File: Save |
| Закрыть редактор | Ctrl+W | View: Close Editor |
| Следующий или предыдущий редактор | Ctrl+PageDown, Ctrl+PageUp | View: Next Editor, View: Previous Editor |
| Найти, заменить в файле | Ctrl+F, Ctrl+H | Find, Replace |
| Искать во всех файлах | Ctrl+Shift+F | Search: Find in Files |
| Проводник | Ctrl+Shift+E | View: Show Explorer |
| Система управления версиями | Ctrl+Shift+G | View: Show Source Control |
| Показать или скрыть боковую панель | Ctrl+B | View: Toggle Sidebar |
| Перейти между боковой панелью и редактором | Ctrl+E | View: Focus into Primary Side Bar |
| Терминал | Ctrl+\` | View: Toggle Terminal |
| Новый терминал | Ctrl+Shift+\` | Terminal: Create New Terminal |
| Проблемы | Ctrl+Shift+M | View: Toggle Problems |
| Перейти к определению, к ссылкам | F12, Shift+F12 | Go to Definition, Go to References |
| Переименовать символ | F2 | Rename Symbol |
| Показать варианты автодополнения | Ctrl+Space | Trigger Suggest |
| Отформатировать файл | Shift+Alt+F | Format Document |
| Быстрое исправление | Ctrl+. | Quick Fix... |
| Автоматическое исправление | Shift+Alt+. | Auto Fix... |
| Рефакторинг | Ctrl+Shift+R | Refactor... |
| Действие с исходным кодом |  | Source Action... |
| Упорядочить импорты | Shift+Alt+O | Organize Imports |
| Исправить все |  | Fix All |
| Показать подсказки по параметрам | Ctrl+Shift+Space | Trigger Parameter Hints |
| Перейти к следующему выделенному символу | F7 | Go to Next Symbol Highlight |
| Перейти к предыдущему выделенному символу | Shift+F7 | Go to Previous Symbol Highlight |
| Перейти к символу в рабочей области | Ctrl+T | Go to Symbol in Workspace... |
| Расширить выделение | Shift+Alt+Right | Expand Selection |
| Сузить выделение | Shift+Alt+Left | Shrink Selection |
| Форматировать выделенный фрагмент | Ctrl+K Ctrl+F | Format Selection |
| Сравнить активный файл с... |  | File: Compare Active File With... |
| Сравнить активный файл с сохраненным | Ctrl+K D | File: Compare Active File with Saved |
| Выбрать для сравнения |  | File: Select for Compare |
| Сравнить с выбранным |  | File: Compare with Selected |
| Перейти к следующему изменению | N | Go to Next Change |
| Перейти к предыдущему изменению | P | Go to Previous Change |
| Переключить встроенный режим | Tab | Diff Editor: Toggle Inline View |
| Открыть файл | Enter | Git: Open File |
| Добавить курсор выше или ниже | Ctrl+Alt+Up, Ctrl+Alt+Down | Edit: Add Cursor Above, Edit: Add Cursor Below |
| Свернуть, развернуть блок | Ctrl+Shift+[, Ctrl+Shift+] | Fold, Unfold |
| Свернуть все, развернуть все | Ctrl+K Ctrl+0, Ctrl+K Ctrl+J | Fold All, Unfold All |
| Перейти к файлу или символу в элементах навигации | Ctrl+Shift+. | Focus and Select Breadcrumbs |
| Начать отладку, продолжить | F5 | Debug: Start Debugging, Debug: Continue |
| Поставить или снять точку останова | F9 | Debug: Toggle Breakpoint |
| Шаг с обходом, с заходом, с выходом | F10, F11, Shift+F11 | Debug: Step Over, Debug: Step Into, Debug: Step Out |
| Остановить отладку | Shift+F5 | Debug: Stop |
| Запустить задачу сборки, любую задачу | Ctrl+Shift+B | Tasks: Run Build Task, Tasks: Run Task |
| Параметры | Ctrl+, | Preferences: Open Settings |
| Сочетания клавиш | Ctrl+K Ctrl+S | Preferences: Open Keyboard Shortcuts |
| Цветовая тема | Ctrl+K Ctrl+T | Preferences: Color Theme |
| Предварительный просмотр Markdown, просмотр сбоку | Ctrl+Shift+V, Ctrl+K V | Markdown: Open Preview, Markdown: Open Preview to the Side |
| Сменить язык интерфейса | | Configure Display Language |
| Расширения | Ctrl+Shift+X | View: Show Extensions |
| Агенты | Ctrl+Alt+I | Agents: Open Chat |
| Выйти | Ctrl+Q | Quit |

В Go to File введите `>` для команд и `@` для символов файла.

Введите `#` в Go to File для поиска символов во всей рабочей области. Нажмите лампочку у строки, чтобы открыть быстрые исправления. Текстовые изменения в других файлах появятся в несохранённых вкладках. Создание, переименование и удаление файлов сразу применяются на диске.

В системе управления версиями изменения сравнивают индекс с рабочим деревом, включая несохраненные правки. Подготовленные изменения сравнивают HEAD с индексом. Сравнение доступно только для чтения. Нажмите Enter, чтобы открыть выбранную строку в редакторе. Для каждой стороны допускается до 2 МиБ и 100 000 строк текста UTF-8. `∅` означает, что в конце файла нет перевода строки.

## Настройка

vstui читает форматы файлов VS Code (JSON с комментариями).

| Файл | Где |
| --- | --- |
| Параметры пользователя | `~/.config/vstui/settings.json` |
| Сочетания клавиш | `~/.config/vstui/keybindings.json` |
| Фрагменты кода пользователя | `~/.config/vstui/snippets/<language>.json`, `~/.config/vstui/snippets/*.code-snippets` |
| Доверенные папки | `~/.config/vstui/trusted-folders.json` |
| Язык интерфейса | `~/.config/vstui/argv.json` (`"locale": "ko"`) |
| Журнал команд | `~/.config/vstui/command-history.json` |
| Параметры рабочей области | `.vscode/settings.json`, `.vstui/settings.json` (при наличии обоих действует этот) |
| Задачи | `.vscode/tasks.json`, `.vstui/tasks.json` |
| Конфигурации запуска | `.vscode/launch.json`, `.vstui/launch.json` |
| Фрагменты кода рабочей области | `.vscode/*.code-snippets` |
| Расширения | `~/.vstui/extensions/` |

Папка пользователя — это `$VSTUI_CONFIG_DIR`, иначе `$XDG_CONFIG_HOME/vstui`, иначе `~/.config/vstui`.

Пример `settings.json`:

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

Параметры, которые выбирают программу для запуска (языковые серверы, адаптеры отладки, оболочка терминала, ssh, агенты) или меняют параметр безопасности, работают только в параметрах пользователя. Клонированный репозиторий не может их задать.

Переменные среды:

| Переменная | Назначение |
| --- | --- |
| `VSTUI_SERVER` | Путь к исполняемому файлу `vstui-server`. |
| `VSTUI_ICONS` | `nerd`: значки Nerd Font в одну ячейку. `unicode`: простые символы. По умолчанию панель действий показывает изображения значков, если терминал может их нарисовать. |
| `VSTUI_CONFIG_DIR` | Папка пользовательского `settings.json` (по умолчанию `~/.config/vstui`). |
| `VSTUI_EXTENSIONS_DIR` | Папка установленных расширений (по умолчанию `~/.vstui/extensions`). |

## Снимки экрана

![vstui с проводником, файлом Rust в редакторе и строкой состояния](../images/editor.svg)

Палитра команд (Ctrl+Shift+P):

![Палитра команд с командами, которые соответствуют «toggle», и их клавишами](../images/command-palette.svg)

Поиск по файлам (Ctrl+Shift+F):

![Окно поиска с совпадениями «counts» в пяти файлах](../images/search.svg)

Система управления версиями (Ctrl+Shift+G) с метками изменений на полях:

![Окно системы управления версиями с проиндексированным файлом, двумя изменениями и сообщением фиксации](../images/source-control.svg)

Встроенный терминал (Ctrl+\`):

![Терминал под редактором с выводом git log и ls](../images/terminal.svg)

Предварительный просмотр Markdown сбоку (Ctrl+K V):

![README в редакторе и его предварительный просмотр сбоку с блоком кода, таблицей и списком задач](../images/markdown-preview.svg)

Параметры с темой Light Modern (Ctrl+,):

![Окно параметров с фильтром по параметрам редактора и темой Light Modern](../images/settings-light.svg)

## Разработка

```sh
bun run dev              # builds the debug server, then opens the repository folder in vstui
bun run dev ~/project    # the same, with another folder
```

Проверки, которые выполняет CI:

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo build -p vstui-server
cargo test --workspace
bun run typecheck
bun test --timeout 30000 packages/ui
```

Тесты UI запускают отладочный сервер, поэтому сначала соберите его. `bun run test` выполняет сборку и оба набора тестов.

Чтобы заново сделать снимки экрана в `docs/images` из настоящего приложения, выполните `bun run screenshots`. Команда использует пример проекта во временной папке и никогда не читает ваши собственные параметры.

Структура проекта:

- `crates/core`: текстовый буфер, документы, отмена, подсветка синтаксиса, поиск и diff.
- `crates/protocol`: типы JSON-RPC для сервера и UI.
- `crates/server`: исполняемый файл `vstui-server` (файлы, git, параметры, языковые серверы, терминалы, адаптеры отладки, задачи).
- `packages/ui`: терминальный UI (Bun и [OpenTUI](https://github.com/anomalyco/opentui)).
- `packages/protocol`: типы TypeScript, созданные из `crates/protocol`.

## Лицензия

MIT. Значки панели действий — это [Codicons](../../packages/ui/assets/icons/README.md) (CC BY 4.0). Встроенные цветовые темы взяты из VS Code ([MIT](../../packages/ui/themes/LICENSE.txt)).
