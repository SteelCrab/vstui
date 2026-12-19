# vstui

Um editor de código para o terminal que funciona como o VS Code: os mesmos comandos, teclas, arquivos de configuração e temas.

[English](../../README.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Italiano](README.it.md) · **Português (Brasil)** · [Русский](README.ru.md) · [Türkçe](README.tr.md) · [Polski](README.pl.md) · [Čeština](README.cs.md) · [Magyar](README.hu.md)

![vstui · Chat · Git](../images/workspace.svg)

## Recursos

- **Interface**: Explorador, abas do editor, Go to File (Ctrl+P), a Paleta de Comandos (Ctrl+Shift+P, F1) e uma Barra de Status. O mouse também funciona.
- **Edição**: vários cursores, desfazer e refazer, localizar e substituir em um arquivo (maiúsculas e minúsculas, palavra inteira, expressões regulares), pesquisar e substituir em vários arquivos.
- **Dobramento, estrutura de tópicos e trilhas**: dobrar blocos de código (intervalos do servidor de linguagem; se não houver, por recuo e marcadores `#region`), os símbolos do arquivo na seção Estrutura de Tópicos do Explorador e a barra de trilhas acima do editor.
- **Realce de sintaxe** com tree-sitter para Rust, TypeScript, JavaScript e JSON.
- **Recursos de linguagem** vindos de servidores de linguagem (LSP): informações ao passar o mouse, preenchimento automático, ir para a definição, referências, renomeação, formatação, símbolos e problemas. O vstui inicia rust-analyzer, typescript-language-server, pyright, gopls, clangd e vscode-json-language-server quando eles estão no seu PATH. Você pode adicionar outros.
- **Controle do Código-Fonte** com git: alterações, preparar, remover da preparação, descartar, commit, o branch na Barra de Status e marcas de alteração na margem do editor.
- **Terminal integrado** no painel, com vários terminais.
- **Executar e Depurar** com adaptadores de depuração (DAP) e `launch.json`: pontos de interrupção, execução passo a passo, pilha de chamadas, variáveis, inspeção e o console de depuração. Padrões: lldb-dap, debugpy e dlv.
- **Tarefas** de `tasks.json` (Run Task, Run Build Task) com correspondentes de problemas como `$tsc` e `$rustc`.
- **Snippets** no formato do VS Code, para o usuário e para o workspace.
- **Configurações** em uma tela de configurações e em `settings.json`, para o usuário e para o workspace (também `.vscode/settings.json`).
- **Atalhos de Teclado** em `keybindings.json` com cláusulas `when`, e um editor de Atalhos de Teclado.
- **Temas de cores**: Dark Modern, Light Modern, Dark+, Light+, Dark (Visual Studio), Light (Visual Studio), Dark High Contrast e temas de extensões.
- **Extensões** do Open VSX ou de um arquivo VSIX. O vstui executa extensões do VS Code com uma parte da API `vscode` (comandos, configurações, itens da Barra de Status, canais de saída e provedores de linguagem). Webviews, modos de exibição em árvore e editores personalizados não são suportados.
- **Remote-SSH**: abra uma pasta em outra máquina. O vstui instala o servidor dele lá.
- **Confiança do Workspace**: nada de uma pasta é executado antes de você confiar nela. Os servidores de linguagem esperam, e as tarefas e sessões de depuração pedem confirmação antes.
- **Agentes**: converse com um agente de programação que roda como um programa de linha de comando (configuração `agents.provider`).
- **Visualização do Markdown** (Ctrl+Shift+V, Ctrl+K V), com as configurações `markdown.*`.
- **Idiomas de exibição**: a interface nos 14 idiomas dos pacotes de idiomas do VS Code, além do inglês (Configure Display Language, `--locale`).

## Requisitos

