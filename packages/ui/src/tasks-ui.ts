// Tasks in the workbench: VS Code's task commands (Run Task, Run Build
// Task, Terminate, Configure Task, …), the questions they ask in the
// picker, and the task runner behind them.

import type { TaskInfo, VariableInput } from "@vstui/protocol"
import type { PickRequest } from "./extensions/service"
import type { RpcClient } from "./rpc"
import { TaskRunner, type TaskTerminal } from "./task-runner"
import { TRUST_QUESTION } from "./trust"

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

/** The task commands as VS Code names them: id, palette title, default
 * keys and `when` clause. */
export const TASK_COMMANDS: { id: string; title: string; command: TaskCommand; keys?: string[]; when?: string }[] = [
  { id: "workbench.action.tasks.runTask", title: "Tasks: Run Task", command: "runTask" },
  { id: "workbench.action.tasks.build", title: "Tasks: Run Build Task", command: "build", keys: ["ctrl+shift+b"], when: "taskCommandsRegistered" },
  { id: "workbench.action.tasks.test", title: "Tasks: Run Test Task", command: "test" },
  { id: "workbench.action.tasks.terminate", title: "Tasks: Terminate Task", command: "terminate", when: "taskRunning" },
  { id: "workbench.action.tasks.restartTask", title: "Tasks: Restart Running Task", command: "restart", when: "taskRunning" },
  { id: "workbench.action.tasks.reRunTask", title: "Tasks: Rerun Last Task", command: "rerun" },
  { id: "workbench.action.tasks.showTasks", title: "Tasks: Show Running Tasks", command: "showRunning" },
  { id: "workbench.action.tasks.configureTaskRunner", title: "Tasks: Configure Task", command: "configure" },
  { id: "workbench.action.tasks.configureDefaultBuildTask", title: "Tasks: Configure Default Build Task", command: "configureDefaultBuild" },
  { id: "workbench.action.tasks.configureDefaultTestTask", title: "Tasks: Configure Default Test Task", command: "configureDefaultTest" },
]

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
        return this.pickRunning("Select a task to terminate", (label) => this.runner.terminate(label), true)
      case "restart":
        return this.pickRunning("Select the task to restart", async (label) => void this.runner.restart(label), false)
      case "rerun":
        if (!this.runner.last) return this.host.flash("There is no task to rerun. Run one with Tasks: Run Task.", false)
        return void (await this.runChecked(this.runner.last))
      case "showRunning":
        return this.pickRunning("Select the task to show its output", async (label) => {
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
   * got ready), as a debug configuration's `preLaunchTask` needs. */
  async runTaskByLabel(label: string): Promise<boolean> {
    return this.runChecked(label)
  }

  /** Runs a task when the folder is trusted; asks to trust it first. */
  private async runChecked(label: string): Promise<boolean> {
    const trust = await this.rpc.call("workspace/trust", {}).catch(() => null)
    if (trust && !trust.trusted) {
      const answer = await this.host.pick(
        items([{ label: "Manage Workspace Trust" }, { label: "Cancel" }], "Tasks are disabled in Restricted Mode. Trust this folder to run them."),
      )
      if (!Array.isArray(answer) || answer[0] !== 0) return false
      // The trust question; once the folder is trusted the task runs.
      const yes = await this.host.pick(items([{ label: "Yes, I trust the authors" }, { label: "No, stay in Restricted Mode" }], TRUST_QUESTION))
      if (!Array.isArray(yes) || yes[0] !== 0) return false
      const state = await this.rpc.call("workspace/setTrust", { trusted: true })
      if (!state.trusted) return false
    }
    const outcome = await this.runner.run(label)
    return outcome.ok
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
    if (tasks.length === 0) return this.host.flash("No tasks found. Tasks: Configure Task creates a tasks.json file.", false)
    const task = await this.pickTask(tasks, "Select the task to run")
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
      const command = group === "build" ? "Tasks: Configure Default Build Task" : "Tasks: Configure Default Test Task"
      return this.host.flash(`No ${group} task to run found. ${command} picks one.`, false)
    }
    const task = await this.pickTask(inGroup, `Select the ${group} task to run`)
    if (task) await this.runChecked(task.label)
  }

  private async pickRunning(placeholder: string, act: (label: string) => Promise<void>, all: boolean): Promise<void> {
    const labels = [...this.runner.running.keys()]
    if (labels.length === 0) return this.host.flash("There are no running tasks.", false)
    if (labels.length === 1) return act(labels[0]!)
    const choices = all ? ["All Running Tasks", ...labels] : labels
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
    const template = group === null ? [{ label: "Create tasks.json file from template", description: "Others", detail: "An example of a shell task" }] : []
    const choices = [...template, ...tasks.map((t) => ({ label: t.label, description: t.source, detail: t.detail ?? undefined }))]
    if (choices.length === 0) {
      return this.host.flash(`No tasks found. Tasks: Configure Task creates a tasks.json file first.`, false)
    }
    const placeholder = group === null ? "Select a task to configure" : `Select the task to be used as the default ${group} task`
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
          input.description || `Select a value for ${input.id}`,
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
      prompt: fallback ? `${input.description || input.id} (Enter: ${fallback})` : input.description || null,
      placeholder: fallback || null,
      value: "",
      password: input.password,
      message: null,
    })
    if (typeof answer !== "string") return null
    return answer === "" ? fallback : answer
  }
}
