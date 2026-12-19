import type { Conversations } from "./agent-workspace"
import { ChatHistory } from "./chat-history"
import { t } from "./l10n"
import { SavedLayouts } from "./saved-layouts"

export type ProjectTab = { layoutId: string; providerId: string; title: string; terminal?: boolean; active?: boolean; choosing?: true }

/** Read only on expansion. A layout contains the ordered tab slots, even
 * empty chats and terminals. History supplies safe titles without drafts. */
export function projectTabs(settings: string | undefined, root: string, sessions?: Conversations): ProjectTab[] {
  if (sessions) return sessions.chats.map(chat => ({
    layoutId: chat.layoutId, providerId: chat.providerId, title: chat.sidebarTitle(),
    terminal: !!chat.terminal, active: chat === sessions.active,
    ...(chat.question && { choosing: true as const }),
  }))
  if (!settings) return []
  const history = new ChatHistory(settings, root).summaries()
  const layout = new SavedLayouts(settings, root).current()
  if (!layout) return history
  const byId = new Map(history.map(item => [item.layoutId, item]))
  const tabs: ProjectTab[] = layout.tabs.map(tab => {
    const saved = byId.get(tab.id)
    byId.delete(tab.id)
    const title = tab.terminal ? tab.terminalTitle || t("Terminal") : saved?.title || t("New Chat")
    return { layoutId: tab.id, providerId: saved?.providerId ?? tab.provider, title, terminal: tab.terminal, active: tab.id === layout.active }
  })
  // Keep conversations saved after the last layout flush, as restore() does.
  for (const chat of byId.values()) tabs.push({ ...chat, active: false })
  return tabs
}
