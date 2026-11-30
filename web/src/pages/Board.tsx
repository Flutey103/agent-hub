import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Check, Plus } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { Link, useNavigate, useSearchParams } from "react-router-dom"
import { toast } from "sonner"
import { BOARD_COLUMNS, EMPTY_FILTERS, boardTaskIsOpen, columnForBoard, columnForHub, countFor, hubKind, matchesFilters, type BoardColumnId, type BoardFilters, type WorkCard } from "../../../shared/board-columns"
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
import { useAgents, useBoardEvents, useBoardTasks, useLoopRuns, useLoopSteps, useLoops, useOpenApprovals, useSystemTasks, useTasks } from "@/lib/queries"
import { usePreviewLock } from "@/lib/task-actions"
import { PRIORITY_LABEL, type Agent, type BoardTask, type BoardTaskSource, type Task } from "@/lib/types"
import { cn, usePageTitle } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

const FILTER_KEY = "agent-hub.board-filters"
const KIND_OPTIONS = [
  { value: "any", label: "Any kind" },
  { value: "board", label: "Board" },
  { value: "task", label: "Shared task" },
  { value: "loop", label: "Loop step" },
  { value: "approval", label: "Approval" },
  { value: "system", label: "System" },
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
  const paths = usePaths()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const locked = usePreviewLock()
  const tasksQuery = useBoardTasks()
  const hubQuery = useTasks()
  const systemQuery = useSystemTasks()
  const approvals = useOpenApprovals()
  const loops = useLoops()
  const runs = useLoopRuns()
  const steps = useLoopSteps()
  const eventsQuery = useBoardEvents()
  const agents = useAgents()
  const [params, setParams] = useSearchParams()
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [mobileColumn, setMobileColumn] = useState<BoardColumnId>("todo")
  const [creating, setCreating] = useState(false)
  const [selected, setSelected] = useState<BoardTask | null>(null)
  const tasks = tasksQuery.data ?? []
  const weeks = useMemo(() => summarizeBoardWeeks(eventsQuery.data ?? []), [eventsQuery.data])
  const filters = useMemo(() => filtersFromParams(params), [params])
  const mine = (agents.data ?? []).filter((agent) => agent.is_active && agent.created_by === userId)
  const cards = useMemo(
    () => buildCards({
      board: tasks,
      hub: hubQuery.data ?? [],
      systems: systemQuery.data ?? [],
      approvals: approvals.data ?? [],
      loops: loops.data ?? [],
      runs: runs.data ?? [],
      steps: steps.data ?? [],
    }),
    [tasks, hubQuery.data, systemQuery.data, approvals.data, loops.data, runs.data, steps.data],
  )
  const visibleCards = cards.filter((card) => matchesFilters(card, filters))
  const columns = filters.status === "any" ? BOARD_COLUMNS : BOARD_COLUMNS.filter((column) => column.id === filters.status)

  const restored = useRef(false)
  useEffect(() => {
    if (restored.current) {
      localStorage.setItem(FILTER_KEY, JSON.stringify(filters))
      return
    }
    restored.current = true
    if ([...params.keys()].some((key) => key in EMPTY_FILTERS)) return
    const saved = localStorage.getItem(FILTER_KEY)
    if (!saved) return
    try {
      const parsed = { ...EMPTY_FILTERS, ...JSON.parse(saved) } as BoardFilters
      const next = paramsFromFilters(parsed)
      if ([...next.keys()].length) setParams(next, { replace: true })
    } catch {
      localStorage.removeItem(FILTER_KEY)
    }
  }, [filters, params, setParams])

  function setFilters(next: BoardFilters) {
    setParams(paramsFromFilters(next), { replace: true })
  }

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

  if (tasksQuery.isLoading || hubQuery.isLoading) return <LoadingBlock />
  if (tasksQuery.error) return <ErrorText message={tasksQuery.error.message} />

  return (
    <div>
      <PageHeader
        title="Board"
        description="Everything in one place. Work waiting on you, work queued for an assistant, and loop steps move themselves as their state changes."
        actions={
          <div className="grid w-full gap-2 sm:flex sm:w-auto">
            <Button className="w-full sm:w-auto" onClick={() => setCreating(true)}>New task</Button>
            <Button variant="outline" className="w-full sm:w-auto" asChild>
              <Link to={paths.newTask}>Shared task</Link>
            </Button>
          </div>
        }
      />
      <section className="mb-4 grid grid-cols-2 gap-2 lg:grid-cols-4" aria-label="This week">
        <Metric label="Created" value={weeks.thisWeek.created} />
        <Metric label="Handed to AI" value={weeks.thisWeek.assigned} hint={handedToAiTrend(weeks.thisWeek.assigned, weeks.lastWeek.assigned)} />
        <Metric label="Done by AI" value={weeks.thisWeek.agentCompleted} />
        <Metric label="Done by you" value={weeks.thisWeek.humanCompleted} />
      </section>
      {eventsQuery.error ? <ErrorText message={eventsQuery.error.message} /> : null}
      <FilterBar
        filters={filters}
        cards={cards}
        agents={agents.data ?? []}
        loops={loops.data ?? []}
        open={filtersOpen}
        onOpenChange={setFiltersOpen}
        onChange={setFilters}
      />
      <div className="mb-3 flex gap-2 overflow-x-auto md:hidden">
        {(filters.status === "any" ? BOARD_COLUMNS : columns).map((column) => (
          <button
            key={column.id}
            type="button"
            className={cn("min-h-11 shrink-0 rounded-full border px-3 text-sm", mobileColumn === column.id && "border-foreground bg-accent")}
            onClick={() => setMobileColumn(column.id)}
          >
            {column.label} · {visibleCards.filter((card) => card.column === column.id).length}
          </button>
        ))}
      </div>
      {visibleCards.length === 0 ? (
        <EmptyState title="Nothing matches" body="Add a personal task, or clear a filter. Loop steps and reviews appear here on their own as they move." action={{ label: "New task", onClick: () => setCreating(true) }} />
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-2">
          {columns.map((column) => {
            const columnCards = visibleCards.filter((card) => card.column === column.id)
            const hiddenOnMobile = filters.status === "any" && mobileColumn !== column.id
            return (
              <section key={column.id} className={cn("w-[min(100%,18rem)] shrink-0", hiddenOnMobile && "max-md:hidden")}>
                <h2 className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  {column.label} · {columnCards.length}
                </h2>
                {columnCards.length === 0 ? (
                  <p className="rounded-lg border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">Nothing here</p>
                ) : (
                  <div className="max-h-[70vh] space-y-2 overflow-y-auto">
                    {columnCards.map((card) => {
                      const task = tasks.find((item) => item.id === card.id)
                      return (
                        <WorkCardView
                          key={card.id}
                          card={card}
                          task={task}
                          agents={mine}
                          roster={agents.data ?? []}
                          email={email}
                          userId={userId}
                          onOpen={() => {
                            if (task && card.kind === "board") setSelected(task)
                            else if (card.kind === "approval") navigate(paths.inbox)
                            else navigate(paths.task(card.id))
                          }}
                          onAssign={(choice) => task && void quickAssign(task, choice)}
                        />
                      )
                    })}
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

function WorkCardView({
  card,
  task,
  agents,
  roster,
  email,
  userId,
  onOpen,
  onAssign,
}: {
  card: WorkCard
  task?: BoardTask
  agents: Agent[]
  roster: Agent[]
  email: string | null
  userId: string | null
  onOpen: () => void
  onAssign: (choice: "me" | "unassigned" | string) => void
}) {
  const assignee = roster.find((agent) => agent.id === card.assignee)
  const overdue = card.dueAt && card.column !== "done" && card.column !== "dismissed" && new Date(card.dueAt).getTime() < Date.now()
  return (
    <article className="relative min-w-0 rounded-lg border">
      {card.movable && task && userId ? <QuickAssign task={task} agents={agents} roster={roster} email={email} userId={userId} onAssign={onAssign} /> : null}
      <button type="button" onClick={onOpen} className={cn("block w-full min-w-0 p-3 text-left hover:bg-accent", card.movable && "pr-12")}>
        <div className="text-sm font-medium">{card.title}</div>
        {card.detail ? <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{card.detail}</p> : null}
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span className="rounded-full border px-2 py-0.5">{card.sourceLabel}</span>
          {card.statusLabel === "Failed" ? <span className="rounded-full bg-red-100 px-2 py-0.5 text-red-800">Failed</span> : null}
          {card.dueAt ? <span className={overdue ? "text-amber-700 dark:text-amber-300" : undefined}>Due {formatDue(card.dueAt)}</span> : null}
          {assignee ? <AgentIdentity agent={assignee} /> : null}
          {card.assignee === "me" ? (
            <span className="inline-flex items-center gap-1">
              <AgentAvatar name={personName(email)} seed={userId ?? "me"} size="sm" />
              Me
            </span>
          ) : null}
        </div>
      </button>
    </article>
  )
}

function FilterBar({
  filters,
  cards,
  agents,
  loops,
  open,
  onOpenChange,
  onChange,
}: {
  filters: BoardFilters
  cards: WorkCard[]
  agents: Agent[]
  loops: { id: string; name: string }[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onChange: (filters: BoardFilters) => void
}) {
  const assigneeOptions = [
    { value: "any", label: `Anyone (${countFor(cards, filters, "assignee", "any")})` },
    { value: "me", label: `Me (${countFor(cards, filters, "assignee", "me")})` },
    { value: "unassigned", label: `Unassigned (${countFor(cards, filters, "assignee", "unassigned")})` },
    ...agents.map((agent) => ({ value: agent.id, label: `${agent.name} (${countFor(cards, filters, "assignee", agent.id)})` })),
  ]
  const fields = (
    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
      <Input value={filters.q} onChange={(event) => onChange({ ...filters, q: event.target.value })} placeholder="Search" aria-label="Search the board" />
      <Select value={filters.assignee} onValueChange={(assignee) => onChange({ ...filters, assignee })} options={assigneeOptions} />
      <Select value={filters.kind} onValueChange={(kind) => onChange({ ...filters, kind })} options={KIND_OPTIONS.map((option) => ({ ...option, label: `${option.label} (${countFor(cards, filters, "kind", option.value)})` }))} />
      <Select value={filters.loop} onValueChange={(loop) => onChange({ ...filters, loop })} options={[{ value: "any", label: `Any loop (${countFor(cards, filters, "loop", "any")})` }, ...loops.map((loop) => ({ value: loop.id, label: `${loop.name} (${countFor(cards, filters, "loop", loop.id)})` }))]} />
      <Select value={filters.status} onValueChange={(status) => onChange({ ...filters, status })} options={[{ value: "any", label: `Any column (${cards.length})` }, ...BOARD_COLUMNS.map((column) => ({ value: column.id, label: `${column.label} (${countFor(cards, filters, "status", column.id)})` }))]} />
      <Select value={filters.priority} onValueChange={(priority) => onChange({ ...filters, priority })} options={[{ value: "any", label: "Any priority" }, ...Object.entries(PRIORITY_LABEL).map(([value, label]) => ({ value, label: `${label} (${countFor(cards, filters, "priority", value)})` }))]} />
      <Select value={filters.due} onValueChange={(due) => onChange({ ...filters, due })} options={[{ value: "any", label: "Any due date" }, { value: "overdue", label: `Overdue (${countFor(cards, filters, "due", "overdue")})` }, { value: "week", label: `Due this week (${countFor(cards, filters, "due", "week")})` }, { value: "none", label: `No due date (${countFor(cards, filters, "due", "none")})` }]} />
    </div>
  )
  const active = (Object.keys(EMPTY_FILTERS) as (keyof BoardFilters)[]).filter((key) => filters[key] !== EMPTY_FILTERS[key])
  return (
    <div className="mb-4 space-y-2">
      <div className="hidden md:block">{fields}</div>
      <div className="flex flex-wrap gap-2 md:hidden">
        <Button variant="outline" onClick={() => onOpenChange(true)}>Filters{active.length ? ` (${active.length})` : ""}</Button>
        {active.map((key) => (
          <button key={key} type="button" className="min-h-11 rounded-full border px-3 text-sm" onClick={() => onChange({ ...filters, [key]: EMPTY_FILTERS[key] })}>
            Clear {key}
          </button>
        ))}
      </div>
      <ResponsiveDialog open={open} onOpenChange={onOpenChange} title="Filters" description="These stay in the link, so you can share this view.">
        {fields}
        <Button className="mt-3 w-full" variant="outline" onClick={() => onChange(EMPTY_FILTERS)}>Clear filters</Button>
      </ResponsiveDialog>
    </div>
  )
}

function filtersFromParams(params: URLSearchParams): BoardFilters {
  const filters = { ...EMPTY_FILTERS }
  for (const key of Object.keys(EMPTY_FILTERS) as (keyof BoardFilters)[]) {
    const value = params.get(key)
    if (value) filters[key] = value
  }
  return filters
}

function paramsFromFilters(filters: BoardFilters): URLSearchParams {
  const params = new URLSearchParams()
  for (const key of Object.keys(EMPTY_FILTERS) as (keyof BoardFilters)[]) {
    if (filters[key] && filters[key] !== EMPTY_FILTERS[key]) params.set(key, filters[key])
  }
  return params
}

function buildCards(input: {
  board: BoardTask[]
  hub: Task[]
  systems: { id: string; title: string; status: string; assignee_agent_id: string | null; system_kind: string }[]
  approvals: { id: string; summary: string; status: string; loop_id?: string; loop_name?: string; agent_id?: string | null; created_at?: string }[]
  loops: { id: string; name: string }[]
  runs: { id: string; loop_id: string }[]
  steps: { loop_id: string; position: number; title: string }[]
}): WorkCard[] {
  const cards: WorkCard[] = []
  for (const task of input.board) {
    const place = columnForBoard(task)
    cards.push({
      id: task.id,
      kind: "board",
      title: task.title,
      detail: task.details,
      column: place.column,
      assignee: place.assignee,
      priority: null,
      dueAt: task.due_at,
      loopId: null,
      sourceLabel: SOURCE_LABEL[task.source],
      statusLabel: place.column === "done" ? "Done" : BOARD_COLUMNS.find((column) => column.id === place.column)?.label ?? "",
      updatedAt: task.updated_at,
      movable: boardTaskIsOpen(task.status),
    })
  }
  const seen = new Set(input.hub.map((task) => task.id))
  const hubTasks: Task[] = [
    ...input.hub,
    ...input.systems.filter((task) => !seen.has(task.id)).map((task) => ({
      id: task.id,
      title: task.title,
      brief: "Share this on the next check-in.",
      status: task.status as Task["status"],
      priority: 2,
      assignee_agent_id: task.assignee_agent_id,
      is_human: false,
      claimed_by: null,
      system_kind: task.system_kind,
      loop_run_id: null,
      stage_index: null,
      due_at: null,
      updated_at: new Date().toISOString(),
    }) as Task),
  ]
  for (const task of hubTasks) {
    const place = columnForHub(task)
    const kind = hubKind(task)
    const run = input.runs.find((item) => item.id === task.loop_run_id)
    const loop = input.loops.find((item) => item.id === run?.loop_id)
    const step = input.steps.find((item) => item.loop_id === loop?.id && item.position === task.stage_index)
    const systemLabel = task.system_kind === "system_capability_sync" ? "Sync capabilities" : task.system_kind === "system_health_check" ? "Health check" : task.system_kind === "design_system_share" ? "Share the design system" : task.system_kind ? "System task" : null
    cards.push({
      id: task.id,
      kind,
      title: task.title,
      detail: task.brief,
      column: place.column,
      assignee: place.assignee,
      priority: task.priority,
      dueAt: task.due_at,
      loopId: loop?.id ?? null,
      sourceLabel: systemLabel ?? (loop ? `${loop.name}${step ? ` · ${step.title}` : ""}` : "Shared task"),
      statusLabel: task.status === "failed" ? "Failed" : BOARD_COLUMNS.find((column) => column.id === place.column)?.label ?? "",
      updatedAt: task.updated_at,
      movable: false,
    })
  }
  for (const approval of input.approvals) {
    if (approval.status !== "open") continue
    cards.push({
      id: approval.id,
      kind: "approval",
      title: approval.loop_name ? `Approve ${approval.loop_name}` : "Approval",
      detail: approval.summary,
      column: "review",
      assignee: "me",
      priority: null,
      dueAt: null,
      loopId: approval.loop_id ?? null,
      sourceLabel: approval.loop_name ? `${approval.loop_name} · Approval` : "Approval",
      statusLabel: "Review",
      updatedAt: approval.created_at ?? new Date().toISOString(),
      movable: false,
    })
  }
  return cards.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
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
