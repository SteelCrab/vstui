// VS Code language ids of files, for `TextDocument.languageId` and
// `onLanguage` activation.

import { basename, extname } from "node:path"
import type { LanguageContribution } from "./manifest"

/** Built-in languages by file extension (VS Code's ids). */
const BY_EXTENSION: Record<string, string> = {
  ".bash": "shellscript",
  ".bat": "bat",
  ".c": "c",
  ".cc": "cpp",
  ".cjs": "javascript",
  ".cpp": "cpp",
  ".cs": "csharp",
  ".css": "css",
  ".cts": "typescript",
  ".dart": "dart",
  ".go": "go",
  ".h": "c",
  ".hpp": "cpp",
  ".html": "html",
  ".ini": "ini",
  ".java": "java",
  ".js": "javascript",
  ".json": "json",
  ".jsonc": "jsonc",
  ".jsx": "javascriptreact",
  ".kt": "kotlin",
  ".less": "less",
  ".lua": "lua",
  ".md": "markdown",
  ".mjs": "javascript",
  ".mts": "typescript",
  ".php": "php",
  ".pl": "perl",
  ".ps1": "powershell",
  ".py": "python",
  ".r": "r",
  ".rb": "ruby",
  ".rs": "rust",
  ".scss": "scss",
  ".sh": "shellscript",
  ".sql": "sql",
  ".swift": "swift",
  ".toml": "toml",
  ".ts": "typescript",
  ".tsx": "typescriptreact",
  ".txt": "plaintext",
  ".xml": "xml",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".zsh": "shellscript",
}

const BY_NAME: Record<string, string> = {
  Dockerfile: "dockerfile",
  Makefile: "makefile",
  "CMakeLists.txt": "cmake",
  ".gitignore": "ignore",
}

/** The server's language names that differ from VS Code's ids. */
const SERVER_NAMES: Record<string, string> = { tsx: "typescriptreact" }

/** The language id of a file: what extensions contribute, then the
 * built-in table, then the server's language, else `plaintext`. */
export function languageIdOf(path: string, serverLanguage: string | null, contributed: LanguageContribution[]): string {
  const name = basename(path)
  const ext = extname(path).toLowerCase()
  const own = contributed.find((l) => l.filenames.includes(name) || l.extensions.some((e) => e.toLowerCase() === ext))
  if (own) return own.id
  return BY_NAME[name] ?? BY_EXTENSION[ext] ?? (serverLanguage ? (SERVER_NAMES[serverLanguage] ?? serverLanguage) : "plaintext")
}

/** Every language id vstui knows: built-in ones and contributed ones. */
export function knownLanguages(contributed: LanguageContribution[]): string[] {
  return [...new Set([...Object.values(BY_EXTENSION), ...Object.values(BY_NAME), ...contributed.map((l) => l.id)])].sort()
}
