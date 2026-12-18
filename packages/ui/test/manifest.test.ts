import { describe, expect, test } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { contributedSettings, localizeManifest, parseManifest, readNls, settingTitle } from "../src/extensions/manifest"
import { tempDir } from "./temp"

const BASE = { name: "hello", publisher: "Acme", version: "1.2.3", displayName: "Hello World", description: "Says hello.", engines: { vscode: "^1.80.0" } }

describe("extension manifest", () => {
  test("reads identity, main and activation events with implicit command events", () => {
    const m = parseManifest(
      {
        ...BASE,
        main: "./out/extension.js",
        activationEvents: ["onLanguage:python", "onCommand:hello.old"],
        contributes: { commands: [{ command: "hello.say", title: "Say Hello", category: "Hello" }, { command: "hello.old", title: "Old" }] },
      },
      "/ext/acme.hello-1.2.3",
    )
    expect(m.id).toBe("Acme.hello")
    expect(m.key).toBe("acme.hello")
    expect(m.main).toBe("/ext/acme.hello-1.2.3/out/extension.js")
    expect(m.activationEvents).toEqual(["onLanguage:python", "onCommand:hello.old", "onCommand:hello.say"])
    expect(m.commands).toEqual([
      { command: "hello.say", title: "Say Hello", category: "Hello" },
      { command: "hello.old", title: "Old", category: undefined },
    ])
  })

  test("menus.commandPalette and a command's enablement; a bad clause is no clause, with a warning", () => {
    const m = parseManifest(
      {
        ...BASE,
        contributes: {
          commands: [
            { command: "hello.say", title: "Say", enablement: "editorLangId == markdown" },
            { command: "hello.bad", title: "Bad", enablement: "a &&" },
          ],
          menus: {
            commandPalette: [
              { command: "hello.say", when: "false" },
              { command: "hello.say", when: "resourceExtname == .md" },
              { command: "hello.bad", when: "(a" },
              { command: "hello.always" },
              { submenu: "hello.menu" },
              "junk",
            ],
            "editor/context": [{ command: "hello.say", when: "editorFocus" }],
          },
        },
      },
      "/ext/x",
    )
    expect(m.commands.map((c) => [c.command, c.enablement])).toEqual([
      ["hello.say", "editorLangId == markdown"],
      ["hello.bad", undefined],
    ])
    expect(m.commandPalette).toEqual([
      { command: "hello.say", when: "false" },
      { command: "hello.say", when: "resourceExtname == .md" },
      { command: "hello.bad", when: null },
      { command: "hello.always", when: null },
    ])
    expect(m.warnings).toEqual([
      'contributes.commands: hello.bad: enablement "a &&": the clause ends too soon',
      'menus.commandPalette: hello.bad: when "(a": a ( is not closed',
    ])
    const huge = parseManifest({ ...BASE, contributes: { menus: { commandPalette: [{ command: "x", when: "(".repeat(5000) }] } } }, "/ext/x")
    expect([huge.commandPalette, huge.warnings.length]).toEqual([[{ command: "x", when: null }], 1])
    expect(parseManifest(BASE, "/ext/x")).toMatchObject({ commandPalette: [], warnings: [] })
  })

  test("an extension without main is never activated", () => {
    const m = parseManifest({ ...BASE, contributes: { themes: [{ label: "Dark", path: "./t.json" }] } }, "/ext/x")
    expect(m.main).toBeUndefined()
    expect(m.themes).toEqual([{ label: "Dark", path: "./t.json" }])
  })

  test("refuses a manifest without a name, publisher or version", () => {
    expect(() => parseManifest({ name: "x", version: "1.0.0" }, "/e")).toThrow("package.json has no publisher")
    expect(() => parseManifest(null, "/e")).toThrow("package.json is not an object")
  })

  test("keybindings take the platform key; cmd becomes ctrl", () => {
    const m = parseManifest(
      { ...BASE, contributes: { keybindings: [{ command: "a", key: "ctrl+alt+h", mac: "cmd+alt+h", when: "editorTextFocus" }, { command: "b" }] } },
      "/e",
    )
    expect(m.keybindings).toEqual([{ command: "a", key: process.platform === "darwin" ? "cmd+alt+h" : "ctrl+alt+h", when: "editorTextFocus", args: undefined }])
  })

  test("contributed languages map file extensions to language ids", () => {
    const m = parseManifest({ ...BASE, contributes: { languages: [{ id: "toml", extensions: [".toml"], filenames: ["Cargo.lock"] }] } }, "/e")
    expect(m.languages).toEqual([{ id: "toml", extensions: [".toml"], filenames: ["Cargo.lock"] }])
  })

  test("titles come from the last part of the key", () => {
    expect(settingTitle("hello.greetingText")).toBe("Greeting Text")
    expect(settingTitle("hello.loud")).toBe("Loud")
    expect(settingTitle("a.b.enableCSSLint")).toBe("Enable CSS Lint")
  })
})

