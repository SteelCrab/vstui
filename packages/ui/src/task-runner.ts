// Runs tasks as VS Code does: dependencies first (all at once, or one
// after another), then the task's command in a terminal of its own. Its
// output goes through the task's problem matchers into the PROBLEMS list;
// a watch task (`isBackground`) counts as ready when its matcher says a run
// ended. The server resolves each command; the terminal comes from one
// adapter function, so tests give a fake one.

import type { ExternalDiagnostic, TaskInfo, TasksListResult, TasksResolveResult, VariableInput } from "@vstui/protocol"
import { MatcherRegistry, OutputLines, type Matcher } from "./problem-matchers"

/** What a task's terminal runs. */
export type TaskTerminalSpec = {
  command: string[]
  name: string
  cwd?: string
  env?: Record<string, string>
  /** Every output chunk of the program, in order. */
  onOutput: (data: string) => void
}

/** Starts a program in a new terminal of the panel; `exited` resolves with
 * its exit code, or null when it was killed. */
export type TaskTerminal = (spec: TaskTerminalSpec) => Promise<{ id: number; exited: Promise<number | null> }>

export interface TaskHost {
  readonly root: string
  list(): Promise<TasksListResult>
  /** Resolves a task's command with the `${input:…}` values so far. */
  resolve(label: string, inputs: Record<string, string>): Promise<TasksResolveResult>
  /** Asks for an input's value; null when the person cancels. */
  askInput(input: VariableInput): Promise<string | null>
  terminal: TaskTerminal
  /** Stops a task's program. */
  kill(terminalId: number): Promise<void>
  setDiagnostics(source: string, path: string, diagnostics: ExternalDiagnostic[]): Promise<void>
  message(text: string, error: boolean): void
  /** The running tasks changed. */
  changed(): void
}

/** How a task run ended: it succeeded (or a watcher got ready), failed,
 * or did not start. */
export type TaskOutcome = { ok: boolean; code?: number | null; message?: string }

/** A task whose program runs. */
export class RunningTask {
  terminalId = -1
  /** A watcher finished its first run; a task, its program. */
  ready = false
  terminated = false
  /** Resolves when the program ends. */
  readonly done: Promise<TaskOutcome>
  /** Resolves when it is ready: when it ends, or a watcher's run ends. */
  readonly readied: Promise<TaskOutcome>
  private finish!: (o: TaskOutcome) => void
  private becomeReady!: (o: TaskOutcome) => void

  constructor(readonly info: TaskInfo) {
    this.done = new Promise((resolve) => (this.finish = resolve))
    this.readied = new Promise((resolve) => (this.becomeReady = resolve))
  }

  markReady(outcome: TaskOutcome): void {
    this.ready = true
    this.becomeReady(outcome)
  }

  end(outcome: TaskOutcome): void {
    this.markReady(outcome)
    this.finish(outcome)
  }
}

/** The diagnostics source of a task's problems. */
export const taskSource = (label: string) => `task:${label}`

export class TaskRunner {
  readonly registry = new MatcherRegistry()
  /** By label. */
  readonly running = new Map<string, RunningTask>()
  /** The task Rerun Last Task runs. */
  last: string | null = null
  /** The files each task reported problems for, to clear them. */
  private reported = new Map<string, Set<string>>()

  constructor(private readonly host: TaskHost) {}

  /** Runs a task and what it depends on. Resolves when it ended, or a
   * watcher is ready. */
  async run(label: string): Promise<TaskOutcome> {
    let list: TasksListResult
    try {
      list = await this.host.list()
    } catch (e) {
      return this.fail(messageOf(e))
    }
    if (!list.tasks.some((t) => t.label === label)) return this.fail(`There is no task "${label}".`)
    if (this.running.has(label)) {
      const message = `The task "${label}" is already running. Terminate or restart it first.`
      this.host.message(message, false)
      return { ok: false, message }
    }
    this.last = label
    return this.runWithDependencies(label, list.tasks, [])
  }

  private fail(message: string): TaskOutcome {
    this.host.message(message, true)
    return { ok: false, message }
  }

  private async runWithDependencies(label: string, tasks: TaskInfo[], path: string[]): Promise<TaskOutcome> {
    if (path.includes(label)) return this.fail(`The tasks depend on each other: ${[...path, label].join(" -> ")}.`)
    const task = tasks.find((t) => t.label === label)
    if (!task) return this.fail(`There is no task "${label}"${path.length ? ` (a dependency of "${path[path.length - 1]}")` : ""}.`)
    const running = this.running.get(label)
    // A watcher that runs already is reused; a task that runs is waited for.
    if (running) return running.readied
    const inner = [...path, label]
    const deps = task.dependsOn
    if (task.dependsInSequence) {
      for (const dep of deps) {
        const outcome = await this.runWithDependencies(dep, tasks, inner)
        if (!outcome.ok) return this.dependencyFailed(label, dep, outcome)
      }
    } else {
      const outcomes = await Promise.all(deps.map((dep) => this.runWithDependencies(dep, tasks, inner)))
      const failed = outcomes.findIndex((o) => !o.ok)
      if (failed >= 0) return this.dependencyFailed(label, deps[failed]!, outcomes[failed]!)
    }
    return this.start(task)
  }

