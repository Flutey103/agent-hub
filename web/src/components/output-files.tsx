import { FileImage, FileText, FileType } from "lucide-react"
import { Link } from "react-router-dom"
import { usePaths } from "@/lib/workspace"

export interface OutputFileLink {
  id: string
  name: string
  content_type: string
  size_bytes?: number
  url: string
  step_position?: number | null
}

function label(contentType: string): { text: string; icon: "pdf" | "image" | "text" } {
  if (contentType === "application/pdf") return { text: "PDF", icon: "pdf" }
  if (contentType.includes("word") || contentType.includes("officedocument")) return { text: "Word", icon: "text" }
  if (contentType === "text/csv") return { text: "CSV", icon: "text" }
  if (contentType.startsWith("image/")) return { text: "Image", icon: "image" }
  return { text: "File", icon: "text" }
}

function sizeLabel(bytes?: number): string {
  if (!bytes) return ""
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function OutputFiles({ files }: { files: OutputFileLink[] }) {
  const paths = usePaths()
  if (!files.length) return null
  return (
    <section className="mt-4 border-t pt-3">
      <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Attachments</h2>
      <ul className="mt-2 space-y-2">
        {files.map((file) => {
          const kind = label(file.content_type)
          const Icon = kind.icon === "image" ? FileImage : kind.icon === "pdf" ? FileType : FileText
          const meta = [kind.text, sizeLabel(file.size_bytes), file.step_position != null ? `Step ${file.step_position + 1}` : ""].filter(Boolean).join(" · ")
          const image = file.content_type.startsWith("image/")
          return (
            <li key={file.id} className="flex flex-col gap-2 rounded-md border p-2">
              {image ? (
                <a href={file.url} target="_blank" rel="noopener noreferrer" className="block overflow-hidden rounded-md">
                  <img src={file.url} alt={file.name} className="max-h-64 w-full object-contain" />
                </a>
              ) : null}
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <Link to={paths.file(file.id)} className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-md px-1">
                  <span className="inline-flex size-10 shrink-0 items-center justify-center rounded bg-muted text-muted-foreground">
                    <Icon className="size-5" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{file.name}</span>
                    <span className="block text-xs text-muted-foreground">{meta}</span>
                  </span>
                </Link>
                <a className="inline-flex min-h-11 items-center justify-center rounded-md border px-3 text-sm" href={file.url} target="_blank" rel="noopener noreferrer">Download</a>
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
