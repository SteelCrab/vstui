// The display language: locale choice (VS Code's order), argv.json, the
// message bundles and `t()`.

import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { bundlePath, currentLocale, LOCALES, availableLocales, loadLocale, plural, setMessages, t, translate, upper, format } from "../src/l10n"
import { argvPath, configDir, normalizeLocale, readArgvLocale, resolveLocale, startLocale, useLocale, writeArgvLocale } from "../src/locale"
import { tempDir } from "./temp"

afterEach(() => setMessages("en", {}))

describe("normalizeLocale", () => {
  test("system locale names become VS Code's ids", () => {
    expect(normalizeLocale("ko_KR.UTF-8")).toBe("ko")
    expect(normalizeLocale("ja_JP.eucJP")).toBe("ja")
    expect(normalizeLocale("zh_CN.UTF-8")).toBe("zh-cn")
    expect(normalizeLocale("zh_TW")).toBe("zh-tw")
    expect(normalizeLocale("zh_HK.UTF-8")).toBe("zh-tw")
    expect(normalizeLocale("zh-Hant")).toBe("zh-tw")
    expect(normalizeLocale("zh")).toBe("zh-cn")
    expect(normalizeLocale("pt_BR.UTF-8")).toBe("pt-br")
    expect(normalizeLocale("de_DE@euro")).toBe("de")
    expect(normalizeLocale("fr-CA")).toBe("fr")
    expect(normalizeLocale("en_US.UTF-8")).toBe("en")
    expect(normalizeLocale("KO")).toBe("ko")
  })

  test("C and POSIX are English; nothing is no locale", () => {
    expect(normalizeLocale("C")).toBe("en")
    expect(normalizeLocale("C.UTF-8")).toBe("en")
    expect(normalizeLocale("POSIX")).toBe("en")
    expect(normalizeLocale("")).toBeNull()
    expect(normalizeLocale("   ")).toBeNull()
  })

  test("a language without a pack keeps its own id", () => {
    expect(normalizeLocale("sv_SE.UTF-8")).toBe("sv")
  })
})

describe("resolveLocale", () => {
  const options = { available: ["en", "ko", "ja", "zh-cn"], preferred: [] }

  test("the system follows desktop preferences in order and skips unavailable packs", () => {
    const env = { LANG: "en_US.UTF-8", LC_ALL: "C.UTF-8" }
    const desktop = { env, available: options.available, preferred: ["sv-SE", "ko-KR", "ja-JP"] }
    expect(resolveLocale(desktop)).toBe("ko")
    expect(resolveLocale({ ...desktop, argv: "system" })).toBe("ko")
    expect(resolveLocale({ ...desktop, argv: "ja" })).toBe("ja")
    expect(resolveLocale({ ...desktop, flag: "system", argv: "ja" })).toBe("ko")
    expect(resolveLocale({ ...desktop, flag: "en", argv: "ja" })).toBe("en")
    expect(resolveLocale({ ...desktop, preferred: ["sv-SE"] })).toBe("en")
  })

  test("--locale first, then argv.json, then LC_ALL, LC_MESSAGES and LANG", () => {
    const env = { LC_ALL: "zh_CN.UTF-8", LC_MESSAGES: "ja_JP.UTF-8", LANG: "ko_KR.UTF-8" }
    expect(resolveLocale({ flag: "ja", argv: "ko", env, ...options })).toBe("ja")
    expect(resolveLocale({ argv: "ko", env, ...options })).toBe("ko")
    expect(resolveLocale({ env, ...options })).toBe("zh-cn")
    expect(resolveLocale({ env: { LC_MESSAGES: "ja_JP.UTF-8", LANG: "ko_KR.UTF-8" }, ...options })).toBe("ja")
    expect(resolveLocale({ env: { LC_ALL: "", LANG: "ko_KR.UTF-8" }, ...options })).toBe("ko")
    expect(resolveLocale({ env: { LANGUAGE: "sv:ko", LANG: "en_US" }, ...options })).toBe("ko")
    expect(resolveLocale({ env: { LC_ALL: "ja_JP", LANGUAGE: "ko" }, ...options })).toBe("ja")
    expect(resolveLocale({ env: {}, ...options })).toBe("en")
  })

  test("the first locale given decides; one without a pack is English", () => {
    expect(resolveLocale({ flag: "sv", env: { LANG: "ko_KR.UTF-8" }, ...options })).toBe("en")
    expect(resolveLocale({ argv: "en", env: { LANG: "ko_KR.UTF-8" }, ...options })).toBe("en")
    expect(resolveLocale({ env: { LC_ALL: "C", LANG: "ko_KR.UTF-8" }, ...options })).toBe("en")
    expect(resolveLocale({ env: { LANG: "POSIX" }, ...options })).toBe("en")
  })
})

