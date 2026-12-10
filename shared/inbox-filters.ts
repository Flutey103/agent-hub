import type { MailQuery } from "./inbox-mail.js"

/** The main split. Needs action is the work waiting on you. All is everything else in the folder. */
export type InboxLens = "needs_action" | "all"

/** One extra narrowing at a time. Trash replaces the folder. */
export type InboxNarrowing = "unread" | "starred" | "approvals" | "agents" | "trash"

export const INBOX_NARROWINGS: { id: InboxNarrowing; label: string }[] = [
  { id: "unread", label: "Unread" },
  { id: "starred", label: "Starred" },
  { id: "approvals", label: "Approvals" },
  { id: "agents", label: "From agents" },
  { id: "trash", label: "Trash" },
]

export function inboxLens(query: MailQuery): InboxLens {
  return query.needsAction ? "needs_action" : "all"
}

export function inboxNarrowing(query: MailQuery): InboxNarrowing | null {
  if (query.folder === "trash") return "trash"
  if (query.unread) return "unread"
  if (query.starred) return "starred"
  if (query.approvals) return "approvals"
  if (query.fromAgent) return "agents"
  return null
}

export function inboxNarrowingLabel(id: InboxNarrowing | null): string {
  return INBOX_NARROWINGS.find((item) => item.id === id)?.label ?? "Filter"
}

function cleared(query: MailQuery): MailQuery {
  return {
    ...query,
    page: 1,
    unread: false,
    starred: false,
    approvals: false,
    fromAgent: false,
    folder: "inbox",
    type: null,
    loopId: null,
    agentId: null,
    from: null,
    to: null,
    sort: "newest",
  }
}

export function withInboxLens(query: MailQuery, lens: InboxLens): MailQuery {
  return { ...query, needsAction: lens === "needs_action", page: 1 }
}

/** Picking the active narrowing again clears it. The lens stays. */
export function withInboxNarrowing(query: MailQuery, next: InboxNarrowing | null): MailQuery {
  const base = cleared(query)
  const current = inboxNarrowing(query)
  if (!next || next === current) return { ...base, needsAction: query.needsAction }
  if (next === "unread") return { ...base, needsAction: query.needsAction, unread: true }
  if (next === "starred") return { ...base, needsAction: query.needsAction, starred: true }
  if (next === "approvals") return { ...base, needsAction: query.needsAction, approvals: true }
  if (next === "agents") return { ...base, needsAction: query.needsAction, fromAgent: true }
  return { ...base, needsAction: query.needsAction, folder: "trash" }
}