describe("contributed settings", () => {
  const manifest = parseManifest(
    {
      ...BASE,
      contributes: {
        configuration: {
          title: "Hello",
          properties: {
            "hello.loud": { type: "boolean", default: true, description: "Shout." },
            "hello.count": { type: "integer", default: 2, minimum: 1, maximum: 9, markdownDescription: "How **many**." },
            "hello.free": { type: "integer" },
            "hello.ratio": { type: "number", default: 0.5, minimum: 0 },
            "hello.mood": { type: "string", enum: ["happy", "sad"], default: "sad" },
            "hello.name": { type: "string", default: "World" },
            "hello.names": { type: "array", items: { type: "string" }, default: ["a"] },
            "hello.path": { type: "string", scope: "machine", default: "" },
            "hello.app": { type: "boolean", scope: "application" },
            "hello.obj": { type: "object", default: { a: 1 } },
            "hello.either": { type: ["string", "null"], default: null },
          },
        },
      },
    },
    "/e",
  )

  test("map the JSON schema subset to setting kinds", () => {
    const settings = contributedSettings(manifest)
    expect(settings.map((s) => [s.key, s.kind, s.default, s.userOnly])).toEqual([
      ["hello.loud", { type: "boolean" }, true, false],
      ["hello.count", { type: "integer", min: 1, max: 9 }, 2, false],
      ["hello.free", { type: "integer", min: -9007199254740991, max: 9007199254740991 }, 0, false],
      ["hello.ratio", { type: "number", min: 0, max: null }, 0.5, false],
      ["hello.mood", { type: "enum", options: ["happy", "sad"] }, "sad", false],
      ["hello.name", { type: "string" }, "World", false],
      ["hello.names", { type: "stringList" }, ["a"], false],
      ["hello.path", { type: "string" }, "", true],
      ["hello.app", { type: "boolean" }, false, true],
    ])
    expect(settings[0]).toMatchObject({ title: "Loud", group: "Hello", description: "Shout." })
    expect(settings[1]!.description).toBe("How **many**.")
  })

  test("defaults of every key, also of types the settings view does not edit", () => {
    expect(manifest.defaults["hello.obj"]).toEqual({ a: 1 })
    expect(manifest.defaults["hello.either"]).toBeNull()
    expect(manifest.defaults["hello.loud"]).toBe(true)
  })

  test("a configuration list and a missing title use the display name", () => {
    const m = parseManifest({ ...BASE, contributes: { configuration: [{ properties: { "x.a": { type: "boolean" } } }] } }, "/e")
    expect(contributedSettings(m)[0]!.group).toBe("Hello World")
  })

  test("integer bounds past what a number holds exactly are clamped; infinite bounds are dropped", () => {
    const m = parseManifest(
      {
        ...BASE,
        contributes: {
          configuration: {
            properties: {
              "big.int": { type: "integer", minimum: -1e30, maximum: 1e30, default: 1e20 },
              "big.num": { type: "number", minimum: -Infinity, maximum: Infinity, default: 1 },
              "big.empty": { type: "integer", minimum: 5, maximum: 1 },
            },
          },
        },
      },
      "/e",
    )
    expect(contributedSettings(m).map((s) => [s.key, s.kind, s.default])).toEqual([
      ["big.int", { type: "integer", min: -9007199254740991, max: 9007199254740991 }, 9007199254740991],
      ["big.num", { type: "number", min: null, max: null }, 1],
    ])
  })

  test("settings an extension restricts in untrusted workspaces are user-only", () => {
    const m = parseManifest(
      {
        ...BASE,
        capabilities: { untrustedWorkspaces: { supported: "limited", restrictedConfigurations: ["hello.serverPath"] } },
        contributes: { configuration: { properties: { "hello.serverPath": { type: "string" }, "hello.color": { type: "string" } } } },
      },
      "/e",
    )
    expect(contributedSettings(m).map((s) => [s.key, s.userOnly])).toEqual([
      ["hello.serverPath", true],
      ["hello.color", false],
    ])
  })
})