describe("argv.json", () => {
  test("lives in the user config folder, as settings.json", () => {
    expect(configDir({ VSTUI_CONFIG_DIR: "/v", XDG_CONFIG_HOME: "/x", HOME: "/h" })).toBe("/v")
    expect(configDir({ XDG_CONFIG_HOME: "/x", HOME: "/h" })).toBe("/x/vstui")
    expect(configDir({ HOME: "/h" })).toBe("/h/.config/vstui")
    expect(argvPath({ VSTUI_CONFIG_DIR: "/v" })).toBe("/v/argv.json")
  })

  test("reads the locale of JSON with comments; a missing file has none", () => {
    const dir = tempDir("vstui-argv-")
    const path = join(dir, "argv.json")
    expect(readArgvLocale(path)).toEqual({ locale: null, error: null })
    writeFileSync(path, '// VS Code\n{\n  /* the language */ "locale": "ko", // here\n  "disable-hardware-acceleration": true,\n}\n')
    expect(readArgvLocale(path)).toEqual({ locale: "ko", error: null })
  })

  test("a malformed file has no locale and says why", () => {
    const dir = tempDir("vstui-argv-")
    const path = join(dir, "argv.json")
    writeFileSync(path, '{ "locale": ')
    const read = readArgvLocale(path)
    expect(read.locale).toBeNull()
    expect(read.error).toContain("argv.json")
    writeFileSync(path, '{ "locale": 3 }')
    expect(readArgvLocale(path).error).toContain("locale")
    writeFileSync(path, "[]")
    expect(readArgvLocale(path).error).toContain("argv.json")
  })

  test("writing the locale keeps the other keys and the comments", () => {
    const dir = tempDir("vstui-argv-")
    const path = join(dir, "argv.json")
    writeArgvLocale(path, "ja")
    expect(readArgvLocale(path)).toEqual({ locale: "ja", error: null })
    writeFileSync(path, '// mine\n{\n  "enable-crash-reporter": false, // keep\n  "locale": "ko"\n}\n')
    writeArgvLocale(path, "de")
    const text = readFileSync(path, "utf8")
    expect(text).toContain("// mine")
    expect(text).toContain('"enable-crash-reporter": false, // keep')
    expect(readArgvLocale(path)).toEqual({ locale: "de", error: null })
    writeFileSync(path, '{\n  "enable-crash-reporter": false\n}\n')
    writeArgvLocale(path, "fr")
    expect(readArgvLocale(path)).toEqual({ locale: "fr", error: null })
    expect(readFileSync(path, "utf8")).toContain('"enable-crash-reporter": false')
    writeFileSync(path, "{}")
    writeArgvLocale(path, "it")
    expect(readArgvLocale(path)).toEqual({ locale: "it", error: null })
  })

  test("a malformed file is not overwritten", () => {
    const dir = tempDir("vstui-argv-")
    const path = join(dir, "argv.json")
    writeFileSync(path, '{ "locale": ')
    expect(() => writeArgvLocale(path, "ko")).toThrow("argv.json")
    expect(readFileSync(path, "utf8")).toBe('{ "locale": ')
  })

  test("of two \"locale\" keys, the last is read and written, as JSON reads it", () => {
    const path = join(tempDir("vstui-argv-"), "argv.json")
    writeFileSync(path, '{ "locale": "ja", "locale": "de" }')
    expect(readArgvLocale(path).locale).toBe("de")
    writeArgvLocale(path, "ko")
    expect(readArgvLocale(path).locale).toBe("ko")
    expect(readFileSync(path, "utf8")).toBe('{ "locale": "ja", "locale": "ko" }')
  })

  test("a byte order mark is read past and kept", () => {
    const path = join(tempDir("vstui-argv-"), "argv.json")
    writeFileSync(path, '\uFEFF{\n\t// mine\n\t"locale": "ja"\n}\n')
    expect(readArgvLocale(path)).toEqual({ locale: "ja", error: null })
    writeArgvLocale(path, "ko")
    expect(readFileSync(path, "utf8")).toBe('\uFEFF{\n\t// mine\n\t"locale": "ko"\n}\n')
    writeFileSync(path, "\uFEFF{}")
    writeArgvLocale(path, "de")
    expect(readArgvLocale(path)).toEqual({ locale: "de", error: null })
    expect(readFileSync(path, "utf8").startsWith("\uFEFF{")).toBe(true)
  })

  test("the folder is made when it is missing", () => {
    const path = join(tempDir("vstui-argv-"), "new", "argv.json")
    writeArgvLocale(path, "ko")
    expect(readArgvLocale(path)).toEqual({ locale: "ko", error: null })
  })
})

