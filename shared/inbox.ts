import { stripInboxMarkdown } from "./inbox-summary.js"

/** Compact inbox list. Pending approvals stay above everything else. */

export type InboxFilter = "all" | "approvals" | "messages" | "unread"

export interface InboxEntry {
  id: string
  kind: "approval" | "message"
  title: string
  sender: string
  preview: string
  at: string
  pending: boolean
  read: boolean
  status: string | null
}

export function inboxSnippet(text: string, max = 88): string {
  const line = stripInboxMarkdown(text).replace(/\s+/g, " ").trim()
  if (line.length <= max) return line
  return `${line.slice(0, max - 1).trimEnd()}…`
}

export function sortInbox<T extends InboxEntry>(items: T[]): T[] {
  return [...items].sort((left, right) => {
    const leftFirst = left.kind === "approval" && left.pending ? 0 : 1
    const rightFirst = right.kind === "approval" && right.pending ? 0 : 1
    if (leftFirst !== rightFirst) return leftFirst - rightFirst
    return right.at.localeCompare(left.at)
  })
}

export function filterInbox<T extends InboxEntry>(items: T[], filter: InboxFilter): T[] {
  if (filter === "approvals") return items.filter((item) => item.kind === "approval" && item.pending)
  if (filter === "messages") return items.filter((item) => item.kind === "message")
  if (filter === "unread") return items.filter((item) => !item.read)
  return items
}

export function inboxCounts(items: InboxEntry[]): Record<InboxFilter, number> {
  return {
    all: items.length,
    approvals: items.filter((item) => item.kind === "approval" && item.pending).length,
    messages: items.filter((item) => item.kind === "message").length,
    unread: items.filter((item) => !item.read).length,
  }
}

export function nextInboxId(items: InboxEntry[], currentId: string): string | null {
  const index = items.findIndex((item) => item.id === currentId)
  if (index < 0) return items[0]?.id ?? null
  return items[index + 1]?.id ?? items[index - 1]?.id ?? null
}
