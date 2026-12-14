import { useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Field, Input } from "@/components/ui/input"
import { Select } from "@/components/ui/menu"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { serverPost } from "@/lib/api"
import { useIsDesktop } from "@/lib/media"
import { usePreviewLock } from "@/lib/task-actions"
import { usePaths, useWorkspace } from "@/lib/workspace"

export interface LibraryFolder {
  id: string
  parent_id: string | null
  name: string
  owner_user_id: string | null
  kind: string
}

export interface LibraryDocument {
  id: string
  title: string
  description?: string
  folder_id?: string | null
  version?: { summary?: string | null; token_count?: number | null } | null
  created_by_agent?: string | null
}

export function DocumentBrowser({ documents, folders }: { documents: LibraryDocument[]; folders: LibraryFolder[] }) {
  const paths = usePaths()
  const { workspaceId, userId } = useWorkspace()
  const desktop = useIsDesktop()
  const qc = useQueryClient()
  const locked = usePreviewLock()
  const [params, setParams] = useSearchParams()
  const current = params.get("folder")
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState("")
  const [moving, setMoving] = useState<LibraryDocument | null>(null)
  const [target, setTarget] = useState("root")
  const [busy, setBusy] = useState(false)
  const personal = folders.filter((folder) => folder.kind === "personal" && !folder.parent_id)
  const here = folders.find((folder) => folder.id === current) ?? null
  const children = folders.filter((folder) => (folder.parent_id ?? null) === (here?.id ?? null) && folder.kind !== "personal")
  const personalChildren = here?.kind === "personal" ? folders.filter((folder) => folder.parent_id === here.id) : []
  const shownFolders = here ? (here.kind === "personal" ? personalChildren : children) : [...personal, ...folders.filter((folder) => !folder.parent_id && folder.kind !== "personal")]
  const shownDocs = documents.filter((document) => (document.folder_id ?? null) === (here?.id ?? null))
  const crumbs: LibraryFolder[] = []
  let cursor = here
  const seen = new Set<string>()
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id)
    crumbs.unshift(cursor)
    cursor = folders.find((folder) => folder.id === cursor?.parent_id) ?? null
  }

  async function refresh() {
    await qc.invalidateQueries({ queryKey: ["knowledge", workspaceId] })
  }

  async function create() {
    if (locked("Creating a folder") || !name.trim()) return
    setBusy(true)
    try {
      await serverPost(`/workspaces/${workspaceId}/document-folders`, { name: name.trim(), parent_id: here?.id ?? null })
      setCreating(false)
      setName("")
      await refresh()
      toast("Folder created")
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function remove(folder: LibraryFolder) {
    if (locked("Deleting a folder")) return
    setBusy(true)
    try {
      await serverPost(`/workspaces/${workspaceId}/document-folders/${folder.id}/delete`, {})
      toast("Folder deleted")
      await refresh()
    } catch (error) {
      const message = (error as Error).message
      if (!message.includes("Move them up")) {
        toast.error(message)
        setBusy(false)
        return
      }
      if (!window.confirm(message)) {
        setBusy(false)
        return
      }
      try {
        await serverPost(`/workspaces/${workspaceId}/document-folders/${folder.id}/delete`, { confirm: true })
        toast("Folder deleted. Its contents moved up.")
        if (current === folder.id) setParams({})
        await refresh()
      } catch (again) {
        toast.error((again as Error).message)
      }
    } finally {
      setBusy(false)
    }
  }

  async function move() {
    if (!moving || locked("Moving a document")) return
    setBusy(true)
    try {
      await serverPost(`/workspaces/${workspaceId}/knowledge/${moving.id}/folder`, { folder_id: target === "root" ? null : target === "personal" ? personal[0]?.id ?? null : target })
      setMoving(null)
      await refresh()
      toast("Document moved")
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const moveOptions = [
    { value: "root", label: "Top of the library" },
    ...(personal[0] ? [{ value: "personal", label: "Personal" }] : []),
    ...folders.filter((folder) => folder.kind !== "personal").map((folder) => ({ value: folder.id, label: folder.name })),
  ]

  return (
    <div className="mb-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {here ? (
          <Button variant="outline" className="min-h-11" onClick={() => setParams(here.parent_id ? { folder: here.parent_id } : {})}>Back</Button>
        ) : null}
        <nav className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-sm" aria-label="Folders">
          <button type="button" className="min-h-11 underline" onClick={() => setParams({})}>Documents</button>
          {crumbs.map((crumb) => (
            <span key={crumb.id} className="flex items-center gap-1">
              <span className="text-muted-foreground">/</span>
              <button type="button" className="min-h-11 underline" onClick={() => setParams({ folder: crumb.id })}>{crumb.name}</button>
            </span>
          ))}
        </nav>
        <Button className="min-h-11" variant="outline" onClick={() => setCreating(true)}>New folder</Button>
      </div>
      <div className={desktop ? "grid gap-4 md:grid-cols-[16rem_1fr]" : "space-y-3"}>
        <ul className="space-y-2">
          {shownFolders.map((folder) => (
            <li key={folder.id} className="flex items-center gap-2">
              <button type="button" className="min-h-11 min-w-0 flex-1 rounded-md border px-3 text-left text-sm" onClick={() => setParams({ folder: folder.id })}>
                <span className="block truncate font-medium">{folder.name}</span>
                {folder.kind === "personal" && folder.owner_user_id === userId ? <span className="text-xs text-muted-foreground">Only you</span> : null}
              </button>
              {folder.kind !== "personal" || folder.parent_id ? (
                <Button variant="ghost" className="min-h-11 shrink-0" disabled={busy} onClick={() => void remove(folder)}>Delete</Button>
              ) : null}
            </li>
          ))}
        </ul>
        <ul className="space-y-2">
          {shownDocs.map((document) => (
            <li key={document.id} className="flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center">
              <Link to={paths.knowledgeDoc(document.id)} className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{document.title}</span>
                <span className="mt-1 block line-clamp-2 text-xs text-muted-foreground">{document.version?.summary}</span>
              </Link>
              <Button variant="outline" className="min-h-11 w-full sm:w-auto" onClick={() => { setMoving(document); setTarget(document.folder_id ?? "root") }}>Move</Button>
            </li>
          ))}
          {shownDocs.length === 0 ? <li className="text-sm text-muted-foreground">No documents in this folder.</li> : null}
        </ul>
      </div>
      <ResponsiveDialog open={creating} onOpenChange={setCreating} title="New folder" description={here ? `Inside ${here.name}.` : "At the top of the library."}>
        <div className="space-y-3">
          <Field label="Name">
            <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} />
          </Field>
          <Button className="w-full" disabled={busy} onClick={() => void create()}>Create folder</Button>
        </div>
      </ResponsiveDialog>
      <ResponsiveDialog open={Boolean(moving)} onOpenChange={(next) => !next && setMoving(null)} title="Move document" description={moving?.title ?? ""}>
        <div className="space-y-3">
          <Field label="Folder">
            <Select value={target} onValueChange={setTarget} options={moveOptions} />
          </Field>
          <Button className="w-full" disabled={busy} onClick={() => void move()}>Move</Button>
        </div>
      </ResponsiveDialog>
    </div>
  )
}
