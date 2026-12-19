# vstui

Un éditeur de code pour le terminal qui fonctionne comme VS Code : les mêmes commandes, les mêmes touches, les mêmes fichiers de configuration et les mêmes thèmes.

[English](../../README.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [Deutsch](README.de.md) · **Français** · [Español](README.es.md) · [Italiano](README.it.md) · [Português (Brasil)](README.pt-BR.md) · [Русский](README.ru.md) · [Türkçe](README.tr.md) · [Polski](README.pl.md) · [Čeština](README.cs.md) · [Magyar](README.hu.md)

![vstui · Discussion · Git](../images/workspace.svg)

## Fonctionnalités

- **Interface** : Explorateur, onglets de l'éditeur, Go to File (Ctrl+P), la palette de commandes (Ctrl+Shift+P, F1) et une barre d'état. La souris fonctionne aussi.
- **Édition** : curseurs multiples, annuler et rétablir, rechercher et remplacer dans un fichier (casse, mot entier, expressions régulières), rechercher et remplacer dans plusieurs fichiers.
- **Pliage, plan et barre de navigation** : pliage des blocs de code (plages du serveur de langage, sinon selon l'indentation et les marqueurs `#region`), les symboles du fichier dans la section Plan de l'Explorateur, et la barre de navigation au-dessus de l'éditeur.
- **Coloration syntaxique** avec tree-sitter pour Rust, TypeScript, JavaScript et JSON.
- **Fonctionnalités de langage** fournies par des serveurs de langage (LSP) : survol, complétion, accès à la définition, références, renommage, mise en forme, symboles et problèmes. vstui démarre rust-analyzer, typescript-language-server, pyright, gopls, clangd et vscode-json-language-server quand ils se trouvent dans votre PATH. Vous pouvez en ajouter d'autres.
- **Contrôle de code source** avec git : modifications, indexation, retrait de l'index, annulation, commit, la branche dans la barre d'état et marques de modification dans la marge de l'éditeur.
- **Terminal intégré** dans le panneau, avec plusieurs terminaux.
- **Exécuter et déboguer** avec des adaptateurs de débogage (DAP) et `launch.json` : points d'arrêt, exécution pas à pas, pile des appels, variables, espion et console de débogage. Par défaut : lldb-dap, debugpy et dlv.
- **Tâches** de `tasks.json` (Run Task, Run Build Task) avec des problem matchers comme `$tsc` et `$rustc`.
- **Extraits de code** au format de VS Code, pour l'utilisateur et pour l'espace de travail.
- **Paramètres** dans une vue des paramètres et dans `settings.json`, pour l'utilisateur et pour l'espace de travail (`.vscode/settings.json` aussi).
- **Raccourcis clavier** dans `keybindings.json` avec des clauses `when`, et un éditeur de raccourcis clavier.
- **Thèmes de couleurs** : Dark Modern, Light Modern, Dark+, Light+, Dark (Visual Studio), Light (Visual Studio), Dark High Contrast, et les thèmes issus des extensions.
- **Extensions** depuis Open VSX ou un fichier VSIX. vstui exécute des extensions VS Code avec un sous-ensemble de l'API `vscode` (commandes, paramètres, éléments de la barre d'état, canaux de sortie et fournisseurs de langage). Les webviews, les vues en arborescence et les éditeurs personnalisés ne sont pas pris en charge.
- **Remote-SSH** : ouvrez un dossier sur une autre machine. vstui y installe son serveur.
- **Approbation de l'espace de travail** : rien de ce qui vient d'un dossier ne s'exécute avant que vous lui accordiez votre confiance. Les serveurs de langage attendent, et les tâches et les sessions de débogage demandent d'abord confirmation.
- **Vue Agents** : discutez avec un agent de programmation qui s'exécute comme un programme en ligne de commande (paramètre `agents.provider`).
- **Aperçu Markdown** (Ctrl+Shift+V, Ctrl+K V), avec les paramètres `markdown.*`.
- **Langues d'affichage** : l'interface dans les 14 langues des modules linguistiques de VS Code, en plus de l'anglais (Configure Display Language, `--locale`).

## Prérequis

- macOS ou Linux.
- [Bun](https://bun.sh) (la CI teste avec Bun 1.4.5).
- [Rust](https://www.rust-lang.org/tools/install), chaîne d'outils stable (les crates utilisent l'édition 2024).
- git, pour le Contrôle de code source.
- ssh, pour Remote-SSH.
- Un terminal en couleurs vraies (true color). Recommandé :
  - Le **protocole clavier de Kitty** (Ghostty, Kitty, WezTerm, foot, …). Des touches comme Ctrl+Shift+P, Ctrl+, et Ctrl+\` en ont besoin. Sans lui, appuyez sur F1 : la palette de commandes exécute toutes les commandes.
  - **Les graphiques de Kitty ou Sixel**, pour les icônes de la barre d'activité et les images de l'aperçu Markdown. Les autres terminaux affichent des icônes d'une cellule.
  - Une **Nerd Font**, pour les icônes de la barre d'état. Sans elle, définissez `VSTUI_ICONS=unicode`.
- Facultatif : des serveurs de langage et des adaptateurs de débogage dans votre PATH.

## Installation

Compiler depuis les sources :

```sh
git clone https://github.com/SteelCrab/vstui.git
cd vstui
bun install
cargo build --release -p vstui-server
```

Pour obtenir une commande `vstui`, liez le paquet de l'interface :

```sh
cd packages/ui
bun link
```

Cela place `vstui` dans le dossier bin global de Bun (`~/.bun/bin` par défaut ; `bun pm bin -g` l'affiche). Ce dossier doit être dans votre PATH. Pour supprimer la commande, exécutez `bun unlink` dans `packages/ui`.

## Lancement

```sh
vstui                    # the current folder
vstui ~/projects/app     # a folder
vstui src/main.rs        # a file and its folder
vstui --locale ja        # the UI in Japanese for this run
vstui --diff old.rs new.rs
vstui --help
```

Sans `bun link`, lancez le fichier d'entrée depuis le dossier du dépôt :

```sh
bun packages/ui/src/main.ts [folder | file]
```

Un fichier qui n'existe pas encore est créé quand vous l'enregistrez.

L'interface démarre le serveur `vstui-server`. Elle le cherche dans cet ordre : `$VSTUI_SERVER`, `target/debug/vstui-server`, `target/release/vstui-server` (dans le dépôt). Quand les deux compilations existent, celle de débogage est utilisée.

### Un dossier sur une autre machine (Remote-SSH)

```sh
vstui --remote ssh-remote+devbox ~/projects/app
vstui --remote ssh-remote+dev@192.0.2.10 /srv/app
vstui --folder-uri vscode-remote://ssh-remote+devbox/home/dev/app
```

- L'hôte est ce que `ssh` accepte : `user@host` ou un `Host` de votre configuration SSH.
- ssh doit se connecter sans demander de mot de passe (avec une clé ou un agent SSH).
- Sans dossier distant, le dossier personnel distant s'ouvre.
- vstui copie son `vstui-server` vers `~/.vstui/bin/vstui-server` sur l'hôte quand il y est absent ou d'une autre version. Cela fonctionne quand l'hôte a le même système d'exploitation et le même type de processeur que votre machine. Sinon, placez une compilation adaptée à cet emplacement (paramètre `remote.SSH.serverPath`).
- Dans l'application, utilisez **Remote-SSH: Connect to Host...** dans la palette de commandes, ou cliquez sur l'icône distante à gauche de la barre d'état.

## Utilisation

vstui utilise les noms de commandes de VS Code et ses touches par défaut pour Linux et Windows, avec Ctrl. Si votre terminal envoie la touche Cmd (protocole clavier de Kitty), Cmd fonctionne à la place de Ctrl. Toutes les commandes se trouvent dans la palette de commandes : appuyez sur F1 ou Ctrl+Shift+P et tapez une partie de leur nom. La palette de commandes affiche d'abord les commandes récemment utilisées, et seulement celles qui s'appliquent maintenant (les clauses `when` de VS Code). Clear Command History vide la liste.

| Action | Touches | Commande dans la palette |
| --- | --- | --- |
| Discussion | Ctrl+L | Agents: Workspace |
| Agents | Ctrl+U | Agents: Provider |
| Nouveau chat | Ctrl+N | Agents: New Chat |
| Discussions | Ctrl+R | Agents: Chats |
| Modifications | Ctrl+G | Git: Changes |
| Ouvrir un fichier par son nom | Ctrl+P | Go to File |
| Exécuter une commande quelconque | Ctrl+Shift+P, F1 | Show All Commands |
| Enregistrer | Ctrl+S | File: Save |
| Fermer l'éditeur | Ctrl+W | View: Close Editor |
| Éditeur suivant ou précédent | Ctrl+PageDown, Ctrl+PageUp | View: Next Editor, View: Previous Editor |
| Rechercher, remplacer dans le fichier | Ctrl+F, Ctrl+H | Find, Replace |
| Rechercher dans tous les fichiers | Ctrl+Shift+F | Search: Find in Files |
| Explorateur | Ctrl+Shift+E | View: Show Explorer |
| Contrôle de code source | Ctrl+Shift+G | View: Show Source Control |
| Afficher ou masquer la barre latérale | Ctrl+B | View: Toggle Sidebar |
| Passer de la barre latérale à l'éditeur | Ctrl+E | View: Focus into Primary Side Bar |
| Terminal | Ctrl+\` | View: Toggle Terminal |
| Nouveau terminal | Ctrl+Shift+\` | Terminal: Create New Terminal |
| Problèmes | Ctrl+Shift+M | View: Toggle Problems |
| Atteindre la définition, les références | F12, Shift+F12 | Go to Definition, Go to References |
| Renommer un symbole | F2 | Rename Symbol |
| Afficher les complétions | Ctrl+Space | Trigger Suggest |
| Mettre le fichier en forme | Shift+Alt+F | Format Document |
| Correction rapide | Ctrl+. | Quick Fix... |
| Correction automatique | Shift+Alt+. | Auto Fix... |
| Refactoriser | Ctrl+Shift+R | Refactor... |
| Action source |  | Source Action... |
| Organiser les importations | Shift+Alt+O | Organize Imports |
| Tout corriger |  | Fix All |
| Déclencher les indications de paramètre | Ctrl+Shift+Space | Trigger Parameter Hints |
| Atteindre le symbole en surbrillance suivant | F7 | Go to Next Symbol Highlight |
| Atteindre le symbole en surbrillance précédent | Shift+F7 | Go to Previous Symbol Highlight |
| Atteindre le symbole dans l’espace de travail | Ctrl+T | Go to Symbol in Workspace... |
| Étendre la sélection | Shift+Alt+Right | Expand Selection |
| Réduire la sélection | Shift+Alt+Left | Shrink Selection |
| Mettre en forme la sélection | Ctrl+K Ctrl+F | Format Selection |
| Comparer le fichier actif avec... |  | File: Compare Active File With... |
| Comparer le fichier actif avec la version enregistrée | Ctrl+K D | File: Compare Active File with Saved |
| Sélectionner pour comparer |  | File: Select for Compare |
| Comparer avec la sélection |  | File: Compare with Selected |
| Aller à la modification suivante | N | Go to Next Change |
| Aller à la modification précédente | P | Go to Previous Change |
| Basculer la vue en ligne | Tab | Diff Editor: Toggle Inline View |
| Ouvrir le fichier | Enter | Git: Open File |
| Ajouter un curseur au-dessus ou en dessous | Ctrl+Alt+Up, Ctrl+Alt+Down | Edit: Add Cursor Above, Edit: Add Cursor Below |
| Plier, déplier un bloc | Ctrl+Shift+[, Ctrl+Shift+] | Fold, Unfold |
| Plier tout, déplier tout | Ctrl+K Ctrl+0, Ctrl+K Ctrl+J | Fold All, Unfold All |
| Aller à un fichier ou un symbole dans la barre de navigation | Ctrl+Shift+. | Focus and Select Breadcrumbs |
| Démarrer le débogage, continuer | F5 | Debug: Start Debugging, Debug: Continue |
| Activer ou désactiver un point d'arrêt | F9 | Debug: Toggle Breakpoint |
| Pas à pas principal, détaillé, sortant | F10, F11, Shift+F11 | Debug: Step Over, Debug: Step Into, Debug: Step Out |
| Arrêter le débogage | Shift+F5 | Debug: Stop |
| Exécuter la tâche de génération, une tâche quelconque | Ctrl+Shift+B | Tasks: Run Build Task, Tasks: Run Task |
| Paramètres | Ctrl+, | Preferences: Open Settings |
| Raccourcis clavier | Ctrl+K Ctrl+S | Preferences: Open Keyboard Shortcuts |
| Thème de couleurs | Ctrl+K Ctrl+T | Preferences: Color Theme |
| Aperçu Markdown, aperçu sur le côté | Ctrl+Shift+V, Ctrl+K V | Markdown: Open Preview, Markdown: Open Preview to the Side |
| Changer la langue d'affichage | | Configure Display Language |
| Extensions | Ctrl+Shift+X | View: Show Extensions |
| Agents | Ctrl+Alt+I | Agents: Open Chat |
| Quitter | Ctrl+Q | Quit |

Dans Go to File, tapez `>` pour les commandes et `@` pour les symboles du fichier.

Dans Go to File, tapez `#` pour chercher un symbole dans tout l’espace de travail. Cliquez sur l’ampoule à côté d’une ligne pour ouvrir les corrections rapides. Les modifications de texte dans d’autres fichiers apparaissent dans des onglets non enregistrés. La création, le renommage et la suppression de fichiers sont immédiats.

Dans le contrôle de code source, les modifications comparent l’index à l’arbre de travail, y compris les modifications non enregistrées. Les modifications indexées comparent HEAD à l’index. La comparaison est en lecture seule. Appuyez sur Entrée pour modifier la ligne sélectionnée. Chaque côté accepte au maximum 2 Mio et 100 000 lignes de texte UTF-8. `∅` signale l’absence de saut de ligne final.

## Configuration

vstui lit les formats de fichiers de VS Code (JSON avec commentaires).

| Fichier | Emplacement |
| --- | --- |
| Paramètres utilisateur | `~/.config/vstui/settings.json` |
| Raccourcis clavier | `~/.config/vstui/keybindings.json` |
| Extraits de code de l'utilisateur | `~/.config/vstui/snippets/<language>.json`, `~/.config/vstui/snippets/*.code-snippets` |
| Dossiers approuvés | `~/.config/vstui/trusted-folders.json` |
| Langue d'affichage | `~/.config/vstui/argv.json` (`"locale": "ko"`) |
| Historique des commandes | `~/.config/vstui/command-history.json` |
| Paramètres de l'espace de travail | `.vscode/settings.json`, `.vstui/settings.json` (ce dernier l'emporte quand les deux existent) |
| Tâches | `.vscode/tasks.json`, `.vstui/tasks.json` |
| Configurations de lancement | `.vscode/launch.json`, `.vstui/launch.json` |
| Extraits de code de l'espace de travail | `.vscode/*.code-snippets` |
| Extensions | `~/.vstui/extensions/` |

Le dossier utilisateur est `$VSTUI_CONFIG_DIR`, sinon `$XDG_CONFIG_HOME/vstui`, sinon `~/.config/vstui`.

Un exemple de `settings.json` :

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

Les paramètres qui choisissent un programme à exécuter (serveurs de langage, adaptateurs de débogage, shell du terminal, ssh, agents) ou qui modifient un réglage de sécurité ne fonctionnent que dans les paramètres utilisateur. Un dépôt cloné ne peut pas les définir.

Variables d'environnement :

| Variable | Rôle |
| --- | --- |
| `VSTUI_SERVER` | Le chemin du binaire `vstui-server`. |
| `VSTUI_ICONS` | `nerd` : icônes Nerd Font d'une cellule. `unicode` : symboles simples. Par défaut, la barre d'activité affiche des images d'icônes quand le terminal peut les dessiner. |
| `VSTUI_CONFIG_DIR` | Le dossier du `settings.json` de l'utilisateur (par défaut `~/.config/vstui`). |
| `VSTUI_EXTENSIONS_DIR` | Le dossier des extensions installées (par défaut `~/.vstui/extensions`). |

## Captures d'écran

![vstui avec l'Explorateur, un fichier Rust dans l'éditeur et la barre d'état](../images/editor.svg)

La palette de commandes (Ctrl+Shift+P) :

![La palette de commandes avec les commandes qui correspondent à « toggle » et leurs touches](../images/command-palette.svg)

Recherche dans plusieurs fichiers (Ctrl+Shift+F) :

![La vue de recherche avec les occurrences de « counts » dans cinq fichiers](../images/search.svg)

Contrôle de code source (Ctrl+Shift+G), avec des marques de modification dans la marge :

![La vue Contrôle de code source avec un fichier indexé, deux modifications et un message de commit](../images/source-control.svg)

Le terminal intégré (Ctrl+\`) :

![Un terminal sous l'éditeur qui affiche git log et ls](../images/terminal.svg)

L'aperçu Markdown sur le côté (Ctrl+K V) :

![Un README dans l'éditeur et son aperçu sur le côté, avec un bloc de code, un tableau et une liste de tâches](../images/markdown-preview.svg)

Les paramètres avec le thème Light Modern (Ctrl+,) :

![La vue des paramètres filtrée sur les paramètres de l'éditeur, avec le thème Light Modern](../images/settings-light.svg)

## Développement

```sh
bun run dev              # builds the debug server, then opens the repository folder in vstui
bun run dev ~/project    # the same, with another folder
```

Les vérifications que la CI exécute :

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo build -p vstui-server
cargo test --workspace
bun run typecheck
bun test --timeout 30000 packages/ui
```

Les tests de l'interface démarrent le serveur de débogage : compilez-le donc d'abord. `bun run test` exécute la compilation et les deux suites de tests.

Pour refaire les captures d'écran de `docs/images` à partir de la vraie application, exécutez `bun run screenshots`. Le script utilise un projet d'exemple dans un dossier temporaire et ne lit jamais vos propres paramètres.

Structure du projet :

- `crates/core` : tampon de texte, documents, annulation, coloration syntaxique, recherche et diff.
- `crates/protocol` : les types JSON-RPC du serveur et de l'interface.
- `crates/server` : le binaire `vstui-server` (fichiers, git, paramètres, serveurs de langage, terminaux, adaptateurs de débogage, tâches).
- `packages/ui` : l'interface de terminal (Bun et [OpenTUI](https://github.com/anomalyco/opentui)).
- `packages/protocol` : les types TypeScript générés à partir de `crates/protocol`.

## Licence

MIT. Les icônes de la barre d'activité sont des [Codicons](../../packages/ui/assets/icons/README.md) (CC BY 4.0). Les thèmes de couleurs intégrés proviennent de VS Code ([MIT](../../packages/ui/themes/LICENSE.txt)).
