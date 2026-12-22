import type { AgentOptions } from "@vstui/protocol"
import type { Chat } from "./agent-workspace"
import { clean } from "./agents-view"
import type { ChatFiles } from "./chat-files"
import type { ChatImages } from "./chat-images"
import { t } from "./l10n"

type Draft = { prompt: string; options: AgentOptions; files: ChatFiles; images: ChatImages }
export type ChatRequest = Draft & { provider: string; accountId?: string; bufferId: number | null }
export type QueuedMessage = ChatRequest & { order: number }

const MAX_MESSAGES = 16
const MAX_BYTES = 24 * 1024 * 1024

function size(draft: Draft): number {
  return draft.prompt.length * 2 + draft.images.retainedBytes
}

export function previewMessage(message: QueuedMessage): string {
  const names = [...message.files.names, ...message.images.names]
  const text = clean(message.prompt.slice(0, 160)).replace(/\s+/g, " ").trim()
  return names.length ? names.join(", ") + " · " + text : text
}

/** Only unsent messages. A queued turn does not enter the transcript until the server accepts it. */
export class ChatQueue {
  private readonly pending: QueuedMessage[] = []
  private edit?: { item: QueuedMessage; saved: Draft; planning: boolean; fullAccessApproved: boolean }
  paused = false

  get items(): readonly QueuedMessage[] { return this.pending }
  get count(): number { return this.pending.length }
  get editing(): QueuedMessage | undefined { return this.edit?.item }
  get savedDraft(): string | undefined { return this.edit?.saved.prompt }
  get savedOptions(): AgentOptions | undefined { return this.edit?.saved.options }
  get next(): QueuedMessage | undefined { return this.paused || this.edit ? undefined : this.pending[0] }

  get label(): string {
    if (!this.count) return ""
    const item = this.editing ?? this.pending[0]!
    const title = this.edit ? t("Edit") + " " + (this.pending.indexOf(item) + 1) + "/" + this.count
      : (this.paused ? t("Queue paused") : t("Queue")) + " " + this.count
    return title + "  ·  " + previewMessage(item)
  }

  submit(chat: Chat, request: ChatRequest, order: number): void {
    const editing = this.editing
    const bytes = this.pending.reduce((n, message) => n + (message === editing ? 0 : size(message)), size(request))
    if ((!editing && this.count >= MAX_MESSAGES) || bytes > MAX_BYTES) throw new Error(t("The message queue is full."))
    if (editing) {
      this.pending[this.pending.indexOf(editing)] = { ...request, order: editing.order }
      this.cancelEdit(chat)
    } else {
      this.pending.push({ ...request, order })
      chat.input.set("")
      chat.files.clear()
      chat.images.clear()
    }
  }

  beginEdit(chat: Chat, item: QueuedMessage): void {
    if (this.edit || !this.pending.includes(item)) return
    this.edit = {
      item, planning: chat.planning, fullAccessApproved: chat.fullAccessApproved,
      saved: { prompt: chat.input.text, files: chat.files, images: chat.images, options: chat.options },
    }
    chat.input.set(item.prompt)
    chat.files = item.files.copy()
    chat.images = item.images.copy()
    chat.options = { ...item.options }
    chat.planning = item.options.approval === "plan"
    if (chat.planning) delete chat.options.approval
    delete chat.options.confirmed
  }

  cancelEdit(chat: Chat): void {
    if (!this.edit) return
    const { saved } = this.edit
    chat.planning = this.edit.planning
    chat.fullAccessApproved = this.edit.fullAccessApproved
    this.edit = undefined
    chat.input.set(saved.prompt)
    chat.files = saved.files
    chat.images = saved.images
    chat.options = saved.options
  }

  revokeSavedAccess(): void {
    if (this.edit) this.edit.fullAccessApproved = false
  }

  remove(item: QueuedMessage): void {
    const index = this.pending.indexOf(item)
    if (index < 0 || this.editing === item) return
    this.pending.splice(index, 1)
    if (!this.count) this.paused = false
  }

  clear(chat: Chat): void {
    this.cancelEdit(chat)
    this.pending.length = 0
    this.paused = false
  }
}

/** Prefer the oldest eligible message across independent chats. */
export function nextQueuedChat(chats: readonly Chat[], reviewing?: Chat): Chat | undefined {
  let next: Chat | undefined
  let oldest = Infinity
  for (const chat of chats) {
    if (chat.question || chat.running) continue
    const item = chat.queue.next
    if (item && chat !== reviewing && item.order < oldest) {
      next = chat
      oldest = item.order
    }
  }
  return next
}
