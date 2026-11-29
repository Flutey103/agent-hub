import { useState, type MouseEvent } from "react"
import { Link, useParams } from "react-router-dom"
import { toast } from "sonner"
import { productName } from "../../../shared/brand"
import { MarkdownView } from "@/components/markdown-view"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/input"
import { demoFileComments, sampleBrief, sampleSketch } from "@/lib/demo-data"
import { usePageTitle } from "@/lib/utils"
import { cn } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

interface Anchor {
  type: string
  x?: number
  y?: number
  width?: number
  height?: number
  start?: number
  end?: number
  page?: number
}

interface Comment {
  id: string
  file_id: string
  parent_id: string | null
  body: string
  anchor: Anchor
  author: string
  open: boolean
}

const files: Record<string, { name: string; contentType: string; text?: string; url?: string }> = {
  "file-md": { name: "briefing-sample.md", contentType: "text/markdown", text: sampleBrief },
  "file-img": { name: "sketch-sample.svg", contentType: "image/svg+xml", url: sampleSketch },
}

export default function FileViewPage() {
  const { id, fileId } = useParams()
  const paths = usePaths()
  const { demo } = useWorkspace()
  const file = files[fileId ?? ""]
  usePageTitle(`${file?.name ?? "File"} — ${productName}`)
  const [comments, setComments] = useState<Comment[]>(demoFileComments.filter((item) => item.file_id === fileId) as Comment[])
  const [zoom, setZoom] = useState(1)
  const [draft, setDraft] = useState("")
  const [anchor, setAnchor] = useState<Anchor | null>(null)
  const [lineStart, setLineStart] = useState<number | null>(null)
  const [replyTo, setReplyTo] = useState<string | null>(null)
  const [active, setActive] = useState<string | null>(comments.find((item) => !item.parent_id)?.id ?? null)

  if (!file) return <p className="text-sm text-muted-foreground">File not found.</p>
  const roots = comments.filter((item) => !item.parent_id)
  const lines = (file.text ?? "").split("\n")
  const image = file.contentType.startsWith("image/")
  const text = Boolean(file.text)

  function addComment() {
    const body = draft.trim()
    if (!body) return
    if (!demo) {
      toast("Comments on live files save from a signed-in workspace.")
      return
    }
    const parent = replyTo
    const next: Comment = {
      id: `local-${comments.length}`,
      file_id: fileId ?? "",
      parent_id: parent,
      body: parent ? body : `${body} (sample)`,
      anchor: parent ? { type: "reply" } : (anchor ?? { type: "file" }),
      author: "You (sample)",
      open: !parent,
    }
    setComments((current) => [...current, next])
    setDraft("")
    setReplyTo(null)
    setAnchor(null)
    if (!parent) setActive(next.id)
    toast("Sample comment added")
  }

  function pinImage(event: MouseEvent<HTMLImageElement>) {
    const box = event.currentTarget.getBoundingClientRect()
    const x = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width))
    const y = Math.min(1, Math.max(0, (event.clientY - box.top) / box.height))
    setAnchor({ type: "point", x, y })
    setReplyTo(null)
    setActive(null)
  }

  function pickLine(line: number) {
    if (lineStart === null) {
      setLineStart(line)
      setAnchor({ type: "lines", start: line, end: line })
      return
    }
    const start = Math.min(lineStart, line)
    const end = Math.max(lineStart, line)
    setAnchor({ type: "lines", start, end })
    setLineStart(null)
  }

  return (
    <div>
      <Link to={id ? paths.loop(id) : paths.loops} className="mb-3 inline-flex min-h-11 items-center text-sm text-muted-foreground">
        Back to the loop
      </Link>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold">{file.name}</h1>
          <p className="text-xs text-muted-foreground">Sample file. Pins and comments below are examples.</p>
        </div>
        {file.url ? (
          <Button variant="outline" asChild>
            <a href={file.url} download={file.name}>
              Download
            </a>
          </Button>
        ) : null}
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 rounded-lg border p-3">
          {image && file.url ? (
            <div>
              <div className="mb-2 flex gap-2">
                <Button variant="outline" className="px-3" onClick={() => setZoom((value) => Math.max(1, value - 0.5))}>
                  Zoom out
                </Button>
                <Button variant="outline" className="px-3" onClick={() => setZoom((value) => Math.min(3, value + 0.5))}>
                  Zoom in
                </Button>
              </div>
              <div className="overflow-auto">
                <div className="relative inline-block" style={{ width: `${zoom * 100}%` }}>
                  <img src={file.url} alt={file.name} className="w-full cursor-crosshair" onClick={pinImage} />
                  {roots
                    .filter((item) => item.anchor.type === "point")
                    .map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        aria-label={item.body}
                        onClick={() => setActive(item.id)}
                        className={cn("absolute size-11 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white", active === item.id ? "bg-foreground" : "bg-amber-500")}
                        style={{ left: `${(item.anchor.x ?? 0) * 100}%`, top: `${(item.anchor.y ?? 0) * 100}%` }}
                      />
                    ))}
                  {anchor?.type === "point" ? (
                    <span className="absolute size-11 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-dashed border-foreground" style={{ left: `${anchor.x! * 100}%`, top: `${anchor.y! * 100}%` }} />
                  ) : null}
                </div>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">Tap the image to drop a pin, then write a comment.</p>
            </div>
          ) : null}
          {text ? (
            <div className="space-y-4">
              {file.contentType === "text/markdown" ? (
                <div className="rounded-md bg-muted/50 p-3">
                  <MarkdownView content={file.text ?? ""} />
                </div>
              ) : null}
              {file.contentType === "text/csv" ? <CsvTable text={file.text ?? ""} /> : null}
              <ol className="overflow-auto rounded-md border font-mono text-xs">
                {lines.map((line, index) => {
                  const number = index + 1
                  const marked = roots.some((item) => item.anchor.type === "lines" && number >= (item.anchor.start ?? 0) && number <= (item.anchor.end ?? 0) && item.id === active)
                  const chosen = anchor?.type === "lines" && number >= (anchor.start ?? 0) && number <= (anchor.end ?? 0)
                  return (
                    <li key={number}>
                      <button type="button" onClick={() => pickLine(number)} className={cn("flex min-h-11 w-full gap-3 px-2 text-left", (marked || chosen) && "bg-amber-100 dark:bg-amber-950")}>
                        <span className="w-6 shrink-0 text-muted-foreground">{number}</span>
                        <span className="whitespace-pre-wrap">{line || " "}</span>
                      </button>
                    </li>
                  )
                })}
              </ol>
              <p className="text-xs text-muted-foreground">Tap a line, then another, to comment on that range.</p>
            </div>
          ) : null}
          {file.contentType === "application/pdf" && file.url ? <iframe title={file.name} src={file.url} className="h-[70vh] w-full rounded-md border" /> : null}
        </div>
        <aside className="space-y-3">
          <h2 className="text-sm font-medium">Comments</h2>
          {roots.map((root) => (
            <article key={root.id} className={cn("rounded-lg border p-3", active === root.id && "border-foreground")}>
              <button type="button" className="w-full text-left" onClick={() => setActive(root.id)}>
                <div className="text-xs text-muted-foreground">{root.author} · {root.open ? "Open" : "Resolved"}</div>
                <p className="mt-1 text-sm">{root.body}</p>
              </button>
              {comments
                .filter((item) => item.parent_id === root.id)
                .map((reply) => (
                  <p key={reply.id} className="mt-2 border-l-2 pl-2 text-sm">
                    <span className="text-xs text-muted-foreground">{reply.author}</span>
                    <br />
                    {reply.body}
                  </p>
                ))}
              <div className="mt-2 flex gap-2">
                <Button variant="outline" className="px-3" onClick={() => setReplyTo(root.id)}>
                  Reply
                </Button>
                <Button
                  variant="ghost"
                  className="px-3"
                  onClick={() => setComments((current) => current.map((item) => (item.id === root.id ? { ...item, open: !item.open } : item)))}
                >
                  {root.open ? "Resolve" : "Reopen"}
                </Button>
              </div>
            </article>
          ))}
          <Textarea value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={replyTo ? "Reply" : anchor ? "Comment on the pin" : "Comment on the file"} />
          <Button className="w-full" onClick={addComment}>
            Add comment
          </Button>
        </aside>
      </div>
    </div>
  )
}

function CsvTable({ text }: { text: string }) {
  const rows = text.trim().split("\n").map((line) => line.split(","))
  return (
    <div className="overflow-auto">
      <table className="w-full text-left text-sm">
        <tbody>
          {rows.map((row, index) => (
            <tr key={index} className="border-b">
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className="px-2 py-2">{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
