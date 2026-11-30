import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState, type MouseEvent } from "react"
import { Link, useParams } from "react-router-dom"
import { toast } from "sonner"
import { productName } from "../../../shared/brand"
import { MarkdownView } from "@/components/markdown-view"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/input"
import { LoadingBlock } from "@/components/ui-bits"
import { serverPost, serverSend } from "@/lib/api"
import { demoFileComments, sampleBrief, sampleSketch } from "@/lib/demo-data"
import { useAgents } from "@/lib/queries"
import { usePreviewLock } from "@/lib/task-actions"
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

interface ViewComment {
  id: string
  parent_id: string | null
  body: string
  anchor: Anchor
  author: string
  open: boolean
}

interface LiveFile {
  id: string
  name: string
  content_type: string
  size_bytes: number
  text_preview: string | null
  preview_truncated: boolean
  created_by_agent: { id: string; name: string } | null
  url: string
  expires_at: string
  kind: "loop" | "board"
  loop_id: string | null
  loop_name: string | null
  step_position: number | null
  board_task_title: string | null
}

interface ApiComment {
  id: string
  parent_id: string | null
  body: string
  anchor: Anchor
  created_by_user: string | null
  created_by_agent: string | null
  open: boolean
}

const samples: Record<string, { name: string; contentType: string; text?: string; url?: string; note: string }> = {
  "file-md": { name: "briefing-sample.md", contentType: "text/markdown", text: sampleBrief, note: "Sample markdown. This is not a real brief." },
  "file-img": { name: "sketch-sample.svg", contentType: "image/svg+xml", url: sampleSketch, note: "Sample image. Pins and comments below are examples." },
  "file-pdf": { name: "brief-sample.pdf", contentType: "application/pdf", url: "/sample-brief.pdf", note: "Sample PDF. This is not a real document." },
  "file-board": { name: "questionnaire-sample.md", contentType: "text/markdown", text: sampleBrief, note: "Sample file on a board task. This is not a real questionnaire." },
}

function isTextType(contentType: string): boolean {
  return contentType.startsWith("text/") || contentType === "application/json"
}

