import { Mail, MailOpen, RotateCcw, Star, Trash2 } from "lucide-react"
import type { ReactNode } from "react"
import { inboxSnippet } from "../../../shared/inbox"
import { inboxListPlaceholder, INBOX_TYPES, type InboxType, type MailItem, type MailQuery } from "../../../shared/inbox-mail"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select } from "@/components/ui/menu"
import { timeAgo } from "@/lib/types"
import { cn } from "@/lib/utils"

const TYPE_LABEL: Record<InboxType, string> = {
  loop_result: "Loop result",
  approval: "Approval",
  task: "Task",
  contacts: "Contacts",
  knowledge: "Knowledge",
  message: "Message",
}

export function InboxMailList({
  items,
  total,
  page,
  pages,
  query,
  onQuery,
  selected,
  onToggle,
  onTogglePage,
  onOpen,
  onRead,
  onStar,
  onDelete,
  onRestore,
  onEmpty,
  loops,
  agents,
  error = null,
}: {
  items: MailItem[]
  total: number
  page: number
  pages: number
  query: MailQuery
  onQuery: (next: MailQuery) => void
  selected: string[]
  onToggle: (key: string) => void
  onTogglePage: () => void
  onOpen: (key: string) => void
  onRead: (keys: string[], read: boolean) => void
  onStar: (key: string, starred: boolean) => void
  onDelete: (keys: string[]) => void
  onRestore: (keys: string[]) => void
  onEmpty: () => void
  loops: { id: string; name: string }[]
  agents: { id: string; name: string }[]
  error?: string | null
}) {
  const trash = query.folder === "trash"
  const pageIds = items.map((item) => item.item_key)
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.includes(id))
  return (
    <div className="min-w-0">
      <div className="mb-3 grid gap-2">
        <Input value={query.q ?? ""} onChange={(event) => onQuery({ ...query, q: event.target.value, page: 1 })} placeholder="Search subject and message" aria-label="Search inbox" />
        <div className="flex gap-2 overflow-x-auto" role="tablist" aria-label="Inbox filters">
          <FilterChip active={!trash && !query.unread && !query.needsAction && !query.type} label="All" onClick={() => onQuery({ ...query, folder: "inbox", unread: false, needsAction: false, type: null, page: 1 })} />
          <FilterChip active={Boolean(query.unread) && !trash} label="Unread" onClick={() => onQuery({ ...query, folder: "inbox", unread: true, needsAction: false, page: 1 })} />
          <FilterChip active={Boolean(query.needsAction) && !trash} label="Needs action" onClick={() => onQuery({ ...query, folder: "inbox", needsAction: true, unread: false, page: 1 })} />
          <FilterChip active={trash} label="Trash" onClick={() => onQuery({ ...query, folder: "trash", unread: false, needsAction: false, page: 1 })} />
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <Select
            value={query.sort === "oldest" ? "oldest" : "newest"}
            onValueChange={(value) => onQuery({ ...query, sort: value === "oldest" ? "oldest" : "newest", page: 1 })}
            options={[{ value: "newest", label: "Newest" }, { value: "oldest", label: "Oldest" }]}
          />
          <Select
            value={query.type || "all"}
            onValueChange={(value) => onQuery({ ...query, type: value === "all" ? null : (value as InboxType), page: 1 })}
            options={[{ value: "all", label: "All types" }, ...INBOX_TYPES.map((type) => ({ value: type, label: TYPE_LABEL[type] }))]}
          />
          <Select
            value={query.loopId || "all"}
            onValueChange={(value) => onQuery({ ...query, loopId: value === "all" ? null : value, page: 1 })}
            options={[{ value: "all", label: "All loops" }, ...loops.map((loop) => ({ value: loop.id, label: loop.name }))]}
          />
          <Select
            value={query.agentId || "all"}
            onValueChange={(value) => onQuery({ ...query, agentId: value === "all" ? null : value, page: 1 })}
            options={[{ value: "all", label: "All assistants" }, ...agents.map((agent) => ({ value: agent.id, label: agent.name }))]}
          />
          <label className="text-sm">
            <span className="mb-1 block text-xs text-muted-foreground">From</span>
            <Input type="date" value={query.from ?? ""} onChange={(event) => onQuery({ ...query, from: event.target.value || null, page: 1 })} />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-xs text-muted-foreground">To</span>
            <Input type="date" value={query.to ?? ""} onChange={(event) => onQuery({ ...query, to: event.target.value || null, page: 1 })} />
          </label>
        </div>
      </div>
      {selected.length ? (
        <div className="mb-2 flex flex-wrap gap-2">
          {trash ? (
            <>
              <Button type="button" variant="outline" onClick={() => onRestore(selected)}>Restore</Button>
              <Button type="button" variant="outline" onClick={onEmpty}>Empty trash</Button>
            </>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={() => onRead(selected, true)}>Mark read</Button>
              <Button type="button" variant="outline" onClick={() => onRead(selected, false)}>Mark unread</Button>
              <Button type="button" variant="outline" onClick={() => onDelete(selected)}>Delete</Button>
            </>
          )}
        </div>
      ) : null}
      {trash ? <p className="mb-2 text-xs text-muted-foreground">Trash is emptied after 30 days. Restore puts a message back. Empty trash removes the copies.</p> : null}
      <div className="overflow-hidden rounded-lg border">
        <div className="flex min-h-11 items-center gap-2 border-b px-3 text-xs text-muted-foreground">
          <input type="checkbox" className="size-4" checked={allOnPage} onChange={onTogglePage} aria-label="Select every message on this page" />
          <span>{error ? "Could not load the inbox" : total === 0 ? "No messages" : `${(page - 1) * (query.pageSize ?? 25) + (items.length ? 1 : 0)}–${(page - 1) * (query.pageSize ?? 25) + items.length} of ${total}`}</span>
        </div>
        <ul aria-label="Inbox">
          {items.length === 0 ? <li className="p-4 text-sm text-muted-foreground">{inboxListPlaceholder(error, trash)}</li> : items.map((item) => {
            const unread = !item.read_at
            return (
              <li key={item.item_key} className="group border-b last:border-b-0">
                <div className={cn("flex items-stretch gap-2 px-2", unread && "bg-accent/40")}>
                  <label className="flex items-center px-1">
                    <input type="checkbox" className="size-4" checked={selected.includes(item.item_key)} onChange={() => onToggle(item.item_key)} aria-label={`Select ${item.subject}`} />
                  </label>
                  <button type="button" className="flex min-h-16 min-w-0 flex-1 items-center gap-3 py-2 text-left" onClick={() => onOpen(item.item_key)}>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className={cn("min-w-0 flex-1 truncate text-sm", unread && "font-semibold")}>{item.sender_name}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">{timeAgo(item.created_at)}</span>
                      </span>
                      <span className={cn("block truncate text-sm", unread && "font-semibold")}>{item.subject}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {item.starred_at ? "Starred · " : ""}{TYPE_LABEL[item.item_type]}{item.needs_action ? " · Needs action" : ""}{item.outcome ? ` · ${item.outcome}` : ""} · {inboxSnippet(item.snippet || item.body, 72)}
                      </span>
                    </span>
                    {unread ? <span className="size-2 shrink-0 rounded-full bg-primary" aria-label="Unread" /> : null}
                  </button>
                  <div className="flex shrink-0 items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                    {trash ? (
                      <IconButton label="Restore" onClick={() => onRestore([item.item_key])}><RotateCcw className="size-4" /></IconButton>
                    ) : (
                      <>
                        <IconButton label={unread ? "Mark read" : "Mark unread"} onClick={() => onRead([item.item_key], unread)}>{unread ? <MailOpen className="size-4" /> : <Mail className="size-4" />}</IconButton>
                        <IconButton label={item.starred_at ? "Unstar" : "Star"} onClick={() => onStar(item.item_key, !item.starred_at)}><Star className={cn("size-4", item.starred_at && "fill-current")} /></IconButton>
                        <IconButton label="Delete" onClick={() => onDelete([item.item_key])}><Trash2 className="size-4" /></IconButton>
                      </>
                    )}
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
        <div className="flex min-h-11 items-center justify-between gap-2 px-3 text-sm">
          <Button type="button" variant="outline" disabled={page <= 1} onClick={() => onQuery({ ...query, page: page - 1 })}>Newer</Button>
          <span className="text-xs text-muted-foreground">Page {page} of {pages}</span>
          <Button type="button" variant="outline" disabled={page >= pages} onClick={() => onQuery({ ...query, page: page + 1 })}>Older</Button>
        </div>
      </div>
    </div>
  )
}

function FilterChip({ active, label, onClick }: { active: boolean; label: string; onClick: () => void }) {
  return <button type="button" role="tab" aria-selected={active} className={cn("min-h-11 shrink-0 rounded-full border px-3 text-sm", active && "border-foreground bg-accent")} onClick={onClick}>{label}</button>
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return <button type="button" className="inline-flex size-11 items-center justify-center rounded-md hover:bg-accent" aria-label={label} title={label} onClick={onClick}>{children}</button>
}
