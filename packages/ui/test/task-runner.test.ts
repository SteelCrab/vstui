import { describe, expect, test } from "bun:test"
import type { ExternalDiagnostic, TaskInfo, TasksResolveResult, VariableInput } from "@vstui/protocol"
import { TaskRunner, type TaskHost, type TaskTerminalSpec } from "../src/task-runner"

function task(label: string, more: Partial<TaskInfo> = {}): TaskInfo {
  return {
    label,
    taskType: "shell",
    source: "Workspace",
    dependsOn: [],
    dependsInSequence: false,
    isBackground: false,
    problemMatchers: [],
    presentation: {},
    hide: false,
    configured: true,
    ...more,
  }
}

/** A program the fake terminal runs: the test writes its output and ends it. */
type FakeProgram = { spec: TaskTerminalSpec; id: number; write: (data: string) => void; exit: (code: number | null) => void }

class FakeHost implements TaskHost {
  readonly root = "/w"
  tasks: TaskInfo[] = []
  inputs: Record<string, VariableInput[]> = {}
  answers: (string | null)[] = []
  programs: FakeProgram[] = []
  killed: number[] = []
  messages: string[] = []
  diagnostics: { source: string; path: string; diagnostics: ExternalDiagnostic[] }[] = []
  resolved: { label: string; inputs: Record<string, string> }[] = []
  /** Programs that end at once with this code, by label. */
  autoExit: Record<string, number> = {}
  private nextId = 1

  async list() {
    return { tasks: this.tasks, errors: [] }
  }

  async resolve(label: string, inputs: Record<string, string>): Promise<TasksResolveResult> {
    this.resolved.push({ label, inputs: { ...inputs } })
    const needed = (this.inputs[label] ?? []).filter((i) => !(i.id in inputs))
    if (needed.length) return { inputs: needed }
    if (this.tasks.find((t) => t.label === label)?.taskType === "") return { inputs: [] }
    return { inputs: [], command: { argv: ["run", label, ...Object.values(inputs)], cwd: "/w", env: {}, display: label } }
  }

  async askInput(): Promise<string | null> {
    return this.answers.shift() ?? null
  }

  terminal = async (spec: TaskTerminalSpec) => {
    const id = this.nextId++
    let exit!: (code: number | null) => void
    const exited = new Promise<number | null>((resolve) => (exit = resolve))
    const program = { spec, id, write: (data: string) => spec.onOutput?.(data), exit }
    this.programs.push(program)
    const label = spec.name.replace(/^Task - /, "")
    if (label in this.autoExit) queueMicrotask(() => exit(this.autoExit[label]!))
    return { id, exited }
  }

  async kill(id: number) {
    this.killed.push(id)
    this.programs.find((p) => p.id === id)?.exit(null)
  }

  async setDiagnostics(source: string, path: string, diagnostics: ExternalDiagnostic[]) {
    this.diagnostics.push({ source, path, diagnostics })
  }

  message(text: string) {
    this.messages.push(text)
  }

  changed() {}