export default function FileViewPage() {
  const { id, fileId } = useParams()
  const paths = usePaths()
  const { demo, workspaceId } = useWorkspace()
  const locked = usePreviewLock()
  const agents = useAgents()
  const qc = useQueryClient()
  const sample = demo ? samples[fileId ?? ""] : undefined
  const live = useQuery({
    queryKey: ["workspace-file", workspaceId, fileId],
    enabled: !demo && Boolean(fileId),
    queryFn: () => serverSend<{ file: LiveFile }>("GET", `/workspaces/${workspaceId}/files/${fileId}`),
    refetchInterval: (query) => {
      const expires = query.state.data?.file.expires_at
      if (!expires) return false
      return Math.max(15_000, new Date(expires).getTime() - Date.now() - 20_000)
    },
  })
  const commentsQuery = useQuery({
    queryKey: ["file-comments", workspaceId, fileId],
    enabled: !demo && Boolean(fileId) && live.isSuccess,
    queryFn: () => serverSend<{ comments: ApiComment[] }>("GET", `/workspaces/${workspaceId}/files/${fileId}/comments`),
  })
  const file = live.data?.file
  const [text, setText] = useState<string | null>(sample?.text ?? null)
  const [sampleComments, setSampleComments] = useState<ViewComment[]>(demoFileComments.filter((item) => item.file_id === fileId) as ViewComment[])
  const [zoom, setZoom] = useState(1)
  const [draft, setDraft] = useState("")
  const [anchor, setAnchor] = useState<Anchor | null>(null)
  const [lineStart, setLineStart] = useState<number | null>(null)
  const [page, setPage] = useState(1)
  const [replyTo, setReplyTo] = useState<string | null>(null)
  const [active, setActive] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const name = sample?.name ?? file?.name ?? "File"
  usePageTitle(`${name} — ${productName}`)

  useEffect(() => {
    const first = (sample ? sampleComments : (commentsQuery.data?.comments ?? [])).find((item) => !item.parent_id)
    if (first) setActive((current) => current ?? first.id)
  }, [commentsQuery.data, sample, sampleComments])

  useEffect(() => {
    if (sample) {
      setText(sample.text ?? null)
      return
    }
    if (!file) return
    if (!isTextType(file.content_type)) {
      setText(null)
      return
    }
    if (file.text_preview && !file.preview_truncated) {
      setText(file.text_preview)
      return
    }
    let cancelled = false
    void fetch(file.url)
      .then((response) => (response.ok ? response.text() : Promise.reject(new Error("preview"))))
      .then((body) => {
        if (!cancelled) setText(body)
      })
      .catch(() => {
        if (!cancelled) setText(file.text_preview)
      })
    return () => {
      cancelled = true
    }
  }, [file, sample])

  const contentType = sample?.contentType ?? file?.content_type ?? ""
  const url = sample?.url ?? file?.url
  const comments: ViewComment[] = sample
    ? sampleComments
    : (commentsQuery.data?.comments ?? []).map((comment) => ({
        id: comment.id,
        parent_id: comment.parent_id,
        body: comment.body,
        anchor: comment.anchor,
        open: comment.open,
        author: comment.created_by_agent
          ? (agents.data ?? []).find((agent) => agent.id === comment.created_by_agent)?.name ?? file?.created_by_agent?.name ?? "Assistant"
          : "You",
      }))
  const roots = comments.filter((item) => !item.parent_id)
  const lines = (text ?? "").split("\n")
  const image = contentType.startsWith("image/")
  const textual = isTextType(contentType)
  const pdf = contentType === "application/pdf"

  async function addComment() {
    const body = draft.trim()
    if (!body || !fileId) return
    if (sample) {
      const parent = replyTo
      const next: ViewComment = {
        id: `local-${sampleComments.length}`,
        parent_id: parent,
        body: parent ? body : `${body} (sample)`,
        anchor: parent ? { type: "reply" } : (anchor ?? { type: "file" }),
        author: "You (sample)",
        open: !parent,
      }
      setSampleComments((current) => [...current, next])
      setDraft("")
      setReplyTo(null)
      setAnchor(null)
      if (!parent) setActive(next.id)
      toast("Sample comment added")
      return
    }
    setBusy(true)
    try {
      await serverPost(`/workspaces/${workspaceId}/files/${fileId}/comments`, {
        body,
        parent_id: replyTo,
        anchor: replyTo ? { type: "reply" } : (anchor ?? { type: "file" }),
      })
      await qc.invalidateQueries({ queryKey: ["file-comments", workspaceId, fileId] })
      setDraft("")
      setReplyTo(null)
      setAnchor(null)
      toast(replyTo ? "Reply added" : "Comment added")
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function resolve(comment: ViewComment) {
    if (sample) {
      setSampleComments((current) => current.map((item) => (item.id === comment.id ? { ...item, open: !item.open } : item)))
      return
    }
    setBusy(true)
    try {
      await serverPost(`/workspaces/${workspaceId}/comments/${comment.id}/resolve`, { resolved: comment.open })
      await qc.invalidateQueries({ queryKey: ["file-comments", workspaceId, fileId] })
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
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

  if (!sample && live.isLoading) return <LoadingBlock />
  if (!sample && (live.isError || !file)) return <p className="text-sm text-muted-foreground">File not found.</p>

  const onBoard = file?.kind === "board" || fileId === "file-board"
  const back = onBoard ? paths.board : paths.loop(file?.loop_id || id || "")
  const backLabel = onBoard ? "Back to the board" : "Back to the loop"
  const context = sample
    ? sample.note
    : file?.kind === "board"
      ? `${file.board_task_title ?? "Board task"}${file.created_by_agent ? ` · ${file.created_by_agent.name}` : ""}`
      : `${file?.loop_name ?? "Loop"}${file?.step_position != null ? ` · step ${file.step_position + 1}` : ""}${file?.created_by_agent ? ` · ${file.created_by_agent.name}` : ""}`

  async function promote() {
    if (!fileId || locked("Promoting a file to knowledge")) return
    try {
      await serverPost(`/workspaces/${workspaceId}/knowledge/promote`, { file_id: fileId, title: name })
      toast("Added to knowledge")
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  return (
    <div>
      <Link to={onBoard || id || file?.loop_id ? back : paths.loops} className="mb-3 inline-flex min-h-11 items-center text-sm text-muted-foreground">
        {onBoard || id || file?.loop_id ? backLabel : "Loops"}
      </Link>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="truncate text-lg font-semibold">{name}</h1>
          <p className="text-xs text-muted-foreground">{context}</p>
        </div>
        <Button variant="outline" onClick={() => void promote()}>Promote to knowledge</Button>
        {url ? (
          <Button variant="outline" asChild>
            <a href={url} download={name}>
              Download
            </a>
          </Button>
        ) : null}
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 rounded-lg border p-3">
          {image && url ? (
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
                  <img src={url} alt={name} className="w-full cursor-crosshair" onClick={pinImage} onError={() => void live.refetch()} />
                  {roots
                    .filter((item) => item.anchor.type === "point" || item.anchor.type === "region")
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
          {textual && text != null ? (
            <div className="space-y-4">
              {contentType === "text/markdown" ? (
                <div className="rounded-md bg-muted/50 p-3">
                  <MarkdownView content={text} />
                </div>
              ) : null}
              {contentType === "text/csv" ? <CsvTable text={text} /> : null}
              {contentType === "application/json" ? <pre className="overflow-auto rounded-md bg-muted/50 p-3 text-xs whitespace-pre-wrap">{formatJson(text)}</pre> : null}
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
          {pdf && url ? (
            <div>
              <iframe title={name} src={url} className="h-[70vh] w-full rounded-md border" />
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <label className="text-sm">
                  Page
                  <input
                    type="number"
                    min={1}
                    value={page}
                    onChange={(event) => setPage(Math.max(1, Number(event.target.value) || 1))}
                    className="ml-2 h-11 w-20 rounded-md border bg-background px-2"
                  />
                </label>
                <Button
                  variant="outline"
                  onClick={() => {
                    setAnchor({ type: "page", page })
                    setReplyTo(null)
                  }}
                >
                  Comment on this page
                </Button>
              </div>
            </div>
          ) : null}
          {!image && !textual && !pdf ? <p className="text-sm text-muted-foreground">This file opens with Download.</p> : null}
        </div>
        <aside className="space-y-3">
          <h2 className="text-sm font-medium">Comments</h2>
          {roots.length === 0 ? <p className="text-sm text-muted-foreground">No comments yet.</p> : null}
          {roots.map((root) => (
            <article key={root.id} className={cn("rounded-lg border p-3", active === root.id && "border-foreground")}>
              <button type="button" className="w-full text-left" onClick={() => setActive(root.id)}>
                <div className="text-xs text-muted-foreground">
                  {root.author} · {root.open ? "Open" : "Resolved"}
                  {root.anchor.type === "page" ? ` · page ${root.anchor.page}` : ""}
                  {root.anchor.type === "lines" ? ` · lines ${root.anchor.start}–${root.anchor.end}` : ""}
                </div>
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
                <Button variant="outline" className="px-3" disabled={busy} onClick={() => setReplyTo(root.id)}>
                  Reply
                </Button>
                <Button variant="ghost" className="px-3" disabled={busy} onClick={() => void resolve(root)}>
                  {root.open ? "Resolve" : "Reopen"}
                </Button>
              </div>
            </article>
          ))}
          <Textarea value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={replyTo ? "Reply" : anchor ? "Comment on the selection" : "Comment on the file"} />
          <Button className="w-full" disabled={busy} onClick={() => void addComment()}>
            Add comment
          </Button>
        </aside>
      </div>
    </div>
  )
}

function formatJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return text
  }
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
                <td key={cellIndex} className="px-2 py-2">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
