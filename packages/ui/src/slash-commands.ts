import type { WorkspaceAction } from "./agent-workspace"
import { t } from "./l10n"
import type { PickerItem } from "./picker"

type Action = Extract<WorkspaceAction, string>
type Command = { name: string; action: Action; title: () => string; local?: boolean }

const commands: Command[] = [
  { name: "new", action: "new", title: () => t("New Chat") },
  { name: "chats", action: "chats", title: () => t("Chats") },
  { name: "rename", action: "renameChat", title: () => t("Rename Chat") },
  { name: "clear", action: "clearChat", title: () => t("Clear Context") },
  { name: "compact", action: "compactChat", title: () => t("Compact Conversation") },
  { name: "copy", action: "copyReply", title: () => t("Copy Last Reply") },
  { name: "stop", action: "stop", title: () => t("Stop") },
  { name: "queue", action: "messageQueue", title: () => t("Message Queue") },
  { name: "agent", action: "provider", title: () => t("Agents") },
  { name: "plan", action: "plan", title: () => t("Toggle Plan Mode") },
  { name: "parallel", action: "parallel", title: () => t("Run parallel workers") },
  { name: "orchestrate", action: "orchestrate", title: () => t("Run workers and combine results") },
  { name: "model", action: "modelOptions", title: () => t("Model Options") },
  { name: "approval", action: "approval", title: () => t("Approval") },
  { name: "context", action: "chatContext", title: () => t("Context") },
  { name: "voice", action: "voice", title: () => t("Voice Input") },
  { name: "host", action: "host", title: () => t("Host") },
  { name: "history", action: "chatHistory", title: () => t("Message History") },
  { name: "attach", action: "images", title: () => t("Attachments") },
  { name: "git", action: "git", title: () => t("Git") },
  { name: "terminal", action: "terminal", title: () => t("Terminal") },
  { name: "split", action: "splitMenu", title: () => t("Split Chat") },
  { name: "layout", action: "layouts", title: () => t("Layouts"), local: true },
  { name: "tabs", action: "tabs", title: () => t("Tabs") },
  { name: "markdown", action: "markdown", title: () => t("Markdown") },
  { name: "files", action: "files", title: () => t("Open File") },
  { name: "tree", action: "tree", title: () => t("Explorer") },
  { name: "search", action: "search", title: () => t("Search") },
  { name: "projects", action: "projects", title: () => t("Projects"), local: true },
  { name: "usage", action: "accounts", title: () => t("Usage") + " · " + t("Provider Accounts"), local: true },
  { name: "computer", action: "computerUse", title: () => t("Choose a browser or app"), local: true },
  { name: "settings", action: "settings", title: () => t("Settings") },
  { name: "theme", action: "theme", title: () => t("Color Theme") },
  { name: "dock", action: "dock", title: () => "Dock", local: true },
  { name: "tools", action: "tools", title: () => t("Tools") },
  { name: "quit", action: "quit", title: () => t("Quit") },
  { name: "help", action: "commands", title: () => t("Commands") },
  { name: "welcome", action: "welcome", title: () => t("Getting Started"), local: true },
]

export type SlashItem = PickerItem & { action: Action }

/** Only complete the first word. A path or an agent command with arguments remains a draft. */
export function slashItems(text: string, remote = false): SlashItem[] {
  if (!/^\/[\p{L}\p{M}\p{N}]*$/u.test(text)) return []
  const query = text.slice(1).toLowerCase()
  const names: SlashItem[] = []
  const titles: SlashItem[] = []
  for (const command of commands) {
    if (remote && command.local) continue
    const { name, action } = command
    const detail = command.title()
    const item = { id: name, label: "/" + name, detail, action, labelMatches: [] }
    if (name === query) names.unshift(item)
    else if (name.startsWith(query)) names.push(item)
    else if (detail.toLowerCase().includes(query)) titles.push(item)
  }
  return [...names, ...titles]
}
