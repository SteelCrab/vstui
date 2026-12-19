# vstui

Editor kódu pro terminál, který funguje jako VS Code: stejné příkazy, klávesy, soubory nastavení a motivy.

[English](../../README.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Italiano](README.it.md) · [Português (Brasil)](README.pt-BR.md) · [Русский](README.ru.md) · [Türkçe](README.tr.md) · [Polski](README.pl.md) · **Čeština** · [Magyar](README.hu.md)

![vstui · Chat · Git](../images/workspace.svg)

## Funkce

- **Pracovní prostředí**: Průzkumník, karty editoru, Go to File (Ctrl+P), paleta příkazů (Ctrl+Shift+P, F1) a stavový řádek. Funguje i myš.
- **Úpravy**: více kurzorů, zpět a znovu, hledání a nahrazení v souboru (velikost písmen, celá slova, regulární výrazy), hledání a nahrazení ve více souborech.
- **Sbalování, osnova a navigační cesty**: sbalování bloků kódu (rozsahy z jazykového serveru, jinak podle odsazení a značek `#region`), symboly souboru v oddílu Osnova v Průzkumníkovi a panel navigačních cest nad editorem.
- **Zvýraznění syntaxe** pomocí tree-sitter pro Rust, TypeScript, JavaScript a JSON.
- **Jazykové funkce** z jazykových serverů (LSP): popisek při najetí myší, dokončování, přejít na definici, odkazy, přejmenování, formátování, symboly a problémy. vstui spouští rust-analyzer, typescript-language-server, pyright, gopls, clangd a vscode-json-language-server, pokud jsou v proměnné PATH. Můžete přidat další.
- **Správa zdrojového kódu** s git: změny, přidání do indexu, odebrání z indexu, zahození, potvrzení, větev ve stavovém řádku a značky změn v okraji editoru.
- **Integrovaný terminál** v panelu, s více terminály.
- **Spuštění a ladění** s adaptéry ladění (DAP) a `launch.json`: zarážky, krokování, zásobník volání, proměnné, sledování a konzola ladění. Výchozí: lldb-dap, debugpy a dlv.
- **Úlohy** z `tasks.json` (Run Task, Run Build Task) s vyhledávači problémů, například `$tsc` a `$rustc`.
- **Fragmenty kódu** ve formátu VS Code, pro uživatele i pro pracovní prostor.
- **Nastavení** v zobrazení nastavení a v `settings.json`, pro uživatele i pro pracovní prostor (také `.vscode/settings.json`).
- **Klávesové zkratky** v `keybindings.json` s klauzulemi `when` a editor klávesových zkratek.
- **Barevné motivy**: Dark Modern, Light Modern, Dark+, Light+, Dark (Visual Studio), Light (Visual Studio), Dark High Contrast a motivy z rozšíření.
- **Rozšíření** z Open VSX nebo ze souboru VSIX. vstui spouští rozšíření VS Code s částí API `vscode` (příkazy, nastavení, položky stavového řádku, výstupní kanály a poskytovatelé jazyka). Webview, stromová zobrazení a vlastní editory nejsou podporovány.
- **Remote-SSH**: otevření složky na jiném počítači. vstui tam nainstaluje svůj server.
- **Důvěryhodnost pracovního prostoru**: nic ze složky se nespustí, dokud jí nedůvěřujete. Jazykové servery čekají a úlohy a ladicí relace se nejprve zeptají.
- **Zobrazení Agents**: chat s programátorským agentem, který běží jako program příkazového řádku (nastavení `agents.provider`).
- **Náhled Markdownu** (Ctrl+Shift+V, Ctrl+K V), s nastavením `markdown.*`.
- **Jazyky zobrazení**: rozhraní ve 14 jazycích jazykových sad VS Code kromě angličtiny (Configure Display Language, `--locale`).

## Požadavky

