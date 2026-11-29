import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Check, Plus } from "lucide-react"
import { useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { toast } from "sonner"
import { handedToAiTrend, summarizeBoardWeeks } from "../../../shared/board-metrics"
import { productName } from "../../../shared/brand"
import { AgentAvatar, AgentIdentity } from "@/components/agent-avatar"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { Button } from "@/components/ui/button"
import { Field, Input, Textarea } from "@/components/ui/input"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Select } from "@/components/ui/menu"
import { EmptyState, ErrorText, LoadingBlock, PageHeader } from "@/components/ui-bits"
import { serverSend } from "@/lib/api"
import { demoBoardFiles } from "@/lib/demo-data"
import { useAgents, useBoardEvents, useBoardTasks } from "@/lib/queries"
import { usePreviewLock } from "@/lib/task-actions"
import { timeAgo, type Agent, type BoardTask, type BoardTaskSource, type BoardTaskStatus } from "@/lib/types"
import { usePageTitle } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

const COLUMNS: { id: BoardTaskStatus; label: string }[] = [
  { id: "inbox", label: "Awaiting assignment" },
  { id: "assigned", label: "Assigned" },
  { id: "in_progress", label: "In progress" },
  { id: "done", label: "Done" },
  { id: "dismissed", label: "Dismissed" },
]

const SOURCE_LABEL: Record<BoardTaskSource, string> = {
  manual: "Added by you",
  email: "Email",
  slack: "Slack",
  teams: "Teams",
  other: "Other",
}

