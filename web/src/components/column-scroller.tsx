import { ChevronLeft, ChevronRight } from "lucide-react"
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/** Scrolls a board column into the sideways scroller without moving the page. */
export function scrollBoardColumn(id: string) {
  const column = document.getElementById(`board-column-${id}`)
  const scroller = column?.closest("[data-board-columns]")
  if (!column || !(scroller instanceof HTMLElement)) return
  const left = column.getBoundingClientRect().left - scroller.getBoundingClientRect().left + scroller.scrollLeft
  scroller.scrollTo({ left: Math.max(0, left - 8), behavior: "smooth" })
}

/**
 * Sideways scroller whose scrollbar sits with the column headers, not under
 * the cards. A fade and the arrow buttons show when more columns are off-screen.
 */
export function ColumnScroller({
  children,
  controls = true,
  className,
  contentClassName,
}: {
  children: ReactNode
  controls?: boolean
  className?: string
  contentClassName?: string
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ left: false, right: false })

  const update = useCallback(() => {
    const el = scroller.current
    if (!el) return
    setEdges({
      left: el.scrollLeft > 8,
      right: el.scrollLeft + el.clientWidth < el.scrollWidth - 8,
    })
  }, [])

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    update()
    const frame = requestAnimationFrame(update)
    el.addEventListener("scroll", update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(el)
    if (el.firstElementChild) observer.observe(el.firstElementChild)
    return () => {
      cancelAnimationFrame(frame)
      el.removeEventListener("scroll", update)
      observer.disconnect()
    }
  }, [update, children])

  function move(direction: -1 | 1) {
    const el = scroller.current
    if (!el) return
    el.scrollBy({ left: direction * Math.max(200, Math.round(el.clientWidth * 0.8)), behavior: "smooth" })
  }

  const overflow = edges.left || edges.right

  return (
    <div className={className}>
      {controls && overflow ? (
        <div className="mb-2 flex items-center gap-2">
          <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {edges.right ? "More columns to the right" : "More columns to the left"}
          </p>
          <Button size="icon" variant="outline" aria-label="Previous columns" disabled={!edges.left} onClick={() => move(-1)}>
            <ChevronLeft />
          </Button>
          <Button size="icon" variant="outline" aria-label="Next columns" disabled={!edges.right} onClick={() => move(1)}>
            <ChevronRight />
          </Button>
        </div>
      ) : null}
      <div className="relative">
        {edges.left ? <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-8 bg-gradient-to-r from-background to-transparent" aria-hidden /> : null}
        {edges.right ? <div className="pointer-events-none absolute inset-y-0 right-0 z-10 w-12 bg-gradient-to-l from-background to-transparent" aria-hidden /> : null}
        <div
          ref={scroller}
          data-board-columns={controls ? "" : undefined}
          className="@container overflow-x-auto pb-1 [scrollbar-width:thin] [transform:scaleY(-1)]"
        >
          <div className={cn("[transform:scaleY(-1)]", contentClassName)}>{children}</div>
        </div>
      </div>
    </div>
  )
}
