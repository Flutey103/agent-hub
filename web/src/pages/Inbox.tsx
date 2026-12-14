import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeft, FileImage, FileText, FileType } from "lucide-react"
import { useEffect, useLayoutEffect, useMemo, useState } from "react"
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom"
import { toast } from "sonner"
import { productName } from "../../../shared/brand"
import { isReadOnlyLoopNote, taskFromLoopOutput } from "../../../shared/loop-result"
import { filterInbox, inboxCounts, inboxSnippet, nextInboxId, sortInbox, type InboxEntry, type InboxFilter } from "../../../shared/inbox"
import { applyMailQuery, type InboxType, type MailItem, type MailQuery } from "../../../shared/inbox-mail"
import { InboxMailList } from "@/components/inbox-mail-list"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/input"
import { EmptyState, ErrorText, LoadingBlock, PageHeader } from "@/components/ui-bits"
import { AgentAvatar, approvalAgent } from "@/components/agent-avatar"
import { ChecklistThumbs, type ChecklistImage } from "@/components/checklist-images"
import { ContactReview, type ReviewContact } from "@/components/contact-review"
import { EmailDraftReview, type ReviewEmail } from "@/components/email-draft-review"
import { ImageSelectReview, type ReviewImageSelect } from "@/components/image-select-review"
import { InboxMarkdown } from "@/components/inbox-markdown"
import { OutputFiles, type OutputFileLink } from "@/components/output-files"
import { MarkdownView } from "@/components/markdown-view"
import { displayInboxBody } from "../../../shared/inbox-summary"
import { inboxBackAction, inboxMessageKey, inboxMessagePath, inboxOpenMode } from "../../../shared/inbox-route"
import { lineDiff } from "../../../shared/knowledge"
import { useAgents, useOpenApprovals, usePendingKnowledge, useServiceNotices, useTasks } from "@/lib/queries"
import { serverPost, serverSend } from "@/lib/api"
import { demoRunAttachments, demoRuns, demoTaskRequests } from "@/lib/demo-data"
import { useIsDesktop } from "@/lib/media"
import { supabase } from "@/lib/supabase"
import { refreshLoopLists } from "@/lib/loop-refresh"
import { approveTask, refreshWork, requestTaskChanges, usePreviewLock } from "@/lib/task-actions"
import { timeAgo, type Task } from "@/lib/types"
import { cn, usePageTitle } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

const READ_KEY = "agent-hub.inbox-reads"
const MAIL_KEY = "agent-hub.inbox-mail"
const VIEW_KEY = "agent-hub.inbox-view"
const SCROLL_KEY = "agent-hub.inbox-scroll"

function rememberInboxScroll() {
  sessionStorage.setItem(SCROLL_KEY, String(window.scrollY))
}

function restoreInboxScroll() {
  const raw = sessionStorage.getItem(SCROLL_KEY)
  if (raw == null) return
  const y = Number(raw)
  if (!Number.isFinite(y)) return
  requestAnimationFrame(() => window.scrollTo(0, y))
}

function savedView(): MailQuery {
  try {
    const raw = localStorage.getItem(VIEW_KEY)
    const parsed = raw ? (JSON.parse(raw) as MailQuery) : {}
    return { sort: "newest", page: 1, folder: "inbox", needsAction: true, ...parsed, pageSize: 8 }
  } catch {
    return { sort: "newest", page: 1, pageSize: 8, folder: "inbox" }
  }
}

