import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Archive, ArchiveRestore, ArrowLeft } from "lucide-react"
import { useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { toast } from "sonner"
import { productName } from "../../../shared/brand"
import { STALE_LABEL, STALE_MARKER, queuedReleaseReason } from "../../../shared/rework"
import { dedupeBrief, withCurrentImageSelectBrief } from "../../../shared/loop-output"
import { AgentAvatar, AgentIdentity, findAgent } from "@/components/agent-avatar"
import { DeleteIconButton } from "@/components/delete-icon-button"
import { KnowledgeLinks } from "@/components/knowledge-links"
import { CollapsibleText } from "@/components/collapsible-text"
import { ImageSelectReview, type ReviewImageSelect } from "@/components/image-select-review"
import { ListVoteReview } from "@/components/list-vote-review"
import { listPick } from "../../../shared/list-select"
import { ChecklistResult, PickedItems } from "@/components/picked-items"
import { TaskChecklist } from "@/components/task-checklist"
import { TaskContacts } from "@/components/task-contacts"
import { TaskEmails } from "@/components/task-emails"
import { TaskDocuments } from "@/components/task-documents"
import { StepOutput } from "@/components/step-output"
import { MarkdownView } from "@/components/markdown-view"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/input"
import { ErrorText, LoadingBlock, StatusLabel } from "@/components/ui-bits"
import { demoImageSelectsFor, demoLoops, demoRuns, demoVoteViews } from "@/lib/demo-data"
import { useAgents, useArtifactsByIds, useHandoffNotes, useTask, useToolCalls } from "@/lib/queries"
import { supabase } from "@/lib/supabase"
import { serverSend } from "@/lib/api"
import { approveTask, cancelTask, refreshWork, requestTaskChanges, usePreviewLock } from "@/lib/task-actions"
import { PRIORITY_LABEL, timeAgo, type Artifact } from "@/lib/types"
import { usePageTitle } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

export default function TaskDetailPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const paths = usePaths()
  const { workspaceId, workspace, userId, demo } = useWorkspace()
  const qc = useQueryClient()
  const locked = usePreviewLock()
  const taskQuery = useTask(id)
  const agents = useAgents()
  const notes = useHandoffNotes(id)
  const calls = useToolCalls(id)
  const task = taskQuery.data
  usePageTitle(task ? `${task.title} — ${productName}` : `Task — ${productName}`)
  const ids = [...(task?.input_artifact_ids ?? []), ...(task?.output_artifact_ids ?? [])]
  const artifacts = useArtifactsByIds(ids)
  const [summary, setSummary] = useState("")
  const [changesOpen, setChangesOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (taskQuery.isLoading) return <LoadingBlock />
  if (taskQuery.error || !task) return <ErrorText message={taskQuery.error?.message ?? "Task not found"} />

  const roster = agents.data
  const assignee = findAgent(roster, task.assignee_agent_id)
  const claimed = findAgent(roster, task.claimed_by)
  const abandonedBy = findAgent(roster, task.last_abandoned_by ?? null)
  const named = (agentId: string | null) => findAgent(roster, agentId)
  const inputs = (artifacts.data ?? []).filter((artifact) => task.input_artifact_ids.includes(artifact.id))
  const outputs = (artifacts.data ?? []).filter((artifact) => task.output_artifact_ids.includes(artifact.id))
  const reviewing = task.is_human === true && task.review_mode === "approval" && (task.status === "awaiting_human" || task.status === "in_review")
  const sourceId = reviewing ? task.parent_task_id || task.id : task.id
  const pick = listPick(task.output_spec?.pick)
  const voting = pick === "vote" && (task.expected_output === "checklist" || task.expected_output === "contacts" || task.expected_output === "emails" || task.expected_output === "image_selects")
  const canAct = ["awaiting_human", "in_review", "queued", "claimed"].includes(task.status) && task.expected_output !== "image_selects" && !voting
  const canRework = (task.status === "done" || task.status === "failed") && task.can_request_rework === true
  const canDelete = workspace.role === "owner" || workspace.role === "admin" || Boolean(userId && task.created_by && task.created_by === userId)

  async function removeTask() {
    if (locked("Deleting a task")) return
    const snapshot = qc.getQueryData(["tasks", workspaceId, demo])
    qc.setQueryData(["tasks", workspaceId, demo], (current: { id: string }[] | undefined) => current?.filter((item) => item.id !== task!.id))
    setDeleteOpen(false)
    try {
      await serverSend("DELETE", `/workspaces/${workspaceId}/tasks/${task!.id}`)
      toast("Task deleted")
      navigate(paths.board)
    } catch (deleteError) {
      qc.setQueryData(["tasks", workspaceId, demo], snapshot)
      toast.error((deleteError as Error).message)
    }
  }

  async function approve() {
    if (locked("Approving")) return
    setBusy(true)
    setError(null)
    try {
      await approveTask(task!.id, summary || "Approved")
      await refreshWork(qc)
      toast("Marked done")
    } catch (approveError) {
      setError((approveError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function sendBack() {
    if (locked("Sending changes")) return
    setBusy(true)
    setError(null)
    try {
      if (reviewing && task!.loop_run_id != null && task!.stage_index != null) {
        await serverSend("POST", `/workspaces/${workspaceId}/loop-reworks`, { loop_run_id: task!.loop_run_id, step_position: task!.stage_index, note: summary })
      } else {
        await requestTaskChanges(workspaceId, task!.id, summary)
      }
      await refreshWork(qc)
      setChangesOpen(false)
      toast("Sent back")
    } catch (changeError) {
      setError((changeError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function archive(archived: boolean) {
    if (locked(archived ? "Archiving a task" : "Restoring a task")) return
    setBusy(true)
    try {
      await serverSend("POST", `/workspaces/${workspaceId}/tasks/${task!.id}/archive`, { archived })
      await qc.invalidateQueries({ queryKey: ["task", workspaceId, id] })
      await refreshWork(qc)
      toast(archived ? "Archived" : "Restored to the board")
    } catch (archiveError) {
      toast.error((archiveError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function cancel() {
    if (locked("Cancelling")) return
    setBusy(true)
    try {
      await cancelTask(workspaceId, task!.id)
      await refreshWork(qc)
      toast("Cancelled")
    } catch (cancelError) {
      setError((cancelError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const timeline = [
    ...(notes.data ?? []).map((note) => ({ at: note.created_at, kind: "note" as const, note })),
    ...inputs.map((artifact) => ({ at: artifact.created_at, kind: "input" as const, artifact })),
    ...outputs.map((artifact) => ({ at: artifact.created_at, kind: "output" as const, artifact })),
    ...(calls.data ?? []).map((call) => ({ at: call.created_at, kind: "call" as const, call })),
  ].sort((a, b) => a.at.localeCompare(b.at))

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
      <div className="min-w-0 space-y-4">
        <Link to={paths.board} className="inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground">
          <ArrowLeft className="size-4" /> Board
        </Link>
        <div>
          <div className="flex items-start justify-between gap-2">
            <h1 className="text-xl font-semibold tracking-tight">{task.title}</h1>
            <div className="flex shrink-0 items-center">
              {task.status === "done" || task.status === "cancelled" ? (
                <button
                  type="button"
                  className="inline-flex size-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
                  aria-label={task.archived_at ? "Restore task" : "Archive task"}
                  onClick={() => void archive(!task.archived_at)}
                >
                  {task.archived_at ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
                </button>
              ) : null}
              {canDelete ? <DeleteIconButton label="Delete task" onClick={() => setDeleteOpen(true)} /> : null}
            </div>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground">
            <StatusLabel status={task.status} />
            {task.status === "done" ? <span>Done by {named(task.completed_by_agent_id ?? null)?.name ?? "you"}</span> : null}
            {task.last_release_reason === STALE_MARKER ? <span className="rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-950 dark:bg-amber-950 dark:text-amber-100">{STALE_LABEL}</span> : null}
          </div>
          {queuedReleaseReason(task) ? (
            <p className="mt-3 max-w-prose break-words whitespace-pre-wrap rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
              <span className="font-medium">Released:</span> {queuedReleaseReason(task)}
            </p>
          ) : null}
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground">
            <span>{PRIORITY_LABEL[task.priority]}</span>
            {task.source_loop_run_id ? <SourceRunLink runId={task.source_loop_run_id} /> : null}
            <span className="inline-flex items-center gap-1.5">
              Assignee {assignee ? <AgentIdentity agent={assignee} /> : task.is_human ? "You" : (task.assignee_capability ?? "Anyone")}
            </span>
            {(task.abandoned_count ?? 0) > 0 ? (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-950 dark:bg-amber-950 dark:text-amber-100">
                Claimed but not completed · {task.abandoned_count}
                {abandonedBy ? ` · ${abandonedBy.name}` : ""}
                {task.last_abandoned_at ? ` · ${timeAgo(task.last_abandoned_at)}` : ""}
              </span>
            ) : null}
            {claimed ? (
              <span className="inline-flex items-center gap-1.5">
                Claimed by <AgentIdentity agent={claimed} />
              </span>
            ) : null}
            <span>Updated {timeAgo(task.updated_at)}</span>
          </div>
        </div>
        {reviewing && task.result_summary ? (
          <div className="rounded-lg border p-4">
            <CollapsibleText text={task.result_summary} className="text-sm" />
          </div>
        ) : null}
        {voting ? <section className="rounded-lg border p-4"><h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Vote</h2><div className="mt-3"><ListVoteReview taskId={sourceId} demoView={demo ? demoVoteViews[sourceId] ?? demoVoteViews[task.id] : undefined} /></div></section> : null}
        {!voting && task.expected_output === "image_selects" ? <ImageSelectTask taskId={sourceId} reviewing={reviewing} pick={pick} onApproved={() => void approve()} /> : null}
        {!voting && task.expected_output === "contacts" ? <TaskContacts taskId={sourceId} pick={pick} /> : null}
        {!voting && task.expected_output === "emails" ? <TaskEmails taskId={sourceId} pick={pick} /> : null}
        {!voting && task.expected_output === "checklist" ? <TaskChecklist taskId={sourceId} pick={pick} /> : null}
        {task.expected_output === "pdf" || task.expected_output === "docx" || task.expected_output === "csv" ? <TaskFiles taskId={sourceId} kind={task.expected_output} /> : null}
        <PickedItems task={task} />
        <ChecklistResult task={task} />
        <KnowledgeLinks entityType="task" entityId={task.id} inherit={["workspace", "board"]} title="Knowledge for this task" />
        <StepOutput task={task} />
        <TaskDocuments task={task} />
        <section className="rounded-lg border p-4">
          <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Brief</h2>
          <CollapsibleText text={dedupeBrief(withCurrentImageSelectBrief(task.brief, task.expected_output, Boolean(task.loop_run_id)))} className="mt-2 text-sm" />
          {task.acceptance_criteria ? (
            <>
              <h2 className="mt-4 text-xs font-medium tracking-wide text-muted-foreground uppercase">Acceptance</h2>
              <CollapsibleText text={task.acceptance_criteria} className="mt-2 text-sm" />
            </>
          ) : null}
        </section>
        <section className="space-y-3">
          <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Timeline</h2>
          {timeline.length === 0 ? <p className="text-sm text-muted-foreground">No handoffs, documents or tool calls yet.</p> : null}
          {timeline.map((item, index) => (
            <article key={`${item.kind}-${index}`} className="rounded-lg border p-3">
              <div className="text-xs text-muted-foreground">{timeAgo(item.at)}</div>
              {item.kind === "note" ? (
                <div className="mt-1 flex items-start gap-2 text-sm">
                  {named(item.note.agent_id) ? <AgentAvatar name={named(item.note.agent_id)!.name} avatarUrl={named(item.note.agent_id)?.avatar_url} seed={item.note.agent_id ?? undefined} className="mt-0.5" /> : null}
                  <div className="min-w-0">
                    <div className="font-medium">{named(item.note.agent_id)?.name ?? "You"} handed off</div>
                    <CollapsibleText text={item.note.summary} className="mt-1" />
                    {item.note.suggested_next ? <CollapsibleText text={`Next: ${item.note.suggested_next}`} className="mt-2 text-xs text-muted-foreground" /> : null}
                  </div>
                </div>
              ) : null}
              {item.kind === "input" || item.kind === "output" ? <ArtifactBody artifact={item.artifact} label={item.kind === "input" ? "Input" : "Output"} /> : null}
              {item.kind === "call" ? (
                <div className="mt-1 flex items-center gap-2 text-sm">
                  {named(item.call.agent_id) ? <AgentAvatar name={named(item.call.agent_id)!.name} avatarUrl={named(item.call.agent_id)?.avatar_url} seed={item.call.agent_id ?? undefined} /> : null}
                  <div className="min-w-0">
                    <span className="font-medium">{item.call.tool}</span>
                    <span className="text-muted-foreground"> · {named(item.call.agent_id)?.name ?? "Assistant"} · {item.call.ok ? "ok" : "failed"}</span>
                    {item.call.duration_ms != null ? <span className="text-muted-foreground"> · {item.call.duration_ms} ms</span> : null}
                  </div>
                </div>
              ) : null}
            </article>
          ))}
        </section>
      </div>
      {canRework ? (
        <aside className="h-fit rounded-lg border p-4 lg:sticky lg:top-6">
          <h2 className="text-sm font-medium">Request rework</h2>
          <p className="mt-1 text-xs text-muted-foreground">This sends the finished work back to the assistant. Later steps stay, marked needs re-review.</p>
          {error ? <p className="mt-2 text-sm text-destructive">{error}</p> : null}
          <Button className="mt-3 w-full" variant="outline" disabled={busy} onClick={() => setChangesOpen(true)}>Request rework</Button>
        </aside>
      ) : null}
      {voting && reviewing ? (
        <aside className="h-fit rounded-lg border p-4 lg:sticky lg:top-6">
          <h2 className="text-sm font-medium">Your decision</h2>
          <p className="mt-1 text-xs text-muted-foreground">Submit your ranking above. The loop moves only after every assigned reviewer has voted and any tie is settled.</p>
          <Button className="mt-3 w-full" variant="outline" disabled={busy} onClick={() => setChangesOpen(true)}>Request rework</Button>
        </aside>
      ) : null}
      {canAct ? (
        <aside className="h-fit rounded-lg border p-4 lg:sticky lg:top-6">
          <h2 className="text-sm font-medium">{reviewing ? "Your decision" : task.is_human ? "Your decision" : "Override"}</h2>
          <p className="mt-1 text-xs text-muted-foreground">{reviewing ? "Opening this task does not move the loop. Approve it, or send it back." : "A note is stored with the decision."}</p>
          <Textarea className="mt-3" value={summary} onChange={(event) => setSummary(event.target.value)} placeholder="Note for the record" />
          {error ? <p className="mt-2 text-sm text-destructive">{error}</p> : null}
          <div className="mt-3 grid gap-2">
            <Button disabled={busy} onClick={() => void approve()}>
              {reviewing || task.loop_run_id ? "Approve" : "Mark done"}
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => setChangesOpen(true)}>
              {reviewing ? "Request rework" : "Request changes"}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => void cancel()}>
              Cancel task
            </Button>
          </div>
        </aside>
      ) : null}
      <ResponsiveDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Delete this task?"
        description="Notes and the activity for this task are removed. Documents and facts stay. Follow-up tasks stay in the list on their own."
      >
        <Button variant="destructive" className="w-full" onClick={() => void removeTask()}>
          Delete task
        </Button>
      </ResponsiveDialog>
      <ResponsiveDialog open={changesOpen} onOpenChange={setChangesOpen} title={canRework ? "Request rework" : "Request changes"} description={canRework ? "Tell the assistant what to change. The finished step opens again." : "The task returns to the queue with your note."}>
        <Textarea value={summary} onChange={(event) => setSummary(event.target.value)} placeholder="What should change?" />
        <Button className="mt-3 w-full" disabled={busy} onClick={() => void sendBack()}>
          Send back
        </Button>
      </ResponsiveDialog>
    </div>
  )
}

function ImageSelectTask({ taskId, reviewing, pick, onApproved }: { taskId: string; reviewing: boolean; pick: "multi" | "single" | "vote"; onApproved: () => void }) {
  const { workspaceId, demo } = useWorkspace()
  const query = useQuery({
    queryKey: ["task-image-selects", workspaceId, taskId, demo],
    queryFn: async () => {
      if (demo) return demoImageSelectsFor(taskId)
      const body = await serverSend<{ items: ReviewImageSelect[] }>("GET", `/workspaces/${workspaceId}/tasks/${taskId}/image-selects`)
      return body.items
    },
  })
  const [busy, setBusy] = useState(false)
  return (
    <section className="rounded-lg border p-4">
      <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Image selects</h2>
      <div className="mt-3">
        <ImageSelectReview
          items={query.data ?? []}
          busy={busy}
          reviewing={reviewing}
          pick={pick}
          onRework={reviewing ? (comments) => {
            setBusy(true)
            void serverSend("POST", `/workspaces/${workspaceId}/tasks/${taskId}/image-selects`, { comments })
              .then(() => toast("Sent back to the assistant"))
              .catch((error: Error) => toast.error(error.message))
              .finally(() => setBusy(false))
          } : undefined}
          onApprove={reviewing ? (selected) => {
            setBusy(true)
            void serverSend("POST", `/workspaces/${workspaceId}/tasks/${taskId}/image-selects`, { action: "approve", selected })
              .then(() => onApproved())
              .catch((error: Error) => toast.error(error.message))
              .finally(() => setBusy(false))
          } : undefined}
        />
      </div>
    </section>
  )
}

function TaskFiles({ taskId, kind }: { taskId: string; kind: string }) {
  const { workspaceId, demo } = useWorkspace()
  const query = useQuery({
    queryKey: ["task-files", workspaceId, taskId, demo],
    queryFn: async () => {
      if (demo) return [] as { id: string; name: string; content_type: string; url?: string | null }[]
      const body = await serverSend<{ files: { id: string; name: string; content_type: string; url?: string | null }[] }>("GET", `/workspaces/${workspaceId}/tasks/${taskId}/files`)
      return body.files
    },
  })
  const label = kind === "pdf" ? "PDF" : kind === "docx" ? "Word document" : "CSV"
  const files = query.data ?? []
  return (
    <section className="rounded-lg border p-4">
      <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</h2>
      {files.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">The assistant has not attached the {label.toLowerCase()} yet.</p> : (
        <ul className="mt-2 space-y-2">
          {files.map((file) => (
            <li key={file.id}>{file.url ? <a className="text-sm underline" href={file.url}>{file.name}</a> : <span className="text-sm">{file.name}</span>}</li>
          ))}
        </ul>
      )}
    </section>
  )
}

function SourceRunLink({ runId }: { runId: string }) {
  const { demo, workspaceId } = useWorkspace()
  const paths = usePaths()
  const found = useQuery({
    queryKey: ["source-run", workspaceId, runId, demo],
    queryFn: async () => {
      if (demo) {
        const run = demoRuns.find((item) => item.id === runId)
        const loop = demoLoops.find((item) => item.id === run?.loop_id)
        return loop ? { id: loop.id, name: loop.name } : null
      }
      const run = await supabase.from("loop_runs").select("loop_id").eq("workspace_id", workspaceId).eq("id", runId).maybeSingle()
      if (run.error || !run.data) return null
      const loop = await supabase.from("loops").select("id, name").eq("workspace_id", workspaceId).eq("id", run.data.loop_id).maybeSingle()
      if (loop.error || !loop.data) return null
      return loop.data as { id: string; name: string }
    },
  })
  if (!found.data) return null
  return <Link className="underline" to={`${paths.loop(found.data.id)}?run=${runId}`}>Created from {found.data.name}</Link>
}

function ArtifactBody({ artifact, label }: { artifact: Artifact; label: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="mt-1">
      <button type="button" className="flex min-h-11 w-full items-center justify-between text-left text-sm" onClick={() => setOpen((value) => !value)}>
        <span>
          {label}: {artifact.title} <span className="text-muted-foreground">v{artifact.version}</span>
        </span>
        <span className="text-xs text-muted-foreground">{open ? "Hide" : "Show"}</span>
      </button>
      {open ? <MarkdownView content={artifact.content ?? ""} /> : null}
    </div>
  )
}
