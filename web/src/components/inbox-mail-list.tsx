import { Bot, Check, ListFilter, Mail, MailOpen, RotateCcw, Search, ShieldCheck, Star, Trash2 } from "lucide-react"
import { useState, type ReactNode } from "react"
import { inboxSnippet } from "../../../shared/inbox"
import { INBOX_NARROWINGS, inboxLens, inboxNarrowing, inboxNarrowingLabel, withInboxLens, withInboxNarrowing, type InboxNarrowing } from "../../../shared/inbox-filters"
import { inboxListPlaceholder, type InboxType, type MailItem, type MailQuery } from "../../../shared/inbox-mail"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/menu"
import { timeAgo } from "@/lib/types"
import { cn } from "@/lib/utils"

const NARROWING_ICON: Record<InboxNarrowing, typeof Mail> = {
  unread: Mail,
  starred: Star,
  approvals: ShieldCheck,
  agents: Bot,
  trash: Trash2,
}

const TYPE_LABEL: Record<InboxType, string> = {
  loop_result: "Loop result",
  approval: "Review",
  task: "Task",
  contacts: "Contacts",
  emails: "Email drafts",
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
  error?: string | null
}) {
  const trash = query.folder === "trash"
  const lens = inboxLens(query)
  const narrowing = inboxNarrowing(query)
  const [searching, setSearching] = useState(Boolean(query.q))
  const pageIds = items.map((item) => item.item_key)
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.includes(id))
  return (
    <div className="min-w-0">
      <div className="mb-3 grid gap-3">
        <div className="flex items-center gap-2 md:hidden">
          <h1 className="min-w-0 flex-1 text-2xl font-semibold tracking-tight">Inbox</h1>
          <button type="button" className="inline-flex size-11 items-center justify-center rounded-full hover:bg-accent" aria-label="Search" aria-expanded={searching} onClick={() => setSearching((open) => !open)}>
            <Search className="size-5" />
          </button>
        </div>
        <p className="text-sm text-muted-foreground md:hidden">Read-only results and deliveries. Newest first. Reviews happen on the Tasks board.</p>
        <Input className={cn(!searching && "hidden md:flex")} value={query.q ?? ""} onChange={(event) => onQuery({ ...query, q: event.target.value, page: 1 })} placeholder="Search subject and message" aria-label="Search inbox" />
        <div className="flex flex-wrap items-center gap-2">
          <div role="tablist" aria-label="Inbox" className="inline-flex h-12 min-w-0 items-center rounded-full bg-muted p-1">
            <LensButton selected={lens === "all" || lens === "needs_action"} label="All" onClick={() => onQuery(withInboxLens(query, "all"))} />
          </div>
          <div className="ml-auto flex items-center">
            <DropdownMenu>
              <DropdownMenuTrigger className="inline-flex h-11 items-center gap-2 rounded-full px-3 text-sm hover:bg-accent" aria-label={narrowing ? `${inboxNarrowingLabel(narrowing)} filter` : "Filter"}>
                <ListFilter className="size-4" />
                {inboxNarrowingLabel(narrowing)}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56 rounded-xl p-1">
                {INBOX_NARROWINGS.map((item) => {
                  const Icon = NARROWING_ICON[item.id]
                  const active = narrowing === item.id
                  return (
                    <DropdownMenuItem key={item.id} className="min-h-11 gap-3 rounded-lg" role="menuitemradio" aria-checked={active} onSelect={() => onQuery(withInboxNarrowing(query, item.id))}>
                      <Icon className="size-4 shrink-0" />
                      <span className="flex-1">{item.label}</span>
                      {active ? <Check className="size-4" aria-hidden /> : null}
                    </DropdownMenuItem>
                  )
                })}
              </DropdownMenuContent>
            </DropdownMenu>
            {narrowing ? <button type="button" className="inline-flex size-11 items-center justify-center rounded-full text-sm hover:bg-accent" aria-label="Clear filter" onClick={() => onQuery(withInboxNarrowing(query, null))}>Clear</button> : null}
          </div>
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

function LensButton({ selected, label, onClick }: { selected: boolean; label: string; onClick: () => void }) {
  return (
    <button type="button" role="tab" aria-selected={selected} className={cn("inline-flex h-11 min-w-11 items-center justify-center rounded-full px-3 text-sm", selected && "bg-background font-medium shadow-sm")} onClick={onClick}>
      {label}
    </button>
  )
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return <button type="button" className="inline-flex size-11 items-center justify-center rounded-md hover:bg-accent" aria-label={label} title={label} onClick={onClick}>{children}</button>
}
