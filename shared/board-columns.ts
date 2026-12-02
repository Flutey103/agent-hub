/** Where a piece of work sits on the one board. Derived from its real state. */

export const BOARD_COLUMNS = [
  { id: "todo", label: "To do" },
  { id: "queued", label: "Queued" },
  { id: "progress", label: "In progress" },
  { id: "review", label: "Review" },
  { id: "done", label: "Done" },
  { id: "dismissed", label: "Dismissed" },
] as const

export type BoardColumnId = (typeof BOARD_COLUMNS)[number]["id"]
export type WorkKind = "board" | "task" | "loop" | "approval" | "system"

export interface WorkCard {
  id: string
  kind: WorkKind
  title: string
  detail: string
  column: BoardColumnId
  /** me, unassigned, or an agent id. */
  assignee: string
  priority: number | null
  dueAt: string | null
  loopId: string | null
  sourceLabel: string
  statusLabel: string
  updatedAt: string
  /** Board tasks can be reassigned. Loop and system work only moves when its state changes. */
  movable: boolean
  rawStatus: string
  loopRunId: string | null
  stepPosition: number | null
  /** Set when an assistant finished a shared task. */
  completedByAgentId: string | null
  abandonedCount: number
  abandonedAt: string | null
  abandonedBy: string | null
  archived: boolean
}

/** Short label for a finished card. Failed work is not "done by" anyone. */
export function doneByLabel(input: { rawStatus: string; completedBy: "human" | "agent" | null; agentName: string | null }): string | null {
  if (input.rawStatus !== "done") return null
  if (input.completedBy === "human") return "you"
  if (input.completedBy === "agent" || input.agentName) return input.agentName ?? "an assistant"
  return "you"
}

export interface BoardFilters {
  assignee: string
  kind: string
  loop: string
  status: string
  priority: string
  due: string
  q: string
  view: string
}

export const EMPTY_FILTERS: BoardFilters = {
  assignee: "any",
  kind: "any",
  loop: "any",
  status: "any",
  priority: "any",
  due: "any",
  q: "",
  view: "active",
}

const OPEN_BOARD = new Set(["inbox", "assigned", "in_progress", "in_review"])

export function columnForBoard(task: { status: string; assignee_agent_id?: string | null; assignee_user_id?: string | null }): { column: BoardColumnId; assignee: string } {
  if (task.status === "done") return { column: "done", assignee: task.assignee_agent_id || (task.assignee_user_id ? "me" : "unassigned") }
  if (task.status === "in_review") return { column: "review", assignee: task.assignee_agent_id || "unassigned" }
  if (task.status === "dismissed") return { column: "dismissed", assignee: "unassigned" }
  if (task.status === "in_progress") return { column: "progress", assignee: task.assignee_agent_id || "unassigned" }
  if (task.status === "assigned" && task.assignee_agent_id) return { column: "queued", assignee: task.assignee_agent_id }
  if (task.status === "assigned" && task.assignee_user_id) return { column: "todo", assignee: "me" }
  return { column: "todo", assignee: "unassigned" }
}

export function columnForHub(task: {
  status: string
  is_human?: boolean
  assignee_agent_id?: string | null
  claimed_by?: string | null
}): { column: BoardColumnId; assignee: string } {
  if (task.status === "done" || task.status === "failed") return { column: "done", assignee: task.claimed_by || task.assignee_agent_id || "unassigned" }
  if (task.status === "cancelled") return { column: "dismissed", assignee: task.assignee_agent_id || "unassigned" }
  if (task.status === "in_review") return { column: "review", assignee: task.claimed_by || task.assignee_agent_id || "unassigned" }
  if (task.status === "claimed") return { column: "progress", assignee: task.claimed_by || task.assignee_agent_id || "unassigned" }
  if (task.status === "awaiting_human" || task.is_human) return { column: "todo", assignee: "me" }
  if (task.assignee_agent_id) return { column: "queued", assignee: task.assignee_agent_id }
  return { column: "todo", assignee: "unassigned" }
}

export function hubKind(task: { system_kind?: string | null; loop_run_id?: string | null }): WorkKind {
  if (task.system_kind) return "system"
  if (task.loop_run_id) return "loop"
  return "task"
}

