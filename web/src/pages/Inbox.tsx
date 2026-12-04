import { useQuery, useQueryClient } from "@tanstack/react-query"
import { FileImage, FileText, FileType } from "lucide-react"
import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { toast } from "sonner"
import { productName } from "../../../shared/brand"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/input"
import { EmptyState, ErrorText, LoadingBlock, PageHeader, StatusLabel } from "@/components/ui-bits"
import { AgentAvatar, AgentIdentity, approvalAgent } from "@/components/agent-avatar"
import { ChecklistThumbs, type ChecklistImage } from "@/components/checklist-images"
import { lineDiff } from "../../../shared/knowledge"
import { useAgents, useOpenApprovals, usePendingKnowledge, useServiceNotices, useTasks } from "@/lib/queries"
import { serverPost, serverSend } from "@/lib/api"
import { demoRunAttachments, demoRuns, demoTaskRequests } from "@/lib/demo-data"
import { supabase } from "@/lib/supabase"
import { approveTask, refreshWork, requestTaskChanges, usePreviewLock } from "@/lib/task-actions"
import { PRIORITY_LABEL, timeAgo, type Task } from "@/lib/types"
import { usePageTitle } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

export default function InboxPage() {
  usePageTitle(`Inbox — ${productName}`)
  const paths = usePaths()
  const { workspaceId } = useWorkspace()
  const qc = useQueryClient()
  const locked = usePreviewLock()
  const tasksQuery = useTasks()
  const approvals = useOpenApprovals()
  const pendingKnowledge = usePendingKnowledge()
  const notices = useServiceNotices()
  const agents = useAgents()
  const openTasks = (tasksQuery.data ?? []).filter((task) => !task.archived_at)
  const waiting = openTasks.filter((task) => task.status === "awaiting_human" || (task.status === "in_review" && task.requires_review))
  const stalled = openTasks.filter((task) => (task.abandoned_count ?? 0) >= 3 && !["done", "cancelled", "failed"].includes(task.status))
  const deliveries = waiting.filter((task) => task.system_kind === "loop_delivery")
  const items = waiting.filter((task) => task.system_kind !== "loop_delivery")
  const [selected, setSelected] = useState<string | null>(null)
  const [changesFor, setChangesFor] = useState<Task | null>(null)
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)
  const active = items.find((task) => task.id === selected) ?? items[0]

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const index = Math.max(0, items.findIndex((task) => task.id === active?.id))
      const key = event.key.toLowerCase()
      if (key === "j") setSelected(items[Math.min(items.length - 1, index + 1)]?.id ?? null)
      if (key === "k") setSelected(items[Math.max(0, index - 1)]?.id ?? null)
      if (key === "a" && active) void approve(active)
      if (key === "r" && active) {
        setChangesFor(active)
        setNote("")
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  })

  async function approveKnowledge(versionId: string) {
    if (locked("Approving a knowledge update")) return
    setBusy(true)
    try {
      await serverPost(`/workspaces/${workspaceId}/knowledge/versions/${versionId}/approve`)
      await qc.invalidateQueries({ queryKey: ["knowledge"] })
      await qc.invalidateQueries({ queryKey: ["knowledge-pending"] })
      toast("Knowledge updated")
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function approve(task: Task) {
    if (locked("Approving")) return
    setBusy(true)
    try {
      await approveTask(task.id, "Approved")
      await refreshWork(qc)
      toast("Approved")
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function dismissDelivery(task: Task) {
    if (locked("Dismissing")) return
    setBusy(true)
    try {
      await serverPost(`/workspaces/${workspaceId}/loop-deliveries/${task.id}/dismiss`)
      await refreshWork(qc)
      toast("Dismissed")
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function sendBack() {
    if (!changesFor) return
    if (locked("Sending changes")) return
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
      setChangesFor(null)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (tasksQuery.isLoading) return <LoadingBlock />
  if (tasksQuery.error) return <ErrorText message={tasksQuery.error.message} />

  return (
    <div>
      <PageHeader title="Inbox" description="Approvals and questions. On a keyboard, J and K move, A approves, R requests changes." />
      <TaskRequests />
      {deliveries.length > 0 ? (
        <section className="mb-6 space-y-3">
          <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Finished loops</h2>
          {deliveries.map((task) => {
            const agent = (agents.data ?? []).find((item) => item.id === (task.completed_by_agent_id ?? task.assignee_agent_id))
            return <LoopMail key={task.id} task={task} agentName={agent?.name ?? "Your assistant"} avatarUrl={agent?.avatar_url} busy={busy} onAccept={() => void approve(task)} onChanges={() => { setChangesFor(task); setNote("") }} onDismiss={() => void dismissDelivery(task)} />
          })}
        </section>
      ) : null}
      {(notices.data ?? []).length > 0 ? (
        <section className="mb-6 space-y-3">
          <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Check-ins</h2>
          {(notices.data ?? []).map((notice) => {
            const agent = (agents.data ?? []).find((item) => item.id === notice.agent_id)
            return (
              <article key={notice.id} className="rounded-lg border p-3">
                <h3 className="text-sm font-medium">{notice.headline}{agent ? ` · ${agent.name}` : ""}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{notice.body}</p>
                {agent ? (
                  <Link className="mt-2 inline-flex min-h-11 items-center text-sm underline" to={notice.kind === "load" ? paths.agentAnalytics(agent.id) : paths.checkIns(agent.id)}>
                    {notice.kind === "load" ? "See analytics" : "Set up check-ins"}
                  </Link>
                ) : null}
              </article>
            )
          })}
        </section>
      ) : null}
      {(pendingKnowledge.data ?? []).length > 0 ? (
        <section className="mb-6 space-y-3">
          <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Knowledge updates</h2>
          {(pendingKnowledge.data ?? []).map((version) => {
            const agent = (agents.data ?? []).find((item) => item.id === version.created_by_agent)
            const diff = lineDiff(version.previous, version.markdown).filter((line) => line.kind !== "same").slice(0, 8)
            return (
              <article key={version.id} className="rounded-lg border p-3">
                <h3 className="text-sm font-medium">{version.title} · version {version.version}</h3>
                <p className="mt-1 text-xs text-muted-foreground">{agent ? `${agent.name} proposed this.` : "An assistant proposed this."} It does not replace the current document until you approve it.</p>
                <pre className="mt-2 overflow-x-auto text-xs">
                  {diff.map((line, index) => (
                    <div key={index} className={line.kind === "add" ? "text-emerald-700" : "text-red-700"}>{line.kind === "add" ? "+ " : "− "}{line.text}</div>
                  ))}
                </pre>
                <div className="mt-3 flex gap-2">
                  <Button disabled={busy} onClick={() => void approveKnowledge(version.id)}>Approve</Button>
                  <Button variant="outline" asChild><Link to={paths.knowledgeDoc(version.document_id)}>Open document</Link></Button>
                </div>
              </article>
            )
          })}
        </section>
      ) : null}
      {stalled.length > 0 ? (
        <section className="mb-6 space-y-3">
          <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Claimed but not completed</h2>
          {stalled.map((task) => {
            const agent = (agents.data ?? []).find((item) => item.id === task.last_abandoned_by)
            return (
              <article key={task.id} className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
                <h3 className="text-sm font-medium">{task.title}</h3>
                <p className="mt-1 text-sm">This keeps stalling with {agent?.name ?? "an assistant"}. They claimed it and didn't finish {task.abandoned_count} times.</p>
                <Link className="mt-2 inline-flex min-h-11 items-center text-sm underline" to={paths.task(task.id)}>Open the task</Link>
              </article>
            )
          })}
        </section>
      ) : null}
      {(approvals.data ?? []).length > 0 ? (
        <section className="mb-6 space-y-3">
          <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Loop approvals</h2>
          {(approvals.data ?? []).map((approval) => {
            const agent = (agents.data ?? []).find((item) => item.id === approval.agent_id)
            return <ApprovalCard key={approval.id} approval={approval} agentName={agent?.name ?? null} avatarUrl={agent?.avatar_url} />
          })}
        </section>
      ) : null}
      {items.length === 0 && deliveries.length === 0 && (approvals.data ?? []).length === 0 && (pendingKnowledge.data ?? []).length === 0 ? (
        <EmptyState title="Nothing is waiting" body="When an assistant needs a decision, it lands here with approve and request-changes on the card." action={{ label: "Open the board", to: paths.board }} />
      ) : items.length > 0 ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
          <div className="space-y-2">
            {items.map((task) => (
              <article key={task.id} className={`rounded-lg border p-3 ${active?.id === task.id ? "border-foreground" : ""}`}>
                <button type="button" className="w-full text-left" onClick={() => setSelected(task.id)}>
                  <div className="text-sm font-medium">{task.title}</div>
                  <p className="mt-1 line-clamp-3 text-xs text-muted-foreground">{task.result_summary || task.brief}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <StatusLabel status={task.status} />
                    <span>{PRIORITY_LABEL[task.priority]}</span>
                    {approvalAgent(task, tasksQuery.data ?? [], agents.data) ? <AgentIdentity agent={approvalAgent(task, tasksQuery.data ?? [], agents.data)!} /> : null}
                    <span>{timeAgo(task.updated_at)}</span>
                  </div>
                </button>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <Button disabled={busy} onClick={() => void approve(task)}>
                    Approve
                  </Button>
                  <Button variant="outline" disabled={busy} onClick={() => { setChangesFor(task); setNote("") }}>
                    Request changes
                  </Button>
                </div>
              </article>
            ))}
          </div>
          <aside className="hidden rounded-lg border p-4 lg:block">
            {active ? (
              <>
                <h2 className="text-base font-semibold">{active.title}</h2>
                <p className="mt-3 text-sm whitespace-pre-wrap">{active.brief}</p>
                {active.result_summary ? <p className="mt-3 text-sm whitespace-pre-wrap text-muted-foreground">{active.result_summary}</p> : null}
                <Link className="mt-4 inline-flex min-h-11 items-center text-sm underline-offset-4 hover:underline" to={paths.task(active.id)}>
                  Open the full task
                </Link>
                {active.system_kind === "design_system_build" ? (
                  <Link className="mt-2 inline-flex min-h-11 items-center text-sm underline-offset-4 hover:underline" to={`${paths.knowledge}?build=${active.id}`}>
                    Open the draft preview
                  </Link>
                ) : null}
              </>
            ) : null}
          </aside>
        </div>
      ) : null}
      <ResponsiveDialog open={Boolean(changesFor)} onOpenChange={(open) => !open && setChangesFor(null)} title="Request changes" description="The task goes back to the assistant with your note.">
        <Textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="What should change?" />
        <Button className="mt-3 w-full" disabled={busy} onClick={() => void sendBack()}>
          Send back
        </Button>
      </ResponsiveDialog>
    </div>
  )
}

function TaskRequests() {
  const { workspaceId, demo } = useWorkspace()
  const qc = useQueryClient()
  const locked = usePreviewLock()
  const [noteFor, setNoteFor] = useState<string | null>(null)
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)
  const listed = useQuery({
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
  const data = listed.data
  if (!data) return null
  const empty = !data.incoming.length && !data.waiting.length && !data.results.length && !data.notices.length
  if (empty) return null

  async function decide(id: string, action: "approve" | "decline") {
    if (locked(action === "approve" ? "Approving" : "Declining")) return
    setBusy(true)
    try {
      await serverSend("POST", `/workspaces/${workspaceId}/task-requests/${id}/${action}`, { note })
      await qc.invalidateQueries({ queryKey: ["task-requests"] })
      await qc.invalidateQueries({ queryKey: ["tasks"] })
      setNoteFor(null)
      setNote("")
      toast(action === "approve" ? "Approved. It is on the shared queue." : "Declined")
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function seen(id: string, part: "result" | "notice") {
    if (locked("Marking that seen")) return
    await serverSend("POST", `/workspaces/${workspaceId}/task-requests/${id}/seen`, { part })
    await qc.invalidateQueries({ queryKey: ["task-requests"] })
  }

  return (
    <div className="mb-6 space-y-6">
      {data.incoming.length ? (
        <section className="space-y-3">
          <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Requests for your assistants</h2>
          {data.incoming.map((row) => (
            <article key={row.id} className="space-y-3 rounded-lg border p-3">
              <div>
                <h3 className="text-sm font-medium">{row.title}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{row.requester_name} asked {row.target_name}</p>
                <p className="mt-2 text-sm whitespace-pre-wrap">{row.brief}</p>
              </div>
              {noteFor === row.id ? (
                <Textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="Optional note" />
              ) : null}
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button className="w-full sm:w-auto" disabled={busy} onClick={() => void decide(row.id, "approve")}>Approve</Button>
                <Button className="w-full sm:w-auto" variant="outline" disabled={busy} onClick={() => noteFor === row.id ? void decide(row.id, "decline") : setNoteFor(row.id)}>
                  {noteFor === row.id ? "Decline with note" : "Decline"}
                </Button>
              </div>
            </article>
          ))}
        </section>
      ) : null}
      {data.waiting.length ? (
        <section className="space-y-3">
          <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Waiting on an owner</h2>
          {data.waiting.map((row) => (
            <article key={row.id} className="rounded-lg border p-3">
              <h3 className="text-sm font-medium">{row.title}</h3>
              <p className="mt-1 text-sm text-muted-foreground">Waiting on {row.owner_name}. {row.target_name} has not been asked yet.</p>
              <p className="mt-2 text-sm whitespace-pre-wrap">{row.brief}</p>
            </article>
          ))}
        </section>
      ) : null}
      {data.results.length ? (
        <section className="space-y-3">
          <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Result ready</h2>
          {data.results.map((row) => (
            <article key={row.id} className="space-y-2 rounded-lg border p-3">
              <h3 className="text-sm font-medium">{row.title}</h3>
              <p className="text-sm text-muted-foreground">{row.target_name} finished this.</p>
              {row.result ? <p className="text-sm whitespace-pre-wrap">{row.result}</p> : null}
              <Button className="w-full sm:w-auto" variant="outline" onClick={() => void seen(row.id, "result")}>Mark seen</Button>
            </article>
          ))}
        </section>
      ) : null}
      {data.notices.length ? (
        <section className="space-y-3">
          <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Request updates</h2>
          {data.notices.map((row) => (
            <article key={row.id} className="space-y-2 rounded-lg border p-3">
              <h3 className="text-sm font-medium">{row.title}</h3>
              <p className="text-sm text-muted-foreground">{row.detail}</p>
              <Button className="w-full sm:w-auto" variant="outline" onClick={() => void seen(row.id, "notice")}>Mark seen</Button>
            </article>
          ))}
        </section>
      ) : null}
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
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Button disabled={busy} onClick={onAccept}>{stopped ? "Accept" : "Approve"}</Button>
        <Button variant="outline" disabled={busy} onClick={onChanges}>Request changes</Button>
        <Button variant="ghost" className="col-span-2 sm:col-span-1" disabled={busy} onClick={onDismiss}>Dismiss</Button>
      </div>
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
}: {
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
  }
  agentName: string | null
  avatarUrl?: string | null
}) {
  const { workspaceId } = useWorkspace()
  const paths = usePaths()
  const qc = useQueryClient()
  const locked = usePreviewLock()
  const [response, setResponse] = useState("")
  const [busy, setBusy] = useState(false)
  const [picks, setPicks] = useState<ChecklistPick[]>(approval.checklist ?? [])
  const checklist = approval.expected_output === "checklist" || (approval.checklist?.length ?? 0) > 0
  const chosen = picks.filter((item) => item.selected).length

  async function act(kind: "approve" | "respond") {
    if (locked(kind === "approve" ? "Approving" : "Sending a response")) return
    if (kind === "respond" && !response.trim()) {
      toast.error("Write a response first")
      return
    }
    setBusy(true)
    try {
      if (kind === "approve") {
        await serverPost(`/workspaces/${workspaceId}/loop-approvals/${approval.id}/approve`, {
          items: picks.map((item) => ({ id: item.agent_item_id || item.id, selected: Boolean(item.selected), note: item.note, edited_title: item.edited_title, edited_body: item.edited_body })),
        })
      } else if (checklist) {
        await serverPost(`/workspaces/${workspaceId}/loop-approvals/${approval.id}/respond`, { response: response.trim() })
      } else await serverPost(`/workspaces/${workspaceId}/loop-reworks`, { loop_run_id: approval.loop_run_id, step_position: Math.max(0, (approval.step_position ?? 1) - 1), note: response.trim() })
      await qc.invalidateQueries({ queryKey: ["loop-approvals"] })
      await qc.invalidateQueries({ queryKey: ["tasks"] })
      toast(kind === "approve" ? "Approved" : "Sent back to the assistant who did this step")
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
      <Textarea className="mt-3" value={response} onChange={(event) => setResponse(event.target.value)} placeholder="Response, if you want the assistant to try again" />
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button disabled={busy || (checklist && chosen === 0)} onClick={() => void act("approve")}>
          Approve
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => void act("respond")}>
          {checklist && chosen === 0 ? "Send back with a note" : "Request rework"}
        </Button>
      </div>
    </article>
  )
}
