import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeft, FileImage, FileText, FileType } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { toast } from "sonner"
import { productName } from "../../../shared/brand"
import { taskFromLoopOutput } from "../../../shared/loop-result"
import { filterInbox, inboxCounts, inboxSnippet, nextInboxId, sortInbox, type InboxEntry, type InboxFilter } from "../../../shared/inbox"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/input"
import { EmptyState, ErrorText, LoadingBlock, PageHeader } from "@/components/ui-bits"
import { AgentAvatar, approvalAgent } from "@/components/agent-avatar"
import { ChecklistThumbs, type ChecklistImage } from "@/components/checklist-images"
import { ContactReview, type ReviewContact } from "@/components/contact-review"
import { MarkdownView } from "@/components/markdown-view"
import { lineDiff } from "../../../shared/knowledge"
import { useAgents, useOpenApprovals, usePendingKnowledge, useServiceNotices, useTasks } from "@/lib/queries"
import { serverPost, serverSend } from "@/lib/api"
import { demoRunAttachments, demoRuns, demoTaskRequests } from "@/lib/demo-data"
import { useIsDesktop } from "@/lib/media"
import { supabase } from "@/lib/supabase"
import { approveTask, refreshWork, requestTaskChanges, usePreviewLock } from "@/lib/task-actions"
import { timeAgo, type Task } from "@/lib/types"
import { cn, usePageTitle } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

const READ_KEY = "agent-hub.inbox-reads"
const TABS: { id: InboxFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "approvals", label: "Approvals" },
  { id: "messages", label: "Messages" },
  { id: "unread", label: "Unread" },
]

interface Row extends InboxEntry {
  avatarUrl: string | null
  seed: string
  body: string
}

function row(id: string, kind: Row["kind"], title: string, who: { sender: string; avatarUrl: string | null; seed: string }, preview: string, at: string, pending: boolean, body: string): Row {
  return { id, kind, title, sender: who.sender, avatarUrl: who.avatarUrl, seed: who.seed, preview: inboxSnippet(preview || title), at, pending, read: false, status: null, body }
}

function useInboxReads() {
  const { workspaceId, demo, userId } = useWorkspace()
  const query = useQuery({
    queryKey: ["inbox-reads", workspaceId, demo, userId],
    queryFn: async () => {
      if (demo) {
        try {
          const raw = localStorage.getItem(READ_KEY)
          return raw ? (JSON.parse(raw) as string[]) : []
        } catch {
          return []
        }
      }
      const data = await serverSend<{ reads: { item_key: string }[] }>("GET", `/workspaces/${workspaceId}/inbox/reads`)
      return data.reads.map((row) => row.item_key)
    },
  })
  const qc = useQueryClient()
  async function mark(id: string) {
    const key = ["inbox-reads", workspaceId, demo, userId] as const
    const current = new Set(qc.getQueryData<string[]>(key) ?? query.data ?? [])
    if (current.has(id)) return
    current.add(id)
    qc.setQueryData(key, [...current])
    if (demo) {
      localStorage.setItem(READ_KEY, JSON.stringify([...current]))
      return
    }
    await serverSend("POST", `/workspaces/${workspaceId}/inbox/reads`, { item_key: id })
  }
  return { reads: new Set(query.data ?? []), mark }
}

function useTaskRequestInbox() {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["task-requests", workspaceId, demo],
    queryFn: async () => {
      if (demo) return demoTaskRequests
      const data = await serverSend<{
        incoming: { id: string; title: string; brief: string; target_name: string; requester_agent_name: string | null }[]
        waiting: { id: string; title: string; brief: string; target_name: string }[]
        results: { id: string; title: string; target_name: string; result_summary: string | null }[]
        notices: { id: string; title: string; target_name: string; status: string; note: string | null }[]
      }>("GET", `/workspaces/${workspaceId}/task-requests`)
      return {
        incoming: data.incoming.map((row) => ({ id: row.id, title: row.title, brief: row.brief, requester_name: row.requester_agent_name ?? "A member", target_name: row.target_name })),
        waiting: data.waiting.map((row) => ({ id: row.id, title: row.title, brief: row.brief, owner_name: "their owner", target_name: row.target_name })),
        results: data.results.map((row) => ({ id: row.id, title: row.title, target_name: row.target_name, result: row.result_summary })),
        notices: data.notices.map((row) => ({
          id: row.id,
          title: row.title,
          target_name: row.target_name,
          detail: row.status === "declined" ? row.note || "The owner declined this request." : row.status === "expired" ? "The request expired after 7 days." : "This request was withdrawn.",
        })),
      }
    },
  })
}

