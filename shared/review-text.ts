/** Collapse long review copy so a person can scan items and still reach the decision controls. */

/** Word count above which a review text block starts collapsed. Short notes stay fully visible. */
export const REVIEW_TEXT_WORD_LIMIT = 40

/**
 * Preview line count when a block is collapsed.
 * Six lines is enough to recognise a post or brief, and still leaves the include checkbox,
 * comment field, and approve buttons on a phone screen.
 */
export const REVIEW_TEXT_LINE_LIMIT = 6

export function reviewWordCount(text: string): number {
  const trimmed = text.trim()
  if (!trimmed) return 0
  return trimmed.split(/\s+/).length
}

export function reviewLineCount(text: string): number {
  if (!text) return 0
  return text.replace(/\r\n/g, "\n").split("\n").length
}

/** True when the stored text is already past the word or explicit line threshold. */
export function reviewTextNeedsCollapse(text: string): boolean {
  return reviewWordCount(text) > REVIEW_TEXT_WORD_LIMIT || reviewLineCount(text) > REVIEW_TEXT_LINE_LIMIT
}

export interface ReviewLineBox {
  top: number
  bottom: number
}

/**
 * Height that ends on the last whole preview line.
 * Returns null when every measured line can stay visible.
 * The cut sits in the gap before the next line, so no letters are sliced.
 */
export function collapsedClipHeight(
  lines: ReviewLineBox[],
  wrapperTop: number,
  lineLimit = REVIEW_TEXT_LINE_LIMIT,
): number | null {
  if (lines.length <= lineLimit) return null
  const last = lines[lineLimit - 1]
  const next = lines[lineLimit]
  if (!last || !next) return null
  const lastBottom = last.bottom - wrapperTop
  const nextTop = next.top - wrapperTop
  const gap = nextTop - lastBottom
  if (gap > 0) return lastBottom + Math.min(gap / 2, 1)
  return lastBottom
}
