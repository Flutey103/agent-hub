import { useQueryClient } from "@tanstack/react-query"
import { useMemo, useState } from "react"
import { Link, useNavigate, useSearchParams } from "react-router-dom"
import { toast } from "sonner"
import { productName } from "../../../shared/brand"
import { KNOWLEDGE_FILE_LIMIT } from "../../../shared/knowledge"
import { MarkdownView } from "@/components/markdown-view"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { Button } from "@/components/ui/button"
import { Field, Input, Textarea } from "@/components/ui/input"
import { EmptyState, ErrorText, LoadingBlock, PageHeader } from "@/components/ui-bits"
import { DesignSystemPanel } from "@/components/design-system-panel"
import { serverPost } from "@/lib/api"
import { useArtifacts, useDesignSystems, useFacts, useKnowledgeLibrary } from "@/lib/queries"
import { supabase } from "@/lib/supabase"
import { usePreviewLock } from "@/lib/task-actions"
import { timeAgo, type Artifact } from "@/lib/types"
import { usePageTitle } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

export default function KnowledgePage({ view }: { view: "design" | "documents" | "facts" }) {
  usePageTitle(`Knowledge — ${productName}`)
  const paths = usePaths()
  const tabs = [
    { id: "design" as const, label: "Design system", to: paths.knowledge },
    { id: "documents" as const, label: "Documents", to: paths.documents },
    { id: "facts" as const, label: "Facts", to: paths.facts },
  ]
  return (
    <div>
      <PageHeader
        title="Knowledge"
        description="A knowledge document is stored once and reused. Task attachments and loop files stay with the work that produced them. The design system is its own kind of knowledge."
        actions={<AddDocumentButton />}
      />
      <div className="mb-4 flex flex-wrap gap-2">
        {tabs.map((tab) => (
          <Button key={tab.id} variant={view === tab.id ? "secondary" : "outline"} asChild>
            <Link to={tab.to}>{tab.label}</Link>
          </Button>
        ))}
      </div>
      {view === "design" ? <DesignSystemPanel /> : view === "facts" ? <FactsScreen /> : <LibraryScreen />}
    </div>
  )
}

