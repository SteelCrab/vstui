# vstui

Un editor de código para el terminal que funciona como VS Code: los mismos comandos, teclas, archivos de configuración y temas.

[English](../../README.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · **Español** · [Italiano](README.it.md) · [Português (Brasil)](README.pt-BR.md) · [Русский](README.ru.md) · [Türkçe](README.tr.md) · [Polski](README.pl.md) · [Čeština](README.cs.md) · [Magyar](README.hu.md)

![vstui · Chat · Git](../images/workspace.svg)

## Características

- **Interfaz**: Explorador, pestañas del editor, Go to File (Ctrl+P), la paleta de comandos (Ctrl+Shift+P, F1) y una barra de estado. El ratón también funciona.
- **Edición**: varios cursores, deshacer y rehacer, buscar y reemplazar en un archivo (mayúsculas y minúsculas, palabra completa, expresiones regulares), buscar y reemplazar en varios archivos.
- **Plegado, esquema y rutas de navegación**: plegar bloques de código (rangos del servidor de lenguaje o, si no, por sangría y marcadores `#region`), los símbolos del archivo en la sección Esquema del Explorador y la barra de rutas de navegación encima del editor.
- **Resaltado de sintaxis** con tree-sitter para Rust, TypeScript, JavaScript y JSON.
- **Funciones de lenguaje** de servidores de lenguaje (LSP): información al pasar el ratón, autocompletado, ir a la definición, referencias, cambio de nombre, formato, símbolos y problemas. vstui inicia rust-analyzer, typescript-language-server, pyright, gopls, clangd y vscode-json-language-server cuando están en su PATH. Puede añadir otros.
- **Control de código fuente** con git: cambios, preparar, quitar de preparación, descartar, commit, la rama en la barra de estado y marcas de cambio en el margen del editor.
- **Terminal integrado** en el panel, con varios terminales.
- **Ejecutar y depurar** con adaptadores de depuración (DAP) y `launch.json`: puntos de interrupción, ejecución paso a paso, pila de llamadas, variables, inspección y la consola de depuración. Valores predeterminados: lldb-dap, debugpy y dlv.
- **Tareas** de `tasks.json` (Run Task, Run Build Task) con buscadores de coincidencias de problemas como `$tsc` y `$rustc`.
- **Fragmentos de código** en el formato de VS Code, para el usuario y para el área de trabajo.
- **Configuración** en una vista de configuración y en `settings.json`, para el usuario y para el área de trabajo (también `.vscode/settings.json`).
- **Métodos abreviados de teclado** en `keybindings.json` con cláusulas `when`, y un editor de métodos abreviados de teclado.
- **Temas de color**: Dark Modern, Light Modern, Dark+, Light+, Dark (Visual Studio), Light (Visual Studio), Dark High Contrast y temas de extensiones.
- **Extensiones** de Open VSX o de un archivo VSIX. vstui ejecuta extensiones de VS Code con un subconjunto de la API `vscode` (comandos, configuración, elementos de la barra de estado, canales de salida y proveedores de lenguaje). Los webviews, las vistas de árbol y los editores personalizados no son compatibles.
- **Remote-SSH**: abra una carpeta en otra máquina. vstui instala allí su servidor.
- **Confianza del área de trabajo**: nada de una carpeta se ejecuta antes de que confíe en ella. Los servidores de lenguaje esperan, y las tareas y las sesiones de depuración piden confirmación primero.
- **Vista Agents**: converse con un agente de programación que se ejecuta como un programa de línea de comandos (configuración `agents.provider`).
- **Vista previa de Markdown** (Ctrl+Shift+V, Ctrl+K V), con la configuración `markdown.*`.
- **Idiomas de visualización**: la interfaz en los 14 idiomas de los paquetes de idioma de VS Code, además del inglés (Configure Display Language, `--locale`).

## Requisitos

- macOS o Linux.
- [Bun](https://bun.sh) (la CI prueba con Bun 1.4.5).
- [Rust](https://www.rust-lang.org/tools/install), toolchain estable (los crates usan la edición 2024).
- git, para el Control de código fuente.
- ssh, para Remote-SSH.
- Un terminal con color verdadero (true color). Recomendado:
  - El **protocolo de teclado de Kitty** (Ghostty, Kitty, WezTerm, foot, …). Teclas como Ctrl+Shift+P, Ctrl+, y Ctrl+\` lo necesitan. Sin él, pulse F1: la paleta de comandos ejecuta cualquier comando.
  - **Gráficos de Kitty o Sixel**, para los iconos de la barra de actividades y las imágenes de la vista previa de Markdown. Otros terminales muestran iconos de una celda.
  - Una **Nerd Font**, para los iconos de la barra de estado. Sin ella, defina `VSTUI_ICONS=unicode`.
- Opcional: servidores de lenguaje y adaptadores de depuración en su PATH.

## Instalación

Compilar desde el código fuente:

```sh
git clone https://github.com/SteelCrab/vstui.git
cd vstui
bun install
cargo build --release -p vstui-server
```

Para tener un comando `vstui`, enlace el paquete de la interfaz:

```sh
cd packages/ui
bun link
```

Esto coloca `vstui` en la carpeta bin global de Bun (`~/.bun/bin` de forma predeterminada; `bun pm bin -g` la muestra). Esa carpeta debe estar en su PATH. Para quitar el comando, ejecute `bun unlink` en `packages/ui`.

## Ejecución

```sh
vstui                    # the current folder
vstui ~/projects/app     # a folder
vstui src/main.rs        # a file and its folder
vstui --locale ja        # the UI in Japanese for this run
vstui --diff old.rs new.rs
vstui --help
```

Sin `bun link`, ejecute el archivo de entrada desde la carpeta del repositorio:

```sh
bun packages/ui/src/main.ts [folder | file]
```

Un archivo que aún no existe se crea cuando lo guarda.

La interfaz inicia el servidor `vstui-server`. Lo busca en este orden: `$VSTUI_SERVER`, `target/debug/vstui-server`, `target/release/vstui-server` (en el repositorio). Cuando existen las dos compilaciones, se usa la de depuración.

### Una carpeta en otra máquina (Remote-SSH)

```sh
vstui --remote ssh-remote+devbox ~/projects/app
vstui --remote ssh-remote+dev@192.0.2.10 /srv/app
vstui --folder-uri vscode-remote://ssh-remote+devbox/home/dev/app
```

- El host es lo que acepta `ssh`: `user@host` o un `Host` de su configuración de SSH.
- ssh debe iniciar sesión sin pedir contraseña (con una clave o un agente SSH).
- Sin una carpeta remota, se abre la carpeta personal remota.
- vstui copia su `vstui-server` en `~/.vstui/bin/vstui-server` en el host cuando falta o tiene otra versión. Esto funciona cuando el host tiene el mismo sistema operativo y el mismo tipo de CPU que su máquina. De lo contrario, coloque una compilación adecuada en esa ruta (configuración `remote.SSH.serverPath`).
- En la aplicación, use **Remote-SSH: Connect to Host...** en la paleta de comandos, o haga clic en el icono remoto a la izquierda de la barra de estado.

## Uso

vstui usa los nombres de comando de VS Code y sus teclas predeterminadas para Linux y Windows, con Ctrl. Si su terminal envía la tecla Cmd (protocolo de teclado de Kitty), Cmd funciona en lugar de Ctrl. Todos los comandos están en la paleta de comandos: pulse F1 o Ctrl+Shift+P y escriba parte del nombre. La paleta de comandos muestra primero los comandos usados recientemente y solo los que se pueden usar ahora (las cláusulas `when` de VS Code). Clear Command History vacía la lista.

| Tarea | Teclas | Comando en la paleta |
| --- | --- | --- |
| Chat | Ctrl+L | Agents: Workspace |
| Agentes | Ctrl+U | Agents: Provider |
| Nuevo chat | Ctrl+N | Agents: New Chat |
| Chats | Ctrl+R | Agents: Chats |
| Cambios | Ctrl+G | Git: Changes |
| Abrir un archivo por su nombre | Ctrl+P | Go to File |
| Ejecutar cualquier comando | Ctrl+Shift+P, F1 | Show All Commands |
| Guardar | Ctrl+S | File: Save |
| Cerrar el editor | Ctrl+W | View: Close Editor |
| Editor siguiente o anterior | Ctrl+PageDown, Ctrl+PageUp | View: Next Editor, View: Previous Editor |
| Buscar, reemplazar en el archivo | Ctrl+F, Ctrl+H | Find, Replace |
| Buscar en todos los archivos | Ctrl+Shift+F | Search: Find in Files |
| Explorador | Ctrl+Shift+E | View: Show Explorer |
| Control de código fuente | Ctrl+Shift+G | View: Show Source Control |
| Mostrar u ocultar la barra lateral | Ctrl+B | View: Toggle Sidebar |
| Cambiar entre la barra lateral y el editor | Ctrl+E | View: Focus into Primary Side Bar |
| Terminal | Ctrl+\` | View: Toggle Terminal |
| Nuevo terminal | Ctrl+Shift+\` | Terminal: Create New Terminal |
| Problemas | Ctrl+Shift+M | View: Toggle Problems |
| Ir a la definición, referencias | F12, Shift+F12 | Go to Definition, Go to References |
| Cambiar el nombre de un símbolo | F2 | Rename Symbol |
| Mostrar sugerencias de autocompletado | Ctrl+Space | Trigger Suggest |
| Dar formato al archivo | Shift+Alt+F | Format Document |
| Corrección rápida | Ctrl+. | Quick Fix... |
| Corrección automática | Shift+Alt+. | Auto Fix... |
| Refactorizar | Ctrl+Shift+R | Refactor... |
| Acción de código fuente |  | Source Action... |
| Organizar importaciones | Shift+Alt+O | Organize Imports |
| Corregir todo |  | Fix All |
| Desencadenar sugerencias de parámetros | Ctrl+Shift+Space | Trigger Parameter Hints |
| Ir al siguiente símbolo resaltado | F7 | Go to Next Symbol Highlight |
| Ir al símbolo resaltado anterior | Shift+F7 | Go to Previous Symbol Highlight |
| Ir al símbolo en el área de trabajo | Ctrl+T | Go to Symbol in Workspace... |
| Expandir selección | Shift+Alt+Right | Expand Selection |
| Reducir selección | Shift+Alt+Left | Shrink Selection |
| Dar formato a la selección | Ctrl+K Ctrl+F | Format Selection |
| Comparar archivo activo con... |  | File: Compare Active File With... |
| Comparar archivo activo con el guardado | Ctrl+K D | File: Compare Active File with Saved |
| Seleccionar para comparar |  | File: Select for Compare |
| Comparar con el seleccionado |  | File: Compare with Selected |
| Ir al cambio siguiente | N | Go to Next Change |
| Ir al cambio anterior | P | Go to Previous Change |
| Alternar vista en línea | Tab | Diff Editor: Toggle Inline View |
| Abrir archivo | Enter | Git: Open File |
| Añadir un cursor encima o debajo | Ctrl+Alt+Up, Ctrl+Alt+Down | Edit: Add Cursor Above, Edit: Add Cursor Below |
| Plegar, desplegar un bloque | Ctrl+Shift+[, Ctrl+Shift+] | Fold, Unfold |
| Plegar todo, desplegar todo | Ctrl+K Ctrl+0, Ctrl+K Ctrl+J | Fold All, Unfold All |
| Ir a un archivo o símbolo en las rutas de navegación | Ctrl+Shift+. | Focus and Select Breadcrumbs |
| Iniciar la depuración, continuar | F5 | Debug: Start Debugging, Debug: Continue |
| Activar o desactivar un punto de interrupción | F9 | Debug: Toggle Breakpoint |
| Paso por encima, paso a paso por instrucciones, paso a paso para salir | F10, F11, Shift+F11 | Debug: Step Over, Debug: Step Into, Debug: Step Out |
| Detener la depuración | Shift+F5 | Debug: Stop |
| Ejecutar la tarea de compilación, cualquier tarea | Ctrl+Shift+B | Tasks: Run Build Task, Tasks: Run Task |
| Configuración | Ctrl+, | Preferences: Open Settings |
| Métodos abreviados de teclado | Ctrl+K Ctrl+S | Preferences: Open Keyboard Shortcuts |
| Tema de color | Ctrl+K Ctrl+T | Preferences: Color Theme |
| Vista previa de Markdown, vista previa al lado | Ctrl+Shift+V, Ctrl+K V | Markdown: Open Preview, Markdown: Open Preview to the Side |
| Cambiar el idioma de visualización | | Configure Display Language |
| Extensiones | Ctrl+Shift+X | View: Show Extensions |
| Agents | Ctrl+Alt+I | Agents: Open Chat |
| Salir | Ctrl+Q | Quit |

En Go to File, escriba `>` para los comandos y `@` para los símbolos del archivo.

En Go to File, escribe `#` para buscar símbolos en toda el área de trabajo. Pulsa la bombilla junto a la línea para abrir las correcciones rápidas. Los cambios de texto en otros archivos aparecen en pestañas sin guardar. La creación, el cambio de nombre y la eliminación de archivos son inmediatos.

En Control de código fuente, Cambios compara el índice con el árbol de trabajo, incluidos los cambios sin guardar. Cambios preparados compara HEAD con el índice. La comparación es de solo lectura. Pulse Enter para editar la línea seleccionada. Cada lado admite hasta 2 MiB y 100 000 líneas de texto UTF-8. `∅` indica que falta el salto de línea final.

## Configuración

vstui lee los formatos de archivo de VS Code (JSON con comentarios).

| Archivo | Dónde |
| --- | --- |
| Configuración del usuario | `~/.config/vstui/settings.json` |
| Métodos abreviados de teclado | `~/.config/vstui/keybindings.json` |
| Fragmentos de código del usuario | `~/.config/vstui/snippets/<language>.json`, `~/.config/vstui/snippets/*.code-snippets` |
| Carpetas de confianza | `~/.config/vstui/trusted-folders.json` |
| Idioma de visualización | `~/.config/vstui/argv.json` (`"locale": "ko"`) |
| Historial de comandos | `~/.config/vstui/command-history.json` |
| Configuración del área de trabajo | `.vscode/settings.json`, `.vstui/settings.json` (este último prevalece cuando existen ambos) |
| Tareas | `.vscode/tasks.json`, `.vstui/tasks.json` |
| Configuraciones de inicio | `.vscode/launch.json`, `.vstui/launch.json` |
| Fragmentos de código del área de trabajo | `.vscode/*.code-snippets` |
| Extensiones | `~/.vstui/extensions/` |

La carpeta del usuario es `$VSTUI_CONFIG_DIR`; si no está definida, `$XDG_CONFIG_HOME/vstui`; y si tampoco, `~/.config/vstui`.

Un ejemplo de `settings.json`:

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

La configuración que elige un programa para ejecutar (servidores de lenguaje, adaptadores de depuración, el shell del terminal, ssh, agentes) o que cambia un ajuste de seguridad solo funciona en la configuración del usuario. Un repositorio clonado no puede establecerla.

Variables de entorno:

| Variable | Uso |
| --- | --- |
| `VSTUI_SERVER` | La ruta del binario `vstui-server`. |
| `VSTUI_ICONS` | `nerd`: iconos de Nerd Font de una celda. `unicode`: símbolos sencillos. De forma predeterminada, la barra de actividades muestra imágenes de iconos cuando el terminal puede dibujarlas. |
| `VSTUI_CONFIG_DIR` | La carpeta del `settings.json` del usuario (valor predeterminado `~/.config/vstui`). |
| `VSTUI_EXTENSIONS_DIR` | La carpeta de las extensiones instaladas (valor predeterminado `~/.vstui/extensions`). |

## Capturas de pantalla

![vstui con el Explorador, un archivo Rust en el editor y la barra de estado](../images/editor.svg)

La paleta de comandos (Ctrl+Shift+P):

![La paleta de comandos con los comandos que coinciden con "toggle" y sus teclas](../images/command-palette.svg)

Búsqueda en varios archivos (Ctrl+Shift+F):

![La vista de búsqueda con las coincidencias de "counts" en cinco archivos](../images/search.svg)

Control de código fuente (Ctrl+Shift+G), con marcas de cambio en el margen:

![La vista de Control de código fuente con un archivo preparado, dos cambios y un mensaje de commit](../images/source-control.svg)

El terminal integrado (Ctrl+\`):

![Un terminal debajo del editor que muestra git log y ls](../images/terminal.svg)

La vista previa de Markdown al lado (Ctrl+K V):

![Un README en el editor y su vista previa al lado, con un bloque de código, una tabla y una lista de tareas](../images/markdown-preview.svg)

Configuración con el tema Light Modern (Ctrl+,):

![La vista de configuración filtrada por la configuración del editor, con el tema Light Modern](../images/settings-light.svg)

## Desarrollo

```sh
bun run dev              # builds the debug server, then opens the repository folder in vstui
bun run dev ~/project    # the same, with another folder
```

Las comprobaciones que ejecuta la CI:

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo build -p vstui-server
cargo test --workspace
bun run typecheck
bun test --timeout 30000 packages/ui
```

Las pruebas de la interfaz inician el servidor de depuración, así que compílelo antes. `bun run test` ejecuta la compilación y los dos conjuntos de pruebas.

Para volver a crear las capturas de pantalla de `docs/images` a partir de la aplicación real, ejecute `bun run screenshots`. El script usa un proyecto de ejemplo en una carpeta temporal y nunca lee su propia configuración.

Estructura del proyecto:

- `crates/core`: búfer de texto, documentos, deshacer, resaltado de sintaxis, búsqueda y diff.
- `crates/protocol`: los tipos JSON-RPC del servidor y de la interfaz.
- `crates/server`: el binario `vstui-server` (archivos, git, configuración, servidores de lenguaje, terminales, adaptadores de depuración, tareas).
- `packages/ui`: la interfaz de terminal (Bun y [OpenTUI](https://github.com/anomalyco/opentui)).
- `packages/protocol`: los tipos de TypeScript generados a partir de `crates/protocol`.

## Licencia

MIT. Los iconos de la barra de actividades son [Codicons](../../packages/ui/assets/icons/README.md) (CC BY 4.0). Los temas de color integrados proceden de VS Code ([MIT](../../packages/ui/themes/LICENSE.txt)).