- macOS nebo Linux.
- [Bun](https://bun.sh) (CI testuje s Bun 1.4.5).
- [Rust](https://www.rust-lang.org/tools/install), stabilní toolchain (crates používají edici 2024).
- git, pro Správu zdrojového kódu.
- ssh, pro Remote-SSH.
- Terminál s true color. Doporučeno:
  - **Klávesnicový protokol Kitty** (Ghostty, Kitty, WezTerm, foot, …). Klávesy jako Ctrl+Shift+P, Ctrl+, a Ctrl+\` ho potřebují. Bez něj stiskněte F1: paleta příkazů spustí každý příkaz.
  - **Grafika Kitty nebo Sixel**, pro ikony panelu aktivit a obrázky v náhledu Markdownu. Jiné terminály zobrazí ikony o šířce jedné buňky.
  - Písmo **Nerd Font**, pro ikony ve stavovém řádku. Bez něj nastavte `VSTUI_ICONS=unicode`.
- Volitelně: jazykové servery a adaptéry ladění v proměnné PATH.

## Instalace

Sestavení ze zdrojového kódu:

```sh
git clone https://github.com/SteelCrab/vstui.git
cd vstui
bun install
cargo build --release -p vstui-server
```

Pro příkaz `vstui` propojte balíček UI:

```sh
cd packages/ui
bun link
```

Tím se `vstui` umístí do globální složky bin programu Bun (výchozí `~/.bun/bin`; `bun pm bin -g` ji vypíše). Tato složka musí být v proměnné PATH. Příkaz odeberete spuštěním `bun unlink` v `packages/ui`.

## Spuštění

```sh
vstui                    # the current folder
vstui ~/projects/app     # a folder
vstui src/main.rs        # a file and its folder
vstui --locale ja        # the UI in Japanese for this run
vstui --diff old.rs new.rs
vstui --help
```

Bez `bun link` spusťte vstupní soubor ze složky repozitáře:

```sh
bun packages/ui/src/main.ts [folder | file]
```

Soubor, který ještě neexistuje, se vytvoří při uložení.

UI spouští server `vstui-server`. Hledá ho v tomto pořadí: `$VSTUI_SERVER`, `target/debug/vstui-server`, `target/release/vstui-server` (v repozitáři). Pokud existují obě sestavení, použije se ladicí sestavení.

### Složka na jiném počítači (Remote-SSH)

```sh
vstui --remote ssh-remote+devbox ~/projects/app
vstui --remote ssh-remote+dev@192.0.2.10 /srv/app
vstui --folder-uri vscode-remote://ssh-remote+devbox/home/dev/app
```

- Hostitel je to, co přijímá `ssh`: `user@host` nebo `Host` z vaší konfigurace SSH.
- ssh se musí přihlásit bez dotazu na heslo (klíčem nebo agentem SSH).
- Bez vzdálené složky se otevře domovská složka na vzdáleném počítači.
- vstui zkopíruje svůj `vstui-server` do `~/.vstui/bin/vstui-server` na hostiteli, pokud tam chybí nebo má jinou verzi. Funguje to, když má hostitel stejný operační systém a stejný typ procesoru jako váš počítač. Jinak na tuto cestu umístěte odpovídající sestavení (nastavení `remote.SSH.serverPath`).
- V aplikaci použijte **Remote-SSH: Connect to Host...** v paletě příkazů nebo klikněte na vzdálenou ikonu vlevo ve stavovém řádku.

## Použití

vstui používá názvy příkazů VS Code a jeho výchozí klávesy pro Linux a Windows, s Ctrl. Pokud váš terminál posílá klávesu Cmd (klávesnicový protokol Kitty), Cmd funguje místo Ctrl. Každý příkaz je v paletě příkazů: stiskněte F1 nebo Ctrl+Shift+P a napište část názvu. Paleta příkazů ukazuje nejdříve naposledy použité příkazy a jen příkazy, které lze právě použít (klauzule `when` z VS Code). Clear Command History tento seznam vymaže.

| Úkol | Klávesy | Příkaz v paletě |
| --- | --- | --- |
| Chat | Ctrl+L | Agents: Workspace |
| Agenti | Ctrl+U | Agents: Provider |
| Nový chat | Ctrl+N | Agents: New Chat |
| Chaty | Ctrl+R | Agents: Chats |
| Změny | Ctrl+G | Git: Changes |
| Otevřít soubor podle názvu | Ctrl+P | Go to File |
| Spustit libovolný příkaz | Ctrl+Shift+P, F1 | Show All Commands |
| Uložit | Ctrl+S | File: Save |
| Zavřít editor | Ctrl+W | View: Close Editor |
| Další nebo předchozí editor | Ctrl+PageDown, Ctrl+PageUp | View: Next Editor, View: Previous Editor |
| Najít, nahradit v souboru | Ctrl+F, Ctrl+H | Find, Replace |
| Hledat ve všech souborech | Ctrl+Shift+F | Search: Find in Files |
| Průzkumník | Ctrl+Shift+E | View: Show Explorer |
| Správa zdrojového kódu | Ctrl+Shift+G | View: Show Source Control |
| Zobrazit nebo skrýt boční panel | Ctrl+B | View: Toggle Sidebar |
| Přepnout mezi bočním panelem a editorem | Ctrl+E | View: Focus into Primary Side Bar |
| Terminál | Ctrl+\` | View: Toggle Terminal |
| Nový terminál | Ctrl+Shift+\` | Terminal: Create New Terminal |
| Problémy | Ctrl+Shift+M | View: Toggle Problems |
| Přejít na definici, odkazy | F12, Shift+F12 | Go to Definition, Go to References |
| Přejmenovat symbol | F2 | Rename Symbol |
| Zobrazit návrhy dokončení | Ctrl+Space | Trigger Suggest |
| Naformátovat soubor | Shift+Alt+F | Format Document |
| Rychlá oprava | Ctrl+. | Quick Fix... |
| Automaticky opravit | Shift+Alt+. | Auto Fix... |
| Refaktorovat | Ctrl+Shift+R | Refactor... |
| Akce zdroje |  | Source Action... |
| Uspořádat importy | Shift+Alt+O | Organize Imports |
| Opravit vše |  | Fix All |
| Aktivovat nápovědu k parametrům | Ctrl+Shift+Space | Trigger Parameter Hints |
| Přejít na další zvýrazněný symbol | F7 | Go to Next Symbol Highlight |
| Přejít na předchozí zvýrazněný symbol | Shift+F7 | Go to Previous Symbol Highlight |
| Přejít na symbol v pracovním prostoru | Ctrl+T | Go to Symbol in Workspace... |
| Rozšířit výběr | Shift+Alt+Right | Expand Selection |
| Zúžit výběr | Shift+Alt+Left | Shrink Selection |
| Formátovat výběr | Ctrl+K Ctrl+F | Format Selection |
| Porovnat aktivní soubor s... |  | File: Compare Active File With... |
| Porovnat aktivní soubor s uloženým | Ctrl+K D | File: Compare Active File with Saved |
| Vybrat k porovnání |  | File: Select for Compare |
| Porovnat s vybraným |  | File: Compare with Selected |
| Přejít na další změnu | N | Go to Next Change |
| Přejít na předchozí změnu | P | Go to Previous Change |
| Přepnout vložené zobrazení | Tab | Diff Editor: Toggle Inline View |
| Otevřít soubor | Enter | Git: Open File |
| Přidat kurzor nad nebo pod | Ctrl+Alt+Up, Ctrl+Alt+Down | Edit: Add Cursor Above, Edit: Add Cursor Below |
| Sbalení, rozbalení bloku | Ctrl+Shift+[, Ctrl+Shift+] | Fold, Unfold |
| Sbalit vše, rozbalit vše | Ctrl+K Ctrl+0, Ctrl+K Ctrl+J | Fold All, Unfold All |
| Přechod na soubor nebo symbol v navigačních cestách | Ctrl+Shift+. | Focus and Select Breadcrumbs |
| Spustit ladění, pokračovat | F5 | Debug: Start Debugging, Debug: Continue |
| Přepnout zarážku | F9 | Debug: Toggle Breakpoint |
| Krok přes, dovnitř, ven | F10, F11, Shift+F11 | Debug: Step Over, Debug: Step Into, Debug: Step Out |
| Zastavit ladění | Shift+F5 | Debug: Stop |
| Spustit úlohu sestavení, libovolnou úlohu | Ctrl+Shift+B | Tasks: Run Build Task, Tasks: Run Task |
| Nastavení | Ctrl+, | Preferences: Open Settings |
| Klávesové zkratky | Ctrl+K Ctrl+S | Preferences: Open Keyboard Shortcuts |
| Barevný motiv | Ctrl+K Ctrl+T | Preferences: Color Theme |
| Náhled Markdownu, náhled vedle | Ctrl+Shift+V, Ctrl+K V | Markdown: Open Preview, Markdown: Open Preview to the Side |
| Změna jazyka zobrazení | | Configure Display Language |
| Rozšíření | Ctrl+Shift+X | View: Show Extensions |
| Agents | Ctrl+Alt+I | Agents: Open Chat |
| Ukončit | Ctrl+Q | Quit |

V Go to File zadejte `>` pro příkazy a `@` pro symboly souboru.

V Go to File zadejte `#` pro hledání symbolů v celém pracovním prostoru. Kliknutím na žárovku vedle řádku otevřete rychlé opravy. Změny textu v jiných souborech se zobrazí na neuložených kartách. Vytvoření, přejmenování a odstranění souborů se ihned projeví na disku.

Ve správě zdrojového kódu se změny porovnávají mezi indexem a pracovním stromem včetně neuložených úprav. Připravené změny porovnávají HEAD s indexem. Porovnání je jen pro čtení. Klávesa Enter otevře vybraný řádek v editoru. Na každé straně lze zobrazit nejvýše 2 MiB a 100 000 řádků textu UTF-8. `∅` označuje chybějící konec řádku na konci souboru.

## Konfigurace

vstui čte formáty souborů VS Code (JSON s komentáři).

| Soubor | Kde |
| --- | --- |
| Uživatelské nastavení | `~/.config/vstui/settings.json` |
| Klávesové zkratky | `~/.config/vstui/keybindings.json` |
| Uživatelské fragmenty kódu | `~/.config/vstui/snippets/<language>.json`, `~/.config/vstui/snippets/*.code-snippets` |
| Důvěryhodné složky | `~/.config/vstui/trusted-folders.json` |
| Jazyk zobrazení | `~/.config/vstui/argv.json` (`"locale": "ko"`) |
| Historie příkazů | `~/.config/vstui/command-history.json` |
| Nastavení pracovního prostoru | `.vscode/settings.json`, `.vstui/settings.json` (ten má přednost, pokud existují oba) |
| Úlohy | `.vscode/tasks.json`, `.vstui/tasks.json` |
| Konfigurace spuštění | `.vscode/launch.json`, `.vstui/launch.json` |
| Fragmenty kódu pracovního prostoru | `.vscode/*.code-snippets` |
| Rozšíření | `~/.vstui/extensions/` |

Uživatelská složka je `$VSTUI_CONFIG_DIR`, jinak `$XDG_CONFIG_HOME/vstui`, jinak `~/.config/vstui`.

Příklad `settings.json`:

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

Nastavení, která vybírají program ke spuštění (jazykové servery, adaptéry ladění, shell terminálu, ssh, agenti) nebo mění bezpečnostní nastavení, fungují jen v uživatelském nastavení. Naklonovaný repozitář je nastavit nemůže.

Proměnné prostředí:

| Proměnná | Použití |
| --- | --- |
| `VSTUI_SERVER` | Cesta k binárnímu souboru `vstui-server`. |
| `VSTUI_ICONS` | `nerd`: ikony Nerd Font o šířce jedné buňky. `unicode`: prosté symboly. Ve výchozím stavu panel aktivit zobrazuje obrázky ikon, pokud je terminál umí vykreslit. |
| `VSTUI_CONFIG_DIR` | Složka uživatelského `settings.json` (výchozí `~/.config/vstui`). |
| `VSTUI_EXTENSIONS_DIR` | Složka nainstalovaných rozšíření (výchozí `~/.vstui/extensions`). |

## Snímky obrazovky

![vstui s Průzkumníkem, souborem Rust v editoru a stavovým řádkem](../images/editor.svg)

Paleta příkazů (Ctrl+Shift+P):

![Paleta příkazů s příkazy odpovídajícími „toggle“ a jejich klávesami](../images/command-palette.svg)

Hledání ve více souborech (Ctrl+Shift+F):

![Zobrazení hledání s shodami „counts“ v pěti souborech](../images/search.svg)

Správa zdrojového kódu (Ctrl+Shift+G), se značkami změn v okraji:

![Zobrazení Správy zdrojového kódu s jedním přidaným souborem, dvěma změnami a zprávou potvrzení](../images/source-control.svg)

Integrovaný terminál (Ctrl+\`):

![Terminál pod editorem, který zobrazuje git log a ls](../images/terminal.svg)

Náhled Markdownu vedle editoru (Ctrl+K V):

![README v editoru a jeho náhled vedle, s blokem kódu, tabulkou a seznamem úkolů](../images/markdown-preview.svg)

Nastavení s motivem Light Modern (Ctrl+,):

![Zobrazení nastavení filtrované na nastavení editoru, s motivem Light Modern](../images/settings-light.svg)

## Vývoj

```sh
bun run dev              # builds the debug server, then opens the repository folder in vstui
bun run dev ~/project    # the same, with another folder
```

Kontroly, které spouští CI:

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo build -p vstui-server
cargo test --workspace
bun run typecheck
bun test --timeout 30000 packages/ui
```

Testy UI spouštějí ladicí server, proto ho nejprve sestavte. `bun run test` provede sestavení a obě sady testů.

Chcete-li snímky obrazovky v `docs/images` znovu vytvořit ze skutečné aplikace, spusťte `bun run screenshots`. Používá ukázkový projekt v dočasné složce a nikdy nečte vaše vlastní nastavení.

Struktura projektu:

- `crates/core`: textový buffer, dokumenty, zpět, zvýraznění syntaxe, hledání a diff.
- `crates/protocol`: typy JSON-RPC serveru a UI.
- `crates/server`: binární soubor `vstui-server` (soubory, git, nastavení, jazykové servery, terminály, adaptéry ladění, úlohy).
- `packages/ui`: terminálové UI (Bun a [OpenTUI](https://github.com/anomalyco/opentui)).
- `packages/protocol`: typy TypeScript vytvořené z `crates/protocol`.

## Licence

MIT. Ikony panelu aktivit jsou [Codicons](../../packages/ui/assets/icons/README.md) (CC BY 4.0). Vestavěné barevné motivy pocházejí z VS Code ([MIT](../../packages/ui/themes/LICENSE.txt)).
