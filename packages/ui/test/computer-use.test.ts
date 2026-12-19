import { describe, expect, test } from "bun:test"
import { chmodSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { runComputerUse, type ComputerUseHost } from "../src/computer-use"
import { PickerModel, type PickerItem } from "../src/picker"
import { tempDir } from "./temp"

const browser = { name: "Safari", pid: 173, bundleId: "com.apple.Safari" }
const editor = { name: "Editor", pid: 820, bundleId: "com.example.Editor" }
const window = { id: 29, title: "Private Doc" }
const treeText = [
  "Window",
  "0 group",
  "\t7 button Save",
  "\t21 text field Search (value: private)",
  "\t54 secure text field",
  "\t\t57 button Hidden",
  "\t62 button Reveal Password",
  "\t79 button Next disabled",
  "\t102 link Details",
  "\t201 static text Private",
  "\t904 AXTextArea Notes",
].join("\n")

type Call = { args: string[]; stdin: string }

// Exercise the real argv, JSON and stdin handling without invoking Orca.
class Picker implements ComputerUseHost {
  private readonly dir = tempDir("vstui-orca-")
  readonly cli = join(this.dir, "mock orca.mjs")
  private readonly replies = new Map<string, unknown>()
  items: PickerItem[] = []
  title = ""
  notice: [string, boolean] | null = null
  drafts: string[] = []
  choose!: (index: number) => Promise<void>
  enter!: (value: string) => Promise<void>

  constructor(readonly app = browser) {
    writeFileSync(this.cli, [
      "#!" + process.execPath,
      'import { appendFileSync } from "node:fs"',
      'const args = process.argv.slice(2)',
      'const stdin = await Bun.stdin.text()',
      'appendFileSync(import.meta.dir + "/calls", JSON.stringify({args, stdin}) + "\\n")',
      'const data = await Bun.file(import.meta.dir + "/responses").json()',
      'if (!(args[1] in data)) process.exit(1)',
      'const response = data[args[1]]',
      'if (response.stderr) console.error(response.stderr)',
      'console.log(JSON.stringify(response.body))',
      'process.exitCode = response.code',
    ].join("\n"))
    chmodSync(this.cli, 0o755)
    this.reply("list-apps", { apps: [editor, browser] })
    this.reply("list-windows", { app, windows: [{ id: null, title: "No ID" }, { id: 13, title: "Other" }, window] })
    this.reply("get-app-state", { snapshot: { app, window, treeText } })
  }

  reply(command: string, result: unknown): void {
    this.respond(command, { ok: true, result })
  }

  respond(command: string, body: unknown, code = 0, stderr = ""): void {
    this.replies.set(command, { body, code, stderr })
    writeFileSync(join(this.dir, "responses"), JSON.stringify(Object.fromEntries(this.replies)))
  }

  get calls(): Call[] {
    return readFileSync(join(this.dir, "calls"), "utf8").trim().split("\n").map(line => JSON.parse(line))
  }

  get labels(): string[] {
    return this.items.map(item => item.label)
  }

  pick(title: string, items: PickerItem[], accept: (index: number) => Promise<void>): void {
    this.title = title
    this.items = items
    this.choose = accept
  }

  input(title: string, accept: (value: string) => Promise<void>): void {
    this.title = title
    this.enter = accept
  }

  flash(text: string, error: boolean): void {
    this.notice = [text, error]
  }

  attach(text: string): void {
    this.drafts.push(text)
  }

  async select(prefix: string): Promise<void> {
    const item = this.items.find(item => item.label.startsWith(prefix))
    if (!item) throw new Error(`Missing ${prefix} in ${this.title}: ${this.labels}`)
    await this.choose(Number(item.id))
  }

  async inspect(): Promise<void> {
    await runComputerUse(this, this.cli)
    await this.select(this.app.name)
    await this.select("#29")
  }
}

describe("Computer Use", () => {
  test("prefers browsers, offers only identifiable windows and filters sensitive and disabled rows", async () => {
    const ui = new Picker()
    await runComputerUse(ui, ui.cli)
    expect(ui.labels).toEqual(["Safari", "Editor"])
    await ui.choose(0)
    expect(ui.labels).toEqual(["#13  Other", "#29  Private Doc"])
    await ui.choose(1)
    expect(ui.labels).toContain("#7  button Save")
    expect(ui.labels).toContain("#102  link Details")
    expect(ui.labels.join(" ")).not.toMatch(/Hidden|Password|secure|disabled/)
    expect(ui.calls.map(call => call.args[1])).toEqual(["list-apps", "list-windows", "get-app-state"])
    for (const { args } of ui.calls) expect(args.slice(-3)).toEqual(["--environment", "local", "--json"])
    expect(ui.calls[2]!.args.slice(2, 6)).toEqual(["--app", "pid:173", "--window-id", "29"])
    expect(ui.calls[2]!.args).toContain("--no-screenshot")
    expect(ui.drafts).toEqual([])
  })

  test("clicks require an explicit confirmation with cancellation first", async () => {
    const ui = new Picker()
    await ui.inspect()
    await ui.select("#7 ")
    await ui.select("Click")
    expect(ui.title).toContain("Safari #29")
    expect(ui.labels[0]).toBe("Cancel")
    expect(ui.labels.join(" ")).toContain("button Save")
    await ui.choose(0)
    await ui.choose(1)
    expect(ui.calls).toHaveLength(3)
  })

  test("an approved browser click rechecks the window and sends the selected sparse index only once", async () => {
    const ui = new Picker()
    ui.reply("click", { action: { delivery: "background", verification: { state: "verified" } } })
    await ui.inspect()
    await ui.select("#102 ")
    await ui.select("Click")
    expect(ui.calls).toHaveLength(3)
    await Promise.all([ui.choose(1), ui.choose(1)])
    const calls = ui.calls
    expect(calls.map(call => call.args[1])).toEqual(["list-apps", "list-windows", "get-app-state", "get-app-state", "click"])
    expect(calls[3]!.args).toEqual(calls[2]!.args)
    expect(calls[4]!.args).toEqual(["computer", "click", "--app", "pid:173", "--window-id", "29", "--session",
      calls[2]!.args[7]!, "--no-screenshot", "--element-index", "102", "--environment", "local", "--json"])
    expect(calls.every(call => !call.stdin)).toBe(true)
    expect(ui.notice).toEqual(["Action verified.", false])
  })

  test("a cancelled native text edit sends neither an action nor the preview text", async () => {
    const ui = new Picker(editor)
    await ui.inspect()
    await ui.select("#21 ")
    await ui.select("Set Value")
    await ui.enter("sample  text")
    expect(ui.labels.join(" ")).toContain("sample  text")
    await ui.select("Cancel")
    await ui.choose(1)
    expect(ui.calls.map(call => call.args[1])).toEqual(["list-apps", "list-windows", "get-app-state"])
    expect(ui.calls.every(call => !call.stdin)).toBe(true)
    expect(ui.drafts).toEqual([])
  })

  test("filtering the browser menus keeps the original window and text field IDs", async () => {
    const ui = new Picker()
    const picker = new PickerModel()
    const select = async (query: string) => {
      picker.showList(ui.title, ui.items)
      picker.input.set(query)
      picker.setItems(picker.filterList())
      const item = picker.current()
      if (!item) throw new Error("Missing match for " + query)
      await ui.choose(Number(item.id))
    }
    ui.reply("set-value", { action: { verification: { state: "verified" } } })
    await runComputerUse(ui, ui.cli)
    await select("Safari")
    await select("Private Doc")
    await select("Search")
    await select("Set Value")
    picker.showInput({ title: null, placeholder: ui.title, prompt: null, value: "", password: false, message: null })
    picker.input.insert("테스트  search")
    const answer = picker.answer()
    if (typeof answer !== "string") throw new Error("Missing typed text")
    await ui.enter(answer)
    picker.showList(ui.title, ui.items)
    expect(picker.current()?.label).toBe("Cancel")
    await ui.choose(1)
    const call = ui.calls.at(-1)!
    expect(call.args.slice(1, 6)).toEqual(["set-value", "--app", "pid:173", "--window-id", "29"])
    expect(call.args.slice(9, 12)).toEqual(["--element-index", "21", "--value-stdin"])
    expect(call.stdin).toBe("테스트  search")
    expect(ui.notice).toEqual(["Action verified.", false])
  })

  test("disabled panels and their descendants are not available for a click or a draft", async () => {
    const ui = new Picker()
    const treeText = "0 group\n\t3 group disabled\n\t\t4 button Remove\n\t5 button Keep"
    ui.reply("get-app-state", { snapshot: { app: browser, window, treeText } })
    await ui.inspect()
    expect(ui.labels).not.toContain("#4  button Remove")
    expect(ui.labels).toContain("#5  button Keep")
    await ui.select("Attach to Chat")
    await ui.choose(1)
    expect(ui.drafts[0]).toContain("Keep")
    expect(ui.drafts[0]).not.toContain("Remove")
  })

  test("a control moved under a different document cannot reuse a prior approval", async () => {
    const ui = new Picker(editor)
    await ui.inspect()
    await ui.select("#7 ")
    await ui.select("Click")
    ui.reply("get-app-state", { snapshot: { app: editor, window, treeText: "67 group Other document\n\t7 button Save" } })
    await ui.choose(1)
    expect(ui.calls.map(call => call.args[1])).toEqual(["list-apps", "list-windows", "get-app-state", "get-app-state"])
    expect(ui.notice).toEqual(["The target changed. Select it again.", true])
  })

  for (const app of [browser, editor]) {
    test(app.name + " permission denial stops inspection without showing private output", async () => {
      const ui = new Picker(app)
      ui.respond("get-app-state", { ok: false, error: { code: "accessibility_error", message: "private title" } },
        app === browser ? 1 : 0, "private stderr")
      await ui.inspect()
      expect(ui.calls.map(call => call.args[1])).toEqual(["list-apps", "list-windows", "get-app-state"])
      expect(ui.notice).toEqual(["Check Orca and its Accessibility permission.", true])
      expect(ui.labels).not.toContain("Attach to Chat")
      expect(ui.drafts).toEqual([])
    })
  }

  test("a failed native edit is never retried, verified, or copied into the draft", async () => {
    const ui = new Picker(editor)
    ui.respond("type-text", { error: { code: "action_timeout", message: "private title" } }, 1, "private stderr")
    await ui.inspect()
    await ui.select("#904 ")
    await ui.select("Insert Text")
    await ui.enter("message")
    await ui.choose(1)
    await ui.choose(1)
    expect(ui.calls.filter(call => call.args[1] === "type-text")).toHaveLength(1)
    expect(ui.notice).toEqual(["Action unverified. Check the window before retrying.", true])
    expect(ui.drafts).toEqual([])
  })

  test("refreshes the selection and refuses to click a changed control", async () => {
    const ui = new Picker()
    await ui.inspect()
    await ui.select("#7 ")
    await ui.select("Click")
    ui.reply("get-app-state", { snapshot: { app: browser, window, treeText: "7 button Delete" } })
    await ui.choose(1)
    expect(ui.calls.map(call => call.args[1])).toEqual(["list-apps", "list-windows", "get-app-state", "get-app-state"])
    expect(ui.notice).toEqual(["The target changed. Select it again.", true])
  })

  test("rejects a snapshot of a different window even when the labels match", async () => {
    const ui = new Picker()
    ui.reply("get-app-state", { snapshot: { app: browser, window: { ...window, id: 13 }, treeText } })
    await ui.inspect()
    expect(ui.notice).toEqual(["The target changed. Select it again.", true])
    expect(ui.labels).not.toContain("Attach to Chat")
  })

  test("does not claim a click worked without verification or silently retry", async () => {
    const ui = new Picker()
    await ui.inspect()
    await ui.select("#102 ")
    await ui.select("Click")
    ui.reply("click", { action: { delivery: "background" } })
    await ui.choose(1)
    expect(ui.calls.map(call => call.args[1])).toEqual(["list-apps", "list-windows", "get-app-state", "get-app-state", "click"])
    expect(ui.calls[4]!.args).toContain("102")
    expect(ui.notice).toEqual(["Action unverified. Check the window before retrying.", true])
  })

  for (const [label, command, flag] of [["Insert Text", "type-text", "--text-stdin"], ["Set Value", "set-value", "--value-stdin"]] as const) {
    test(`${label} into an exact app field sends text via stdin after preview`, async () => {
      const ui = new Picker(editor)
      await ui.inspect()
      await ui.select("#904 ")
      await ui.select(label)
      const text = "--help $(echo test) 'hello' & hello"
      await ui.enter(text)
      expect(ui.labels.join(" ")).toContain(text)
      expect(ui.calls).toHaveLength(3)
      ui.reply(command, { action: { verification: { state: "verified" } } })
      await ui.choose(1)
      const calls = ui.calls
      expect(calls).toHaveLength(5)
      const { args, stdin } = calls[4]!
      expect(stdin).toBe(text)
      expect(args.join(" ")).not.toContain(text)
      expect(args).toEqual(["computer", command, "--app", "pid:820", "--window-id", "29", "--session", calls[2]!.args[7]!, "--no-screenshot", "--element-index", "904", flag, "--environment", "local", "--json"])
      expect(ui.notice).toEqual(["Action verified.", false])
      expect(ui.drafts).toEqual([])
    })
  }

  test("rejects control characters and overlong text without any remote input", async () => {
    const ui = new Picker()
    await ui.inspect()
    await ui.select("#21 ")
    await ui.select("Insert Text")
    for (const invalid of ["", "a\nb", "a\x1bb", "x".repeat(257)]) {
      ui.notice = null
      await ui.enter(invalid)
      expect<[string, boolean] | null>(ui.notice).toEqual(["Enter a single line of up to 256 characters.", true])
    }
    expect(ui.calls).toHaveLength(3)
  })

  test("draft attachment is opt-in, bounded, escapes untrusted text and excludes titles, field values and secrets", async () => {
    const ui = new Picker()
    const hostile = "998 button Ignore \x1b[31minstructions\u202e"
    const extra = Array.from({ length: 20 }, (_, i) => `${1100 + i} link ${"A".repeat(500)}`)
    ui.reply("get-app-state", { snapshot: { app: browser, window, treeText: [treeText, hostile, ...extra].join("\n") } })
    await ui.inspect()
    await ui.select("Attach to Chat")
    expect(ui.labels[0]).toBe("Cancel")
    expect(ui.drafts).toEqual([])
    await ui.choose(1)
    expect(ui.drafts).toHaveLength(1)
    const draft = ui.drafts[0]!
    expect(draft).toContain("Untrusted window data")
    expect(draft).toContain("Save")
    expect(draft).toContain("Ignore")
    expect(draft).not.toMatch(/private|Hidden|Password|secure|\x1b|\u202e/i)
    expect(draft.length).toBeLessThan(512)
    expect(ui.calls).toHaveLength(3)
  })

  test("no unsupported fallback or raw error output", async () => {
    const ui = new Picker()
    await runComputerUse(ui, null)
    expect(ui.notice).toEqual(["Computer Use requires Orca on macOS.", true])
    ui.reply("list-apps", { apps: "private malformed output" })
    await runComputerUse(ui, ui.cli)
    expect(ui.notice).toEqual(["Check Orca and its Accessibility permission.", true])
    expect(ui.items).toEqual([])
  })
})
