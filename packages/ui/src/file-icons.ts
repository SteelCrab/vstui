// File and folder icons for the file tree: a Nerd Font glyph and a color for
// each kind of file, so a file's kind shows before its name is read.

/** The colors of VS Code's Seti file icons, for dark and for light themes. */
const TINTS = {
  blue: ["#519aba", "#3f7f9c"],
  yellow: ["#cbcb41", "#8f8f1f"],
  green: ["#8dc149", "#5f8f2a"],
  orange: ["#e37933", "#b85a1c"],
  red: ["#cc3e44", "#b0353a"],
  purple: ["#a074c4", "#7c55a0"],
  pink: ["#f55385", "#c9365f"],
  grey: ["#8a919c", "#6a717c"],
  folder: ["#8fa7c4", "#5a7494"],
} as const

type Tint = keyof typeof TINTS
type Kind = readonly [glyph: string, tint: Tint]

const FILE: Kind = ["\uf016", "grey"]
const FOLDER: Kind = ["\ue5ff", "folder"]
const FOLDER_OPEN: Kind = ["\ue5fe", "folder"]

const TS: Kind = ["\ue628", "blue"]
const JS: Kind = ["\ue74e", "yellow"]
const REACT: Kind = ["\ue7ba", "blue"]
const RUST: Kind = ["\ue7a8", "orange"]
const PYTHON: Kind = ["\ue606", "blue"]
const GO: Kind = ["\ue627", "blue"]
const C: Kind = ["\ue61e", "blue"]
const CPP: Kind = ["\ue61d", "blue"]
const JAVA: Kind = ["\ue738", "red"]
const RUBY: Kind = ["\ue739", "red"]
const PHP: Kind = ["\ue73d", "purple"]
const SWIFT: Kind = ["\ue755", "orange"]
const HTML: Kind = ["\ue736", "orange"]
const CSS: Kind = ["\ue749", "blue"]
const SASS: Kind = ["\ue603", "pink"]
const JSON: Kind = ["\ue60b", "yellow"]
const MARKDOWN: Kind = ["\ue609", "blue"]
const CONFIG: Kind = ["\ue615", "grey"]
const SHELL: Kind = ["\ue795", "green"]
const LOCK: Kind = ["\uf023", "grey"]
const IMAGE: Kind = ["\uf1c5", "purple"]
const PDF: Kind = ["\uf1c1", "red"]
const ARCHIVE: Kind = ["\uf1c6", "yellow"]
const TEXT: Kind = ["\uf15c", "grey"]
const DATABASE: Kind = ["\uf1c0", "pink"]
const GIT: Kind = ["\ue702", "orange"]
const DOCKER: Kind = ["\ue7b0", "blue"]
const NPM: Kind = ["\ue71e", "red"]
const KEY: Kind = ["\uf084", "yellow"]
const LICENSE: Kind = ["\ueb12", "yellow"]
const README: Kind = ["\uf05a", "blue"]

/** Whole file names, lower case, before extensions. */
const NAMES: Record<string, Kind> = {
  ".gitignore": GIT,
  ".gitattributes": GIT,
  ".gitmodules": GIT,
  ".gitkeep": GIT,
  dockerfile: DOCKER,
  ".dockerignore": DOCKER,
  "docker-compose.yml": DOCKER,
  "docker-compose.yaml": DOCKER,
  "package.json": NPM,
  "package-lock.json": LOCK,
  "cargo.toml": RUST,
  "cargo.lock": LOCK,
  "bun.lock": LOCK,
  "bun.lockb": LOCK,
  "yarn.lock": LOCK,
  "pnpm-lock.yaml": LOCK,
  ".env": KEY,
  license: LICENSE,
  "license.md": LICENSE,
  "license.txt": LICENSE,
  licence: LICENSE,
  copying: LICENSE,
  "readme.md": README,
  readme: README,
  makefile: CONFIG,
}

/** Extensions, lower case, without the dot. */
const EXTENSIONS: Record<string, Kind> = {
  ts: TS, mts: TS, cts: TS,
  tsx: REACT, jsx: REACT,
  js: JS, mjs: JS, cjs: JS,
  rs: RUST,
  py: PYTHON,
  go: GO,
  c: C, h: C,
  cc: CPP, cpp: CPP, cxx: CPP, hpp: CPP,
  java: JAVA,
  rb: RUBY,
  php: PHP,
  swift: SWIFT,
  html: HTML, htm: HTML,
  css: CSS,
  scss: SASS, sass: SASS,
  json: JSON, jsonc: JSON,
  md: MARKDOWN, mdx: MARKDOWN,
  toml: CONFIG, yml: CONFIG, yaml: CONFIG, ini: CONFIG, conf: CONFIG, cfg: CONFIG,
  sh: SHELL, bash: SHELL, zsh: SHELL, fish: SHELL, ps1: SHELL,
  lock: LOCK,
  png: IMAGE, jpg: IMAGE, jpeg: IMAGE, gif: IMAGE, webp: IMAGE, ico: IMAGE, bmp: IMAGE, svg: IMAGE,
  pdf: PDF,
  zip: ARCHIVE, tar: ARCHIVE, gz: ARCHIVE, tgz: ARCHIVE, "7z": ARCHIVE, rar: ARCHIVE,
  txt: TEXT, log: TEXT,
  sql: DATABASE, db: DATABASE, sqlite: DATABASE,
  env: KEY,
}

export type FileIcon = { glyph: string; color: string }

/** The icon of a file or folder; `open`: a folder that shows its files.
 * `light`: colors for a light theme. */
export function fileIcon(name: string, isDir: boolean, open: boolean, light: boolean): FileIcon {
  const kind = isDir ? (open ? FOLDER_OPEN : FOLDER) : fileKind(name.toLowerCase())
  return { glyph: kind[0], color: TINTS[kind[1]][light ? 1 : 0] }
}

function fileKind(name: string): Kind {
  const known = NAMES[name]
  if (known) return known
  if (name.startsWith(".env.")) return KEY
  const dot = name.lastIndexOf(".")
  if (dot < 0) return FILE
  return EXTENSIONS[name.slice(dot + 1)] ?? FILE
}
