// The workbench's debug side: starts sessions (with inputs and trust
// asked first), runs the debug commands, keeps the RUN AND DEBUG view and
// the DEBUG CONSOLE up to date, and tells the editor what to draw.

import type {
  BufferState,
  DebugAction,
  DebugConfiguration,
  DebugRunInTerminalParams,
  DebugState,
  HoverResult,
  VariableInput,
} from "@vstui/protocol"
import { basename } from "node:path"
import type { DebugIntent } from "./debug-commands"
import { DebugConsoleContent, DebugConsoleModel } from "./debug-console"
import { DebugViewModel, type DebugViewIntent } from "./debug-model"
import { width } from "./draw"
import type { PickRequest } from "./extensions/service"
import type { LanguageProvider } from "./language-providers"
import type { PickerItem } from "./picker"
import type { RpcClient } from "./rpc"
import type { CommandSpec } from "./terminal-ui"

/** What debugging needs from the workbench. */
export interface DebugHost {
  /** Runs a task in the workbench's queue. */
  run(task: () => Promise<void>): void
  flash(text: string, error: boolean): void
  /** A list in the picker, from a queued task. */
  pick(placeholder: string, items: PickerItem[], accept: (index: number) => Promise<void>): void
  /** A question in the picker, asked from outside the queue. */
  ask(request: PickRequest): Promise<number[] | string | null>
  tab(): BufferState | null
  /** Opens a file with a range of a 0-based line selected, and focuses the editor. */
  openAt(path: string, line: number, start: number, end: number): Promise<void>
  openFile(path: string): Promise<void>
  /** Shows the DEBUG CONSOLE; `focus` gives it the keys. */
  showConsole(focus: boolean): void
  /** Shows the RUN AND DEBUG view; `focus` gives it the keys. */
  showView(focus: boolean): void
  /** Asks to trust the folder; `after` runs once it is trusted. */
  askTrust(after: () => Promise<void>): void
  runInTerminal(spec: CommandSpec): Promise<{ id: number }>
}

/** A breakpoint or the stopped line, as the editor's gutter draws it. */
export type BreakpointMark = { enabled: boolean; verified: boolean; log: boolean; condition: boolean }
export type EditorDebug = {
  breakpoints: Map<number, BreakpointMark>
  /** The line of the selected frame, 1-based; `top` when it is where the program stopped. */
  stopped: { line: number; top: boolean } | null
  debugging: boolean
}

const CONTROLS: Partial<Record<DebugIntent, DebugAction>> = {
  continue: "continue",
  pause: "pause",
  stepOver: "next",
  stepInto: "stepIn",
  stepOut: "stepOut",
}

/**
 * The terminal an adapter's `runInTerminal` asks for, in the shape
 * `Workbench.runInTerminal` takes. The one place to change when it takes
 * more: debugging wants `reveal: "always", focus: false, reuse: true`, and
 * env values of `null` to unset variables (today they are left out).
 */
export function terminalSpec(p: DebugRunInTerminalParams, configName: string): CommandSpec {
  const env = Object.fromEntries(Object.entries(p.env).filter((e): e is [string, string] => e[1] !== null))
  return { command: p.args, name: p.title ?? `Debug: ${configName}`, cwd: p.cwd, env }
}

/** The expression at a column of a line: a name with the names before it
 * joined by dots, such as `p.y` (as the server's hover does). */
export function expressionAt(line: string, col: number): string | null {
  const chars = [...line]
  const word = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_]/u.test(c)
  let end = Math.min(col, chars.length)
  while (word(chars[end])) end++
  let start = Math.min(col, chars.length)
  while (start > 0 && (word(chars[start - 1]) || chars[start - 1] === ".")) start--
  const text = chars.slice(start, end).join("").replace(/^\.+|\.+$/g, "")
  return text && !/^\d/.test(text) ? text : null
}

const option = (label: string): { label: string } => ({ label })

export class DebugUi {
  state: DebugState = { session: null, threads: [], threadId: null, frames: [], frameId: null, scopes: [], watches: [], breakpoints: [], stop: 0 }
  readonly model = new DebugViewModel()
  readonly console = new DebugConsoleModel()
  readonly consoleContent = new DebugConsoleContent(this.console)
  /** The configuration of the session that runs, for its `postDebugTask`. */
  private running: DebugConfiguration | null = null

  constructor(
    private readonly rpc: RpcClient,
    private readonly host: DebugHost,
  ) {
    rpc.on("debug/state", (params) => host.run(async () => this.onState(params)))
    rpc.on("debug/output", (params) =>
      host.run(async () => {
        this.console.append(params.category, params.output)
        if (params.category === "important") host.flash(params.output.trim(), !/exit code 0\.$/.test(params.output.trim()))
      }),
    )
    rpc.on("debug/runInTerminal", (params) => host.run(async () => this.runInTerminal(params)))
  }

