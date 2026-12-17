// Language names as VS Code shows them, by language id.

import { t } from "./l10n"

const NAMES: Record<string, string> = {
  bat: "Batch",
  c: "C",
  clojure: "Clojure",
  cmake: "CMake",
  cpp: "C++",
  csharp: "C#",
  css: "CSS",
  dart: "Dart",
  diff: "Diff",
  dockerfile: "Dockerfile",
  fsharp: "F#",
  go: "Go",
  groovy: "Groovy",
  html: "HTML",
  ignore: "Ignore",
  ini: "Ini",
  java: "Java",
  javascript: "JavaScript",
  javascriptreact: "JavaScript JSX",
  json: "JSON",
  jsonc: "JSON with Comments",
  julia: "Julia",
  kotlin: "Kotlin",
  latex: "LaTeX",
  less: "Less",
  lua: "Lua",
  makefile: "Makefile",
  markdown: "Markdown",
  "objective-c": "Objective-C",
  "objective-cpp": "Objective-C++",
  perl: "Perl",
  php: "PHP",
  powershell: "PowerShell",
  python: "Python",
  r: "R",
  ruby: "Ruby",
  rust: "Rust",
  scss: "SCSS",
  shellscript: "Shell Script",
  sql: "SQL",
  swift: "Swift",
  toml: "TOML",
  typescript: "TypeScript",
  typescriptreact: "TypeScript JSX",
  vb: "Visual Basic",
  xml: "XML",
  yaml: "YAML",
}

/** The language ids vstui has names for, by id. */
export function knownLanguages(): string[] {
  return Object.keys(NAMES).sort()
}

/** The name of a language id; an id vstui does not know shows as it is.
 * Names are proper names, as in VS Code; only "Plain Text" is translated. */
export function languageName(id: string | undefined): string {
  if (!id) return t("Plain Text")
  return NAMES[id] ?? id
}
