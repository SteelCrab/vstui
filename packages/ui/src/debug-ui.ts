// The workbench's debug side: starts sessions (with inputs and trust
// asked first), runs the debug commands, keeps the RUN AND DEBUG view and
// the DEBUG CONSOLE up to date, and tells the editor what to draw.

import type {
  BufferState,
  DebugAction,
  DebugConfiguration,
  DebugOutputParams,
  DebugRunInTerminalParams,
  DebugStartParams,
  DebugStartResult,
  DebugState,
  HoverResult,
  VariableInput,
} from "@vstui/protocol"
import { basename } from "node:path"
import type { DebugIntent } from "./debug-commands"
import { DebugConsoleContent, DebugConsoleModel } from "./debug-console"
import { DebugViewModel, type DebugViewIntent } from "./debug-model"
import { width } from "./draw"
import { t } from "./l10n"
import type { PickRequest } from "./extensions/service"
import type { LanguageProvider } from "./language-providers"
import type { PickerItem } from "./picker"
import type { RpcClient } from "./rpc"
import type { DebugTaskResult } from "./tasks-ui"
import type { TaskTerminalSpec } from "./workbench"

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
  runInTerminal(spec: TaskTerminalSpec): Promise<{ id: number }>
  /** Runs a configuration's task (`TasksUi.runForDebug`). It waits for the
   * queue: never await it inside a queued task. */
  runTask(label: string): Promise<DebugTaskResult>
  /** Tasks: Configure Task, from outside the queue. */
  configureTasks(): Promise<void>
  /** Shows the PROBLEMS panel. */
  showProblems(): void
}

/** A session's tasks, their variables resolved. */
type SessionTasks = { preLaunch: string | null; postDebug: string | null; preRestart: string | null; postRestart: string | null }

/** `debug.onTaskErrors`, as VS Code. */
type OnTaskErrors = "debugAnyway" | "showErrors" | "prompt" | "abort"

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

/** The terminal an adapter's `runInTerminal` asks for, as VS Code opens
 * it: shown but not focused, the ended terminal of the same name reused,
 * and env values of `null` unsetting variables. */
