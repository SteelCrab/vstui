import { KeyEvent } from "@opentui/core"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { isPrintable } from "./keymap"

// Kitty may report the physical Enter/Space key together with the text
// committed by the IME. Route the commit as text before looking up commands.
export function committedKey(key: KeyEvent): KeyEvent {
  if (key.source !== "kitty" || key.ctrl || key.meta || key.option || key.super || key.hyper
    || key.name === key.sequence || !/\p{Script=Hangul}/u.test(key.sequence) || !isPrintable(key.sequence)) return key
  return new KeyEvent({ ...key, name: key.sequence })
}

export function inputSourceKey(key: KeyEvent): boolean {
  return key.name === "space" && key.ctrl && !key.meta && !key.shift && !key.option && !key.super && !key.hyper
    && key.eventType === "press" && !key.repeated
}

export type InputSource = "ko" | "en" | "missing" | "failed"

// Text Input Sources chooses the most recently used enabled keyboard for
// each language. No keyboard installation, defaults writes or synthetic keys.
export const sourceScript = `ObjC.import("Carbon")
function run(args) {
  function property(source, key) {
    return ObjC.deepUnwrap(ObjC.castRefToObject($.TISGetInputSourceProperty(source, key)))
  }
  function language(source) {
    return property(source, $.kTISPropertyInputSourceLanguages)[0].split("-")[0]
  }
  var current = $.TISCopyCurrentKeyboardInputSource()
  if (ObjC.castRefToObject(current).isNil()) return "failed"
  var target = language(current) === "ko" ? "en" : "ko"
  var next = $.TISCopyInputSourceForLanguage($(target))
  if (ObjC.castRefToObject(next).isNil()
      || !property(next, $.kTISPropertyInputSourceIsEnabled)
      || !property(next, $.kTISPropertyInputSourceIsSelectCapable)
      || property(next, $.kTISPropertyInputSourceCategory) !== ObjC.deepUnwrap(ObjC.castRefToObject($.kTISCategoryKeyboardInputSource))
      || language(next) !== target) return "missing"
  if (args[0] === "check") return target
  if (args[0] !== "switch" || $.TISSelectInputSource(next) !== 0) return "failed"
  return target
}`

export async function switchInputSource(): Promise<InputSource> {
  if (process.platform !== "darwin") return "failed"
  try {
    const result = await promisify(execFile)("/usr/bin/osascript", ["-l", "JavaScript", "-e", sourceScript, "switch"],
      { cwd: "/", env: { PATH: "/usr/bin:/bin" }, timeout: 2000, maxBuffer: 2048 })
    const value = result.stdout.trim()
    return value === "ko" || value === "en" || value === "missing" ? value : "failed"
  } catch {
    return "failed"
  }
}