  started(): string[] {
    return this.programs.map((p) => p.spec.name.replace(/^Task - /, ""))
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("TaskRunner", () => {
  test("a task runs in a terminal and ends with its exit code", async () => {
    const host = new FakeHost()
    host.tasks = [task("build")]
    const runner = new TaskRunner(host)
    const outcome = runner.run("build")
    await tick()
    expect(host.programs[0]!.spec.command).toEqual(["run", "build"])
    expect(runner.running.has("build")).toBe(true)
    host.programs[0]!.exit(2)
    expect(await outcome).toEqual({ ok: false, code: 2, errors: 0 })
    expect(host.messages).toEqual(["Task build finished with exit code 2."])
    expect(runner.running.size).toBe(0)
    expect(runner.last).toBe("build")
  })

  test("parallel dependencies start together; a sequence one after another", async () => {
    const host = new FakeHost()
    host.tasks = [task("a"), task("b"), task("all", { dependsOn: ["a", "b"], taskType: "" }), task("seq", { dependsOn: ["a", "b"], dependsInSequence: true })]
    const runner = new TaskRunner(host)
    const all = runner.run("all")
    await tick()
    expect(host.started()).toEqual(["a", "b"])
    host.programs[1]!.exit(0)
    host.programs[0]!.exit(0)
    expect(await all).toEqual({ ok: true })

    host.programs = []
    const seq = runner.run("seq")
    await tick()
    expect(host.started()).toEqual(["a"])
    host.programs[0]!.exit(0)
    await tick()
    expect(host.started()).toEqual(["a", "b"])
    host.programs[1]!.exit(0)
    await tick()
    expect(host.started()).toEqual(["a", "b", "seq"])
    host.programs[2]!.exit(0)
    expect((await seq).ok).toBe(true)
  })

  test("a failed dependency stops the task", async () => {
    const host = new FakeHost()
    host.tasks = [task("lint"), task("build", { dependsOn: ["lint"] })]
    host.autoExit = { lint: 1 }
    const outcome = await new TaskRunner(host).run("build")
    expect(outcome.ok).toBe(false)
    expect(host.started()).toEqual(["lint"])
    expect(host.messages).toContain('The task "build" did not run: its dependency "lint" failed.')
  })

  test("cycles and missing tasks are errors", async () => {
    const host = new FakeHost()
    host.tasks = [task("a", { dependsOn: ["b"] }), task("b", { dependsOn: ["a"] }), task("c", { dependsOn: ["gone"] })]
    const runner = new TaskRunner(host)
    expect((await runner.run("a")).ok).toBe(false)
    expect(host.messages[0]).toBe("The tasks depend on each other: a -> b -> a.")
    expect((await runner.run("c")).ok).toBe(false)
    expect(host.messages).toContain('There is no task "gone" (a dependency of "c").')
    expect((await runner.run("nope")).message).toBe('There is no task "nope".')
    expect(host.programs).toEqual([])
  })

  test("inputs are asked, then the task resolves with them; cancel stops it", async () => {
    const host = new FakeHost()
    const input: VariableInput = { id: "name", kind: "promptString", description: "Name", default: null, options: [], password: false }
    host.tasks = [task("greet")]
    host.inputs = { greet: [input] }
    host.answers = ["Ann"]
    host.autoExit = { greet: 0 }
    expect((await new TaskRunner(host).run("greet")).ok).toBe(true)
    expect(host.programs[0]!.spec.command).toEqual(["run", "greet", "Ann"])
    expect(host.resolved.map((r) => r.inputs)).toEqual([{}, { name: "Ann" }])
    host.programs = []
    expect(await new TaskRunner(host).run("greet")).toEqual({ ok: false, message: "cancelled" })
    expect(host.programs).toEqual([])
  })

  test("output problems go to the PROBLEMS list under the task's source", async () => {
    const host = new FakeHost()
    host.tasks = [task("tsc", { problemMatchers: ["$tsc"] })]
    const runner = new TaskRunner(host)
    const outcome = runner.run("tsc")
    await tick()
    const program = host.programs[0]!
    program.write("src/a.ts(2,3): error TS2304: Cannot find ")
    program.write("name 'x'.\r\nsrc/a.ts(4,1): warning TS6133: unused.\r\n")
    program.exit(2)
    await outcome
    await tick()
    const last = host.diagnostics[host.diagnostics.length - 1]!
    expect(last.source).toBe("task:tsc")
    expect(last.path).toBe("/w/src/a.ts")
    expect(last.diagnostics.map((d) => [d.range.start.line, d.severity, d.message])).toEqual([
      [1, 0, "Cannot find name 'x'."],
      [3, 1, "unused."],
    ])
    // The next run takes the old problems away first.
    host.diagnostics = []
    const again = runner.run("tsc")
    await tick()
    expect(host.diagnostics).toEqual([{ source: "task:tsc", path: "/w/src/a.ts", diagnostics: [] }])
    host.programs[1]!.exit(0)
    await again
  })

  test("a watcher is ready when its first run ends; dependents then run", async () => {
    const host = new FakeHost()
    host.tasks = [task("watch", { isBackground: true, problemMatchers: ["$tsc-watch"] }), task("serve", { dependsOn: ["watch"] })]
    const runner = new TaskRunner(host)
    const serve = runner.run("serve")
    await tick()
    expect(host.started()).toEqual(["watch"])
    const watch = host.programs[0]!
    watch.write("[1:00:00 PM] Starting compilation in watch mode...\n")
    watch.write("src/a.ts(1,1): error TS1005: ';' expected.\n")
    await tick()
    expect(host.started()).toEqual(["watch"])
    watch.write("[1:00:01 PM] Found 1 error. Watching for file changes.\n")
    await tick()
    expect(host.started()).toEqual(["watch", "serve"])
    host.programs[1]!.exit(0)
    expect((await serve).ok).toBe(true)
    expect(runner.running.has("watch")).toBe(true)
    // A new run takes the problems of the last one away.
    host.diagnostics = []
    watch.write("[1:01:00 PM] File change detected. Starting incremental compilation...\n")
    await tick()
    expect(host.diagnostics).toEqual([{ source: "task:watch", path: "/w/src/a.ts", diagnostics: [] }])
    // A running watcher is reused by the next task that needs it.
    host.programs = []
    const again = runner.run("serve")
    await tick()
    expect(host.started()).toEqual(["serve"])
    host.programs[0]!.exit(0)
    await again
  })

  test("terminate, restart, and a second run of a running task", async () => {
    const host = new FakeHost()
    host.tasks = [task("server")]
    const runner = new TaskRunner(host)
    const first = runner.run("server")
    await tick()
    expect((await runner.run("server")).ok).toBe(false)
    expect(host.messages[0]).toBe('The task "server" is already active.')
    const second = runner.restart("server")
    await tick()
    expect(host.killed).toEqual([1])
    expect(await first).toEqual({ ok: false, code: null, message: "terminated" })
    await tick()
    expect(host.started()).toEqual(["server", "server"])
    await runner.terminate("server")
    expect((await second).ok).toBe(false)
    expect(host.messages).toContain('The task "server" was terminated.')
  })

  test("a dependency that two tasks share runs once, in parallel and in sequence", async () => {
    for (const dependsInSequence of [false, true]) {
      const host = new FakeHost()
      host.tasks = [task("all", { dependsOn: ["a", "b"], dependsInSequence }), task("a", { dependsOn: ["c"] }), task("b", { dependsOn: ["c"] }), task("c")]
      host.autoExit = { a: 0, b: 0, c: 0, all: 0 }
      const runner = new TaskRunner(host)
      expect((await runner.run("all")).ok).toBe(true)
      expect(host.started().filter((l) => l === "c")).toEqual(["c"])
      expect(host.started().sort()).toEqual(["a", "all", "b", "c"])
    }
  })

  test("two runs of a task in one tick start it once", async () => {
    const host = new FakeHost()
    host.tasks = [task("w")]
    const runner = new TaskRunner(host)
    const first = runner.run("w")
    const second = runner.run("w")
    expect(await second).toEqual({ ok: false, message: 'The task "w" is already active.' })
    await tick()
    expect(host.started()).toEqual(["w"])
    host.programs[0]!.exit(0)
    expect((await first).ok).toBe(true)
    expect(host.messages).toEqual(['The task "w" is already active.', "Task w finished with exit code 0."])
  })

  test("the terminal shows the task as its presentation says", async () => {
    const host = new FakeHost()
    host.tasks = [task("quiet", { presentation: { reveal: "silent", focus: true, panel: "new" } }), task("plain")]
    host.autoExit = { quiet: 0, plain: 0 }
    const runner = new TaskRunner(host)
    await runner.run("quiet")
    await runner.run("plain")
    const shown = host.programs.map(({ spec }) => ({ reveal: spec.reveal, focus: spec.focus, reuse: spec.reuse }))
    expect(shown).toEqual([
      { reveal: "silent", focus: true, reuse: false },
      { reveal: "always", focus: false, reuse: true },
    ])
  })

  test("a task asked for by a debug launch that runs already counts: a ready watcher at once, a task when it ends", async () => {
    const host = new FakeHost()
    host.tasks = [task("watch", { isBackground: true }), task("build")]
    const runner = new TaskRunner(host)
    void runner.run("watch")
    void runner.run("build")
    await tick()
    // The watcher has no begin and end patterns: it is ready at once.
    expect(await runner.ensure("watch")).toEqual({ ok: true, errors: 0 })
    const build = runner.ensure("build")
    host.programs[1]!.exit(0)
    expect((await build).ok).toBe(true)
    expect(host.started()).toEqual(["watch", "build"])
    expect(host.messages.filter((m) => m.includes("already active"))).toEqual([])
  })

  test("an outcome counts the errors the problem matchers found: at the end, and a watcher's of its last run", async () => {
    const host = new FakeHost()
    host.tasks = [task("tsc", { problemMatchers: ["$tsc"] }), task("watch", { isBackground: true, problemMatchers: ["$tsc-watch"] })]
    const runner = new TaskRunner(host)
    const tsc = runner.run("tsc")
    await tick()
    host.programs[0]!.write("a.ts(1,1): error TS1: one.\na.ts(2,1): warning TS2: two.\na.ts(3,1): error TS3: three.\n")
    host.programs[0]!.exit(2)
    expect(await tsc).toEqual({ ok: false, code: 2, errors: 2 })
    const watch = runner.ensure("watch")
    await tick()
    const watcher = host.programs[1]!
    watcher.write("[1:00:00 PM] Starting compilation in watch mode...\na.ts(1,1): error TS1: one.\n")
    watcher.write("[1:00:01 PM] Found 1 error. Watching for file changes.\n")
    expect(await watch).toEqual({ ok: true, errors: 1 })
    // Fixed in the next run: a launch then sees no errors.
    watcher.write("[1:01:00 PM] File change detected. Starting incremental compilation...\n")
    watcher.write("[1:01:01 PM] Found 0 errors. Watching for file changes.\n")
    expect(await runner.ensure("watch")).toEqual({ ok: true, errors: 0 })
  })

  test("Terminate while the terminal is still starting kills the program once it has one", async () => {
    const host = new FakeHost()
    host.tasks = [task("slow")]
    let open!: () => void
    const opened = new Promise<void>((resolve) => (open = resolve))
    const terminal = host.terminal
    host.terminal = async (spec) => {
      await opened
      return terminal(spec)
    }
    const runner = new TaskRunner(host)
    const outcome = runner.run("slow")
    await tick()
    expect(runner.running.has("slow")).toBe(true)
    await runner.terminate("slow")
    expect(host.killed).toEqual([])
    open()
    expect(await outcome).toEqual({ ok: false, code: null, message: "terminated" })
    expect(host.killed).toEqual([1])
    expect(host.messages).toEqual(['The task "slow" was terminated.'])
  })

  test("a task whose terminal was closed counts as terminated", async () => {
    const host = new FakeHost()
    host.tasks = [task("serve")]
    const runner = new TaskRunner(host)
    const outcome = runner.run("serve")
    await tick()
    host.programs[0]!.exit(null)
    expect(await outcome).toEqual({ ok: false, code: null, message: "terminated" })
    expect(host.messages).toEqual(['The task "serve" was terminated.'])
  })
})

