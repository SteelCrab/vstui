# vstui

Kódszerkesztő a terminálhoz, amely úgy működik, mint a VS Code: ugyanazok a parancsok, billentyűk, beállításfájlok és témák.

[English](../../README.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Italiano](README.it.md) · [Português (Brasil)](README.pt-BR.md) · [Русский](README.ru.md) · [Türkçe](README.tr.md) · [Polski](README.pl.md) · [Čeština](README.cs.md) · **Magyar**

![vstui · Csevegés · Git](../images/workspace.svg)

## Funkciók

- **Munkaterület-felület**: Fájlkezelő, szerkesztőlapok, Go to File (Ctrl+P), a parancskatalógus (Ctrl+Shift+P, F1) és egy állapotsor. Az egér is működik.
- **Szerkesztés**: több kurzor, visszavonás és újra, keresés és csere egy fájlban (kis- és nagybetű, egész szó, reguláris kifejezések), keresés és csere több fájlban.
- **Összecsukás, vázlat és navigációs sáv**: kódblokkok összecsukása (tartományok a nyelvi kiszolgálótól, különben behúzás és `#region` jelölők szerint), a fájl szimbólumai a Fájlkezelő Vázlat szakaszában, és a navigációs sáv a szerkesztő fölött.
- **Szintaxiskiemelés** tree-sitterrel Rust, TypeScript, JavaScript és JSON nyelvhez.
- **Nyelvi funkciók** nyelvi kiszolgálóktól (LSP): súgó az egér fölé húzáskor, kiegészítés, ugrás a definícióra, hivatkozások, átnevezés, formázás, szimbólumok és problémák. A vstui elindítja a rust-analyzert, a typescript-language-servert, a pyrightot, a gopls-t, a clangdet és a vscode-json-language-servert, ha szerepelnek a PATH-ban. Másokat is hozzáadhat.
- **Verziókezelés** git használatával: módosítások, előkészítés, előkészítés visszavonása, elvetés, véglegesítés, az ág az állapotsorban és módosításjelzők a szerkesztő margóján.
- **Beépített terminál** a panelen, több terminállal.
- **Futtatás és hibakeresés** hibakeresési adapterekkel (DAP) és `launch.json` fájllal: töréspontok, lépésenkénti futtatás, hívási verem, változók, figyelőlista és a hibakeresési konzol. Alapértelmezett: lldb-dap, debugpy és dlv.
- **Feladatok** a `tasks.json` fájlból (Run Task, Run Build Task) problémaillesztőkkel, például `$tsc` és `$rustc`.
- **Kódrészletek** a VS Code formátumában, a felhasználóhoz és a munkaterülethez.
- **Beállítások** egy beállításnézetben és a `settings.json` fájlban, a felhasználóhoz és a munkaterülethez (a `.vscode/settings.json` is).
- **Billentyűparancsok** a `keybindings.json` fájlban `when` feltételekkel, valamint egy billentyűparancs-szerkesztő.
- **Színtémák**: Dark Modern, Light Modern, Dark+, Light+, Dark (Visual Studio), Light (Visual Studio), Dark High Contrast és bővítményekből származó témák.
- **Bővítmények** az Open VSX-ből vagy VSIX-fájlból. A vstui VS Code-bővítményeket futtat a `vscode` API egy részhalmazával (parancsok, beállítások, állapotsor-elemek, kimeneti csatornák és nyelvi szolgáltatók). A webview-k, a fanézetek és az egyéni szerkesztők nem támogatottak.
- **Remote-SSH**: mappa megnyitása egy másik gépen. A vstui ott telepíti a saját kiszolgálóját.
- **Munkaterület megbízhatósága**: a mappából semmi nem fut, amíg meg nem bízik benne. A nyelvi kiszolgálók várnak, a feladatok és a hibakeresési munkamenetek pedig előbb rákérdeznek.
- **Agents nézet**: csevegés egy kódoló ügynökkel, amely parancssori programként fut (`agents.provider` beállítás).
- **Markdown-előnézet** (Ctrl+Shift+V, Ctrl+K V), `markdown.*` beállításokkal.
- **Megjelenítési nyelvek**: a felület a VS Code nyelvi csomagjainak 14 nyelvén az angol mellett (Configure Display Language, `--locale`).

