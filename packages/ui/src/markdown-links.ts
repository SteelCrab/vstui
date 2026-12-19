// Links and images of a Markdown document: VS Code's heading slugs, and
// where a link goes. A document is untrusted: only web and mail links
// leave vstui (after a question), only files open, and every other scheme
// (`command:`, `javascript:` and the like) is refused.

import { dirname, extname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { t } from "./l10n"
import { printable } from "./markdown-html"

/** Punctuation VS Code's GitHub slugifier removes. */
// allow-any-unicode-next-line
const PUNCTUATION = /[\]\[!/'"#$%&()*+,./:;<=>?@\\^{|}~`。，、；：？！…—·ˉ¨‘’“”々～‖∶＂＇｀｜〃〔〕〈〉《》「」『』．〖〗【】（）［］｛｝]/g

/** A heading's slug, as VS Code's Markdown preview makes it (GitHub's rules). */
export function slugify(heading: string): string {
  const slug = heading
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(PUNCTUATION, "")
    .replace(/^-+/, "")
    .replace(/-+$/, "")
  try {
    return encodeURI(slug)
  } catch {
    // A lone surrogate cannot be encoded.
    return slug
  }
}

/** The slugs of a document's headings in order: a repeated one gets
 * `-1`, `-2`, as in VS Code. */
export class Slugs {
  private readonly seen = new Map<string, number>()

  next(heading: string): string {
    const slug = slugify(heading)
    const count = this.seen.get(slug)
    if (count === undefined) {
      this.seen.set(slug, 0)
      return slug
    }
    this.seen.set(slug, count + 1)
    return slugify(`${slug}-${count + 1}`)
  }
}

/** Whether a link's `#fragment` names the heading with `slug`. */
export function slugMatches(slug: string, fragment: string): boolean {
  if (slug === fragment.toLowerCase()) return true
  try {
    return slug === slugify(decodeURIComponent(fragment))
  } catch {
    return false
  }
}

const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown", ".mdown", ".mkd", ".mkdn", ".mdwn", ".mdtxt", ".mdtext", ".markdn"])

/** Whether a file is Markdown by its extension. */
export function isMarkdownPath(path: string): boolean {
  return MARKDOWN_EXTENSIONS.has(extname(path).toLowerCase())
}

/** Where a link of the preview goes. */
export type LinkTarget =
  /** A heading of the same document. */
  | { kind: "anchor"; fragment: string }
  /** Another Markdown file, and maybe a heading of it. */
  | { kind: "markdown"; path: string; fragment: string | null }
  /** Another file, and maybe a line of it (`#L12`). */
  | { kind: "file"; path: string; fragment: string | null }
  /** A web or mail link: vstui asks before the system opens it. */
  | { kind: "external"; url: string }
  | { kind: "refused"; reason: string }

const SCHEME = /^([a-z][a-z0-9+.-]*):/i

/** A path of a link: `/x` is in the workspace folder, as in VS Code;
 * anything else is next to the document. Percent escapes are decoded; the
 * control characters they give are dropped, as they would reach the
 * terminal in messages. */
function localPath(written: string, document: string, root: string): string | null {
  let path = written
  try {
    path = printable(decodeURIComponent(written))
  } catch {
    // A stray `%` stays as it is.
  }
  if (!path.trim()) return null
  return path.startsWith("/") ? join(root, path) : resolve(dirname(document), path)
}

/** Where `href`, a link of the document at `document`, goes. */
export function resolveLink(href: string, document: string, root: string): LinkTarget {
  const link = printable(href).trim()
  if (!link) return { kind: "refused", reason: t("The link is empty.") }
  if (link.startsWith("#")) return { kind: "anchor", fragment: link.slice(1) }
  const scheme = SCHEME.exec(link)?.[1]?.toLowerCase()
  if (scheme === "http" || scheme === "https" || scheme === "mailto") return { kind: "external", url: link }
  let path: string | null
  let fragment: string | null = null
  if (scheme === "file") {
    const hash = link.indexOf("#")
    if (hash >= 0) fragment = link.slice(hash + 1)
    try {
      path = printable(fileURLToPath(hash >= 0 ? link.slice(0, hash) : link))
    } catch {
      return { kind: "refused", reason: t("{0} is not a file link.", link) }
    }
  } else if (scheme) {
    return { kind: "refused", reason: t("vstui does not open {0}: links from a Markdown preview.", scheme) }
  } else {
    const hash = link.indexOf("#")
    if (hash >= 0) fragment = link.slice(hash + 1)
    const before = hash >= 0 ? link.slice(0, hash) : link
    const query = before.indexOf("?")
    path = localPath(query >= 0 ? before.slice(0, query) : before, document, root)
  }
  if (!path) return { kind: "refused", reason: t("The link has no path.") }
  return isMarkdownPath(path) ? { kind: "markdown", path, fragment: fragment || null } : { kind: "file", path, fragment: fragment || null }
}

/** The line of a fragment such as `L12` or `L12,5` (1-based, as VS Code
 * writes them), as a 0-based line and char. */
export function lineFragment(fragment: string): { line: number; col: number } | null {
  const m = /^L(\d+)(?:,(\d+))?$/i.exec(fragment)
  if (!m) return null
  const line = Number(m[1])
  if (line < 1) return null
  return { line: line - 1, col: Math.max(0, Number(m[2] ?? 1) - 1) }
}

/** The file of an image of the document; null for a remote image (never
 * fetched) or one that names no file. */
export function imagePath(src: string, document: string, root: string): string | null {
  const written = printable(src).trim()
  if (!written || written.startsWith("//")) return null
  const scheme = SCHEME.exec(written)?.[1]?.toLowerCase()
  if (scheme === "file") {
    try {
      return printable(fileURLToPath(written))
    } catch {
      return null
    }
  }
  if (scheme) return null
  const query = written.search(/[?#]/)
  return localPath(query >= 0 ? written.slice(0, query) : written, document, root)
}
