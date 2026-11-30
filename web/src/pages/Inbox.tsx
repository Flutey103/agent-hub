import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { toast } from "sonner"
import { productName } from "../../../shared/brand"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/input"
import { EmptyState, ErrorText, LoadingBlock, PageHeader, StatusLabel } from "@/components/ui-bits"
import { AgentAvatar, AgentIdentity, approvalAgent } from "@/components/agent-avatar"
import { lineDiff } from "../../../shared/knowledge"
import { useAgents, useOpenApprovals, usePendingKnowledge, useServiceNotices, useTasks } from "@/lib/queries"
import { serverPost } from "@/lib/api"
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
  const items = (tasksQuery.data ?? []).filter((task) => task.status === "awaiting_human")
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

  async function sendBack() {
    if (!changesFor) return
    if (locked("Sending changes")) return
    setBusy(true)
    try {
      await requestTaskChanges(workspaceId, changesFor.id, note)
      await refreshWork(qc)
      setChangesFor(null)
      toast("Sent back")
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
      {(approvals.data ?? []).length > 0 ? (
        <section className="mb-6 space-y-3">
          <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Loop approvals</h2>
          {(approvals.data ?? []).map((approval) => {
            const agent = (agents.data ?? []).find((item) => item.id === approval.agent_id)
            return <ApprovalCard key={approval.id} approval={approval} agentName={agent?.name ?? null} avatarUrl={agent?.avatar_url} />
          })}
        </section>
      ) : null}
      {items.length === 0 && (approvals.data ?? []).length === 0 && (pendingKnowledge.data ?? []).length === 0 ? (
        <EmptyState title="Nothing is waiting" body="When an assistant needs a decision, it lands here with approve and request-changes on the card." action={{ label: "Open the board", to: paths.board }} />
      ) : items.length > 0 ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
          <div className="space-y-2">
            {items.map((task) => (
              <article key={task.id} className={`rounded-lg border p-3 ${active?.id === task.id ? "border-foreground" : ""}`}>
                <button type="button" className="w-full text-left" onClick={() => setSelected(task.id)}>
                  <div className="text-sm font-medium">{task.title}</div>
                  <p className="mt-1 line-clamp-3 text-xs text-muted-foreground">{task.brief}</p>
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
                <Link className="mt-4 inline-flex min-h-11 items-center text-sm underline-offset-4 hover:underline" to={paths.task(active.id)}>
                  Open the full task
                </Link>
              </>
            ) : null}
          </aside>
        </div>
      ) : null}
      <ResponsiveDialog open={Boolean(changesFor)} onOpenChange={(open) => !open && setChangesFor(null)} title="Request changes" description="The task goes back to the queue with your note.">
        <Textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="What should change?" />
        <Button className="mt-3 w-full" disabled={busy} onClick={() => void sendBack()}>
          Send back
        </Button>
      </ResponsiveDialog>
    </div>
  )
}

function fileBadge(contentType?: string): string {
  if (contentType === "application/pdf") return "PDF"
  if (contentType === "text/markdown") return "MD"
  if (contentType === "text/csv") return "CSV"
  if (contentType === "application/json") return "JSON"
  return "TXT"
}

function ApprovalCard({
  approval,
  agentName,
  avatarUrl,
}: {
  approval: { id: string; summary: string; loop_id?: string; loop_run_id?: string; step_position?: number; loop_name?: string; files?: { id: string; name: string; content_type?: string }[]; agent_id: string | null }
  agentName: string | null
  avatarUrl?: string | null
}) {
  const { workspaceId } = useWorkspace()
  const paths = usePaths()
  const qc = useQueryClient()
  const locked = usePreviewLock()
  const [response, setResponse] = useState("")
  const [busy, setBusy] = useState(false)

  async function act(kind: "approve" | "respond") {
    if (locked(kind === "approve" ? "Approving" : "Sending a response")) return
    if (kind === "respond" && !response.trim()) {
      toast.error("Write a response first")
      return
    }
    setBusy(true)
    try {
      if (kind === "approve") await serverPost(`/workspaces/${workspaceId}/loop-approvals/${approval.id}/approve`)
      else await serverPost(`/workspaces/${workspaceId}/loop-reworks`, { loop_run_id: approval.loop_run_id, step_position: Math.max(0, (approval.step_position ?? 1) - 1), note: response.trim() })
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
        <Button disabled={busy} onClick={() => void act("approve")}>
          Approve
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => void act("respond")}>
          Request rework
        </Button>
      </div>
    </article>
  )
}