function LibraryScreen() {
  const paths = usePaths()
  const library = useKnowledgeLibrary()
  const systems = useDesignSystems()
  const [query, setQuery] = useState("")
  const [kind, setKind] = useState<"all" | "knowledge" | "design">("all")
  const [notes, setNotes] = useState(false)
  const needle = query.trim().toLowerCase()
  const documents = (library.data?.documents ?? []).filter((document) => `${document.title} ${document.description}`.toLowerCase().includes(needle))
  const designs = (systems.data ?? []).filter((system) => system.name.toLowerCase().includes(needle))
  if (notes) return <DocumentsScreen />
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search knowledge" aria-label="Search knowledge" className="max-w-sm" />
        {(["all", "knowledge", "design"] as const).map((item) => (
          <Button key={item} variant={kind === item ? "secondary" : "outline"} onClick={() => setKind(item)}>{item === "all" ? "All" : item === "knowledge" ? "Knowledge" : "Design system"}</Button>
        ))}
        <Button variant="ghost" onClick={() => setNotes(true)}>Older notes</Button>
      </div>
      {library.isLoading ? <LoadingBlock /> : null}
      {library.error ? <ErrorText message={(library.error as Error).message} /> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        {kind !== "design" ? documents.map((document) => (
          <Link key={document.id} to={paths.knowledgeDoc(document.id)} className="rounded-lg border p-3 hover:bg-accent">
            <div className="text-sm font-medium">{document.title}</div>
            <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{document.version?.summary}</p>
            <div className="mt-2 text-xs text-muted-foreground">{document.version?.token_count ?? 0} tokens · {document.created_by_agent ? "Assistant" : "You"}</div>
          </Link>
        )) : null}
        {kind !== "knowledge" ? designs.map((system) => (
          <Link key={system.id} to={paths.knowledge} className="rounded-lg border p-3 hover:bg-accent">
            <div className="text-sm font-medium">{system.name}</div>
            <p className="mt-1 text-xs text-muted-foreground">Design system{system.is_default ? " · default" : ""} · version {system.latest?.version ?? 0}</p>
          </Link>
        )) : null}
      </div>
      {documents.length === 0 && designs.length === 0 ? <p className="mt-4 text-sm text-muted-foreground">No documents match.</p> : null}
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
  const { workspaceId } = useWorkspace()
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
      const saved = await serverPost<{ id: string }>(`/workspaces/${workspaceId}/knowledge`, { title: title.trim(), markdown })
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
      <Button className="w-full sm:w-auto" onClick={() => setOpen(true)}>Add document</Button>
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

function DocumentsScreen() {
  const { workspaceId } = useWorkspace()
  const locked = usePreviewLock()
  const qc = useQueryClient()
  const artifacts = useArtifacts()
  const [params, setParams] = useSearchParams()
  const selectedKey = params.get("key")
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState("")
  const [newKey, setNewKey] = useState("")
  const [newTitle, setNewTitle] = useState("")
  const [query, setQuery] = useState("")

  const byKey = useMemo(() => {
    const map = new Map<string, Artifact[]>()
    for (const artifact of artifacts.data ?? []) map.set(artifact.key, [...(map.get(artifact.key) ?? []), artifact])
    for (const list of map.values()) list.sort((a, b) => b.version - a.version)
    return map
  }, [artifacts.data])
  const keys = [...byKey.keys()].filter((key) => {
    const latest = byKey.get(key)?.[0]
    const haystack = `${key} ${latest?.title ?? ""}`.toLowerCase()
    return haystack.includes(query.trim().toLowerCase())
  })
  const versions = selectedKey ? byKey.get(selectedKey) : undefined
  const latest = versions?.[0]
  const showDetail = Boolean(selectedKey) || editing

  async function save(key: string, title: string, content: string) {
    if (locked("Saving a document")) return
    const version = (byKey.get(key)?.[0]?.version ?? 0) + 1
    const { error } = await supabase.from("artifacts").insert({ workspace_id: workspaceId, key, version, title, kind: "markdown", content })
    if (error) {
      window.alert(error.message)
      return
    }
    await qc.invalidateQueries({ queryKey: ["artifacts"] })
    setEditing(false)
    setParams({ key })
    setNewKey("")
    setNewTitle("")
  }

  if (artifacts.isLoading) return <LoadingBlock />
  if (artifacts.error) return <ErrorText message={artifacts.error.message} />

  return (
    <div className="md:grid md:grid-cols-[16rem_minmax(0,1fr)] md:gap-6">
      <div className={showDetail ? "hidden md:block" : "block"}>
        <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search documents" aria-label="Search documents" />
        <div className="mt-3 space-y-2 rounded-lg border p-3">
          <Field label="New document">
            <Input value={newKey} onChange={(event) => setNewKey(event.target.value.trim())} placeholder="key, such as brand-voice" />
          </Field>
          <Field label="Title">
            <Input value={newTitle} onChange={(event) => setNewTitle(event.target.value)} />
          </Field>
          <Button
            className="w-full"
            disabled={!newKey || !newTitle}
            onClick={() => {
              setParams({})
              setDraft("")
              setEditing(true)
            }}
          >
            Write it
          </Button>
        </div>
        <div className="mt-3 flex flex-col gap-1">
          {keys.map((key) => {
            const current = byKey.get(key)?.[0]
            if (!current) return null
            return (
              <button
                key={key}
                type="button"
                className={`rounded-md px-2 py-2 text-left text-sm ${selectedKey === key ? "bg-accent" : ""}`}
                onClick={() => {
                  setParams({ key })
                  setEditing(false)
                }}
              >
                <div className="font-medium">{current.title}</div>
                <div className="text-xs text-muted-foreground">
                  {key} · v{current.version} · {timeAgo(current.created_at)}
                </div>
              </button>
            )
          })}
          {keys.length === 0 ? <p className="px-2 py-4 text-sm text-muted-foreground">No documents yet. Add one the assistants can read by key.</p> : null}
        </div>
      </div>
      <div className={showDetail ? "block" : "hidden md:block"}>
        <Button variant="ghost" className="mb-2 md:hidden" onClick={() => { setParams({}); setEditing(false) }}>
          All documents
        </Button>
        {editing ? (
          <div className="space-y-2 rounded-lg border p-3">
            <div className="text-sm font-medium">{latest ? `New version of ${latest.key}` : `${newTitle} (${newKey})`}</div>
            <Textarea className="min-h-64 font-mono" value={draft} onChange={(event) => setDraft(event.target.value)} />
            <div className="grid gap-2 sm:flex">
              <Button onClick={() => void save(latest?.key ?? newKey, latest?.title ?? newTitle, draft)}>Save as v{(latest?.version ?? 0) + 1}</Button>
              <Button variant="outline" onClick={() => setEditing(false)}>
                Discard
              </Button>
            </div>
          </div>
        ) : latest && versions ? (
          <article className="rounded-lg border p-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h2 className="font-medium">{latest.title}</h2>
                <p className="text-xs text-muted-foreground">
                  {latest.key} · v{latest.version} · {versions.length} version{versions.length === 1 ? "" : "s"}
                </p>
              </div>
              <Button
                variant="outline"
                onClick={() => {
                  setDraft(latest.content ?? "")
                  setEditing(true)
                }}
              >
                Edit as a new version
              </Button>
            </div>
            <div className="mt-4">
              <MarkdownView content={latest.content ?? ""} />
            </div>
            {versions[1] ? <VersionChanges previous={versions[1].content ?? ""} next={latest.content ?? ""} /> : null}
          </article>
        ) : (
          <EmptyState title="Pick a document" body="Agents read these by a stable key. Edit by saving a new version, so the old one stays." />
        )}
      </div>
    </div>
  )
}

function VersionChanges({ previous, next }: { previous: string; next: string }) {
  const previousLines = new Set(previous.split("\n"))
  const added = next.split("\n").filter((line) => line.trim() && !previousLines.has(line))
  if (added.length === 0) return null
  return (
    <div className="mt-4 border-t pt-3">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">New in this version</h3>
      <ul className="mt-2 space-y-1 text-sm">
        {added.slice(0, 12).map((line, index) => (
          <li key={index} className="overflow-wrap-anywhere rounded bg-emerald-500/10 px-2 py-1">
            {line}
          </li>
        ))}
      </ul>
    </div>
  )
}

function FactsScreen() {
  const { workspaceId } = useWorkspace()
  const locked = usePreviewLock()
  const qc = useQueryClient()
  const facts = useFacts()
  const [statement, setStatement] = useState("")
  const [source, setSource] = useState("")
  const [tags, setTags] = useState("")
  const [query, setQuery] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function add() {
    if (locked("Recording a fact")) return
    setBusy(true)
    setError(null)
    const { error: insertError } = await supabase.from("facts").insert({
      workspace_id: workspaceId,
      statement: statement.trim(),
      source_url: source.trim() || null,
      tags: tags.split(",").map((tag) => tag.trim()).filter(Boolean),
    })
    setBusy(false)
    if (insertError) {
      setError(insertError.message)
      return
    }
    setStatement("")
    setSource("")
    setTags("")
    await qc.invalidateQueries({ queryKey: ["facts"] })
  }

  if (facts.isLoading) return <LoadingBlock />
  if (facts.error) return <ErrorText message={facts.error.message} />
  const needle = query.trim().toLowerCase()
  const rows = (facts.data ?? []).filter((fact) => `${fact.statement} ${fact.tags.join(" ")}`.toLowerCase().includes(needle))

  return (
    <div className="space-y-4">
      <form
        className="space-y-3 rounded-lg border p-4"
        onSubmit={(event) => {
          event.preventDefault()
          void add()
        }}
      >
        <Field label="Fact">
          <Textarea value={statement} onChange={(event) => setStatement(event.target.value)} required placeholder="A single sourced statement" />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Source URL" hint="Optional">
            <Input value={source} onChange={(event) => setSource(event.target.value)} placeholder="https://" />
          </Field>
          <Field label="Tags" hint="Comma separated">
            <Input value={tags} onChange={(event) => setTags(event.target.value)} placeholder="pricing, brand" />
          </Field>
        </div>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <Button type="submit" disabled={busy || !statement.trim()}>
          {busy ? "Saving…" : "Record fact"}
        </Button>
      </form>
      <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search facts" aria-label="Search facts" />
      {rows.length === 0 ? (
        <EmptyState title="No facts yet" body="Record a statement the assistants should be able to look up later." />
      ) : (
        <ul className="space-y-2">
          {rows.map((fact) => (
            <li key={fact.id} className="rounded-lg border p-3">
              <p className="text-sm">{fact.statement}</p>
              <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                {fact.source_url ? (
                  <a className="underline" href={fact.source_url} target="_blank" rel="noreferrer">
                    Source
                  </a>
                ) : null}
                {fact.tags.map((tag) => (
                  <span key={tag}>{tag}</span>
                ))}
                <span>{timeAgo(fact.created_at)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