export function terminalSpec(p: DebugRunInTerminalParams, configName: string): TaskTerminalSpec {
  return { command: p.args, name: p.title ?? t("Debug: {0}", configName), cwd: p.cwd, env: p.env, reveal: "always", focus: false, reuse: true }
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

/** Output is added to the console at most this often. */
const OUTPUT_FRAME_MS = 16
/** Important output flashes at most this often. */
const FLASH_GAP_MS = 1000

export class DebugUi {
  /** Output not added to the console yet, and the timer that adds it. */
  private output: DebugOutputParams[] = []
  private outputTimer: ReturnType<typeof setTimeout> | null = null
  private flashedAt = -Infinity
  state: DebugState = { session: null, threads: [], threadId: null, frames: [], frameId: null, scopes: [], watches: [], breakpoints: [], stop: 0 }
  readonly model = new DebugViewModel()
  readonly console = new DebugConsoleModel()
  readonly consoleContent = new DebugConsoleContent(this.console)
  /** The tasks of the session that runs: Restart runs them (see
   * `restartTasks`), and its `postDebugTask` runs when it ends. */
  private tasks: SessionTasks | null = null
  /** Counts the Stop commands: a restart whose tasks ran across one does not come. */
  private stops = 0

  constructor(
    private readonly rpc: RpcClient,
    private readonly host: DebugHost,
  ) {
    rpc.on("debug/state", (params) => host.run(async () => this.onState(params)))
    rpc.on("debug/output", (params) => {
      this.output.push(params)
      this.outputTimer ??= setTimeout(() => {
        this.outputTimer = null
        host.run(async () => this.addOutput())
      }, OUTPUT_FRAME_MS)
    })
    rpc.on("debug/runInTerminal", (params) => host.run(async () => this.runInTerminal(params)))
  }

  /** Adds the output that came since the last frame. Important output
   * flashes, at most once a second. */
  private addOutput(): void {
    const output = this.output
    this.output = []
    for (const p of output) this.console.append(p.category, p.output)
    const important = output.findLast((p) => p.category === "important")?.output.trim().split("\n").at(-1)
    const now = Date.now()
    if (important && now - this.flashedAt >= FLASH_GAP_MS) {
      this.flashedAt = now
      this.host.flash(important, !/exit code 0\.$/.test(important))
    }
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
    const generation = this.model.generation
    void this.rpc
      .call("debug/variables", { reference })
      .then((result) => this.host.run(async () => this.model.setChildren(reference, result.variables, generation)))
      .catch(() => this.host.run(async () => this.model.setChildren(reference, [], generation)))
  }

  /** The session ended: its `postDebugTask` runs, not waited for; a
   * failure only flashes (the task runner says it). Called in the queue. */
  private afterSession(): void {
    const label = this.tasks?.postDebug
    this.tasks = null
    if (label) void this.runUnjudged(label)
  }

  /** Runs a task whose outcome does not stop anything: a missing one
   * flashes, a failed one too (the task runner says it). */
  private async runUnjudged(label: string): Promise<void> {
    const result = await this.host.runTask(label)
    if (result.kind === "notFound") this.host.run(async () => this.host.flash(t("Could not find the task '{0}'.", label), true))
  }

  /** Restart's tasks, in the order of VS Code's restartSession: the
   * preRestartTask and postDebugTask run, each after the last ended; then
   * the preLaunchTask and postRestartTask are judged as a launch judges its
   * preLaunchTask, and one that does not succeed stops the restart. Called
   * outside the queue. */
  private async restartTasks(tasks: SessionTasks): Promise<boolean> {
    for (const label of [tasks.preRestart, tasks.postDebug]) if (label) await this.runUnjudged(label)
    for (const label of [tasks.preLaunch, tasks.postRestart]) if (label && !(await this.preLaunch(label))) return false
    return true
  }

  /** Runs a `preLaunchTask` (or Restart's `postRestartTask`) and judges
   * it as VS Code's debug task runner does: true to go on. An exit code of 0 is success; errors from its
   * problem matchers, a failing code or an end without one follow
   * `debug.onTaskErrors`. Called outside the queue. */
  private async preLaunch(label: string): Promise<boolean> {
    const result = await this.host.runTask(label)
    if (result.kind === "cancelled") return false
    if (result.kind === "notFound") {
      const answer = await this.question(t("Could not find the task '{0}'.", label), [t("Debug Anyway"), t("Configure Task"), t("Cancel")])
      if (answer === 1) await this.host.configureTasks()
      return answer === 0
    }
    const { code, errors = 0 } = result.outcome
    if (code === 0 || (errors === 0 && result.outcome.ok)) return true
    const onErrors = await this.onTaskErrors()
    if (onErrors === "debugAnyway") return true
    if (onErrors === "abort") return false
    if (onErrors === "prompt") {
      const name = result.label
      const message =
        errors > 1
          ? t("Errors exist after running preLaunchTask '{0}'.", name)
          : errors === 1
            ? t("Error exists after running preLaunchTask '{0}'.", name)
            : typeof code === "number"
              ? t("The preLaunchTask '{0}' terminated with exit code {1}.", name, code)
              : t("The preLaunchTask '{0}' terminated.", name)
      const answer = await this.question(message, [t("Debug Anyway"), t("Show Errors"), t("Abort")])
      if (answer === 0) return true
      if (answer !== 1) return false
    }
    this.host.run(async () => this.host.showProblems())
    return false
  }

  /** A question with buttons, as VS Code's dialog: the index chosen, or
   * null when it was closed. */
  private async question(placeholder: string, buttons: string[]): Promise<number | null> {
    const answer = await this.host.ask({ kind: "items", title: null, placeholder, items: buttons.map(option), canPickMany: false })
    return Array.isArray(answer) ? (answer[0] ?? null) : null
  }

  private async onTaskErrors(): Promise<OnTaskErrors> {
    const state = await this.rpc.call("settings/get", {}).catch(() => null)
    const value = state?.effective["debug.onTaskErrors"]
    return value === "debugAnyway" || value === "showErrors" || value === "abort" ? value : "prompt"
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
        this.stops++
        await this.rpc.call("debug/stop", {})
        return
      case "restart": {
        // The session's tasks run first (see `restartTasks`); outside the
        // queue, as a task waits for it.
        const tasks = this.tasks
        if (!tasks || Object.values(tasks).every((label) => !label)) return void (await this.rpc.call("debug/restart", {}))
        const stops = this.stops
        void this.restartTasks(tasks)
          .then(async (go) => {
            // A Stop while the tasks ran, or the session's end, cancels the
            // restart, as VS Code then has no session to restart.
            if (go && this.stops === stops && this.tasks === tasks) await this.rpc.call("debug/restart", {})
          })
          .catch((e: unknown) => this.host.run(async () => this.host.flash(e instanceof Error ? e.message : String(e), true)))
        return
      }
      case "toggleBreakpoint":
        if (!tab || tab.isVirtual) return this.host.flash(t("Breakpoints need a file that is saved on disk."), false)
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
    if (file.created) this.host.flash(t("Created {0} with example configurations: edit one, then press F5.", basename(file.path)), false)
  }

  /** Lists the configurations to start one; the choice stays selected. */
  private async selectAndStart(tab: BufferState | null): Promise<void> {
    await this.loadConfigurations()
    const configs = this.model.configurations
    const items: PickerItem[] = configs.map((c, i) => ({ id: String(i), label: c.name, labelMatches: [], detail: c.source }))
    items.push({ id: "add", label: t("Add Configuration..."), labelMatches: [] })
    this.host.pick(t("Select and start debug configuration"), items, async (index) => {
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
      this.host.flash(t("Add a configuration to launch.json, then press F5 to start it."), false)
      return this.configure()
    }
    const index = this.model.configurations.indexOf(config)
    const bufferId = tab && !tab.isVirtual ? tab.bufferId : null
    this.launchAside(config, index, bufferId)
  }

  /** Runs `launch` outside the queue; its error is flashed. */
  private launchAside(config: DebugConfiguration, index: number, bufferId: number | null): void {
    void this.launch(config, index, bufferId).catch((e: unknown) =>
      this.host.run(async () => this.host.flash(e instanceof Error ? e.message : String(e), true)),
    )
  }

  /** Trust, then inputs, then the preLaunchTask, then the adapter: the
   * server says which comes next. */
  private async launch(config: DebugConfiguration, index: number, bufferId: number | null): Promise<void> {
    const inputs: Record<string, string> = {}
    let preLaunch: string | null = null
    for (;;) {
      const params: DebugStartParams = { index, name: config.name, bufferId, inputs, preLaunchTaskDone: preLaunch !== null }
      const result: DebugStartResult = await this.rpc.call("debug/start", params)
      if (result.kind === "started") {
        this.tasks = {
          preLaunch,
          postDebug: result.postDebugTask ?? null,
          preRestart: result.preRestartTask ?? null,
          postRestart: result.postRestartTask ?? null,
        }
        return this.host.run(async () => this.host.showConsole(false))
      }
      if (result.kind === "untrusted") {
        return this.host.run(async () => this.host.askTrust(async () => this.launchAside(config, index, bufferId)))
      }
      if (result.kind === "preLaunchTask") {
        if (!(await this.preLaunch(result.label))) return
        preLaunch = result.label
        continue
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
    if (!tab || tab.isVirtual) return this.host.flash(t("Breakpoints need a file that is saved on disk."), false)
    const path = tab.path
    const line = tab.cursorLine
    const old = this.state.breakpoints.find((b) => b.path === path && b.line === line)
    const prompt = log
      ? t("Message to log when the breakpoint is hit. Expressions within {} are interpolated. Enter to accept, Escape to cancel.")
      : t("Break when the expression is true. Enter to accept, Escape to cancel.")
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
    if (!expression) return this.host.flash(t("There is no expression at the cursor."), false)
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
      .ask({ kind: "input", title: null, prompt: t("New value of {0}", name), placeholder: null, value, password: false, message: null })
      .then((answer) => {
        if (typeof answer !== "string") return
        void this.rpc
          .call("debug/setVariable", { reference, name, value: answer })
          .then(() => this.host.run(async () => this.model.refresh()))
          .catch((e: unknown) => this.host.run(async () => this.host.flash(e instanceof Error ? e.message : String(e), true)))
      })
  }

  /** The DEBUG CONSOLE's line: evaluates it in the selected frame. The
   * answer is added when it comes: an expression that runs long blocks
   * no key. */
  evaluate(expression: string): void {
    void this.rpc.call("debug/evaluate", { expression, context: "repl" }).then(
      (result) => this.host.run(async () => this.console.append("result", `${result.result}\n`)),
      (e: unknown) => this.host.run(async () => this.console.append("stderr", `${e instanceof Error ? e.message : String(e)}\n`)),
    )
  }

  /** The adapter's `runInTerminal`: runs the program in a terminal of the panel. */
  private async runInTerminal(p: DebugRunInTerminalParams): Promise<void> {
    const name = this.state.session?.name ?? t("Debug")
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