- macOS ou Linux.
- [Bun](https://bun.sh) (a CI testa com o Bun 1.4.5).
- [Rust](https://www.rust-lang.org/tools/install), toolchain estável (os crates usam a edição 2024).
- git, para o Controle do Código-Fonte.
- ssh, para o Remote-SSH.
- Um terminal com true color. Recomendado:
  - O **protocolo de teclado do Kitty** (Ghostty, Kitty, WezTerm, foot, …). Teclas como Ctrl+Shift+P, Ctrl+, e Ctrl+\` precisam dele. Sem ele, pressione F1: a Paleta de Comandos executa qualquer comando.
  - **Gráficos do Kitty ou Sixel**, para os ícones da Barra de Atividades e as imagens da visualização do Markdown. Outros terminais mostram ícones de uma célula.
  - Uma **Nerd Font**, para os ícones da Barra de Status. Sem ela, defina `VSTUI_ICONS=unicode`.
- Opcional: servidores de linguagem e adaptadores de depuração no seu PATH.

## Instalação

Compile a partir do código-fonte:

```sh
git clone https://github.com/SteelCrab/vstui.git
cd vstui
bun install
cargo build --release -p vstui-server
```

Para ter um comando `vstui`, crie um link para o pacote da UI:

```sh
cd packages/ui
bun link
```

Isso coloca `vstui` na pasta bin global do Bun (`~/.bun/bin` por padrão; `bun pm bin -g` mostra o caminho). Essa pasta precisa estar no seu PATH. Para remover o comando, execute `bun unlink` em `packages/ui`.

## Execução

```sh
vstui                    # the current folder
vstui ~/projects/app     # a folder
vstui src/main.rs        # a file and its folder
vstui --locale ja        # the UI in Japanese for this run
vstui --diff old.rs new.rs
vstui --help
```

Sem `bun link`, execute o arquivo de entrada a partir da pasta do repositório:

```sh
bun packages/ui/src/main.ts [folder | file]
```

Um arquivo que ainda não existe é criado quando você o salva.

A UI inicia o servidor `vstui-server`. Ela procura o servidor nesta ordem: `$VSTUI_SERVER`, `target/debug/vstui-server`, `target/release/vstui-server` (no repositório). Quando os dois builds existem, o build de depuração é usado.

### Uma pasta em outra máquina (Remote-SSH)

```sh
vstui --remote ssh-remote+devbox ~/projects/app
vstui --remote ssh-remote+dev@192.0.2.10 /srv/app
vstui --folder-uri vscode-remote://ssh-remote+devbox/home/dev/app
```

- O host é o que o `ssh` aceita: `user@host` ou um `Host` da sua configuração do SSH.
- O ssh precisa fazer login sem pedir senha (com uma chave ou um agente SSH).
- Sem uma pasta remota, a pasta pessoal remota é aberta.
- O vstui copia o seu `vstui-server` para `~/.vstui/bin/vstui-server` no host quando ele não existe lá ou tem outra versão. Isso funciona quando o host tem o mesmo sistema operacional e o mesmo tipo de CPU que a sua máquina. Caso contrário, coloque um build compatível nesse caminho (configuração `remote.SSH.serverPath`).
- No app, use **Remote-SSH: Connect to Host...** na Paleta de Comandos ou clique no ícone remoto à esquerda da Barra de Status.

## Uso

O vstui usa os nomes de comando do VS Code e as teclas padrão dele para Linux e Windows, com Ctrl. Se o seu terminal envia a tecla Cmd (protocolo de teclado do Kitty), Cmd funciona no lugar de Ctrl. Todos os comandos estão na Paleta de Comandos: pressione F1 ou Ctrl+Shift+P e digite parte do nome. A Paleta de Comandos mostra primeiro os comandos usados recentemente, e só os comandos que se aplicam agora (as cláusulas `when` do VS Code). Clear Command History limpa a lista.

| Tarefa | Teclas | Comando na paleta |
| --- | --- | --- |
| Chat | Ctrl+L | Agents: Workspace |
| Agentes | Ctrl+U | Agents: Provider |
| Novo Chat | Ctrl+N | Agents: New Chat |
| Conversas | Ctrl+R | Agents: Chats |
| Alterações | Ctrl+G | Git: Changes |
| Abrir um arquivo pelo nome | Ctrl+P | Go to File |
| Executar qualquer comando | Ctrl+Shift+P, F1 | Show All Commands |
| Salvar | Ctrl+S | File: Save |
| Fechar o editor | Ctrl+W | View: Close Editor |
| Editor seguinte ou anterior | Ctrl+PageDown, Ctrl+PageUp | View: Next Editor, View: Previous Editor |
| Localizar, substituir no arquivo | Ctrl+F, Ctrl+H | Find, Replace |
| Pesquisar em todos os arquivos | Ctrl+Shift+F | Search: Find in Files |
| Explorador | Ctrl+Shift+E | View: Show Explorer |
| Controle do Código-Fonte | Ctrl+Shift+G | View: Show Source Control |
| Mostrar ou ocultar a Barra Lateral | Ctrl+B | View: Toggle Sidebar |
| Alternar entre a Barra Lateral e o editor | Ctrl+E | View: Focus into Primary Side Bar |
| Terminal | Ctrl+\` | View: Toggle Terminal |
| Novo terminal | Ctrl+Shift+\` | Terminal: Create New Terminal |
| Problemas | Ctrl+Shift+M | View: Toggle Problems |
| Ir para a definição, referências | F12, Shift+F12 | Go to Definition, Go to References |
| Renomear um símbolo | F2 | Rename Symbol |
| Mostrar sugestões de preenchimento | Ctrl+Space | Trigger Suggest |
| Formatar o arquivo | Shift+Alt+F | Format Document |
| Correção Rápida | Ctrl+. | Quick Fix... |
| Correção Automática | Shift+Alt+. | Auto Fix... |
| Refatorar | Ctrl+Shift+R | Refactor... |
| Ação de Origem |  | Source Action... |
| Organizar Importações | Shift+Alt+O | Organize Imports |
| Corrigir Tudo |  | Fix All |
| Disparar Dicas de Parâmetro | Ctrl+Shift+Space | Trigger Parameter Hints |
| Ir para o Próximo Símbolo Realçado | F7 | Go to Next Symbol Highlight |
| Ir para o Símbolo Realçado Anterior | Shift+F7 | Go to Previous Symbol Highlight |
| Ir para o Símbolo no Espaço de Trabalho | Ctrl+T | Go to Symbol in Workspace... |
| Expandir Seleção | Shift+Alt+Right | Expand Selection |
| Reduzir Seleção | Shift+Alt+Left | Shrink Selection |
| Formatar Seleção | Ctrl+K Ctrl+F | Format Selection |
| Comparar arquivo ativo com... |  | File: Compare Active File With... |
| Comparar arquivo ativo com o salvo | Ctrl+K D | File: Compare Active File with Saved |
| Selecionar para comparação |  | File: Select for Compare |
| Comparar com o selecionado |  | File: Compare with Selected |
| Ir para a próxima alteração | N | Go to Next Change |
| Ir para a alteração anterior | P | Go to Previous Change |
| Alternar exibição embutida | Tab | Diff Editor: Toggle Inline View |
| Abrir arquivo | Enter | Git: Open File |
| Adicionar um cursor acima ou abaixo | Ctrl+Alt+Up, Ctrl+Alt+Down | Edit: Add Cursor Above, Edit: Add Cursor Below |
| Dobrar, desdobrar um bloco | Ctrl+Shift+[, Ctrl+Shift+] | Fold, Unfold |
| Dobrar tudo, desdobrar tudo | Ctrl+K Ctrl+0, Ctrl+K Ctrl+J | Fold All, Unfold All |
| Ir para um arquivo ou símbolo nas trilhas | Ctrl+Shift+. | Focus and Select Breadcrumbs |
| Iniciar a depuração, continuar | F5 | Debug: Start Debugging, Debug: Continue |
| Ativar ou desativar um ponto de interrupção | F9 | Debug: Toggle Breakpoint |
| Passar por cima, entrar, sair | F10, F11, Shift+F11 | Debug: Step Over, Debug: Step Into, Debug: Step Out |
| Parar a depuração | Shift+F5 | Debug: Stop |
| Executar a tarefa de build, qualquer tarefa | Ctrl+Shift+B | Tasks: Run Build Task, Tasks: Run Task |
| Configurações | Ctrl+, | Preferences: Open Settings |
| Atalhos de teclado | Ctrl+K Ctrl+S | Preferences: Open Keyboard Shortcuts |
| Tema de cores | Ctrl+K Ctrl+T | Preferences: Color Theme |
| Visualização do Markdown, visualização ao lado | Ctrl+Shift+V, Ctrl+K V | Markdown: Open Preview, Markdown: Open Preview to the Side |
| Alterar o idioma de exibição | | Configure Display Language |
| Extensões | Ctrl+Shift+X | View: Show Extensions |
| Agentes | Ctrl+Alt+I | Agents: Open Chat |
| Sair | Ctrl+Q | Quit |

Em Go to File, digite `>` para comandos e `@` para os símbolos do arquivo.

Em Go to File, digite `#` para pesquisar símbolos no espaço de trabalho. Clique na lâmpada ao lado da linha para abrir as correções rápidas. As alterações de texto em outros arquivos aparecem em guias não salvas. A criação, a renomeação e a exclusão de arquivos são imediatas.

No controle do código-fonte, Alterações compara o índice com a árvore de trabalho e inclui edições não salvas. Alterações preparadas compara HEAD com o índice. A comparação é somente leitura. Pressione Enter para editar a linha selecionada. Cada lado aceita até 2 MiB e 100.000 linhas de texto UTF-8. `∅` indica que falta a quebra de linha final.

## Configuração

O vstui lê os formatos de arquivo do VS Code (JSON com comentários).

| Arquivo | Onde |
| --- | --- |
| Configurações do usuário | `~/.config/vstui/settings.json` |
| Atalhos de teclado | `~/.config/vstui/keybindings.json` |
| Snippets do usuário | `~/.config/vstui/snippets/<language>.json`, `~/.config/vstui/snippets/*.code-snippets` |
| Pastas confiáveis | `~/.config/vstui/trusted-folders.json` |
| Idioma de exibição | `~/.config/vstui/argv.json` (`"locale": "ko"`) |
| Histórico de comandos | `~/.config/vstui/command-history.json` |
| Configurações do workspace | `.vscode/settings.json`, `.vstui/settings.json` (este prevalece quando os dois existem) |
| Tarefas | `.vscode/tasks.json`, `.vstui/tasks.json` |
| Configurações de inicialização | `.vscode/launch.json`, `.vstui/launch.json` |
| Snippets do workspace | `.vscode/*.code-snippets` |
| Extensões | `~/.vstui/extensions/` |

A pasta do usuário é `$VSTUI_CONFIG_DIR`; se ela não estiver definida, `$XDG_CONFIG_HOME/vstui`; senão, `~/.config/vstui`.

Um exemplo de `settings.json`:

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

As configurações que escolhem um programa para executar (servidores de linguagem, adaptadores de depuração, o shell do terminal, ssh, agentes) ou que alteram uma configuração de segurança só funcionam nas configurações do usuário. Um repositório clonado não pode defini-las.

Variáveis de ambiente:

| Variável | Uso |
| --- | --- |
| `VSTUI_SERVER` | O caminho do binário `vstui-server`. |
| `VSTUI_ICONS` | `nerd`: ícones da Nerd Font de uma célula. `unicode`: símbolos simples. Por padrão, a Barra de Atividades mostra imagens de ícones quando o terminal consegue desenhá-las. |
| `VSTUI_CONFIG_DIR` | A pasta do `settings.json` do usuário (padrão `~/.config/vstui`). |
| `VSTUI_EXTENSIONS_DIR` | A pasta das extensões instaladas (padrão `~/.vstui/extensions`). |

## Capturas de tela

![vstui com o Explorador, um arquivo Rust no editor e a Barra de Status](../images/editor.svg)

A Paleta de Comandos (Ctrl+Shift+P):

![A Paleta de Comandos com os comandos que correspondem a "toggle" e as teclas deles](../images/command-palette.svg)

Pesquisa em vários arquivos (Ctrl+Shift+F):

![A tela de pesquisa com as ocorrências de "counts" em cinco arquivos](../images/search.svg)

Controle do Código-Fonte (Ctrl+Shift+G), com marcas de alteração na margem:

![A tela do Controle do Código-Fonte com um arquivo preparado, duas alterações e uma mensagem de commit](../images/source-control.svg)

O terminal integrado (Ctrl+\`):

![Um terminal abaixo do editor que mostra git log e ls](../images/terminal.svg)

A visualização do Markdown ao lado (Ctrl+K V):

![Um README no editor e sua visualização ao lado, com um bloco de código, uma tabela e uma lista de tarefas](../images/markdown-preview.svg)

Configurações com o tema Light Modern (Ctrl+,):

![A tela de configurações filtrada pelas configurações do editor, com o tema Light Modern](../images/settings-light.svg)

## Desenvolvimento

```sh
bun run dev              # builds the debug server, then opens the repository folder in vstui
bun run dev ~/project    # the same, with another folder
```

As verificações que a CI executa:

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo build -p vstui-server
cargo test --workspace
bun run typecheck
bun test --timeout 30000 packages/ui
```

Os testes da UI iniciam o servidor de depuração, então compile-o antes. `bun run test` executa o build e os dois conjuntos de testes.

Para gerar de novo as capturas de tela em `docs/images` a partir do app real, execute `bun run screenshots`. Ele usa um projeto de exemplo em uma pasta temporária e nunca lê as suas próprias configurações.

Estrutura do projeto:

- `crates/core`: buffer de texto, documentos, desfazer, realce de sintaxe, pesquisa e diff.
- `crates/protocol`: os tipos JSON-RPC do servidor e da UI.
- `crates/server`: o binário `vstui-server` (arquivos, git, configurações, servidores de linguagem, terminais, adaptadores de depuração, tarefas).
- `packages/ui`: a UI de terminal (Bun e [OpenTUI](https://github.com/anomalyco/opentui)).
- `packages/protocol`: os tipos TypeScript gerados a partir de `crates/protocol`.

## Licença

MIT. Os ícones da Barra de Atividades são [Codicons](../../packages/ui/assets/icons/README.md) (CC BY 4.0). Os temas de cores integrados vêm do VS Code ([MIT](../../packages/ui/themes/LICENSE.txt)).
