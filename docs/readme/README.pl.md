# vstui

Edytor kodu dla terminala, który działa jak VS Code: te same polecenia, klawisze, pliki ustawień i motywy.

[English](../../README.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Italiano](README.it.md) · [Português (Brasil)](README.pt-BR.md) · [Русский](README.ru.md) · [Türkçe](README.tr.md) · **Polski** · [Čeština](README.cs.md) · [Magyar](README.hu.md)

![vstui · Czat · Git](../images/workspace.svg)

## Funkcje

- **Środowisko pracy**: Eksplorator, karty edytora, Go to File (Ctrl+P), paleta poleceń (Ctrl+Shift+P, F1) i pasek stanu. Mysz też działa.
- **Edycja**: wiele kursorów, cofanie i ponawianie, znajdowanie i zamiana w pliku (wielkość liter, całe wyrazy, wyrażenia regularne), wyszukiwanie i zamiana w wielu plikach.
- **Zwijanie, konspekt i linki do strony nadrzędnej**: zwijanie bloków kodu (zakresy z serwera języka, a bez niego według wcięć i znaczników `#region`), symbole pliku w sekcji Konspekt eksploratora i pasek linków nad edytorem.
- **Kolorowanie składni** za pomocą tree-sitter dla Rust, TypeScript, JavaScript i JSON.
- **Funkcje językowe** z serwerów języka (LSP): podpowiedzi po najechaniu, uzupełnianie, przejdź do definicji, odwołania, zmiana nazwy, formatowanie, symbole i problemy. vstui uruchamia rust-analyzer, typescript-language-server, pyright, gopls, clangd i vscode-json-language-server, gdy są w zmiennej PATH. Można dodać inne.
- **Kontrola źródła** z git: zmiany, przygotowanie do zatwierdzenia, cofnięcie przygotowania, odrzucenie, zatwierdzenie, gałąź na pasku stanu i znaczniki zmian na marginesie edytora.
- **Zintegrowany terminal** w panelu, z kilkoma terminalami.
- **Uruchamianie i debugowanie** z adapterami debugowania (DAP) i `launch.json`: punkty przerwania, wykonywanie krok po kroku, stos wywołań, zmienne, wyrażenia kontrolne i konsola debugowania. Domyślnie: lldb-dap, debugpy i dlv.
- **Zadania** z `tasks.json` (Run Task, Run Build Task) z dopasowywaniem problemów, takim jak `$tsc` i `$rustc`.
- **Fragmenty kodu** w formacie VS Code, dla użytkownika i dla obszaru roboczego.
- **Ustawienia** w widoku ustawień i w `settings.json`, dla użytkownika i dla obszaru roboczego (także `.vscode/settings.json`).
- **Skróty klawiaturowe** w `keybindings.json` z klauzulami `when` oraz edytor skrótów klawiaturowych.
- **Motywy kolorów**: Dark Modern, Light Modern, Dark+, Light+, Dark (Visual Studio), Light (Visual Studio), Dark High Contrast oraz motywy z rozszerzeń.
- **Rozszerzenia** z Open VSX lub z pliku VSIX. vstui uruchamia rozszerzenia VS Code z częścią API `vscode` (polecenia, ustawienia, elementy paska stanu, kanały wyjściowe i dostawcy języka). Webview, widoki drzewa i edytory niestandardowe nie są obsługiwane.
- **Remote-SSH**: otwieranie folderu na innym komputerze. vstui instaluje tam swój serwer.
- **Zaufanie obszaru roboczego**: nic z folderu nie działa, dopóki mu nie zaufasz. Serwery języka czekają, a zadania i sesje debugowania najpierw pytają o zgodę.
- **Widok Agents**: czat z agentem programistycznym, który działa jako program wiersza poleceń (ustawienie `agents.provider`).
- **Podgląd Markdown** (Ctrl+Shift+V, Ctrl+K V), z ustawieniami `markdown.*`.
- **Języki interfejsu**: interfejs w 14 językach pakietów językowych VS Code oprócz angielskiego (Configure Display Language, `--locale`).

