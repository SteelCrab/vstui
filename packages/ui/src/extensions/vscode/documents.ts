// TextDocument and TextEditor for extensions, over the host's copy of a
// server buffer. Positions count UTF-16 code units, as JavaScript strings do.

import type { TextChange, TextSelection } from "@vstui/protocol"
import type { DocumentData } from "../protocol"
import { EndOfLine, Position, Range, Selection, SnippetString, snippetText, TextEdit } from "./types"

/** What documents and editors ask of the host. */
export interface DocumentOwner {
  saveDocument(doc: HostDocument): Promise<boolean>
  editDocument(doc: HostDocument, edits: TextChange[]): Promise<boolean>
  selectInEditor(doc: HostDocument, selections: TextSelection[]): void
  revealInEditor(doc: HostDocument, line: number): void
  editorOptions(): { tabSize: number; insertSpaces: boolean }
}

/** VS Code's default word pattern. */
const WORD = /(-?\d*\.\d\w*)|([^`~!@#$%^&*()\-=+[{\]}\\|;:'",.<>/?\s]+)/g

export class TextLine {
  constructor(
    readonly lineNumber: number,
    readonly text: string,
    readonly hasBreak: boolean,
  ) {}
  get range(): Range {
    return new Range(this.lineNumber, 0, this.lineNumber, this.text.length)
  }
  get rangeIncludingLineBreak(): Range {
    return this.hasBreak ? new Range(this.lineNumber, 0, this.lineNumber + 1, 0) : this.range
  }
  get firstNonWhitespaceCharacterIndex(): number {
    const m = /\S/.exec(this.text)
    return m ? m.index : this.text.length
  }
  get isEmptyOrWhitespace(): boolean {
    return this.firstNonWhitespaceCharacterIndex === this.text.length
  }
}

export class HostDocument {
  text = ""
  version = 0
  isDirty = false
  isClosed = false
  eol: EndOfLine = EndOfLine.LF
  private starts: number[] = [0]

  constructor(
    private readonly owner: DocumentOwner,
    readonly uri: import("./types").Uri,
    public languageId: string,
    readonly isUntitled: boolean,
  ) {}

  get fileName(): string {
    return this.isUntitled ? this.uri.path : this.uri.fsPath
  }

  /** Takes what the UI sent. Returns whether the text changed. */
  apply(data: DocumentData): boolean {
    this.version = data.version
    this.isDirty = data.dirty
    this.eol = data.eol === "\r\n" ? EndOfLine.CRLF : EndOfLine.LF
    if (data.text === undefined || data.text === this.text) return false
    this.text = data.text
    this.starts = [0]
    for (let i = 0; i < this.text.length; i++) if (this.text.charCodeAt(i) === 10) this.starts.push(i + 1)
    return true
  }

  get lineCount(): number {
    return this.starts.length
  }

  lineAt(lineOrPosition: number | Position): TextLine {
    const line = typeof lineOrPosition === "number" ? lineOrPosition : lineOrPosition.line
    if (line < 0 || line >= this.lineCount) throw new Error("Illegal value for `line`")
    const start = this.starts[line]!
    const next = this.starts[line + 1]
    return new TextLine(line, this.text.slice(start, next === undefined ? undefined : next - 1), next !== undefined)
  }

  offsetAt(position: Position): number {
    const p = this.validatePosition(position)
    return this.starts[p.line]! + p.character
  }

  positionAt(offset: number): Position {
    const at = Math.max(0, Math.min(Math.floor(offset), this.text.length))
    let low = 0
    let high = this.starts.length - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (this.starts[mid]! <= at) low = mid
      else high = mid - 1
    }
    return new Position(low, at - this.starts[low]!)
  }

  getText(range?: Range): string {
    if (!range) return this.text
    const r = this.validateRange(range)
    return this.text.slice(this.offsetAt(r.start), this.offsetAt(r.end))
  }

  validatePosition(position: Position): Position {
    const line = Math.max(0, Math.min(position.line, this.lineCount - 1))
    const length = this.lineAt(line).text.length
    const character = position.line > line ? length : Math.max(0, Math.min(position.character, length))
    return line === position.line && character === position.character ? position : new Position(line, character)
  }

  validateRange(range: Range): Range {
    const start = this.validatePosition(range.start)
    const end = this.validatePosition(range.end)
    return start === range.start && end === range.end ? range : new Range(start, end)
  }

  getWordRangeAtPosition(position: Position, regex?: RegExp): Range | undefined {
    const p = this.validatePosition(position)
    const text = this.lineAt(p.line).text
    const pattern = new RegExp((regex ?? WORD).source, (regex ?? WORD).flags.includes("g") ? (regex ?? WORD).flags : `${(regex ?? WORD).flags}g`)
    for (const m of text.matchAll(pattern)) {
      const start = m.index ?? 0
      const end = start + m[0].length
      if (start <= p.character && p.character <= end && m[0].length > 0) return new Range(p.line, start, p.line, end)
    }
    return undefined
  }

  save(): Promise<boolean> {
    return this.owner.saveDocument(this)
  }
}

/** The builder `TextEditor.edit` passes to its callback. */
export class TextEditorEdit {
  readonly edits: TextEdit[] = []
  replace(location: Position | Range | Selection, value: string): void {
    const range = location instanceof Position ? new Range(location, location) : location
    this.edits.push(new TextEdit(range, value))
  }
  insert(location: Position, value: string): void {
    this.edits.push(TextEdit.insert(location, value))
  }
  delete(location: Range | Selection): void {
    this.edits.push(TextEdit.delete(location))
  }
  setEndOfLine(): void {}
}

export function toChange(doc: HostDocument, edit: TextEdit): TextChange {
  const r = doc.validateRange(edit.range)
  return { range: { start: { line: r.start.line, character: r.start.character }, end: { line: r.end.line, character: r.end.character } }, text: edit.newText }
}

export function toSelection(s: TextSelection): Selection {
  return new Selection(s.anchor.line, s.anchor.character, s.active.line, s.active.character)
}

export class HostEditor {
  selections: Selection[] = [new Selection(0, 0, 0, 0)]
  readonly viewColumn = 1

  constructor(
    private readonly owner: DocumentOwner,
    readonly document: HostDocument,
  ) {}

  get selection(): Selection {
    return this.selections[0]!
  }

  set selection(value: Selection) {
    this.setSelections([value])
  }

  setSelections(value: Selection[]): void {
    if (value.length === 0) throw new Error("Illegal argument: selections must not be empty")
    this.selections = value
    this.owner.selectInEditor(
      this.document,
      value.map((s) => ({ anchor: { line: s.anchor.line, character: s.anchor.character }, active: { line: s.active.line, character: s.active.character } })),
    )
  }

  get options(): { tabSize: number; insertSpaces: boolean } {
    return this.owner.editorOptions()
  }

  get visibleRanges(): Range[] {
    return [new Range(0, 0, this.document.lineCount - 1, 0)]
  }

  async edit(callback: (builder: TextEditorEdit) => void): Promise<boolean> {
    const builder = new TextEditorEdit()
    callback(builder)
    if (builder.edits.length === 0) return true
    return this.owner.editDocument(
      this.document,
      builder.edits.map((e) => toChange(this.document, e)),
    )
  }

  /** Inserts the snippet's text at each selection, or at `location`.
   * Tab stops are not kept: vstui has no snippet mode. */
  async insertSnippet(snippet: SnippetString, location?: Position | Range | readonly (Position | Range)[]): Promise<boolean> {
    const text = snippetText(snippet.value)
    const places = location === undefined ? this.selections : Array.isArray(location) ? location : [location as Position | Range]
    return this.edit((b) => {
      for (const place of places) b.replace(place instanceof Position ? new Range(place, place) : (place as Range), text)
    })
  }

  revealRange(range: Range): void {
    this.owner.revealInEditor(this.document, range.start.line)
  }

  setDecorations(): void {}

  show(): void {}

  hide(): void {}
}
