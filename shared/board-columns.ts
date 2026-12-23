/** Where a piece of work sits on the one board. Derived from its real state. */

import { OUTPUT_LABEL, asKind } from "./loop-output.js"
import { isReadOnlyLoopNote } from "./loop-result.js"
import { isParkedTask, queuedReleaseReason } from "./rework.js"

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
  approvalStatus?: "pending" | "approved" | "declined" | null
  archived: boolean
  /** Checklist, PDF, and the other return types. Empty when the task has none. */
  outputLabel: string | null
  /** Set for hub tasks the product created, such as a design-system build. */
  systemKind: string | null
  canRequestRework?: boolean
  /** Agent-written reason when this queued card was released. Internal markers are omitted. */
  releaseReason?: string | null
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
  pending_agent_id?: string | null
  use_approval_status?: string | null
  claimed_by?: string | null
  system_kind?: string | null
  review_mode?: string | null
}): { column: BoardColumnId; assignee: string } {
  if (isReadOnlyLoopNote(task)) {
    return { column: "done", assignee: task.claimed_by || task.assignee_agent_id || "unassigned" }
  }
  if (task.use_approval_status === "pending" || task.use_approval_status === "declined") {
    return { column: "todo", assignee: task.pending_agent_id || "unassigned" }
  }
  if (task.status === "done" || task.status === "failed") return { column: "done", assignee: task.claimed_by || task.assignee_agent_id || "unassigned" }
  if (task.status === "cancelled") return { column: "dismissed", assignee: task.assignee_agent_id || "unassigned" }
  if (task.status === "in_review") return { column: "review", assignee: task.claimed_by || task.assignee_agent_id || "unassigned" }
  if (task.status === "claimed") return { column: "progress", assignee: task.claimed_by || task.assignee_agent_id || "unassigned" }
  if (task.is_human && task.review_mode === "approval" && (task.status === "awaiting_human" || task.status === "in_review")) return { column: "review", assignee: "me" }
  if (task.status === "awaiting_human" || task.is_human) return { column: "todo", assignee: "me" }
  if (task.assignee_agent_id) return { column: "queued", assignee: task.assignee_agent_id }
  return { column: "todo", assignee: "unassigned" }
}

export function hubKind(task: { system_kind?: string | null; loop_run_id?: string | null; is_human?: boolean; review_mode?: string | null }): WorkKind {
  if (task.is_human && task.review_mode === "approval") return "approval"
  if (task.system_kind) return "system"
  if (task.loop_run_id) return "loop"
  return "task"
}

export function matchesFilters(card: WorkCard, filters: BoardFilters, now = Date.now()): boolean {
  if ((filters.view || "active") === "archived") {
    if (!card.archived) return false
  } else if (card.archived) return false
  if (filters.assignee !== "any" && card.assignee !== filters.assignee) return false
  const withTasks = card.kind === "loop" || card.systemKind === "design_system_build" || card.systemKind === "design_system_share"
  if (filters.kind !== "any" && card.kind !== filters.kind && !(filters.kind === "task" && withTasks)) return false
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
  if (needle && !`${card.title} ${card.detail} ${card.sourceLabel} ${card.outputLabel ?? ""}`.toLowerCase().includes(needle)) return false
  return true
}

export function countFor(cards: WorkCard[], filters: BoardFilters, key: keyof BoardFilters, value: string, now = Date.now()): number {
  return cards.filter((card) => matchesFilters(card, { ...filters, [key]: value }, now)).length
}

/** Filters that differ from the view that shows every current task. */
export function activeFilterKeys(filters: BoardFilters): (keyof BoardFilters)[] {
  return (Object.keys(EMPTY_FILTERS) as (keyof BoardFilters)[]).filter((key) => filters[key] !== EMPTY_FILTERS[key])
}

export function filtersFromSearch(params: URLSearchParams): BoardFilters {
  const filters = { ...EMPTY_FILTERS }
  for (const key of Object.keys(EMPTY_FILTERS) as (keyof BoardFilters)[]) {
    const value = params.get(key)
    if (value) filters[key] = value
  }
  return filters
}

/** Query string for the board. Defaults are omitted so a cleared board has no filter params. */
export function searchParamsForFilters(filters: BoardFilters): URLSearchParams {
  const params = new URLSearchParams()
  for (const key of activeFilterKeys(filters)) params.set(key, filters[key])
  return params
}

