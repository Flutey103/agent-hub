import { useState } from "react"
import { X } from "lucide-react"

export interface ChecklistImage {
  url: string
  alt: string
}

/** Thumbnails for checklist images. Tap opens the picture, and swipe moves between the set. */
export function ChecklistThumbs({ images, label }: { images: ChecklistImage[]; label: string }) {
  const [open, setOpen] = useState<number | null>(null)
  if (!images.length) return null
  return (
    <>
      <div className="mt-2 flex flex-wrap gap-2">
        {images.map((image, index) => (
          <button
            key={`${image.url}-${index}`}
            type="button"
            className="size-16 overflow-hidden rounded-md border"
            onClick={() => setOpen(index)}
            aria-label={image.alt || `Image ${index + 1} for ${label}`}
          >
            <img src={image.url} alt={image.alt || label} loading="lazy" decoding="async" className="size-full object-cover" />
          </button>
        ))}
      </div>
      {open != null ? <ImageLightbox images={images} index={open} label={label} onClose={() => setOpen(null)} onIndex={setOpen} /> : null}
    </>
  )
}

function ImageLightbox({
  images,
  index,
  label,
  onClose,
  onIndex,
}: {
  images: ChecklistImage[]
  index: number
  label: string
  onClose: () => void
  onIndex: (index: number) => void
}) {
  const image = images[index] ?? images[0]
  const [startX, setStartX] = useState<number | null>(null)
  function move(step: number) {
    onIndex((index + step + images.length) % images.length)
  }
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black text-white" role="dialog" aria-modal="true" aria-label={image?.alt || label}>
      <div className="flex items-center justify-between px-2 py-2">
        <p className="min-w-0 truncate px-2 text-sm">{image?.alt || label}</p>
        <button type="button" className="inline-flex size-11 items-center justify-center rounded-md" onClick={onClose} aria-label="Close">
          <X className="size-5" />
        </button>
      </div>
      <div
        className="flex min-h-0 flex-1 items-center justify-center px-3"
        onPointerDown={(event) => setStartX(event.clientX)}
        onPointerUp={(event) => {
          if (startX == null || images.length < 2) return
          const delta = event.clientX - startX
          if (delta > 40) move(-1)
          else if (delta < -40) move(1)
          setStartX(null)
        }}
      >
        {image ? <img src={image.url} alt={image.alt || label} className="max-h-full max-w-full object-contain" /> : null}
      </div>
      {images.length > 1 ? (
        <div className="grid grid-cols-2 gap-2 p-3">
          <button type="button" className="min-h-11 rounded-md border border-white/40" onClick={() => move(-1)}>Previous</button>
          <button type="button" className="min-h-11 rounded-md border border-white/40" onClick={() => move(1)}>Next</button>
        </div>
      ) : <div className="h-4" />}
    </div>
  )
}
