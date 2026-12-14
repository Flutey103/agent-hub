/** Email-style inbox. Newest first. Actioned messages stay. */

export const INBOX_TYPES = ["loop_result", "approval", "task", "contacts", "emails", "knowledge", "message"] as const
export type InboxType = (typeof INBOX_TYPES)[number]
export const INBOX_PAGE_SIZE = 25
export const TRASH_DAYS = 30

export interface MailItem {
  item_key: string
  item_type: InboxType
  subject: string
  snippet: string
  body: string
  sender_name: string
  agent_id: string | null
  loop_id: string | null
  loop_name: string | null
  needs_action: boolean
  outcome: string | null
  created_at: string
  read_at: string | null
  starred_at: string | null
  deleted_at: string | null
}

export interface MailQuery {
  folder?: "inbox" | "trash"
  unread?: boolean
  needsAction?: boolean
  starred?: boolean
  /** Approval and contact decisions. */
  approvals?: boolean
  /** A message sent by an assistant. */
  fromAgent?: boolean
  type?: InboxType | "" | null
  loopId?: string | null
  agentId?: string | null
  from?: string | null
  to?: string | null
  q?: string
  sort?: "newest" | "oldest"
  page?: number
  pageSize?: number
  /** One message from the same list response. Does not add a query. */
  itemKey?: string | null
}

export function isInboxType(value: string): value is InboxType {
  return (INBOX_TYPES as readonly string[]).includes(value)
}

/** What the list shows when it has no rows. A failed load is never the empty-filter line. */
export function inboxListPlaceholder(error: string | null | undefined, trash: boolean): string {
  if (error) return error
  return trash ? "Trash is empty." : "Nothing matches."
}

/** Items still waiting on this person. Trash and handled mail are not included. */
export function inboxActionCount(items: { needs_action?: boolean; deleted_at?: string | null }[]): number {
  return items.filter((item) => item.needs_action && !item.deleted_at).length
}

export function trashExpired(deletedAt: string, now = new Date()): boolean {
  const then = new Date(deletedAt).getTime()
  if (!Number.isFinite(then)) return false
  return now.getTime() - then >= TRASH_DAYS * 24 * 60 * 60 * 1000
}

export function applyMailQuery(items: MailItem[], query: MailQuery = {}): { items: MailItem[]; total: number; unread: number; actionable: number; page: number; pages: number } {
  const folder = query.folder === "trash" ? "trash" : "inbox"
  const unread = items.filter((item) => !item.deleted_at && !item.read_at).length
  const actionable = inboxActionCount(items)
  const needle = query.q?.trim().toLowerCase() ?? ""
  const from = query.from ? new Date(query.from).getTime() : null
  const to = query.to ? new Date(query.to).getTime() : null
  const filtered = items.filter((item) => {
    if (folder === "trash" ? !item.deleted_at : Boolean(item.deleted_at)) return false
    if (query.unread && item.read_at) return false
    if (query.needsAction && !item.needs_action) return false
    if (query.starred && !item.starred_at) return false
    if (query.approvals && item.item_type !== "approval" && item.item_type !== "contacts" && item.item_type !== "emails") return false
    if (query.fromAgent && !item.agent_id) return false
    if (query.type && item.item_type !== query.type) return false
    if (query.loopId && item.loop_id !== query.loopId) return false
    if (query.agentId && item.agent_id !== query.agentId) return false
    const at = new Date(item.created_at).getTime()
    if (from != null && Number.isFinite(from) && at < from) return false
    if (to != null && Number.isFinite(to) && at > to + 24 * 60 * 60 * 1000 - 1) return false
    if (needle) {
      const hay = `${item.subject}\n${item.body}\n${item.sender_name}`.toLowerCase()
      if (!hay.includes(needle)) return false
    }
    return true
  })
  const newest = query.sort !== "oldest"
  filtered.sort((left, right) => (newest ? right.created_at.localeCompare(left.created_at) : left.created_at.localeCompare(right.created_at)))
  const pageSize = Math.min(100, Math.max(1, query.pageSize ?? INBOX_PAGE_SIZE))
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const page = Math.min(pages, Math.max(1, query.page ?? 1))
  const start = (page - 1) * pageSize
  return { items: filtered.slice(start, start + pageSize), total: filtered.length, unread, actionable, page, pages }
}