describe("t", () => {
  test("English is the key; placeholders take the arguments", () => {
    expect(t("Copied {0}", "https://example.com")).toBe("Copied https://example.com")
    expect(t("{1} of {0}", 3, 1)).toBe("1 of 3")
    expect(t("No {0} here")).toBe("No {0} here")
  })

  test("a bundle translates; a missing message stays English", () => {
    setMessages("ko", { "Copied {0}": "{0} 복사함", Explorer: "탐색기" })
    expect(currentLocale()).toBe("ko")
    expect(t("Copied {0}", "x")).toBe("x 복사함")
    expect(t("Not translated")).toBe("Not translated")
    expect(translate("Explorer")).toBe("탐색기")
    expect(translate("Search")).toBe("Search")
  })

  test("format keeps braces it has no argument for", () => {
    expect(format("{0} and {2}", ["a"])).toBe("a and {2}")
  })

  test("plural picks the form for the count", () => {
    expect(plural(1, t("{0} file", 1), t("{0} files", 1))).toBe("1 file")
    expect(plural(2, t("{0} file", 2), t("{0} files", 2))).toBe("2 files")
  })

  test("upper follows the language: Turkish dotted I", () => {
    setMessages("tr", {})
    expect(upper("dizin")).toBe("DİZİN")
    setMessages("en", {})
    expect(upper("dizin")).toBe("DIZIN")
  })
})

describe("bundles", () => {
  test("the 14 language packs of VS Code, with native names", () => {
    expect(LOCALES.map((l) => l.id)).toEqual(["zh-cn", "zh-tw", "ja", "ko", "de", "fr", "es", "it", "pt-br", "ru", "tr", "pl", "cs", "hu"])
    expect(LOCALES.find((l) => l.id === "ko")?.name).toBe("한국어")
    expect(LOCALES.find((l) => l.id === "pt-br")?.name).toBe("Português (Brasil)")
  })

  test("available: English and the locales with a bundle", () => {
    const dir = tempDir("vstui-l10n-")
    writeFileSync(bundlePath("ko", dir), "{}")
    writeFileSync(bundlePath("xx", dir), "{}")
    expect(availableLocales(dir)).toEqual(["en", "ko"])
  })

  test("loading a bundle strips control characters", () => {
    const dir = tempDir("vstui-l10n-")
    writeFileSync(bundlePath("ko", dir), JSON.stringify({ Explorer: "탐\u001b[31m색\u0007기\u009b", Search: 3, "Go\u0000": "x" }))
    expect(loadLocale("ko", dir)).toBeNull()
    expect(currentLocale()).toBe("ko")
    expect(t("Explorer")).toBe("탐[31m색기")
    // Not a string: the message stays English.
    expect(t("Search")).toBe("Search")
  })

  test("a malformed bundle falls back to English with one message", () => {
    const dir = tempDir("vstui-l10n-")
    writeFileSync(bundlePath("ko", dir), "{ nope")
    setMessages("ja", { Explorer: "エクスプローラー" })
    const error = loadLocale("ko", dir)
    expect(error).toContain("bundle.l10n.ko.json")
    expect(currentLocale()).toBe("en")
    expect(t("Explorer")).toBe("Explorer")
    writeFileSync(bundlePath("ko", dir), "[]")
    expect(loadLocale("ko", dir)).toContain("bundle.l10n.ko.json")
  })

  test("English and a locale without a bundle load no messages", () => {
    const dir = tempDir("vstui-l10n-")
    mkdirSync(join(dir, "sub"))
    expect(loadLocale("en", dir)).toBeNull()
    expect(currentLocale()).toBe("en")
    expect(loadLocale("sv", dir)).toBeNull()
    expect(currentLocale()).toBe("en")
  })
})

