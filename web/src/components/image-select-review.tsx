import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/input"

export interface ReviewImageSelect {
  id: string
  text: string
  url: string
  alt: string
  comment: string | null
  status: "pending" | "approved" | "rework"
}

export function ImageSelectReview({
  items,
  busy,
  reviewing,
  onRework,
  onApprove,
}: {
  items: ReviewImageSelect[]
  busy?: boolean
  reviewing?: boolean
  onRework?: (comments: { id: string; comment: string }[]) => void
  onApprove?: () => void
}) {
  const [comments, setComments] = useState<Record<string, string>>(() => Object.fromEntries(items.map((item) => [item.id, item.comment ?? ""])))
  const [openId, setOpenId] = useState<string | null>(null)
  const open = items.find((item) => item.id === openId) ?? null
  const ready = items.some((item) => (comments[item.id] ?? "").trim())
  return (
    <div className="space-y-3">
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {items.map((item) => (
          <li key={item.id} className="rounded-md border p-2">
            <button type="button" className="block w-full overflow-hidden rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setOpenId(item.id)} aria-label={`Open image: ${item.alt || item.text}`}>
              <img src={item.url} alt={item.alt || item.text} className="aspect-square w-full object-cover" />
            </button>
            <p className="mt-2 whitespace-pre-wrap text-sm">{item.text}</p>
            {reviewing ? (
              <label className="mt-2 block text-sm">
                Comment
                <Textarea className="mt-1" value={comments[item.id] ?? ""} maxLength={2000} onChange={(event) => setComments((current) => ({ ...current, [item.id]: event.target.value }))} aria-label={`Comment on ${item.text}`} />
              </label>
            ) : item.comment ? <p className="mt-2 text-sm text-muted-foreground">{item.comment}</p> : null}
          </li>
        ))}
      </ul>
      {reviewing ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Button type="button" variant="outline" className="w-full" disabled={busy || !ready} onClick={() => onRework?.(items.flatMap((item) => {
            const comment = (comments[item.id] ?? "").trim()
            return comment ? [{ id: item.id, comment }] : []
          }))}>Submit rework ticket</Button>
          <Button type="button" className="w-full" disabled={busy} onClick={() => onApprove?.()}>Approve</Button>
        </div>
      ) : <p className="text-sm text-muted-foreground">Only an assigned reviewer can approve this set or send comments back.</p>}
      <Dialog open={Boolean(open)} onOpenChange={(next) => !next && setOpenId(null)}>
        <DialogContent className="w-[min(100%-1.5rem,48rem)]">
          <DialogHeader>
            <DialogTitle>{open?.alt || "Image"}</DialogTitle>
          </DialogHeader>
          {open ? <img src={open.url} alt={open.alt || open.text} className="max-h-[70vh] w-full object-contain" /> : null}
        </DialogContent>
      </Dialog>
    </div>
  )
}
