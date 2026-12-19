// The classes and enums of the `vscode` module, as VS Code defines them.

import { posix } from "node:path"

/** Thrown by API members vstui does not have. */
export function unsupported(name: string): never {
  throw new Error(`${name} is not supported in vstui`)
}

const URI_PATTERN = /^(([^:/?#]+?):)?(\/\/([^/?#]*))?([^?#]*)(\?([^#]*))?(#(.*))?/

/** Encodes a URI part as VS Code does: unreserved chars and `/` stay. */
function encode(part: string, keepSlash: boolean): string {
  return part.replace(/[^A-Za-z0-9\-._~/]/g, (ch) => (ch === "/" && keepSlash ? ch : encodeURIComponent(ch)))
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

export class Uri {
  private constructor(
    readonly scheme: string,
    readonly authority: string,
    readonly path: string,
    readonly query: string,
    readonly fragment: string,
  ) {}

  static file(path: string): Uri {
    return new Uri("file", "", path.startsWith("/") ? path : `/${path}`, "", "")
  }

  static parse(value: string): Uri {
    const m = URI_PATTERN.exec(value)
    if (!m || !m[2]) throw new Error(`Invalid URI: ${value}`)
    return new Uri(m[2], decode(m[4] ?? ""), decode(m[5] ?? ""), decode(m[7] ?? ""), decode(m[9] ?? ""))
  }

  static from(parts: { scheme: string; authority?: string; path?: string; query?: string; fragment?: string }): Uri {
    return new Uri(parts.scheme, parts.authority ?? "", parts.path ?? "", parts.query ?? "", parts.fragment ?? "")
  }

  static joinPath(base: Uri, ...segments: string[]): Uri {
    return base.with({ path: posix.join(base.path || "/", ...segments) })
  }

  static isUri(thing: unknown): thing is Uri {
    return thing instanceof Uri
  }

  get fsPath(): string {
    return this.authority && this.scheme === "file" ? `//${this.authority}${this.path}` : this.path
  }

  with(change: { scheme?: string; authority?: string; path?: string; query?: string; fragment?: string }): Uri {
    return new Uri(
      change.scheme ?? this.scheme,
      change.authority ?? this.authority,
      change.path ?? this.path,
      change.query ?? this.query,
      change.fragment ?? this.fragment,
    )
  }

  toString(skipEncoding = false): string {
    const enc = (s: string, slash: boolean) => (skipEncoding ? s : encode(s, slash))
    let out = `${this.scheme}:`
    if (this.authority || this.scheme === "file") out += `//${enc(this.authority, false)}`
    out += enc(this.path, true)
    if (this.query) out += `?${enc(this.query, false)}`
    if (this.fragment) out += `#${enc(this.fragment, false)}`
    return out
  }

  toJSON(): { scheme: string; authority: string; path: string; query: string; fragment: string; fsPath: string; external: string } {
    return { scheme: this.scheme, authority: this.authority, path: this.path, query: this.query, fragment: this.fragment, fsPath: this.fsPath, external: this.toString() }
  }
}

/** A Uri, or a string that is one or is a path. */
export function toUri(value: Uri | string): Uri {
  if (value instanceof Uri) return value
  return value.startsWith("/") ? Uri.file(value) : Uri.parse(value)
}

export class Position {
  readonly line: number
  readonly character: number

  constructor(line: number, character: number) {
    if (line < 0 || character < 0) throw new Error("Illegal argument: line and character must not be negative")
    this.line = line
    this.character = character
  }

  isBefore(other: Position): boolean {
    return this.compareTo(other) < 0
  }
  isBeforeOrEqual(other: Position): boolean {
    return this.compareTo(other) <= 0
  }
  isAfter(other: Position): boolean {
    return this.compareTo(other) > 0
  }
  isAfterOrEqual(other: Position): boolean {
    return this.compareTo(other) >= 0
  }
  isEqual(other: Position): boolean {
    return this.compareTo(other) === 0
  }
  compareTo(other: Position): number {
    return this.line - other.line || this.character - other.character
  }
  translate(lineDelta: number | { lineDelta?: number; characterDelta?: number } = 0, characterDelta = 0): Position {
    if (typeof lineDelta === "object") return this.translate(lineDelta.lineDelta ?? 0, lineDelta.characterDelta ?? 0)
    return new Position(this.line + lineDelta, this.character + characterDelta)
  }
  with(line: number | { line?: number; character?: number } = this.line, character = this.character): Position {
    if (typeof line === "object") return new Position(line.line ?? this.line, line.character ?? this.character)
    return new Position(line, character)
  }
}

export class Range {
  readonly start: Position
  readonly end: Position

  constructor(a: Position | number, b: Position | number, c?: number, d?: number) {
    const start = typeof a === "number" ? new Position(a, b as number) : a
    const end = typeof a === "number" ? new Position(c ?? 0, d ?? 0) : (b as Position)
    ;[this.start, this.end] = start.isBeforeOrEqual(end) ? [start, end] : [end, start]
  }

  get isEmpty(): boolean {
    return this.start.isEqual(this.end)
  }
  get isSingleLine(): boolean {
    return this.start.line === this.end.line
  }
  contains(other: Position | Range): boolean {
    if (other instanceof Range) return this.contains(other.start) && this.contains(other.end)
    return other.isAfterOrEqual(this.start) && other.isBeforeOrEqual(this.end)
  }
  isEqual(other: Range): boolean {
    return this.start.isEqual(other.start) && this.end.isEqual(other.end)
  }
  intersection(other: Range): Range | undefined {
    const start = this.start.isAfter(other.start) ? this.start : other.start
    const end = this.end.isBefore(other.end) ? this.end : other.end
    return start.isAfter(end) ? undefined : new Range(start, end)
  }
  union(other: Range): Range {
    return new Range(this.start.isBefore(other.start) ? this.start : other.start, this.end.isAfter(other.end) ? this.end : other.end)
  }
  with(start: Position | { start?: Position; end?: Position } = this.start, end: Position = this.end): Range {
    if (!(start instanceof Position)) return new Range(start.start ?? this.start, start.end ?? this.end)
    return new Range(start, end)
  }
}

export class Selection extends Range {
  readonly anchor: Position
  readonly active: Position

  constructor(a: Position | number, b: Position | number, c?: number, d?: number) {
    const anchor = typeof a === "number" ? new Position(a, b as number) : a
    const active = typeof a === "number" ? new Position(c ?? 0, d ?? 0) : (b as Position)
    super(anchor, active)
    this.anchor = anchor
    this.active = active
  }

  get isReversed(): boolean {
    return this.anchor.isAfter(this.active)
  }
}

export class Location {
  readonly range: Range
  constructor(
    readonly uri: Uri,
    rangeOrPosition: Range | Position,
  ) {
    this.range = rangeOrPosition instanceof Position ? new Range(rangeOrPosition, rangeOrPosition) : rangeOrPosition
  }
}

export enum EndOfLine {
  LF = 1,
  CRLF = 2,
}

export class TextEdit {
  newEol?: EndOfLine
  constructor(
    public range: Range,
    public newText: string,
  ) {}
  static replace(range: Range, newText: string): TextEdit {
    return new TextEdit(range, newText)
  }
  static insert(position: Position, newText: string): TextEdit {
    return new TextEdit(new Range(position, position), newText)
  }
  static delete(range: Range): TextEdit {
    return new TextEdit(range, "")
  }
  static setEndOfLine(eol: EndOfLine): TextEdit {
    const edit = new TextEdit(new Range(0, 0, 0, 0), "")
    edit.newEol = eol
    return edit
  }
}

export type FileOperation =
  | { kind: "create"; uri: Uri; options: { overwrite?: boolean; ignoreIfExists?: boolean; contents?: Uint8Array } }
  | { kind: "delete"; uri: Uri; options: { recursive?: boolean; ignoreIfNotExists?: boolean } }
  | { kind: "rename"; from: Uri; to: Uri; options: { overwrite?: boolean; ignoreIfExists?: boolean } }

export class WorkspaceEdit {
  /** Text edits by URI string, in the order they came. */
  readonly edits = new Map<string, { uri: Uri; edits: TextEdit[] }>()
  readonly operations: FileOperation[] = []

  get size(): number {
    return this.edits.size + this.operations.length
  }
  private list(uri: Uri): TextEdit[] {
    const key = uri.toString()
    let entry = this.edits.get(key)
    if (!entry) this.edits.set(key, (entry = { uri, edits: [] }))
    return entry.edits
  }
  replace(uri: Uri, range: Range, newText: string): void {
    this.list(uri).push(new TextEdit(range, newText))
  }
  insert(uri: Uri, position: Position, newText: string): void {
    this.list(uri).push(TextEdit.insert(position, newText))
  }
  delete(uri: Uri, range: Range): void {
    this.list(uri).push(TextEdit.delete(range))
  }
  has(uri: Uri): boolean {
    return this.edits.has(uri.toString())
  }
  set(uri: Uri, edits: readonly (TextEdit | [TextEdit, unknown])[] | null | undefined): void {
    const list = (edits ?? []).map((e) => (Array.isArray(e) ? e[0] : e))
    this.edits.set(uri.toString(), { uri, edits: list })
  }
  get(uri: Uri): TextEdit[] {
    return this.edits.get(uri.toString())?.edits ?? []
  }
  entries(): [Uri, TextEdit[]][] {
    return [...this.edits.values()].map((e) => [e.uri, e.edits])
  }
  createFile(uri: Uri, options: { overwrite?: boolean; ignoreIfExists?: boolean; contents?: Uint8Array } = {}): void {
    this.operations.push({ kind: "create", uri, options })
  }
  deleteFile(uri: Uri, options: { recursive?: boolean; ignoreIfNotExists?: boolean } = {}): void {
    this.operations.push({ kind: "delete", uri, options })
  }
  renameFile(from: Uri, to: Uri, options: { overwrite?: boolean; ignoreIfExists?: boolean } = {}): void {
    this.operations.push({ kind: "rename", from, to, options })
  }
}

export class SnippetString {
  constructor(public value = "") {}
  appendText(text: string): SnippetString {
    this.value += text.replace(/[$}\\]/g, "\\$&")
    return this
  }
  appendTabstop(n = 0): SnippetString {
    this.value += `$${n}`
    return this
  }
  appendPlaceholder(value: string | ((s: SnippetString) => unknown), n = 0): SnippetString {
    const inner = typeof value === "string" ? value : (value(new SnippetString()), "")
    this.value += `\${${n}:${inner}}`
    return this
  }
  appendChoice(values: string[], n = 0): SnippetString {
    this.value += `\${${n}|${values.join(",")}|}`
    return this
  }
  appendVariable(name: string, defaultValue: string): SnippetString {
    this.value += `\${${name}:${defaultValue}}`
    return this
  }
}

/** The text a snippet inserts, without tab stops: placeholders keep their text. */
export function snippetText(snippet: string): string {
  let out = snippet
  for (let i = 0; i < 10 && /\$\{\d+:[^{}]*\}/.test(out); i++) out = out.replace(/\$\{\d+:([^{}]*)\}/g, "$1")
  return out
    .replace(/\$\{\d+\|([^,|]*)[^|]*\|\}/g, "$1")
    .replace(/\$\{\d+\}|\$\d+/g, "")
    .replace(/\\([$}\\])/g, "$1")
}

export class MarkdownString {
  isTrusted?: boolean
  supportThemeIcons?: boolean
  supportHtml?: boolean
  constructor(
    public value = "",
    supportThemeIcons = false,
  ) {
    this.supportThemeIcons = supportThemeIcons
  }
  appendText(value: string): MarkdownString {
    this.value += value.replace(/[\\`*_{}[\]()#+\-.!]/g, "\\$&")
    return this
  }
  appendMarkdown(value: string): MarkdownString {
    this.value += value
    return this
  }
  appendCodeblock(code: string, language = ""): MarkdownString {
    this.value += `\n\`\`\`${language}\n${code}\n\`\`\`\n`
    return this
  }
}

export enum DiagnosticSeverity {
  Error = 0,
  Warning = 1,
  Information = 2,
  Hint = 3,
}

export enum DiagnosticTag {
  Unnecessary = 1,
  Deprecated = 2,
}

export class Diagnostic {
  source?: string
  code?: string | number | { value: string | number; target: Uri }
  tags?: DiagnosticTag[]
  relatedInformation?: unknown[]
  constructor(
    public range: Range,
    public message: string,
    public severity: DiagnosticSeverity = DiagnosticSeverity.Error,
  ) {}
}

export enum CompletionItemKind {
  Text = 0,
  Method,
  Function,
  Constructor,
  Field,
  Variable,
  Class,
  Interface,
  Module,
  Property,
  Unit,
  Value,
  Enum,
  Keyword,
  Snippet,
  Color,
  File,
  Reference,
  Folder,
  EnumMember,
  Constant,
  Struct,
  Event,
  Operator,
  TypeParameter,
  User,
  Issue,
}

export class CompletionItem {
  detail?: string
  documentation?: string | MarkdownString
  insertText?: string | SnippetString
  sortText?: string
  filterText?: string
  range?: Range
  constructor(
    public label: string | { label: string; detail?: string; description?: string },
    public kind?: CompletionItemKind,
  ) {}
}

export class CompletionList {
  constructor(
    public items: CompletionItem[] = [],
    public isIncomplete = false,
  ) {}
}

export class Hover {
  contents: (MarkdownString | string | { language: string; value: string })[]
  constructor(
    contents: MarkdownString | string | { language: string; value: string } | (MarkdownString | string | { language: string; value: string })[],
    public range?: Range,
  ) {
    this.contents = Array.isArray(contents) ? contents : [contents]
  }
}

export class Disposable {
  private done = false
  constructor(private readonly callOnDispose: () => unknown) {}
  static from(...disposables: { dispose(): unknown }[]): Disposable {
    return new Disposable(() => disposables.forEach((d) => d?.dispose()))
  }
  dispose(): unknown {
    if (this.done) return undefined
    this.done = true
    return this.callOnDispose()
  }
}

export type Event<T> = (listener: (e: T) => unknown, thisArgs?: unknown, disposables?: { dispose(): unknown }[]) => Disposable

export class EventEmitter<T> {
  private listeners: ((e: T) => unknown)[] = []
  /** Called with each new subscription, so the host can take it back
   * when the extension that made it stops. */
  static onSubscribe: ((d: Disposable) => void) | null = null

  readonly event: Event<T> = (listener, thisArgs, disposables) => {
    const bound = thisArgs ? listener.bind(thisArgs) : listener
    this.listeners.push(bound)
    const d = new Disposable(() => {
      this.listeners = this.listeners.filter((l) => l !== bound)
    })
    disposables?.push(d)
    EventEmitter.onSubscribe?.(d)
    return d
  }

  fire(data: T): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(data)
      } catch (e) {
        console.error(e)
      }
    }
  }

  dispose(): void {
    this.listeners = []
  }
}

export class CancellationTokenSource {
  private readonly emitter = new EventEmitter<void>()
  readonly token = {
    isCancellationRequested: false,
    onCancellationRequested: this.emitter.event,
  }
  cancel(): void {
    if (this.token.isCancellationRequested) return
    this.token.isCancellationRequested = true
    this.emitter.fire()
  }
  dispose(): void {
    this.emitter.dispose()
  }
}

export class CancellationError extends Error {
  constructor() {
    super("Canceled")
    this.name = "Canceled"
  }
}

export class ThemeColor {
  constructor(readonly id: string) {}
}

export class ThemeIcon {
  static readonly File = new ThemeIcon("file")
  static readonly Folder = new ThemeIcon("folder")
  constructor(
    readonly id: string,
    readonly color?: ThemeColor,
  ) {}
}

export class RelativePattern {
  readonly baseUri: Uri
  constructor(
    base: Uri | string | { uri: Uri },
    readonly pattern: string,
  ) {
    this.baseUri = typeof base === "string" ? Uri.file(base) : base instanceof Uri ? base : base.uri
  }
  get base(): string {
    return this.baseUri.fsPath
  }
}

export enum FileType {
  Unknown = 0,
  File = 1,
  Directory = 2,
  SymbolicLink = 64,
}

export class FileSystemError extends Error {
  constructor(
    messageOrUri: string | Uri = "",
    readonly code = "Unknown",
  ) {
    super(messageOrUri instanceof Uri ? messageOrUri.toString() : messageOrUri)
    this.name = `${code} (FileSystemError)`
  }
  static FileNotFound(m?: string | Uri): FileSystemError {
    return new FileSystemError(m, "FileNotFound")
  }
  static FileExists(m?: string | Uri): FileSystemError {
    return new FileSystemError(m, "FileExists")
  }
  static FileNotADirectory(m?: string | Uri): FileSystemError {
    return new FileSystemError(m, "FileNotADirectory")
  }
  static FileIsADirectory(m?: string | Uri): FileSystemError {
    return new FileSystemError(m, "FileIsADirectory")
  }
  static NoPermissions(m?: string | Uri): FileSystemError {
    return new FileSystemError(m, "NoPermissions")
  }
  static Unavailable(m?: string | Uri): FileSystemError {
    return new FileSystemError(m, "Unavailable")
  }
}

export enum StatusBarAlignment {
  Left = 1,
  Right = 2,
}

export enum ViewColumn {
  Active = -1,
  Beside = -2,
  One = 1,
  Two,
  Three,
  Four,
  Five,
  Six,
  Seven,
  Eight,
  Nine,
}

export enum ConfigurationTarget {
  Global = 1,
  Workspace = 2,
  WorkspaceFolder = 3,
}

export enum ExtensionMode {
  Production = 1,
  Development = 2,
  Test = 3,
}

export enum ExtensionKind {
  UI = 1,
  Workspace = 2,
}

export enum ProgressLocation {
  SourceControl = 1,
  Window = 10,
  Notification = 15,
}

export enum TextEditorRevealType {
  Default = 0,
  InCenter = 1,
  InCenterIfOutsideViewport = 2,
  AtTop = 3,
}

export enum TextEditorSelectionChangeKind {
  Keyboard = 1,
  Mouse = 2,
  Command = 3,
}

export enum QuickPickItemKind {
  Separator = -1,
  Default = 0,
}

export enum UIKind {
  Desktop = 1,
  Web = 2,
}

export enum LogLevel {
  Off = 0,
  Trace = 1,
  Debug = 2,
  Info = 3,
  Warning = 4,
  Error = 5,
}

export enum ColorThemeKind {
  Light = 1,
  Dark = 2,
  HighContrast = 3,
  HighContrastLight = 4,
}

export enum TextDocumentSaveReason {
  Manual = 1,
  AfterDelay = 2,
  FocusOut = 3,
}

export enum OverviewRulerLane {
  Left = 1,
  Center = 2,
  Right = 4,
  Full = 7,
}

export enum DecorationRangeBehavior {
  OpenOpen = 0,
  ClosedClosed = 1,
  OpenClosed = 2,
  ClosedOpen = 3,
}

export enum TextEditorLineNumbersStyle {
  Off = 0,
  On = 1,
  Relative = 2,
}

export enum TextEditorCursorStyle {
  Line = 1,
  Block = 2,
  Underline = 3,
}

export enum CodeActionTriggerKind { Invoke = 1, Automatic = 2 }
export enum SignatureHelpTriggerKind { Invoke = 1, TriggerCharacter = 2, ContentChange = 3 }
export enum DocumentHighlightKind { Text, Read, Write }

export class DocumentHighlight {
  constructor(public range: Range, public kind = DocumentHighlightKind.Text) {}
}

export class SelectionRange {
  constructor(public range: Range, public parent?: SelectionRange) {}
}

export class ParameterInformation {
  constructor(public label: string | [number, number], public documentation?: string | MarkdownString) {}
}

export class SignatureInformation {
  parameters: ParameterInformation[] = []
  activeParameter?: number
  constructor(public label: string, public documentation?: string | MarkdownString) {}
}

export class SignatureHelp {
  signatures: SignatureInformation[] = []
  activeSignature = 0
  activeParameter = 0
}

export class CodeActionKind {
  static readonly Empty = new CodeActionKind("")
  static readonly QuickFix = new CodeActionKind("quickfix")
  static readonly Refactor = new CodeActionKind("refactor")
  static readonly RefactorExtract = new CodeActionKind("refactor.extract")
  static readonly RefactorInline = new CodeActionKind("refactor.inline")
  static readonly RefactorMove = new CodeActionKind("refactor.move")
  static readonly RefactorRewrite = new CodeActionKind("refactor.rewrite")
  static readonly Source = new CodeActionKind("source")
  static readonly SourceOrganizeImports = new CodeActionKind("source.organizeImports")
  static readonly SourceFixAll = new CodeActionKind("source.fixAll")
  constructor(readonly value: string) {}
  append(part: string): CodeActionKind {
    return new CodeActionKind(this.value ? `${this.value}.${part}` : part)
  }
  contains(other: CodeActionKind): boolean {
    return this.value === "" || other.value === this.value || other.value.startsWith(`${this.value}.`)
  }
  intersects(other: CodeActionKind): boolean {
    return this.contains(other) || other.contains(this)
  }
}

export class CodeAction {
  disabled?: { reason: string }
  edit?: WorkspaceEdit
  diagnostics?: Diagnostic[]
  command?: { command: string; title: string; arguments?: unknown[] }
  isPreferred?: boolean
  constructor(
    public title: string,
    public kind?: CodeActionKind,
  ) {}
}

/** VS Code's symbol kinds, from 0: LSP's are one more. */
export enum SymbolKind {
  File = 0,
  Module = 1,
  Namespace = 2,
  Package = 3,
  Class = 4,
  Method = 5,
  Property = 6,
  Field = 7,
  Constructor = 8,
  Enum = 9,
  Interface = 10,
  Function = 11,
  Variable = 12,
  Constant = 13,
  String = 14,
  Number = 15,
  Boolean = 16,
  Array = 17,
  Object = 18,
  Key = 19,
  Null = 20,
  EnumMember = 21,
  Struct = 22,
  Event = 23,
  Operator = 24,
  TypeParameter = 25,
}

export enum SymbolTag {
  Deprecated = 1,
}

export class DocumentSymbol {
  children: DocumentSymbol[] = []
  tags?: SymbolTag[]
  constructor(
    public name: string,
    public detail: string,
    public kind: SymbolKind,
    public range: Range,
    public selectionRange: Range,
  ) {}
}

export class SymbolInformation {
  location: Location
  containerName: string
  tags?: SymbolTag[]
  constructor(name: string, kind: SymbolKind, containerName: string | undefined, location: Location)
  constructor(name: string, kind: SymbolKind, range: Range, uri?: Uri, containerName?: string)
  constructor(
    public name: string,
    public kind: SymbolKind,
    rangeOrContainer: string | Range | undefined,
    locationOrUri?: Location | Uri,
    containerName?: string,
  ) {
    if (rangeOrContainer instanceof Range) {
      this.location = new Location(locationOrUri instanceof Uri ? locationOrUri : Uri.parse("untitled:"), rangeOrContainer)
      this.containerName = containerName ?? ""
    } else {
      this.containerName = rangeOrContainer ?? ""
      this.location = locationOrUri as Location
    }
  }
}

export enum FoldingRangeKind {
  Comment = 1,
  Imports = 2,
  Region = 3,
}

export class FoldingRange {
  constructor(
    public start: number,
    public end: number,
    public kind?: FoldingRangeKind,
  ) {}
}

export class TreeItem {
  constructor(
    public label: string | { label: string },
    public collapsibleState = 0,
  ) {}
}

export enum TreeItemCollapsibleState {
  None = 0,
  Collapsed = 1,
  Expanded = 2,
}
