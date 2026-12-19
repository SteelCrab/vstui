# vstui

Ein Code-Editor für das Terminal, der wie VS Code funktioniert: dieselben Befehle, Tasten, Einstellungsdateien und Designs.

[English](../../README.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · **Deutsch** · [Français](README.fr.md) · [Español](README.es.md) · [Italiano](README.it.md) · [Português (Brasil)](README.pt-BR.md) · [Русский](README.ru.md) · [Türkçe](README.tr.md) · [Polski](README.pl.md) · [Čeština](README.cs.md) · [Magyar](README.hu.md)

![vstui · Chat · Git](../images/workspace.svg)

## Funktionen

- **Workbench**: Explorer, Editor-Registerkarten, Go to File (Ctrl+P), die Befehlspalette (Ctrl+Shift+P, F1) und eine Statusleiste. Die Maus funktioniert ebenfalls.
- **Bearbeiten**: mehrere Cursor, Rückgängig und Wiederholen, Suchen und Ersetzen in einer Datei (Groß-/Kleinschreibung, ganzes Wort, reguläre Ausdrücke), Suchen und Ersetzen in mehreren Dateien.
- **Falten, Gliederung und Breadcrumbs**: Codeblöcke falten (Bereiche vom Sprachserver, sonst nach Einrückung und `#region`-Markierungen), die Symbole der Datei im Abschnitt „Gliederung“ des Explorers und die Breadcrumbs-Leiste über dem Editor.
- **Syntaxhervorhebung** mit tree-sitter für Rust, TypeScript, JavaScript und JSON.
- **Sprachfunktionen** von Sprachservern (LSP): Hover, Vervollständigung, Gehe zu Definition, Verweise, Umbenennen, Formatierung, Symbole und Probleme. vstui startet rust-analyzer, typescript-language-server, pyright, gopls, clangd und vscode-json-language-server, wenn sie in Ihrem PATH liegen. Sie können weitere hinzufügen.
- **Quellcodeverwaltung** mit git: Änderungen, Bereitstellen, Bereitstellung aufheben, Verwerfen, Commit, der Branch in der Statusleiste und Änderungsmarkierungen im Bundsteg des Editors.
- **Integriertes Terminal** im Panel, mit mehreren Terminals.
- **Ausführen und Debuggen** mit Debugadaptern (DAP) und `launch.json`: Haltepunkte, schrittweise Ausführung, Aufrufliste, Variablen, Überwachen und die Debugkonsole. Standard: lldb-dap, debugpy und dlv.
- **Aufgaben** aus `tasks.json` (Run Task, Run Build Task) mit Problemabgleichern wie `$tsc` und `$rustc`.
- **Codeausschnitte** im Format von VS Code, für den Benutzer und für den Arbeitsbereich.
- **Einstellungen** in einer Einstellungsansicht und in `settings.json`, für den Benutzer und den Arbeitsbereich (auch `.vscode/settings.json`).
- **Tastenkombinationen** in `keybindings.json` mit `when`-Klauseln und ein Editor für Tastenkombinationen.
- **Farbdesigns**: Dark Modern, Light Modern, Dark+, Light+, Dark (Visual Studio), Light (Visual Studio), Dark High Contrast und Designs aus Erweiterungen.
- **Erweiterungen** aus Open VSX oder einer VSIX-Datei. vstui führt VS Code-Erweiterungen mit einem Teil der `vscode`-API aus (Befehle, Einstellungen, Statusleisteneinträge, Ausgabekanäle und Sprachanbieter). Webviews, Strukturansichten und benutzerdefinierte Editoren werden nicht unterstützt.
- **Remote-SSH**: einen Ordner auf einem anderen Rechner öffnen. vstui installiert dort seinen Server.
- **Arbeitsbereichsvertrauen**: Aus einem Ordner wird nichts ausgeführt, bevor Sie ihm vertrauen. Sprachserver warten, und Aufgaben und Debugsitzungen fragen zuerst nach.
- **Agents-Ansicht**: Chatten Sie mit einem Coding-Agent, der als Kommandozeilenprogramm läuft (Einstellung `agents.provider`).
- **Markdown-Vorschau** (Ctrl+Shift+V, Ctrl+K V), mit den `markdown.*`-Einstellungen.
- **Anzeigesprachen**: Die Oberfläche in den 14 Sprachen der VS Code-Sprachpakete neben Englisch (Configure Display Language, `--locale`).

## Voraussetzungen

- macOS oder Linux.
- [Bun](https://bun.sh) (die CI testet mit Bun 1.4.5).
- [Rust](https://www.rust-lang.org/tools/install), stabile Toolchain (die Crates verwenden Edition 2024).
- git, für die Quellcodeverwaltung.
- ssh, für Remote-SSH.
- Ein Terminal mit True Color. Empfohlen:
  - Das **Kitty-Tastaturprotokoll** (Ghostty, Kitty, WezTerm, foot, …). Tasten wie Ctrl+Shift+P, Ctrl+, und Ctrl+\` brauchen es. Ohne das Protokoll drücken Sie F1: Die Befehlspalette führt jeden Befehl aus.
  - **Kitty-Grafik oder Sixel**, für die Symbole der Aktivitätsleiste und die Bilder der Markdown-Vorschau. Andere Terminals zeigen Symbole, die eine Zelle breit sind.
  - Eine **Nerd Font**, für die Symbole in der Statusleiste. Ohne Nerd Font setzen Sie `VSTUI_ICONS=unicode`.
- Optional: Sprachserver und Debugadapter in Ihrem PATH.

## Installation

Aus dem Quellcode bauen:

```sh
git clone https://github.com/SteelCrab/vstui.git
cd vstui
bun install
cargo build --release -p vstui-server
```

Für einen `vstui`-Befehl verknüpfen Sie das UI-Paket:

```sh
cd packages/ui
bun link
```

Damit liegt `vstui` im globalen bin-Ordner von Bun (standardmäßig `~/.bun/bin`; `bun pm bin -g` gibt ihn aus). Dieser Ordner muss in Ihrem PATH liegen. Um den Befehl zu entfernen, führen Sie `bun unlink` in `packages/ui` aus.

## Starten

```sh
vstui                    # the current folder
vstui ~/projects/app     # a folder
vstui src/main.rs        # a file and its folder
vstui --locale ja        # the UI in Japanese for this run
vstui --diff old.rs new.rs
vstui --help
```

Ohne `bun link` starten Sie die Einstiegsdatei aus dem Repository-Ordner:

```sh
bun packages/ui/src/main.ts [folder | file]
```

Eine Datei, die noch nicht existiert, wird beim Speichern angelegt.

Die UI startet den Server `vstui-server`. Sie sucht ihn in dieser Reihenfolge: `$VSTUI_SERVER`, `target/debug/vstui-server`, `target/release/vstui-server` (im Repository). Wenn beide Builds vorhanden sind, wird der Debug-Build verwendet.

### Ein Ordner auf einem anderen Rechner (Remote-SSH)

```sh
vstui --remote ssh-remote+devbox ~/projects/app
vstui --remote ssh-remote+dev@192.0.2.10 /srv/app
vstui --folder-uri vscode-remote://ssh-remote+devbox/home/dev/app
```

- Der Host ist das, was `ssh` annimmt: `user@host` oder ein `Host` aus Ihrer SSH-Konfiguration.
- ssh muss sich ohne Passwortabfrage anmelden (mit einem Schlüssel oder einem SSH-Agent).
- Ohne Remote-Ordner öffnet sich der Home-Ordner auf dem Remote-Host.
- vstui kopiert seinen `vstui-server` nach `~/.vstui/bin/vstui-server` auf dem Host, wenn er dort fehlt oder eine andere Version hat. Das funktioniert, wenn der Host dasselbe Betriebssystem und denselben CPU-Typ hat wie Ihr Rechner. Andernfalls legen Sie einen passenden Build unter diesen Pfad (Einstellung `remote.SSH.serverPath`).
- Verwenden Sie in der App **Remote-SSH: Connect to Host...** in der Befehlspalette, oder klicken Sie auf das Remote-Symbol links in der Statusleiste.

## Verwendung

vstui verwendet die Befehlsnamen von VS Code und dessen Standardtasten für Linux und Windows, mit Ctrl. Wenn Ihr Terminal die Cmd-Taste sendet (Kitty-Tastaturprotokoll), funktioniert Cmd anstelle von Ctrl. Alle Befehle sind in der Befehlspalette: Drücken Sie F1 oder Ctrl+Shift+P und geben Sie einen Teil des Namens ein. Die Befehlspalette zeigt zuletzt verwendete Befehle zuerst und nur die Befehle, die gerade anwendbar sind (die `when`-Klauseln von VS Code). Clear Command History leert die Liste.

| Aktion | Tasten | Befehl in der Palette |
| --- | --- | --- |
| Chat | Ctrl+L | Agents: Workspace |
| Agents | Ctrl+U | Agents: Provider |
| Neuer Chat | Ctrl+N | Agents: New Chat |
| Chats | Ctrl+R | Agents: Chats |
| Änderungen | Ctrl+G | Git: Changes |
| Datei nach Namen öffnen | Ctrl+P | Go to File |
| Beliebigen Befehl ausführen | Ctrl+Shift+P, F1 | Show All Commands |
| Speichern | Ctrl+S | File: Save |
| Editor schließen | Ctrl+W | View: Close Editor |
| Nächster oder vorheriger Editor | Ctrl+PageDown, Ctrl+PageUp | View: Next Editor, View: Previous Editor |
| Suchen, Ersetzen in der Datei | Ctrl+F, Ctrl+H | Find, Replace |
| In allen Dateien suchen | Ctrl+Shift+F | Search: Find in Files |
| Explorer | Ctrl+Shift+E | View: Show Explorer |
| Quellcodeverwaltung | Ctrl+Shift+G | View: Show Source Control |
| Seitenleiste ein- oder ausblenden | Ctrl+B | View: Toggle Sidebar |
| Zwischen Seitenleiste und Editor wechseln | Ctrl+E | View: Focus into Primary Side Bar |
| Terminal | Ctrl+\` | View: Toggle Terminal |
| Neues Terminal | Ctrl+Shift+\` | Terminal: Create New Terminal |
| Probleme | Ctrl+Shift+M | View: Toggle Problems |
| Gehe zu Definition, Verweise | F12, Shift+F12 | Go to Definition, Go to References |
| Symbol umbenennen | F2 | Rename Symbol |
| Vervollständigungen anzeigen | Ctrl+Space | Trigger Suggest |
| Datei formatieren | Shift+Alt+F | Format Document |
| Schnelle Problembehebung | Ctrl+. | Quick Fix... |
| Automatisch korrigieren | Shift+Alt+. | Auto Fix... |
| Refactoring | Ctrl+Shift+R | Refactor... |
| Quellaktion |  | Source Action... |
| Importe organisieren | Shift+Alt+O | Organize Imports |
| Alle beheben |  | Fix All |
| Parameterhinweise auslösen | Ctrl+Shift+Space | Trigger Parameter Hints |
| Zur nächsten Symbolhervorhebung wechseln | F7 | Go to Next Symbol Highlight |
| Zur vorherigen Symbolhervorhebung wechseln | Shift+F7 | Go to Previous Symbol Highlight |
| Gehe zu Symbol im Arbeitsbereich | Ctrl+T | Go to Symbol in Workspace... |
| Auswahl erweitern | Shift+Alt+Right | Expand Selection |
| Auswahl verkleinern | Shift+Alt+Left | Shrink Selection |
| Auswahl formatieren | Ctrl+K Ctrl+F | Format Selection |
| Aktive Datei vergleichen mit... |  | File: Compare Active File With... |
| Aktive Datei mit gespeicherter Version vergleichen | Ctrl+K D | File: Compare Active File with Saved |
| Für Vergleich auswählen |  | File: Select for Compare |
| Mit Auswahl vergleichen |  | File: Compare with Selected |
| Zur nächsten Änderung wechseln | N | Go to Next Change |
| Zur vorherigen Änderung wechseln | P | Go to Previous Change |
| Inlineansicht umschalten | Tab | Diff Editor: Toggle Inline View |
| Datei öffnen | Enter | Git: Open File |
| Cursor oberhalb oder unterhalb hinzufügen | Ctrl+Alt+Up, Ctrl+Alt+Down | Edit: Add Cursor Above, Edit: Add Cursor Below |
| Einen Block falten, auffalten | Ctrl+Shift+[, Ctrl+Shift+] | Fold, Unfold |
| Alle falten, alle auffalten | Ctrl+K Ctrl+0, Ctrl+K Ctrl+J | Fold All, Unfold All |
| In den Breadcrumbs zu einer Datei oder einem Symbol wechseln | Ctrl+Shift+. | Focus and Select Breadcrumbs |
| Debuggen starten, fortsetzen | F5 | Debug: Start Debugging, Debug: Continue |
| Haltepunkt umschalten | F9 | Debug: Toggle Breakpoint |
| Prozedurschritt, Einzelschritt, Ausführen bis Rücksprung | F10, F11, Shift+F11 | Debug: Step Over, Debug: Step Into, Debug: Step Out |
| Debuggen beenden | Shift+F5 | Debug: Stop |
| Buildaufgabe ausführen, beliebige Aufgabe | Ctrl+Shift+B | Tasks: Run Build Task, Tasks: Run Task |
| Einstellungen | Ctrl+, | Preferences: Open Settings |
| Tastenkombinationen | Ctrl+K Ctrl+S | Preferences: Open Keyboard Shortcuts |
| Farbdesign | Ctrl+K Ctrl+T | Preferences: Color Theme |
| Markdown-Vorschau, Vorschau an der Seite | Ctrl+Shift+V, Ctrl+K V | Markdown: Open Preview, Markdown: Open Preview to the Side |
| Anzeigesprache ändern | | Configure Display Language |
| Erweiterungen | Ctrl+Shift+X | View: Show Extensions |
| Agents | Ctrl+Alt+I | Agents: Open Chat |
| Beenden | Ctrl+Q | Quit |

Geben Sie in Go to File `>` für Befehle und `@` für die Symbole der Datei ein.

Mit `#` in Go to File suchen Sie im ganzen Arbeitsbereich nach Symbolen. Ein Klick auf die Glühbirne neben einer Zeile öffnet die schnelle Problembehebung. Textänderungen in anderen Dateien erscheinen in ungespeicherten Registerkarten. Dateien werden sofort erstellt, umbenannt oder gelöscht.

Die Quellcodeverwaltung vergleicht bei Änderungen den Index mit dem Arbeitsverzeichnis, bei bereitgestellten Änderungen HEAD mit dem Index. Die Arbeitskopie enthält nicht gespeicherte Änderungen. Der Vergleich ist schreibgeschützt. Die Eingabetaste öffnet die ausgewählte Zeile im Editor. Pro Seite sind maximal 2 MiB und 100.000 Zeilen UTF-8-Text erlaubt. `∅` kennzeichnet einen fehlenden abschließenden Zeilenumbruch.

## Konfiguration

vstui liest die Dateiformate von VS Code (JSON mit Kommentaren).

| Datei | Ort |
| --- | --- |
| Benutzereinstellungen | `~/.config/vstui/settings.json` |
| Tastenkombinationen | `~/.config/vstui/keybindings.json` |
| Benutzer-Codeausschnitte | `~/.config/vstui/snippets/<language>.json`, `~/.config/vstui/snippets/*.code-snippets` |
| Vertrauenswürdige Ordner | `~/.config/vstui/trusted-folders.json` |
| Anzeigesprache | `~/.config/vstui/argv.json` (`"locale": "ko"`) |
| Befehlsverlauf | `~/.config/vstui/command-history.json` |
| Arbeitsbereichseinstellungen | `.vscode/settings.json`, `.vstui/settings.json` (diese gilt, wenn beide vorhanden sind) |
| Aufgaben | `.vscode/tasks.json`, `.vstui/tasks.json` |
| Startkonfigurationen | `.vscode/launch.json`, `.vstui/launch.json` |
| Arbeitsbereich-Codeausschnitte | `.vscode/*.code-snippets` |
| Erweiterungen | `~/.vstui/extensions/` |

Der Benutzerordner ist `$VSTUI_CONFIG_DIR`, sonst `$XDG_CONFIG_HOME/vstui`, sonst `~/.config/vstui`.

Ein Beispiel für `settings.json`:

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

Einstellungen, die ein auszuführendes Programm wählen (Sprachserver, Debugadapter, die Terminal-Shell, ssh, Agents) oder eine Sicherheitseinstellung ändern, wirken nur in den Benutzereinstellungen. Ein geklontes Repository kann sie nicht setzen.

Umgebungsvariablen:

| Variable | Verwendung |
| --- | --- |
| `VSTUI_SERVER` | Der Pfad der Binärdatei `vstui-server`. |
| `VSTUI_ICONS` | `nerd`: Nerd Font-Symbole mit einer Zelle Breite. `unicode`: einfache Zeichen. Standardmäßig zeigt die Aktivitätsleiste Symbolbilder, wenn das Terminal sie zeichnen kann. |
| `VSTUI_CONFIG_DIR` | Der Ordner der Benutzerdatei `settings.json` (Standard: `~/.config/vstui`). |
| `VSTUI_EXTENSIONS_DIR` | Der Ordner der installierten Erweiterungen (Standard: `~/.vstui/extensions`). |

## Screenshots

![vstui mit dem Explorer, einer Rust-Datei im Editor und der Statusleiste](../images/editor.svg)

Die Befehlspalette (Ctrl+Shift+P):

![Die Befehlspalette mit den Befehlen, die zu „toggle“ passen, und ihren Tasten](../images/command-palette.svg)

Suche in mehreren Dateien (Ctrl+Shift+F):

![Die Suchansicht mit den Treffern für „counts“ in fünf Dateien](../images/search.svg)

Quellcodeverwaltung (Ctrl+Shift+G), mit Änderungsmarkierungen im Bundsteg:

![Die Ansicht der Quellcodeverwaltung mit einer bereitgestellten Datei, zwei Änderungen und einer Commit-Nachricht](../images/source-control.svg)

Das integrierte Terminal (Ctrl+\`):

![Ein Terminal unter dem Editor, das git log und ls zeigt](../images/terminal.svg)

Die Markdown-Vorschau an der Seite (Ctrl+K V):

![Eine README im Editor und ihre Vorschau an der Seite, mit einem Codeblock, einer Tabelle und einer Aufgabenliste](../images/markdown-preview.svg)

Einstellungen mit dem Design Light Modern (Ctrl+,):

![Die Einstellungsansicht, gefiltert auf Editor-Einstellungen, mit dem Design Light Modern](../images/settings-light.svg)

## Entwicklung

```sh
bun run dev              # builds the debug server, then opens the repository folder in vstui
bun run dev ~/project    # the same, with another folder
```

Die Prüfungen, die die CI ausführt:

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo build -p vstui-server
cargo test --workspace
bun run typecheck
bun test --timeout 30000 packages/ui
```

Die UI-Tests starten den Debug-Server. Bauen Sie ihn deshalb zuerst. `bun run test` führt den Build und beide Testsuiten aus.

Um die Screenshots in `docs/images` aus der echten App neu zu erstellen, führen Sie `bun run screenshots` aus. Das Skript verwendet ein Beispielprojekt in einem temporären Ordner und liest nie Ihre eigenen Einstellungen.

Projektstruktur:

- `crates/core`: Textpuffer, Dokumente, Rückgängig, Syntaxhervorhebung, Suche und Diff.
- `crates/protocol`: die JSON-RPC-Typen von Server und UI.
- `crates/server`: die Binärdatei `vstui-server` (Dateien, git, Einstellungen, Sprachserver, Terminals, Debugadapter, Aufgaben).
- `packages/ui`: die Terminal-UI (Bun und [OpenTUI](https://github.com/anomalyco/opentui)).
- `packages/protocol`: die TypeScript-Typen, erzeugt aus `crates/protocol`.

## Lizenz

MIT. Die Symbole der Aktivitätsleiste sind [Codicons](../../packages/ui/assets/icons/README.md) (CC BY 4.0). Die integrierten Farbdesigns stammen aus VS Code ([MIT](../../packages/ui/themes/LICENSE.txt)).
