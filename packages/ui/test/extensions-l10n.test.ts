// Extensions in the display language: package.nls.<locale>.json for the
// manifest's texts, `vscode.l10n` with the extension's own bundle, and
// `vscode.env.language`.

import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import { contributedSettings, parseManifest, readNls } from "../src/extensions/manifest"
import { setMessages } from "../src/l10n"
import { spawnServer, type ServerProcess } from "../src/rpc"
import { Workbench } from "../src/workbench"
import { inProcess, rig, start, until, writeExtension, type Rig } from "./extension-harness"
import { tempDir } from "./temp"

const SERVER = join(import.meta.dir, "../../../target/debug/vstui-server")

/** An extension whose texts come in English and Korean. Its command shows
 * what the `vscode` API gives it in one line. */
function greeter(extensionsDir: string): string {
  const dir = writeExtension(extensionsDir, {
    manifest: {
      displayName: "%displayName%",
      activationEvents: ["onStartupFinished"],
      l10n: "./l10n",
      contributes: { commands: [{ command: "hello.say", title: "%say.title%", category: "%category%" }] },
    },
    main: `const vscode = require("vscode")
exports.activate = (context) => {
  context.subscriptions.push(vscode.commands.registerCommand("hello.say", () => vscode.window.showInformationMessage([
    vscode.env.language,
    vscode.l10n.t("Hello {0}", "Mina"),
    vscode.l10n.t("Bye {name}", { name: "Mina" }),
    vscode.l10n.t({ message: "Hi", comment: ["a greeting"] }),
    vscode.l10n.t({ message: "Count {0}", args: [3] }),
    vscode.l10n.t("Untranslated {0}", 1),
    Object.keys(vscode.l10n.bundle ?? {}).length,
    vscode.l10n.uri ? vscode.l10n.uri.fsPath.endsWith("bundle.l10n.ko.json") : "no uri",
    JSON.stringify(vscode.l10n.t("Line one\\nLine two")),
    JSON.stringify(vscode.l10n.t("Name:\\t{0}", "Mina")),
  ].join("|"))))
}`,
  })
  writeFileSync(join(dir, "package.nls.json"), JSON.stringify({ displayName: "Greeter", "say.title": "Say Hello", category: "Hello" }))
  writeFileSync(join(dir, "package.nls.ko.json"), JSON.stringify({ displayName: "인사 도우미", "say.title": "말하기", category: "인사" }))
  mkdirSync(join(dir, "l10n"))
  writeFileSync(
    join(dir, "l10n", "bundle.l10n.ko.json"),
    JSON.stringify({
      "Hello {0}": "안녕 {0}",
      "Bye {name}": "잘 가요 {name}",
      "Hi/a greeting": "안녕",
      "Count {0}": "{0}개",
      "Line one\nLine two": "첫 줄\n둘째 줄",
      "Name:\t{0}": "이름:\t{0}",
    }),
  )
  return dir
}

let r: Rig | null = null
afterEach(async () => {
  await r?.stop()
  r = null
  setMessages("en", {})
})

describe("extensions in the display language", () => {
  test("Korean: package.nls.ko.json, the extension's l10n bundle and env.language", async () => {
    setMessages("ko", {})
    r = await rig({ before: greeter })
    await start(r)
    expect(r.service.extensions()[0]!.displayName).toBe("인사 도우미")
    expect(r.service.commands()).toEqual([{ command: "hello.say", title: "인사: 말하기", english: "Hello: Say Hello" }])
    await r.service.execute("hello.say")
    await until(() => r!.port.flashes.some((f) => f.startsWith("ko|")), "the message")
    expect(r.port.flashes.find((f) => f.startsWith("ko|"))).toBe(`ko|안녕 Mina|잘 가요 Mina|안녕|3개|Untranslated 1|6|true|"첫 줄\\n둘째 줄"|"이름:\\tMina"`)
  })

  test("English: package.nls.json, no bundle, and no English alias", async () => {
    r = await rig({ before: greeter })
    await start(r)
    expect(r.service.extensions()[0]!.displayName).toBe("Greeter")
    expect(r.service.commands()).toEqual([{ command: "hello.say", title: "Hello: Say Hello" }])
    await r.service.execute("hello.say")
    await until(() => r!.port.flashes.some((f) => f.startsWith("en|")), "the message")
    expect(r.port.flashes.find((f) => f.startsWith("en|"))).toBe(`en|Hello Mina|Bye Mina|Hi|Count 3|Untranslated 1|0|no uri|"Line one\\nLine two"|"Name:\\tMina"`)
  })
})