describe("startLocale", () => {
  const setup = () => {
    const l10n = tempDir("vstui-l10n-")
    writeFileSync(bundlePath("ko", l10n), JSON.stringify({ Explorer: "탐색기" }))
    writeFileSync(bundlePath("ja", l10n), JSON.stringify({ Explorer: "エクスプローラー" }))
    const config = tempDir("vstui-config-")
    return { l10n, config, env: { VSTUI_CONFIG_DIR: config, LANG: "ja_JP.UTF-8" } }
  }

  test("loads the language --locale, argv.json or the system names", () => {
    const { l10n, config, env } = setup()
    expect(startLocale({ flag: "ko", env, dir: l10n })).toEqual({ locale: "ko", notice: null })
    expect(t("Explorer")).toBe("탐색기")
    expect(startLocale({ flag: null, env, dir: l10n, preferred: [] })).toEqual({ locale: "ja", notice: null })
    writeFileSync(join(config, "argv.json"), '{ "locale": "ko" }')
    expect(startLocale({ flag: null, env, dir: l10n, preferred: [] })).toEqual({ locale: "ko", notice: null })
  })

  test("the saved system choice follows OS changes without writing a fixed locale", () => {
    const { l10n, config, env } = setup()
    const file = join(config, "argv.json")
    const start = (preferred: string[]) => startLocale({ env, dir: l10n, preferred }).locale
    expect(start(["ko-KR"])).toBe("ko")
    expect(readArgvLocale(file).locale).toBeNull()
    writeArgvLocale(file, "ko")
    expect(start(["ja-JP"])).toBe("ko")
    writeArgvLocale(file, "system")
    expect(start(["ja-JP"])).toBe("ja")
    expect(start(["ko-KR"])).toBe("ko")
    expect(readArgvLocale(file).locale).toBe("system")
  })

  test("a malformed argv.json or bundle means English, with one message", () => {
    const { l10n, config, env } = setup()
    writeFileSync(join(config, "argv.json"), '{ "locale": "ko", ')
    const bad = startLocale({ flag: null, env, dir: l10n, preferred: [] })
    expect(bad.locale).toBe("en")
    expect(bad.notice).toContain("argv.json")
    expect(t("Explorer")).toBe("Explorer")
    writeFileSync(join(config, "argv.json"), '{ "locale": "ko" }')
    writeFileSync(bundlePath("ko", l10n), "{")
    const broken = startLocale({ flag: null, env, dir: l10n, preferred: [] })
    expect(broken.locale).toBe("en")
    expect(broken.notice).toContain("bundle.l10n.ko.json")
  })

  test("a restart loads the language as a start does, with the same message", () => {
    const { l10n } = setup()
    expect(useLocale("ko", l10n)).toBeNull()
    expect(t("Explorer")).toBe("탐색기")
    writeFileSync(bundlePath("ja", l10n), "{")
    const notice = useLocale("ja", l10n)
    expect(notice).toStartWith("The display language could not be loaded: ")
    expect(notice).toContain("bundle.l10n.ja.json")
    expect(currentLocale()).toBe("en")
  })

  test("a workspace cannot set the locale: only the user's argv.json is read", () => {
    const { l10n, env } = setup()
    const workspace = tempDir("vstui-ws-")
    for (const folder of [".vstui", ".vscode"]) {
      mkdirSync(join(workspace, folder))
      writeFileSync(join(workspace, folder, "argv.json"), '{ "locale": "ko" }')
      writeFileSync(join(workspace, folder, "settings.json"), '{ "locale": "ko" }')
    }
    const cwd = process.cwd()
    process.chdir(workspace)
    try {
      expect(startLocale({ flag: null, env, dir: l10n, preferred: [] }).locale).toBe("ja")
    } finally {
      process.chdir(cwd)
    }
  })
})

test("a message spelled like an object property is still text", () => {
  setMessages("ko", {})
  expect(t("constructor")).toBe("constructor")
  expect(translate("toString")).toBe("toString")
})
