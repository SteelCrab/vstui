import type { Chat } from "./agent-workspace"
import { clean } from "./agents-view"
import { languageTag, t } from "./l10n"
import { macOSRecorder, type Recorder, type VoiceError, type VoiceEvent } from "./macos-voice"

type State = "preparing" | "recording" | "finishing"
type Session = { chat: Chat; state: State; recorder?: ReturnType<Recorder>; timer?: ReturnType<typeof setTimeout> }
type Callbacks = { changed(): void; failed(message: string): void }

function reason(error: VoiceError): string {
  switch (error) {
    case "unavailable": return t("Voice input requires macOS and the Xcode Command Line Tools.")
    case "unsupported": return t("On-device speech recognition is unavailable for this language.")
    case "permission": return t("Allow microphone access in System Settings.")
    case "speechPermission": return t("Allow speech recognition in System Settings.")
    case "device": return t("Check the input device in System Settings > Sound.")
    case "speech": return t("On-device speech recognition failed. Check the dictation language.")
    case "timeout": return t("Voice input timed out. Try again.")
    case "empty": return t("No speech detected. Try again.")
    case "failed": return t("The voice helper stopped unexpectedly. Try again.")
  }
}

function speechLocale(tag: string): string {
  const locale = new Intl.Locale(tag.replaceAll("_", "-"))
  return locale.language + "-" + (locale.region ?? locale.maximize().region)
}

/** A recording belongs to one chat. A cancelled or stale process can never
 * insert a result into a new session or send a message. */
export class ChatVoice {
  private session?: Session
  private disposed = false

  constructor(private readonly callbacks: Callbacks, private readonly record: Recorder = macOSRecorder) {}

  get chat(): Chat | undefined { return this.session?.chat }
  get state(): State | "idle" { return this.session?.state ?? "idle" }
  get label(): string {
    switch (this.state) {
      case "preparing": return t("Preparing microphone…")
      case "recording": return t("Recording…")
      case "finishing": return t("Transcribing…")
      case "idle": return t("Voice Input")
    }
  }

  toggle(chat: Chat, locale?: string): void {
    if (this.state === "idle") this.start(chat, locale)
    else if (this.state === "recording") this.stop()
    else if (this.state === "preparing") this.cancel()
  }

  start(chat: Chat, locale = languageTag()): void {
    if (this.session || this.disposed || chat.terminal) return
    const session: Session = { chat, state: "preparing" }
    this.session = session
    this.transition(session, "preparing")
    try {
      if (this.session !== session) return
      const recorder = this.record(speechLocale(locale), value => this.receive(session, value))
      if (this.session === session) session.recorder = recorder
      else recorder.cancel()
    } catch {
      this.receive(session, { event: "failed" })
    }
  }

  private transition(session: Session, state: State): void {
    clearTimeout(session.timer)
    session.state = state
    // The helper stops itself at 55 seconds. Also guard against a stalled
    // compiler, permission dialog or local recognition service.
    const timeout = state === "preparing" ? 90000 : state === "recording" ? 60000 : 12000
    session.timer = setTimeout(() => this.receive(session, { event: "timeout" }), timeout)
    session.timer.unref()
    this.callbacks.changed()
  }

  private receive(session: Session, value: VoiceEvent): void {
    if (session !== this.session) return
    switch (value.event) {
      case "recording":
        if (session.state === "preparing") this.transition(session, "recording")
        return
      case "finishing":
        if (session.state === "recording") this.transition(session, "finishing")
        return
      case "transcript": {
        const text = clean(value.text).trim()
        if (!text) return this.receive(session, { event: "empty" })
        if (session.state === "preparing" || text.length > 16384) return this.receive(session, { event: "failed" })
        const input = session.chat.input
        // Preserve any typed or selected text while Speech was finishing.
        const draft = input.text
        input.set(draft + (draft && !/\s$/.test(draft) ? " " : "") + text.replace(/\n/g, " "))
        return this.cancel()
      }
      default:
        this.cancel()
        const detail = value.code === undefined ? "" : " (" + value.code + ")"
        this.callbacks.failed(reason(value.event) + detail)
    }
  }

  stop(): void {
    const session = this.session
    if (!session || session.state !== "recording") return
    this.transition(session, "finishing")
    session.recorder?.stop()
  }

  cancel(): void {
    const session = this.session
    if (!session) return
    this.session = undefined
    clearTimeout(session.timer)
    session.recorder?.cancel()
    if (!this.disposed) this.callbacks.changed()
  }

  dispose(): void {
    this.disposed = true
    this.cancel()
  }
}