  /** Reads the breakpoints, watches and configurations at start. */
  async load(): Promise<void> {
    this.onState(await this.rpc.call("debug/getState", {}))
    await this.loadConfigurations()
  }

  /** Reads launch.json again; an error in it shows once per read. */
  async loadConfigurations(): Promise<void> {
    const result = await this.rpc.call("debug/configurations", {})
    this.model.setConfigurations(result.configurations)
    if (result.errors[0]) this.host.flash(result.errors[0], true)
  }

  get debugging(): boolean {
    return this.state.session !== null
  }

  private onState(state: DebugState): void {
    const before = this.state
    this.state = state
    this.model.setState(state)
    this.fetchMissing()
    if (before.session && !state.session) this.afterSession()
    const session = state.session
    if (session?.state === "stopped" && state.stop !== before.stop) {
      // A new stop: show where, as VS Code does (`debug.openDebug`: on a break).
      this.host.showView(false)
      void this.reveal()
    }
  }

  /** Opens the selected frame's file at its line. */
  private async reveal(): Promise<void> {
    const frame = this.state.frames.find((f) => f.id === this.state.frameId)
    if (!frame?.path) return
    const col = Math.max(0, frame.column - 1)
    this.host.run(() => this.host.openAt(frame.path!, Math.max(0, frame.line - 1), col, col))
  }

  /** Asks for the children of expanded nodes that the view lacks. */
  private fetchMissing(): void {
    for (const reference of this.model.missing()) this.fetch(reference)
  }

  private fetch(reference: number): void {
    void this.rpc
      .call("debug/variables", { reference })
      .then((result) => this.host.run(async () => this.model.setChildren(reference, result.variables)))
      .catch(() => this.host.run(async () => this.model.setChildren(reference, [])))
  }

  /** postDebugTask: tasks come with a later stage of vstui. */
  private afterSession(): void {
    const config = this.running
    this.running = null
    if (config?.postDebugTask) this.host.flash(`postDebugTask "${config.postDebugTask}" did not run: vstui cannot run tasks yet.`, true)
  }

  /** Before a launch: preLaunchTask cannot run yet, so the person chooses
   * to debug anyway or not (as VS Code asks when a task fails). */
  private async beforeLaunch(config: DebugConfiguration): Promise<boolean> {
    if (!config.preLaunchTask) return true
    const answer = await this.host.ask({
      kind: "items",
      title: null,
      placeholder: `preLaunchTask "${config.preLaunchTask}" cannot run: vstui cannot run tasks yet.`,
      items: [option("Debug Anyway"), option("Abort")],
      canPickMany: false,
    })
    return Array.isArray(answer) && answer[0] === 0
  }

  async command(intent: DebugIntent): Promise<void> {
    const control = CONTROLS[intent]
    if (control) return this.control(control)
    const tab = this.host.tab()
    switch (intent) {
      case "start":
        await this.loadConfigurations()
        return this.start(this.model.config(), tab)
      case "selectAndStart":
        return this.selectAndStart(tab)
      case "stop":
        await this.rpc.call("debug/stop", {})
        return
      case "restart":
        await this.rpc.call("debug/restart", {})
        return
      case "toggleBreakpoint":
        if (!tab || tab.isVirtual) return this.host.flash("Breakpoints need a file that is saved on disk.", false)
        await this.rpc.call("debug/toggleBreakpoint", { path: tab.path, line: tab.cursorLine })
        return
      case "conditionalBreakpoint":
      case "logPoint":
        return this.editBreakpoint(tab, intent === "logPoint")
      case "removeAllBreakpoints":
        await this.rpc.call("debug/removeAllBreakpoints", {})
        return
      case "enableAllBreakpoints":
      case "disableAllBreakpoints":
        for (const b of this.state.breakpoints) {
          const enabled = intent === "enableAllBreakpoints"
          if (b.enabled !== enabled) await this.rpc.call("debug/enableBreakpoint", { id: b.id, enabled })
        }
        return
      case "addToWatch":
        return this.addToWatch(tab)
      case "showView":
        await this.loadConfigurations()
        return this.host.showView(true)
      case "toggleRepl":
        return this.host.showConsole(true)
      case "configure":
        return this.configure()
      case "showHover":
        // The workbench shows the hover; the debug provider adds the value.
        return
    }
  }

  private async control(action: DebugAction): Promise<void> {
    await this.rpc.call("debug/control", { action })
  }

  /** Debug: Open launch.json; it is made with examples when there is none. */
  async configure(): Promise<void> {
    const file = await this.rpc.call("debug/openLaunchJson", {})
    await this.host.openFile(file.path)
    if (file.created) this.host.flash(`Created ${basename(file.path)} with example configurations: edit one, then press F5.`, false)
  }