export function matchesFilters(card: WorkCard, filters: BoardFilters, now = Date.now()): boolean {
  if ((filters.view || "active") === "archived") {
    if (!card.archived) return false
  } else if (card.archived) return false
  if (filters.assignee !== "any" && card.assignee !== filters.assignee) return false
  if (filters.kind !== "any" && card.kind !== filters.kind) return false
  if (filters.loop !== "any" && card.loopId !== filters.loop) return false
  if (filters.status !== "any" && card.column !== filters.status) return false
  if (filters.priority !== "any" && String(card.priority ?? "") !== filters.priority) return false
  if (filters.due === "overdue" && !(card.dueAt && card.column !== "done" && card.column !== "dismissed" && new Date(card.dueAt).getTime() < now)) return false
  if (filters.due === "week") {
    if (!card.dueAt) return false
    const due = new Date(card.dueAt).getTime()
    if (due < now || due > now + 7 * 24 * 60 * 60 * 1000) return false
  }
  if (filters.due === "none" && card.dueAt) return false
  const needle = filters.q.trim().toLowerCase()
  if (needle && !`${card.title} ${card.detail} ${card.sourceLabel}`.toLowerCase().includes(needle)) return false
  return true
}

export function countFor(cards: WorkCard[], filters: BoardFilters, key: keyof BoardFilters, value: string, now = Date.now()): number {
  return cards.filter((card) => matchesFilters(card, { ...filters, [key]: value }, now)).length
}

export function boardTaskIsOpen(status: string): boolean {
  return OPEN_BOARD.has(status)
}

export interface StatusChoice {
  id: string
  label: string
  prominent?: boolean
  current?: boolean
  disabled?: boolean
  reason?: string
  needsNote?: boolean
}

const HUB_OPEN = new Set(["awaiting_human", "in_review", "queued", "claimed"])

/** Status menu for one card. Loop and system work stay with the assistant. */
export function statusChoices(input: { kind: WorkKind; column: BoardColumnId; rawStatus: string }): StatusChoice[] {
  if (input.kind === "loop" || input.kind === "system") {
    return [{ id: "locked", label: "Only the assistant can change this", disabled: true, reason: "It moves when they check in." }]
  }
  if (input.kind === "approval") {
    return [
      { id: "approve", label: "Approve", prominent: true },
      { id: "rework", label: "Request rework", needsNote: true },
      { id: "review", label: "Review", current: true, disabled: true },
    ]
  }
  if (input.kind === "board") {
    const closed = input.rawStatus === "done" || input.rawStatus === "dismissed"
    const choices: StatusChoice[] = [
      { id: "complete", label: "Mark complete", prominent: true, current: input.rawStatus === "done", disabled: closed, reason: closed ? "This task is closed." : undefined },
    ]
    const canReturn = input.rawStatus === "assigned" || input.rawStatus === "in_progress"
    choices.push({
      id: "todo",
      label: "To do",
      current: input.column === "todo",
      disabled: !canReturn,
      reason: input.column === "todo" ? undefined : closed ? "This task is closed." : undefined,
    })
    choices.push({
      id: "progress",
      label: "In progress",
      current: input.rawStatus === "in_progress",
      disabled: true,
      reason: input.rawStatus === "in_progress" ? undefined : "An assistant sets this when they start.",
    })
    choices.push({ id: "dismiss", label: "Dismiss", current: input.rawStatus === "dismissed", disabled: input.rawStatus === "dismissed" })
    return choices
  }
  const open = HUB_OPEN.has(input.rawStatus)
  const choices: StatusChoice[] = [
    { id: "complete", label: "Mark complete", prominent: true, current: input.rawStatus === "done", disabled: !open, reason: open ? undefined : "This task is closed." },
  ]
  if (input.kind === "task" && input.column !== "todo") {
    choices.push({ id: "todo", label: "To do", disabled: !open, reason: open ? undefined : "This task is closed." })
  }
  if (input.column === "todo") choices.push({ id: "todo", label: "To do", current: true, disabled: true })
  if (input.column === "progress") choices.push({ id: "progress", label: "In progress", current: true, disabled: true, reason: "An assistant is working on this." })
  if (input.column === "review") choices.push({ id: "review", label: "Review", current: true, disabled: true })
  if (open) {
    choices.push({ id: "changes", label: "Request changes", needsNote: true })
    choices.push({ id: "cancel", label: "Cancel" })
  }
  if (input.rawStatus === "cancelled") choices.push({ id: "cancel", label: "Cancel", current: true, disabled: true })
  return choices
}
