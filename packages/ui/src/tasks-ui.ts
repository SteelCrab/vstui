// Tasks in the workbench: VS Code's task commands (Run Task, Run Build
// Task, Terminate, Configure Task, …), the questions they ask in the
// picker, and the task runner behind them.

import type { TaskInfo, VariableInput } from "@vstui/protocol"
import { localTitle } from "./commands"
import type { PickRequest } from "./extensions/service"
import { t } from "./l10n"
import type { RpcClient } from "./rpc"
import { TaskRunner, type TaskOutcome, type TaskTerminal } from "./task-runner"
import { trustQuestion } from "./trust"

export type TaskCommand =
  | "runTask"
  | "build"
  | "test"
  | "terminate"
  | "restart"
  | "rerun"
  | "showRunning"
  | "configure"
  | "configureDefaultBuild"
  | "configureDefaultTest"

/** A debug configuration's task: it ran (`label` is the task's, for
 * `${defaultBuildTask}` the default build task's), there is no such task,
 * or the person did not let it run (trust, an input). */
export type DebugTaskResult = { kind: "ran"; label: string; outcome: TaskOutcome } | { kind: "notFound"; label: string } | { kind: "cancelled" }

/** What the tasks need from the workbench. */
export interface TasksHost {
  readonly root: string
  /** Shows a picker; the chosen indexes, the typed text, or null. */
  pick(request: PickRequest): Promise<number[] | string | null>
  flash(text: string, error: boolean): void
  terminal: TaskTerminal
  /** Shows a task's terminal in the panel. */
  showTerminal(id: number): void
  /** The active editor's buffer, for `${file}` and the like. */
  activeBufferId(): number | null
  /** Opens a file with the cursor at the start of a 0-based line. */
  openAt(path: string, line: number): Promise<void>
  /** The running tasks changed. */
  changed(): void
}

const items = (labels: { label: string; description?: string; detail?: string }[], placeholder: string): PickRequest => ({
  kind: "items",
  title: null,
  placeholder,
  items: labels,
  canPickMany: false,
})

export class TasksUi {
  readonly runner: TaskRunner

  constructor(
    private readonly rpc: RpcClient,
    private readonly host: TasksHost,
  ) {
    this.runner = new TaskRunner({
      root: host.root,
      list: () => rpc.call("tasks/list", {}),
      resolve: (label, inputs) => {
        const bufferId = host.activeBufferId()
        return rpc.call("tasks/resolve", bufferId === null ? { label, inputs } : { label, inputs, bufferId })
      },
      askInput: (input) => this.askInput(input),
      terminal: host.terminal,
      kill: async (id) => {
        await rpc.call("terminal/kill", { id }).catch(() => {})
      },
      setDiagnostics: async (source, path, diagnostics) => {
        await rpc.call("language/setDiagnostics", { source, path, diagnostics })
      },
      message: (text, error) => host.flash(text, error),
      changed: () => host.changed(),
    })
  }

  /** How many tasks run (the `taskRunning` context key). */
  get running(): number {
    return this.runner.running.size
  }

  async command(command: TaskCommand, arg?: string): Promise<void> {
    switch (command) {
      case "runTask":
        if (arg) return void (await this.runChecked(arg))
        return this.pickAndRun()
      case "build":
      case "test":
        return this.runGroup(command)
      case "terminate":
        return this.pickRunning(t("Select a task to terminate"), (label) => this.runner.terminate(label), true)
      case "restart":
        return this.pickRunning(t("Select the task to restart"), async (label) => void this.runner.restart(label), false)
      case "rerun":
        if (!this.runner.last) return this.host.flash(t("There is no task to rerun. Run one with {0}.", localTitle("Tasks: Run Task")), false)
        return void (await this.runChecked(this.runner.last))
      case "showRunning":
        return this.pickRunning(t("Select the task to show its output"), async (label) => {
          const run = this.runner.running.get(label)
          if (run) this.host.showTerminal(run.terminalId)
        }, false)
      case "configure":
        return this.configure(null)
      case "configureDefaultBuild":
        return this.configure("build")
      case "configureDefaultTest":
        return this.configure("test")
    }
  }

