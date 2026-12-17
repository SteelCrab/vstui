// JSON with comments, as VS Code's settings, theme and argv.json files.

/** JSON with comments and trailing commas, as VS Code's theme files.
 * Text inside strings is kept as it is; a byte order mark at the start is
 * read past, as VS Code does. */
export function parseJsonc(text: string): unknown {
  // Tokens: strings as they are, comments dropped, other chars one by one.
  const tokens: string[] = []
  for (let i = text.startsWith("\uFEFF") ? 1 : 0; i < text.length; i++) {
    const c = text[i]!
    if (c === '"') {
      let j = i + 1
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1
      tokens.push(text.slice(i, j + 1))
      i = j
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++
      tokens.push("\n")
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2)
      i = end < 0 ? text.length : end + 1
      tokens.push(" ")
    } else tokens.push(c)
  }
  // A comma before a closing bracket, with only white space between, goes.
  const kept = tokens.filter((t, i) => {
    if (t !== ",") return true
    let j = i + 1
    while (j < tokens.length && /^\s$/.test(tokens[j]!)) j++
    return tokens[j] !== "}" && tokens[j] !== "]"
  })
  return JSON.parse(kept.join(""))
}
