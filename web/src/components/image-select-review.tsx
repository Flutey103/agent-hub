import { useState } from "react"
import { CollapsibleText } from "@/components/collapsible-text"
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
  selected?: boolean
}

export function ImageSelectReview({
  items,
  busy,
  reviewing,
  onRework,
  onApprove,
  pick = "multi",
}: {
  items: ReviewImageSelect[]
  busy?: boolean
  reviewing?: boolean
  pick?: "multi" | "single" | "vote"
  onRework?: (comments: { id: string; comment: string }[]) => void
  onApprove?: (selectedIds: string[]) => void
}) {
  const [comments, setComments] = useState<Record<string, string>>(() => Object.fromEntries(items.map((item) => [item.id, item.comment ?? ""])))
  const [picked, setPicked] = useState<Record<string, boolean>>(() => Object.fromEntries(items.map((item) => [item.id, item.selected === true])))
  const [openId, setOpenId] = useState<string | null>(null)
  const open = items.find((item) => item.id === openId) ?? null
  const ready = items.some((item) => (comments[item.id] ?? "").trim())
  const selectedIds = items.filter((item) => picked[item.id]).map((item) => item.id)
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{pick === "single" ? "Pick exactly one image to progress. A comment is sent back only for the images you write on." : "Check the images that should progress. Leave the others unchecked. A comment is sent back only for the images you write on."}</p>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {items.map((item) => (
          <li key={item.id} className="rounded-md border p-2">
            <button type="button" className="block w-full overflow-hidden rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setOpenId(item.id)} aria-label={`Open full image: ${item.alt || item.text}`}>
              <img src={item.url} alt={item.alt || item.text} className="aspect-square w-full object-cover" />
            </button>
            <CollapsibleText text={item.text} className="mt-2 text-sm" />
            {reviewing ? (
              <label className="mt-2 flex min-h-11 items-center gap-3 text-sm">
                <input
                  type={pick === "single" ? "radio" : "checkbox"}
                  name={pick === "single" ? "image-select-one" : undefined}
                  className="size-5 shrink-0"
                  checked={Boolean(picked[item.id])}
                  onChange={(event) => setPicked((current) => {
                    if (pick === "single") return Object.fromEntries(items.map((row) => [row.id, row.id === item.id]))
                    return { ...current, [item.id]: event.target.checked }
                  })}
                  aria-label={`Include ${item.text}`}
                />
                {pick === "single" ? "Pick this one" : "Include this one"}
              </label>
            ) : item.selected ? <p className="mt-2 text-sm text-muted-foreground">Included</p> : <p className="mt-2 text-sm text-muted-foreground">Not included</p>}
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
          <Button type="button" className="w-full" disabled={busy || selectedIds.length === 0 || (pick === "single" && selectedIds.length !== 1)} onClick={() => onApprove?.(selectedIds)}>{pick === "single" ? "Approve this image" : "Approve selected"}</Button>
        </div>
      ) : <p className="text-sm text-muted-foreground">Only an assigned reviewer can choose which images progress.</p>}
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
