/** Human reviewers on a loop step. Every assignee must approve. One rejection sends the step back. */

export type ReviewDecision = "approved" | "rejected" | "changes_requested"

export interface ReviewSignoff {
  user_id: string
  decision: ReviewDecision
}

export interface ReviewProgress {
  approved: number
  total: number
  pending: string[]
  blocked: boolean
  complete: boolean
  /** Shown as "1 of 2 reviewed". */
  label: string
}

export function needsHumanReview(step: { kind?: string | null; completion_mode?: unknown; expected_output?: string | null }): boolean {
  if (step.kind === "approval") return step.completion_mode !== "read" && step.completion_mode !== "progress"
  if (step.expected_output === "contacts" || step.expected_output === "emails" || step.expected_output === "checklist" || step.expected_output === "image_selects") return true
  return step.completion_mode === "approval"
}

export function reviewProgress(assigneeIds: string[], signoffs: ReviewSignoff[]): ReviewProgress {
  const assigned = [...new Set(assigneeIds)]
  const mine = signoffs.filter((signoff) => assigned.includes(signoff.user_id))
  const blocked = mine.some((signoff) => signoff.decision === "rejected" || signoff.decision === "changes_requested")
  const approvedIds = new Set(mine.filter((signoff) => signoff.decision === "approved").map((signoff) => signoff.user_id))
  const pending = assigned.filter((id) => !approvedIds.has(id))
  const approved = assigned.length - pending.length
  return {
    approved,
    total: assigned.length,
    pending,
    blocked,
    complete: assigned.length > 0 && pending.length === 0 && !blocked,
    label: assigned.length ? `${approved} of ${assigned.length} reviewed` : "Waiting on a reviewer",
  }
}

/**
 * Named reviewers win. With none, the loop owner is the single reviewer.
 * With no owner either, the list is empty and the existing member check still applies.
 */
export function resolveAssignees(named: string[], fallbackOwnerId: string | null): string[] {
  const unique = [...new Set(named.filter(Boolean))]
  if (unique.length) return unique
  return fallbackOwnerId ? [fallbackOwnerId] : []
}
