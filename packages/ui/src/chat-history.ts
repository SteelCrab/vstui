import { lstatSync } from "node:fs"
import { dirname, isAbsolute, join } from "node:path"
import type { AgentSession, RemoteFolder } from "@vstui/protocol"
import type { Chat, Conversations } from "./agent-workspace"
import { restoreChatContext } from "./chat-context"
import { isChatTitle } from "./chat-title"
import { browserStatus, clean, type AgentEntry } from "./agents-view"
import { isAgentProvider, supportsAgentOptions } from "./agent-providers"
import { t } from "./l10n"
import { savedAgentOptions, type SavedAgentOptions } from "./model-options"
import { isPrivate, readPrivateJson, writePrivateJson } from "./private-config"
import { workspaceKey } from "./projects"
import { accountIdPattern } from "./provider-accounts"
import { ChatWorker, WorkerGroup } from "./worker-group"

type SavedWorker = { title: string; state: Exclude<ChatWorker["state"], "running"> }
type Message = { kind: "user" | "agent"; text: string; summary?: true; sentAt?: number; workers?: SavedWorker[] }
type SavedChat = {
  session?: AgentSession; contextStart?: number
  id: string; provider: string; accountId?: string; title?: string; options?: SavedAgentOptions; draft: string; messages: Message[]
}
type History = { version: 1; active: string | null; chats: SavedChat[] }
type Observed = SavedAgentOptions & {
  group?: WorkerGroup; running: boolean; session?: AgentSession; contextStart: number
  chat: Chat; last?: Message; text?: string; revision: number; provider: string; accountId?: string; title?: string
}

function invalid(path: string): never {
  throw new Error(t("Invalid or unsafe project storage: {0}", path))
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function validText(value: unknown): value is string {
  return typeof value === "string" && clean(value) === value
}

// Discard unusable CLI metadata without losing the transcript or draft.
export function savedSession(value: unknown, provider: string, accountId?: string): AgentSession | undefined {
  if (!record(value) || provider === "custom" || value.provider !== provider || value.accountId !== accountId ||
      typeof value.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value.id) ||
      typeof value.policy !== "string" || !/^[a-zA-Z0-9-]{1,64}$/.test(value.policy)) return
  return { id: value.id, provider, accountId, policy: value.policy }
}

function parseHistory(value: unknown, file: string): History {
  if (!record(value) || value.version !== 1 || !Array.isArray(value.chats) || value.chats.length > 32) invalid(file)
  const seen = new Set<string>()
  const chats: SavedChat[] = []
  for (const row of value.chats) {
    if (!record(row)) invalid(file)
    const { id, provider, accountId, title, quote, draft } = row
    if (typeof id !== "string" || !accountIdPattern.test(id) || seen.has(id) ||
        !isAgentProvider(provider) ||
        (accountId !== undefined && (typeof accountId !== "string" || !accountIdPattern.test(accountId) || !supportsAgentOptions(provider))) ||
        (title !== undefined && !isChatTitle(title)) || (quote !== undefined && !validText(quote)) ||
        !validText(draft) || !Array.isArray(row.messages)) invalid(file)
    const messages: Message[] = []
    for (const entry of row.messages) {
      if (!record(entry) || (entry.kind !== "user" && entry.kind !== "agent") || !validText(entry.text)) invalid(file)
      if (entry.summary !== undefined && (entry.kind !== "agent" || entry.summary !== true)) invalid(file)
      const sentAt = entry.sentAt
      if (sentAt !== undefined && (entry.kind !== "user" || typeof sentAt !== "number" ||
          !Number.isSafeInteger(sentAt) || sentAt <= 0 || sentAt > 8_640_000_000_000_000)) invalid(file)
      let workers: SavedWorker[] | undefined
      if (entry.workers !== undefined) {
        if (entry.kind !== "user" || !Array.isArray(entry.workers) || entry.workers.length > 128) invalid(file)
        workers = entry.workers.map(job => {
          if (!record(job) || !isChatTitle(job.title) ||
              (job.state !== "completed" && job.state !== "stopped" && job.state !== "failed" && job.state !== "unknown")) invalid(file)
          return { title: job.title, state: job.state }
        })
      }
      messages.push({ kind: entry.kind, text: entry.kind === "agent" ? browserStatus(entry.text) : entry.text, summary: entry.summary, sentAt, workers })
    }
    const contextStart = row.contextStart ?? 0
    if (typeof contextStart !== "number" || !Number.isInteger(contextStart) || contextStart < 0 || contextStart > messages.length) invalid(file)
    const session = savedSession(row.session, provider, accountId)
    seen.add(id)
    // A previous version kept an unsent quote outside the composer. Restore
    // it as visible, editable Markdown. New saves only contain the draft.
    const prefix = quote?.trim() ? "> " + quote.replaceAll("\n", "\n> ") + "\n\n" : ""
    chats.push({ id, provider, accountId, session, contextStart, title, options: savedAgentOptions(provider, row.options), draft: prefix + draft, messages })
  }
  const active = value.active
  if (active !== null && typeof active !== "string") invalid(file)
  if (active === null ? chats.length > 0 : !seen.has(active)) invalid(file)
  return { version: 1, active, chats }
}

