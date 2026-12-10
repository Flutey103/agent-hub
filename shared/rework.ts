/** A finished step was sent back. The new task carries this on last_release_reason. */
export const REWORK_MARKER = "rework"

/** A later step's result is out of date because an earlier step was sent back. The row stays. */
export const STALE_MARKER = "needs_re_review"

/** Park a queued later step so an agent cannot claim it while the earlier step is open again. */
export const STALE_HOLD = "9999-12-31T00:00:00.000Z"

export const STALE_LABEL = "Needs re-review"
