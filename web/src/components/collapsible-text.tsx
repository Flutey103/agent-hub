import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { collapsedClipHeight, type ReviewLineBox } from "../../../shared/review-text"
import { cn } from "@/lib/utils"

function mergeLine(lines: ReviewLineBox[], rect: DOMRect) {
  const last = lines[lines.length - 1]
  if (last) {
    const overlap = Math.min(last.bottom, rect.bottom) - Math.max(last.top, rect.top)
    const smaller = Math.min(last.bottom - last.top, rect.height)
    if (overlap > smaller * 0.5) {
      last.top = Math.min(last.top, rect.top)
      last.bottom = Math.max(last.bottom, rect.bottom)
      return
    }
  }
  lines.push({ top: rect.top, bottom: rect.bottom })
}

function measureLineBoxes(root: HTMLElement): ReviewLineBox[] {
  const rects: DOMRect[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let current = walker.nextNode()
  while (current) {
    if ((current.textContent ?? "").length > 0) {
      const range = document.createRange()
      range.selectNodeContents(current)
      for (const rect of range.getClientRects()) {
        if (rect.height > 0) rects.push(rect)
      }
    }
    current = walker.nextNode()
  }
  rects.sort((left, right) => left.top - right.top || left.left - right.left)
  const lines: ReviewLineBox[] = []
  for (const rect of rects) mergeLine(lines, rect)
  return lines
}

function useReviewCollapse(source: string) {
  const contentRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [hiddenLines, setHiddenLines] = useState(false)
  const [previewHeight, setPreviewHeight] = useState<number | null>(null)
  useLayoutEffect(() => {
    const node = contentRef.current
    const inner = innerRef.current
    if (!node || !inner) return
    const measure = () => {
      const lines = measureLineBoxes(inner)
      const clip = collapsedClipHeight(lines, node.getBoundingClientRect().top)
      setPreviewHeight(clip)
      setHiddenLines(clip != null)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(inner)
    observer.observe(node)
    return () => observer.disconnect()
  }, [source, expanded])

  return {
    contentRef,
    innerRef,
    expanded,
    setExpanded,
    collapsible: hiddenLines,
    collapsed: hiddenLines && !expanded && previewHeight != null,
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
        style={collapsed && previewHeight != null ? { maxHeight: previewHeight } : undefined}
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
        style={collapsed && previewHeight != null ? { maxHeight: previewHeight } : undefined}
      >
        <div ref={innerRef}>{children}</div>
      </div>
      {collapsible ? <Toggle expanded={expanded} controls={id} onToggle={() => setExpanded((value) => !value)} /> : null}
    </div>
  )
}