function isMessage(entry: AgentEntry): entry is Extract<AgentEntry, Message> {
  return entry.kind === "user" || entry.kind === "agent"
}

const bytes = (text: string) => Buffer.byteLength(JSON.stringify(text))

/** Keep the first prompt (the tab title) and the newest replies. Bound work
 * on very large streams and never split an emoji's UTF-16 surrogate pair. */
function transcript(chat: Chat, budget: number) {
  const available = budget
  const entries = chat.entries
  const firstIndex = entries.findIndex(isMessage)
  const first = entries[firstIndex]
  let contextStart = 0
  if (!first || !isMessage(first)) return { messages: [], used: 0, contextStart }
  const messages: Message[] = []
  const reserved = Math.min(4096, Math.floor(budget / 3))
  // Only keep the labels and final states next to their own retained prompt.
  // Do not save tool details, private worker output, IDs or live sessions.
  let group: WorkerGroup | undefined
  function append(entry: Message, index: number, limit: number) {
    if (index < chat.contextStart) contextStart++
    let text = clean(entry.text.slice(0, limit)).toWellFormed()
    let length = bytes(text)
    if (entry.text.length > limit || length > limit) {
      // Cleaned text uses at most three JSON bytes per UTF-16 code unit.
      text = text.slice(0, Math.floor((limit - 6) / 3)).replace(/[\ud800-\udbff]$/, "") + "…"
      length = bytes(text)
    }
    const message: Message = { kind: entry.kind, text, summary: entry.summary, sentAt: entry.sentAt }
    if (entry.kind === "user" && group?.jobs.length) {
      const workers = group.jobs.slice(0, 128).map((job, i): SavedWorker => ({
        title: clean(job.title.slice(0, 180)).toWellFormed().replace(/\s+/g, " ").trim() || t("Worker {0}", i + 1),
        state: job.state === "running" ? "unknown" : job.state,
      }))
      const size = Buffer.byteLength(JSON.stringify(workers)) + workers.length * 100 + 50
      if (size + length <= limit) {
        message.workers = workers
        length += size
      }
      group = undefined
    }
    messages.push(message)
    budget -= length + 100
  }
  for (let i = entries.length - 1; i >= 0 && budget > reserved + 120; i--) {
    const entry = entries[i]!
    if (entry === first) break
    if (entry.kind === "note" && entry.group) group = entry.group
    if (isMessage(entry)) append(entry, i, budget - reserved - 100)
    if (budget <= reserved + 120 && entries[i - 1] !== first) group = undefined
  }
  append(first, firstIndex, budget - 100)
  return { messages: messages.reverse(), used: available - budget, contextStart }
}

export class ChatHistory {
  private readonly file: string
  private readonly remote: boolean
  private readonly observed: Observed[] = []
  private active: string | null = null
  private timer?: ReturnType<typeof setTimeout>
  private dirtySince?: number

  constructor(settingsPath: string, root: string | RemoteFolder, private readonly onError?: (error: Error) => void) {
    if (!isAbsolute(settingsPath)) invalid(settingsPath)
    this.remote = typeof root !== "string"
    this.file = join(dirname(settingsPath), "history", workspaceKey(root) + ".json")
  }

  private read(): History | undefined {
    const folder = dirname(this.file)
    const base = lstatSync(dirname(folder), { throwIfNoEntry: false })
    if (base && !base.isDirectory()) invalid(dirname(folder))
    const dir = lstatSync(folder, { throwIfNoEntry: false })
    if (dir && (!dir.isDirectory() || !isPrivate(dir))) invalid(folder)
    const value = readPrivateJson(this.file, invalid)
    return value === undefined ? undefined : parseHistory(value, this.file)
  }

  summaries() {
    const history = this.read()
    return history?.chats.map(row => {
      const first = row.messages[0]
      const prompt = first?.kind === "user" ? first.text.slice(0, 256).replace(/\s+/g, " ").trim() : ""
      return { layoutId: row.id, providerId: row.provider, title: row.title || prompt || t("New Chat"), active: row.id === history.active }
    }) ?? []
  }

  restore(sessions: Conversations): boolean {
    const history = this.read()
    if (!history?.active) return false
    sessions.restore(history.chats, history.active, () => undefined)
    for (const row of history.chats) {
      const chat = sessions.chats.find(chat => chat.layoutId === row.id)!
      // Keep even a removed profile's ID so sending cannot fall back to the system login.
      chat.providerId = row.provider
      chat.accountId = this.remote ? undefined : row.accountId
      chat.accountLabel = undefined
      chat.nativeSession = savedSession(row.session, row.provider, chat.accountId)
      chat.contextStart = 0
      chat.options = row.options ?? {}
      chat.customTitle = row.title
      chat.provider = sessions.name(row.provider)
      chat.input.set(row.draft)
      chat.entries = []
      chat.latestGroup = undefined
      for (const [index, { workers, ...m }] of row.messages.entries()) {
        if (index === row.contextStart) chat.contextStart = chat.entries.length
        chat.entries.push(m.kind === "user" ? { ...m, kind: "user", context: null } : { ...m, kind: "agent" })
        if (!workers?.length) continue
        const group = new WorkerGroup()
        for (const { title, state } of workers) {
          const job = new ChatWorker(-1, title)
          job.state = state
          group.jobs.push(job)
        }
        chat.addGroup(group)
      }
      if (row.contextStart === row.messages.length || (this.remote && row.accountId)) chat.contextStart = chat.entries.length
      restoreChatContext(chat, "reopen")
    }
    this.observe(sessions)
    return true
  }