  /** Lists the configurations to start one; the choice stays selected. */
  private async selectAndStart(tab: BufferState | null): Promise<void> {
    await this.loadConfigurations()
    const configs = this.model.configurations
    const items: PickerItem[] = configs.map((c, i) => ({ id: String(i), label: c.name, labelMatches: [], detail: c.source }))
    items.push({ id: "add", label: "Add Configuration...", labelMatches: [] })
    this.host.pick("Select and start debug configuration", items, async (index) => {
      const config = configs[index]
      if (!config) return this.configure()
      this.model.configIndex = index
      await this.start(config, tab)
    })
  }

  /** Starts a configuration. The questions it may need (preLaunchTask,
   * inputs, trust) wait for answers outside the queue. */
  private async start(config: DebugConfiguration | null, tab: BufferState | null): Promise<void> {
    if (!config) {
      this.host.flash("Add a configuration to launch.json, then press F5 to start it.", false)
      return this.configure()
    }
    const index = this.model.configurations.indexOf(config)
    const bufferId = tab && !tab.isVirtual ? tab.bufferId : null
    void this.launch(config, index, bufferId).catch((e: unknown) =>
      this.host.run(async () => this.host.flash(e instanceof Error ? e.message : String(e), true)),
    )
  }

  private async launch(config: DebugConfiguration, index: number, bufferId: number | null): Promise<void> {
    if (!(await this.beforeLaunch(config))) return
    const inputs: Record<string, string> = {}
    for (;;) {
      const result = await this.rpc.call("debug/start", { index, name: config.name, bufferId, inputs })
      if (result.kind === "started") {
        this.running = config
        return this.host.run(async () => this.host.showConsole(false))
      }
      if (result.kind === "untrusted") {
        return this.host.run(async () => this.host.askTrust(async () => void this.launch(config, index, bufferId)))
      }
      for (const input of result.inputs) {
        const value = await this.askInput(input)
        if (value === null) return
        inputs[input.id] = value
      }
    }
  }

  /** One `${input:…}` value: a line to type, or a choice. Null when the
   * person closed the question. */
  private async askInput(input: VariableInput): Promise<string | null> {
    if (input.kind === "pickString") {
      const items = input.options.map((o) => ({ label: o.label, description: o.label !== o.value ? o.value : undefined }))
      const answer = await this.host.ask({ kind: "items", title: null, placeholder: input.description, items, canPickMany: false })
      return Array.isArray(answer) && answer[0] !== undefined ? (input.options[answer[0]]?.value ?? null) : null
    }
    const answer = await this.host.ask({
      kind: "input",
      title: null,
      prompt: input.description,
      placeholder: null,
      value: input.default ?? "",
      password: input.password,
      message: null,
    })
    return typeof answer === "string" ? answer : null
  }

  /** A conditional breakpoint or a logpoint at the cursor's line. */
  private async editBreakpoint(tab: BufferState | null, log: boolean): Promise<void> {
    if (!tab || tab.isVirtual) return this.host.flash("Breakpoints need a file that is saved on disk.", false)
    const path = tab.path
    const line = tab.cursorLine
    const old = this.state.breakpoints.find((b) => b.path === path && b.line === line)
    const prompt = log
      ? "Message to log when the breakpoint is hit. Expressions within {} are interpolated. Enter to accept, Escape to cancel."
      : "Break when the expression is true. Enter to accept, Escape to cancel."
    void this.host
      .ask({ kind: "input", title: null, prompt, placeholder: null, value: (log ? old?.logMessage : old?.condition) ?? "", password: false, message: null })
      .then((answer) => {
        if (typeof answer !== "string") return
        const text = answer.trim() || null
        const params = log
          ? { path, line, condition: old?.condition ?? null, hitCondition: old?.hitCondition ?? null, logMessage: text }
          : { path, line, condition: text, hitCondition: old?.hitCondition ?? null, logMessage: old?.logMessage ?? null }
        this.host.run(async () => void (await this.rpc.call("debug/setBreakpoint", params)))
      })
  }

  /** Debug: Add to Watch: the selection, or the expression at the cursor. */
  private async addToWatch(tab: BufferState | null): Promise<void> {
    const cursor = tab?.frame.cursors.find((c) => c.primary)
    const line = cursor ? tab?.frame.lines[cursor.row] : undefined
    if (!cursor || !line) return
    const selection = line.selections.find((s) => s.end > s.start)
    const expression = selection ? cells(line.text, selection.start, selection.end).trim() : expressionAt(line.text, cursor.col)
    if (!expression) return this.host.flash("There is no expression at the cursor.", false)
    await this.rpc.call("debug/setWatches", { expressions: [...this.state.watches.map((w) => w.expression), expression] })
    this.host.showView(false)
  }

