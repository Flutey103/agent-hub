import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link } from "react-router-dom"
import { toast } from "sonner"
import { OUTPUT_LABEL, asKind, parseCsv, type OutputKind } from "../../../shared/loop-output"
import { CollapsibleBlock, CollapsibleText } from "@/components/collapsible-text"
import { MarkdownView } from "@/components/markdown-view"
import { Button } from "@/components/ui/button"
import { serverPost, serverSend } from "@/lib/api"
import { supabase } from "@/lib/supabase"
import { demoRunAttachments } from "@/lib/demo-data"
import { useIsDesktop } from "@/lib/media"
import { usePreviewLock } from "@/lib/task-actions"
import type { Task } from "@/lib/types"
import { useCanAdmin, usePaths, useWorkspace } from "@/lib/workspace"

interface OutputFile {
  id: string
  name: string
  loop_id?: string
  content_type?: string
  text_preview?: string | null
  url?: string
}

const sampleCsv = "Source,Note\nClinic mail,Shipped the Friday note\nVendor list,No change this week\n"

export function StepOutput({ task }: { task: Pick<Task, "id" | "title" | "status" | "loop_run_id" | "result_summary" | "expected_output" | "output_spec" | "stage_index"> }) {
  const kind = task.expected_output ? asKind(task.expected_output) : null
  const { workspaceId, demo } = useWorkspace()
  const paths = usePaths()
  const desktop = useIsDesktop()
  const canAdmin = useCanAdmin()
  const locked = usePreviewLock()
  const qc = useQueryClient()
  const [added, setAdded] = useState(false)
  const finished = task.status === "done" || task.status === "cancelled"
  const files = useQuery({
    queryKey: ["step-output-files", workspaceId, task.loop_run_id, task.stage_index, demo],
    enabled: Boolean(task.loop_run_id) && Boolean(kind),
    queryFn: async (): Promise<OutputFile[]> => {
      if (demo) {
        return demoRunAttachments
          .filter((file) => file.loop_run_id === task.loop_run_id && (task.stage_index == null || file.step_position === task.stage_index || file.step_position == null))
          .map((file) => ({ ...file, text_preview: file.name.endsWith(".csv") ? sampleCsv : file.name.endsWith(".md") ? "# Sample brief\n\nShort and plain." : null }))
      }
      const query = supabase.from("loop_files").select("id, name, loop_id, content_type, text_preview, step_position").eq("workspace_id", workspaceId).eq("loop_run_id", task.loop_run_id!)
      const { data, error } = await query
      if (error) throw new Error(error.message)
      return ((data ?? []) as OutputFile[]).filter((file) => task.stage_index == null || (file as { step_position?: number | null }).step_position == null || (file as { step_position?: number | null }).step_position === task.stage_index)
    },
  })
  if (!kind || !finished) return null
  const rows = files.data ?? []
  const summary = task.result_summary?.trim() ?? ""

  async function addBrief() {
    if (locked("Adding a brief to Knowledge") || !summary) return
    try {
      await serverPost(`/workspaces/${workspaceId}/knowledge`, { title: task.title, markdown: summary, source: "manual" })
      setAdded(true)
      await qc.invalidateQueries({ queryKey: ["knowledge"] })
      toast("Added to Knowledge")
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  async function addFile(file: OutputFile) {
    if (locked("Adding a document to Knowledge")) return
    try {
      await serverPost(`/workspaces/${workspaceId}/knowledge/promote`, { file_id: file.id, title: file.name })
      setAdded(true)
      toast("Added to Knowledge")
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  async function download(file: OutputFile) {
    if (demo || !file.id) {
      if (file.loop_id) window.location.assign(paths.loopFile(file.loop_id, file.id))
      return
    }
    try {
      const opened = await serverSend<{ file: { url?: string } }>("GET", `/workspaces/${workspaceId}/files/${file.id}`)
      if (opened.file.url) window.open(opened.file.url, "_blank", "noopener")
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  return (
    <section className="rounded-lg border p-4">
      <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{OUTPUT_LABEL[kind]}</h2>
      {kind === "brief" || summary ? (
        <div className="mt-3">
          {kind !== "brief" ? <h3 className="mb-1 text-sm font-medium">Brief</h3> : null}
          {summary ? (
            <CollapsibleBlock source={summary}>
              <MarkdownView content={summary} />
            </CollapsibleBlock>
          ) : <p className="text-sm text-muted-foreground">No written brief.</p>}
          {kind === "brief" && canAdmin && summary ? (
            <Button variant="outline" className="mt-3" disabled={added} onClick={() => void addBrief()}>{added ? "In Knowledge" : "Add to Knowledge"}</Button>
          ) : null}
        </div>
      ) : null}
      {rows.map((file) => (
        <FileBody key={file.id} file={file} kind={kind} desktop={desktop} canAdmin={canAdmin && kind !== "csv"} onDownload={() => void download(file)} onKnowledge={() => void addFile(file)} />
      ))}
    </section>
  )
}

function FileBody({
  file,
  kind,
  desktop,
  canAdmin,
  onDownload,
  onKnowledge,
}: {
  file: OutputFile
  kind: OutputKind
  desktop: boolean
  canAdmin: boolean
  onDownload: () => void
  onKnowledge: () => void
}) {
  const csv = file.content_type === "text/csv" || file.name.endsWith(".csv") ? parseCsv(file.text_preview || "").slice(0, 51) : []
  const pdf = file.content_type === "application/pdf" || kind === "pdf"
  return (
    <div className="mt-3 space-y-2">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="truncate text-sm font-medium">{file.name}</p>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <Button variant="outline" className="min-h-11" onClick={onDownload}>Download</Button>
          {canAdmin && kind !== "csv" && kind !== "checklist" ? <Button variant="outline" className="min-h-11" onClick={onKnowledge}>Add to Knowledge</Button> : null}
        </div>
      </div>
      {csv.length > 1 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr>{csv[0].map((cell) => <th key={cell} className="border-b px-2 py-1 font-medium">{cell}</th>)}</tr>
            </thead>
            <tbody>
              {csv.slice(1, 51).map((row, index) => (
                <tr key={index}>{row.map((cell, cellIndex) => <td key={cellIndex} className="border-b px-2 py-1">{cell}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {pdf && desktop && file.url ? <iframe title={file.name} src={file.url} className="h-96 w-full rounded-md border" /> : null}
      {pdf && !desktop ? <p className="text-sm text-muted-foreground">Open the download on this phone. The preview is on a wider screen.</p> : null}
      {(file.content_type?.includes("wordprocessingml") || kind === "docx") && file.text_preview ? (
        <CollapsibleText text={file.text_preview} className="text-sm text-muted-foreground" />
      ) : null}
    </div>
  )
}