  /** Agents append entries and stream text into the last reply. Cursor
   * movement, tools, timers and redraws require neither JSON nor disk I/O. */
  private observe(sessions: Conversations): boolean {
    let count = 0
    let changed = false
    let active: string | null = null
    for (const chat of sessions.chats) {
      if (chat.terminal) continue
      const last = chat.entries.findLast(isMessage)
      const accountId = this.remote ? undefined : chat.accountId
      const { model, effort, speed } = chat.queue.savedOptions ?? chat.options
      if (sessions.chats.length === 1 && chat.providerId === sessions.defaultProvider &&
          !accountId && !model && !effort && !speed && !last && !chat.customTitle &&
          !(chat.queue.savedDraft ?? chat.input.text)) continue
      if (chat === sessions.active) active = chat.layoutId
      const old = this.observed[count]
      const revision = chat.input.revision
      if (!old || old.chat !== chat || old.last !== last || old.text !== last?.text ||
          old.revision !== revision || old.provider !== chat.providerId || old.accountId !== accountId ||
          old.session !== chat.nativeSession || old.contextStart !== chat.contextStart ||
          old.model !== model || old.effort !== effort || old.speed !== speed ||
          old.title !== chat.customTitle || old.group !== chat.latestGroup || old.running !== !!chat.running) {
        this.observed[count] = { chat, last, text: last?.text, revision, provider: chat.providerId,
          session: chat.nativeSession, contextStart: chat.contextStart, group: chat.latestGroup, running: !!chat.running,
          accountId, model, effort, speed, title: chat.customTitle }
        changed = true
      }
      count++
    }
    active ??= count ? this.observed[0]!.chat.layoutId : null
    changed ||= count !== this.observed.length || active !== this.active
    this.observed.length = count
    this.active = active
    return changed
  }

  track(sessions: Conversations): void {
    if (!this.observe(sessions)) return
    if (this.timer) clearTimeout(this.timer)
    this.dirtySince ??= Date.now()
    // Long conversations must reach disk even when the agent never pauses.
    const delay = Math.min(350, Math.max(0, this.dirtySince + 2000 - Date.now()))
    this.timer = setTimeout(() => {
      try {
        this.flush()
      } catch (error) {
        this.onError?.(error instanceof Error ? error : new Error(t("Could not write {0}", this.file)))
      }
    }, delay)
    this.timer.unref()
  }

  flush(): void {
    if (this.dirtySince === undefined) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    // Another process may have replaced the file since startup. Do not
    // overwrite malformed, newer-format, linked or publicly readable data.
    this.read()
    const chats: SavedChat[] = []
    // Leave room under private-config's 1 MiB limit for IDs and indentation.
    let budget = 1024 * 1024 - 512
    for (const { chat } of this.observed) {
      const draft = clean(chat.queue.savedDraft ?? chat.input.text)
      const accountId = this.remote ? undefined : chat.accountId
      const options = savedAgentOptions(chat.providerId, chat.queue.savedOptions ?? chat.options)
      const session = savedSession(chat.nativeSession, chat.providerId, accountId)
      budget -= bytes(draft) + (chat.customTitle ? bytes(chat.customTitle) : 0) + (session ? 512 : 0) + 512
      chats.push({
        session, id: chat.layoutId, provider: chat.providerId, accountId, title: chat.customTitle, draft, messages: [],
        ...(Object.keys(options).length && { options }),
      })
    }
    // Never silently truncate a draft that may later be sent as a prompt.
    if (budget < chats.length * 1024) throw new Error(t("Could not write {0}", this.file))
    // Short chats return their unused space to larger ones without changing the tab order.
    const order = this.observed.map(({ chat }, i) => ({
      i, size: chat.entries.reduce((sum, entry) => sum + (isMessage(entry) ? entry.text.length + 100 : 0), 0),
    })).sort((a, b) => a.size - b.size)
    order.forEach(({ i }, position) => {
      const { messages, used, contextStart } = transcript(this.observed[i]!.chat, Math.floor(budget / (order.length - position)))
      chats[i]!.messages = messages
      if (contextStart) chats[i]!.contextStart = contextStart
      budget -= used
    })
    writePrivateJson(this.file, { version: 1, active: this.active, chats }, invalid)
    this.dirtySince = undefined
  }
}
