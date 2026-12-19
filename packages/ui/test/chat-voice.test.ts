// Every test injects a fake recorder. These tests never ask for microphone access.
import { expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { Conversations } from "../src/agent-workspace"
import { ChatVoice } from "../src/chat-voice"
import { voiceChannel, type Recorder, type VoiceError, type VoiceEvent } from "../src/macos-voice"

function setup() {
  const sessions = new Conversations()
  const chat = sessions.active
  const states: string[] = []
  const errors: string[] = []
  const calls: string[] = []
  const recorders: ((event: VoiceEvent) => void)[] = []
  const mock: Recorder = (locale, emit) => {
    calls.push(locale)
    recorders.push(emit)
    return { stop: () => { calls.push("stop") }, cancel: () => { calls.push("cancel") } }
  }
  const voice = new ChatVoice({
    changed: () => states.push(voice.state),
    failed: message => errors.push(message),
  }, mock)
  const emit = (event: VoiceEvent) => recorders.at(-1)!(event)
  return { sessions, chat, states, errors, calls, recorders, voice, emit }
}

test("the mic button starts a single session and Stop only inserts an editable draft", () => {
  const { voice, chat, calls, states, errors, emit } = setup()
  chat.input.set("draft")
  expect(voice.label).toBe("Voice Input")
  expect(calls).toEqual([])
  voice.toggle(chat, "ko")
  expect(voice.label).toBe("Preparing microphone…")
  expect(voice.chat).toBe(chat)
  voice.start(chat, "en-US")
  expect(calls).toEqual(["ko-KR"])
  emit({ event: "recording" })
  expect(voice.label).toBe("Recording…")
  voice.toggle(chat)
  expect(voice.label).toBe("Transcribing…")
  voice.stop()
  expect(calls).toEqual(["ko-KR", "stop"])
  chat.input.insert(" changed")
  chat.input.selectFrom(0)
  emit({ event: "transcript", text: "  안녕하세요\n문서 확인  " })
  expect(chat.input.text).toBe("draft changed 안녕하세요 문서 확인")
  expect(chat.entries).toEqual([])
  expect(chat.running).toBeNull()
  expect(voice.chat).toBeUndefined()
  expect(calls).toEqual(["ko-KR", "stop", "cancel"])
  expect(states).toEqual(["preparing", "recording", "finishing", "idle"])
  expect(errors).toEqual([])
})

test("cancel at any stage discards results and ignores late callbacks from a previous recorder", async () => {
  const { voice, chat, emit, recorders, errors } = setup()
  for (const stage of ["preparing", "recording", "finishing"]) {
    voice.start(chat)
    if (stage !== "preparing") emit({ event: "recording" })
    if (stage === "finishing") voice.stop()
    voice.cancel()
    expect(voice.state).toBe("idle")
    emit({ event: "transcript", text: "discard" })
  }
  voice.start(chat, "en_GB")
  emit({ event: "recording" })
  recorders[0]!({ event: "transcript", text: "stale" })
  recorders[1]!({ event: "failed" })
  expect(voice.state).toBe("recording")
  expect(chat.input.text).toBe("")
  expect(errors).toEqual([])
  voice.dispose()
})

test("an automatic stop returns text to the originating chat even after switching tabs", () => {
  const { voice, chat, sessions, emit } = setup()
  voice.start(chat)
  emit({ event: "recording" })
  sessions.start("codex", undefined, true)
  expect(sessions.active).not.toBe(chat)
  emit({ event: "finishing" })
  expect(voice.state).toBe("finishing")
  emit({ event: "transcript", text: "check \x1b[33mnotes\x1b[0m" })
  expect(chat.input.text).toBe("check notes")
  expect(sessions.active.input.text).toBe("")
})

test("permission denial, unavailable devices, unsupported languages and empty audio keep the original draft", () => {
  const { voice, chat, emit, errors } = setup()
  chat.input.set("keep")
  const failures: VoiceError[] = ["permission", "unavailable", "unsupported", "empty", "failed"]
  for (const event of failures) {
    voice.start(chat)
    emit({ event })
    expect(voice.state).toBe("idle")
  }
  voice.start(chat)
  emit({ event: "recording" })
  emit({ event: "transcript", text: "   " })
  expect(chat.input.text).toBe("keep")
  expect(errors).toHaveLength(6)
  expect(errors[0]).toContain("System Settings")
  expect(errors[1]).toContain("macOS")
  expect(errors[2]).toContain("On-device")
  expect(errors.at(-1)).toContain("No speech")
})

test("shutdown releases the microphone once and a terminal or disposed workspace cannot start it", () => {
  const { voice, chat, calls, states, emit } = setup()
  chat.terminal = {}
  voice.start(chat)
  expect(calls).toEqual([])
  chat.terminal = undefined
  voice.start(chat, "en")
  emit({ event: "recording" })
  voice.dispose()
  voice.dispose()
  voice.start(chat)
  emit({ event: "transcript", text: "stale" })
  expect(calls).toEqual(["en-US", "cancel"])
  expect(states).toEqual(["preparing", "recording"])
  expect(chat.input.text).toBe("")
  expect(voice.state).toBe("idle")
})

test("device, permission and recognition failures remain distinct, including errors while finishing", () => {
  const { voice, chat, errors, emit } = setup()
  chat.input.set("preserved")
  for (const event of ["permission", "speechPermission", "device", "timeout"] as const) {
    voice.start(chat)
    emit({ event })
  }
  voice.start(chat)
  emit({ event: "recording" })
  voice.stop()
  emit({ event: "speech", code: 1234 })
  expect(errors[0]).toContain("microphone")
  expect(errors[1]).toContain("speech recognition")
  expect(errors[2]).toContain("input device")
  expect(errors[3]).toContain("timed out")
  expect(errors[4]).toContain("On-device speech recognition failed")
  expect(errors[4]).toContain("(1234)")
  expect(chat.input.text).toBe("preserved")
  expect(voice.state).toBe("idle")
})

// Exercise the same pipes as the helper with a deterministic process that never imports Speech.
async function simulatedHelper(code: string) {
  const events: VoiceEvent[] = []
  const child = spawn(process.execPath, ["-e", code], { stdio: ["pipe", "pipe", "ignore"], timeout: 3000 })
  const channel = voiceChannel(child, value => {
    events.push(value)
    if (value.event === "recording") channel.stop()
  })
  await once(child, "close")
  return events
}

test("the microphone channel accepts a valid transcript once even when a stop and exit coincide", async () => {
  const events = await simulatedHelper(`
    process.stdin.once("data", command => {
      if (command.toString() !== "S") process.exit(2)
      console.log(JSON.stringify({event: "finishing"}))
      console.log(JSON.stringify({event: "transcript", text: "editable"}))
      process.stdin.destroy()
    })
    console.log(JSON.stringify({event: "recording"}))
  `)
  expect(events).toEqual([{ event: "recording" }, { event: "finishing" }, { event: "transcript", text: "editable" }])
})

test("the microphone channel handles a silent exit, malformed output and private error details", async () => {
  expect(await simulatedHelper("process.exit(17)")).toEqual([{ event: "failed", code: 17 }])
  expect(await simulatedHelper("console.log('bad response')")).toEqual([{ event: "failed" }])
  expect(await simulatedHelper(`
    console.log(JSON.stringify({event: "device", code: -42, message: "private device label"}))
    console.log(JSON.stringify({event: "transcript", text: "stale"}))
  `)).toEqual([{ event: "device", code: -42 }])
})
