import { useMemo, useState } from "react"
import { Input } from "@/components/ui/input"
import { useKnowledgeLibrary } from "@/lib/queries"

export function approvedKnowledgeDocuments(documents: { id: string; title: string; description?: string; kind?: string; version?: { status?: string; filename?: string | null; mime?: string } | null }[]) {
  return documents.filter((document) => (document.kind ?? "document") === "document" && document.version?.status === "current")
}

export function DocumentPicker({ selected, onChange }: { selected: string[]; onChange: (ids: string[]) => void }) {
  const library = useKnowledgeLibrary()
  const [query, setQuery] = useState("")
  const documents = useMemo(() => approvedKnowledgeDocuments(library.data?.documents ?? []), [library.data?.documents])
  const needle = query.trim().toLowerCase()
  const shown = documents.filter((document) => {
    if (!needle) return true
    const filename = document.version?.filename ?? ""
    return `${document.title} ${document.description ?? ""} ${filename}`.toLowerCase().includes(needle)
  })

  function toggle(id: string) {
    onChange(selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id])
  }

  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">Attach documents</legend>
      <p className="text-xs text-muted-foreground">Approved documents from Knowledge. Search by title or file name.</p>
      <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search documents" aria-label="Search documents" />
      <div className="grid max-h-64 gap-2 overflow-y-auto">
        {shown.map((document) => (
          <button
            key={document.id}
            type="button"
            aria-pressed={selected.includes(document.id)}
            onClick={() => toggle(document.id)}
            className={`min-h-11 rounded-md border px-3 text-left text-sm ${selected.includes(document.id) ? "border-foreground" : ""}`}
          >
            <span className="block font-medium">{document.title}</span>
            {document.version?.filename ? <span className="block truncate text-xs text-muted-foreground">{document.version.filename}</span> : null}
          </button>
        ))}
        {shown.length === 0 ? <p className="px-1 py-3 text-sm text-muted-foreground">{documents.length === 0 ? "No approved documents yet." : "No documents match."}</p> : null}
      </div>
    </fieldset>
  )
}
