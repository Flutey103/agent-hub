import { useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { toast } from "sonner"
import { alwaysTokenTotal } from "../../../shared/knowledge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { approvedKnowledgeDocuments } from "@/components/document-picker"
import { useKnowledgeLibrary } from "@/lib/queries"
import { serverPost } from "@/lib/api"
import { usePreviewLock } from "@/lib/task-actions"
import { usePaths, useWorkspace } from "@/lib/workspace"

const PLACE: Record<string, string> = { workspace: "Workspace", board: "Board", loop: "Loop", loop_step: "Step", task: "Task" }

export function KnowledgeLinks({
  entityType,
  entityId,
  inherit,
  title = "Attached knowledge",
}: {
  entityType: "workspace" | "board" | "loop" | "loop_step" | "task"
  entityId: string
  inherit?: ("workspace" | "board")[]
  title?: string
}) {
  const paths = usePaths()
  const { workspaceId } = useWorkspace()
  const locked = usePreviewLock()
  const library = useKnowledgeLibrary()
  const [pick, setPick] = useState(false)
  const documents = library.data?.documents ?? []
  const [query, setQuery] = useState("")
  const attachable = useMemo(() => approvedKnowledgeDocuments(documents), [documents])
  const needle = query.trim().toLowerCase()
  const shown = attachable.filter((document) => !needle || `${document.title} ${document.description ?? ""} ${document.version?.filename ?? ""}`.toLowerCase().includes(needle))
  const associations = library.data?.associations ?? []
  const mine = associations.filter((item) => item.entity_type === entityType && item.entity_id === entityId)
  const inherited = associations.filter((item) => inherit?.includes(item.entity_type as "workspace" | "board"))
  const tokens = alwaysTokenTotal(mine.map((item) => ({ retrievalMode: item.retrieval_mode, tokenCount: documents.find((document) => document.id === item.document_id)?.version?.token_count ?? 0 })))
  const inheritedTokens = alwaysTokenTotal(inherited.map((item) => ({ retrievalMode: item.retrieval_mode, tokenCount: documents.find((document) => document.id === item.document_id)?.version?.token_count ?? 0 })))

  async function attach(documentId: string, mode: "always" | "on_demand") {
    if (locked("Attaching knowledge")) return
    try {
      await serverPost(`/workspaces/${workspaceId}/knowledge/associations`, { document_id: documentId, entity_type: entityType, entity_id: entityId, retrieval_mode: mode })
      toast("Attached")
      setPick(false)
      await library.refetch()
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  async function setMode(documentId: string, mode: "always" | "on_demand", pinned: string | null) {
    if (locked("Changing knowledge")) return
    try {
      await serverPost(`/workspaces/${workspaceId}/knowledge/associations`, { document_id: documentId, entity_type: entityType, entity_id: entityId, retrieval_mode: mode, pinned_version_id: pinned })
      await library.refetch()
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  return (
    <section className="rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">{title}</h2>
        <span className="text-xs text-muted-foreground">Always include · {tokens + inheritedTokens} tokens</span>
      </div>
      <ul className="mt-3 space-y-2">
        {mine.map((item) => {
          const document = documents.find((entry) => entry.id === item.document_id)
          if (!document) return null
          return (
            <li key={item.id} className="rounded-md border px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link className="text-sm font-medium underline-offset-4 hover:underline" to={paths.knowledgeDoc(document.id)}>{document.title}</Link>
                <span className="text-xs text-muted-foreground">{document.version?.mime?.includes("pdf") ? "PDF" : "Markdown"} · {document.version?.token_count ?? 0} tokens</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button variant={item.retrieval_mode === "always" ? "secondary" : "outline"} onClick={() => void setMode(document.id, "always", item.pinned_version_id)}>Always include</Button>
                <Button variant={item.retrieval_mode === "on_demand" ? "secondary" : "outline"} onClick={() => void setMode(document.id, "on_demand", item.pinned_version_id)}>On demand</Button>
                <Button variant="ghost" onClick={() => void setMode(document.id, item.retrieval_mode, item.pinned_version_id ? null : document.version?.id ?? null)}>{item.pinned_version_id ? "Pinned" : "Latest"}</Button>
              </div>
            </li>
          )
        })}
        {mine.length === 0 ? <li className="text-sm text-muted-foreground">Nothing is attached here yet.</li> : null}
      </ul>
      {inherit ? (
        <div className="mt-4">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Inherited</h3>
          <ul className="mt-2 space-y-1">
            {inherited.map((item) => {
              const document = documents.find((entry) => entry.id === item.document_id)
              if (!document) return null
              return <li key={item.id} className="text-sm text-muted-foreground">{document.title} · {PLACE[item.entity_type]} · {item.retrieval_mode === "always" ? "Always include" : "On demand"} · {document.version?.token_count ?? 0} tokens</li>
            })}
            {inherited.length === 0 ? <li className="text-sm text-muted-foreground">No workspace or board knowledge is inherited.</li> : null}
          </ul>
        </div>
      ) : null}
      <Button className="mt-3" variant="outline" onClick={() => setPick((open) => !open)}>Attach documents</Button>
      {pick ? (
        <div className="mt-2 space-y-2">
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search documents" aria-label="Search documents" />
          <ul className="max-h-64 space-y-1 overflow-y-auto">
            {shown.map((document) => (
              <li key={document.id}>
                <button type="button" className="min-h-11 w-full rounded-md px-2 text-left text-sm hover:bg-accent" onClick={() => void attach(document.id, "on_demand")}>{document.title}</button>
              </li>
            ))}
            {shown.length === 0 ? <li className="px-2 py-3 text-sm text-muted-foreground">{attachable.length === 0 ? "No approved documents yet." : "No documents match."}</li> : null}
          </ul>
        </div>
      ) : null}
    </section>
  )
}