  /** Runs a task by its label and tells whether it succeeded (a watcher:
   * got ready), as a debug configuration's `preLaunchTask` needs. A task
   * that is active already counts (`TaskRunner.ensure`). It waits for the
   * picker and for the input queue: never await it inside the queue. */
  async runTaskByLabel(label: string): Promise<boolean> {
    return this.runChecked(label, (l) => this.runner.ensure(l))
  }

  /** A debug configuration's `preLaunchTask` or `postDebugTask`, as
   * `runTaskByLabel` runs it, with what the launch needs to judge it.
   * `${defaultBuildTask}` is the default build task. */
  async runForDebug(label: string): Promise<DebugTaskResult> {
    const tasks = (await this.rpc.call("tasks/list", {}).catch(() => null))?.tasks ?? []
    const task = label === "${defaultBuildTask}" ? tasks.find((t) => t.group?.kind === "build" && t.group.isDefault) : tasks.find((t) => t.label === label)
    if (!task) return { kind: "notFound", label }
    const outcome = await this.runOutcome(task.label, (l) => this.runner.ensure(l))
    if (!outcome || outcome.message === "cancelled") return { kind: "cancelled" }
    return { kind: "ran", label: task.label, outcome }
  }

  /** Runs a task when the folder is trusted; asks to trust it first. */
  private async runChecked(label: string, start = (l: string) => this.runner.run(l)): Promise<boolean> {
    return (await this.runOutcome(label, start))?.ok ?? false
  }

  /** `runChecked`'s outcome; null when the folder stays untrusted. */
  private async runOutcome(label: string, start: (l: string) => Promise<TaskOutcome>): Promise<TaskOutcome | null> {
    const trust = await this.rpc.call("workspace/trust", {}).catch(() => null)
    if (trust && !trust.trusted) {
      const answer = await this.host.pick(
        items([{ label: t("Manage Workspace Trust") }, { label: t("Cancel") }], t("Tasks are disabled in Restricted Mode. Trust this folder to run them.")),
      )
      if (!Array.isArray(answer) || answer[0] !== 0) return null
      // The trust question; once the folder is trusted the task runs.
      const yes = await this.host.pick(items([{ label: t("Yes, I trust the authors") }, { label: t("No, stay in Restricted Mode") }], trustQuestion()))
      if (!Array.isArray(yes) || yes[0] !== 0) return null
      const state = await this.rpc.call("workspace/setTrust", { trusted: true })
      if (!state.trusted) return null
    }
    return start(label)
  }

  /** The tasks Run Task offers: tasks.json's first, then the detected
   * ones by source; hidden tasks are left out. */
  private async tasks(): Promise<TaskInfo[] | null> {
    try {
      const list = await this.rpc.call("tasks/list", {})
      for (const error of list.errors) this.host.flash(error, true)
      return list.tasks
    } catch (e) {
      this.host.flash(e instanceof Error ? e.message : String(e), true)
      return null
    }
  }

  private async pickTask(tasks: TaskInfo[], placeholder: string): Promise<TaskInfo | null> {
    const sorted = [...tasks.filter((t) => t.configured), ...tasks.filter((t) => !t.configured)]
    const answer = await this.host.pick(
      items(
        sorted.map((t) => ({ label: t.label, description: t.configured ? (t.source === "Workspace" ? "" : t.source) : t.source, detail: t.detail ?? undefined })),
        placeholder,
      ),
    )
    return Array.isArray(answer) && answer[0] !== undefined ? (sorted[answer[0]] ?? null) : null
  }

  private async pickAndRun(): Promise<void> {
    const tasks = (await this.tasks())?.filter((t) => !t.hide)
    if (!tasks) return
    if (tasks.length === 0) return this.host.flash(t("No tasks found. {0} creates a tasks.json file.", localTitle("Tasks: Configure Task")), false)
    const task = await this.pickTask(tasks, t("Select the task to run"))
    if (task) await this.runChecked(task.label)
  }

