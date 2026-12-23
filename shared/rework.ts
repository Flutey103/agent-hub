/** A finished step was sent back. The new task carries this on last_release_reason. */
export const REWORK_MARKER = "rework"

/** A later step's result is out of date because an earlier step was sent back. The row stays. */
export const STALE_MARKER = "needs_re_review"

/** Park a queued later step so an agent cannot claim it while the earlier step is open again. */
export const STALE_HOLD = "9999-12-31T00:00:00.000Z"

/** A parked row that was replaced by a fresh step, or dropped because the run ended. */
export const SUPERSEDED_MARKER = "superseded"

export const STALE_LABEL = "Needs re-review"

const INTERNAL_RELEASE_MARKERS = new Set([REWORK_MARKER, STALE_MARKER, SUPERSEDED_MARKER])

export function isParkedTask(task: { status?: string | null; scheduled_for?: string | null; last_release_reason?: string | null }): boolean {
  return (task.status === "queued" || task.status === "claimed") && task.last_release_reason === STALE_MARKER && task.scheduled_for === STALE_HOLD
}

/** Agent-written reason on a queued task. Internal rework, stale, and superseded markers stay hidden. */
export function queuedReleaseReason(task: { status?: string | null; last_release_reason?: string | null }): string | null {
  if (task.status !== "queued" && task.status !== "assigned") return null
  const reason = typeof task.last_release_reason === "string" ? task.last_release_reason.trim() : ""
  if (!reason || INTERNAL_RELEASE_MARKERS.has(reason)) return null
  return reason
}

/** Who may send a finished step or task back. Named reviewers win. Otherwise the loop owner, or for a standalone task the creator, an owner or admin, or the assistant's owner. */
export function canRequestRework(input: {
  userId: string | null | undefined
  role?: string | null
  createdBy?: string | null
  agentOwnerId?: string | null
  reviewerIds?: string[] | null
  loopStep: boolean
}): boolean {
  if (!input.userId) return false
  if (input.loopStep) {
    const named = input.reviewerIds ?? []
    if (named.length) return named.includes(input.userId)
    if (input.agentOwnerId) return input.agentOwnerId === input.userId
    return input.role === "owner" || input.role === "admin"
  }
  if (input.createdBy && input.createdBy === input.userId) return true
  if (input.role === "owner" || input.role === "admin") return true
  return Boolean(input.agentOwnerId && input.agentOwnerId === input.userId)
}