## Követelmények

- macOS vagy Linux.
- [Bun](https://bun.sh) (a CI Bun 1.4.5-tel tesztel).
- [Rust](https://www.rust-lang.org/tools/install), stabil toolchain (a crate-ek a 2024-es kiadást használják).
- git, a Verziókezeléshez.
- ssh, a Remote-SSH-hoz.
- True color támogatású terminál. Ajánlott:
  - A **Kitty billentyűzetprotokoll** (Ghostty, Kitty, WezTerm, foot, …). Az olyan billentyűk, mint a Ctrl+Shift+P, a Ctrl+, és a Ctrl+\`, ezt igénylik. Nélküle nyomja meg az F1-et: a parancskatalógus minden parancsot futtat.
  - **Kitty-grafika vagy Sixel**, a tevékenységsáv ikonjaihoz és a Markdown-előnézet képeihez. Más terminálok egy cella széles ikonokat kapnak.
  - **Nerd Font**, az állapotsor ikonjaihoz. Nélküle állítsa be a `VSTUI_ICONS=unicode` értéket.
- Opcionális: nyelvi kiszolgálók és hibakeresési adapterek a PATH-ban.

## Telepítés

Fordítás forrásból:

```sh
git clone https://github.com/SteelCrab/vstui.git
cd vstui
bun install
cargo build --release -p vstui-server
```

A `vstui` parancs eléréséhez kapcsolja be az UI-csomagot:

```sh
cd packages/ui
bun link
```

Ez a `vstui` parancsot a Bun globális bin mappájába helyezi (alapértelmezés szerint `~/.bun/bin`; a `bun pm bin -g` kiírja). Ennek a mappának szerepelnie kell a PATH-ban. A parancs eltávolításához futtassa a `bun unlink` parancsot a `packages/ui` mappában.

## Indítás

```sh
vstui                    # the current folder
vstui ~/projects/app     # a folder
vstui src/main.rs        # a file and its folder
vstui --locale ja        # the UI in Japanese for this run
vstui --diff old.rs new.rs
vstui --help
```

`bun link` nélkül futtassa a belépési fájlt a tárhely mappájából:

```sh
bun packages/ui/src/main.ts [folder | file]
```

Egy még nem létező fájl mentéskor jön létre.

Az UI elindítja a `vstui-server` kiszolgálót. Ebben a sorrendben keresi: `$VSTUI_SERVER`, `target/debug/vstui-server`, `target/release/vstui-server` (a tárhelyben). Ha mindkét build létezik, a debug build kerül használatra.

### Mappa egy másik gépen (Remote-SSH)

```sh
vstui --remote ssh-remote+devbox ~/projects/app
vstui --remote ssh-remote+dev@192.0.2.10 /srv/app
vstui --folder-uri vscode-remote://ssh-remote+devbox/home/dev/app
```

- A gazdagép az, amit az `ssh` elfogad: `user@host` vagy egy `Host` az SSH-konfigurációjából.
- Az ssh-nak jelszókérés nélkül kell bejelentkeznie (kulccsal vagy SSH-ügynökkel).
- Távoli mappa nélkül a távoli gép saját mappája nyílik meg.
- A vstui átmásolja a `vstui-server` fájlját a gazdagép `~/.vstui/bin/vstui-server` helyére, ha ott hiányzik, vagy más verziójú. Ez akkor működik, ha a gazdagépen ugyanaz az operációs rendszer és ugyanolyan processzortípus van, mint az Ön gépén. Különben tegyen egy megfelelő buildet erre az útvonalra (`remote.SSH.serverPath` beállítás).
- Az alkalmazásban használja a **Remote-SSH: Connect to Host...** parancsot a parancskatalógusban, vagy kattintson a távoli ikonra az állapotsor bal oldalán.

## Használat

A vstui a VS Code parancsneveit és annak alapértelmezett Linux- és Windows-billentyűit használja, Ctrl-lal. Ha a terminál elküldi a Cmd billentyűt (Kitty billentyűzetprotokoll), a Cmd a Ctrl helyett működik. Minden parancs elérhető a parancskatalógusban: nyomja meg az F1-et vagy a Ctrl+Shift+P-t, és írja be a név egy részét. A parancskatalógus először a legutóbb használt parancsokat mutatja, és csak azokat, amelyek éppen használhatók (a VS Code `when` feltételei). A Clear Command History törli a listát.

| Feladat | Billentyűk | Parancs a katalógusban |
| --- | --- | --- |
| Csevegés | Ctrl+L | Agents: Workspace |
| Ügynökök | Ctrl+U | Agents: Provider |
| Új csevegés | Ctrl+N | Agents: New Chat |
| Csevegések | Ctrl+R | Agents: Chats |
| Módosítások | Ctrl+G | Git: Changes |
| Fájl megnyitása név alapján | Ctrl+P | Go to File |
| Bármely parancs futtatása | Ctrl+Shift+P, F1 | Show All Commands |
| Mentés | Ctrl+S | File: Save |
| A szerkesztő bezárása | Ctrl+W | View: Close Editor |
| Következő vagy előző szerkesztő | Ctrl+PageDown, Ctrl+PageUp | View: Next Editor, View: Previous Editor |
| Keresés, csere a fájlban | Ctrl+F, Ctrl+H | Find, Replace |
| Keresés az összes fájlban | Ctrl+Shift+F | Search: Find in Files |
| Fájlkezelő | Ctrl+Shift+E | View: Show Explorer |
| Verziókezelés | Ctrl+Shift+G | View: Show Source Control |
| Az oldalsáv megjelenítése vagy elrejtése | Ctrl+B | View: Toggle Sidebar |
| Váltás az oldalsáv és a szerkesztő között | Ctrl+E | View: Focus into Primary Side Bar |
| Terminál | Ctrl+\` | View: Toggle Terminal |
| Új terminál | Ctrl+Shift+\` | Terminal: Create New Terminal |
| Problémák | Ctrl+Shift+M | View: Toggle Problems |
| Ugrás a definícióra, a hivatkozásokra | F12, Shift+F12 | Go to Definition, Go to References |
| Szimbólum átnevezése | F2 | Rename Symbol |
| Kiegészítések megjelenítése | Ctrl+Space | Trigger Suggest |
| A fájl formázása | Shift+Alt+F | Format Document |
| Gyorsjavítás | Ctrl+. | Quick Fix... |
| Automatikus javítás | Shift+Alt+. | Auto Fix... |
| Újraszervezés | Ctrl+Shift+R | Refactor... |
| Forrásművelet |  | Source Action... |
| Importálások rendezése | Shift+Alt+O | Organize Imports |
| Összes javítása |  | Fix All |
| Paramétertippek megjelenítése | Ctrl+Shift+Space | Trigger Parameter Hints |
| Ugrás a következő kiemelt szimbólumra | F7 | Go to Next Symbol Highlight |
| Ugrás az előző kiemelt szimbólumra | Shift+F7 | Go to Previous Symbol Highlight |
| Ugrás a munkaterület szimbólumára | Ctrl+T | Go to Symbol in Workspace... |
| Kijelölés bővítése | Shift+Alt+Right | Expand Selection |
| Kijelölés szűkítése | Shift+Alt+Left | Shrink Selection |
| Kijelölés formázása | Ctrl+K Ctrl+F | Format Selection |
| Aktív fájl összehasonlítása ezzel... |  | File: Compare Active File With... |
| Aktív fájl összehasonlítása a mentett változattal | Ctrl+K D | File: Compare Active File with Saved |
| Kijelölés összehasonlításhoz |  | File: Select for Compare |
| Összehasonlítás a kijelölttel |  | File: Compare with Selected |
| Ugrás a következő módosításra | N | Go to Next Change |
| Ugrás az előző módosításra | P | Go to Previous Change |
| Beágyazott nézet váltása | Tab | Diff Editor: Toggle Inline View |
| Fájl megnyitása | Enter | Git: Open File |
| Kurzor hozzáadása fölé vagy alá | Ctrl+Alt+Up, Ctrl+Alt+Down | Edit: Add Cursor Above, Edit: Add Cursor Below |
| Blokk összecsukása, kibontása | Ctrl+Shift+[, Ctrl+Shift+] | Fold, Unfold |
| Az összes összecsukása, kibontása | Ctrl+K Ctrl+0, Ctrl+K Ctrl+J | Fold All, Unfold All |
| Ugrás fájlra vagy szimbólumra a navigációs sávon | Ctrl+Shift+. | Focus and Select Breadcrumbs |
| Hibakeresés indítása, folytatás | F5 | Debug: Start Debugging, Debug: Continue |
| Töréspont be- vagy kikapcsolása | F9 | Debug: Toggle Breakpoint |
| Lépés át, be, ki | F10, F11, Shift+F11 | Debug: Step Over, Debug: Step Into, Debug: Step Out |
| Hibakeresés leállítása | Shift+F5 | Debug: Stop |
| A buildfeladat futtatása, bármely feladat | Ctrl+Shift+B | Tasks: Run Build Task, Tasks: Run Task |
| Beállítások | Ctrl+, | Preferences: Open Settings |
| Billentyűparancsok | Ctrl+K Ctrl+S | Preferences: Open Keyboard Shortcuts |
| Színtéma | Ctrl+K Ctrl+T | Preferences: Color Theme |
| Markdown-előnézet, előnézet oldalt | Ctrl+Shift+V, Ctrl+K V | Markdown: Open Preview, Markdown: Open Preview to the Side |
| A megjelenítési nyelv módosítása | | Configure Display Language |
| Bővítmények | Ctrl+Shift+X | View: Show Extensions |
| Agents | Ctrl+Alt+I | Agents: Open Chat |
| Kilépés | Ctrl+Q | Quit |

A Go to File-ban írja be a `>` jelet a parancsokhoz és a `@` jelet a fájl szimbólumaihoz.

A Go to File mezőben a `#` jellel a teljes munkaterület szimbólumai között kereshet. A gyorsjavításokhoz kattintson a sor melletti villanykörtére. Más fájlok szöveges módosításai mentetlen lapokon jelennek meg. A fájlok létrehozása, átnevezése és törlése azonnal érvénybe lép.

A verziókövetőben a módosítások az indexet a munkafával hasonlítják össze, a nem mentett szerkesztéseket is beleértve. Az előkészített módosítások a HEAD és az index közötti eltéréseket mutatják. Az összehasonlítás csak olvasható. Az Enter megnyitja a kijelölt sort szerkesztésre. Oldalanként legfeljebb 2 MiB és 100 000 sor UTF-8 szöveg jeleníthető meg. A `∅` a záró sortörés hiányát jelzi.

## Konfiguráció

A vstui a VS Code fájlformátumait olvassa (JSON megjegyzésekkel).

| Fájl | Hol |
| --- | --- |
| Felhasználói beállítások | `~/.config/vstui/settings.json` |
| Billentyűparancsok | `~/.config/vstui/keybindings.json` |
| Felhasználói kódrészletek | `~/.config/vstui/snippets/<language>.json`, `~/.config/vstui/snippets/*.code-snippets` |
| Megbízható mappák | `~/.config/vstui/trusted-folders.json` |
| Megjelenítési nyelv | `~/.config/vstui/argv.json` (`"locale": "ko"`) |
| Parancselőzmények | `~/.config/vstui/command-history.json` |
| Munkaterület-beállítások | `.vscode/settings.json`, `.vstui/settings.json` (ez az erősebb, ha mindkettő létezik) |
| Feladatok | `.vscode/tasks.json`, `.vstui/tasks.json` |
| Indítási konfigurációk | `.vscode/launch.json`, `.vstui/launch.json` |
| Munkaterület-kódrészletek | `.vscode/*.code-snippets` |
| Bővítmények | `~/.vstui/extensions/` |

A felhasználói mappa a `$VSTUI_CONFIG_DIR`, ennek hiányában a `$XDG_CONFIG_HOME/vstui`, annak hiányában a `~/.config/vstui`.

Egy példa `settings.json` fájl:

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

Az a beállítás, amely futtatandó programot választ (nyelvi kiszolgálók, hibakeresési adapterek, a terminál shellje, ssh, ügynökök), vagy biztonsági beállítást módosít, csak a felhasználói beállításokban működik. Egy klónozott tárhely nem állíthatja be őket.

Környezeti változók:

| Változó | Felhasználás |
| --- | --- |
| `VSTUI_SERVER` | A `vstui-server` bináris elérési útja. |
| `VSTUI_ICONS` | `nerd`: egy cella széles Nerd Font-ikonok. `unicode`: egyszerű szimbólumok. Alapértelmezés szerint a tevékenységsáv ikonképeket mutat, ha a terminál ki tudja rajzolni őket. |
| `VSTUI_CONFIG_DIR` | A felhasználói `settings.json` mappája (alapértelmezés: `~/.config/vstui`). |
| `VSTUI_EXTENSIONS_DIR` | A telepített bővítmények mappája (alapértelmezés: `~/.vstui/extensions`). |

## Képernyőképek

![A vstui a Fájlkezelővel, egy Rust-fájllal a szerkesztőben és az állapotsorral](../images/editor.svg)

A parancskatalógus (Ctrl+Shift+P):

![A parancskatalógus a „toggle” kifejezésre illeszkedő parancsokkal és azok billentyűivel](../images/command-palette.svg)

Keresés több fájlban (Ctrl+Shift+F):

![A keresőnézet a „counts” találataival öt fájlban](../images/search.svg)

Verziókezelés (Ctrl+Shift+G), módosításjelzőkkel a margón:

![A Verziókezelés nézete egy előkészített fájllal, két módosítással és egy véglegesítési üzenettel](../images/source-control.svg)

A beépített terminál (Ctrl+\`):

![Egy terminál a szerkesztő alatt, amely a git log és az ls kimenetét mutatja](../images/terminal.svg)

A Markdown-előnézet oldalt (Ctrl+K V):

![Egy README a szerkesztőben és az előnézete oldalt, kódblokkal, táblázattal és feladatlistával](../images/markdown-preview.svg)

Beállítások a Light Modern témával (Ctrl+,):

![A beállításnézet a szerkesztő beállításaira szűrve, a Light Modern témával](../images/settings-light.svg)

## Fejlesztés

```sh
bun run dev              # builds the debug server, then opens the repository folder in vstui
bun run dev ~/project    # the same, with another folder
```

Az ellenőrzések, amelyeket a CI futtat:

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo build -p vstui-server
cargo test --workspace
bun run typecheck
bun test --timeout 30000 packages/ui
```

Az UI-tesztek elindítják a debug kiszolgálót, ezért először fordítsa le. A `bun run test` lefuttatja a buildet és mindkét tesztcsomagot.

A `docs/images` mappa képernyőképeinek újragenerálásához a valódi alkalmazásból futtassa a `bun run screenshots` parancsot. Egy ideiglenes mappában lévő mintaprojektet használ, és soha nem olvassa be az Ön saját beállításait.

A projekt felépítése:

- `crates/core`: szövegpuffer, dokumentumok, visszavonás, szintaxiskiemelés, keresés és diff.
- `crates/protocol`: a kiszolgáló és az UI JSON-RPC típusai.
- `crates/server`: a `vstui-server` bináris (fájlok, git, beállítások, nyelvi kiszolgálók, terminálok, hibakeresési adapterek, feladatok).
- `packages/ui`: a terminál-UI (Bun és [OpenTUI](https://github.com/anomalyco/opentui)).
- `packages/protocol`: a `crates/protocol` alapján generált TypeScript-típusok.

## Licenc

MIT. A tevékenységsáv ikonjai a [Codicons](../../packages/ui/assets/icons/README.md) készletből származnak (CC BY 4.0). A beépített színtémák a VS Code-ból származnak ([MIT](../../packages/ui/themes/LICENSE.txt)).