function rowToMail(item: Row): MailItem {
  const type: InboxType = item.id.startsWith("delivery:") ? "loop_result" : item.id.startsWith("approval:") ? "approval" : item.id.startsWith("task:") || item.id.startsWith("request:") || item.id.startsWith("result:") ? "task" : item.id.startsWith("knowledge:") ? "knowledge" : "message"
  return {
    item_key: item.id,
    item_type: type,
    subject: item.title,
    snippet: item.preview,
    body: item.body,
    sender_name: item.sender,
    agent_id: null,
    loop_id: null,
    loop_name: null,
    needs_action: item.pending,
    outcome: item.status,
    created_at: item.at || new Date().toISOString(),
    read_at: item.read ? item.at || new Date().toISOString() : null,
    starred_at: null,
    deleted_at: null,
  }
}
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
  const { workspaceId, demo } = useWorkspace()
  const [params] = useSearchParams()
  const routeKey = inboxMessageKey(useParams().messageId)
  const navigate = useNavigate()
  const location = useLocation()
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
      rows.push(row(`delivery:${task.id}`, "approval", task.title, who, task.result_summary || task.brief, task.updated_at, !isReadOnlyLoopNote(task), task.brief))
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
  const openId = routeKey
  const open = rows.find((item) => item.id === openId) ?? null
  const [mailQuery, setMailQuery] = useState<MailQuery>(savedView)
  const [selected, setSelected] = useState<string[]>([])
  const [confirmDelete, setConfirmDelete] = useState<string[] | null>(null)
  const [confirmEmpty, setConfirmEmpty] = useState(false)
  const [demoMail, setDemoMail] = useState<MailItem[]>(() => {
    try {
      const raw = localStorage.getItem(MAIL_KEY)
      return raw ? (JSON.parse(raw) as MailItem[]) : []
    } catch {
      return []
    }
  })
  useEffect(() => {
    localStorage.setItem(VIEW_KEY, JSON.stringify(mailQuery))
  }, [mailQuery])
  const liveKey = liveRows.map((item) => `${item.id}:${item.pending}:${item.status ?? ""}`).join("|")
  useEffect(() => {
    if (!demo) return
    setDemoMail((current) => {
      const byKey = new Map(current.map((item) => [item.item_key, item]))
      let changed = false
      for (const item of liveRows) {
        const next = rowToMail(item)
        const old = byKey.get(next.item_key)
        const merged = old ? { ...next, read_at: old.read_at, starred_at: old.starred_at, deleted_at: old.deleted_at } : next
        if (!old || old.subject !== merged.subject || old.needs_action !== merged.needs_action || old.outcome !== merged.outcome) {
          byKey.set(next.item_key, merged)
          changed = true
        }
      }
      if (!changed) return current
      const merged = [...byKey.values()]
      localStorage.setItem(MAIL_KEY, JSON.stringify(merged))
      return merged
    })
  }, [demo, liveKey, liveRows])
  const messageOnly = Boolean(openId) && !desktop
  const remote = useQuery({
    queryKey: ["inbox-mail", workspaceId, mailQuery],
    enabled: !demo && !messageOnly,
    queryFn: () => {
      const search = new URLSearchParams()
      if (mailQuery.folder === "trash") search.set("folder", "trash")
      if (mailQuery.unread) search.set("unread", "1")
      if (mailQuery.needsAction) search.set("needs_action", "1")
      if (mailQuery.starred) search.set("starred", "1")
      if (mailQuery.approvals) search.set("approvals", "1")
      if (mailQuery.fromAgent) search.set("from_agent", "1")
      if (mailQuery.type) search.set("type", mailQuery.type)
      if (mailQuery.loopId) search.set("loop", mailQuery.loopId)
      if (mailQuery.agentId) search.set("agent", mailQuery.agentId)
      if (mailQuery.from) search.set("from", mailQuery.from)
      if (mailQuery.to) search.set("to", mailQuery.to)
      if (mailQuery.q) search.set("q", mailQuery.q)
      if (mailQuery.sort) search.set("sort", mailQuery.sort)
      search.set("page", String(mailQuery.page || 1))
      return serverSend<{ items: MailItem[]; total: number; unread: number; page: number; pages: number }>("GET", `/workspaces/${workspaceId}/inbox?${search}`)
    },
  })
  const localMail = applyMailQuery(demoMail, mailQuery)
  const mail = demo ? localMail : remote.data ?? { items: [] as MailItem[], total: 0, unread: 0, page: 1, pages: 1 }
  const listedMail = demoMail.find((item) => item.item_key === openId) ?? mail.items.find((item) => item.item_key === openId) ?? null
  const focus = useQuery({
    queryKey: ["inbox-mail-one", workspaceId, openId],
    enabled: !demo && Boolean(openId) && !listedMail && !remote.isLoading,
    queryFn: () => serverSend<{ items: MailItem[] }>("GET", `/workspaces/${workspaceId}/inbox?key=${encodeURIComponent(openId ?? "")}`),
  })
  const openMail = listedMail ?? focus.data?.items.find((item) => item.item_key === openId) ?? null

  function rememberDemo(next: MailItem[]) {
    localStorage.setItem(MAIL_KEY, JSON.stringify(next))
    setDemoMail(next)
  }

  async function changeMail(keys: string[], action: "read" | "unread" | "star" | "unstar" | "delete" | "restore") {
    if (demo) {
      const now = new Date().toISOString()
      const patch = action === "read" ? { read_at: now } : action === "unread" ? { read_at: null } : action === "star" ? { starred_at: now } : action === "unstar" ? { starred_at: null } : action === "delete" ? { deleted_at: now } : { deleted_at: null }
      rememberDemo(demoMail.map((item) => keys.includes(item.item_key) ? { ...item, ...patch } : item))
      setSelected([])
      return
    }
    await serverSend("POST", `/workspaces/${workspaceId}/inbox/state`, { action, item_keys: keys })
    setSelected([])
    await qc.invalidateQueries({ queryKey: ["inbox-mail"] })
    await qc.invalidateQueries({ queryKey: ["inbox-summary"] })
  }

  async function emptyTrash() {
    if (demo) {
      rememberDemo(demoMail.filter((item) => !item.deleted_at))
      setSelected([])
      return
    }
    await serverSend("POST", `/workspaces/${workspaceId}/inbox/state`, { action: "empty_trash", item_keys: [] })
    setSelected([])
    await qc.invalidateQueries({ queryKey: ["inbox-mail"] })
  }

  useEffect(() => {
    if (!openId || reads.has(openId) || statuses[openId]) return
    void mark(openId)
  }, [openId])

  const legacyItem = params.get("item")
  useEffect(() => {
    if (routeKey || !legacyItem || !inboxMessageKey(legacyItem)) return
    navigate(inboxMessagePath(paths.inbox, legacyItem), { replace: true })
  }, [legacyItem, routeKey, paths.inbox, navigate])

  useLayoutEffect(() => {
    if (openId) return
    restoreInboxScroll()
  }, [openId])

  function inboxLocation(item: string | null, following = tab) {
    const search = new URLSearchParams()
    if (following !== "all") search.set("tab", following)
    const suffix = search.toString() ? `?${search}` : ""
    return item ? `${inboxMessagePath(paths.inbox, item)}${suffix}` : `${paths.inbox}${suffix}`
  }

  function show(next: { item?: string | null; tab?: InboxFilter }) {
    const item = next.item === undefined ? openId : next.item
    navigate(inboxLocation(item, next.tab ?? tab), { replace: true })
  }

  function openFromList(key: string) {
    const mode = inboxOpenMode(desktop)
    if (mode === "push") rememberInboxScroll()
    navigate(inboxLocation(key), { replace: mode === "replace", state: mode === "push" ? { fromInbox: true } : null })
  }

  function backToInbox() {
    if (inboxBackAction(Boolean((location.state as { fromInbox?: boolean } | null)?.fromInbox)) === "back") navigate(-1)
    else navigate(paths.inbox, { replace: true })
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

  function messageBody() {
    if (!openId) return <p className="text-sm text-muted-foreground">Select a message.</p>
    if (!open && !openMail && (focus.isLoading || remote.isLoading)) return <p className="text-sm text-muted-foreground">Loading message…</p>
    if (!open && !openMail) {
      return (
        <div className="rounded-lg border border-dashed px-4 py-8">
          <h2 className="text-sm font-medium">This message is not in your inbox</h2>
          <p className="mt-1 text-sm text-muted-foreground">It may have been deleted, or the link is for another workspace.</p>
          <Link className="mt-3 inline-flex min-h-11 items-center text-sm underline" to={paths.inbox}>Back to inbox</Link>
        </div>
      )
    }
    return open ? <InboxDetail item={open} busy={busy} note={note} setNote={setNote} onApproveTask={(task) => void approve(task)} onChanges={(task) => { setChangesFor(task); setNote("") }} onDismiss={(task) => void dismissDelivery(task)} onApproveKnowledge={(id) => void approveKnowledge(id)} onDecide={(id, action) => void decideRequest(id, action)} onSeen={(id, part) => void seenRequest(id, part)} onApprovalDone={(id, status) => settle(`approval:${id}`, status)} /> : <StoredMessage item={openMail as MailItem} />
  }

  return (
    <div className="md:flex md:h-[calc(100dvh-3rem)] md:flex-col md:overflow-hidden">
      {messageOnly ? null : <div className="hidden md:block"><PageHeader title="Inbox" description="Messages stay here after you act on them. Newest first. J and K move, A approves a task, R asks for changes." /></div>}
      {messageOnly ? (
        <div>
          <button type="button" className="mb-3 inline-flex min-h-11 items-center gap-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={backToInbox}>
            <ArrowLeft className="size-4" /> Inbox
          </button>
          {messageBody()}
        </div>
      ) : null}
      <div className={cn("md:grid md:min-h-0 md:flex-1 md:grid-cols-[minmax(18rem,28rem)_minmax(0,1fr)] md:gap-4 md:overflow-hidden", messageOnly && "hidden")}>
        <div className="md:min-h-0 md:overflow-y-auto md:overscroll-contain">
        <InboxMailList
          items={mail.items}
          total={mail.total}
          page={mail.page}
          pages={mail.pages}
          query={mailQuery}
          onQuery={(next) => { setSelected([]); setMailQuery(next) }}
          selected={selected}
          onToggle={(key) => setSelected((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key])}
          onTogglePage={() => {
            const ids = mail.items.map((item) => item.item_key)
            const all = ids.every((id) => selected.includes(id))
            setSelected(all ? selected.filter((id) => !ids.includes(id)) : [...new Set([...selected, ...ids])])
          }}
          onOpen={(key) => {
            openFromList(key)
            const item = (demo ? demoMail : mail.items).find((row) => row.item_key === key)
            if (item && !item.read_at) void changeMail([key], "read")
          }}
          onRead={(keys, read) => void changeMail(keys, read ? "read" : "unread")}
          onStar={(key, starred) => void changeMail([key], starred ? "star" : "unstar")}
          onDelete={(keys) => setConfirmDelete(keys)}
          onRestore={(keys) => void changeMail(keys, "restore")}
          onEmpty={() => setConfirmEmpty(true)}
          error={demo ? null : remote.error?.message ?? null}
        />
        </div>
        <section className="mt-4 hidden min-h-64 rounded-lg border p-4 md:mt-0 md:block md:min-h-0 md:overflow-y-auto md:overscroll-contain" aria-label="Message">
          {messageBody()}
        </section>
      </div>
      {visible.length === 0 && tab === "all" && !remote.error ? <div className="mt-4"><EmptyState title="Nothing is waiting" body="When an assistant needs a decision, it lands here." action={{ label: "Open the board", to: paths.board }} /></div> : null}
      <ResponsiveDialog open={Boolean(confirmDelete)} onOpenChange={(next) => !next && setConfirmDelete(null)} title="Delete these messages?" description={mailItemsNeedAction(demo ? demoMail : mail.items, confirmDelete ?? []) ? "This only hides them in your inbox. It does not decline or cancel an approval. You can still decide on the Approvals page. You can restore them from Trash." : "They move to Trash. You can restore them. Empty trash removes the copies."}>
        <Button className="w-full" onClick={() => { const keys = confirmDelete ?? []; setConfirmDelete(null); void changeMail(keys, "delete") }}>Delete</Button>
      </ResponsiveDialog>
      <ResponsiveDialog open={confirmEmpty} onOpenChange={setConfirmEmpty} title="Empty trash?" description="This removes every message in Trash. It cannot be undone. Approvals you already decided stay decided.">
        <Button className="w-full" onClick={() => { setConfirmEmpty(false); void emptyTrash() }}>Empty trash</Button>
      </ResponsiveDialog>
      <ResponsiveDialog open={Boolean(changesFor)} onOpenChange={(open) => !open && setChangesFor(null)} title="Request changes" description="The task goes back to the assistant with your note.">
        <Textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="What should change?" />
        <Button className="mt-3 w-full" disabled={busy} onClick={() => void sendBack()}>
          Send back
        </Button>
      </ResponsiveDialog>
    </div>
  )
}

