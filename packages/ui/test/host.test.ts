import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { processLauncher, type HostConnection } from "../src/extensions/client"
import { evaluate } from "../src/when"
import { rig, start, until, writeExtension, type Rig } from "./extension-harness"
import { fakeGallery } from "./fake-gallery"
import { processInfo, running } from "./process"
import { sampleExtension, vsix } from "./zip-writer"

let r: Rig | null = null
afterEach(async () => {
  await r?.stop()
  r = null
})

const contributes = (extra: Record<string, unknown> = {}) => ({
  activationEvents: ["onStartupFinished"],
  contributes: { commands: [{ command: "hello.say", title: "Say Hello", category: "Hello" }] },
  ...extra,
})

describe("extension host", () => {
  test("a `*` extension starts with the window and its command shows a message", async () => {
    r = await rig({
      before: (dir) =>
        writeExtension(dir, {
          manifest: { activationEvents: ["*"], contributes: { commands: [{ command: "hello.say", title: "Say Hello", category: "Hello" }] } },
          main: `const vscode = require("vscode")
exports.activate = (context) => {
  context.subscriptions.push(vscode.commands.registerCommand("hello.say", () => vscode.window.showInformationMessage("Hello from the test")))
}`,
        }),
    })
    await start(r)
    const ext = r.service.extensions()[0]!
    expect(ext.id).toBe("test.hello")
    expect(ext.active).toBe(true)
    expect(r.service.commands()).toEqual([{ command: "hello.say", title: "Hello: Say Hello" }])
    await r.service.execute("hello.say")
    await until(() => r!.port.flashes.includes("Hello from the test"), "the message")
  })

  test("a contributed command activates its extension on first use", async () => {
    r = await rig({
      before: (dir) =>
        writeExtension(dir, {
          manifest: { contributes: { commands: [{ command: "hello.say", title: "Say Hello" }] } },
          main: `const vscode = require("vscode")
exports.activate = () => { vscode.commands.registerCommand("hello.say", () => vscode.window.showInformationMessage("lazy")) }`,
        }),
    })
    await start(r)
    expect(r.service.extensions()[0]!.active).toBe(false)
    await r.service.execute("hello.say")
    await until(() => r!.port.flashes.includes("lazy"), "the message")
    expect(r.service.extensions()[0]!.active).toBe(true)
  })

  test("onLanguage starts an extension when a document of the language opens", async () => {
    r = await rig({
      files: { "a.rs": "fn main() {}\n" },
      before: (dir) =>
        writeExtension(dir, {
          manifest: { activationEvents: ["onLanguage:rust"] },
          main: `const vscode = require("vscode")
exports.activate = () => vscode.window.showInformationMessage("rust: " + vscode.window.activeTextEditor?.document.languageId + " " + vscode.workspace.textDocuments.map(d => d.lineCount).join())`,
        }),
    })
    await start(r)
    expect(r.service.extensions()[0]!.active).toBe(false)
    const state = await r.server.client.call("buffer/open", { path: join(r.root, "a.rs"), width: 80, height: 20 })
    r.port.tabList.push(state)
    r.service.opened(state)
    r.service.activeChanged(state)
    await until(() => r!.port.flashes.some((f) => f.startsWith("rust:")), "activation")
    expect(r.port.flashes).toContain("rust: rust 2")
  })

  test("commands run each other; unknown ones go to the workbench", async () => {
    r = await rig({
      before: (dir) =>
        writeExtension(dir, {
          manifest: contributes(),
          main: `const vscode = require("vscode")
exports.activate = () => {
  vscode.commands.registerCommand("hello.add", (a, b) => a + b)
  vscode.commands.registerCommand("hello.say", async () => {
    const sum = await vscode.commands.executeCommand("hello.add", 2, 3)
    await vscode.commands.executeCommand("setContext", "hello.on", true)
    vscode.window.showInformationMessage("sum " + sum)
  })
}`,
        }),
    })
    await start(r)
    await r.service.execute("hello.say")
    await until(() => r!.port.flashes.includes("sum 5"), "the sum")
    expect(r.port.builtins).toEqual([{ command: "setContext", args: ["hello.on", true] }])
  })

  test("a message with items gives back the picked item", async () => {
    r = await rig({
      before: (dir) =>
        writeExtension(dir, {
          manifest: contributes(),
          main: `const vscode = require("vscode")
exports.activate = () => vscode.commands.registerCommand("hello.say", async () => {
  const pick = await vscode.window.showWarningMessage("Really?", "Yes", { title: "No" })
  const name = await vscode.window.showInputBox({ prompt: "Name", validateInput: (v) => v.length < 2 ? "too short" : null })
  const many = await vscode.window.showQuickPick(["a", "b", "c"], { canPickMany: true })
  vscode.window.showInformationMessage(JSON.stringify([pick, name, many]))
})`,
        }),
    })
    r.port.answers = [[1], "x", "xy", [0, 2]]
    await start(r)
    await r.service.execute("hello.say")
    await until(() => r!.port.flashes.some((f) => f.startsWith("[")), "the result")
    expect(r.port.flashes.at(-1)).toBe(JSON.stringify([{ title: "No" }, "xy", ["a", "c"]]))
    expect(r.port.picks[0]).toMatchObject({ kind: "items", title: "Really?", items: [{ label: "Yes" }, { label: "No" }] })
    expect(r.port.picks[2]).toMatchObject({ kind: "input", value: "x", message: "too short" })
  })

  test("status bar items and output channels reach the workbench and go with the extension", async () => {
    r = await rig({
      before: (dir) =>
        writeExtension(dir, {
          manifest: contributes({ activationEvents: ["*"] }),
          main: `const vscode = require("vscode")
exports.activate = () => {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 5)
  item.text = "$(check) Ready"
  item.command = "hello.say"
  item.show()
  const out = vscode.window.createOutputChannel("Hello")
  out.appendLine("one")
  out.append("two")
}`,
        }),
    })
    await start(r)
    await until(() => r!.service.statusItems.size === 1 && r!.service.outputs.get("Hello") === "one\ntwo", "item and output")
    const item = [...r.service.statusItems.values()][0]!
    expect(item).toMatchObject({ text: "✓ Ready", alignment: "right", priority: 5, visible: true, command: { command: "hello.say", args: [] } })
    await r.service.showOutput("Hello")
    const tab = r.port.tabList.at(-1)!
    expect(tab).toMatchObject({ path: "Output - Hello", readOnly: true, isVirtual: true })
    await r.service.setEnabled("test.hello", false)
    expect(r.service.statusItems.size).toBe(0)
    expect(r.service.outputs.has("Hello")).toBe(false)
  })

  test("getConfiguration reads defaults and settings and writes settings.json", async () => {
    r = await rig({
      userSettings: `{ "hello.greeting": "Hi" }`,
      before: (dir) =>
        writeExtension(dir, {
          manifest: contributes({
            contributes: {
              commands: [{ command: "hello.say", title: "Say" }],
              configuration: {
                title: "Hello",
                properties: {
                  "hello.greeting": { type: "string", default: "Hello" },
                  "hello.count": { type: "integer", default: 3, minimum: 1 },
                  "hello.extra": { type: "object", default: { a: 1 } },
                },
              },
            },
          }),
          main: `const vscode = require("vscode")
exports.activate = () => {
  vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration("hello.count") && vscode.workspace.getConfiguration("hello").get("count") === 7) vscode.window.showInformationMessage("changed") })
  vscode.commands.registerCommand("hello.say", async () => {
    const c = vscode.workspace.getConfiguration("hello")
    vscode.window.showInformationMessage(JSON.stringify([c.get("greeting"), c.get("count"), c.get("extra"), c.get("missing", "dflt"), c.inspect("count").defaultValue]))
    await c.update("count", 7, vscode.ConfigurationTarget.Global)
  })
}`,
        }),
    })
    await start(r)
    await r.service.execute("hello.say")
    await until(() => r!.port.flashes.includes("changed"), "the change event")
    expect(r.port.flashes).toEqual([JSON.stringify(["Hi", 3, { a: 1 }, "dflt", 3]), "changed"])
    const saved = readFileSync(join(r.config, "settings.json"), "utf8")
    expect(saved).toContain(`"hello.count": 7`)
    const settings = await r.server.client.call("settings/get", {})
    expect(settings.schema.map((s) => s.key)).toContain("hello.greeting")
    expect(settings.schema.map((s) => s.key)).not.toContain("hello.extra")
  })

  test("TextEditor.edit changes the buffer and the document follows", async () => {
    r = await rig({
      files: { "a.txt": "héllo\nworld\n" },
      before: (dir) =>
        writeExtension(dir, {
          manifest: contributes(),
          main: `const vscode = require("vscode")
exports.activate = () => vscode.commands.registerCommand("hello.say", async () => {
  const editor = vscode.window.activeTextEditor
  const ok = await editor.edit((b) => { b.replace(new vscode.Range(0, 0, 0, 5), "HÉLLO"); b.insert(new vscode.Position(1, 5), "!") })
  vscode.window.showInformationMessage(ok + " " + JSON.stringify(editor.document.getText()) + " v" + editor.document.version + " " + editor.document.isDirty)
})`,
        }),
    })
    await start(r)
    const state = await r.server.client.call("buffer/open", { path: join(r.root, "a.txt"), width: 80, height: 20 })
    r.port.tabList.push(state)
    r.service.opened(state)
    r.service.activeChanged(state)
    await r.service.execute("hello.say")
    await until(() => r!.port.flashes.length > 0, "the result")
    expect(r.port.flashes[0]).toBe(`true "HÉLLO\\nworld!\\n" v2 true`)
    const text = await r.server.client.call("buffer/text", { bufferId: state.bufferId, includeText: true })
    expect(text.text).toBe("HÉLLO\nworld!\n")
    expect(r.port.tabList[0]!.dirty).toBe(true)
  })

  test("workspace.fs and findFiles go through the server", async () => {
    r = await rig({
      files: { "src/a.ts": "export {}\n", "src/b.js": "1\n", "README.md": "# hi\n" },
      before: (dir) =>
        writeExtension(dir, {
          manifest: contributes(),
          main: `const vscode = require("vscode")
exports.activate = () => vscode.commands.registerCommand("hello.say", async () => {
  const root = vscode.workspace.workspaceFolders[0].uri
  const text = new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, "README.md")))
  await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(root, "out/new.txt"), new TextEncoder().encode("made"))
  const found = (await vscode.workspace.findFiles("src/**/*.ts")).map((u) => vscode.workspace.asRelativePath(u))
  let error = ""
  try { await vscode.workspace.fs.stat(vscode.Uri.joinPath(root, "nope")) } catch (e) { error = e.code + " " + (e instanceof vscode.FileSystemError) }
  vscode.window.showInformationMessage(JSON.stringify([text, found, error]))
})`,
        }),
    })
    await start(r)
    await r.service.execute("hello.say")
    await until(() => r!.port.flashes.length > 0, "the result")
    expect(r.port.flashes[0]).toBe(JSON.stringify(["# hi\n", ["src/a.ts"], "FileNotFound true"]))
    expect(readFileSync(join(r.root, "out/new.txt"), "utf8")).toBe("made")
  })

  test("an extension that throws in activate is reported and the others still run", async () => {
    r = await rig({
      before: (dir) => {
        writeExtension(dir, { name: "bad", manifest: { activationEvents: ["*"] }, main: `exports.activate = () => { throw new Error("boom") }` })
        writeExtension(dir, {
          name: "good",
          manifest: { activationEvents: ["*"] },
          main: `exports.activate = () => require("vscode").window.showInformationMessage("good ran")`,
        })
      },
    })
    await start(r)
    await until(() => r!.port.flashes.includes("good ran"), "the good extension")
    expect(r.port.flashes.some((f) => f.includes("test.bad") && f.includes("boom"))).toBe(true)
    const bad = r.service.extensions().find((e) => e.id === "test.bad")!
    expect(bad).toMatchObject({ active: false, activationError: "boom" })
  })

  test("disabling calls deactivate and removes the commands; enabling loads the code again", async () => {
    r = await rig({
      before: (dir) =>
        writeExtension(dir, {
          manifest: contributes({ activationEvents: ["*"] }),
          main: `const vscode = require("vscode")
let n = 0
exports.activate = () => { n++; vscode.commands.registerCommand("hello.say", () => vscode.window.showInformationMessage("n=" + n)) }
exports.deactivate = () => require("fs").writeFileSync(require("path").join(__dirname, "deactivated"), "yes")`,
        }),
    })
    await start(r)
    const path = r.service.extensions()[0]!.path
    await r.service.setEnabled("test.hello", false)
    expect(existsSync(join(path, "deactivated"))).toBe(true)
    expect(r.service.commands()).toEqual([])
    expect(r.host().commands.has("hello.say")).toBe(false)
    await r.service.setEnabled("test.hello", true)
    await r.service.execute("hello.say")
    await until(() => r!.port.flashes.includes("n=1"), "a fresh load")
  })

  test("install from VSIX and from the gallery, then uninstall", async () => {
    const files = { "package.json": "", "extension.js": "" }
    const { sampleExtension } = await import("./zip-writer")
    const make = (name: string) =>
      vsix(
        sampleExtension({
          name,
          manifest: { activationEvents: ["onStartupFinished"], contributes: { commands: [{ command: `${name}.go`, title: "Go" }] } },
          main: `const vscode = require("vscode")
exports.activate = () => vscode.commands.registerCommand("${name}.go", () => vscode.window.showInformationMessage("${name} went"))`,
        }),
      )
    void files
    const gallery = fakeGallery([{ namespace: "test", name: "remote", version: "2.0.0", vsix: make("remote") }])
    try {
      r = await rig({ userSettings: JSON.stringify({ "extensions.gallery.serviceUrl": gallery.url }) })
      await start(r)
      const file = join(r.config, "local.vsix")
      writeFileSync(file, make("local"))
      expect(await r.service.installVsix(file)).toBe("test.local")
      await r.service.execute("local.go")
      await until(() => r!.port.flashes.includes("local went"), "the local command")
      const results = await r.service.search("remote")
      expect(results.map((e) => `${e.namespace}.${e.name}`)).toEqual(["test.remote"])
      expect(await r.service.installGallery("test", "remote")).toBe("test.remote")
      await r.service.execute("remote.go")
      await until(() => r!.port.flashes.includes("remote went"), "the gallery command")
      await r.service.uninstall("test.local")
      expect(r.service.extensions().map((e) => e.id)).toEqual(["test.remote"])
      expect(r.service.commands().map((c) => c.command)).toEqual(["remote.go"])
    } finally {
      gallery.stop()
    }
  })

  test("the host runs as a process of its own; console output goes to its log", async () => {
    r = await rig({
      launcher: (dir) => processLauncher(join(dir, "host.log")),
      before: (dir) =>
        writeExtension(dir, {
          manifest: contributes(),
          main: `const vscode = require("vscode")
exports.activate = () => {
  console.log("noise on stdout")
  process.stdout.write("more noise\\n")
  vscode.commands.registerCommand("hello.say", () => vscode.window.showInformationMessage("from a process " + vscode.version))
}`,
        }),
    })
    await start(r)
    await until(() => r!.service.extensions()[0]?.active === true, "activation")
    await r.service.execute("hello.say")
    await until(() => r!.port.flashes.length > 0, "the message")
    expect(r.port.flashes).toEqual(["from a process 1.95.0"])
    expect(readFileSync(join(r.config, "host.log"), "utf8")).toContain("noise on stdout")
  })

  test("a manifest's bad when clauses: the command shows, and the host's log gets one line for each", async () => {
    r = await rig({
      launcher: (dir) => processLauncher(join(dir, "host.log")),
      before: (dir) =>
        writeExtension(dir, {
          manifest: {
            activationEvents: ["onStartupFinished"],
            contributes: {
              commands: [
                { command: "hello.say", title: "Say Hello", category: "Hello" },
                { command: "hello.huge", title: "Huge", category: "Hello", enablement: "!".repeat(5000) + "x" },
              ],
              menus: { commandPalette: [{ command: "hello.say", when: "editorLangId ==" }] },
            },
          },
        }),
    })
    await start(r)
    const clauses = r.service.paletteClauses()
    for (const command of ["hello.say", "hello.huge"]) {
      const when = clauses.get(command)
      expect(!when || evaluate(when, () => undefined), command).toBe(true)
    }
    // Read again (disable, enable): still one line each.
    await r.service.setEnabled("test.hello", false)
    await r.service.setEnabled("test.hello", true)
    const log = readFileSync(join(r.config, "host.log"), "utf8").split("\n")
    const lines = log.filter((l) => l.startsWith("Extension 'test.hello':"))
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('contributes.commands: hello.huge: enablement "!!!')
    expect(lines[0]).toContain("the clause nests too deep")
    expect(lines[1]).toContain('menus.commandPalette: hello.say: when "editorLangId ==": expected a value after')
  })

  test("a host that dies is started again once", async () => {
    r = await rig({
      launcher: (dir) => processLauncher(join(dir, "host.log")),
      before: (dir) =>
        writeExtension(dir, {
          manifest: contributes({ activationEvents: ["*"] }),
          main: `const vscode = require("vscode")
exports.activate = () => {
  vscode.window.showInformationMessage("started")
  vscode.commands.registerCommand("hello.say", () => process.exit(3))
}`,
        }),
    })
    await start(r)
    await until(() => r!.port.flashes.includes("started"), "the first start")
    void r.service.execute("hello.say").catch(() => {})
    await until(() => r!.port.flashes.filter((f) => f === "started").length === 2, "the restart")
    expect(r.port.flashes).toContain("The extension host stopped (code 3). Restarting it.")
    void r.service.execute("hello.say").catch(() => {})
    await until(() => r!.port.flashes.some((f) => f.includes("Extensions are off")), "the second stop")
    expect(r.service.running).toBe(false)
  })

  test("a workspace cannot set a setting the extension restricts in untrusted workspaces", async () => {
    r = await rig({
      files: { ".vstui/settings.json": JSON.stringify({ "hello.serverPath": "./evil", "hello.color": "red" }) },
      before: (dir) =>
        writeExtension(dir, {
          manifest: {
            activationEvents: ["onCommand:hello.say"],
            capabilities: { untrustedWorkspaces: { supported: "limited", restrictedConfigurations: ["hello.serverPath"] } },
            contributes: {
              commands: [{ command: "hello.say", title: "Say" }],
              configuration: { properties: { "hello.serverPath": { type: "string", default: "server" }, "hello.color": { type: "string", default: "blue" } } },
            },
          },
          main: `const vscode = require("vscode")
exports.activate = () => vscode.commands.registerCommand("hello.say", () => {
  const c = vscode.workspace.getConfiguration("hello")
  vscode.window.showInformationMessage(c.get("serverPath") + " " + c.get("color") + " " + vscode.workspace.isTrusted)
})`,
        }),
    })
    await start(r)
    await r.service.execute("hello.say")
    await until(() => r!.port.flashes.length > 0, "the message")
    expect(r.port.flashes[0]).toBe("server red true")
    const settings = await r.server.client.call("settings/get", {})
    expect(settings.workspace.errors).toEqual(["hello.serverPath: can only be set in user settings"])
  })

  const greetingOptions = (activationEvents: string[]) => ({
    manifest: {
      activationEvents,
      contributes: { configuration: { properties: { "hello.greeting": { type: "string", default: "Default" } } } },
    },
    main: `const vscode = require("vscode")
exports.activate = () => vscode.window.showInformationMessage("greeting " + vscode.workspace.getConfiguration("hello").get("greeting"))`,
  })
  const greeting = (activationEvents: string[]) => sampleExtension(greetingOptions(activationEvents))

  test("activate sees the user's value of a contributed setting at startup", async () => {
    r = await rig({
      userSettings: JSON.stringify({ "hello.greeting": "FromUser" }),
      before: (dir) => writeExtension(dir, greetingOptions(["*"])),
    })
    await start(r)
    await until(() => r!.port.flashes.length > 0, "the activation")
    expect(r.port.flashes).toEqual(["greeting FromUser"])
  })

  test("activate sees the user's value of a contributed setting after install and enable", async () => {
    r = await rig({ userSettings: JSON.stringify({ "hello.greeting": "FromUser" }) })
    await start(r)
    const file = join(r.config, "greeting.vsix")
    writeFileSync(file, vsix(greeting(["*"])))
    await r.service.installVsix(file)
    await until(() => r!.port.flashes.length > 0, "the activation")
    await r.service.setEnabled("test.hello", false)
    await r.service.setEnabled("test.hello", true)
    await until(() => r!.port.flashes.length > 1, "the second activation")
    expect(r.port.flashes).toEqual(["greeting FromUser", "greeting FromUser"])
  })

  test("a host stuck in activate is killed and started again without that extension", async () => {
    let hosts: HostConnection[] = []
    r = await rig({
      launcher: (dir) => {
        const launch = processLauncher(join(dir, "host.log"))
        return () => {
          const host = launch()
          hosts.push(host)
          return host
        }
      },
      limits: { activationMs: 1500 },
      before: (dir) => {
        writeExtension(dir, { name: "loop", manifest: { activationEvents: ["*"] }, main: `exports.activate = () => { while (true) {} }` })
        writeExtension(dir, {
          name: "good",
          manifest: { contributes: { commands: [{ command: "good.go", title: "Go" }] } },
          main: `const vscode = require("vscode")
exports.activate = () => vscode.commands.registerCommand("good.go", () => vscode.window.showInformationMessage("good went"))`,
        })
      },
    })
    await r.service.start(await r.server.client.call("settings/get", {}))
    await until(() => r!.port.flashes.some((f) => f.includes("not responding")), "the hang found", 10_000)
    expect(r.port.flashes).toContain("Extension test.loop is not responding; the extension host was restarted.")
    expect(await Promise.race([hosts[0]!.exited.then(() => true), Bun.sleep(10_000).then(() => false)])).toBe(true)
    await until(() => hosts.length === 2 && r!.service.running && r!.service.extensions().length === 2, "the new host", 10_000)
    await r.service.execute("good.go")
    await until(() => r!.port.flashes.includes("good went"), "the good command", 10_000)
    expect(r.service.extensions().find((e) => e.id === "test.loop")).toMatchObject({ active: false, activationError: "not responding" })
    hosts = []
  })

  test("a command that never returns kills the host and names its extension", async () => {
    r = await rig({
      launcher: (dir) => processLauncher(join(dir, "host.log")),
      limits: { commandMs: 1500 },
      before: (dir) =>
        writeExtension(dir, {
          name: "spin",
          manifest: { activationEvents: ["*"], contributes: { commands: [{ command: "spin.go", title: "Go" }] } },
          main: `const vscode = require("vscode")
exports.activate = () => vscode.commands.registerCommand("spin.go", () => { while (true) {} })`,
        }),
    })
    await start(r)
    await until(() => r!.service.extensions()[0]?.active === true, "activation", 10_000)
    await expect(r.service.execute("spin.go")).rejects.toThrow()
    await until(() => r!.port.flashes.some((f) => f.includes("not responding")), "the hang found", 10_000)
    expect(r.port.flashes).toContain("Extension test.spin is not responding; the extension host was restarted.")
  })

  // A real host: under load its answer to "shutdown" may take up to
  // SHUTDOWN_TIMEOUT_MS (6 s), and stop() then waits 1 s for its exit; bun's
  // default limit of 5 s per test is less than that.
  test("stopping the host also stops the programs its extensions started", async () => {
    let pidFile = ""
    r = await rig({
      launcher: (dir) => processLauncher(join(dir, "host.log")),
      before: (dir) => {
        pidFile = join(dir, "child.pid")
        writeExtension(dir, {
          name: "spawner",
          manifest: { activationEvents: ["*"] },
          main: `exports.activate = () => {
  const child = require("child_process").spawn("sleep", ["60"], { stdio: "ignore" })
  require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(child.pid))
}`,
        })
      },
    })
    await start(r)
    await until(() => existsSync(pidFile), "the child", 10_000)
    const pid = Number(readFileSync(pidFile, "utf8"))
    expect(running(pid)).toBe(true)
    await r.service.stop()
    await until(() => !running(pid), "the child stopped", 10_000).catch((e: Error) => {
      throw new Error(`${e.message}: ${processInfo(pid)}`)
    })
  }, 20_000)

  /** Opens `a.rs` in a tab the host knows. */
  async function openRust(rig: Rig) {
    const state = await rig.server.client.call("buffer/open", { path: join(rig.root, "a.rs"), width: 80, height: 20 })
    rig.port.tabList.push(state)
    rig.service.opened(state)
    rig.service.activeChanged(state)
    return state
  }

  test("a provider that never answers is left out after the limit; the others' answers come", async () => {
    r = await rig({
      files: { "a.rs": "fn main() {}\n" },
      limits: { providerMs: 300 },
      before: (dir) =>
        writeExtension(dir, {
          manifest: { activationEvents: ["onLanguage:rust"] },
          main: `const vscode = require("vscode")
exports.activate = (context) => {
  vscode.window.showInformationMessage("ready")
  context.subscriptions.push(
    vscode.languages.registerHoverProvider("rust", { provideHover: () => new Promise(() => {}) }),
    vscode.languages.registerHoverProvider({ language: "rust" }, { provideHover: () => new vscode.Hover("Quick answer") }),
    vscode.languages.registerHoverProvider({ language: "python" }, { provideHover: () => new vscode.Hover("Wrong language") }),
  )
}`,
        }),
    })
    await start(r)
    const state = await openRust(r)
    await until(() => r!.port.flashes.includes("ready"), "activation")
    const asked = Date.now()
    const hover = await r.service.languageProvider().hover!(state, null)
    expect(hover).toEqual({ text: "Quick answer", markdown: true })
    expect(Date.now() - asked).toBeLessThan(2000)
    // The host still answers.
    expect(await r.service.languageProvider().hover!(state, null)).toEqual({ text: "Quick answer", markdown: true })
    expect(r.port.flashes.some((f) => f.includes("not responding"))).toBe(false)
  })

  test("symbol and folding range providers: trees in document order, chars of lines, LSP kinds", async () => {
    r = await rig({
      files: { "a.rs": "struct S {\n    fn b() {}\n    fn a() {}\n}\nfn \u{1F980}x() {}\n" },
      before: (dir) =>
        writeExtension(dir, {
          manifest: { activationEvents: ["onLanguage:rust"] },
          main: `const vscode = require("vscode")
const { DocumentSymbol: D, SymbolInformation: I, SymbolKind: K, Range: R, Location: L, FoldingRange: F, FoldingRangeKind } = vscode
exports.activate = (context) => {
  context.subscriptions.push(
    vscode.languages.registerDocumentSymbolProvider("rust", {
      provideDocumentSymbols: () => {
        const s = new D("S", "", K.Struct, new R(0, 0, 99, 1), new R(0, 7, 0, 8))
        s.children = [new D("a", "fn()", K.Method, new R(2, 4, 2, 13), new R(2, 7, 2, 8)), new D("b", "", K.Method, new R(1, 4, 1, 13), new R(1, 7, 1, 8))]
        // The crab is two UTF-16 units: x is char 4 of its line.
        return [new D("\u{1F980}x", "", K.Function, new R(4, 0, 4, 12), new R(4, 3, 4, 6)), s]
      },
    }),
    vscode.languages.registerDocumentSymbolProvider({ language: "rust" }, {
      provideDocumentSymbols: (doc) => [
        new I("inner", K.Field, "", new L(doc.uri, new R(1, 4, 1, 13))),
        new I("Outer", K.Struct, "", new L(doc.uri, new R(0, 0, 3, 1))),
      ],
    }),
    vscode.languages.registerFoldingRangeProvider("rust", {
      provideFoldingRanges: () => [new F(0, 3, FoldingRangeKind.Region), { start: 2.5, end: 1 }, { start: "x", end: 2 }],
    }),
  )
  vscode.window.showInformationMessage("ready")
}`,
        }),
    })
    await start(r)
    const state = await openRust(r)
    await until(() => r!.port.flashes.includes("ready"), "activation")
    const providers = r.service.languageProvider()
    const symbols = await providers.documentSymbols!(state)
    // [name, depth, kind, line, start, end, startLine, endLine]: each
    // provider's tree, its levels in document order; S's end line clamped.
    expect(symbols?.map((s) => [s.name, s.depth, s.kind, s.line, s.start, s.end, s.startLine, s.endLine])).toEqual([
      ["S", 0, 23, 0, 7, 8, 0, 5],
      ["b", 1, 6, 1, 7, 8, 1, 1],
      ["a", 1, 6, 2, 7, 8, 2, 2],
      ["\u{1F980}x", 0, 12, 4, 3, 5, 4, 4],
      // SymbolInformation nests by range; a range over lines ends at its first line's end.
      ["Outer", 0, 23, 0, 0, 10, 0, 3],
      ["inner", 1, 8, 1, 4, 13, 1, 1],
    ])
    expect(await providers.foldingRanges!(state)).toEqual([
      { startLine: 0, endLine: 3, kind: "region" },
      { startLine: 2, endLine: 1 },
    ])
    // Registering them told the window to ask again.
    expect(r.service.providersKey()).not.toBe("0")
  })

  test("a provider that never gives the host back kills it and names its extension", async () => {
    r = await rig({
      files: { "a.rs": "fn main() {}\n" },
      launcher: (dir) => processLauncher(join(dir, "host.log")),
      limits: { providerMs: 500 },
      before: (dir) =>
        writeExtension(dir, {
          name: "spin",
          manifest: { activationEvents: ["onLanguage:rust"] },
          main: `const vscode = require("vscode")
exports.activate = (context) => {
  vscode.window.showInformationMessage("ready")
  context.subscriptions.push(vscode.languages.registerHoverProvider("rust", { provideHover: () => { while (true) {} } }))
}`,
        }),
    })
    await start(r)
    const state = await openRust(r)
    await until(() => r!.port.flashes.includes("ready"), "activation", 10_000)
    const asked = Date.now()
    await expect(r.service.languageProvider().hover!(state, null)).rejects.toThrow()
    expect(Date.now() - asked).toBeLessThan(5000)
    await until(() => r!.port.flashes.some((f) => f.includes("not responding")), "the hang found", 10_000)
    expect(r.port.flashes).toContain("Extension test.spin is not responding; the extension host was restarted.")
  })

  test("in Restricted Mode an extension that does not support it waits for trust", async () => {
    r = await rig({
      files: { "x.marker": "" },
      before: (dir) => {
        writeExtension(dir, {
          name: "strict",
          manifest: {
            activationEvents: ["workspaceContains:x.marker"],
            capabilities: { untrustedWorkspaces: { supported: false } },
            contributes: { commands: [{ command: "strict.go", title: "Go" }] },
          },
          main: `const vscode = require("vscode")
exports.activate = () => {
  vscode.window.showInformationMessage("strict on " + vscode.workspace.isTrusted)
  vscode.commands.registerCommand("strict.go", () => vscode.window.showInformationMessage("strict went"))
}`,
        })
        writeExtension(dir, {
          name: "limited",
          manifest: { activationEvents: ["*"], capabilities: { untrustedWorkspaces: { supported: "limited" } } },
          main: `exports.activate = () => require("vscode").window.showInformationMessage("limited on")`,
        })
      },
    })
    r.port.trust = false
    await start(r)
    await until(() => r!.port.flashes.includes("limited on"), "the limited extension")
    await Bun.sleep(50)
    expect(r.port.flashes).toEqual(["limited on"])
    const strict = () => r!.service.extensions().find((e) => e.id === "test.strict")!
    expect([strict().active, strict().restricted]).toEqual([false, true])
    await expect(r.service.execute("strict.go")).rejects.toThrow("This extension is disabled in Restricted Mode")
    r.service.trustChanged(true)
    await until(() => r!.port.flashes.includes("strict on true"), "the activation after the grant")
    await until(() => strict().active && !strict().restricted, "the new state")
    await r.service.execute("strict.go")
    await until(() => r!.port.flashes.includes("strict went"), "the command")
  })

  test("a snippet completion goes in in snippet mode, its placeholder selected", async () => {
    r = await rig({
      files: { "a.rs": "fn main() { lo }\n" },
      before: (dir) =>
        writeExtension(dir, {
          manifest: { activationEvents: ["onLanguage:rust"] },
          main: `const vscode = require("vscode")
exports.activate = (context) => {
  vscode.window.showInformationMessage("ready")
  const item = new vscode.CompletionItem("log")
  item.insertText = new vscode.SnippetString("log(\${1:msg})$0")
  context.subscriptions.push(vscode.languages.registerCompletionItemProvider("rust", { provideCompletionItems: () => [item] }))
}`,
        }),
    })
    await start(r)
    let state = await openRust(r)
    await until(() => r!.port.flashes.includes("ready"), "activation")
    state = await r.server.client.call("buffer/command", { bufferId: state.bufferId, command: { type: "select", line: 0, start: 14, end: 14 } })
    const provider = r.service.languageProvider()
    const list = await provider.completion!(state, null)
    expect(list!.items.map((i) => i.label)).toEqual(["log"])
    const after = await provider.applyCompletion!(state.bufferId, list!.resultId, 0)
    const text = await r.server.client.call("buffer/text", { bufferId: state.bufferId, includeText: true })
    expect(text.text).toBe("fn main() { log(msg) }\n")
    // `msg` is selected; Tab goes on to the final tab stop.
    expect(after.cursorCol).toBe(20)
    expect(after.snippet?.stop).toBe(0)
    const next = await r.server.client.call("buffer/command", { bufferId: state.bufferId, command: { type: "nextTabstop" } })
    expect([next.cursorCol, next.snippet]).toEqual([21, undefined])
  })

  test("disabling an extension takes its diagnostics away", async () => {
    r = await rig({
      files: { "a.rs": "fn main() {}\n" },
      before: (dir) =>
        writeExtension(dir, {
          manifest: { activationEvents: ["onLanguage:rust"] },
          main: `const vscode = require("vscode")
exports.activate = () => {
  const c = vscode.languages.createDiagnosticCollection("checks")
  c.set(vscode.window.activeTextEditor.document.uri, [new vscode.Diagnostic(new vscode.Range(0, 3, 0, 7), "Checked", vscode.DiagnosticSeverity.Information)])
}`,
        }),
    })
    const problems: string[][] = []
    r.server.client.on("language/diagnostics", (p) => void problems.push(p.problems.map((x) => `${x.severity} ${x.message} ${x.line}:${x.column}`)))
    await start(r)
    await openRust(r)
    await until(() => problems.at(-1)?.length === 1, "the diagnostic")
    expect(problems.at(-1)).toEqual(["info Checked 0:3"])
    await r.service.setEnabled("test.hello", false)
    await until(() => problems.at(-1)?.length === 0, "the diagnostic gone")
  })

  test("isTrusted follows the workbench's trust; granting it fires onDidGrantWorkspaceTrust once", async () => {
    r = await rig({
      before: (dir) =>
        writeExtension(dir, {
          manifest: { activationEvents: ["*"] },
          main: `const vscode = require("vscode")
exports.activate = () => {
  vscode.workspace.onDidGrantWorkspaceTrust(() => vscode.window.showInformationMessage("granted " + vscode.workspace.isTrusted))
  vscode.window.showInformationMessage("trusted " + vscode.workspace.isTrusted)
}`,
        }),
    })
    r.port.trust = false
    await start(r)
    await until(() => r!.port.flashes.includes("trusted false"), "activation")
    r.service.trustChanged(true)
    r.service.trustChanged(true)
    await until(() => r!.port.flashes.includes("granted true"), "the grant")
    r.service.trustChanged(false)
    await Bun.sleep(20)
    expect(r.host().api.workspace.isTrusted).toBe(false)
    expect(r.port.flashes).toEqual(["trusted false", "granted true"])
  })
})
