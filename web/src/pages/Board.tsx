import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Archive, ArchiveRestore, Check, ChevronDown, CircleCheck, MessageSquare, Paperclip, Plus } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { Link, useNavigate, useSearchParams } from "react-router-dom"
import { toast } from "sonner"
import { agentPickerLabel, sortAgentsForPicker } from "../../../shared/agent-label"
import { BOARD_COLUMNS, EMPTY_FILTERS, activeFilterKeys, boardTaskIsOpen, columnForBoard, countFor, doneByLabel, filtersFromSearch, hiddenByFilters, hubWorkCards, matchesFilters, searchParamsForFilters, statusChoices, type BoardColumnId, type BoardFilters, type StatusChoice, type WorkCard } from "../../../shared/board-columns"
import { queuedReleaseReason } from "../../../shared/rework"
import { completionEventsFromActivity, handedToAiTrend, summarizeBoardWeeks } from "../../../shared/board-metrics"
import { productName } from "../../../shared/brand"
import { picksFromBrief } from "../../../shared/loop-output"
import { AgentAvatar, AgentIdentity, personName } from "@/components/agent-avatar"
import { ApprovalCard, approvalContextLine } from "@/components/approval-card"
import { ColumnScroller, scrollBoardColumn } from "@/components/column-scroller"
import { KnowledgeLinks } from "@/components/knowledge-links"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { Button } from "@/components/ui/button"
import { Field, Input, Textarea } from "@/components/ui/input"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Select, Tooltip } from "@/components/ui/menu"
import { EmptyState, ErrorText, LoadingBlock, PageHeader } from "@/components/ui-bits"
import { serverSend } from "@/lib/api"
import { demoBoardFiles } from "@/lib/demo-data"
import { useActivity, useAgentDirectory, useAgentUseApprovals, useBoardEvents, useBoardTasks, useKnowledgeLibrary, useLoopRuns, useLoopSteps, useLoops, useOpenApprovals, useSystemTasks, useTasks, useWorkSignals, type WorkSignals } from "@/lib/queries"
import { approveTask, cancelTask, refreshWork, requestTaskChanges, usePreviewLock } from "@/lib/task-actions"
import { PRIORITY_LABEL, type Agent, type BoardTask, type BoardTaskSource, type Task } from "@/lib/types"
import { cn, usePageTitle } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

