import { useState } from "react"
import { Link, useParams } from "react-router-dom"
import { toast } from "sonner"
import { lineDiff } from "../../../shared/knowledge"
import { productName } from "../../../shared/brand"
import { MarkdownView } from "@/components/markdown-view"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/input"
import { ErrorText, LoadingBlock, PageHeader } from "@/components/ui-bits"
import { useKnowledgeDocument } from "@/lib/queries"
import { serverPost } from "@/lib/api"
import { usePreviewLock } from "@/lib/task-actions"
import { usePageTitle } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

const PLACE: Record<string, string> = { workspace: "Workspace", board: "Board", loop: "Loop", loop_step: "Loop step", task: "Task" }

function formatOf(version: object): string {
  const mime = "mime" in version && typeof version.mime === "string" ? version.mime : ""
  if (mime === "application/pdf") return "PDF"
  if (mime.includes("word")) return "Word"
  return "Markdown"
}

export default function KnowledgeDocumentPage() {
  const { documentId } = useParams()
  const paths = usePaths()
  const { workspaceId, demo } = useWorkspace()
  const locked = usePreviewLock()
  const query = useKnowledgeDocument(documentId)
  const [summary, setSummary] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState("")
  const document = query.data?.document
  const version = query.data?.version
  usePageTitle(document ? `${document.title} — ${productName}` : `Knowledge — ${productName}`)

  if (query.isLoading) return <LoadingBlock />
  if (!document || !version) return <ErrorText message="That document was not found." />
  const shownSummary = summary ?? version.summary
  const versions = query.data?.versions ?? []
  const current = versions.find((item) => item.status === "current") ?? version

  async function save() {
    if (locked("Saving a version")) return
    try {
      await serverPost(`/workspaces/${workspaceId}/knowledge/${document!.id}/versions`, { markdown: draft, summary: shownSummary })
      toast("Saved as the current version")
      setEditing(false)
      await query.refetch()
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  async function restore(markdown: string) {
    if (locked("Restoring a version")) return
    try {
      await serverPost(`/workspaces/${workspaceId}/knowledge/${document!.id}/versions`, { markdown })
      toast("Restored as a new current version")
      await query.refetch()
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  return (
    <div>
      <Link to={paths.documents} className="mb-3 inline-flex min-h-11 items-center text-sm text-muted-foreground">
        Knowledge
      </Link>
      <PageHeader title={document.title} description={document.description || "A knowledge document. Updating it changes every place that follows Latest."} />
      <div className="mb-4 flex flex-wrap gap-2 text-xs text-muted-foreground">
        <span className="rounded-full border px-2 py-0.5">{formatOf(version)}</span>
        <span>{version.token_count} tokens</span>
        <span>Version {version.version}</span>
        <span>{version.source}</span>
        {document.created_by_agent ? <span>Created by an assistant</span> : <span>Created by you</span>}
      </div>
      <section className="rounded-lg border p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-medium">Summary</h2>
          <span className="text-xs text-muted-foreground">{demo ? "A short reading of the headings and opening lines." : "Edit this if the reading is wrong."}</span>
        </div>
        <Textarea className="mt-2" value={shownSummary} onChange={(event) => setSummary(event.target.value)} maxLength={500} />
      </section>
      <section className="mt-4 rounded-lg border p-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-sm font-medium">Document</h2>
          <Button variant="outline" onClick={() => { setDraft(current.markdown); setEditing((open) => !open) }}>{editing ? "Close editor" : "Edit"}</Button>
        </div>
        {editing ? (
          <>
            <Textarea value={draft} onChange={(event) => setDraft(event.target.value)} className="min-h-48" />
            <Button className="mt-2" onClick={() => void save()}>Save version</Button>
          </>
        ) : (
          <MarkdownView content={current.markdown} />
        )}
      </section>
      <section className="mt-4">
        <h2 className="text-sm font-medium">Version history</h2>
        <div className="mt-2 space-y-3">
          {versions.map((item) => {
            const diff = lineDiff(current.markdown, item.markdown).filter((line) => line.kind !== "same")
            return (
              <article key={item.id} className="rounded-lg border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm">Version {item.version} · {item.status}{item.created_by_agent ? " · assistant" : ""}</div>
                  {item.status !== "current" && item.status !== "pending" ? <Button variant="outline" onClick={() => void restore(item.markdown)}>Restore</Button> : null}
                </div>
                {diff.length > 0 ? (
                  <pre className="mt-2 overflow-x-auto text-xs">
                    {diff.slice(0, 12).map((line, index) => (
                      <div key={`${item.id}-${index}`} className={line.kind === "add" ? "text-emerald-700" : "text-red-700"}>{line.kind === "add" ? "+ " : "− "}{line.text}</div>
                    ))}
                  </pre>
                ) : <p className="mt-2 text-xs text-muted-foreground">This is the current text.</p>}
              </article>
            )
          })}
        </div>
      </section>
      <section className="mt-4">
        <h2 className="text-sm font-medium">Used by</h2>
        <ul className="mt-2 space-y-2">
          {(query.data?.associations ?? []).map((item) => (
            <li key={item.id} className="rounded-lg border px-3 py-2 text-sm">
              {PLACE[item.entity_type] ?? item.entity_type} · {item.retrieval_mode === "always" ? "Always include" : "On demand"} · {item.pinned_version_id ? "Pinned" : "Latest"}
            </li>
          ))}
          {(query.data?.associations ?? []).length === 0 ? <li className="text-sm text-muted-foreground">Nothing references this yet.</li> : null}
        </ul>
      </section>
    </div>
  )
}