export default function BoardPage() {
  usePageTitle(`Board — ${productName}`)
  const { workspaceId, userId, demo, email } = useWorkspace()
  const qc = useQueryClient()
  const locked = usePreviewLock()
  const tasksQuery = useBoardTasks()
  const eventsQuery = useBoardEvents()
  const agents = useAgents()
  const [status, setStatus] = useState("all")
  const [creating, setCreating] = useState(false)
  const [selected, setSelected] = useState<BoardTask | null>(null)
  const tasks = tasksQuery.data ?? []
  const weeks = useMemo(() => summarizeBoardWeeks(eventsQuery.data ?? []), [eventsQuery.data])
  const visible = status === "all" ? COLUMNS : COLUMNS.filter((column) => column.id === status)
  const mine = (agents.data ?? []).filter((agent) => agent.is_active && agent.created_by === userId)

  async function refresh() {
    await Promise.all([qc.invalidateQueries({ queryKey: ["board"] }), qc.invalidateQueries({ queryKey: ["board-events"] })])
  }

  async function quickAssign(task: BoardTask, choice: "me" | "unassigned" | string) {
    if (!userId || locked("Assigning a task")) return
    const key = ["board", workspaceId, demo, userId] as const
    const snapshot = qc.getQueryData<BoardTask[]>(key)
    qc.setQueryData<BoardTask[]>(key, (current) => current?.map((item) => (item.id === task.id ? { ...item, ...assignmentPatch(choice, userId), updated_at: new Date().toISOString() } : item)))
    try {
      if (choice === "unassigned") await serverSend("POST", `/workspaces/${workspaceId}/board/${task.id}/unassign`)
      else if (choice === "me") await serverSend("POST", `/workspaces/${workspaceId}/board/${task.id}/assign`, { self: true })
      else await serverSend("POST", `/workspaces/${workspaceId}/board/${task.id}/assign`, { agent_id: choice })
      await refresh()
    } catch (error) {
      qc.setQueryData(key, snapshot)
      toast.error((error as Error).message)
    }
  }

  if (tasksQuery.isLoading) return <LoadingBlock />
  if (tasksQuery.error) return <ErrorText message={tasksQuery.error.message} />

  return (
    <div>
      <PageHeader
        title="Board"
        description="Personal tasks from email, Slack, and Teams. They stay in Awaiting assignment until you hand one to yourself or an assistant you connected."
        actions={
          <Button className="w-full sm:w-auto" onClick={() => setCreating(true)}>
            New task
          </Button>
        }
      />
      <section className="mb-4 grid grid-cols-2 gap-2 lg:grid-cols-4" aria-label="This week">
        <Metric label="Created" value={weeks.thisWeek.created} />
        <Metric label="Handed to AI" value={weeks.thisWeek.assigned} hint={handedToAiTrend(weeks.thisWeek.assigned, weeks.lastWeek.assigned)} />
        <Metric label="Done by AI" value={weeks.thisWeek.agentCompleted} />
        <Metric label="Done by you" value={weeks.thisWeek.humanCompleted} />
      </section>
      {eventsQuery.error ? <ErrorText message={eventsQuery.error.message} /> : null}
      <div className="mb-4">
        <Select
          value={status}
          onValueChange={setStatus}
          options={[{ value: "all", label: "All columns" }, ...COLUMNS.map((column) => ({ value: column.id, label: column.label }))]}
        />
      </div>
      {tasks.length === 0 ? (
        <EmptyState title="Nothing on your board" body="Add a task yourself, or connect an assistant that scans your email, Slack, or Teams. Scanned tasks land in Awaiting assignment." action={{ label: "New task", onClick: () => setCreating(true) }} />
      ) : (
        <div className={visible.length > 1 ? "grid gap-4 md:grid-cols-2 xl:grid-cols-3" : "grid gap-4"}>
          {visible.map((column) => {
            const cards = tasks.filter((task) => task.status === column.id)
            return (
              <section key={column.id} className="min-w-0">
                <h2 className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  {column.label} · {cards.length}
                </h2>
                {cards.length === 0 ? (
                  <p className="rounded-lg border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">Nothing here</p>
                ) : (
                  <div className="space-y-2">
                    {cards.map((task) => (
                      <BoardCard
                        key={task.id}
                        task={task}
                        agents={mine}
                        roster={agents.data ?? []}
                        email={email}
                        userId={userId}
                        onOpen={() => setSelected(task)}
                        onAssign={(choice) => void quickAssign(task, choice)}
                      />
                    ))}
                  </div>
                )}
              </section>
            )
          })}
        </div>
      )}
      <CreateDialog
        open={creating}
        onOpenChange={setCreating}
        onCreate={async (input) => {
          if (locked("Adding a task")) return
          await serverSend("POST", `/workspaces/${workspaceId}/board`, input)
          toast("Task added")
          await refresh()
        }}
      />
      <TaskDialog
        key={selected?.id ?? "closed"}
        task={selected}
        agents={mine}
        roster={agents.data ?? []}
        onOpenChange={(open) => !open && setSelected(null)}
        onSave={async (task, input) => {
          if (locked("Saving")) return
          await serverSend("POST", `/workspaces/${workspaceId}/board/${task.id}`, {
            title: input.title,
            details: input.details,
            due_at: input.dueAt,
          })
          if (input.agentId === "unassigned" && (task.status === "assigned" || task.status === "in_progress")) {
            await serverSend("POST", `/workspaces/${workspaceId}/board/${task.id}/unassign`)
          } else if (input.agentId === "me" && !(task.assignee_user_id && !task.assignee_agent_id && task.status === "assigned")) {
            await serverSend("POST", `/workspaces/${workspaceId}/board/${task.id}/assign`, { self: true })
          } else if (input.agentId !== "unassigned" && input.agentId !== "me" && input.agentId !== task.assignee_agent_id) {
            await serverSend("POST", `/workspaces/${workspaceId}/board/${task.id}/assign`, { agent_id: input.agentId })
          }
          toast("Task saved")
          await refresh()
          setSelected(null)
        }}
        onComplete={async (task, note) => {
          if (locked("Completing a task")) return
          await serverSend("POST", `/workspaces/${workspaceId}/board/${task.id}/complete`, { result_note: note })
          toast("Marked done")
          await refresh()
          setSelected(null)
        }}
        onDismiss={async (task) => {
          if (locked("Dismissing a task")) return
          await serverSend("POST", `/workspaces/${workspaceId}/board/${task.id}/dismiss`)
          toast("Task dismissed")
          await refresh()
          setSelected(null)
        }}
        onDelete={async (task) => {
          if (locked("Deleting a task")) return
          await serverSend("DELETE", `/workspaces/${workspaceId}/board/${task.id}`)
          toast("Task deleted")
          await refresh()
          setSelected(null)
        }}
      />
    </div>
  )
}