/** Tasks the default view would show that the current filters leave out. Archived cards are not counted: they stay off the board until Archived is on. */
export function hiddenByFilters(cards: WorkCard[], filters: BoardFilters, now = Date.now()): number {
  if (activeFilterKeys(filters).length === 0) return 0
  return cards.filter((card) => matchesFilters(card, EMPTY_FILTERS, now) && !matchesFilters(card, filters, now)).length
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
export function statusChoices(input: { kind: WorkKind; column: BoardColumnId; rawStatus: string; canRequestRework?: boolean }): StatusChoice[] {
  if (input.kind === "loop" || input.kind === "system") {
    return [{ id: "locked", label: "Only the assistant can change this", disabled: true, reason: "It moves when they check in." }]
  }
  if (input.kind === "approval") {
    return [
      { id: "approve", label: "Approve", prominent: true },
      ...(input.canRequestRework === false ? [] : [{ id: "rework", label: "Request rework", needsNote: true }]),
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
  if (input.rawStatus === "done" && input.kind === "task" && input.canRequestRework) {
    choices.push({ id: "changes", label: "Request rework", needsNote: true })
  }
  if (input.rawStatus === "cancelled") choices.push({ id: "cancel", label: "Cancel", current: true, disabled: true })
  return choices
}

export interface HubBoardTask {
  id: string
  title: string
  brief?: string | null
  status: string
  priority?: number | null
  assignee_agent_id?: string | null
  pending_agent_id?: string | null
  use_approval_status?: "pending" | "approved" | "declined" | null
  is_human?: boolean
  claimed_by?: string | null
  system_kind?: string | null
  review_mode?: string | null
  loop_run_id?: string | null
  stage_index?: number | null
  due_at?: string | null
  updated_at?: string
  completed_by_agent_id?: string | null
  abandoned_count?: number
  last_abandoned_at?: string | null
  last_abandoned_by?: string | null
  archived_at?: string | null
  expected_output?: string | null
  scheduled_for?: string | null
  last_release_reason?: string | null
  can_request_rework?: boolean
}

function systemLabel(kind: string | null | undefined): string | null {
  if (kind === "system_capability_sync") return "Sync capabilities"
  if (kind === "system_health_check") return "Health check"
  if (kind === "design_system_share") return "Share the design system"
  if (kind === "design_system_build") return "Build design system"
  if (kind) return "System task"
  return null
}

/** A loop step is a task. The badge names the loop and the step; the return type sits beside it. */
export function hubWorkCards(input: {
  hub: HubBoardTask[]
  systems?: { id: string; title: string; status: string; assignee_agent_id: string | null; system_kind: string }[]
  approvals?: { id: string; summary: string; status: string; loop_id?: string; loop_name?: string; loop_run_id?: string; step_position?: number; created_at?: string; can_request_rework?: boolean }[]
  loops: { id: string; name: string }[]
  runs: { id: string; loop_id: string }[]
  steps: { loop_id: string; position: number; title: string }[]
}): WorkCard[] {
  const seen = new Set(input.hub.map((task) => task.id))
  const tasks: HubBoardTask[] = [
    ...input.hub,
    ...(input.systems ?? [])
      .filter((task) => !seen.has(task.id))
      .map((task) => ({
        id: task.id,
        title: task.title,
        brief: "Share this on the next check-in.",
        status: task.status,
        priority: 2,
        assignee_agent_id: task.assignee_agent_id,
        is_human: false,
        claimed_by: null,
        system_kind: task.system_kind,
        loop_run_id: null,
        stage_index: null,
        due_at: null,
        updated_at: new Date().toISOString(),
      })),
  ]
  const cards: WorkCard[] = []
  for (const task of tasks) {
    if (isParkedTask(task) || isReadOnlyLoopNote(task)) continue
    const place = columnForHub(task)
    const kind = hubKind(task)
    const run = input.runs.find((item) => item.id === task.loop_run_id)
    const loop = input.loops.find((item) => item.id === run?.loop_id)
    const step = input.steps.find((item) => item.loop_id === loop?.id && item.position === task.stage_index)
    const loopLabel = loop ? `${loop.name}${step ? ` · ${step.title}` : ""}` : task.loop_run_id ? "Loop" : null
    cards.push({
      id: task.id,
      kind,
      title: task.title,
      detail: task.brief ?? "",
      column: place.column,
      assignee: place.assignee,
      priority: task.priority ?? null,
      dueAt: task.due_at ?? null,
      loopId: loop?.id ?? null,
      sourceLabel: systemLabel(task.system_kind) ?? loopLabel ?? "Task",
      statusLabel: task.use_approval_status === "pending" ? "Waiting on approval" : task.use_approval_status === "declined" ? "Declined" : task.status === "failed" ? "Failed" : BOARD_COLUMNS.find((column) => column.id === place.column)?.label ?? "",
      approvalStatus: task.use_approval_status ?? null,
      updatedAt: task.updated_at ?? "",
      movable: kind === "task" && ["queued", "claimed", "awaiting_human", "in_review"].includes(task.status),
      rawStatus: task.status,
      loopRunId: task.loop_run_id ?? null,
      stepPosition: task.stage_index ?? null,
      completedByAgentId: task.completed_by_agent_id ?? null,
      abandonedCount: task.abandoned_count ?? 0,
      abandonedAt: task.last_abandoned_at ?? null,
      abandonedBy: task.last_abandoned_by ?? null,
      archived: Boolean(task.archived_at),
      outputLabel: task.expected_output && task.system_kind !== "loop_delivery" ? OUTPUT_LABEL[asKind(task.expected_output)] : null,
      systemKind: task.system_kind ?? null,
      canRequestRework: task.can_request_rework === true,
      releaseReason: queuedReleaseReason(task),
    })
  }
  const covered = new Set(cards.filter((card) => card.loopRunId).map((card) => `${card.loopRunId}:${card.stepPosition}`))
  for (const approval of input.approvals ?? []) {
    if (approval.status !== "open") continue
    const key = `${approval.loop_run_id ?? ""}:${approval.step_position ?? ""}`
    if (approval.loop_run_id != null && covered.has(key)) continue
    cards.push({
      id: approval.id,
      kind: "approval",
      title: approval.loop_name ? `Approve ${approval.loop_name}` : "Review",
      detail: approval.summary,
      column: "review",
      assignee: "me",
      priority: null,
      dueAt: null,
      loopId: approval.loop_id ?? null,
      sourceLabel: approval.loop_name ? `${approval.loop_name} · Review` : "Review",
      statusLabel: "Review",
      updatedAt: approval.created_at ?? new Date().toISOString(),
      movable: false,
      rawStatus: approval.status,
      loopRunId: approval.loop_run_id ?? null,
      stepPosition: approval.step_position ?? null,
      completedByAgentId: null,
      abandonedCount: 0,
      abandonedAt: null,
      abandonedBy: null,
      archived: false,
      outputLabel: null,
      systemKind: null,
      canRequestRework: approval.can_request_rework !== false,
    })
  }
  return cards.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
}
