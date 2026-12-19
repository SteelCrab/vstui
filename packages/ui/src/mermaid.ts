import { diagramPng, type InlinePicture } from "./chat-artwork"
import { width } from "./draw"
import { currentTheme } from "./theme"

// A NUL cannot occur in a file path or survive Markdown parsing.
export const MERMAID = "\0mermaid:"

/** Restrict work before parsing. Parallel groups joined with & can multiply edges. */
export function diagramSource(code: string): boolean {
  if (code.length > 8192 || !/^\s*(?:(?:flowchart|graph)\s+(?:TD|TB|BT|LR|RL)|sequenceDiagram|classDiagram|erDiagram|stateDiagram(?:-v2)?)\s*?(?:\n|;)/i.test(code)) return false
  if (/%%\s*\{|(?:^|[;\n])\s*(?:click|style|linkStyle|classDef)\s|(?:--+>|==+>|->>|-\.->)\s*$/im.test(code)) return false
  const lines = code.split(/[;\n]/)
  return lines.length <= 100 && lines.every(line => line.length <= 400)
    && (code.match(/&/g)?.length ?? 0) <= 12 && (code.match(/--|==|->/g)?.length ?? 0) <= 120
}

// A bare id can contain dashes. Separate the edge token before the library
// reads A-->B as a single node called A--. Preserve quotes and node text.
function diagramText(code: string): string {
  if (!/^\s*(?:graph|flowchart)\b/i.test(code)) return code
  const token = /%%[^\n]*|"[^"\n]*"|\[[^\]\n]*\]|\([^)\n]*\)|\{[^}\n]*\}|\|[^|\n]*\||(;|--+>|---+|-\.+->|--(?=[^;\n>-]+-->))[ \t]*/g
  return code.replace(token, (part, edge) => !edge ? part : edge === ";" ? "\n" : edge === "--" ? " -- " : " " + edge)
}

/** Text-only terminals can show small diagrams without folding their lines. */
export function mermaidRows(code: string, columns: number): string[] | undefined {
  if (columns < 5 || code.length > 1600 || !diagramSource(code) || /[\u200b\u202a-\u202e\u2066-\u2069]/u.test(code)) return
  if ((code.match(/--|==|->|[&;\n]/g)?.length ?? 0) > 40) return
  try {
    const { renderMermaidASCII } = require("beautiful-mermaid") as typeof import("beautiful-mermaid")
    // The layout library counts characters, while Hangul occupies two cells.
    const padded = diagramText(code).replace(/[^\x00-\x7f]/gu, ch => width(ch) === 2 && ch.length === 1 ? ch + "\u200b" : ch)
    const output = renderMermaidASCII(padded, { colorMode: "none", paddingX: 3, paddingY: 2, boxBorderPadding: 0 })
    const rows = output.replaceAll("\u200b", "").trimEnd().split("\n").map(line => line.trimEnd())
    if (rows.length < 2 || rows.length > 60 || rows.some(line => /\p{Cc}/u.test(line) || width(line) > columns)) return
    return rows
  } catch {
    return undefined
  }
}

// The native SVG renderer ignores marker-start and marker-end. Position the
// library's own arrow and relationship shapes explicitly at each endpoint.
function inlineMarkers(svg: string): string {
  const markers = new Map<string, string>()
  const edges = svg.replace(/<marker id="([\w-]+)"[^>]*refX="([\d.]+)" refY="([\d.]+)"[^>]*>([^]*?)<\/marker>/g,
    (_, id, x, y, content) => {
      markers.set(id, '<g transform="translate(-' + x + ' -' + y + ')">' + content + '</g>')
      return ""
    })
  return edges.replace(/<(?:polyline|line)\s[^>]*\/>/g, edge => {
    let shapes = ""
    const line = edge.replace(/ marker-(start|end)="url\(#([\w-]+)\)"/g, (_, side, id) => {
      const coords = /points="([^"]+)"/.exec(edge)?.[1]?.trim().split(/[ ,]+/).map(Number)
        ?? [...edge.matchAll(/\b[xy][12]="([\d.-]+)"/g)].map(v => Number(v[1]))
      if (coords.length < 4 || !coords.every(Number.isFinite) || !markers.has(id)) throw Error("Invalid arrow")
      const start = side === "start"
      const index = start ? 0 : coords.length - 2
      const next = index + (start ? 2 : -2)
      const x = coords[index]!, y = coords[index + 1]!
      const angle = Math.atan2(y - coords[next + 1]!, x - coords[next]!) * 180 / Math.PI
      shapes += '<g transform="translate(' + x + ' ' + y + ') rotate(' + angle + ')">' + markers.get(id) + '</g>'
      return ""
    })
    return line + shapes
  })
}

// Skia does not resolve CSS variables. Use local fonts and explicit colors
// for all shapes, and discard the library's web-font stylesheet entirely.
function staticSvg(svg: string, dark: boolean): string | undefined {
  const view = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg)
  if (!view || !svg.includes("<text ")) return
  const width = Number(view[1]), height = Number(view[2])
  if (!(width > 0 && height > 0 && width < 8192 && height < 8192)) return
  const scale = Math.min(3, 1600 / width, 1200 / height)
  const bg = dark ? "#191d29" : "#fafbff"
  const fg = dark ? "#f1f3ff" : "#20253a"
  const dim = dark ? "#bac5dc" : "#495b76"
  const accent = dark ? "#a6baff" : "#475dbe"
  const surface = dark ? "#2b344f" : "#e9efff"
  const color: Record<string, string> = {
    bg, fg, "_text": fg, "_text-sec": dim, "_text-muted": dim, "_text-faint": dim,
    "_line": dim, "_arrow": accent, "_node-fill": surface, "_node-stroke": accent,
    "_group-fill": bg, "_group-hdr": surface, "_inner-stroke": dim, "_key-badge": surface,
  }
  return inlineMarkers(svg).replace(/<style>[^]*?<\/style>/g, "")
    .replace(/^<svg [^>]+>/, '<svg xmlns="http://www.w3.org/2000/svg" ' + view[0] +
      ' width="' + Math.round(width * scale) + '" height="' + Math.round(height * scale) +
      '" font-family="Arial"><rect width="100%" height="100%" fill="' + bg + '"/>')
    .replace(/ data-[\w-]+="[^"]*"/g, "")
    .replace(/var\(--([\w-]+)\)/g, (_, key: string) => color[key] ?? fg)
}

/** No browser, external process, or network. Invalid diagrams stay as code. */
export async function mermaidPicture(code: string): Promise<InlinePicture | undefined> {
  if (!diagramSource(code)) return
  try {
    const { renderMermaidSVG } = await import("beautiful-mermaid")
    const svg = staticSvg(renderMermaidSVG(diagramText(code), { padding: 18 }), currentTheme().type === "dark")
    if (svg) return await diagramPng(svg)
  } catch {
    return undefined
  }
}