## Wymagania

- macOS lub Linux.
- [Bun](https://bun.sh) (CI testuje z Bun 1.4.5).
- [Rust](https://www.rust-lang.org/tools/install), stabilny zestaw narzędzi (crate'y używają edycji 2024).
- git, dla Kontroli źródła.
- ssh, dla Remote-SSH.
- Terminal z true color. Zalecane:
  - **Protokół klawiatury Kitty** (Ghostty, Kitty, WezTerm, foot, …). Klawisze takie jak Ctrl+Shift+P, Ctrl+, i Ctrl+\` go wymagają. Bez niego naciśnij F1: paleta poleceń uruchamia każde polecenie.
  - **Grafika Kitty lub Sixel**, dla ikon paska działań i obrazów w podglądzie Markdown. Inne terminale pokazują ikony o szerokości jednej komórki.
  - Czcionka **Nerd Font**, dla ikon na pasku stanu. Bez niej ustaw `VSTUI_ICONS=unicode`.
- Opcjonalnie: serwery języka i adaptery debugowania w zmiennej PATH.

## Instalacja

Budowanie ze źródeł:

```sh
git clone https://github.com/SteelCrab/vstui.git
cd vstui
bun install
cargo build --release -p vstui-server
```

Aby uzyskać polecenie `vstui`, połącz pakiet UI:

```sh
cd packages/ui
bun link
```

To umieszcza `vstui` w globalnym folderze bin programu Bun (domyślnie `~/.bun/bin`; `bun pm bin -g` wypisuje jego ścieżkę). Ten folder musi być w zmiennej PATH. Aby usunąć polecenie, uruchom `bun unlink` w `packages/ui`.

## Uruchamianie

```sh
vstui                    # the current folder
vstui ~/projects/app     # a folder
vstui src/main.rs        # a file and its folder
vstui --locale ja        # the UI in Japanese for this run
vstui --diff old.rs new.rs
vstui --help
```

Bez `bun link` uruchom plik wejściowy z folderu repozytorium:

```sh
bun packages/ui/src/main.ts [folder | file]
```

Plik, który jeszcze nie istnieje, jest tworzony przy zapisie.

UI uruchamia serwer `vstui-server`. Szuka go w tej kolejności: `$VSTUI_SERVER`, `target/debug/vstui-server`, `target/release/vstui-server` (w repozytorium). Gdy istnieją oba buildy, używany jest build debug.

### Folder na innym komputerze (Remote-SSH)

```sh
vstui --remote ssh-remote+devbox ~/projects/app
vstui --remote ssh-remote+dev@192.0.2.10 /srv/app
vstui --folder-uri vscode-remote://ssh-remote+devbox/home/dev/app
```

- Host to to, co przyjmuje `ssh`: `user@host` lub `Host` z Twojej konfiguracji SSH.
- ssh musi logować się bez pytania o hasło (kluczem lub agentem SSH).
- Bez folderu zdalnego otwiera się folder domowy na komputerze zdalnym.
- vstui kopiuje swój `vstui-server` do `~/.vstui/bin/vstui-server` na hoście, gdy go tam brak lub ma inną wersję. Działa to, gdy host ma ten sam system operacyjny i ten sam typ procesora co Twój komputer. W przeciwnym razie umieść pasujący build pod tą ścieżką (ustawienie `remote.SSH.serverPath`).
- W aplikacji użyj **Remote-SSH: Connect to Host...** w palecie poleceń albo kliknij ikonę zdalną po lewej stronie paska stanu.

## Użycie

vstui używa nazw poleceń VS Code i jego domyślnych klawiszy dla Linuksa i Windowsa, z Ctrl. Jeśli Twój terminal wysyła klawisz Cmd (protokół klawiatury Kitty), Cmd działa zamiast Ctrl. Każde polecenie jest w palecie poleceń: naciśnij F1 lub Ctrl+Shift+P i wpisz część nazwy. Paleta poleceń najpierw pokazuje ostatnio używane polecenia i tylko te, które mają teraz zastosowanie (klauzule `when` z VS Code). Clear Command History czyści tę listę.

| Zadanie | Klawisze | Polecenie w palecie |
| --- | --- | --- |
| Czat | Ctrl+L | Agents: Workspace |
| Agenci | Ctrl+U | Agents: Provider |
| Nowy czat | Ctrl+N | Agents: New Chat |
| Czaty | Ctrl+R | Agents: Chats |
| Zmiany | Ctrl+G | Git: Changes |
| Otwórz plik według nazwy | Ctrl+P | Go to File |
| Uruchom dowolne polecenie | Ctrl+Shift+P, F1 | Show All Commands |
| Zapisz | Ctrl+S | File: Save |
| Zamknij edytor | Ctrl+W | View: Close Editor |
| Następny lub poprzedni edytor | Ctrl+PageDown, Ctrl+PageUp | View: Next Editor, View: Previous Editor |
| Znajdź, zamień w pliku | Ctrl+F, Ctrl+H | Find, Replace |
| Szukaj we wszystkich plikach | Ctrl+Shift+F | Search: Find in Files |
| Eksplorator | Ctrl+Shift+E | View: Show Explorer |
| Kontrola źródła | Ctrl+Shift+G | View: Show Source Control |
| Pokaż lub ukryj pasek boczny | Ctrl+B | View: Toggle Sidebar |
| Przełącz między paskiem bocznym a edytorem | Ctrl+E | View: Focus into Primary Side Bar |
| Terminal | Ctrl+\` | View: Toggle Terminal |
| Nowy terminal | Ctrl+Shift+\` | Terminal: Create New Terminal |
| Problemy | Ctrl+Shift+M | View: Toggle Problems |
| Przejdź do definicji, odwołań | F12, Shift+F12 | Go to Definition, Go to References |
| Zmień nazwę symbolu | F2 | Rename Symbol |
| Pokaż uzupełnienia | Ctrl+Space | Trigger Suggest |
| Sformatuj plik | Shift+Alt+F | Format Document |
| Szybka poprawka | Ctrl+. | Quick Fix... |
| Popraw automatycznie | Shift+Alt+. | Auto Fix... |
| Refaktoryzuj | Ctrl+Shift+R | Refactor... |
| Akcja źródłowa |  | Source Action... |
| Organizuj importy | Shift+Alt+O | Organize Imports |
| Popraw wszystko |  | Fix All |
| Wyzwól wskazówki dotyczące parametrów | Ctrl+Shift+Space | Trigger Parameter Hints |
| Przejdź do następnego wyróżnionego symbolu | F7 | Go to Next Symbol Highlight |
| Przejdź do poprzedniego wyróżnionego symbolu | Shift+F7 | Go to Previous Symbol Highlight |
| Przejdź do symbolu w obszarze roboczym | Ctrl+T | Go to Symbol in Workspace... |
| Rozszerz zaznaczenie | Shift+Alt+Right | Expand Selection |
| Zmniejsz zaznaczenie | Shift+Alt+Left | Shrink Selection |
| Formatuj zaznaczenie | Ctrl+K Ctrl+F | Format Selection |
| Porównaj aktywny plik z... |  | File: Compare Active File With... |
| Porównaj aktywny plik z zapisanym | Ctrl+K D | File: Compare Active File with Saved |
| Wybierz do porównania |  | File: Select for Compare |
| Porównaj z wybranym |  | File: Compare with Selected |
| Przejdź do następnej zmiany | N | Go to Next Change |
| Przejdź do poprzedniej zmiany | P | Go to Previous Change |
| Przełącz widok wbudowany | Tab | Diff Editor: Toggle Inline View |
| Otwórz plik | Enter | Git: Open File |
| Dodaj kursor powyżej lub poniżej | Ctrl+Alt+Up, Ctrl+Alt+Down | Edit: Add Cursor Above, Edit: Add Cursor Below |
| Zwinięcie, rozwinięcie bloku | Ctrl+Shift+[, Ctrl+Shift+] | Fold, Unfold |
| Zwinięcie wszystkiego, rozwinięcie wszystkiego | Ctrl+K Ctrl+0, Ctrl+K Ctrl+J | Fold All, Unfold All |
| Przejście do pliku lub symbolu w pasku linków | Ctrl+Shift+. | Focus and Select Breadcrumbs |
| Rozpocznij debugowanie, kontynuuj | F5 | Debug: Start Debugging, Debug: Continue |
| Przełącz punkt przerwania | F9 | Debug: Toggle Breakpoint |
| Krok z pominięciem, ze wstąpieniem, z wyjściem | F10, F11, Shift+F11 | Debug: Step Over, Debug: Step Into, Debug: Step Out |
| Zatrzymaj debugowanie | Shift+F5 | Debug: Stop |
| Uruchom zadanie kompilacji, dowolne zadanie | Ctrl+Shift+B | Tasks: Run Build Task, Tasks: Run Task |
| Ustawienia | Ctrl+, | Preferences: Open Settings |
| Skróty klawiaturowe | Ctrl+K Ctrl+S | Preferences: Open Keyboard Shortcuts |
| Motyw kolorów | Ctrl+K Ctrl+T | Preferences: Color Theme |
| Podgląd Markdown, podgląd z boku | Ctrl+Shift+V, Ctrl+K V | Markdown: Open Preview, Markdown: Open Preview to the Side |
| Zmiana języka interfejsu | | Configure Display Language |
| Rozszerzenia | Ctrl+Shift+X | View: Show Extensions |
| Agents | Ctrl+Alt+I | Agents: Open Chat |
| Zakończ | Ctrl+Q | Quit |

W Go to File wpisz `>`, aby wyświetlić polecenia, i `@`, aby wyświetlić symbole pliku.

Wpisz `#` w Go to File, aby wyszukać symbole w całym obszarze roboczym. Kliknij żarówkę obok wiersza, aby otworzyć szybkie poprawki. Zmiany tekstu w innych plikach pojawiają się w niezapisanych kartach. Tworzenie, zmiana nazwy i usuwanie plików działają natychmiast.

W kontroli źródła zmiany porównują indeks z drzewem roboczym, w tym niezapisane zmiany. Zmiany przygotowane porównują HEAD z indeksem. Porównanie jest tylko do odczytu. Enter otwiera wybrany wiersz do edycji. Każda strona obsługuje do 2 MiB i 100 000 wierszy tekstu UTF-8. `∅` oznacza brak końcowego znaku nowego wiersza.

## Konfiguracja

vstui odczytuje formaty plików VS Code (JSON z komentarzami).

| Plik | Gdzie |
| --- | --- |
| Ustawienia użytkownika | `~/.config/vstui/settings.json` |
| Skróty klawiaturowe | `~/.config/vstui/keybindings.json` |
| Fragmenty kodu użytkownika | `~/.config/vstui/snippets/<language>.json`, `~/.config/vstui/snippets/*.code-snippets` |
| Zaufane foldery | `~/.config/vstui/trusted-folders.json` |
| Język interfejsu | `~/.config/vstui/argv.json` (`"locale": "ko"`) |
| Historia poleceń | `~/.config/vstui/command-history.json` |
| Ustawienia obszaru roboczego | `.vscode/settings.json`, `.vstui/settings.json` (ten ma pierwszeństwo, gdy istnieją oba) |
| Zadania | `.vscode/tasks.json`, `.vstui/tasks.json` |
| Konfiguracje uruchamiania | `.vscode/launch.json`, `.vstui/launch.json` |
| Fragmenty kodu obszaru roboczego | `.vscode/*.code-snippets` |
| Rozszerzenia | `~/.vstui/extensions/` |

Folderem użytkownika jest `$VSTUI_CONFIG_DIR`, a jeśli go brak, `$XDG_CONFIG_HOME/vstui`, a jeśli i jego brak, `~/.config/vstui`.

Przykładowy `settings.json`:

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

Ustawienia, które wybierają program do uruchomienia (serwery języka, adaptery debugowania, powłoka terminala, ssh, agenci) lub zmieniają ustawienie bezpieczeństwa, działają tylko w ustawieniach użytkownika. Sklonowane repozytorium nie może ich ustawić.

Zmienne środowiskowe:

| Zmienna | Zastosowanie |
| --- | --- |
| `VSTUI_SERVER` | Ścieżka pliku binarnego `vstui-server`. |
| `VSTUI_ICONS` | `nerd`: ikony Nerd Font o szerokości jednej komórki. `unicode`: zwykłe symbole. Domyślnie pasek działań pokazuje obrazy ikon, jeśli terminal potrafi je narysować. |
| `VSTUI_CONFIG_DIR` | Folder pliku `settings.json` użytkownika (domyślnie `~/.config/vstui`). |
| `VSTUI_EXTENSIONS_DIR` | Folder zainstalowanych rozszerzeń (domyślnie `~/.vstui/extensions`). |

## Zrzuty ekranu

![vstui z Eksploratorem, plikiem Rust w edytorze i paskiem stanu](../images/editor.svg)

Paleta poleceń (Ctrl+Shift+P):

![Paleta poleceń z poleceniami pasującymi do „toggle” i ich klawiszami](../images/command-palette.svg)

Wyszukiwanie w plikach (Ctrl+Shift+F):

![Widok wyszukiwania z dopasowaniami „counts” w pięciu plikach](../images/search.svg)

Kontrola źródła (Ctrl+Shift+G), ze znacznikami zmian na marginesie:

![Widok Kontroli źródła z jednym przygotowanym plikiem, dwiema zmianami i komunikatem zatwierdzenia](../images/source-control.svg)

Zintegrowany terminal (Ctrl+\`):

![Terminal pod edytorem, który pokazuje git log i ls](../images/terminal.svg)

Podgląd Markdown z boku (Ctrl+K V):

![README w edytorze i jego podgląd z boku, z blokiem kodu, tabelą i listą zadań](../images/markdown-preview.svg)

Ustawienia z motywem Light Modern (Ctrl+,):

![Widok ustawień przefiltrowany do ustawień edytora, z motywem Light Modern](../images/settings-light.svg)

## Rozwój

```sh
bun run dev              # builds the debug server, then opens the repository folder in vstui
bun run dev ~/project    # the same, with another folder
```

Kontrole, które uruchamia CI:

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo build -p vstui-server
cargo test --workspace
bun run typecheck
bun test --timeout 30000 packages/ui
```

Testy UI uruchamiają serwer debug, więc najpierw go zbuduj. `bun run test` uruchamia build i oba zestawy testów.

Aby ponownie wykonać zrzuty ekranu w `docs/images` z prawdziwej aplikacji, uruchom `bun run screenshots`. Używa ona przykładowego projektu w folderze tymczasowym i nigdy nie czyta Twoich własnych ustawień.

Struktura projektu:

- `crates/core`: bufor tekstu, dokumenty, cofanie, kolorowanie składni, wyszukiwanie i diff.
- `crates/protocol`: typy JSON-RPC serwera i UI.
- `crates/server`: plik binarny `vstui-server` (pliki, git, ustawienia, serwery języka, terminale, adaptery debugowania, zadania).
- `packages/ui`: UI terminala (Bun i [OpenTUI](https://github.com/anomalyco/opentui)).
- `packages/protocol`: typy TypeScript wygenerowane z `crates/protocol`.

## Licencja

MIT. Ikony paska działań to [Codicons](../../packages/ui/assets/icons/README.md) (CC BY 4.0). Wbudowane motywy kolorów pochodzą z VS Code ([MIT](../../packages/ui/themes/LICENSE.txt)).
