# Activity bar icons

These PNGs are [Codicons](https://github.com/microsoft/vscode-codicons) by
Microsoft, from `@vscode/codicons` 0.0.46-24, used under the
[Creative Commons Attribution 4.0 International](LICENSE) license.

Changes: each SVG was filled white and rasterized to a 96×96 PNG. The UI
recolors them at run time, on the activity bar's background.

| File | Codicon |
| --- | --- |
| `explorer.png` | `files` |
| `search.png` | `search` |
| `scm.png` | `source-control` |
| `debug.png` | `debug-alt` |
| `agents.png` | `hubot` |
| `remote.png` | `remote-explorer` |
| `extensions.png` | `extensions` |
| `settings.png` | `settings-gear` |

To make them again, with the package unpacked in `package/`:

```sh
for pair in explorer:files search:search scm:source-control debug:debug-alt agents:hubot \
    remote:remote-explorer extensions:extensions settings:settings-gear; do
  sed 's/fill="currentColor"/fill="#ffffff"/' "package/src/icons/${pair#*:}.svg" |
    rsvg-convert -w 96 -h 96 -o "${pair%%:*}.png"
done
```