describe("package.nls", () => {
  const MANIFEST = {
    ...BASE,
    displayName: "%displayName%",
    description: "%description%",
    contributes: {
      commands: [{ command: "hello.say", title: "%say.title%", category: "%category%" }, { command: "hello.plain", title: "Plain" }],
      configuration: { title: "%config.title%", properties: { "hello.greeting": { type: "string", default: "hi", description: "%greeting.description%" } } },
      views: { explorer: [{ id: "hello.view", name: "%view.name%" }] },
    },
  }
  const nlsDir = (files: Record<string, unknown>) => {
    const dir = tempDir("vstui-nls-")
    for (const [name, json] of Object.entries(files)) writeFileSync(join(dir, name), typeof json === "string" ? json : JSON.stringify(json))
    return dir
  }
  const ENGLISH = {
    displayName: "Hello World",
    description: "Says hello.",
    "say.title": "Say Hello",
    category: "Hello",
    "config.title": "Hello",
    "greeting.description": { message: "The greeting.", comment: ["shown in settings"] },
    "view.name": "Greetings",
  }

  test("%key% values take the locale's messages, then package.nls.json", () => {
    const dir = nlsDir({ "package.nls.json": ENGLISH, "package.nls.ko.json": { displayName: "헬로 월드", "say.title": "인사하기", category: "인사", "view.name": "인사말" } })
    const m = parseManifest(MANIFEST, dir, readNls(dir, "ko"))
    expect(m.displayName).toBe("헬로 월드")
    // Not in the Korean file: English.
    expect(m.description).toBe("Says hello.")
    expect(m.commands).toEqual([
      { command: "hello.say", title: "인사하기", category: "인사", english: "Hello: Say Hello" },
      { command: "hello.plain", title: "Plain", category: undefined },
    ])
    const settings = contributedSettings(m)
    expect(settings[0]).toMatchObject({ key: "hello.greeting", group: "Hello", description: "The greeting." })
    expect((m.packageJSON.contributes as { views: { explorer: { name: string }[] } }).views.explorer[0]!.name).toBe("인사말")
  })

  test("the language of a regional locale, and English without a locale file", () => {
    const dir = nlsDir({ "package.nls.json": ENGLISH, "package.nls.zh.json": { "say.title": "说你好" }, "package.nls.zh-tw.json": { "say.title": "說你好" } })
    expect(parseManifest(MANIFEST, dir, readNls(dir, "zh-tw")).commands[0]!.title).toBe("說你好")
    expect(parseManifest(MANIFEST, dir, readNls(dir, "zh-cn")).commands[0]!.title).toBe("说你好")
    const english = parseManifest(MANIFEST, dir, readNls(dir, "en")).commands[0]!
    expect(english).toEqual({ command: "hello.say", title: "Say Hello", category: "Hello" })
    expect(parseManifest(MANIFEST, dir, readNls(dir, "ja")).commands[0]!.title).toBe("Say Hello")
  })

  test("with no package.nls.json, a %key% is no English title next to the translated one", () => {
    const dir = nlsDir({ "package.nls.ko.json": { "say.title": "인사하기", category: "인사" } })
    const say = parseManifest(MANIFEST, dir, readNls(dir, "ko")).commands[0]!
    expect(say).toEqual({ command: "hello.say", title: "인사하기", category: "인사" })
    // Only the title has no English: the category alone is no alias either.
    const half = nlsDir({ "package.nls.json": { category: "Hello" }, "package.nls.ko.json": { "say.title": "인사하기", category: "인사" } })
    expect(parseManifest(MANIFEST, half, readNls(half, "ko")).commands[0]!.english).toBeUndefined()
  })

  test("an unknown key stays; control characters go; a malformed file is left out", () => {
    const dir = nlsDir({ "package.nls.json": { "say.title": "Say\u001b[31m Hello\u0007" }, "package.nls.ko.json": "{ nope" })
    const m = parseManifest(MANIFEST, dir, readNls(dir, "ko"))
    expect(m.commands[0]!.title).toBe("Say[31m Hello")
    expect(m.displayName).toBe("%displayName%")
    expect(m.commands[0]!.category).toBe("%category%")
  })

  test("no nls files: the manifest as written", () => {
    const dir = nlsDir({})
    expect(localizeManifest(MANIFEST, readNls(dir, "ko"))).toEqual(MANIFEST)
    expect(parseManifest(MANIFEST, dir).displayName).toBe("%displayName%")
  })
})