function Metric({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div className="min-w-0 rounded-lg border px-3 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      {hint ? <div className="mt-1 text-xs text-muted-foreground">{hint}</div> : null}
    </div>
  )
}

function assignmentPatch(choice: "me" | "unassigned" | string, userId: string): Partial<BoardTask> {
  if (choice === "unassigned") return { status: "inbox", assignee_agent_id: null, assignee_user_id: null, claimed_by: null, lease_expires_at: null }
  if (choice === "me") return { status: "assigned", assignee_agent_id: null, assignee_user_id: userId, claimed_by: null, lease_expires_at: null }
  return { status: "assigned", assignee_agent_id: choice, assignee_user_id: null, claimed_by: null, lease_expires_at: null }
}

function personName(email: string | null): string {
  const local = email?.split("@")[0]?.replace(/[._-]+/g, " ").trim()
  return local || "Me"
}

function BoardCard({
  task,
  agents,
  roster,
  email,
  userId,
  onOpen,
  onAssign,
}: {
  task: BoardTask
  agents: Agent[]
  roster: Agent[]
  email: string | null
  userId: string | null
  onOpen: () => void
  onAssign: (choice: "me" | "unassigned" | string) => void
}) {
  const assignee = roster.find((agent) => agent.id === (task.claimed_by ?? task.assignee_agent_id))
  const mine = Boolean(task.assignee_user_id) && !assignee
  const overdue = task.due_at && task.status !== "done" && task.status !== "dismissed" && new Date(task.due_at).getTime() < Date.now()
  const open = task.status === "inbox" || task.status === "assigned" || task.status === "in_progress"
  return (
    <article className="relative min-w-0 rounded-lg border">
      {open && userId ? <QuickAssign task={task} agents={agents} roster={roster} email={email} userId={userId} onAssign={onAssign} /> : null}
      <button type="button" onClick={onOpen} className="block w-full min-w-0 p-3 pr-12 text-left hover:bg-accent">
        <div className="text-sm font-medium">{task.title}</div>
        {task.details ? <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{task.details}</p> : null}
        {task.result_note && (task.status === "done" || task.status === "inbox") ? <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{task.result_note}</p> : null}
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span>{SOURCE_LABEL[task.source]}</span>
          {task.due_at ? <span className={overdue ? "text-amber-700 dark:text-amber-300" : undefined}>Due {formatDue(task.due_at)}</span> : null}
          {assignee ? <AgentIdentity agent={assignee} /> : null}
          {mine ? (
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <AgentAvatar name={personName(email)} seed={userId ?? email ?? "me"} size="sm" />
              Me
            </span>
          ) : null}
          {task.completed_by === "human" ? <span>Done by you</span> : null}
          {task.completed_by === "agent" && !assignee ? <span>Done by an assistant</span> : null}
          <span>{timeAgo(task.updated_at)}</span>
        </div>
      </button>
    </article>
  )
}

