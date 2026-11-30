/** How a loop run and its steps appear in History. Derived from the run, its tasks, and approvals. */

export type RunBadge = "running" | "completed" | "failed" | "partial" | "skipped"
export type StepState = "done" | "active" | "failed" | "waiting" | "skipped" | "upcoming"
export type RunTrigger = "schedule" | "manual"

export const RUN_BADGE_LABEL: Record<RunBadge, string> = {
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  partial: "Partial",
  skipped: "Skipped",
}

export const STEP_STATE_LABEL: Record<StepState, string> = {
  done: "Done",
  active: "In progress",
  failed: "Failed",
  waiting: "Waiting",
  skipped: "Skipped",
  upcoming: "Upcoming",
}

const OPEN_TASK = new Set(["queued", "claimed", "in_review", "awaiting_human"])

export function runTrigger(scheduleKind?: string | null): RunTrigger {
  return scheduleKind === "manual" ? "manual" : "schedule"
}

export function formatRunDuration(startedAt: string, completedAt: string | null, now = Date.now()): string {
  const start = new Date(startedAt).getTime()
  const end = completedAt ? new Date(completedAt).getTime() : now
  if (Number.isNaN(start) || Number.isNaN(end)) return ""
  const minutes = Math.max(0, Math.round((end - start) / 60000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours}h`
  return `${Math.round(hours / 24)}d`
}

export function runBadge(input: { status: string; completedSteps: number; totalSteps: number }): RunBadge {
  if (input.status === "running") return "running"
  if (input.status === "failed") return "failed"
  if (input.status === "cancelled") return input.completedSteps === 0 ? "skipped" : "partial"
  if (input.status === "done" && input.totalSteps > 0 && input.completedSteps < input.totalSteps) return "partial"
  if (input.status === "done") return "completed"
  return "partial"
}

export function stepState(input: {
  index: number
  currentStage: number
  runStatus: string
  taskStatus?: string | null
  approvalStatus?: string | null
}): StepState {
  const task = input.taskStatus ?? null
  const approval = input.approvalStatus ?? null
  if (task === "failed") return "failed"
  if (approval === "approved" || task === "done") return "done"
  if (task === "cancelled") return "skipped"
  if (input.runStatus === "failed" && input.index === input.currentStage) return "failed"
  if ((input.runStatus === "cancelled" || input.runStatus === "failed") && input.index > input.currentStage && !task && approval !== "open") return "skipped"
  if (input.runStatus === "running" && input.index === input.currentStage) return "active"
  if (task && OPEN_TASK.has(task)) return input.index < input.currentStage ? "done" : "waiting"
  if (approval === "open" || approval === "changes_requested") return input.runStatus === "running" && input.index === input.currentStage ? "active" : "waiting"
  if (input.index < input.currentStage || input.runStatus === "done") return "done"
  return "upcoming"
}

export interface HistoryStepInput {
  index: number
  title: string
  kind: "agent" | "approval"
  agentId: string | null
  taskStatus?: string | null
  taskId?: string | null
  summary?: string | null
  completedAt?: string | null
  approvalStatus?: string | null
  approvalSummary?: string | null
  fileIds?: string[]
}

export function countCompletedSteps(states: StepState[]): number {
  return states.filter((state) => state === "done").length
}
