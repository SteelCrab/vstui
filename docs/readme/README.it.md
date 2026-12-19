# vstui

Un editor di codice per il terminale che funziona come VS Code: gli stessi comandi, gli stessi tasti, gli stessi file di configurazione e gli stessi temi.

[English](../../README.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · **Italiano** · [Português (Brasil)](README.pt-BR.md) · [Русский](README.ru.md) · [Türkçe](README.tr.md) · [Polski](README.pl.md) · [Čeština](README.cs.md) · [Magyar](README.hu.md)

![vstui · Chat · Git](../images/workspace.svg)

## Funzionalità

- **Interfaccia**: Esplora risorse, schede dell'editor, Go to File (Ctrl+P), il riquadro comandi (Ctrl+Shift+P, F1) e una barra di stato. Funziona anche il mouse.
- **Modifica**: più cursori, annulla e ripeti, trova e sostituisci in un file (maiuscole e minuscole, parola intera, espressioni regolari), cerca e sostituisci in più file.
- **Riduzione del codice, struttura e percorsi di navigazione**: riduzione dei blocchi di codice (intervalli dal server di linguaggio, altrimenti per rientro e marcatori `#region`), i simboli del file nella sezione Struttura di Esplora risorse e la barra dei percorsi di navigazione sopra l'editor.
- **Evidenziazione della sintassi** con tree-sitter per Rust, TypeScript, JavaScript e JSON.
- **Funzionalità del linguaggio** dai server di linguaggio (LSP): passaggio del mouse, completamento, vai alla definizione, riferimenti, ridenominazione, formattazione, simboli e problemi. vstui avvia rust-analyzer, typescript-language-server, pyright, gopls, clangd e vscode-json-language-server quando sono nel PATH. Puoi aggiungerne altri.
- **Controllo del codice sorgente** con git: modifiche, staging, rimozione dallo staging, annullamento, commit, il ramo nella barra di stato e indicatori di modifica nel margine dell'editor.
- **Terminale integrato** nel pannello, con più terminali.
- **Esegui ed esegui debug** con adattatori di debug (DAP) e `launch.json`: punti di interruzione, esecuzione passo-passo, stack di chiamate, variabili, espressioni di controllo e la console di debug. Predefiniti: lldb-dap, debugpy e dlv.
- **Attività** da `tasks.json` (Run Task, Run Build Task) con problem matcher come `$tsc` e `$rustc`.
- **Frammenti di codice** nel formato di VS Code, per l'utente e per l'area di lavoro.
- **Impostazioni** in una vista delle impostazioni e in `settings.json`, per l'utente e per l'area di lavoro (anche `.vscode/settings.json`).
- **Scelte rapide da tastiera** in `keybindings.json` con clausole `when`, e un editor delle scelte rapide da tastiera.
- **Temi colore**: Dark Modern, Light Modern, Dark+, Light+, Dark (Visual Studio), Light (Visual Studio), Dark High Contrast e i temi delle estensioni.
- **Estensioni** da Open VSX o da un file VSIX. vstui esegue le estensioni di VS Code con un sottoinsieme dell'API `vscode` (comandi, impostazioni, elementi della barra di stato, canali di output e provider di linguaggio). Webview, viste ad albero ed editor personalizzati non sono supportati.
- **Remote-SSH**: apri una cartella su un altro computer. vstui vi installa il proprio server.
- **Attendibilità dell'area di lavoro**: nulla di ciò che proviene da una cartella viene eseguito prima che tu la consideri attendibile. I server di linguaggio aspettano, e le attività e le sessioni di debug chiedono prima conferma.
- **Vista Agents**: chatta con un agente di programmazione che viene eseguito come programma a riga di comando (impostazione `agents.provider`).
- **Anteprima Markdown** (Ctrl+Shift+V, Ctrl+K V), con le impostazioni `markdown.*`.
- **Lingue di visualizzazione**: l'interfaccia nelle 14 lingue dei Language Pack di VS Code, oltre all'inglese (Configure Display Language, `--locale`).

## Requisiti

- macOS o Linux.
- [Bun](https://bun.sh) (la CI esegue i test con Bun 1.4.5).
- [Rust](https://www.rust-lang.org/tools/install), toolchain stabile (i crate usano l'edizione 2024).
- git, per il Controllo del codice sorgente.
- ssh, per Remote-SSH.
- Un terminale con true color. Consigliato:
  - Il **protocollo tastiera di Kitty** (Ghostty, Kitty, WezTerm, foot, …). Tasti come Ctrl+Shift+P, Ctrl+, e Ctrl+\` ne hanno bisogno. Senza di esso, premi F1: il riquadro comandi esegue ogni comando.
  - **Grafica di Kitty o Sixel**, per le icone della barra attività e le immagini dell'anteprima Markdown. Gli altri terminali mostrano icone di una cella.
  - Un **Nerd Font**, per le icone della barra di stato. Senza, imposta `VSTUI_ICONS=unicode`.
- Facoltativo: server di linguaggio e adattatori di debug nel PATH.

## Installazione

Compilare dal codice sorgente:

```sh
git clone https://github.com/SteelCrab/vstui.git
cd vstui
bun install
cargo build --release -p vstui-server
```

Per avere un comando `vstui`, collega il pacchetto dell'interfaccia:

```sh
cd packages/ui
bun link
```

Questo mette `vstui` nella cartella bin globale di Bun (`~/.bun/bin` per impostazione predefinita; `bun pm bin -g` la mostra). Questa cartella deve essere nel PATH. Per rimuovere il comando, esegui `bun unlink` in `packages/ui`.

## Avvio

```sh
vstui                    # the current folder
vstui ~/projects/app     # a folder
vstui src/main.rs        # a file and its folder
vstui --locale ja        # the UI in Japanese for this run
vstui --diff old.rs new.rs
vstui --help
```

Senza `bun link`, esegui il file di ingresso dalla cartella del repository:

```sh
bun packages/ui/src/main.ts [folder | file]
```

Un file che non esiste ancora viene creato quando lo salvi.

L'interfaccia avvia il server `vstui-server`. Lo cerca in quest'ordine: `$VSTUI_SERVER`, `target/debug/vstui-server`, `target/release/vstui-server` (nel repository). Quando esistono entrambe le build, viene usata quella di debug.

### Una cartella su un altro computer (Remote-SSH)

```sh
vstui --remote ssh-remote+devbox ~/projects/app
vstui --remote ssh-remote+dev@192.0.2.10 /srv/app
vstui --folder-uri vscode-remote://ssh-remote+devbox/home/dev/app
```

- L'host è ciò che accetta `ssh`: `user@host` o un `Host` della tua configurazione SSH.
- ssh deve accedere senza chiedere la password (con una chiave o un agente SSH).
- Senza una cartella remota, si apre la cartella home remota.
- vstui copia il proprio `vstui-server` in `~/.vstui/bin/vstui-server` sull'host quando manca o ha un'altra versione. Funziona quando l'host ha lo stesso sistema operativo e lo stesso tipo di CPU del tuo computer. Altrimenti, metti una build adatta in quel percorso (impostazione `remote.SSH.serverPath`).
- Nell'app, usa **Remote-SSH: Connect to Host...** nel riquadro comandi, oppure fai clic sull'icona remota a sinistra della barra di stato.

## Utilizzo

vstui usa i nomi dei comandi di VS Code e i suoi tasti predefiniti per Linux e Windows, con Ctrl. Se il tuo terminale invia il tasto Cmd (protocollo tastiera di Kitty), Cmd funziona al posto di Ctrl. Tutti i comandi sono nel riquadro comandi: premi F1 o Ctrl+Shift+P e digita una parte del nome. Il riquadro comandi mostra prima i comandi usati di recente, e solo quelli utilizzabili in quel momento (le clausole `when` di VS Code). Clear Command History svuota l'elenco.

| Azione | Tasti | Comando nel riquadro |
| --- | --- | --- |
| Chat | Ctrl+L | Agents: Workspace |
| Agenti | Ctrl+U | Agents: Provider |
| Nuova chat | Ctrl+N | Agents: New Chat |
| Chat recenti | Ctrl+R | Agents: Chats |
| Modifiche | Ctrl+G | Git: Changes |
| Aprire un file per nome | Ctrl+P | Go to File |
| Eseguire un comando qualsiasi | Ctrl+Shift+P, F1 | Show All Commands |
| Salvare | Ctrl+S | File: Save |
| Chiudere l'editor | Ctrl+W | View: Close Editor |
| Editor successivo o precedente | Ctrl+PageDown, Ctrl+PageUp | View: Next Editor, View: Previous Editor |
| Trovare, sostituire nel file | Ctrl+F, Ctrl+H | Find, Replace |
| Cercare in tutti i file | Ctrl+Shift+F | Search: Find in Files |
| Esplora risorse | Ctrl+Shift+E | View: Show Explorer |
| Controllo del codice sorgente | Ctrl+Shift+G | View: Show Source Control |
| Mostrare o nascondere la barra laterale | Ctrl+B | View: Toggle Sidebar |
| Passare dalla barra laterale all'editor | Ctrl+E | View: Focus into Primary Side Bar |
| Terminale | Ctrl+\` | View: Toggle Terminal |
| Nuovo terminale | Ctrl+Shift+\` | Terminal: Create New Terminal |
| Problemi | Ctrl+Shift+M | View: Toggle Problems |
| Vai alla definizione, riferimenti | F12, Shift+F12 | Go to Definition, Go to References |
| Rinominare un simbolo | F2 | Rename Symbol |
| Mostrare i suggerimenti di completamento | Ctrl+Space | Trigger Suggest |
| Formattare il file | Shift+Alt+F | Format Document |
| Correzione rapida | Ctrl+. | Quick Fix... |
| Correzione automatica | Shift+Alt+. | Auto Fix... |
| Refactoring | Ctrl+Shift+R | Refactor... |
| Azione di origine |  | Source Action... |
| Organizza importazioni | Shift+Alt+O | Organize Imports |
| Correggi tutto |  | Fix All |
| Attiva suggerimenti per i parametri | Ctrl+Shift+Space | Trigger Parameter Hints |
| Vai al simbolo evidenziato successivo | F7 | Go to Next Symbol Highlight |
| Vai al simbolo evidenziato precedente | Shift+F7 | Go to Previous Symbol Highlight |
| Vai al simbolo nell'area di lavoro | Ctrl+T | Go to Symbol in Workspace... |
| Espandi selezione | Shift+Alt+Right | Expand Selection |
| Riduci selezione | Shift+Alt+Left | Shrink Selection |
| Formatta selezione | Ctrl+K Ctrl+F | Format Selection |
| Confronta file attivo con... |  | File: Compare Active File With... |
| Confronta file attivo con la versione salvata | Ctrl+K D | File: Compare Active File with Saved |
| Seleziona per il confronto |  | File: Select for Compare |
| Confronta con la selezione |  | File: Compare with Selected |
| Vai alla modifica successiva | N | Go to Next Change |
| Vai alla modifica precedente | P | Go to Previous Change |
| Attiva o disattiva visualizzazione in linea | Tab | Diff Editor: Toggle Inline View |
| Apri file | Enter | Git: Open File |
| Aggiungere un cursore sopra o sotto | Ctrl+Alt+Up, Ctrl+Alt+Down | Edit: Add Cursor Above, Edit: Add Cursor Below |
| Ridurre, espandere un blocco | Ctrl+Shift+[, Ctrl+Shift+] | Fold, Unfold |
| Riduci tutto, espandi tutto | Ctrl+K Ctrl+0, Ctrl+K Ctrl+J | Fold All, Unfold All |
| Andare a un file o simbolo nei percorsi di navigazione | Ctrl+Shift+. | Focus and Select Breadcrumbs |
| Avviare il debug, continuare | F5 | Debug: Start Debugging, Debug: Continue |
| Attivare o disattivare un punto di interruzione | F9 | Debug: Toggle Breakpoint |
| Passo avanti, nel dettaglio, fuori | F10, F11, Shift+F11 | Debug: Step Over, Debug: Step Into, Debug: Step Out |
| Arrestare il debug | Shift+F5 | Debug: Stop |
| Eseguire l'attività di compilazione, un'attività qualsiasi | Ctrl+Shift+B | Tasks: Run Build Task, Tasks: Run Task |
| Impostazioni | Ctrl+, | Preferences: Open Settings |
| Scelte rapide da tastiera | Ctrl+K Ctrl+S | Preferences: Open Keyboard Shortcuts |
| Tema colore | Ctrl+K Ctrl+T | Preferences: Color Theme |
| Anteprima Markdown, anteprima laterale | Ctrl+Shift+V, Ctrl+K V | Markdown: Open Preview, Markdown: Open Preview to the Side |
| Cambiare la lingua di visualizzazione | | Configure Display Language |
| Estensioni | Ctrl+Shift+X | View: Show Extensions |
| Agents | Ctrl+Alt+I | Agents: Open Chat |
| Uscire | Ctrl+Q | Quit |

In Go to File, digita `>` per i comandi e `@` per i simboli del file.

In Go to File digita `#` per cercare simboli nell’intera area di lavoro. Fai clic sulla lampadina accanto alla riga per aprire le correzioni rapide. Le modifiche al testo di altri file appaiono in schede non salvate. La creazione, la ridenominazione e l’eliminazione dei file sono immediate.

Nel controllo del codice sorgente, le modifiche confrontano l’indice con l’albero di lavoro, incluse le modifiche non salvate. Le modifiche preparate confrontano HEAD con l’indice. Il confronto è in sola lettura. Premi Invio per modificare la riga selezionata. Ogni lato ammette fino a 2 MiB e 100.000 righe di testo UTF-8. `∅` indica che manca il ritorno a capo finale.

## Configurazione

vstui legge i formati di file di VS Code (JSON con commenti).

| File | Dove |
| --- | --- |
| Impostazioni utente | `~/.config/vstui/settings.json` |
| Scelte rapide da tastiera | `~/.config/vstui/keybindings.json` |
| Frammenti di codice dell'utente | `~/.config/vstui/snippets/<language>.json`, `~/.config/vstui/snippets/*.code-snippets` |
| Cartelle attendibili | `~/.config/vstui/trusted-folders.json` |
| Lingua di visualizzazione | `~/.config/vstui/argv.json` (`"locale": "ko"`) |
| Cronologia comandi | `~/.config/vstui/command-history.json` |
| Impostazioni dell'area di lavoro | `.vscode/settings.json`, `.vstui/settings.json` (quest'ultimo prevale quando esistono entrambi) |
| Attività | `.vscode/tasks.json`, `.vstui/tasks.json` |
| Configurazioni di avvio | `.vscode/launch.json`, `.vstui/launch.json` |
| Frammenti di codice dell'area di lavoro | `.vscode/*.code-snippets` |
| Estensioni | `~/.vstui/extensions/` |

La cartella utente è `$VSTUI_CONFIG_DIR`, altrimenti `$XDG_CONFIG_HOME/vstui`, altrimenti `~/.config/vstui`.

Un esempio di `settings.json`:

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

Le impostazioni che scelgono un programma da eseguire (server di linguaggio, adattatori di debug, la shell del terminale, ssh, agenti) o che modificano un'impostazione di sicurezza funzionano solo nelle impostazioni utente. Un repository clonato non può definirle.

Variabili d'ambiente:

| Variabile | Uso |
| --- | --- |
| `VSTUI_SERVER` | Il percorso del binario `vstui-server`. |
| `VSTUI_ICONS` | `nerd`: icone Nerd Font di una cella. `unicode`: simboli semplici. Per impostazione predefinita, la barra attività mostra immagini di icone dove il terminale può disegnarle. |
| `VSTUI_CONFIG_DIR` | La cartella del `settings.json` dell'utente (predefinita `~/.config/vstui`). |
| `VSTUI_EXTENSIONS_DIR` | La cartella delle estensioni installate (predefinita `~/.vstui/extensions`). |

## Schermate

![vstui con Esplora risorse, un file Rust nell'editor e la barra di stato](../images/editor.svg)

Il riquadro comandi (Ctrl+Shift+P):

![Il riquadro comandi con i comandi che corrispondono a "toggle" e i loro tasti](../images/command-palette.svg)

Ricerca in più file (Ctrl+Shift+F):

![La vista di ricerca con le corrispondenze di "counts" in cinque file](../images/search.svg)

Controllo del codice sorgente (Ctrl+Shift+G), con indicatori di modifica nel margine:

![La vista Controllo del codice sorgente con un file in staging, due modifiche e un messaggio di commit](../images/source-control.svg)

Il terminale integrato (Ctrl+\`):

![Un terminale sotto l'editor che mostra git log e ls](../images/terminal.svg)

L'anteprima Markdown laterale (Ctrl+K V):

![Un README nell'editor e la sua anteprima laterale, con un blocco di codice, una tabella e un elenco di attività](../images/markdown-preview.svg)

Impostazioni con il tema Light Modern (Ctrl+,):

![La vista delle impostazioni filtrata sulle impostazioni dell'editor, con il tema Light Modern](../images/settings-light.svg)

## Sviluppo

```sh
bun run dev              # builds the debug server, then opens the repository folder in vstui
bun run dev ~/project    # the same, with another folder
```

I controlli eseguiti dalla CI:

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo build -p vstui-server
cargo test --workspace
bun run typecheck
bun test --timeout 30000 packages/ui
```

I test dell'interfaccia avviano il server di debug, quindi compilalo prima. `bun run test` esegue la compilazione e le due suite di test.

Per rigenerare le schermate in `docs/images` dall'app reale, esegui `bun run screenshots`. Lo script usa un progetto di esempio in una cartella temporanea e non legge mai le tue impostazioni.

Struttura del progetto:

- `crates/core`: buffer di testo, documenti, annulla, evidenziazione della sintassi, ricerca e diff.
- `crates/protocol`: i tipi JSON-RPC del server e dell'interfaccia.
- `crates/server`: il binario `vstui-server` (file, git, impostazioni, server di linguaggio, terminali, adattatori di debug, attività).
- `packages/ui`: l'interfaccia del terminale (Bun e [OpenTUI](https://github.com/anomalyco/opentui)).
- `packages/protocol`: i tipi TypeScript generati da `crates/protocol`.

## Licenza

MIT. Le icone della barra attività sono [Codicons](../../packages/ui/assets/icons/README.md) (CC BY 4.0). I temi colore integrati provengono da VS Code ([MIT](../../packages/ui/themes/LICENSE.txt)).