export default function InboxPage() {
  usePageTitle(`Inbox — ${productName}`)
  const paths = usePaths()
  const desktop = useIsDesktop()
  const { workspaceId } = useWorkspace()
  const [params, setParams] = useSearchParams()
  const qc = useQueryClient()
  const locked = usePreviewLock()
  const tasksQuery = useTasks()
  const approvals = useOpenApprovals()
  const pendingKnowledge = usePendingKnowledge()
  const notices = useServiceNotices()
  const agents = useAgents()
  const requests = useTaskRequestInbox()
  const { reads, mark } = useInboxReads()
  const [statuses, setStatuses] = useState<Record<string, string>>({})
  const [kept, setKept] = useState<Row[]>([])
  const [changesFor, setChangesFor] = useState<Task | null>(null)
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)
  const tab = TABS.some((item) => item.id === params.get("tab")) ? (params.get("tab") as InboxFilter) : "all"
  const openTasks = (tasksQuery.data ?? []).filter((task) => !task.archived_at)
  const waiting = openTasks.filter((task) => task.status === "awaiting_human" || (task.status === "in_review" && task.requires_review))
  const deliveries = waiting.filter((task) => task.system_kind === "loop_delivery")
  const reviewTasks = waiting.filter((task) => task.system_kind !== "loop_delivery")
  const listedIds = new Set([...deliveries, ...reviewTasks].map((task) => task.id))
  const stalled = openTasks.filter((task) => (task.abandoned_count ?? 0) >= 3 && !["done", "cancelled", "failed"].includes(task.status) && !listedIds.has(task.id))

  const liveRows = useMemo(() => {
    const roster = agents.data ?? []
    const rows: Row[] = []
    const person = (agentId: string | null | undefined, fallback: string) => {
      const agent = roster.find((item) => item.id === agentId)
      return { sender: agent?.name ?? fallback, avatarUrl: agent?.avatar_url ?? null, seed: agent?.id ?? fallback }
    }
    for (const task of deliveries) {
      const who = person(task.completed_by_agent_id ?? task.assignee_agent_id, "Your assistant")
      rows.push(row(`delivery:${task.id}`, "approval", task.title, who, task.result_summary || task.brief, task.updated_at, true, task.brief))
    }
    for (const task of reviewTasks) {
      const who = approvalAgent(task, tasksQuery.data ?? [], agents.data)
      rows.push(row(`task:${task.id}`, "approval", task.title, { sender: who?.name ?? "An assistant", avatarUrl: who?.avatar_url ?? null, seed: who?.id ?? task.id }, task.result_summary || task.brief, task.updated_at, true, task.brief))
    }
    for (const approval of approvals.data ?? []) {
      const who = person(approval.agent_id, "An assistant")
      rows.push(row(`approval:${approval.id}`, "approval", approval.loop_name ?? "Loop approval", who, approval.summary, approval.created_at, true, approval.summary))
    }
    for (const version of pendingKnowledge.data ?? []) {
      const who = person(version.created_by_agent, "An assistant")
      rows.push(row(`knowledge:${version.id}`, "approval", version.title, who, version.summary || "A knowledge update is waiting.", version.created_at, true, version.markdown))
    }
    for (const request of requests.data?.incoming ?? []) {
      rows.push(row(`request:${request.id}`, "approval", request.title, { sender: request.requester_name, avatarUrl: null, seed: request.requester_name }, `${request.requester_name} asked ${request.target_name}`, "", true, request.brief))
    }
    for (const request of requests.data?.waiting ?? []) {
      rows.push(row(`waiting:${request.id}`, "message", request.title, { sender: request.target_name, avatarUrl: null, seed: request.target_name }, `Waiting on ${request.owner_name}`, "", false, request.brief))
    }
    for (const request of requests.data?.results ?? []) {
      rows.push(row(`result:${request.id}`, "message", request.title, { sender: request.target_name, avatarUrl: null, seed: request.target_name }, request.result || "A result is ready.", "", false, request.result || ""))
    }
    for (const request of requests.data?.notices ?? []) {
      rows.push(row(`notice-request:${request.id}`, "message", request.title, { sender: request.target_name, avatarUrl: null, seed: request.target_name }, request.detail, "", false, request.detail))
    }
    for (const notice of notices.data ?? []) {
      const who = person(notice.agent_id, "An assistant")
      rows.push(row(`checkin:${notice.id}`, "message", notice.headline, who, notice.body, "", false, notice.body))
    }
    for (const task of stalled) {
      const who = person(task.last_abandoned_by, "An assistant")
      rows.push(row(`stalled:${task.id}`, "message", task.title, who, `Claimed and not finished ${task.abandoned_count} times.`, task.updated_at, false, task.brief))
    }
    return rows
  }, [agents.data, approvals.data, deliveries, notices.data, pendingKnowledge.data, requests.data, reviewTasks, stalled, tasksQuery.data])

  const rows = useMemo(() => {
    const byId = new Map<string, Row>()
    for (const item of [...kept, ...liveRows]) byId.set(item.id, item)
    return sortInbox([...byId.values()].map((item) => ({
      ...item,
      status: statuses[item.id] ?? item.status,
      pending: statuses[item.id] ? false : item.pending,
      read: item.read || reads.has(item.id) || Boolean(statuses[item.id]),
    })))
  }, [kept, liveRows, reads, statuses])
  const counts = inboxCounts(rows)
  const visible = filterInbox(rows, tab)
  const openId = params.get("item")
  const open = rows.find((item) => item.id === openId) ?? null

  useEffect(() => {
    if (!openId || reads.has(openId) || statuses[openId]) return
    void mark(openId)
  }, [openId])

  function show(next: { item?: string | null; tab?: InboxFilter }) {
    const following = next.tab ?? tab
    const item = next.item === undefined ? openId : next.item
    const search = new URLSearchParams()
    if (following !== "all") search.set("tab", following)
    if (item) search.set("item", item)
    setParams(search, { replace: true })
  }

  function settle(id: string, status: string) {
    const current = rows.find((item) => item.id === id)
    if (current) setKept((list) => [{ ...current, pending: false, status, read: true }, ...list.filter((item) => item.id !== id)])
    setStatuses((currentStatuses) => ({ ...currentStatuses, [id]: status }))
    show({ item: nextInboxId(visible, id) })
  }

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const index = Math.max(0, visible.findIndex((item) => item.id === openId))
      const key = event.key.toLowerCase()
      if (key === "j" || key === "arrowdown") {
        event.preventDefault()
        show({ item: visible[Math.min(visible.length - 1, openId ? index + 1 : index)]?.id ?? null })
      }
      if (key === "k" || key === "arrowup") {
        event.preventDefault()
        show({ item: visible[Math.max(0, index - 1)]?.id ?? null })
      }
      if ((key === "enter" || key === "a") && open?.id.startsWith("task:") && open.pending) {
        const task = reviewTasks.find((item) => `task:${item.id}` === open.id)
        if (task && key === "a") void approve(task)
      }
      if (key === "r" && open?.pending && (open.id.startsWith("task:") || open.id.startsWith("delivery:"))) {
        const task = [...reviewTasks, ...deliveries].find((item) => open.id.endsWith(item.id))
        if (task) {
          setChangesFor(task)
          setNote("")
        }
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  })

  async function approveKnowledge(versionId: string) {
    if (locked("Approving a knowledge update")) {
      settle(`knowledge:${versionId}`, "Approved")
      return
    }
    setBusy(true)
    try {
      await serverPost(`/workspaces/${workspaceId}/knowledge/versions/${versionId}/approve`)
      await qc.invalidateQueries({ queryKey: ["knowledge"] })
      await qc.invalidateQueries({ queryKey: ["knowledge-pending"] })
      toast("Knowledge updated")
      settle(`knowledge:${versionId}`, "Approved")
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function approve(task: Task) {
    const read = task.review_mode === "read"
    const label = read ? "Marked read" : "Approved"
    if (locked(read ? "Marking read" : "Approving")) {
      settle(task.system_kind === "loop_delivery" ? `delivery:${task.id}` : `task:${task.id}`, label)
      return
    }
    setBusy(true)
    try {
      await approveTask(task.id, label)
      await refreshWork(qc)
      toast(label)
      settle(task.system_kind === "loop_delivery" ? `delivery:${task.id}` : `task:${task.id}`, label)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function dismissDelivery(task: Task) {
    if (locked("Dismissing")) {
      settle(`delivery:${task.id}`, "Dismissed")
      return
    }
    setBusy(true)
    try {
      await serverPost(`/workspaces/${workspaceId}/loop-deliveries/${task.id}/dismiss`)
      await refreshWork(qc)
      toast("Dismissed")
      settle(`delivery:${task.id}`, "Dismissed")
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function sendBack() {
    if (!changesFor) return
    if (locked("Sending changes")) {
      settle(changesFor.system_kind === "loop_delivery" ? `delivery:${changesFor.id}` : `task:${changesFor.id}`, "Sent back")
      setChangesFor(null)
      return
    }
    setBusy(true)
    try {
      if (changesFor.system_kind === "loop_delivery") {
        await serverPost(`/workspaces/${workspaceId}/loop-deliveries/${changesFor.id}/changes`, { note })
        toast("Sent back to the last step")
      } else {
        await requestTaskChanges(workspaceId, changesFor.id, note)
        toast("Sent back")
      }
      await refreshWork(qc)
      settle(changesFor.system_kind === "loop_delivery" ? `delivery:${changesFor.id}` : `task:${changesFor.id}`, "Sent back")
      setChangesFor(null)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function decideRequest(id: string, action: "approve" | "decline") {
    const status = action === "approve" ? "Approved" : "Declined"
    if (locked(action === "approve" ? "Approving" : "Declining")) {
      settle(`request:${id}`, status)
      return
    }
    setBusy(true)
    try {
      await serverSend("POST", `/workspaces/${workspaceId}/task-requests/${id}/${action}`, { note })
      await qc.invalidateQueries({ queryKey: ["task-requests"] })
      await qc.invalidateQueries({ queryKey: ["tasks"] })
      setNote("")
      settle(`request:${id}`, status)
      toast(action === "approve" ? "Approved. It is on the shared queue." : "Declined")
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function seenRequest(id: string, part: "result" | "notice") {
    const key = part === "result" ? `result:${id}` : `notice-request:${id}`
    if (locked("Marking that seen")) {
      settle(key, "Seen")
      return
    }
    try {
      await serverSend("POST", `/workspaces/${workspaceId}/task-requests/${id}/seen`, { part })
      await qc.invalidateQueries({ queryKey: ["task-requests"] })
      settle(key, "Seen")
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  if (tasksQuery.isLoading) return <LoadingBlock />
  if (tasksQuery.error) return <ErrorText message={tasksQuery.error.message} />

  return (
    <div>
      <PageHeader title="Inbox" description="A list of messages and approvals. Open one to read it. J and K move, A approves a task, R asks for changes." />
      <div className="mb-3 flex gap-2 overflow-x-auto" role="tablist" aria-label="Inbox filters">
        {TABS.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} className={cn("min-h-11 shrink-0 rounded-full border px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", tab === item.id && "border-foreground bg-accent")} onClick={() => show({ tab: item.id, item: null })}>
            {item.label} ({counts[item.id]})
          </button>
        ))}
      </div>
      <div className={cn("md:grid md:grid-cols-[minmax(18rem,24rem)_minmax(0,1fr)] md:gap-4", open && !desktop && "hidden")}>
        <ul className="divide-y overflow-hidden rounded-lg border" aria-label="Inbox">
          {visible.length === 0 ? <li className="p-4 text-sm text-muted-foreground">Nothing in this tab.</li> : visible.map((item) => (
            <li key={item.id}>
              <button type="button" aria-current={open?.id === item.id ? "true" : undefined} className={cn("flex h-16 w-full items-center gap-3 px-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring", open?.id === item.id && "bg-accent")} onClick={() => show({ item: item.id })}>
                <span className="relative shrink-0">
                  <AgentAvatar name={item.sender} avatarUrl={item.avatarUrl} seed={item.seed} size="md" />
                  {!item.read ? <span className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-primary" aria-hidden /> : null}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span className={cn("min-w-0 flex-1 truncate text-sm", !item.read && "font-semibold")}>{item.title}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{item.at ? timeAgo(item.at) : ""}</span>
                  </span>
                  <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                    <span className="shrink-0">{item.sender}</span>
                    <span className="shrink-0 rounded-full border px-1.5">{item.kind === "approval" ? "Approval" : "Message"}</span>
                    {item.pending ? <span className="shrink-0 rounded-full bg-amber-100 px-1.5 text-amber-950 dark:bg-amber-950 dark:text-amber-100">Action required</span> : null}
                    {item.status ? <span className="shrink-0 rounded-full bg-muted px-1.5">{item.status}</span> : null}
                    <span className="truncate">{item.preview}</span>
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <section className="mt-4 hidden min-h-64 rounded-lg border p-4 md:mt-0 md:block" aria-label="Message">
          {open ? <InboxDetail item={open} busy={busy} note={note} setNote={setNote} onApproveTask={(task) => void approve(task)} onChanges={(task) => { setChangesFor(task); setNote("") }} onDismiss={(task) => void dismissDelivery(task)} onApproveKnowledge={(id) => void approveKnowledge(id)} onDecide={(id, action) => void decideRequest(id, action)} onSeen={(id, part) => void seenRequest(id, part)} onApprovalDone={(id, status) => settle(`approval:${id}`, status)} /> : <p className="text-sm text-muted-foreground">Select a message.</p>}
        </section>
      </div>
      {open && !desktop ? (
        <section aria-label="Message">
          <button type="button" className="mb-3 inline-flex min-h-11 items-center gap-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => show({ item: null })}>
            <ArrowLeft className="size-4" /> Back
          </button>
          <InboxDetail item={open} busy={busy} note={note} setNote={setNote} onApproveTask={(task) => void approve(task)} onChanges={(task) => { setChangesFor(task); setNote("") }} onDismiss={(task) => void dismissDelivery(task)} onApproveKnowledge={(id) => void approveKnowledge(id)} onDecide={(id, action) => void decideRequest(id, action)} onSeen={(id, part) => void seenRequest(id, part)} onApprovalDone={(id, status) => settle(`approval:${id}`, status)} />
        </section>
      ) : null}
      {visible.length === 0 && tab === "all" ? <div className="mt-4"><EmptyState title="Nothing is waiting" body="When an assistant needs a decision, it lands here." action={{ label: "Open the board", to: paths.board }} /></div> : null}
      <ResponsiveDialog open={Boolean(changesFor)} onOpenChange={(open) => !open && setChangesFor(null)} title="Request changes" description="The task goes back to the assistant with your note.">
        <Textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="What should change?" />
        <Button className="mt-3 w-full" disabled={busy} onClick={() => void sendBack()}>
          Send back
        </Button>
      </ResponsiveDialog>
    </div>
  )
}

function InboxDetail({
  item,
  busy,
  note,
  setNote,
  onApproveTask,
  onChanges,
  onDismiss,
  onApproveKnowledge,
  onDecide,
  onSeen,
  onApprovalDone,
}: {
  item: Row
  busy: boolean
  note: string
  setNote: (value: string) => void
  onApproveTask: (task: Task) => void
  onChanges: (task: Task) => void
  onDismiss: (task: Task) => void
  onApproveKnowledge: (id: string) => void
  onDecide: (id: string, action: "approve" | "decline") => void
  onSeen: (id: string, part: "result" | "notice") => void
  onApprovalDone: (id: string, status: string) => void
}) {
  const paths = usePaths()
  const tasks = useTasks()
  const approvals = useOpenApprovals()
  const knowledge = usePendingKnowledge()
  const notices = useServiceNotices()
  const agents = useAgents()
  const requests = useTaskRequestInbox()
  const [idKind, id] = splitId(item.id)
  const task = (tasks.data ?? []).find((row) => row.id === id)
  const agent = (agents.data ?? []).find((row) => row.id === (task?.completed_by_agent_id ?? task?.assignee_agent_id ?? task?.last_abandoned_by))

  return (
    <article>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">{item.title}</h2>
        <span className="rounded-full border px-2 py-0.5 text-xs">{item.kind === "approval" ? "Approval" : "Message"}</span>
        {item.pending ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-950 dark:bg-amber-950 dark:text-amber-100">Action required</span> : null}
        {item.status ? <span className="rounded-full bg-muted px-2 py-0.5 text-xs">{item.status}</span> : null}
      </div>
      <p className="mt-2 inline-flex items-center gap-2 text-sm text-muted-foreground">
        <AgentAvatar name={item.sender} avatarUrl={item.avatarUrl} seed={item.seed} size="sm" />
        {item.sender}
      </p>
      {item.status ? <p className="mt-4 text-sm text-muted-foreground">This is marked {item.status.toLowerCase()}. The next item is ready in the list.</p> : null}
      {!item.status && idKind === "task" && task ? (
        <div className="mt-4 space-y-4">
          <MarkdownView content={task.brief} />
          {task.result_summary ? <MarkdownView content={task.result_summary} /> : null}
          {(task.abandoned_count ?? 0) >= 3 ? <p className="text-sm text-amber-800">Claimed and not finished {task.abandoned_count} times.</p> : null}
          <Link className="inline-flex min-h-11 items-center text-sm underline" to={paths.task(task.id)}>Open the full task</Link>
          {task.system_kind === "design_system_build" ? <Link className="inline-flex min-h-11 items-center text-sm underline" to={`${paths.knowledge}?build=${task.id}`}>Open the draft preview</Link> : null}
          <div className="grid grid-cols-2 gap-2">
            <Button disabled={busy} onClick={() => onApproveTask(task)}>Approve</Button>
            <Button variant="outline" disabled={busy} onClick={() => onChanges(task)}>Request changes</Button>
          </div>
        </div>
      ) : null}
      {!item.status && idKind === "delivery" && task ? (
        <div className="mt-4">
          <LoopMail task={task} agentName={agent?.name ?? item.sender} avatarUrl={agent?.avatar_url} busy={busy} onAccept={() => onApproveTask(task)} onChanges={() => onChanges(task)} onDismiss={() => onDismiss(task)} />
        </div>
      ) : null}
      {!item.status && idKind === "approval" ? (
        <div className="mt-4">
          <ApprovalCard approval={(approvals.data ?? []).find((row) => row.id === id) ?? { id, summary: item.body, agent_id: null }} agentName={item.sender} avatarUrl={item.avatarUrl} onDone={(status) => onApprovalDone(id, status)} />
        </div>
      ) : null}
      {!item.status && idKind === "knowledge" ? (
        <KnowledgeDetail id={id} versions={knowledge.data ?? []} busy={busy} onApprove={onApproveKnowledge} />
      ) : null}
      {!item.status && idKind === "request" ? <RequestDetail id={id} rows={requests.data?.incoming ?? []} note={note} setNote={setNote} busy={busy} onDecide={onDecide} /> : null}
      {!item.status && idKind === "waiting" ? <MarkdownView content={(requests.data?.waiting ?? []).find((row) => row.id === id)?.brief || item.body} /> : null}
      {!item.status && idKind === "result" ? (
        <div className="mt-4 space-y-3">
          <MarkdownView content={(requests.data?.results ?? []).find((row) => row.id === id)?.result || item.body} />
          <Button variant="outline" onClick={() => onSeen(id, "result")}>Mark seen</Button>
        </div>
      ) : null}
      {!item.status && idKind === "notice-request" ? (
        <div className="mt-4 space-y-3">
          <p className="text-sm">{(requests.data?.notices ?? []).find((row) => row.id === id)?.detail || item.body}</p>
          <Button variant="outline" onClick={() => onSeen(id, "notice")}>Mark seen</Button>
        </div>
      ) : null}
      {!item.status && idKind === "checkin" ? <CheckInDetail id={id} notices={notices.data ?? []} agents={agents.data ?? []} /> : null}
      {!item.status && idKind === "stalled" && task ? (
        <div className="mt-4 space-y-3">
          <p className="text-sm">This keeps stalling with {item.sender}. They claimed it and didn't finish {task.abandoned_count} times.</p>
          <MarkdownView content={task.brief} />
          <Link className="inline-flex min-h-11 items-center text-sm underline" to={paths.task(task.id)}>Open the task</Link>
        </div>
      ) : null}
    </article>
  )
}

function splitId(value: string): [string, string] {
  const index = value.indexOf(":")
  return [value.slice(0, index), value.slice(index + 1)]
}

function KnowledgeDetail({ id, versions, busy, onApprove }: { id: string; versions: { id: string; document_id: string; title: string; version: number; summary: string; markdown: string; previous: string; created_by_agent: string | null }[]; busy: boolean; onApprove: (id: string) => void }) {
  const paths = usePaths()
  const version = versions.find((item) => item.id === id)
  if (!version) return <MarkdownView content="" />
  const diff = lineDiff(version.previous, version.markdown).filter((line) => line.kind !== "same").slice(0, 12)
  return (
    <div className="mt-4 space-y-3">
      <p className="text-sm text-muted-foreground">Version {version.version}. It does not replace the current document until you approve it.</p>
      <MarkdownView content={version.markdown} />
      {diff.length ? (
        <pre className="overflow-x-auto text-xs">
          {diff.map((line, index) => (
            <div key={index} className={line.kind === "add" ? "text-emerald-700" : "text-red-700"}>{line.kind === "add" ? "+ " : "− "}{line.text}</div>
          ))}
        </pre>
      ) : null}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button disabled={busy} onClick={() => onApprove(version.id)}>Approve</Button>
        <Button variant="outline" asChild><Link to={paths.knowledgeDoc(version.document_id)}>Open document</Link></Button>
      </div>
    </div>
  )
}

function RequestDetail({ id, rows, note, setNote, busy, onDecide }: { id: string; rows: { id: string; title: string; brief: string; requester_name: string; target_name: string }[]; note: string; setNote: (value: string) => void; busy: boolean; onDecide: (id: string, action: "approve" | "decline") => void }) {
  const request = rows.find((row) => row.id === id)
  return (
    <div className="mt-4 space-y-3">
      <p className="text-sm text-muted-foreground">{request ? `${request.requester_name} asked ${request.target_name}` : ""}</p>
      <MarkdownView content={request?.brief || ""} />
      <Textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="Optional note" />
      <div className="grid grid-cols-2 gap-2">
        <Button disabled={busy} onClick={() => onDecide(id, "approve")}>Approve</Button>
        <Button variant="outline" disabled={busy} onClick={() => onDecide(id, "decline")}>Decline</Button>
      </div>
    </div>
  )
}

function CheckInDetail({ id, notices, agents }: { id: string; notices: { id: string; agent_id: string; kind?: string; headline: string; body: string }[]; agents: { id: string; name: string }[] }) {
  const paths = usePaths()
  const notice = notices.find((item) => item.id === id)
  const agent = agents.find((item) => item.id === notice?.agent_id)
  if (!notice) return null
  return (
    <div className="mt-4 space-y-3">
      <MarkdownView content={notice.body} />
      {agent ? <Link className="inline-flex min-h-11 items-center text-sm underline" to={notice.kind === "load" ? paths.agentAnalytics(agent.id) : paths.checkIns(agent.id)}>{notice.kind === "load" ? "See analytics" : "Set up check-ins"}</Link> : null}
    </div>
  )
}

function useRunBundle(runId: string | null) {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["run-bundle", workspaceId, runId, demo],
    enabled: Boolean(runId),
    queryFn: async () => {
      if (!runId) return { loopId: null as string | null, files: [] as { id: string; name: string; content_type: string; size_bytes: number; step_position: number | null }[] }
      if (demo) {
        const run = demoRuns.find((item) => item.id === runId)
        return {
          loopId: run?.loop_id ?? null,
          files: demoRunAttachments.filter((file) => file.loop_run_id === runId).sort((left, right) => (right.step_position ?? 0) - (left.step_position ?? 0)),
        }
      }
      const run = await supabase.from("loop_runs").select("id, loop_id").eq("id", runId).eq("workspace_id", workspaceId).maybeSingle()
      const files = await supabase.from("loop_files").select("id, name, content_type, size_bytes, step_position").eq("workspace_id", workspaceId).eq("loop_run_id", runId)
      return {
        loopId: (run.data as { loop_id?: string } | null)?.loop_id ?? null,
        files: ((files.data ?? []) as { id: string; name: string; content_type: string; size_bytes: number; step_position: number | null }[]).sort((left, right) => (right.step_position ?? 0) - (left.step_position ?? 0)),
      }
    },
  })
}

function formatBytes(bytes: number): string {
  if (!bytes) return ""
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function fileKind(contentType: string): { label: string; icon: "pdf" | "image" | "text" } {
  if (contentType === "application/pdf") return { label: "PDF", icon: "pdf" }
  if (contentType.includes("word") || contentType.includes("officedocument")) return { label: "Word", icon: "text" }
  if (contentType.startsWith("image/")) return { label: "Image", icon: "image" }
  if (contentType === "text/markdown") return { label: "Markdown", icon: "text" }
  return { label: "Text", icon: "text" }
}

function LoopMail({
  task,
  agentName,
  avatarUrl,
  busy,
  onAccept,
  onChanges,
  onDismiss,
}: {
  task: Task
  agentName: string
  avatarUrl?: string | null
  busy: boolean
  onAccept: () => void
  onChanges: () => void
  onDismiss: () => void
}) {
  const paths = usePaths()
  const bundle = useRunBundle(task.loop_run_id)
  const files = bundle.data?.files ?? []
  const history = bundle.data?.loopId ? `${paths.loop(bundle.data.loopId)}?run=${task.loop_run_id}` : null
  const stopped = task.title.endsWith(": stopped")
  return (
    <article className="rounded-lg border p-3">
      <h3 className="text-sm font-medium">{task.title}</h3>
      <p className="mt-2 inline-flex items-center gap-2 text-xs text-muted-foreground">
        <AgentAvatar name={agentName} avatarUrl={avatarUrl} seed={task.completed_by_agent_id ?? agentName} size="sm" />
        Done by {agentName}
      </p>
      <p className="mt-3 text-sm whitespace-pre-wrap">{task.brief}</p>
      <section className="mt-3">
        <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">What was done</h4>
        <p className="mt-1 text-sm whitespace-pre-wrap">{task.result_summary?.trim() || "The last step did not leave a written summary."}</p>
      </section>
      <section className="mt-3 border-t pt-3">
        <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Attachments</h4>
        {files.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">No files were attached.</p> : (
          <ul className="mt-2 space-y-2">
            {files.map((file) => {
              const kind = fileKind(file.content_type)
              return (
                <li key={file.id}>
                  <Link to={paths.file(file.id)} className="flex min-h-11 items-center gap-3 rounded-md border px-3 py-2">
                    <span className="inline-flex size-10 shrink-0 items-center justify-center rounded bg-muted text-muted-foreground">
                      {kind.icon === "image" ? <FileImage className="size-5" /> : kind.icon === "pdf" ? <FileType className="size-5" /> : <FileText className="size-5" />}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{file.name}</span>
                      <span className="block text-xs text-muted-foreground">{kind.label}{file.size_bytes ? ` · ${formatBytes(file.size_bytes)}` : ""}</span>
                    </span>
                  </Link>
                </li>
              )
            })}
          </ul>
        )}
      </section>
      {history ? <Link className="mt-3 inline-flex min-h-11 items-center text-sm underline" to={history}>Open this run in History</Link> : null}
      {task.review_mode === "read" ? (
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <Button disabled={busy} onClick={onAccept}>Mark as read</Button>
          <CreateTaskLink href={resultTaskHref(paths.newTask, { loopName: task.title.replace(/: (finished|stopped)$/, ""), output: task.result_summary?.trim() || task.brief, runHref: history ?? "", runId: task.loop_run_id })} />
        </div>
      ) : (
        <>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Button disabled={busy} onClick={onAccept}>{stopped ? "Accept" : "Approve"}</Button>
            <Button variant="outline" disabled={busy} onClick={onChanges}>Request changes</Button>
            <Button variant="ghost" className="col-span-2 sm:col-span-1" disabled={busy} onClick={onDismiss}>Dismiss</Button>
          </div>
          <CreateTaskLink href={resultTaskHref(paths.newTask, { loopName: task.title.replace(/: (finished|stopped)$/, ""), output: task.result_summary?.trim() || task.brief, runHref: history ?? "", runId: task.loop_run_id })} />
        </>
      )}
    </article>
  )
}

function fileBadge(contentType?: string): string {
  if (contentType === "application/pdf") return "PDF"
  if (contentType === "text/markdown") return "MD"
  if (contentType === "text/csv") return "CSV"
  if (contentType === "application/json") return "JSON"
  return "TXT"
}

interface ChecklistPick {
  id: string
  agent_item_id?: string
  title: string
  body?: string
  selected?: boolean | null
  note?: string | null
  edited_title?: string | null
  edited_body?: string | null
  images?: ChecklistImage[]
}

function ApprovalCard({
  approval,
  agentName,
  avatarUrl,
  onDone,
}: {
  onDone?: (status: string) => void
  approval: {
    id: string
    summary: string
    loop_id?: string
    loop_run_id?: string
    step_position?: number
    loop_name?: string
    files?: { id: string; name: string; content_type?: string }[]
    agent_id: string | null
    expected_output?: string | null
    output_spec?: { allow_edits?: boolean; pick?: "single" | "multi" } | null
    checklist?: ChecklistPick[]
    contacts?: ReviewContact[]
    previous_task_id?: string | null
    step_instructions?: string | null
    edited_step_position?: number | null
    step_agent_name?: string | null
    step_owner_user_id?: string | null
    step_title?: string | null
    review_mode?: "approval" | "read" | null
  }
  agentName: string | null
  avatarUrl?: string | null
}) {
  const { workspaceId, userId } = useWorkspace()
  const paths = usePaths()
  const qc = useQueryClient()
  const locked = usePreviewLock()
  const [response, setResponse] = useState("")
  const [instructions, setInstructions] = useState(approval.step_instructions ?? "")
  const instructionsChanged = instructions.trim() !== (approval.step_instructions ?? "").trim()
  const otherOwner = Boolean(approval.step_owner_user_id && approval.step_owner_user_id !== userId)
  const [busy, setBusy] = useState(false)
  const [picks, setPicks] = useState<ChecklistPick[]>(approval.checklist ?? [])
  const [people, setPeople] = useState<ReviewContact[]>(approval.contacts ?? [])
  const checklist = approval.expected_output === "checklist" || ((approval.checklist?.length ?? 0) > 0 && approval.expected_output !== "contacts")
  const contactsReview = approval.expected_output === "contacts" || (approval.contacts?.length ?? 0) > 0
  const readOnly = approval.review_mode === "read" && !contactsReview
  const createHref = resultTaskHref(paths.newTask, {
    loopName: approval.loop_name ?? "Loop",
    stepTitle: approval.step_title,
    output: approval.summary,
    runHref: approval.loop_id && approval.loop_run_id ? `${paths.loop(approval.loop_id)}?run=${approval.loop_run_id}` : "",
    runId: approval.loop_run_id,
  })
  const chosen = picks.filter((item) => item.selected).length

  async function act(kind: "approve" | "respond") {
    const status = kind === "approve" ? "Approved" : "Sent back"
    if (locked(kind === "approve" ? "Approving" : "Sending a response")) {
      onDone?.(status)
      return
    }
    if (kind === "respond" && !response.trim()) {
      toast.error("Write a response first")
      return
    }
    setBusy(true)
    try {
      if (instructionsChanged && approval.loop_id && approval.edited_step_position != null) {
        await serverPost(`/workspaces/${workspaceId}/loops/${approval.loop_id}/steps/${approval.edited_step_position}/instructions`, {
          instructions: instructions.trim(),
          loop_run_id: approval.loop_run_id,
        })
      }
      if (kind === "approve") {
        await serverPost(`/workspaces/${workspaceId}/loop-approvals/${approval.id}/approve`, {
          items: picks.map((item) => ({ id: item.agent_item_id || item.id, selected: Boolean(item.selected), note: item.note, edited_title: item.edited_title, edited_body: item.edited_body })),
        })
      } else if (checklist) {
        const sent = await serverPost<{ needs_approval?: boolean }>(`/workspaces/${workspaceId}/loop-approvals/${approval.id}/respond`, { response: response.trim() })
        if (sent.needs_approval) {
          await qc.invalidateQueries({ queryKey: ["loop-approvals"] })
          await qc.invalidateQueries({ queryKey: ["tasks"] })
          toast("Waiting on the owner's approval")
          onDone?.("Waiting on approval")
          return
        }
      } else {
        const sent = await serverPost<{ needs_approval?: boolean }>(`/workspaces/${workspaceId}/loop-reworks`, { loop_run_id: approval.loop_run_id, step_position: Math.max(0, (approval.step_position ?? 1) - 1), note: response.trim() })
        if (sent.needs_approval) {
          await qc.invalidateQueries({ queryKey: ["loop-approvals"] })
          await qc.invalidateQueries({ queryKey: ["tasks"] })
          toast("Waiting on the owner's approval")
          onDone?.("Waiting on approval")
          return
        }
      }
      await qc.invalidateQueries({ queryKey: ["loop-approvals"] })
      await qc.invalidateQueries({ queryKey: ["tasks"] })
      toast(kind === "approve" ? "Approved" : "Sent back to the assistant who did this step")
      onDone?.(status)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="rounded-lg border p-3">
      <div className="text-sm font-medium">{approval.loop_name ?? "Loop approval"}</div>
      <p className="mt-2 text-sm whitespace-pre-wrap">{approval.summary}</p>
      {contactsReview ? (
        <div className="mt-3">
          <ContactReview
            contacts={people}
            busy={busy}
            onDecide={(id, decision, note) => {
              setPeople((current) => current.map((contact) => contact.id === id ? { ...contact, decision, decision_note: decision === "rejected" ? note ?? null : null } : contact))
              if (locked("Saving a contact") || !approval.previous_task_id) return
              void serverPost(`/workspaces/${workspaceId}/tasks/${approval.previous_task_id}/contacts`, { decisions: [{ id, decision, note }] }).catch((error: Error) => toast.error(error.message))
            }}
            onContinue={() => {
              if (locked("Finishing the review") || !approval.previous_task_id) {
                onDone?.("Approved")
                return
              }
              setBusy(true)
              void serverPost(`/workspaces/${workspaceId}/tasks/${approval.previous_task_id}/contacts`, { decisions: [], continue: true })
                .then(() => serverPost(`/workspaces/${workspaceId}/loop-approvals/${approval.id}/approve`, {}))
                .then(() => {
                  toast("Approved")
                  onDone?.("Approved")
                })
                .catch((error: Error) => toast.error(error.message))
                .finally(() => setBusy(false))
            }}
          />
        </div>
      ) : null}
      {checklist ? (
        <ul className="mt-3 space-y-2">
          {picks.map((item, index) => (
            <li key={item.id} className="rounded-md border p-2">
              <label className="flex min-h-11 items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1 size-4"
                  checked={Boolean(item.selected)}
                  onChange={(event) => setPicks((current) => current.map((row, rowIndex) => {
                    if (rowIndex !== index) return approval.output_spec?.pick === "single" && event.target.checked ? { ...row, selected: false } : row
                    return { ...row, selected: event.target.checked }
                  }))}
                />
                <span className="min-w-0">
                  <span className="font-medium">{item.edited_title || item.title}</span>
                  {item.body ? <span className="mt-1 block text-muted-foreground">{item.edited_body || item.body}</span> : null}
                </span>
              </label>
              <ChecklistThumbs images={item.images ?? []} label={item.edited_title || item.title} />
              {approval.output_spec?.allow_edits && item.images?.length ? <p className="mt-1 text-xs text-muted-foreground">Images stay as the assistant sent them.</p> : null}
              {approval.output_spec?.allow_edits && item.selected ? (
                <div className="mt-2 grid gap-2">
                  <input className="h-11 rounded-md border px-3 text-sm" value={item.edited_title ?? item.title} onChange={(event) => setPicks((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, edited_title: event.target.value } : row))} />
                  <textarea className="min-h-11 rounded-md border px-3 py-2 text-sm" value={item.edited_body ?? item.body ?? ""} onChange={(event) => setPicks((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, edited_body: event.target.value } : row))} />
                </div>
              ) : null}
              <input className="mt-2 h-11 w-full rounded-md border px-3 text-sm" placeholder="Note for this item" value={item.note ?? ""} onChange={(event) => setPicks((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, note: event.target.value } : row))} />
            </li>
          ))}
        </ul>
      ) : null}
      {agentName ? (
        <p className="mt-2 inline-flex items-center gap-2 text-xs text-muted-foreground">
          <AgentAvatar name={agentName} avatarUrl={avatarUrl} seed={approval.agent_id ?? agentName} size="sm" />
          {agentName}
        </p>
      ) : null}
      {approval.files?.length ? (
        <div className="mt-2 flex flex-wrap gap-2">
          {approval.files.map((file) => (
            <Link key={file.id} to={paths.loopFile(approval.loop_id ?? "", file.id)} className="inline-flex min-h-11 items-center gap-2 rounded-md border px-2 text-sm">
              {file.content_type?.startsWith("image/") ? <span className="size-10 rounded bg-orange-200" /> : <span className="inline-flex size-10 items-center justify-center rounded bg-muted text-[10px]">{fileBadge(file.content_type)}</span>}
              {file.name}
            </Link>
          ))}
        </div>
      ) : null}
      {readOnly ? null : <div className="mt-3">
        <label className="text-sm font-medium" htmlFor={`step-instructions-${approval.id}`}>Edit step instructions</label>
        <p className="mt-1 text-xs text-muted-foreground">This updates the loop for every future run. Rework only sends this run back to be done again. Approve and Request rework save these instructions when you have changed them.</p>
        <Textarea id={`step-instructions-${approval.id}`} className="mt-2" value={instructions} onChange={(event) => setInstructions(event.target.value)} maxLength={8000} />
        {otherOwner ? <p className="mt-2 text-xs font-medium">This step uses {approval.step_agent_name ?? "another member's assistant"}. Saving new instructions asks their owner to approve the step again.</p> : null}
      </div>}
      {readOnly ? (
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <Button disabled={busy} onClick={() => void act("approve")}>Mark as read</Button>
          <CreateTaskLink href={createHref} />
        </div>
      ) : (
        <>
      <Textarea className="mt-3" value={response} onChange={(event) => setResponse(event.target.value)} placeholder="Response, if you want the assistant to try again" />
      {contactsReview ? (
        <Button variant="outline" className="mt-3 w-full" disabled={busy} onClick={() => void act("respond")}>Request rework</Button>
      ) : (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button disabled={busy || (checklist && chosen === 0)} onClick={() => void act("approve")}>
            Approve
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void act("respond")}>
            {checklist && chosen === 0 ? "Send back with a note" : "Request rework"}
          </Button>
        </div>
      )}
      <CreateTaskLink href={createHref} />
        </>
      )}
    </article>
  )
}

function resultTaskHref(newTaskPath: string, input: { loopName: string; stepTitle?: string | null; output: string; runHref: string; runId?: string | null }) {
  const draft = taskFromLoopOutput(input)
  const params = new URLSearchParams({ title: draft.title, brief: draft.brief })
  if (input.runId) params.set("source_run", input.runId)
  return `${newTaskPath}?${params.toString()}`
}

function CreateTaskLink({ href }: { href: string }) {
  return <Link to={href} className="inline-flex min-h-11 items-center justify-center rounded-md border px-3 text-sm">Create task from this</Link>
}