test("an extension's vscode.l10n is its own when another extension's code calls it", async () => {
  setMessages("ko", {})
  const main = {
    // Calls b's API from its own command: b's code runs on top of a's.
    aaa: `const vscode = require("vscode")
exports.activate = (context) => {
  context.subscriptions.push(vscode.commands.registerCommand("aaa.ask", async () => {
    const b = vscode.extensions.getExtension("acme.bbb")
    const api = b.isActive ? b.exports : await b.activate()
    vscode.window.showInformationMessage(["ask", vscode.l10n.t("Hello"), api.greet()].join("|"))
  }))
}`,
    bbb: `const vscode = require("vscode")
exports.activate = () => ({ greet: () => vscode.l10n.t("Hello") })`,
  }
  r = await rig({
    before: (extensionsDir) => {
      for (const [name, code] of Object.entries(main)) {
        const contributes = name === "aaa" ? { commands: [{ command: "aaa.ask", title: "Ask" }] } : {}
        const dir = writeExtension(extensionsDir, { name, publisher: "acme", main: code, manifest: { activationEvents: ["onStartupFinished"], l10n: "./l10n", contributes } })
        mkdirSync(join(dir, "l10n"))
        writeFileSync(join(dir, "l10n", "bundle.l10n.ko.json"), JSON.stringify({ Hello: `${name} 안녕` }))
      }
    },
  })
  await start(r)
  await r.service.execute("aaa.ask")
  await until(() => r!.port.flashes.some((f) => f.startsWith("ask|")), "the message")
  expect(r.port.flashes.find((f) => f.startsWith("ask|"))).toBe("ask|aaa 안녕|bbb 안녕")
})

test("package.nls texts keep their line breaks and tabs; other controls go", () => {
  const dir = tempDir("vstui-nls-")
  const manifest = {
    name: "notes",
    publisher: "acme",
    version: "1.0.0",
    contributes: { configuration: { title: "Notes", properties: { "notes.style": { type: "string", description: "%style%" } } } },
  }
  writeFileSync(join(dir, "package.nls.json"), JSON.stringify({ style: "First paragraph.\n\nSecond:\tone\u001b[31m." }))
  writeFileSync(join(dir, "package.nls.ko.json"), JSON.stringify({ style: "첫 문단.\r\n\n둘째:\t하나." }))
  const english = contributedSettings(parseManifest(manifest, dir, readNls(dir, "en")))
  expect(english[0]!.description).toBe("First paragraph.\n\nSecond:\tone[31m.")
  const korean = contributedSettings(parseManifest(manifest, dir, readNls(dir, "ko")))
  expect(korean[0]!.description).toBe("첫 문단.\n\n둘째:\t하나.")
})

describe("the workbench in Korean", () => {
  let t: TestRendererSetup | null = null
  let server: ServerProcess | null = null
  let wb: Workbench | null = null
  afterEach(async () => {
    await wb?.dispose()
    await t?.dispose()
    await server?.stop()
    wb = null
    t = null
    server = null
  })

  test("the palette shows an extension's command in Korean", async () => {
    setMessages("ko", {})
    const dir = tempDir("vstui-wb-l10n-")
    const config = tempDir("vstui-config-")
    writeFileSync(join(config, "settings.json"), JSON.stringify({ "security.workspace.trust.enabled": false }))
    const extensionsDir = tempDir("vstui-extensions-")
    greeter(extensionsDir)
    server = spawnServer(SERVER, dir, join(config, "server.log"), { VSTUI_CONFIG_DIR: config, HOME: tempDir("vstui-home-") })
    const { root } = await server.client.call("initialize", {})
    t = await createTestRenderer({ width: 100, height: 24, exitOnCtrlC: false })
    wb = new Workbench(t.renderer, server.client, root, {
      onQuit: () => {},
      clipboard: { write: () => {} },
      extensions: { dir: extensionsDir, launcher: inProcess().launcher },
    })
    await wb.start()
    const setup = t
    const shows = async (text: string): Promise<string> => {
      const deadline = Date.now() + 10_000
      let frame = ""
      while (Date.now() < deadline) {
        await setup.renderOnce()
        frame = setup.captureCharFrame()
        if (frame.includes(text)) return frame
        await Bun.sleep(5)
      }
      throw new Error(`screen never showed ${text}:\n${frame}`)
    }
    // The extension's commands are listed once its host answered: typing
    // again lists the commands again.
    t.mockInput.pressKey("F1")
    await t.mockInput.typeText("말하기")
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      await t.renderOnce()
      if (t.captureCharFrame().includes("인사: 말하기")) break
      t.mockInput.pressBackspace()
      await t.mockInput.typeText("기")
      await Bun.sleep(50)
    }
    // Its English title shows next to it, as VS Code shows a command's alias.
    expect(await shows("인사: 말하기")).toContain("Hello: Say Hello")
    t.mockInput.pressEscape()
    const closed = Date.now() + 10_000
    while (Date.now() < closed && t.captureCharFrame().includes(">말하기")) {
      await Bun.sleep(20)
      await t.renderOnce()
    }
    // And it is found by the English title.
    t.mockInput.pressKey("F1")
    await t.mockInput.typeText("Hello: Say Hello")
    await shows(">Hello: Say Hello")
    await shows("인사: 말하기")
    t.mockInput.pressEnter()
    await shows("ko|안녕 Mina")
  })
})