function mailItemsNeedAction(items: MailItem[], keys: string[]) {
  return items.some((item) => keys.includes(item.item_key) && item.needs_action)
}

function taskIdFromMail(item: MailItem): string | null {
  const prefixed = /^(?:delivery|task):([0-9a-f-]{36})$/i.exec(item.item_key)
  if (prefixed?.[1]) return prefixed[1]
  return /\/tasks\/([0-9a-f-]{36})\/output/i.exec(item.body)?.[1] ?? null
}

function useOutputFiles(taskId: string | null) {
  const { workspaceId, demo } = useWorkspace()
  return useQuery({
    queryKey: ["task-output-files", workspaceId, taskId, demo],
    enabled: Boolean(taskId) && !demo,
    queryFn: async () => {
      try {
        const body = await serverSend<{ files?: OutputFileLink[] }>("GET", `/workspaces/${workspaceId}/tasks/${taskId}/output`)
        return body.files ?? []
      } catch {
        return [] as OutputFileLink[]
      }
    },
  })
}

function StoredMessage({ item }: { item: MailItem }) {
  const files = useOutputFiles(taskIdFromMail(item))
  return (
    <article className="space-y-3">
      <h2 className="text-lg font-medium">{item.subject}</h2>
      <p className="text-sm text-muted-foreground">{item.sender_name}{item.outcome ? ` · ${item.outcome}` : ""}{item.needs_action ? " · Needs action" : ""}</p>
      <InboxMarkdown source={displayInboxBody(item.body || item.snippet)} />
      <OutputFiles files={files.data ?? []} />
      {item.needs_action ? <p className="text-sm">Deleting this message does not decide it. The approval stays on the Approvals page.</p> : null}
    </article>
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
      {agent ? <Link className="inline-flex min-h-11 items-center text-sm underline" to={notice.kind === "load" ? paths.agentAnalytics(agent.id) : paths.checkIns(agent.id)}>{notice.kind === "load" ? "See analytics" : "Open the check-in prompt"}</Link> : null}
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
  const outputFiles = useOutputFiles(task.id)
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
      <div className="mt-3">
        <InboxMarkdown source={displayInboxBody(task.result_summary?.trim() || task.brief)} />
      </div>
      {outputFiles.data?.length ? <OutputFiles files={outputFiles.data} /> : null}
      <section className={outputFiles.data?.length ? "hidden" : "mt-3 border-t pt-3"}>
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
      {(task.result_summary?.trim() || task.brief?.trim()) ? <Link className="mt-3 inline-flex min-h-11 items-center text-sm underline" to={paths.taskOutput(task.id)}>View full output</Link> : null}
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
    emails?: ReviewEmail[]
    image_selects?: ReviewImageSelect[]
    previous_task_id?: string | null
    step_instructions?: string | null
    edited_step_position?: number | null
    step_agent_name?: string | null
    step_owner_user_id?: string | null
    step_title?: string | null
    review_mode?: "approval" | "read" | null
    can_request_rework?: boolean
    can_decide?: boolean
    review?: { approved: number; total: number; pending: string[]; label: string; complete: boolean } | null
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
  const [drafts, setDrafts] = useState<ReviewEmail[]>(approval.emails ?? [])
  const images = approval.image_selects ?? []
  const checklist = approval.expected_output === "checklist" || ((approval.checklist?.length ?? 0) > 0 && approval.expected_output !== "contacts" && approval.expected_output !== "emails" && approval.expected_output !== "image_selects")
  const canDecide = approval.can_decide !== false
  const imageReview = approval.expected_output === "image_selects" || (approval.image_selects?.length ?? 0) > 0
  const emailsReview = !imageReview && (approval.expected_output === "emails" || (approval.emails?.length ?? 0) > 0)
  const contactsReview = !emailsReview && !imageReview && (approval.expected_output === "contacts" || (approval.contacts?.length ?? 0) > 0)
  const readOnly = approval.review_mode === "read" && !contactsReview && !emailsReview && !imageReview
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
        await refreshLoopLists(qc)
      }
      if (kind === "approve") {
        const result = await serverPost<{ status?: string; label?: string }>(`/workspaces/${workspaceId}/loop-approvals/${approval.id}/approve`, {
          items: picks.map((item) => ({ id: item.agent_item_id || item.id, selected: Boolean(item.selected), note: item.note, edited_title: item.edited_title, edited_body: item.edited_body })),
        })
        if (result.status === "pending") {
          await qc.invalidateQueries({ queryKey: ["loop-approvals"] })
          await qc.invalidateQueries({ queryKey: ["inbox-mail"] })
          toast(result.label ?? "Recorded. Waiting on the other reviewers.")
          onDone?.("Signed off")
          return
        }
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
      {approval.review && approval.review.total > 1 ? <p className="mt-1 text-sm font-medium">{approval.review.label}. {approval.review.pending.length} still to sign off.</p> : null}
      <p className="mt-2 text-sm whitespace-pre-wrap">{approval.summary}</p>
      {imageReview ? (
        <div className="mt-3">
          <ImageSelectReview
            items={images}
            busy={busy}
            reviewing={canDecide}
            onRework={canDecide ? (comments) => {
              if (locked("Sending image selects back") || !approval.previous_task_id) return
              setBusy(true)
              void serverPost(`/workspaces/${workspaceId}/tasks/${approval.previous_task_id}/image-selects`, { action: "rework", comments })
                .then(() => {
                  toast("Sent back to the assistant")
                  onDone?.("Sent back")
                })
                .catch((error: Error) => toast.error(error.message))
                .finally(() => setBusy(false))
            } : undefined}
            onApprove={canDecide ? (selected) => {
              if (locked("Approving image selects") || !approval.previous_task_id || !selected.length) return
              setBusy(true)
              void serverPost(`/workspaces/${workspaceId}/tasks/${approval.previous_task_id}/image-selects`, { action: "approve", selected })
                .then(() => serverPost<{ status?: string; label?: string }>(`/workspaces/${workspaceId}/loop-approvals/${approval.id}/approve`, {}))
                .then((result) => {
                  if (result.status === "pending") {
                    toast(result.label ?? "Recorded. Waiting on the other reviewers.")
                    onDone?.("Signed off")
                    return
                  }
                  toast("Approved")
                  onDone?.("Approved")
                })
                .catch((error: Error) => toast.error(error.message))
                .finally(() => setBusy(false))
            } : undefined}
          />
        </div>
      ) : null}
      {emailsReview ? (
        <div className="mt-3">
          <EmailDraftReview
            emails={drafts}
            busy={busy}
            reviewing={canDecide}
            onDecide={canDecide ? (id, decision, edit) => {
              setDrafts((current) => current.map((item) => item.id === id ? { ...item, ...edit, decision, status: decision === "accepted" ? "approved" as const : "rejected" as const, subject: edit?.subject ?? item.subject, body: edit?.body ?? item.body, to_name: edit?.to_name ?? item.to_name, to_email: edit?.to_email ?? item.to_email } : item))
              if (locked("Saving an email draft") || !approval.previous_task_id) return
              void serverPost(`/workspaces/${workspaceId}/tasks/${approval.previous_task_id}/emails`, { decisions: [{ id, decision, ...edit }] })
                .then((saved) => { const body = saved as { emails?: ReviewEmail[] }; if (body.emails) setDrafts(body.emails) })
                .catch((error: Error) => toast.error(error.message))
            } : undefined}
            onContinue={canDecide ? () => {
              if (locked("Finishing the review") || !approval.previous_task_id) {
                onDone?.("Approved")
                return
              }
              setBusy(true)
              void serverPost(`/workspaces/${workspaceId}/tasks/${approval.previous_task_id}/emails`, { decisions: [], continue: true })
                .then(() => serverPost<{ status?: string; label?: string }>(`/workspaces/${workspaceId}/loop-approvals/${approval.id}/approve`, {}))
                .then((result) => {
                  if (result.status === "pending") {
                    toast(result.label ?? "Recorded. Waiting on the other reviewers.")
                    onDone?.("Signed off")
                    return
                  }
                  toast("Approved")
                  onDone?.("Approved")
                })
                .catch((error: Error) => toast.error(error.message))
                .finally(() => setBusy(false))
            } : undefined}
          />
        </div>
      ) : null}
      {contactsReview ? (
        <div className="mt-3">
          <ContactReview
            contacts={people}
            busy={busy}
            mode={canDecide ? "review" : "handoff"}
            onDecide={canDecide ? (id, decision, note) => {
              setPeople((current) => current.map((contact) => contact.id === id ? { ...contact, decision, decision_note: decision === "rejected" ? note ?? null : null } : contact))
              if (locked("Saving a contact") || !approval.previous_task_id) return
              void serverPost(`/workspaces/${workspaceId}/tasks/${approval.previous_task_id}/contacts`, { decisions: [{ id, decision, note }] }).catch((error: Error) => toast.error(error.message))
            } : undefined}
            onContinue={canDecide ? () => {
              if (locked("Finishing the review") || !approval.previous_task_id) {
                onDone?.("Approved")
                return
              }
              setBusy(true)
              void serverPost(`/workspaces/${workspaceId}/tasks/${approval.previous_task_id}/contacts`, { decisions: [], continue: true })
                .then(() => serverPost<{ status?: string; label?: string }>(`/workspaces/${workspaceId}/loop-approvals/${approval.id}/approve`, {}))
                .then((result) => {
                  if (result.status === "pending") {
                    toast(result.label ?? "Recorded. Waiting on the other reviewers.")
                    onDone?.("Signed off")
                    return
                  }
                  toast("Approved")
                  onDone?.("Approved")
                })
                .catch((error: Error) => toast.error(error.message))
                .finally(() => setBusy(false))
            } : undefined}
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
      {imageReview ? null : contactsReview ? (
        <Button variant="outline" className="mt-3 w-full" disabled={busy} onClick={() => void act("respond")}>Request rework</Button>
      ) : (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button disabled={busy || (checklist && chosen === 0)} onClick={() => void act("approve")}>
            Approve
          </Button>
          {approval.can_request_rework === false ? null : <Button variant="outline" disabled={busy} onClick={() => void act("respond")}>
            {checklist && chosen === 0 ? "Send back with a note" : "Request rework"}
          </Button>}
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