  private dependencyFailed(label: string, dep: string, outcome: TaskOutcome): TaskOutcome {
    const message = `The task "${label}" did not run: its dependency "${dep}" failed.`
    if (outcome.message === undefined || !outcome.message.includes("did not run")) this.host.message(message, true)
    return { ok: false, code: outcome.code, message }
  }

  /** Resolves the task's command, asking for inputs, and runs it. */
  private async start(task: TaskInfo): Promise<TaskOutcome> {
    const inputs: Record<string, string> = {}
    let resolved: TasksResolveResult
    for (;;) {
      try {
        resolved = await this.host.resolve(task.label, inputs)
      } catch (e) {
        return this.fail(messageOf(e))
      }
      if (resolved.inputs.length === 0) break
      for (const input of resolved.inputs) {
        const value = await this.host.askInput(input)
        if (value === null) return { ok: false, message: "cancelled" }
        inputs[input.id] = value
      }
    }
    const command = resolved.command
    // A task with only dependencies is done when they are.
    if (!command) return { ok: true }
    const { matchers, errors } = this.registry.compile(task.problemMatchers, this.host.root)
    for (const error of errors) this.host.message(`Task "${task.label}": ${error}`, true)
    const run = new RunningTask(task)
    this.running.set(task.label, run)
    await this.clearProblems(task.label)
    const problems = new Problems()
    const lines = new OutputLines()
    const watching = task.isBackground && matchers.some((m) => m.watches)
    const read = (chunk: string[]) => {
      for (const line of chunk) {
        for (const matcher of matchers) {
          const result = matcher.line(line)
          if (result.begin) problems.clear(matcher)
          if (result.problem) problems.add(matcher, result.problem.path, result.problem.diagnostic)
          if (result.end && !run.ready) run.markReady({ ok: true })
        }
      }
      void this.publish(task.label, problems)
    }
    let started: { id: number; exited: Promise<number | null> }
    try {
      started = await this.host.terminal({
        command: command.argv,
        name: `Task - ${task.label}`,
        cwd: command.cwd,
        env: Object.keys(command.env).length ? command.env : undefined,
        onOutput: (data) => read(lines.push(data)),
      })
    } catch (e) {
      this.running.delete(task.label)
      this.host.changed()
      return this.fail(`Task "${task.label}" could not start: ${messageOf(e)}`)
    }
    run.terminalId = started.id
    this.host.changed()
    // A watcher without begin and end patterns cannot tell when it is
    // ready: it counts as ready at once, so what depends on it runs.
    if (task.isBackground && !watching) run.markReady({ ok: true })
    void started.exited.then((code) => {
      read(lines.end())
      this.running.delete(task.label)
      const outcome: TaskOutcome = run.terminated ? { ok: false, code: null, message: "terminated" } : { ok: code === 0, code }
      if (run.terminated) this.host.message(`The task "${task.label}" was terminated.`, false)
      else if (code === 0) this.host.message(`The task "${task.label}" finished.`, false)
      else this.host.message(`The task "${task.label}" ended with exit code ${code ?? "none (killed)"}.`, true)
      run.end(outcome)
      this.host.changed()
    })
    return run.readied
  }

  /** Sends a task's problems, file by file, the files it no longer has
   * problems in as empty. */
  private async publish(label: string, problems: Problems): Promise<void> {
    const changed = problems.takeChanged()
    if (changed.size === 0) return
    const reported = this.reported.get(label) ?? new Set<string>()
    this.reported.set(label, reported)
    for (const path of changed) {
      const list = problems.of(path)
      if (list.length) reported.add(path)
      else reported.delete(path)
      await this.host.setDiagnostics(taskSource(label), path, list).catch(() => {})
    }
  }

  /** Takes away the problems of a task's last run. */
  private async clearProblems(label: string): Promise<void> {
    for (const path of this.reported.get(label) ?? []) await this.host.setDiagnostics(taskSource(label), path, []).catch(() => {})
    this.reported.delete(label)
  }

  /** Stops a running task's program. */
  async terminate(label: string): Promise<void> {
    const run = this.running.get(label)
    if (!run) return
    run.terminated = true
    await this.host.kill(run.terminalId)
  }

  /** Stops a running task and runs it again. */
  async restart(label: string): Promise<TaskOutcome> {
    const run = this.running.get(label)
    if (run) {
      await this.terminate(label)
      await run.done
    }
    return this.run(label)
  }
}

/** A task's problems by file and matcher, and the files that changed. */
class Problems {
  private byPath = new Map<string, { matcher: Matcher; diagnostic: ExternalDiagnostic }[]>()
  private changed = new Set<string>()

  add(matcher: Matcher, path: string, diagnostic: ExternalDiagnostic): void {
    const list = this.byPath.get(path) ?? []
    list.push({ matcher, diagnostic })
    this.byPath.set(path, list)
    this.changed.add(path)
  }

  /** A watcher's new run: its earlier problems go. */
  clear(matcher: Matcher): void {
    for (const [path, list] of this.byPath) {
      const kept = list.filter((p) => p.matcher !== matcher)
      if (kept.length === list.length) continue
      this.byPath.set(path, kept)
      this.changed.add(path)
    }
  }

  of(path: string): ExternalDiagnostic[] {
    return (this.byPath.get(path) ?? []).map((p) => p.diagnostic)
  }

  takeChanged(): Set<string> {
    const changed = this.changed
    this.changed = new Set()
    return changed
  }
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
