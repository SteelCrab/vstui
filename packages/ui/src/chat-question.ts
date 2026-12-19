import type { AgentEntry } from "./agents-view"

/** Only the visible answer may be returned to the CLI. Keep the prefix to
 * identify the choice and to prevent a label starting with "/" becoming a command. */
export type ChatQuestion = { question: string; options: string[] }

function validLine(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length <= limit && !!value.trim() &&
    !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(value)
}

function choices(question: unknown, options: unknown, letters = false): ChatQuestion | undefined {
  if (!validLine(question, 512) || !Array.isArray(options) || options.length < 2 || options.length > 8) return
  const labels: string[] = []
  for (const option of options) {
    if (!validLine(option, 256)) return
    const label = option.trim().replace(/^\*\*(.+)\*\*$/, "$1")
    if (!label.trim() || labels.includes(label)) return
    labels.push(label)
  }
  return {
    question: question.trim(),
    options: labels.map((label, i) => (letters ? String.fromCharCode(65 + i) : i + 1) + ". " + label),
  }
}

function structured(raw: string): ChatQuestion | undefined {
  if (raw.length > 8192) return
  try {
    const value = JSON.parse(raw)
    return choices(value?.question, value?.options)
  } catch {
    return
  }
}

function display(question: ChatQuestion): string {
  return [question.question, ...question.options].join("\n")
}

/** Only inspect the last entry of a successful turn. Show structured
 * questions as normal text, and leave malformed or example blocks alone. */
export function finishQuestion(entries: AgentEntry[]): ChatQuestion | undefined {
  const entry = entries.at(-1)
  if (entry?.kind === "tool" && entry.name === "AskUserQuestion") {
    const question = structured(entry.detail)
    if (question) entries.push({ kind: "agent", text: display(question) })
    return question
  }
  if (entry?.kind !== "agent" || entry.summary) return
  const text = entry.text.trimEnd()
  if (!text) return
  let fence = ""
  let block = -1
  for (const match of text.matchAll(/^ {0,3}(\x60{3,}|~{3,})([^\n]*)$/gm)) {
    if (!fence) {
      fence = match[1]!
      if (match[2]!.trim() === "vstui-question") block = match.index
    } else if (match[1]!.startsWith(fence) && !match[2]!.trim()) {
      if (block !== -1 && match.index + match[0].length === text.length) {
        const question = structured(text.slice(text.indexOf("\n", block) + 1, match.index))
        if (question) entry.text = text.slice(0, block) + display(question)
        return question
      }
      fence = ""
      block = -1
    }
  }
  if (fence || !/[?\uff1f]/u.test(text.slice(-4096))) return
  const lines = text.slice(-4096).split("\n").filter(line => line.trim())
  const options: string[] = []
  const markers: string[] = []
  while (lines.length && options.length <= 8) {
    const m = /^ {0,3}(?:\*\*)?\(?([1-9A-Ha-h])[.)](?:\*\*)?\s+(.+)$/.exec(lines.at(-1)!)
    if (!m) break
    lines.pop()
    markers.unshift(m[1]!.toUpperCase())
    options.unshift(m[2]!)
  }
  const question = lines.at(-1)?.replace(/^ {0,3}#{1,6} +/, "").trim().replace(/^\*\*(.+)\*\*$/, "$1")
  if (!question || !/[?\uff1f]$/u.test(question) || /^([>]|[-*+] |[0-9]+[.)] )/.test(question)) return
  const letters = markers[0] === "A"
  if (markers.some((mark, i) => mark !== (letters ? String.fromCharCode(65 + i) : String(i + 1)))) return
  return choices(question, options, letters)
}