const FILTER_KEY = "agent-hub.board-filters"
const FILTERS_OPEN_KEY = "agent-hub.board-filters-open"
const KIND_OPTIONS = [
  { value: "any", label: "Any kind" },
  { value: "task", label: "Task" },
  { value: "loop", label: "Loop step" },
  { value: "approval", label: "Needs reviewing" },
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
  const { workspaceId, userId, demo, email, displayName, avatarUrl } = useWorkspace()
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
  const activity = useActivity(500)
  const signals = useWorkSignals()
  const useApprovals = useAgentUseApprovals()
  const waitingOnYou = (useApprovals.data ?? []).filter((item) => item.mine && item.status === "pending")
  const agents = useAgentDirectory()
  const [params, setParams] = useSearchParams()
  const [mobileColumn, setMobileColumn] = useState<BoardColumnId>("todo")
  const [selected, setSelected] = useState<BoardTask | null>(null)
  const tasks = tasksQuery.data ?? []
  const weeks = useMemo(
    () => summarizeBoardWeeks([...(eventsQuery.data ?? []), ...completionEventsFromActivity(activity.data ?? [])]),
    [eventsQuery.data, activity.data],
  )
  const filters = useMemo(() => filtersFromSearch(params), [params])
  const activeAgents = (agents.data ?? []).filter((agent) => agent.is_active)
  const mine = activeAgents.filter((agent) => !agent.created_by || agent.created_by === userId)
  const cards = useMemo(
    () => buildCards({
      board: [],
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
  const requestedColumn = BOARD_COLUMNS.find((column) => column.id === params.get("column")) ?? null
  const focusColumn = requestedColumn
    ?? BOARD_COLUMNS.find((column) => column.id !== "done" && column.id !== "dismissed" && visibleCards.some((card) => card.column === column.id))
    ?? BOARD_COLUMNS.find((column) => visibleCards.some((card) => card.column === column.id))
  const focusedAssignee = useRef<string | null>(null)
  useEffect(() => {
    if (!requestedColumn) return
    setMobileColumn(requestedColumn.id)
    const frame = requestAnimationFrame(() => scrollBoardColumn(requestedColumn.id))
    return () => cancelAnimationFrame(frame)
  }, [requestedColumn])
  useEffect(() => {
    if (requestedColumn || filters.assignee === "any" || !focusColumn || focusedAssignee.current === filters.assignee) return
    focusedAssignee.current = filters.assignee
    setMobileColumn(focusColumn.id)
    const frame = requestAnimationFrame(() => scrollBoardColumn(focusColumn.id))
    return () => cancelAnimationFrame(frame)
  }, [filters.assignee, focusColumn, requestedColumn])

  const restored = useRef(false)
  useEffect(() => {
    if (restored.current) {
      if (activeFilterKeys(filters).length === 0) localStorage.removeItem(FILTER_KEY)
      else localStorage.setItem(FILTER_KEY, JSON.stringify(filters))
      return
    }
    restored.current = true
    if ([...params.keys()].some((key) => key in EMPTY_FILTERS)) return
    const saved = localStorage.getItem(FILTER_KEY)
    if (!saved) return
    try {
      const parsed = { ...EMPTY_FILTERS, ...JSON.parse(saved) } as BoardFilters
      const next = searchParamsForFilters(parsed)
      if ([...next.keys()].length) setParams(next, { replace: true })
    } catch {
      localStorage.removeItem(FILTER_KEY)
    }
  }, [filters, params, setParams])

  function setFilters(next: BoardFilters) {
    if (activeFilterKeys(next).length === 0) localStorage.removeItem(FILTER_KEY)
    setParams(searchParamsForFilters(next), { replace: true })
  }

  async function changeStatus(card: WorkCard, task: BoardTask | undefined, choice: StatusChoice, note?: string) {
    if (choice.disabled) return
    if (locked("Changing status")) return
    const boardKey = ["board", workspaceId, demo, userId] as const
    const taskKey = ["tasks", workspaceId, demo] as const
    const approvalKey = ["loop-approvals", workspaceId, demo] as const
    const boardSnapshot = qc.getQueryData<BoardTask[]>(boardKey)
    const taskSnapshot = qc.getQueryData<Task[]>(taskKey)
    const approvalSnapshot = qc.getQueryData(approvalKey)
    const now = new Date().toISOString()
    try {
      if (card.kind === "board" && task) {
        if (choice.id === "complete") {
          qc.setQueryData<BoardTask[]>(boardKey, (current) => current?.map((item) => (item.id === task.id ? { ...item, status: "done", completed_by: "human", updated_at: now } : item)))
          await serverSend("POST", `/workspaces/${workspaceId}/board/${task.id}/complete`, { result_note: "" })
          toast("Marked done")
        } else if (choice.id === "todo") {
          const previous = task.assignee_user_id && !task.assignee_agent_id ? "me" : task.assignee_agent_id
          qc.setQueryData<BoardTask[]>(boardKey, (current) => current?.map((item) => (item.id === task.id ? { ...item, ...assignmentPatch("unassigned", userId ?? ""), updated_at: now } : item)))
          await serverSend("POST", `/workspaces/${workspaceId}/board/${task.id}/unassign`)
          toast("Moved to To do", {
            action: previous ? { label: "Undo", onClick: () => void quickAssign(task, previous) } : undefined,
          })
        } else if (choice.id === "dismiss") {
          qc.setQueryData<BoardTask[]>(boardKey, (current) => current?.map((item) => (item.id === task.id ? { ...item, status: "dismissed", updated_at: now } : item)))
          await serverSend("POST", `/workspaces/${workspaceId}/board/${task.id}/dismiss`)
          toast("Task dismissed")
        }
        await refresh()
        return
      }
      if (card.kind === "approval") {
        if (choice.id === "approve") {
          qc.setQueryData(approvalKey, (current: { id: string }[] | undefined) => current?.filter((item) => item.id !== card.id))
          await serverSend("POST", `/workspaces/${workspaceId}/loop-approvals/${card.id}/approve`)
          toast("Approved")
        } else if (choice.id === "rework") {
          if (card.loopRunId == null || card.stepPosition == null) throw new Error("This approval has no step to send back.")
          await serverSend("POST", `/workspaces/${workspaceId}/loop-reworks`, { loop_run_id: card.loopRunId, step_position: card.stepPosition, note: note ?? "" })
          toast("Sent back")
        }
        await Promise.all([qc.invalidateQueries({ queryKey: ["loop-approvals"] }), refreshWork(qc)])
        return
      }
      if (choice.id === "todo" && card.kind === "task") {
        qc.setQueryData<Task[]>(taskKey, (current) => current?.map((item) => (item.id === card.id ? { ...item, status: "queued", is_human: false, assignee_agent_id: null, claimed_by: null, updated_at: now } : item)))
        await serverSend("POST", `/workspaces/${workspaceId}/tasks/${card.id}/assign`, { unassigned: true })
        toast("Moved to To do")
      } else if (choice.id === "complete") {
        qc.setQueryData<Task[]>(taskKey, (current) => current?.map((item) => (item.id === card.id ? { ...item, status: "done", completed_by_agent_id: null, updated_at: now } : item)))
        await approveTask(card.id, "Marked done")
        toast("Marked done")
      } else if (choice.id === "changes") {
        qc.setQueryData<Task[]>(taskKey, (current) => current?.map((item) => (item.id === card.id ? { ...item, status: "queued", is_human: false, claimed_by: null, updated_at: now } : item)))
        await requestTaskChanges(workspaceId, card.id, note ?? "")
        toast("Sent back")
      } else if (choice.id === "cancel") {
        qc.setQueryData<Task[]>(taskKey, (current) => current?.map((item) => (item.id === card.id ? { ...item, status: "cancelled", updated_at: now } : item)))
        await cancelTask(workspaceId, card.id)
        toast("Cancelled")
      }
      await refreshWork(qc)
    } catch (error) {
      qc.setQueryData(boardKey, boardSnapshot)
      qc.setQueryData(taskKey, taskSnapshot)
      qc.setQueryData(approvalKey, approvalSnapshot)
      toast.error((error as Error).message)
    }
  }

  async function refresh() {
    await Promise.all([qc.invalidateQueries({ queryKey: ["board"] }), qc.invalidateQueries({ queryKey: ["board-events"] })])
  }

  async function archiveCard(card: WorkCard, archived: boolean) {
    if (locked(archived ? "Archiving a task" : "Restoring a task")) return
    const taskKey = ["tasks", workspaceId, demo] as const
    const snapshot = qc.getQueryData<Task[]>(taskKey)
    const stamp = archived ? new Date().toISOString() : null
    qc.setQueryData<Task[]>(taskKey, (current) => current?.map((item) => (item.id === card.id ? { ...item, archived_at: stamp } : item)))
    try {
      await serverSend("POST", `/workspaces/${workspaceId}/tasks/${card.id}/archive`, { archived })
      await refreshWork(qc)
      toast(archived ? "Archived" : "Restored to the board")
    } catch (error) {
      qc.setQueryData(taskKey, snapshot)
      toast.error((error as Error).message)
    }
  }

  async function assignHub(card: WorkCard, choice: "me" | "unassigned" | string) {
    if (!userId || locked("Assigning a task")) return
    const taskKey = ["tasks", workspaceId, demo] as const
    const snapshot = qc.getQueryData<Task[]>(taskKey)
    const now = new Date().toISOString()
    qc.setQueryData<Task[]>(taskKey, (current) => current?.map((item) => {
      if (item.id !== card.id) return item
      if (choice === "unassigned") return { ...item, status: "queued", is_human: false, assignee_agent_id: null, claimed_by: null, updated_at: now }
      if (choice === "me") return { ...item, status: "awaiting_human", is_human: true, assignee_agent_id: null, claimed_by: null, updated_at: now }
      return { ...item, status: "queued", is_human: false, assignee_agent_id: choice, claimed_by: null, updated_at: now }
    }))
    try {
      if (choice === "unassigned") await serverSend("POST", `/workspaces/${workspaceId}/tasks/${card.id}/assign`, { unassigned: true })
      else if (choice === "me") await serverSend("POST", `/workspaces/${workspaceId}/tasks/${card.id}/assign`, { self: true })
      else {
        const saved = await serverSend<{ task?: { use_approval_status?: string | null } }>("POST", `/workspaces/${workspaceId}/tasks/${card.id}/assign`, { agent_id: choice })
        if (saved.task?.use_approval_status === "pending") toast("Waiting on the owner's approval")
      }
      await refreshWork(qc)
    } catch (error) {
      qc.setQueryData(taskKey, snapshot)
      toast.error((error as Error).message)
    }
  }

  async function quickAssign(task: BoardTask, choice: "me" | "unassigned" | string) {
    if (!userId || locked("Assigning a task")) return
    const key = ["board", workspaceId, demo, userId] as const
    const snapshot = qc.getQueryData<BoardTask[]>(key)
    qc.setQueryData<BoardTask[]>(key, (current) => current?.map((item) => (item.id === task.id ? { ...item, ...assignmentPatch(choice, userId), updated_at: new Date().toISOString() } : item)))
    try {
      if (choice === "unassigned") await serverSend("POST", `/workspaces/${workspaceId}/board/${task.id}/unassign`)
      else if (choice === "me") await serverSend("POST", `/workspaces/${workspaceId}/board/${task.id}/assign`, { self: true })
      else {
        const saved = await serverSend<{ task?: { use_approval_status?: string | null } }>("POST", `/workspaces/${workspaceId}/board/${task.id}/assign`, { agent_id: choice })
        if (saved.task?.use_approval_status === "pending") toast("Waiting on the owner's approval")
      }
      await refresh()
    } catch (error) {
      qc.setQueryData(key, snapshot)
      toast.error((error as Error).message)
    }
  }

  if (hubQuery.isLoading) return <LoadingBlock />
  if (hubQuery.error) return <ErrorText message={hubQuery.error.message} />

  return (
    <div>
      <PageHeader
        title="Board"
        description="Every task, including reviews and work assigned to an assistant. Filter by Needs reviewing. Moving a card updates that same task."
        actions={
          <Button className="w-full sm:w-auto" asChild>
            <Link to={paths.newTask}>New task</Link>
          </Button>
        }
      />
      <section className="mb-4 grid grid-cols-2 gap-2 lg:grid-cols-4" aria-label="This week">
        <Metric label="Created" value={weeks.thisWeek.created} />
        <Metric label="Handed to AI" value={weeks.thisWeek.assigned} hint={handedToAiTrend(weeks.thisWeek.assigned, weeks.lastWeek.assigned)} />
        <Metric label="Done by AI" value={weeks.thisWeek.agentCompleted} />
        <Metric label="Done by you" value={weeks.thisWeek.humanCompleted} />
      </section>
      {waitingOnYou.length > 0 ? (
        <section className="mb-4 grid gap-3" aria-label="Needs approval">
          <h2 className="text-sm font-medium">Needs approval</h2>
          <div className="grid gap-3 lg:grid-cols-2">
            {waitingOnYou.map((row) => (
              <ApprovalCard
                key={row.id}
                approval={row}
                onDecide={(id, decision, reason) => {
                  void serverSend("POST", `/workspaces/${workspaceId}/agent-use-approvals/${id}`, { decision, reason: reason ?? null }).then(() => {
                    toast(decision === "approved" ? "Approved" : "Declined")
                    return qc.invalidateQueries({ queryKey: ["agent-use-approvals"] })
                  }).catch((error: Error) => toast.error(error.message))
                }}
              />
            ))}
          </div>
        </section>
      ) : null}
      {eventsQuery.error ? <ErrorText message={eventsQuery.error.message} /> : null}
      <FilterBar
        filters={filters}
        cards={cards}
        agents={agents.data ?? []}
        loops={loops.data ?? []}
        onChange={setFilters}
      />
      {userId ? <BoardAdvanced userId={userId} /> : null}
      <ColumnScroller controls={false} className="mb-3 md:hidden" contentClassName="flex gap-2">
        {(filters.status === "any" ? BOARD_COLUMNS : columns).map((column) => (
          <button
            key={column.id}
            type="button"
            className={cn("min-h-11 shrink-0 rounded-full border px-3 text-sm", mobileColumn === column.id && "border-foreground bg-accent")}
            onClick={() => {
              setMobileColumn(column.id)
              scrollBoardColumn(column.id)
            }}
          >
            {column.label} · {visibleCards.filter((card) => card.column === column.id).length}
          </button>
        ))}
      </ColumnScroller>
      {visibleCards.length === 0 ? (
        <EmptyState title="Nothing matches" body="Create a task, or clear a filter. Loop steps and reviews appear here on their own as they move." action={{ label: "New task", to: paths.newTask }} />
      ) : (
        <ColumnScroller contentClassName="flex gap-3">
          {columns.map((column) => {
            const columnCards = visibleCards.filter((card) => card.column === column.id)
            return (
              <section id={`board-column-${column.id}`} key={column.id} className="w-[min(18rem,calc(100cqi-3rem))] shrink-0">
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
                          signals={signals.data}
                          agents={activeAgents}
                          roster={agents.data ?? []}
                          email={email}
                          userId={userId}
                          onOpen={() => {
                            if (task && card.kind === "board") setSelected(task)
                            else if (card.kind === "approval") {
                              const review = (hubQuery.data ?? []).find((item) => item.is_human && item.review_mode === "approval" && item.loop_run_id === card.loopRunId && item.stage_index === card.stepPosition)
                              navigate(paths.task(review?.id ?? card.id))
                            }
                            else navigate(paths.task(card.id))
                          }}
                          onAssign={(choice) => {
                            if (card.kind === "task") void assignHub(card, choice)
                            else if (task) void quickAssign(task, choice)
                          }}
                          onStatus={(choice, note) => void changeStatus(card, task, choice, note)}
                          onArchive={(archived) => void archiveCard(card, archived)}
                        />
                      )
                    })}
                  </div>
                )}
              </section>
            )
          })}
        </ColumnScroller>
      )}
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
            requires_review: input.requiresReview,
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
  signals,
  agents,
  roster,
  email,
  userId,
  onOpen,
  onAssign,
  onStatus,
  onArchive,
}: {
  card: WorkCard
  task?: BoardTask
  signals?: WorkSignals
  agents: Agent[]
  roster: Agent[]
  email: string | null
  userId: string | null
  onOpen: () => void
  onAssign: (choice: "me" | "unassigned" | string) => void
  onStatus: (choice: StatusChoice, note?: string) => void
  onArchive: (archived: boolean) => void
}) {
  const paths = usePaths()
  const useApprovals = useAgentUseApprovals()
  const gate = (useApprovals.data ?? []).find((item) => {
    if (item.status === "revoked") return false
    if (item.task?.id === card.id) return true
    return item.kind === "loop_step" && item.loop?.id === card.loopId && (card.stepPosition == null || item.loop.step_number === card.stepPosition + 1)
  })
  const [noteFor, setNoteFor] = useState<StatusChoice | null>(null)
  const [note, setNote] = useState("")
  const assignee = roster.find((agent) => agent.id === card.assignee)
  const overdue = card.dueAt && card.column !== "done" && card.column !== "dismissed" && new Date(card.dueAt).getTime() < Date.now()
  const files = (signals?.files ?? []).filter((file) => (card.kind === "board" ? file.boardTaskId === card.id : Boolean(card.loopRunId) && file.loopRunId === card.loopRunId))
  const fileIds = new Set(files.map((file) => file.id))
  const comments = (signals?.comments ?? []).filter((comment) => comment.root && fileIds.has(comment.fileId)).length
  const choices = statusChoices(card)
  const canArchive = (card.kind === "task" || card.kind === "loop" || card.kind === "board") && ["done", "cancelled", "dismissed"].includes(card.rawStatus)
  const finishingAgent = roster.find((agent) => agent.id === (card.kind === "board" ? task?.assignee_agent_id : card.completedByAgentId))
  const finishedBy = doneByLabel({
    rawStatus: card.kind === "board" ? (task?.status === "done" ? "done" : card.rawStatus) : card.rawStatus,
    completedBy: card.kind === "board" ? (task?.completed_by ?? null) : card.completedByAgentId ? "agent" : null,
    agentName: card.kind === "board" && task?.completed_by !== "agent" ? null : (finishingAgent?.name ?? null),
  })
  return (
    <article className="relative min-w-0 rounded-lg border">
      {card.movable && userId && (card.kind === "task" || task) ? <QuickAssign card={card} agents={agents} roster={roster} email={email} userId={userId} onAssign={onAssign} /> : null}
      {canArchive ? (
        <button
          type="button"
          className="absolute top-1 right-1 z-10 inline-flex size-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
          aria-label={card.archived ? "Restore task" : "Archive task"}
          onClick={(event) => {
            event.stopPropagation()
            onArchive(!card.archived)
          }}
        >
          {card.archived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
        </button>
      ) : null}
      <button type="button" onClick={onOpen} className={cn("block w-full min-w-0 px-3 pt-3 text-left hover:bg-accent", (card.movable || canArchive) && "pr-12")}>
        <div className="text-sm font-medium">{card.title}</div>
        {card.detail ? <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{card.detail}</p> : null}
        <PickedLines detail={card.detail} />
      </button>
      <div className="flex flex-wrap items-center gap-1.5 px-3 pt-2 pb-3 text-xs text-muted-foreground">
        {card.kind === "loop" && card.loopId ? (
          <Link to={`${paths.loop(card.loopId)}?run=${card.loopRunId ?? ""}`} className="inline-flex min-h-8 items-center rounded-full border px-2 hover:bg-accent">
            {card.sourceLabel}
          </Link>
        ) : (
          <span className="rounded-full border px-2 py-0.5">{card.sourceLabel}</span>
        )}
        {card.outputLabel ? <span className="rounded-full bg-muted px-2 py-0.5">{card.outputLabel}</span> : null}
        {card.statusLabel === "Failed" ? <span className="rounded-full bg-red-100 px-2 py-0.5 text-red-800">Failed</span> : null}
        {card.approvalStatus === "pending" ? <span className="rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-950 dark:bg-amber-950 dark:text-amber-100">Waiting on approval</span> : null}
        {gate ? <span className="basis-full text-xs text-muted-foreground">{approvalContextLine(gate)}</span> : null}
        {card.approvalStatus === "declined" ? <span className="rounded-full bg-red-100 px-2 py-0.5 text-red-800">Declined</span> : null}
        {card.approvalStatus === "approved" ? <span className="rounded-full bg-muted px-2 py-0.5">Approved</span> : null}
        {card.abandonedCount > 0 ? <span className="rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-950 dark:bg-amber-950 dark:text-amber-100">Claimed but not completed · {card.abandonedCount}</span> : null}
        {card.releaseReason ? (
          <p className="basis-full min-w-0 break-words text-xs text-amber-950 dark:text-amber-100">
            <span className="font-medium">Released:</span>{" "}
            <span className="line-clamp-3">{card.releaseReason}</span>
          </p>
        ) : null}
        {card.dueAt ? <span className={overdue ? "text-amber-700 dark:text-amber-300" : undefined}>Due {formatDue(card.dueAt)}</span> : null}
      </div>
      <div className="flex items-center justify-between gap-2 border-t px-2 py-1">
        <div className="flex min-w-0 items-center gap-2">
          {assignee ? <AgentIdentity agent={assignee} /> : null}
          {card.assignee === "me" ? (
            <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
              <AgentAvatar name={personName(email)} seed={userId ?? "me"} size="sm" />
              Me
            </span>
          ) : null}
          {finishedBy ? <span className="text-xs text-muted-foreground">Done by {finishedBy}</span> : null}
          {comments > 0 ? (
            <Tooltip label={`${comments} comment${comments === 1 ? "" : "s"}`}>
              <button type="button" className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-full bg-muted px-2 text-xs" aria-label={`${comments} comments`} onClick={onOpen}>
                <MessageSquare className="size-3.5" />
                {comments}
              </button>
            </Tooltip>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center">
          {files.length > 0 ? (
            <DropdownMenu>
              <Tooltip label={`${files.length} attachment${files.length === 1 ? "" : "s"}`}>
                <DropdownMenuTrigger asChild>
                  <button type="button" className="inline-flex h-11 min-w-11 items-center justify-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent" aria-label={`${files.length} attachments`} onClick={(event) => event.stopPropagation()}>
                    <Paperclip className="size-4" />
                    {files.length}
                  </button>
                </DropdownMenuTrigger>
              </Tooltip>
              <DropdownMenuContent align="end">
                {files.map((file) => (
                  <DropdownMenuItem key={file.id} asChild>
                    <Link to={paths.file(file.id)}>{file.name}</Link>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          <DropdownMenu>
            <Tooltip label="Change status">
              <DropdownMenuTrigger asChild>
                <button type="button" className="inline-flex size-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent" aria-label={`Change status of ${card.title}`} onClick={(event) => event.stopPropagation()}>
                  <CircleCheck className="size-4" />
                </button>
              </DropdownMenuTrigger>
            </Tooltip>
            <DropdownMenuContent align="end" className="w-64">
              {choices.map((choice) => (
                <DropdownMenuItem
                  key={choice.id}
                  disabled={choice.disabled}
                  className={cn("gap-2", choice.prominent && "font-medium")}
                  onSelect={() => {
                    if (choice.needsNote) {
                      setNote("")
                      setNoteFor(choice)
                      return
                    }
                    onStatus(choice)
                  }}
                >
                  {choice.prominent ? <Check className="size-4" /> : <span className="size-4" />}
                  <span className="min-w-0 flex-1">{choice.label}</span>
                  {choice.current ? <Check className="size-4" /> : null}
                </DropdownMenuItem>
              ))}
              {choices.some((choice) => choice.disabled && choice.reason) ? (
                <p className="px-3 py-2 text-xs text-muted-foreground">{choices.find((choice) => choice.disabled && choice.reason)?.reason}</p>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <ResponsiveDialog open={Boolean(noteFor)} onOpenChange={(open) => !open && setNoteFor(null)} title={noteFor?.label ?? "Note"} description="The assistant reads this on the next check-in.">
        <Textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="What should change?" />
        <Button
          className="mt-3 w-full"
          disabled={!note.trim()}
          onClick={() => {
            if (!noteFor) return
            onStatus(noteFor, note.trim())
            setNoteFor(null)
          }}
        >
          Send
        </Button>
      </ResponsiveDialog>
    </article>
  )
}

function filtersOpenStorageKey(userId: string | null) {
  return `${FILTERS_OPEN_KEY}.${userId ?? "local"}`
}

function FilterBar({
  filters,
  cards,
  agents,
  loops,
  onChange,
}: {
  filters: BoardFilters
  cards: WorkCard[]
  agents: Agent[]
  loops: { id: string; name: string }[]
  onChange: (filters: BoardFilters) => void
}) {
  const { email, userId, displayName, avatarUrl } = useWorkspace()
  const openKey = filtersOpenStorageKey(userId)
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(openKey) === "1"
    } catch {
      return false
    }
  })
  const me = displayName || personName(email)
  const assigneeOptions = [
    { value: "any", label: `Anyone (${countFor(cards, filters, "assignee", "any")})` },
    { value: "me", label: `Me (${countFor(cards, filters, "assignee", "me")})`, avatar: { name: me, url: avatarUrl, seed: userId ?? "me" } },
    { value: "unassigned", label: `Unassigned (${countFor(cards, filters, "assignee", "unassigned")})` },
    ...sortAgentsForPicker(agents, userId).map((agent) => ({ value: agent.id, label: `${agentPickerLabel({ name: agent.name, ownerUserId: agent.owner_user_id ?? agent.created_by, ownerName: agent.owner_name, viewerId: userId })} (${countFor(cards, filters, "assignee", agent.id)})`, avatar: { name: agent.name, url: agent.avatar_url, seed: agent.id } })),
  ]
  const active = activeFilterKeys(filters)
  const hidden = hiddenByFilters(cards, filters)
  function clearFilters() {
    onChange(EMPTY_FILTERS)
  }
  function toggleOpen() {
    setOpen((current) => {
      const next = !current
      try {
        localStorage.setItem(openKey, next ? "1" : "0")
      } catch {
        // The toggle still applies when storage is unavailable.
      }
      return next
    })
  }
  const clearLabel = `Clear filters (${active.length})`
  return (
    <div className="mb-4 space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" aria-expanded={open} aria-controls="board-filters-panel" onClick={toggleOpen}>
          {active.length ? `Filters · ${active.length}` : "Filters"}
          <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} aria-hidden />
        </Button>
        <Button type="button" variant={filters.view === "archived" ? "secondary" : "outline"} onClick={() => onChange({ ...filters, view: filters.view === "archived" ? "active" : "archived" })}>
          Archived
        </Button>
        {active.length > 0 ? <Button type="button" onClick={clearFilters}>{clearLabel}</Button> : null}
      </div>
      <div id="board-filters-panel" hidden={!open} className={cn("gap-2 sm:grid-cols-2 lg:grid-cols-3", open ? "grid" : "hidden")}>
        <Input className="min-w-0 sm:col-span-2 lg:col-span-3" value={filters.q} onChange={(event) => onChange({ ...filters, q: event.target.value })} placeholder="Search" aria-label="Search the board" />
        <Select value={filters.assignee} onValueChange={(assignee) => onChange({ ...filters, assignee })} options={assigneeOptions} />
        <Select value={filters.kind} onValueChange={(kind) => onChange({ ...filters, kind })} options={KIND_OPTIONS.map((option) => ({ ...option, label: `${option.label} (${countFor(cards, filters, "kind", option.value)})` }))} />
        <Select value={filters.loop} onValueChange={(loop) => onChange({ ...filters, loop })} options={[{ value: "any", label: `Any loop (${countFor(cards, filters, "loop", "any")})` }, ...loops.map((loop) => ({ value: loop.id, label: `${loop.name} (${countFor(cards, filters, "loop", loop.id)})` }))]} />
        <Select value={filters.status} onValueChange={(status) => onChange({ ...filters, status })} options={[{ value: "any", label: `Any column (${cards.length})` }, ...BOARD_COLUMNS.map((column) => ({ value: column.id, label: `${column.label} (${countFor(cards, filters, "status", column.id)})` }))]} />
        <Select value={filters.priority} onValueChange={(priority) => onChange({ ...filters, priority })} options={[{ value: "any", label: "Any priority" }, ...Object.entries(PRIORITY_LABEL).map(([value, label]) => ({ value, label: `${label} (${countFor(cards, filters, "priority", value)})` }))]} />
        <Select value={filters.due} onValueChange={(due) => onChange({ ...filters, due })} options={[{ value: "any", label: "Any due date" }, { value: "overdue", label: `Overdue (${countFor(cards, filters, "due", "overdue")})` }, { value: "week", label: `Due this week (${countFor(cards, filters, "due", "week")})` }, { value: "none", label: `No due date (${countFor(cards, filters, "due", "none")})` }]} />
      </div>
      {hidden > 0 ? (
        <p className="text-sm text-muted-foreground" role="status">
          Some tasks are hidden by filters.{" "}
          <button type="button" className="inline-flex min-h-11 items-center font-medium text-foreground underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={clearFilters}>Clear filters</button>.
        </p>
      ) : null}
    </div>
  )
}

function BoardAdvanced({ userId }: { userId: string }) {
  const library = useKnowledgeLibrary()
  const documents = library.data?.documents ?? []
  const attached = (library.data?.associations ?? []).filter((item) => item.entity_type === "board" && item.entity_id === userId && documents.some((document) => document.id === item.document_id))
  const [open, setOpen] = useState(false)
  const hint = attached.length === 0 ? "Advanced" : `Advanced · ${attached.length} ${attached.length === 1 ? "document" : "documents"}`
  return (
    <section className="mb-4">
      <button
        type="button"
        className="inline-flex min-h-11 items-center gap-2 rounded-md px-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-expanded={open}
        aria-controls="board-advanced-panel"
        onClick={() => setOpen((current) => !current)}
      >
        <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} aria-hidden />
        {hint}
      </button>
      <div id="board-advanced-panel" hidden={!open} className={cn("mt-2", !open && "hidden")}>
        <KnowledgeLinks entityType="board" entityId={userId} inherit={["workspace"]} title="Knowledge on this board" />
      </div>
    </section>
  )
}

function buildCards(input: {
  board: BoardTask[]
  hub: Task[]
  systems: { id: string; title: string; status: string; assignee_agent_id: string | null; system_kind: string }[]
  approvals: { id: string; summary: string; status: string; loop_id?: string; loop_name?: string; loop_run_id?: string; step_position?: number; agent_id?: string | null; created_at?: string }[]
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
      rawStatus: task.status,
      loopRunId: null,
      stepPosition: null,
      completedByAgentId: null,
      abandonedCount: task.abandoned_count ?? 0,
      abandonedAt: task.last_abandoned_at ?? null,
      abandonedBy: task.last_abandoned_by ?? null,
      archived: false,
      outputLabel: null,
      systemKind: null,
      releaseReason: queuedReleaseReason(task),
    })
  }
  cards.push(...hubWorkCards(input))
  return cards.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
}

function PickedLines({ detail }: { detail: string | null }) {
  const picks = picksFromBrief(detail ?? "")
  if (!picks.length) return null
  return (
    <ul className="mt-2 space-y-1">
      {picks.slice(0, 4).map((item) => (
        <li key={item.title} className="text-xs">
          <span className="font-medium text-foreground">{item.title}</span>
          {item.body ? <span className="line-clamp-1 text-muted-foreground"> {item.body}</span> : null}
        </li>
      ))}
      {picks.length > 4 ? <li className="text-xs text-muted-foreground">{picks.length - 4} more picked</li> : null}
    </ul>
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

function QuickAssign({
  card,
  agents,
  roster,
  email,
  userId,
  onAssign,
}: {
  card: WorkCard
  agents: Agent[]
  roster: Agent[]
  email: string | null
  userId: string
  onAssign: (choice: "me" | "unassigned" | string) => void
}) {
  const assignee = roster.find((agent) => agent.id === card.assignee)
  const mine = card.assignee === "me"
  const held = card.assignee !== "unassigned"
  const ownerId = (agent: Agent) => agent.owner_user_id ?? agent.created_by ?? null
  return (
    <div className="absolute top-0 right-0 z-10">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="inline-flex size-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent" aria-label={`Assign ${card.title}`}>
            {assignee ? <AgentAvatar name={assignee.name} avatarUrl={assignee.avatar_url} seed={assignee.id} size="sm" /> : mine ? <AgentAvatar name={personName(email)} seed={userId} size="sm" /> : <Plus className="size-4" />}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuItem className="gap-2" onSelect={() => onAssign("me")}>
            <AgentAvatar name={personName(email)} seed={userId} size="sm" />
            <span className="min-w-0 flex-1 truncate">Me</span>
            {mine ? <Check className="size-4" /> : null}
          </DropdownMenuItem>
          {agents.filter((agent) => !ownerId(agent) || ownerId(agent) === userId).map((agent) => (
            <DropdownMenuItem key={agent.id} className="gap-2" onSelect={() => onAssign(agent.id)}>
              <AgentAvatar name={agent.name} avatarUrl={agent.avatar_url} seed={agent.id} size="sm" />
              <span className="min-w-0 flex-1 truncate">{agent.name}</span>
              {assignee?.id === agent.id ? <Check className="size-4" /> : null}
            </DropdownMenuItem>
          ))}
          {agents.some((agent) => ownerId(agent) && ownerId(agent) !== userId) ? <p className="px-3 pt-2 text-xs text-muted-foreground">Other members. Their owner approves first.</p> : null}
          {agents.filter((agent) => ownerId(agent) && ownerId(agent) !== userId).map((agent) => (
            <DropdownMenuItem key={agent.id} className="gap-2" onSelect={() => onAssign(agent.id)}>
              <AgentAvatar name={agent.name} avatarUrl={agent.avatar_url} seed={agent.id} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{agentPickerLabel({ name: agent.name, ownerUserId: ownerId(agent), ownerName: agent.owner_name, viewerId: userId })}</span>
                <span className="block text-xs text-muted-foreground">Needs their owner's approval</span>
              </span>
            </DropdownMenuItem>
          ))}
          {agents.length === 0 ? <p className="px-3 py-2 text-xs text-muted-foreground">Connect an assistant to hand work over.</p> : null}
          {held ? <DropdownMenuItem onSelect={() => onAssign("unassigned")}>Unassign</DropdownMenuItem> : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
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
  onSave: (task: BoardTask, input: { title: string; details: string; dueAt: string | null; agentId: string; requiresReview: boolean }) => Promise<void>
  onComplete: (task: BoardTask, note: string) => Promise<void>
  onDismiss: (task: BoardTask) => Promise<void>
  onDelete: (task: BoardTask) => Promise<void>
}) {
  const paths = usePaths()
  const { workspaceId, demo, email, userId, displayName, avatarUrl } = useWorkspace()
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
  const [requiresReview, setRequiresReview] = useState(task?.requires_review === true)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const closed = task === null || task.status === "done" || task.status === "dismissed"
  const me = displayName || personName(email)
  const options = [
    { value: "unassigned", label: "Unassigned" },
    { value: "me", label: "Me", avatar: { name: me, url: avatarUrl, seed: userId ?? "me" } },
    ...sortAgentsForPicker(agents, userId).map((agent) => ({ value: agent.id, label: agentPickerLabel({ name: agent.name, ownerUserId: agent.owner_user_id ?? agent.created_by, ownerName: agent.owner_name, viewerId: userId }), avatar: { name: agent.name, url: agent.avatar_url, seed: agent.id } })),
  ]
  if (task?.assignee_agent_id && !options.some((option) => option.value === task.assignee_agent_id)) {
    const current = roster.find((agent) => agent.id === task.assignee_agent_id)
    options.push({ value: task.assignee_agent_id, label: current ? `${current.name} (inactive)` : "Assistant", avatar: current ? { name: current.name, url: current.avatar_url, seed: current.id } : undefined })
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
          <ReviewCheck checked={requiresReview} onChange={setRequiresReview} />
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
                  requiresReview,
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

function ReviewCheck({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="flex min-h-11 items-start gap-3 rounded-md border px-3 py-3 text-sm">
      <input type="checkbox" className="mt-0.5 size-4" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span>
        <span className="font-medium">Needs reviewing</span>
        <span className="mt-1 block text-muted-foreground">It stays in Review until you review it on the Tasks board.</span>
      </span>
    </label>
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