function QuickAssign({
  task,
  agents,
  roster,
  email,
  userId,
  onAssign,
}: {
  task: BoardTask
  agents: Agent[]
  roster: Agent[]
  email: string | null
  userId: string
  onAssign: (choice: "me" | "unassigned" | string) => void
}) {
  const assignee = roster.find((agent) => agent.id === (task.claimed_by ?? task.assignee_agent_id))
  const mine = Boolean(task.assignee_user_id) && !assignee
  const held = task.status === "assigned" || task.status === "in_progress"
  return (
    <div className="absolute top-0 right-0 z-10">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="inline-flex size-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent" aria-label={`Assign ${task.title}`}>
            {assignee ? <AgentAvatar name={assignee.name} avatarUrl={assignee.avatar_url} seed={assignee.id} size="sm" /> : mine ? <AgentAvatar name={personName(email)} seed={userId} size="sm" /> : <Plus className="size-4" />}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuItem className="gap-2" onSelect={() => onAssign("me")}>
            <AgentAvatar name={personName(email)} seed={userId} size="sm" />
            <span className="min-w-0 flex-1 truncate">Me</span>
            {mine ? <Check className="size-4" /> : null}
          </DropdownMenuItem>
          {agents.map((agent) => (
            <DropdownMenuItem key={agent.id} className="gap-2" onSelect={() => onAssign(agent.id)}>
              <AgentAvatar name={agent.name} avatarUrl={agent.avatar_url} seed={agent.id} size="sm" />
              <span className="min-w-0 flex-1 truncate">{agent.name}</span>
              {assignee?.id === agent.id ? <Check className="size-4" /> : null}
            </DropdownMenuItem>
          ))}
          {agents.length === 0 ? <p className="px-3 py-2 text-xs text-muted-foreground">Connect an assistant to hand work over.</p> : null}
          {held ? <DropdownMenuItem onSelect={() => onAssign("unassigned")}>Unassign</DropdownMenuItem> : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function CreateDialog({
  open,
  onOpenChange,
  onCreate,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreate: (input: { title: string; details: string; due_at: string | null }) => Promise<void>
}) {
  const [title, setTitle] = useState("")
  const [details, setDetails] = useState("")
  const [due, setDue] = useState("")
  const [busy, setBusy] = useState(false)

  async function submit() {
    const trimmed = title.trim()
    if (!trimmed) {
      toast.error("Add a title")
      return
    }
    setBusy(true)
    try {
      await onCreate({ title: trimmed, details: details.trim(), due_at: due ? `${due}T12:00:00.000Z` : null })
      setTitle("")
      setDetails("")
      setDue("")
      onOpenChange(false)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange} title="New task" description="This stays on your board. Other people in the workspace cannot see it.">
      <div className="space-y-3">
        <Field label="Title">
          <Input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} placeholder="Pay the gas bill" />
        </Field>
        <Field label="Details">
          <Textarea value={details} onChange={(event) => setDetails(event.target.value)} maxLength={8000} placeholder="What needs to happen" />
        </Field>
        <Field label="Due date">
          <Input type="date" value={due} onChange={(event) => setDue(event.target.value)} />
        </Field>
        <Button className="w-full" disabled={busy} onClick={() => void submit()}>
          Add task
        </Button>
      </div>
    </ResponsiveDialog>
  )
}

function TaskDialog({
  task,
  agents,
  roster,
  onOpenChange,
  onSave,
  onComplete,
  onDismiss,
  onDelete,
}: {
  task: BoardTask | null
  agents: Agent[]
  roster: Agent[]
  onOpenChange: (open: boolean) => void
  onSave: (task: BoardTask, input: { title: string; details: string; dueAt: string | null; agentId: string }) => Promise<void>
  onComplete: (task: BoardTask, note: string) => Promise<void>
  onDismiss: (task: BoardTask) => Promise<void>
  onDelete: (task: BoardTask) => Promise<void>
}) {
  const paths = usePaths()
  const { workspaceId, demo } = useWorkspace()
  const attached = useQuery({
    queryKey: ["board-task-files", workspaceId, task?.id, demo],
    enabled: Boolean(task) && !demo,
    queryFn: () => serverSend<{ files: { id: string; name: string; content_type: string }[] }>("GET", `/workspaces/${workspaceId}/board-tasks/${task?.id}/files`),
  })
  const files = demo ? demoBoardFiles.filter((file) => file.board_task_id === task?.id) : (attached.data?.files ?? [])
  const [title, setTitle] = useState(task?.title ?? "")
  const [details, setDetails] = useState(task?.details ?? "")
  const [due, setDue] = useState(dateInputValue(task?.due_at ?? null))
  const [agentId, setAgentId] = useState(task?.assignee_user_id && !task.assignee_agent_id ? "me" : (task?.assignee_agent_id ?? "unassigned"))
  const [note, setNote] = useState(task?.result_note ?? "")
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const closed = task === null || task.status === "done" || task.status === "dismissed"
  const options = [
    { value: "unassigned", label: "Unassigned" },
    { value: "me", label: "Me" },
    ...agents.map((agent) => ({ value: agent.id, label: agent.name })),
  ]
  if (task?.assignee_agent_id && !options.some((option) => option.value === task.assignee_agent_id)) {
    const current = roster.find((agent) => agent.id === task.assignee_agent_id)
    options.push({ value: task.assignee_agent_id, label: current ? `${current.name} (inactive)` : "Assistant" })
  }

  async function run(action: () => Promise<void>) {
    if (!task) return
    setBusy(true)
    try {
      await action()
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <ResponsiveDialog
      open={Boolean(task)}
      onOpenChange={onOpenChange}
      title={task?.title ?? "Task"}
      description="Only you can see this task."
    >
      {task && confirming ? (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">This removes the task from your board. The weekly counts keep the work that already happened.</p>
          <Button variant="destructive" className="w-full" disabled={busy} onClick={() => void run(() => onDelete(task))}>
            Delete task
          </Button>
          <Button variant="outline" className="w-full" disabled={busy} onClick={() => setConfirming(false)}>
            Keep it
          </Button>
        </div>
      ) : task ? (
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">
            {SOURCE_LABEL[task.source]}
            {task.source_ref ? (
              <>
                {" · "}
                {isLink(task.source_ref) ? (
                  <a className="underline" href={task.source_ref} target="_blank" rel="noreferrer">
                    Source
                  </a>
                ) : (
                  task.source_ref
                )}
              </>
            ) : null}
          </p>
          {files.length ? (
            <div className="flex flex-wrap gap-2">
              {files.map((file) => (
                <Link key={file.id} to={paths.file(file.id)} className="inline-flex min-h-11 items-center rounded-md border px-3 text-sm">
                  {file.name}
                </Link>
              ))}
            </div>
          ) : null}
          <Field label="Title">
            <Input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} />
          </Field>
          <Field label="Details">
            <Textarea value={details} onChange={(event) => setDetails(event.target.value)} maxLength={8000} />
          </Field>
          <Field label="Due date">
            <Input type="date" value={due} onChange={(event) => setDue(event.target.value)} />
          </Field>
          <Field label="Assistant" hint={agents.length === 0 ? "Connect an assistant before you can hand this over." : "They will see it the next time they check in."}>
            <Select value={agentId} onValueChange={setAgentId} options={options} disabled={closed} />
          </Field>
          <Field label="Result note">
            <Textarea value={note} onChange={(event) => setNote(event.target.value)} maxLength={8000} placeholder="What happened" />
          </Field>
          <Button
            className="w-full"
            disabled={busy || !title.trim()}
            onClick={() =>
              void run(() =>
                onSave(task, {
                  title: title.trim(),
                  details: details.trim(),
                  dueAt: due ? `${due}T12:00:00.000Z` : null,
                  agentId,
                }),
              )
            }
          >
            Save
          </Button>
          {task.status !== "done" && task.status !== "dismissed" ? (
            <Button variant="secondary" className="w-full" disabled={busy} onClick={() => void run(() => onComplete(task, note))}>
              Mark done
            </Button>
          ) : null}
          {task.status !== "dismissed" ? (
            <Button variant="outline" className="w-full" disabled={busy} onClick={() => void run(() => onDismiss(task))}>
              Dismiss
            </Button>
          ) : null}
          <Button variant="ghost" className="w-full text-destructive" disabled={busy} onClick={() => setConfirming(true)}>
            Delete
          </Button>
        </div>
      ) : null}
    </ResponsiveDialog>
  )
}

function formatDue(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

function dateInputValue(iso: string | null): string {
  if (!iso) return ""
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${date.getFullYear()}-${month}-${day}`
}

function isLink(value: string): boolean {
  return value.startsWith("https://") || value.startsWith("http://")
}
