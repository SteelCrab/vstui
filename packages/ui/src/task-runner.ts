// Runs tasks as VS Code does: dependencies first (all at once, or one
// after another), then the task's command in a terminal of its own. Its
// output goes through the task's problem matchers into the PROBLEMS list;
// a watch task (`isBackground`) counts as ready when its matcher says a run
// ended. The server resolves each command; the terminal comes from one
// adapter function, so tests give a fake one.

import type { ExternalDiagnostic, TaskInfo, TasksListResult, TasksResolveResult, VariableInput } from "@vstui/protocol"
import { t } from "./l10n"
import { MatcherRegistry, OutputLines, type Matcher } from "./problem-matchers"

/** What a task's terminal runs: `Workbench.runInTerminal`'s spec. */
export type TaskTerminalSpec = {
  command: string[]
  name: string
  cwd?: string
  /** Over `terminal.integrated.env`; null removes a variable. */
  env?: Record<string, string | null>
  reveal?: "always" | "silent" | "never"
  focus?: boolean
  /** An ended terminal of the same name is replaced in its place. */
  reuse?: boolean
  /** Gets every piece of the command's output, in order, before `exited`. */
  onOutput?: (data: string) => void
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
 * or did not start. `errors`: the errors its problem matchers found. */
/** `message` "cancelled" or "terminated" says why a task did not end by
 * itself; `dependencyFailed`: a dependency failed, which was said already. */
export type TaskOutcome = { ok: boolean; code?: number | null; message?: string; errors?: number; dependencyFailed?: boolean }

/** A task whose program runs. */
export class RunningTask {
  terminalId = -1
  /** A watcher finished its first run; a task, its program. */
  ready = false
  terminated = false
  /** The errors its problem matchers have now. */
  errors = 0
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
  /** Tasks on their way to run (dependencies, inputs, the command), by
   * label: set before the first wait, so a task never starts twice. */
  private starting = new Map<string, Promise<TaskOutcome>>()

  constructor(private readonly host: TaskHost) {}

  /** Runs a task and what it depends on. Resolves when it ended, or a
   * watcher is ready. A task that is active already does not run again,
   * as in VS Code. */
  run(label: string): Promise<TaskOutcome> {
    if (this.running.has(label) || this.starting.has(label)) {
      const message = t('The task "{0}" is already active.', label)
      this.host.message(message, false)
      return Promise.resolve({ ok: false, message })
    }
    return this.track(label, this.execute(label))
  }

  /** Keeps `outcome` as the way of `label` until it ends. */
  private track(label: string, outcome: Promise<TaskOutcome>): Promise<TaskOutcome> {
    this.starting.set(label, outcome)
    const forget = () => {
      if (this.starting.get(label) === outcome) this.starting.delete(label)
    }
    outcome.then(forget, forget)
    return outcome
  }

  /** Runs a task for a debug launch's `preLaunchTask`: one that is
   * active already counts, as in VS Code. A watcher counts once it is
   * ready, another task when it ends. */
  ensure(label: string): Promise<TaskOutcome> {
    const running = this.running.get(label)
    // A watcher's errors are those of its last run.
    if (running) return running.readied.then((o) => ({ ...o, errors: running.errors }))
    return this.starting.get(label) ?? this.run(label)
  }

  private async execute(label: string): Promise<TaskOutcome> {
    let list: TasksListResult
    try {
      list = await this.host.list()
    } catch (e) {
      return this.fail(messageOf(e))
    }
    if (!list.tasks.some((task) => task.label === label)) return this.fail(t('There is no task "{0}".', label))
    this.last = label
    // One execution runs each task once, as VS Code's encountered tasks.
    return this.runWithDependencies(label, list.tasks, [], new Map())
  }

  private fail(message: string): TaskOutcome {
    this.host.message(message, true)
    return { ok: false, message }
  }

  /** Runs a task after its dependencies. `encountered` has the tasks this
   * execution met, so a task two others depend on runs once. */
  private runWithDependencies(label: string, tasks: TaskInfo[], path: string[], encountered: Map<string, Promise<TaskOutcome>>): Promise<TaskOutcome> {
    if (path.includes(label)) return Promise.resolve(this.fail(t("The tasks depend on each other: {0}.", [...path, label].join(" -> "))))
    const met = encountered.get(label)
    if (met) return met
    const task = tasks.find((candidate) => candidate.label === label)
    if (!task) {
      const parent = path[path.length - 1]
      const message = parent === undefined ? t('There is no task "{0}".', label) : t('There is no task "{0}" (a dependency of "{1}").', label, parent)
      return Promise.resolve(this.fail(message))
    }
    // A watcher that runs already is reused; a task that runs, or is on its
    // way (from another run), is waited for. The task asked for is on its
    // way under this run.
    const running = this.running.get(label)
    if (running) return running.readied
    const starting = path.length ? this.starting.get(label) : undefined
    if (starting) return starting
    const outcome = this.track(label, this.afterDependencies(task, tasks, [...path, label], encountered))
    encountered.set(label, outcome)
    return outcome
  }

  private async afterDependencies(task: TaskInfo, tasks: TaskInfo[], inner: string[], encountered: Map<string, Promise<TaskOutcome>>): Promise<TaskOutcome> {
    const deps = task.dependsOn
    if (task.dependsInSequence) {
      for (const dep of deps) {
        const outcome = await this.runWithDependencies(dep, tasks, inner, encountered)
        if (!outcome.ok) return this.dependencyFailed(task.label, dep, outcome)
      }
    } else {
      const outcomes = await Promise.all(deps.map((dep) => this.runWithDependencies(dep, tasks, inner, encountered)))
      const failed = outcomes.findIndex((o) => !o.ok)
      if (failed >= 0) return this.dependencyFailed(task.label, deps[failed]!, outcomes[failed]!)
    }
    return this.start(task)
  }

  private dependencyFailed(label: string, dep: string, outcome: TaskOutcome): TaskOutcome {
    const message = t('The task "{0}" did not run: its dependency "{1}" failed.', label, dep)
    if (!outcome.dependencyFailed) this.host.message(message, true)
    return { ok: false, code: outcome.code, message, dependencyFailed: true }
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
    for (const error of errors) this.host.message(t('Task "{0}": {1}', task.label, error), true)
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
          if (result.end && !run.ready) run.markReady({ ok: true, errors: (run.errors = problems.errors()) })
        }
      }
      run.errors = problems.errors()
      void this.publish(task.label, problems)
    }
    let started: { id: number; exited: Promise<number | null> }
    try {
      started = await this.host.terminal({
        command: command.argv,
        name: t("Task - {0}", task.label),
        cwd: command.cwd,
        env: Object.keys(command.env).length ? command.env : undefined,
        ...presentation(task),
        onOutput: (data) => read(lines.push(data)),
      })
    } catch (e) {
      this.running.delete(task.label)
      this.host.changed()
      return this.fail(t('Task "{0}" could not start: {1}', task.label, messageOf(e)))
    }
    run.terminalId = started.id
    // Terminate came while the terminal was starting.
    if (run.terminated) void this.host.kill(started.id)
    this.host.changed()
    // A watcher without begin and end patterns cannot tell when it is
    // ready: it counts as ready at once, so what depends on it runs.
    if (task.isBackground && !watching) run.markReady({ ok: true })
    void started.exited.then((code) => {
      read(lines.end())
      this.running.delete(task.label)
      this.starting.delete(task.label)
      // No code: Terminate, or its terminal was closed; VS Code calls both
      // terminated.
      if (run.terminated || code === null) {
        this.host.message(t('The task "{0}" was terminated.', task.label), false)
        run.end({ ok: false, code: null, message: "terminated" })
        this.host.changed()
        return
      }
      const outcome: TaskOutcome = { ok: code === 0, code, errors: run.errors }
      this.host.message(t("Task {0} finished with exit code {1}.", task.label, code), code !== 0)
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

  /** Stops a running task's program; one whose terminal is still
   * starting is stopped as soon as it has one. */
  async terminate(label: string): Promise<void> {
    const run = this.running.get(label)
    if (!run || run.terminated) return
    run.terminated = true
    if (run.terminalId >= 0) await this.host.kill(run.terminalId)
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

  /** How many errors there are (VS Code's severity 0). */
  errors(): number {
    let n = 0
    for (const list of this.byPath.values()) n += list.filter((p) => p.diagnostic.severity === 0).length
    return n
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

/** How the terminal shows a task, from its `presentation`: `reveal` and
 * `focus` as VS Code; `panel` "new" gives a new terminal each run, the
 * others reuse the task's ended one (which also clears it, as `clear`). */
function presentation(task: TaskInfo): Pick<TaskTerminalSpec, "reveal" | "focus" | "reuse"> {
  const p = task.presentation
  const reveal = p.reveal === "silent" || p.reveal === "never" ? p.reveal : "always"
  return { reveal, focus: p.focus === true, reuse: p.panel !== "new" }
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
