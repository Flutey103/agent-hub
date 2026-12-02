import { useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { serverPost, serverSend } from "@/lib/api"
import { demoRunAttachments } from "@/lib/demo-data"
import { supabase } from "@/lib/supabase"
import { useKnowledgeLibrary } from "@/lib/queries"
import { usePreviewLock } from "@/lib/task-actions"
import type { Task } from "@/lib/types"
import { useCanAdmin, usePaths, useWorkspace } from "@/lib/workspace"
import { Link } from "react-router-dom"

interface LoopFile {
  id: string
  name: string
  loop_id: string
  content_type?: string | null
  storage_path?: string | null
}

export function TaskDocuments({ task }: { task: Task }) {
  const { workspaceId, demo } = useWorkspace()
  const paths = usePaths()
  const canAdmin = useCanAdmin()
  const locked = usePreviewLock()
  const qc = useQueryClient()
  const knowledge = useKnowledgeLibrary()
  const finished = task.status === "done" || task.status === "cancelled"
  const files = useQuery({
    queryKey: ["task-loop-files", workspaceId, task.loop_run_id, demo],
    enabled: finished && Boolean(task.loop_run_id),
    queryFn: async (): Promise<LoopFile[]> => {
      if (!task.loop_run_id) return []
      if (demo) return demoRunAttachments.filter((file) => file.loop_run_id === task.loop_run_id)
      const { data, error } = await supabase.from("loop_files").select("id, name, loop_id, content_type, storage_path").eq("workspace_id", workspaceId).eq("loop_run_id", task.loop_run_id)
      if (error) throw new Error(error.message)
      return (data ?? []) as LoopFile[]
    },
  })
  if (!finished || task.expected_output) return null
  const documents = knowledge.data?.documents ?? []
  const attached = (task.input_document_ids ?? [])
    .map((id) => documents.find((document) => document.id === id))
    .filter((document): document is NonNullable<typeof document> => Boolean(document))
  const rows = files.data ?? []
  if (!rows.length && !attached.length) return null

  function knowledgeFor(name: string, path?: string | null) {
    return documents.find((document) => {
      const filename = document.version?.filename
      if (filename && filename === name) return true
      return Boolean(path && filename && path.endsWith(filename))
    })
  }

  async function addToKnowledge(file: LoopFile) {
    if (locked("Adding a document to Knowledge")) return
    try {
      await serverPost(`/workspaces/${workspaceId}/knowledge/promote`, { file_id: file.id, title: file.name })
      await qc.invalidateQueries({ queryKey: ["knowledge"] })
      toast("Added to Knowledge")
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  async function download(file: LoopFile) {
    if (demo) {
      window.location.assign(paths.loopFile(file.loop_id, file.id))
      return
    }
    try {
      const opened = await serverSend<{ file: { url?: string; name: string } }>("GET", `/workspaces/${workspaceId}/files/${file.id}`)
      if (opened.file.url) window.open(opened.file.url, "_blank", "noopener")
      else window.location.assign(paths.loopFile(file.loop_id, file.id))
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  return (
    <section className="rounded-lg border p-4">
      <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Documents</h2>
      <ul className="mt-3 space-y-2">
        {attached.map((document) => (
          <li key={document.id} className="flex flex-col gap-2 rounded-md border px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">{document.title}</div>
              <p className="text-xs text-muted-foreground">Attached knowledge · {document.version?.status === "pending" ? "Waiting for approval" : "In Knowledge"}</p>
            </div>
            <Button variant="outline" className="w-full sm:w-auto" asChild>
              <Link to={paths.knowledgeDoc(document.id)}>Open</Link>
            </Button>
          </li>
        ))}
        {rows.map((file) => {
          const known = knowledgeFor(file.name, file.storage_path)
          return (
            <li key={file.id} className="flex flex-col gap-2 rounded-md border px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">{file.name}</div>
                <p className="text-xs text-muted-foreground">{known ? (known.version?.status === "pending" ? "Waiting for approval" : "In Knowledge") : "From this loop"}</p>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:flex">
                <Button variant="outline" className="min-h-11" asChild>
                  <Link to={paths.loopFile(file.loop_id, file.id)}>Open</Link>
                </Button>
                <Button variant="outline" className="min-h-11" onClick={() => void download(file)}>Download</Button>
                {known ? (
                  <Button variant="outline" className="col-span-2 min-h-11 sm:col-span-1" asChild>
                    <Link to={paths.knowledgeDoc(known.id)}>{known.version?.status === "pending" ? "Waiting for approval" : "In Knowledge"}</Link>
                  </Button>
                ) : canAdmin ? (
                  <Button variant="outline" className="col-span-2 min-h-11 sm:col-span-1" onClick={() => void addToKnowledge(file)}>Add to Knowledge</Button>
                ) : null}
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