  /** What a key or click in the RUN AND DEBUG view asks for. */
  async onView(intent: DebugViewIntent): Promise<"close" | null> {
    switch (intent.kind) {
      case "close":
        return "close"
      case "start":
        await this.command("start")
        return null
      case "selectAndStart":
        await this.selectAndStart(this.host.tab())
        return null
      case "configure":
        await this.configure()
        return null
      case "fetch":
        this.fetch(intent.reference)
        return null
      case "frame":
        await this.rpc.call("debug/selectFrame", { frameId: intent.frame.id })
        if (intent.frame.path) {
          const col = Math.max(0, intent.frame.column - 1)
          await this.host.openAt(intent.frame.path, Math.max(0, intent.frame.line - 1), col, col)
        }
        return null
      case "openBreakpoint":
        await this.host.openAt(intent.breakpoint.path, intent.breakpoint.line - 1, 0, 0)
        return null
      case "enableBreakpoint":
        await this.rpc.call("debug/enableBreakpoint", { id: intent.id, enabled: intent.enabled })
        return null
      case "removeBreakpoint":
        await this.rpc.call("debug/removeBreakpoint", { id: intent.id })
        return null
      case "setWatches":
        await this.rpc.call("debug/setWatches", { expressions: intent.expressions })
        return null
      case "setValue":
        this.setValue(intent.reference, intent.variable.name, intent.variable.value)
        return null
    }
  }

  /** Asks for a variable's new value, then sets it. */
  private setValue(reference: number, name: string, value: string): void {
    void this.host
      .ask({ kind: "input", title: null, prompt: `New value of ${name}`, placeholder: null, value, password: false, message: null })
      .then((answer) => {
        if (typeof answer !== "string") return
        void this.rpc
          .call("debug/setVariable", { reference, name, value: answer })
          .then(() => this.host.run(async () => this.model.refresh()))
          .catch((e: unknown) => this.host.run(async () => this.host.flash(e instanceof Error ? e.message : String(e), true)))
      })
  }

  /** The DEBUG CONSOLE's line: evaluates it in the selected frame. */
  async evaluate(expression: string): Promise<void> {
    try {
      const result = await this.rpc.call("debug/evaluate", { expression, context: "repl" })
      this.console.append("result", `${result.result}\n`)
    } catch (e) {
      this.console.append("stderr", `${e instanceof Error ? e.message : String(e)}\n`)
    }
  }

  /** The adapter's `runInTerminal`: runs the program in a terminal of the panel. */
  private async runInTerminal(p: DebugRunInTerminalParams): Promise<void> {
    const name = this.state.session?.name ?? "Debug"
    let error: string | null = null
    try {
      await this.host.runInTerminal(terminalSpec(p, name))
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    }
    await this.rpc.call("debug/runInTerminalDone", { id: p.id, error }).catch(() => {})
  }

  /** The hover's value while the program is stopped. */
  hoverProvider(): LanguageProvider {
    return {
      hover: async (tab, at): Promise<HoverResult | null> => {
        if (this.state.session?.state !== "stopped" || tab.isVirtual) return null
        const found = await this.rpc.call("debug/hover", at ? { bufferId: tab.bufferId, at } : { bufferId: tab.bufferId }).catch(() => null)
        return found ? { text: `${found.expression} = ${found.result}`, markdown: false } : null
      },
    }
  }

  /** Breakpoints and the stopped line of a tab's file. */
  editorDebug(tab: BufferState | null): EditorDebug {
    const breakpoints = new Map<number, BreakpointMark>()
    const debugging = this.debugging
    if (!tab) return { breakpoints, stopped: null, debugging }
    for (const b of this.state.breakpoints) {
      if (b.path !== tab.path) continue
      breakpoints.set(b.line, { enabled: b.enabled, verified: b.verified, log: b.logMessage !== null, condition: b.condition !== null || b.hitCondition !== null })
    }
    const frame = this.state.frames.find((f) => f.id === this.state.frameId)
    const stopped = this.state.session?.state === "stopped" && frame?.path === tab.path ? { line: frame.line, top: frame.id === this.state.frames[0]?.id } : null
    return { breakpoints, stopped, debugging }
  }

  /** The editor's gutter was clicked at a line: toggles its breakpoint. */
  async gutterClick(tab: BufferState, line: number): Promise<void> {
    if (tab.isVirtual) return
    await this.rpc.call("debug/toggleBreakpoint", { path: tab.path, line })
  }
}

/** The chars of a line between two cells. */
function cells(line: string, start: number, end: number): string {
  let col = 0
  let out = ""
  for (const ch of line) {
    if (col >= start && col < end) out += ch
    col += width(ch)
  }
  return out
}