  /** Run Build Task / Run Test Task: the default of the group, else a
   * choice of the group's tasks. */
  private async runGroup(group: "build" | "test"): Promise<void> {
    const tasks = await this.tasks()
    if (!tasks) return
    const inGroup = tasks.filter((t) => t.group?.kind === group)
    const preferred = inGroup.find((t) => t.group?.isDefault)
    if (preferred) return void (await this.runChecked(preferred.label))
    if (inGroup.length === 0) {
      const message =
        group === "build"
          ? t("No build task to run found. {0} picks one.", localTitle("Tasks: Configure Default Build Task"))
          : t("No test task to run found. {0} picks one.", localTitle("Tasks: Configure Default Test Task"))
      return this.host.flash(message, false)
    }
    const task = await this.pickTask(inGroup, group === "build" ? t("Select the build task to run") : t("Select the test task to run"))
    if (task) await this.runChecked(task.label)
  }

  private async pickRunning(placeholder: string, act: (label: string) => Promise<void>, all: boolean): Promise<void> {
    const labels = [...this.runner.running.keys()]
    if (labels.length === 0) return this.host.flash(t("There are no running tasks."), false)
    if (labels.length === 1) return act(labels[0]!)
    const choices = all ? [t("All Running Tasks"), ...labels] : labels
    const answer = await this.host.pick(items(choices.map((label) => ({ label })), placeholder))
    if (!Array.isArray(answer) || answer[0] === undefined) return
    const chosen = choices[answer[0]]!
    if (all && answer[0] === 0) {
      for (const label of labels) await act(label)
      return
    }
    await act(chosen)
  }

  /** Configure Task (`group` null) and Configure Default Build / Test
   * Task: edits tasks.json and opens it at the task. */
  private async configure(group: "build" | "test" | null): Promise<void> {
    const tasks = await this.tasks()
    if (!tasks) return
    const template = group === null ? [{ label: t("Create tasks.json file from template"), description: t("Others"), detail: t("An example of a shell task") }] : []
    const choices = [...template, ...tasks.map((t) => ({ label: t.label, description: t.source, detail: t.detail ?? undefined }))]
    if (choices.length === 0) {
      return this.host.flash(t("No tasks found. {0} creates a tasks.json file first.", localTitle("Tasks: Configure Task")), false)
    }
    const placeholder =
      group === null
        ? t("Select a task to configure")
        : group === "build"
          ? t("Select the task to be used as the default build task")
          : t("Select the task to be used as the default test task")
    const answer = await this.host.pick(items(choices, placeholder))
    if (!Array.isArray(answer) || answer[0] === undefined) return
    const index = answer[0] - template.length
    const label = index >= 0 ? tasks[index]?.label : undefined
    try {
      const params = label === undefined ? {} : group ? { label, defaultGroup: group } : { label }
      const result = await this.rpc.call("tasks/configure", params)
      await this.host.openAt(result.path, result.line)
    } catch (e) {
      this.host.flash(e instanceof Error ? e.message : String(e), true)
    }
  }

  /** Asks for a `${input:…}` value: text, or a choice. Null: cancelled. */
  private async askInput(input: VariableInput): Promise<string | null> {
    if (input.kind === "pickString") {
      const answer = await this.host.pick(
        items(
          input.options.map((o) => ({ label: o.label, description: o.label === o.value ? undefined : o.value, picked: o.value === input.default })),
          input.description || t("Select a value for {0}", input.id),
        ),
      )
      return Array.isArray(answer) && answer[0] !== undefined ? (input.options[answer[0]]?.value ?? null) : null
    }
    // The input line cannot select a value for typing to replace, so the
    // default shows as the placeholder: Enter on empty text takes it.
    const fallback = input.default ?? ""
    const answer = await this.host.pick({
      kind: "input",
      title: null,
      prompt: fallback ? t("{0} (Enter: {1})", input.description || input.id, fallback) : input.description || null,
      placeholder: fallback || null,
      value: "",
      password: input.password,
      message: null,
    })
    if (typeof answer !== "string") return null
    return answer === "" ? fallback : answer
  }
}
