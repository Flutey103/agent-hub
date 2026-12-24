import { useState } from "react"
import { ChecklistThumbs } from "@/components/checklist-images"
import { CollapsibleText } from "@/components/collapsible-text"
import { type ReviewImageSelect } from "@/components/image-select-review"
import { OutputFiles, type OutputFileLink } from "@/components/output-files"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"

export interface InboxChecklistItem {
  id: string
  title: string
  body?: string
  note?: string | null
  selected?: boolean | null
  images?: { url: string; alt: string }[]
}

/** Read-only images and documents that belong with a finished review result. */
export function InboxAttachments({ files = [], imageSelects = [], checklist = [] }: {
  files?: OutputFileLink[]
  imageSelects?: ReviewImageSelect[]
  checklist?: InboxChecklistItem[]
}) {
  const picks = checklist.filter((item) => item.title || (item.images?.length ?? 0) > 0)
  if (!files.length && !imageSelects.length && !picks.length) return null
  return (
    <div className="space-y-4">
      {imageSelects.length ? <ImageSelectResult items={imageSelects} /> : null}
      {picks.length ? <ChecklistResult items={picks} /> : null}
      <OutputFiles files={files} />
    </div>
  )
}

function ImageSelectResult({ items }: { items: ReviewImageSelect[] }) {
  const [openId, setOpenId] = useState<string | null>(null)
  const open = items.find((item) => item.id === openId) ?? null
  const picked = items.filter((item) => item.selected).length
  return (
    <section className="mt-4 border-t pt-3" aria-label="Image selects">
      <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Image selects</h2>
      <p className="mt-1 text-sm text-muted-foreground">{picked} of {items.length} included.</p>
      <ul className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        {items.map((item) => (
          <li key={item.id} className="rounded-md border p-2">
            <button type="button" className="block w-full overflow-hidden rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setOpenId(item.id)} aria-label={`Open full image: ${item.alt || item.text}`}>
              <img src={item.url} alt={item.alt || item.text} className="aspect-square w-full object-cover" />
            </button>
            <CollapsibleText text={item.text} className="mt-2 text-sm" />
            <p className="mt-2 text-sm text-muted-foreground">{item.selected ? "Included" : "Not included"}</p>
            {item.comment ? <CollapsibleText text={item.comment} className="mt-1 text-sm text-muted-foreground" /> : null}
          </li>
        ))}
      </ul>
      <Dialog open={Boolean(open)} onOpenChange={(next) => !next && setOpenId(null)}>
        <DialogContent className="w-[min(100%-1.5rem,48rem)]">
          <DialogHeader>
            <DialogTitle>{open?.alt || "Image"}</DialogTitle>
          </DialogHeader>
          {open ? <img src={open.url} alt={open.alt || open.text} className="max-h-[70vh] w-full object-contain" /> : null}
        </DialogContent>
      </Dialog>
    </section>
  )
}

function ChecklistResult({ items }: { items: InboxChecklistItem[] }) {
  return (
    <section className="mt-4 border-t pt-3" aria-label="Checklist">
      <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Checklist</h2>
      <ul className="mt-3 space-y-3">
        {items.map((item) => (
          <li key={item.id} className="rounded-md border p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="text-sm font-medium">{item.title}</div>
              <span className="text-xs text-muted-foreground">{item.selected === true ? "Included" : item.selected === false ? "Not included" : ""}</span>
            </div>
            {item.body ? <CollapsibleText text={item.body} className="mt-1 text-sm" /> : null}
            {item.note ? <CollapsibleText text={`Note: ${item.note}`} className="mt-1 text-xs text-muted-foreground" /> : null}
            <ChecklistThumbs images={item.images ?? []} label={item.title} />
          </li>
        ))}
      </ul>
    </section>
  )
}
