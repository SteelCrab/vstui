// A Markdown reader and draft in the agent workspace. Neither switching views
// nor starting a new document changes files on disk.
import { BoxRenderable, SyntaxStyle, TextareaRenderable, type KeyEvent, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from "node:path"
import { isArtworkPath, type InlinePicture } from "./chat-artwork"
import { fill, text, width } from "./draw"
import type { KeyInput } from "./keymap"
import { t } from "./l10n"
import { printable } from "./markdown-html"
import { isMarkdownPath } from "./markdown-links"
import { type MarkdownPreview, PreviewView } from "./markdown-preview"
import { lineForRow, type TaskInfo } from "./markdown-render"
import { markdownSourceSpans } from "./markdown-source-style"
import { MarkdownUi, PREVIEW_DELAY_MS } from "./markdown-ui"
import { pickMenu, type MenuHost } from "./menu-host"
import type { RpcClient } from "./rpc"
import { color, currentTheme, styleColor, theme } from "./theme"
import { filePreview, previewText, WorkspaceFilePreview } from "./workspace-file-preview"
import { font, WorkspaceGraphic } from "./workspace-graphic"
import { currentHeading, drawPanelHeader, drawReaderPanel, drawTaskBox, paintLanguage, paintReaderLine, paintTaskBox, progress,
  progressLabel, readerColors, sectionProgress, type PanelRow } from "./workspace-markdown-reader"
import { DocumentToolbar, type DocumentAction as Action } from "./workspace-markdown-toolbar"

const MAX_BYTES = 2 * 1024 * 1024
const GLOB = "**/*.{[mM][dD],[mM][aA][rR][kK][dD][oO][wW][nN],mdown,mkd,mkdn,mdwn,mdtxt,mdtext,markdn}"
const READING_WIDTH = 96
/** The side panel: at most this wide, and shown only with this much room. */
const PANEL_WIDTH = 32
const PANEL_MIN = 20
const TASK_BOX = /^((?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)\[([ xX])\]/

// The workbench routes keyboard and paste events to the active modal.
// Native focus supplies the caret and mouse selection only.
class Draft extends TextareaRenderable {
  override handleKeyPress(): boolean { return false }
  override handlePaste(): void {}
  apply(k: KeyInput): void {
    if ((k.ctrl || k.super) && k.name === "a") this.selectAll()
    else if (k.name === "tab") this.insertText("\t")
    else super.handleKeyPress(k as KeyEvent)
  }
}

export class WorkspaceMarkdown extends BoxRenderable {
  private readonly reader: PreviewView
  private readonly markdown: MarkdownUi
  private imageSupport = false
  private splitOrigin?: "edit" | "preview"
  private previewTimer?: ReturnType<typeof setTimeout>
  private readonly editor: Draft
  private file?: WorkspaceFilePreview
  private loading = 0
  private path = ""
  private original: string | null = null
  private baseline = ""
  private bom = ""
  private ending = "\n"
  private modified: boolean | undefined = false
  private saving = false
  private confirmation?: { selected: number; done?: () => void; cancel?: () => void }
  private previewScroll = 0
  private status = ""
  private readonly toolbar: DocumentToolbar
  private readonly titles: WorkspaceGraphic[] = []
  private readonly boxes: WorkspaceGraphic[] = []
  private readonly panelHead: WorkspaceGraphic
  private outline?: { top: number; selected: number }
  private columns = 76
  private rightSpace = 0
  /** The checklist and outline beside a wide document. */
  private panelOpen = true
  private panel?: { x: number; y: number; w: number; rows: (PanelRow | null)[] }
  private panelTop = 0
  private pointer?: { x: number; y: number }
  private pointed = ""
  /** Markdown colors of the draft, and the text they were found in. */
  private sourceStyle?: { key: string; style: SyntaxStyle }
  private styledText?: string
  private styleTimer?: ReturnType<typeof setTimeout>
  /** The chat accent; the theme's when unset. */
  accent?: string
  besideChat = false
  private chatFocused = false

  get ownsInput(): boolean {
    return this.visible && (!this.besideChat || !this.chatFocused || !!this.confirmation)
  }

  focusSide(chat: boolean): void {
    if (!this.besideChat || this.confirmation || this.chatFocused === chat) return
    this.chatFocused = chat
    if (chat) this.editor.blur()
    else if (this.editor.visible) this.editor.focus()
    this.changed()
  }

  toggleChat(): void {
    if (this.confirmation || this.saving) return
    this.besideChat = !this.besideChat
    this.chatFocused = this.besideChat
    if (this.chatFocused) this.editor.blur()
    else if (this.editor.visible) this.editor.focus()
    this.changed()
  }

  constructor(
    ctx: RenderContext,
    private readonly rpc: Pick<RpcClient, "call">,
    private readonly root: string,
    private readonly changed: () => void,
    private readonly images = true,
    private readonly copyImage?: (picture: InlinePicture) => void,
  ) {
    super(ctx, { position: "absolute", left: 0, top: 0, width: 80, height: 24, zIndex: 19, visible: false,
      flexDirection: "column", paddingTop: 3, paddingLeft: 1, paddingRight: 1, backgroundColor: color(theme.bg) })
    this.toolbar = new DocumentToolbar(ctx, this, images)
    this.panelHead = new WorkspaceGraphic(ctx, this, images)
    this.reader = new PreviewView(ctx, {
      drawDocument: (buf, p, cols) => this.drawDocument(buf, p, cols),
      resize: (w, h) => {
        const p = this.reader.preview
        if (!p) return
        const top = p.topLine()
        if (p.resize(w, h)) {
          p.revealLine(top)
          this.reader.requestRender()
        }
      },
      scroll: lines => {
        const p = this.reader.preview
        if (this.outline && this.overlay) return this.selectHeading(this.outline.selected + lines)
        if (p?.scrollTo(p.scroll + lines)) this.reader.requestRender()
      },
      click: (row, col) => {
        const p = this.reader.preview
        if (!p || this.confirmation) return
        if (this.outline && this.overlay) return this.jump(this.outline.top + row)
        const task = p.doc.tasks.find(task => task.row === p.scroll + row && col >= task.col && col < task.col + 3)
        if (task) return this.toggleTask(task)
        this.follow(p, p.linkAt(row, col))
      },
      doubleClick: row => {
        const p = this.reader.preview
        if (p && !this.confirmation) this.edit(lineForRow(p.doc, p.scroll + row))
      },
    })
    this.markdown = new MarkdownUi({
      rpc, root,
      settings: () => ({}),
      buffer: () => undefined,
      images: () => ({ enabled: this.images && this.reader.imagesEnabled(), cellAspect: this.reader.cellAspect() }),
      readImage: path => isArtworkPath(path) ? this.read(path) : Promise.resolve(null),
      run: async task => {
        await task()
        if (!this.isDestroyed) this.reader.requestRender()
      },
    })
    this.editor = new Draft(ctx, {
      visible: false, flexGrow: 1, flexBasis: 0, marginLeft: 1, marginRight: 1, wrapMode: "word",
    })
    this.reader.width = "auto"
    this.reader.flexBasis = 0
    this.add(this.editor)
    this.add(this.reader)
    this.onMouseDown = e => {
      if (e.button !== 0) return
      const action = this.toolbar.hit(e.x, e.y)
      if (action !== "chat") this.focusSide(false)
      if (action) return void this.act(action)
      const heading = this.panelAt(e.x, e.y)
      if (heading !== undefined && !this.confirmation) this.jump(heading)
    }
    this.onMouseMove = e => {
      this.toolbar.highlight(this.toolbar.hit(e.x, e.y))
      this.point(e.x, e.y)
    }
    this.onMouseOut = () => {
      this.toolbar.highlight()
      this.point()
    }
  }

  protected override destroySelf(): void {
    clearTimeout(this.previewTimer)
    clearTimeout(this.styleTimer)
    this.sourceStyle?.style.destroy()
    this.markdown.dispose()
    this.toolbar.dispose()
    for (const graphic of [...this.titles, ...this.boxes, this.panelHead]) graphic.dispose()
    super.destroySelf()
  }

  // Native content-change callbacks can arrive after the next input (including
  // save or quit). Invalidate synchronously and compare at most once per frame.
  get dirty(): boolean {
    if (!this.visible) return false
    if (this.saving) return true
    return this.modified ??= this.original === null || this.editor.plainText !== this.baseline
  }

  private edited(): void {
    this.modified = undefined
    this.status = ""
    clearTimeout(this.styleTimer)
    this.styleTimer = setTimeout(() => {
      if (!this.isDestroyed) this.styleSource()
    }, 40)
    if (this.splitOrigin && !this.previewTimer) {
      this.previewTimer = setTimeout(() => {
        this.previewTimer = undefined
        if (this.splitOrigin && !this.isDestroyed) this.refreshPreview()
      }, PREVIEW_DELAY_MS)
    }
    this.requestRender()
  }

  private inlineType = ""
  private themeSaved?: () => void
  get fileName(): string { return this.themeSaved ? basename(this.path) : this.path ? relative(this.root, this.path) : this.file ? t("Preview {0}", this.inlineType) : "" }

  place(left: number, top: number, width: number, height: number): void {
    this.left = left
    this.top = top
    this.width = Math.max(1, width)
    this.height = Math.max(1, height)
    this.arrange(width, height)
  }

  private arrange(width: number, height: number): void {
    const wide = !!this.splitOrigin && width >= 68
    this.flexDirection = wide ? "row" : "column"
    this.reader.marginLeft = wide ? 1 : 0
    this.reader.marginTop = this.splitOrigin && !wide ? 1 : 0
    const limit = this.file ? width : wide ? 2 * READING_WIDTH + 3 : READING_WIDTH
    const padding = Math.max(1, Math.floor((width - limit - 2) / 2))
    this.paddingLeft = padding
    this.paddingRight = this.rightSpace = Math.max(padding, width - limit - 2 - padding)
    const columns = Math.min(limit, width - 4)
    this.columns = Math.max(1, wide ? Math.floor((columns - 3) / 2) : columns)
    this.paddingTop = height >= 16 ? 4 : 3
  }

  async pick(host: MenuHost): Promise<void> {
    const { paths } = await this.rpc.call("files/find", { include: GLOB, exclude: null, maxResults: 2000 })
    pickMenu(host, t("Markdown"), [
      { label: "+  " + t("Markdown"), run: () => host.input(t("File Path") + "  .md", async value => {
        const name = value.trim()
        if (name) await this.open(extname(name) ? name : name + ".md", true)
      }) },
      ...paths.filter(path => path === printable(path) && !/[\r\n\t]/.test(path))
        .map(path => ({ label: relative(this.root, path), run: () => this.open(path) })),
    ])
  }

  /** Check every component before following a path supplied by a project. A
   * missing path is different from a failed read, especially for new drafts. */
  private async read(path: string, root = this.root): Promise<string | null> {
    const name = relative(root, path)
    if (!name || name === ".." || name.startsWith(".." + sep) || isAbsolute(name) || /[\x00-\x1f\x7f-\x9f]/.test(name)) {
      throw new Error(t("Skipped changes outside the workspace."))
    }
    const raster = isArtworkPath(path) && extname(path).toLowerCase() !== ".svg"
    const limit = raster ? 5 * 1024 * 1024 : MAX_BYTES
    const oversized = () => new Error(t("Could not read {0}: it is larger than {1} MB.", name, limit / 1024 / 1024))
    let entry = root
    for (const part of name.split(sep)) {
      entry = resolve(entry, part)
      const stat = await this.rpc.call("fs/stat", { path: entry }).catch(error => {
        if (error instanceof Error && error.message.startsWith("FileNotFound:")) return null
        throw error
      })
      if (!stat) return null
      if (stat.isSymlink) throw new Error(t("Skipped changes outside the workspace."))
      if (entry === path && stat.isFile) {
        if (stat.size > limit) throw oversized()
      } else if (!stat.isDir || entry === path) throw new Error(t("Could not read {0}: {1}", name, part))
    }
    // The image RPC also checks the canonical path on the server. Constrain
    // its document-relative allowance to the workspace root.
    const { data } = isArtworkPath(path)
      ? await this.rpc.call("markdown/image", { path, document: resolve(this.root, ".vstui-chat.md") })
      : await this.rpc.call("fs/readFile", { path })
    if (Buffer.byteLength(data, "base64") > limit) throw oversized()
    return data
  }

  private stale(request: number): boolean {
    return this.isDestroyed || this.loading !== request || this.dirty || this.saving
  }

  async openFile(name: string, line = 1): Promise<void> {
    if (this.dirty || this.saving) return
    if (!name || name.length > 4096 || /[\\\p{Cc}\p{Cf}]|^(?:~|\/\/|[a-z][\w+.-]*:)/iu.test(name) || name.split(sep).includes("..")) {
      throw new Error(t("Skipped changes outside the workspace."))
    }
    if (isMarkdownPath(name)) return this.open(name, false, line)
    const request = ++this.loading
    const path = resolve(this.root, name)
    const data = await this.read(path)
    if (this.stale(request)) return
    if (data === null) throw new Error(t("Could not read {0}: {1}", name, "FileNotFound"))
    return this.showFile(path, Buffer.from(data, "base64"), request, line)
  }

  /** Inline SVG never gets a file path, or a way to write to the project. */
  async openSvg(source: string): Promise<void> {
    if (this.dirty || this.saving) return
    if (Buffer.byteLength(source) > MAX_BYTES) throw new Error(t("Could not read {0}: it is larger than {1} MB.", "SVG", 2))
    return this.showFile("", Buffer.from(source), ++this.loading, 1)
  }

  async openPicture({ bytes, extension }: InlinePicture): Promise<void> {
    if (this.dirty || this.saving) return
    return this.showFile("", bytes, ++this.loading, 1, extension)
  }

  private async showFile(path: string, bytes: Uint8Array, request: number, line: number, extension = ".svg"): Promise<void> {
    const preview = await filePreview(path || "inline" + extension, bytes, this.images && this.reader.imagesEnabled())
    if (this.stale(request)) return preview.image?.dispose()
    this.file?.destroyRecursively()
    this.themeSaved = undefined
    this.inlineType = extension.slice(1).toUpperCase()
    this.chatFocused = false
    this.file = new WorkspaceFilePreview(this._ctx, preview, line)
    this.add(this.file)
    this.path = path
    this.original = null
    this.baseline = ""
    this.editor.blur()
    this.editor.setText("")
    this.editor.visible = this.reader.visible = false
    this.clearPreview()
    this.outline = this.confirmation = undefined
    this.modified = false
    this.backgroundColor = color(currentTheme().workspace["chat.background"] ?? theme.bg)
    this.visible = true
    this.changed()
  }

  /** Only the local settings picker supplies a theme path. Project links use openFile. */
  async openTheme(path: string, saved: () => void): Promise<void> {
    if (this.dirty || this.saving) return
    if (extname(path).toLowerCase() !== ".json") throw new Error(t("Skipped changes outside the workspace."))
    const request = ++this.loading
    const data = await this.read(path, dirname(path))
    if (this.stale(request)) return
    if (data === null) throw new Error(t("Could not read {0}: {1}", basename(path), "FileNotFound"))
    this.loadDraft(path, data, false, 1, saved)
  }

  async open(name: string, create = false, line = 1): Promise<void> {
    if (this.dirty || this.saving) return
    const request = ++this.loading
    const path = resolve(this.root, name)
    if (!isMarkdownPath(path)) throw new Error(t("{0} is not a Markdown file.", name))
    const data = await this.read(path)
    if (this.stale(request)) return
    if (create && data !== null) throw new Error(t("Could not write {0}", name))
    if (!create && data === null) throw new Error(t("Could not read {0}: {1}", name, "FileNotFound"))
    this.loadDraft(path, data, create, line)
  }

  private loadDraft(path: string, data: string | null, create: boolean, line: number, themeSaved?: () => void): void {
    const raw = previewText(Buffer.from(data ?? "", "base64"))
    if (raw === undefined) throw new Error(t("Cannot preview binary files."))
    this.file?.destroyRecursively()
    this.file = undefined
    this.themeSaved = themeSaved
    this.path = path
    this.original = data
    this.bom = raw.startsWith("\uFEFF") ? "\uFEFF" : ""
    this.ending = raw.includes("\r\n") ? "\r\n" : "\n"
    this.baseline = raw.slice(this.bom.length).replace(/\r\n?/g, "\n")
    this.editor.setText(this.baseline)
    this.editor.clearAllHighlights()
    this.styledText = undefined
    this.editor.setCursor(Number.isSafeInteger(line) ? Math.max(0, Math.min(this.editor.lineCount - 1, line - 1)) : 0, 0)
    this.clearPreview()
    if (!themeSaved) this.reader.preview = this.markdown.create(path, true)
    this.backgroundColor = color(currentTheme().workspace["chat.background"] ?? theme.bg)
    this.outline = undefined
    this.previewScroll = 0
    this.status = ""
    this.modified = create
    this.confirmation = undefined
    this.visible = true
    this.chatFocused = false
    if (create || themeSaved) this.edit(0)
    else this.preview()
    this.changed()
  }

  private clearPreview(): void {
    this.endSplit()
    this.reader.clearImages()
    this.reader.preview = null
    this.reader.forgetPress()
    this.markdown.dispose()
  }

  private follow(p: MarkdownPreview, link: number): void {
    const href = p.doc.links[link]?.href
    if (href?.startsWith("#") && p.revealFragment(href.slice(1))) this.reader.requestRender()
  }

  private endSplit(): void {
    if (!this.splitOrigin) return
    clearTimeout(this.previewTimer)
    this.previewTimer = undefined
    this.splitOrigin = undefined
    this.arrange(this.width, this.height)
  }

  private toggleSplit(): void {
    if (this.splitOrigin) return this.splitOrigin === "edit" ? this.edit() : this.preview()
    const editing = this.editor.visible
    if (!editing) this.edit()
    this.splitOrigin = editing ? "edit" : "preview"
    this.reader.visible = true
    this.arrange(this.width, this.height)
    this.refreshPreview(true)
  }

  private edit(line?: number): void {
    const wasEditing = this.editor.visible
    this.endSplit()
    this.outline = undefined
    this.reader.forgetPress()
    const palette = currentTheme().workspace
    this.reader.visible = false
    this.editor.visible = true
    this.editor.selectionBg = color(theme.selection)
    this.editor.cursorColor = readerColors(this.accent).accent
    this.editor.focusedTextColor = this.editor.textColor = color(palette["chat.foreground"] ?? theme.fg)
    this.editor.focusedBackgroundColor = this.editor.backgroundColor = color(palette["chat.background"] ?? theme.bg)
    const p = this.reader.preview
    if (line !== undefined) this.editor.setCursor(line, 0)
    else if (!wasEditing && p && p.scroll !== this.previewScroll) this.editor.setCursor(p.topLine(), 0)
    this.editor.focus()
    this.styleSource()
    this.requestRender()
  }

  private sourceKey(): string {
    const c = readerColors(this.accent)
    const code = styleColor("string")
    return JSON.stringify([c.hex, code.r, code.g, code.b])
  }

  /** Color the Markdown source in the draft: headings, markers, code and links. */
  private styleSource(): void {
    if (!this.editor.visible || this.themeSaved) return
    const key = this.sourceKey()
    if (this.sourceStyle?.key !== key) {
      const c = readerColors(this.accent)
      this.sourceStyle?.style.destroy()
      const style = SyntaxStyle.fromStyles({
        heading: { fg: c.fg, bold: true }, marker: { fg: c.accent }, code: { fg: styleColor("string") }, fence: { fg: c.dim },
        link: { fg: c.accent, underline: true }, url: { fg: c.dim }, strong: { bold: true }, emphasis: { italic: true },
        rule: { fg: c.dim }, done: { fg: c.dim },
      }, this._ctx.nativeScene)
      this.sourceStyle = { key, style }
      this.editor.syntaxStyle = style
      this.styledText = undefined
    }
    const text = this.editor.plainText
    if (text === this.styledText) return
    this.styledText = text
    this.editor.clearAllHighlights()
    const style = this.sourceStyle.style
    for (const span of markdownSourceSpans(text, this.editor.editBuffer.getTabWidth())) {
      const styleId = style.getStyleId(span.style)
      const priority = span.style === "heading" || span.style === "done" ? 0 : 1
      if (styleId !== null) this.editor.addHighlight(span.line, { start: span.start, end: span.end, styleId, priority })
    }
    this.requestRender()
  }

  private preview(): void {
    this.endSplit()
    this.editor.blur()
    this.editor.visible = false
    this.reader.visible = true
    this.refreshPreview(true)
  }

  private refreshPreview(opening = false): void {
    const p = this.reader.preview
    if (!p) return
    if (opening) {
      const available = this.height - (this.height >= 16 ? 4 : 3)
      const stacked = this.splitOrigin && this.width < 68
      p.resize(this.columns, stacked ? Math.floor((available - 1) / 2) : available)
    }
    const draft = this.editor.plainText
    const changed = p.text !== draft
    if (changed) p.setText(draft, p.version + 1)
    p.cursorLine = this.editor.logicalCursor.row
    if (opening) p.revealLine(p.cursorLine)
    else {
      const block = p.markedRows()
      if (block && (block.from < p.scroll || block.from >= p.scroll + p.height)) p.scrollTo(block.from)
    }
    this.previewScroll = p.scroll
    if (opening || changed) this.markdown.pumpImages()
    this.reader.requestRender()
    this.requestRender()
  }

  async save(): Promise<boolean> {
    if (this.saving || this.file) return false
    if (!this.dirty) return true
    this.saving = true
    this.confirmation = undefined
    this.requestRender()
    try {
      const draft = this.editor.plainText
      const bytes = Buffer.from(this.bom + draft.replace(/\n/g, this.ending))
      if (bytes.length > MAX_BYTES) throw new Error(t("Could not write {0}", this.fileName))
      if (await this.read(this.path, this.themeSaved ? dirname(this.path) : this.root) !== this.original) {
        this.status = t("{0} changed on disk. Your unsaved changes are kept.", this.fileName)
        return false
      }
      const data = bytes.toString("base64")
      await this.rpc.call("fs/writeFile", { path: this.path, data })
      this.original = data
      this.baseline = draft
      this.themeSaved?.()
      // A mouse-initiated save can finish after more input has arrived.
      this.modified = !this.isDestroyed && this.editor.plainText !== draft
      this.status = this.modified ? "" : t("Saved {0}", this.fileName)
      return !this.modified
    } catch (error) {
      this.status = t("Could not write {0}", this.fileName) + "  " + String(error)
      return false
    } finally {
      this.saving = false
      if (!this.isDestroyed) this.requestRender()
    }
  }

  discard(): void {
    if (this.saving) return
    this.loading++
    this.visible = false
    this.besideChat = this.chatFocused = false
    this.file?.destroyRecursively()
    this.file = undefined
    this.editor.blur()
    this.clearPreview()
    this.outline = undefined
    this.toolbar.highlight()
    this.themeSaved = undefined
    this.path = this.baseline = ""
    this.editor.setText("")
    this.original = null
    this.confirmation = undefined
    this.modified = false
    this.changed()
  }

  close(onClosed?: () => void, onCancel?: () => void): void {
    if (this.saving) return onCancel?.()
    if (!this.dirty) {
      this.discard()
      return onClosed?.()
    }
    this.focusSide(false)
    this.outline = undefined
    this.confirmation?.cancel?.()
    this.confirmation = this.confirmation && !onClosed ? undefined : { selected: 0, done: onClosed, cancel: onCancel }
    this.requestRender()
  }

  paste(value: string): void {
    if (this.visible && this.editor.visible && !this.confirmation) {
      this.editor.insertText(printable(value).replace(/\r\n?/g, "\n"))
      this.edited()
    }
  }

  private actions(): Action[] {
    if (this.file) return ["chat", ...this.file.actions()]
    if (this.confirmation) return ["save", "discard", "cancel"]
    if (this.themeSaved) return ["save", "close"]
    if (this.editor.visible) return ["chat", "split", "preview", "save", "close"]
    const doc = this.reader.preview?.doc
    const outline = !!doc?.headings.length || (!!doc?.tasks.length && !!this.panelArea(true))
    return [...outline ? ["outline" as const] : [], "chat", "split", "edit", ...this.dirty ? ["save" as const] : [], "close"]
  }

  private async act(action: Action): Promise<void> {
    if (this.saving || !this.visible) return
    this.reader.closeZoom()
    if (action === "chat") return this.toggleChat()
    if (action === "copyImage") {
      const picture = this.file?.displayedImage
      if (picture) this.copyImage?.(picture)
      return
    }
    if (this.file) return action === "close" ? this.close() : this.file.toggle()
    switch (action) {
      case "outline":
        if (!this.panelArea(true)) return this.toggleOutline()
        this.panelOpen = !this.panelOpen
        this.outline = undefined
        return this.requestRender()
      case "split": return this.toggleSplit()
      case "edit": return this.edit()
      case "preview": return this.preview()
      case "cancel":
      case "close": return this.close()
      case "discard":
      case "save": {
        const confirmation = this.confirmation
        if (action === "save" && !await this.save()) return confirmation?.cancel?.()
        if (confirmation && !this.isDestroyed) {
          this.discard()
          confirmation.done?.()
        }
      }
    }
  }

  async key(k: KeyInput): Promise<void> {
    if (!this.visible) return
    if (this.reader.closeZoom() && k.name === "escape") return
    if (k.name === "escape") return this.outline ? this.toggleOutline() : this.close()
    if (k.ctrl && k.name === "l") return this.toggleChat()
    if (this.file?.displayedImage && (k.ctrl || k.super) && k.name === "c") return this.act("copyImage")
    if (this.file) return this.file.key(k)
    if ((k.ctrl || k.super) && k.name === "s") return this.act("save")
    if (this.confirmation) {
      if (k.name === "enter" || k.name === "return") return this.act(this.actions()[this.confirmation.selected]!)
      if (["left", "right", "tab"].includes(k.name)) {
        this.confirmation.selected = (this.confirmation.selected + (k.name === "left" || k.shift ? 2 : 1)) % 3
        this.requestRender()
      }
      return
    }
    if (this.themeSaved) {
      this.editor.apply(k)
      return this.edited()
    }
    if ((k.ctrl || k.super) && k.name === "\\") return this.act("split")
    if ((k.ctrl || k.super) && k.name === "p") return this.act(this.editor.visible ? "preview" : "edit")
    if (this.editor.visible) {
      this.editor.apply(k)
      return this.edited()
    }
    const p = this.reader.preview
    if (!p) return
    if ((k.ctrl || k.super) && k.name === "o") return this.toggleOutline()
    if (this.outline) {
      const { selected } = this.outline
      switch (k.name) {
        case "enter":
        case "return": return this.jump(selected)
        case "home": return this.selectHeading(0)
        case "end": return this.selectHeading(p.doc.headings.length - 1)
        case "up": return this.selectHeading(selected - 1)
        case "down": return this.selectHeading(selected + 1)
        case "pageup": return this.selectHeading(selected - p.height)
        case "pagedown": return this.selectHeading(selected + p.height)
      }
      return
    }
    const intent = p.key(k)
    if (intent?.kind === "follow") return this.follow(p, intent.link)
    if (["enter", "return", "e"].includes(k.name)) return this.edit()
    this.reader.requestRender()
  }

  private toggleOutline(): void {
    const p = this.reader.preview
    if (!p?.doc.headings.length) return
    this.reader.forgetPress()
    if (this.outline) this.outline = undefined
    else this.outline = { selected: currentHeading(p.doc, p.scroll), top: 0 }
    this.requestRender()
  }

  /** The keyboard outline replaces the document when no side panel shows it. */
  private get overlay(): boolean {
    return !!this.outline && !this.panelArea()
  }

  /** The side panel fits right of a centered document, unless the user closed it. */
  private panelArea(evenClosed = false): { x: number; y: number; w: number; h: number } | undefined {
    const p = this.reader.preview
    if ((!this.panelOpen && !evenClosed) || this.file || this.splitOrigin || !this.reader.visible || !p || this.reader.zoomed) return
    if (!p.doc.headings.length && !p.doc.tasks.length) return
    const w = Math.min(PANEL_WIDTH, this.rightSpace - 5)
    if (w < PANEL_MIN) return
    return { x: this.x + this.width - this.rightSpace + 3, y: this.reader.y, w, h: this.reader.height }
  }

  private panelAt(x: number, y: number): number | undefined {
    const panel = this.panel
    if (!panel || x < panel.x || x >= panel.x + panel.w) return
    return panel.rows[y - panel.y]?.heading
  }

  /** The task box under the pointer, by its row in the document. */
  private taskAt(x: number, y: number): TaskInfo | undefined {
    const p = this.reader.preview
    if (!p || !this.reader.visible || this.overlay) return
    const row = p.scroll + y - this.reader.y
    const col = x - this.reader.x - 1
    if (y < this.reader.y || y >= this.reader.y + this.reader.height) return
    return p.doc.tasks.find(task => task.row === row && col >= task.col && col < task.col + 3)
  }

  private point(x?: number, y?: number): void {
    this.pointer = x === undefined || y === undefined ? undefined : { x, y }
    const key = this.pointer ? `${this.panelAt(this.pointer.x, this.pointer.y)}/${this.taskAt(this.pointer.x, this.pointer.y)?.row}` : ""
    if (key === this.pointed) return
    this.pointed = key
    this.requestRender()
  }

  /** Check or uncheck a task in the draft. Saving writes it, as any edit. */
  private toggleTask(task: TaskInfo): void {
    if (this.saving || this.themeSaved) return
    const lines = this.editor.plainText.split("\n")
    const source = lines[task.line]
    const box = source === undefined ? null : TASK_BOX.exec(source)
    if (!source || !box) return
    lines[task.line] = box[1] + (box[2] === " " ? "[x]" : "[ ]") + source.slice(box[0].length)
    this.editor.replaceText(lines.join("\n"))
    this.editor.setCursor(task.line, 0)
    this.edited()
    this.refreshPreview()
  }

  private selectHeading(index: number): void {
    const count = this.reader.preview?.doc.headings.length
    if (!this.outline || !count) return
    this.outline.selected = Math.max(0, Math.min(count - 1, index))
    this.reader.requestRender()
  }

  private jump(index: number): void {
    const p = this.reader.preview
    const heading = p?.doc.headings[index]
    if (!p || !heading) return
    p.focusedLink = -1
    p.scrollTo(heading.row)
    this.outline = undefined
    this.reader.forgetPress()
    this.requestRender()
  }

  private drawDocument(buf: OptimizedBuffer, p: MarkdownPreview, cols: number): boolean {
    const { x, y, width: cells, height } = this.reader
    const c = readerColors(this.accent)
    fill(buf, x, y, cells, height, c.bg)
    let used = 0
    let boxes = 0
    const overlay = this.overlay
    if (this.outline && overlay) {
      const { selected, top } = this.outline
      const first = this.outline.top = Math.max(0, selected - height + 1, Math.min(top, selected, p.doc.headings.length - height))
      for (let i = first; i < Math.min(first + height, p.doc.headings.length); i++) {
        const h = p.doc.headings[i]!
        const row = y + i - first
        const active = i === selected
        const surface = active ? c.code : c.bg
        const indent = Math.min(cols >> 2, 2 * (h.level - 1))
        const tasks = sectionProgress(p.doc, i)
        const badge = !tasks.total ? "" : tasks.done === tasks.total ? "✓" : progressLabel(tasks)
        if (active) fill(buf, x, row, cells, 1, surface)
        text(buf, x + 1 + indent, row, (active ? "› " : "  ") + h.text, cols - indent - (badge ? width(badge) + 2 : 0), active ? c.accent : c.fg, surface, active || h.level === 1)
        if (badge) text(buf, x + 1 + cols - width(badge), row, badge, cols, tasks.done === tasks.total ? c.accent : c.dim, surface)
      }
    } else if (!this.reader.zoomed) {
      const graphic = this.images && this.reader.imagesEnabled()
      const tasks = new Map(p.doc.tasks.map(task => [task.row, task]))
      const languages = new Map(p.doc.fences.flatMap(f => f.row === undefined || f.diagram ? [] : [[f.row, f.language] as const]))
      const hovered = this.pointer && this.taskAt(this.pointer.x, this.pointer.y)
      const levelAt = (row: number) => p.doc.headings.findLast(h => h.row <= row)?.level ?? 0
      for (let r = 0; r < height; r++) {
        const row = p.scroll + r
        const line = p.doc.lines[row]
        if (!line) break
        const parts = line.segments
        const heading = parts.some(part => part.role === "heading") ? levelAt(row) : 0
        // Headings already reserve a rule row. Use those same two rows for
        // larger text, leaving rich headings and link hit targets in cells.
        if (graphic && heading && heading <= 2 && parts.length === 1 && parts[0]!.link === undefined
            && p.doc.lines[row + 1]?.segments[0]?.role === "separator" && r + 1 < height) {
          const label = parts[0]!.text
          if (p.doc.headings.some(h => h.row === row) && width(label) <= cols * 0.72) {
            const title = this.titles[used] ??= new WorkspaceGraphic(this._ctx, this.reader, true)
            if (title.draw(x + 1, y + r, cols, 2, [c.hex.fg, c.hex.dim, heading, label].join("/"), (ctx, w, h) => {
              ctx.fillStyle = c.hex.fg
              ctx.font = font(heading === 1 ? 26 : 20, 700)
              ctx.fillText(label, 0, h / 2 - 2, w)
              ctx.globalAlpha = heading === 1 ? 0.45 : 0.25
              ctx.fillStyle = c.hex.dim
              ctx.fillRect(0, h - 2, w, 1)
            }, c.hex.bg)) {
              used++
              r++
              continue
            }
          }
        }
        const rule = parts[0]?.role === "separator" && p.doc.lines[row - 1]?.segments.some(part => part.role === "heading") ? levelAt(row) : 0
        paintReaderLine(buf, x + 1, y + r, cols, line, c, heading, rule)
        const task = tasks.get(row)
        if (task && task.col + 3 <= cols) {
          const fillRole = line.fills.findLast(f => task.col >= f.from && task.col < f.to)?.role
          const surface = fillRole === "quote" ? c.hex.quote : fillRole === "codeBlock" ? c.hex.code : c.hex.bg
          const look = { done: task.done, hover: task === hovered }
          const box = graphic ? this.boxes[boxes] ??= new WorkspaceGraphic(this._ctx, this.reader, true) : undefined
          if (box?.draw(x + 1 + task.col, y + r, 3, 1, [c.hex.accent, c.hex.dim, look.done, look.hover].join("/"),
            ctx => drawTaskBox(ctx, look.done, c, look.hover), surface)) boxes++
          else paintTaskBox(buf, x + 1 + task.col, y + r, task.done, c, color(surface), look.hover)
        }
        const language = languages.get(row)
        if (language) paintLanguage(buf, x + 1, y + r, line, language, c)
        if (p.focusedLink < 0) continue
        let start = 0
        for (const part of parts) {
          if (part.link === p.focusedLink) text(buf, x + 1 + start, y + r, part.text, cols - start, c.fg, color(theme.selection), true)
          start += width(part.text)
        }
      }
      // Where the view is in a document longer than it.
      const total = p.doc.lines.length
      if (total > height && cells > 2) {
        const size = Math.max(1, Math.round(height * height / total))
        const at = Math.round((height - size) * p.scroll / Math.max(1, total - height))
        for (let r = 0; r < size; r++) buf.drawText("▕", x + cells - 1, y + at + r, c.dim, c.bg)
      }
    }
    for (let i = used; i < this.titles.length; i++) this.titles[i]!.hide()
    for (let i = boxes; i < this.boxes.length; i++) this.boxes[i]!.hide()
    return !overlay
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    super.renderSelf(buf)
    if (this.editor.visible && this.sourceStyle && this.sourceStyle.key !== this.sourceKey()) this.styleSource()
    const enabled = this.images && this.reader.imagesEnabled()
    if (this.reader.visible && this.reader.preview && this.imageSupport !== enabled) {
      this.imageSupport = enabled
      this.markdown.relayoutAll()
    }
    const note = this.confirmation ? t("Save changes to {0} file before leaving this window?", 1) : this.file?.note ?? this.status
    if (this.splitOrigin) {
      const divider = color(currentTheme().workspace["composer.background"] ?? theme.panel)
      const { x, y, width, height } = this.reader
      if (this.width >= 68) fill(buf, x - 1, y, 1, height, divider)
      else fill(buf, x, y - 1, width, 1, divider)
    }
    const p = this.reader.preview
    const area = this.panelArea()
    this.panel = undefined
    let head = false
    if (area && p) {
      const c = readerColors(this.accent)
      const opts = { selected: this.outline?.selected, hover: this.pointer && this.panelAt(this.pointer.x, this.pointer.y), top: this.panelTop }
      const draw = (graphic: boolean) => drawReaderPanel(buf, area.x + 1, area.y, area.w - 1, area.h, p.doc, currentHeading(p.doc, p.scroll), c,
        { ...opts, graphic })
      let drawn = draw(this.images && this.reader.imagesEnabled())
      const { header } = drawn
      if (header.rows) {
        head = this.panelHead.draw(area.x + 1, area.y, area.w - 1, header.rows, JSON.stringify([header, c.hex]),
          (ctx, w) => drawPanelHeader(ctx, w, header, c), c.hex.bg)
        if (!head) drawn = draw(false)
      }
      this.panelTop = drawn.top
      this.panel = { x: area.x, y: area.y, w: area.w, rows: drawn.rows }
    }
    if (!head) this.panelHead.hide()
    const actions = this.actions()
    const outline = !!this.outline || !!area
    const selected = this.confirmation?.selected ?? (outline ? actions.indexOf("outline") : this.splitOrigin ? actions.indexOf("split") : this.besideChat ? actions.indexOf("chat") : -1)
    const tasks = p && !this.file && !this.themeSaved && p.doc.tasks.length ? progress(p.doc.tasks) : undefined
    const detail = tasks ? `${t("Tasks")} ${progressLabel(tasks)}` : ""
    this.toolbar.draw(buf, actions, this.fileName, this.dirty, selected, printable(note), detail)
  }
}
