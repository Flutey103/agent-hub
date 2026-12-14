import { useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { toast } from "sonner"
import { productName } from "../../../shared/brand"
import { KNOWLEDGE_FILE_LIMIT } from "../../../shared/knowledge"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { Button } from "@/components/ui/button"
import { Field, Input, Textarea } from "@/components/ui/input"
import { ErrorText, LoadingBlock, PageHeader } from "@/components/ui-bits"
import { DocumentBrowser } from "@/components/document-folders"
import { DesignSystemPanel } from "@/components/design-system-panel"
import { GeneralSections } from "@/components/general-sections"
import { serverPost } from "@/lib/api"
import { useKnowledgeLibrary } from "@/lib/queries"
import { usePreviewLock } from "@/lib/task-actions"
import { usePageTitle } from "@/lib/utils"
import { useCanAdmin, usePaths, useWorkspace } from "@/lib/workspace"

export default function KnowledgePage({ view }: { view: "design" | "documents" | "general" }) {
  usePageTitle(`Knowledge — ${productName}`)
  const paths = usePaths()
  const tabs = [
    { id: "design" as const, label: "Design systems", to: paths.knowledge },
    { id: "documents" as const, label: "Documents", to: paths.documents },
    { id: "general" as const, label: "General", to: paths.general },
  ]
  return (
    <div>
      <PageHeader
        title="Knowledge"
        description="Documents are stored once and reused. General is for short text such as company information and instructions. The design system stays its own kind of knowledge."
        actions={<AddDocumentButton />}
      />
      <div className="mb-4 flex flex-wrap gap-2">
        {tabs.map((tab) => (
          <Button key={tab.id} variant={view === tab.id ? "secondary" : "outline"} asChild>
            <Link to={tab.to}>{tab.label}</Link>
          </Button>
        ))}
      </div>
      {view === "design" ? <DesignSystemPanel /> : view === "general" ? <GeneralSections /> : <LibraryScreen />}
    </div>
  )
}

function LibraryScreen() {
  const library = useKnowledgeLibrary()
  const [query, setQuery] = useState("")
  const needle = query.trim().toLowerCase()
  const documents = (library.data?.documents ?? []).filter((document) => document.kind !== "general" && `${document.title} ${document.description}`.toLowerCase().includes(needle))
  const folders = (library.data?.folders ?? []).filter((folder) => folder.kind !== "design")
  return (
    <div>
      <div className="mb-3">
        <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search documents" aria-label="Search documents" className="min-h-11 w-full max-w-sm" />
      </div>
      {library.isLoading ? <LoadingBlock /> : null}
      {library.error ? <ErrorText message={(library.error as Error).message} /> : null}
      <DocumentBrowser documents={documents} folders={folders} />
      {documents.length === 0 ? <p className="mt-4 text-sm text-muted-foreground">No documents match.</p> : null}
    </div>
  )
}

const WORD = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

function fileMime(file: File): string {
  if (file.type === "application/pdf" || file.type === "text/plain" || file.type === "text/markdown" || file.type === WORD) return file.type
  const name = file.name.toLowerCase()
  if (name.endsWith(".pdf")) return "application/pdf"
  if (name.endsWith(".docx")) return WORD
  if (name.endsWith(".md")) return "text/markdown"
  if (name.endsWith(".txt")) return "text/plain"
  return file.type
}

function toBase64(bytes: Uint8Array): string {
  let binary = ""
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  return btoa(binary)
}

function AddDocumentButton() {
  const canAdmin = useCanAdmin()
  const { workspaceId } = useWorkspace()
  const personalOnly = !canAdmin
  const paths = usePaths()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const locked = usePreviewLock()
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<"choose" | "write" | "upload">("choose")
  const [title, setTitle] = useState("")
  const [markdown, setMarkdown] = useState("")
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  function close(next: boolean) {
    setOpen(next)
    if (!next) {
      setMode("choose")
      setTitle("")
      setMarkdown("")
      setFile(null)
      setError(null)
    }
  }

  async function finish(saved: { id: string }) {
    await qc.invalidateQueries({ queryKey: ["knowledge"] })
    toast("Document added")
    close(false)
    navigate(paths.knowledgeDoc(saved.id))
  }

  async function write() {
    if (locked("Adding a document")) return
    if (!title.trim() || !markdown.trim()) {
      setError("Add a title and some text.")
      return
    }
    setBusy(true)
    setError(null)
    try {
      const saved = await serverPost<{ id: string }>(`/workspaces/${workspaceId}/knowledge`, { title: title.trim(), markdown, folder_id: personalOnly ? "personal" : null })
      await finish(saved)
    } catch (writeError) {
      setError((writeError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function upload() {
    if (locked("Adding a document")) return
    if (!file) {
      setError("Choose a PDF, Word, Markdown, or text file.")
      return
    }
    const mime = fileMime(file)
    if (!["application/pdf", "text/plain", "text/markdown", WORD].includes(mime)) {
      setError("Upload a PDF, a Word document, Markdown, or a text file.")
      return
    }
    if (file.size > KNOWLEDGE_FILE_LIMIT) {
      setError("Files must be 3 MB or smaller.")
      return
    }
    setBusy(true)
    setError(null)
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const saved = await serverPost<{ id: string }>(`/workspaces/${workspaceId}/knowledge/upload`, {
        title: title.trim() || file.name.replace(/\.[^.]+$/, ""),
        filename: file.name,
        media_type: mime,
        content_base64: toBase64(bytes),
      })
      await finish(saved)
    } catch (uploadError) {
      setError((uploadError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button className="w-full sm:w-auto" onClick={() => { setMode(personalOnly ? "write" : "choose"); setOpen(true) }}>Add document</Button>
      <ResponsiveDialog open={open} onOpenChange={close} title="Add document" description="Upload a file or write Markdown. It is stored once and can be used from many places.">
        {mode === "choose" ? (
          <div className="grid gap-2">
            <Button className="w-full" onClick={() => { setError(null); setMode("upload") }}>Upload a file</Button>
            <Button className="w-full" variant="outline" onClick={() => { setError(null); setMode("write") }}>Write Markdown</Button>
          </div>
        ) : null}
        {mode === "upload" ? (
          <div className="space-y-3">
            <Field label="Title">
              <Input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Optional. The file name is used if you leave this blank." maxLength={200} />
            </Field>
            <Field label="File">
              <Input type="file" accept=".pdf,.docx,.md,.txt,application/pdf,text/plain,text/markdown,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={(event) => { setFile(event.target.files?.[0] ?? null); setError(null) }} />
            </Field>
            <p className="text-xs text-muted-foreground">PDF, Word, Markdown, or text. 3 MB or smaller.</p>
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            <div className="grid gap-2 sm:grid-cols-2">
              <Button variant="outline" onClick={() => setMode("choose")}>Back</Button>
              <Button disabled={busy} onClick={() => void upload()}>{busy ? "Adding…" : "Add document"}</Button>
            </div>
          </div>
        ) : null}
        {mode === "write" ? (
          <div className="space-y-3">
            <Field label="Title">
              <Input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} />
            </Field>
            <Field label="Markdown">
              <Textarea value={markdown} onChange={(event) => setMarkdown(event.target.value)} className="min-h-40" placeholder="Write the document" />
            </Field>
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            <div className="grid gap-2 sm:grid-cols-2">
              <Button variant="outline" onClick={() => setMode("choose")}>Back</Button>
              <Button disabled={busy} onClick={() => void write()}>{busy ? "Adding…" : "Add document"}</Button>
            </div>
          </div>
        ) : null}
      </ResponsiveDialog>
    </>
  )
}
