import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { REVIEW_TEXT_LINE_LIMIT, reviewTextNeedsCollapse } from "../../../shared/review-text"
import { cn } from "@/lib/utils"

function useReviewCollapse(source: string) {
  const contentRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [overflows, setOverflows] = useState(false)
  const [previewHeight, setPreviewHeight] = useState(REVIEW_TEXT_LINE_LIMIT * 20)
  const longByCount = reviewTextNeedsCollapse(source)

  useLayoutEffect(() => {
    const node = contentRef.current
    const inner = innerRef.current
    if (!node || !inner) return
    const measure = () => {
      const styles = getComputedStyle(inner)
      const parsed = Number.parseFloat(styles.lineHeight)
      const lineHeight = Number.isFinite(parsed) && parsed > 0 ? parsed : 20
      const limit = lineHeight * REVIEW_TEXT_LINE_LIMIT
      setPreviewHeight(limit)
      setOverflows(inner.scrollHeight - limit > 2)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(inner)
    observer.observe(node)
    return () => observer.disconnect()
  }, [source, expanded])

  const collapsible = longByCount || overflows
  return {
    contentRef,
    innerRef,
    expanded,
    setExpanded,
    collapsible,
    collapsed: collapsible && !expanded,
    previewHeight,
  }
}

function Toggle({
  expanded,
  controls,
  onToggle,
}: {
  expanded: boolean
  controls: string
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      className="mt-1 inline-flex min-h-11 items-center text-sm font-medium underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onToggle()
      }}
    >
      {expanded ? "Show less" : "Show more"}
    </button>
  )
}

/** Plain review copy. Line breaks stay visible in the collapsed preview. */
export function CollapsibleText({
  text,
  className,
}: {
  text: string
  className?: string
}) {
  const id = useId()
  const { contentRef, innerRef, expanded, setExpanded, collapsible, collapsed, previewHeight } = useReviewCollapse(text)
  if (!text) return null
  return (
    <div className="min-w-0">
      <div
        ref={contentRef}
        id={id}
        className={cn(collapsed && "overflow-hidden")}
        style={collapsed ? { maxHeight: previewHeight } : undefined}
      >
        <div ref={innerRef} className={cn("whitespace-pre-wrap break-words", className)}>
          {text}
        </div>
      </div>
      {collapsible ? <Toggle expanded={expanded} controls={id} onToggle={() => setExpanded((value) => !value)} /> : null}
    </div>
  )
}

/** Markdown or other formatted review copy. Collapsed preview keeps the rendered formatting. */
export function CollapsibleBlock({
  source,
  children,
  className,
}: {
  source: string
  children: ReactNode
  className?: string
}) {
  const id = useId()
  const { contentRef, innerRef, expanded, setExpanded, collapsible, collapsed, previewHeight } = useReviewCollapse(source)
  if (!source.trim()) return null
  return (
    <div className={cn("min-w-0", className)}>
      <div
        ref={contentRef}
        id={id}
        className={cn(collapsed && "overflow-hidden")}
        style={collapsed ? { maxHeight: previewHeight } : undefined}
      >
        <div ref={innerRef}>{children}</div>
      </div>
      {collapsible ? <Toggle expanded={expanded} controls={id} onToggle={() => setExpanded((value) => !value)} /> : null}
    </div>
  )
}
