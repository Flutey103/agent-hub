import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeft } from "lucide-react"
import { useState } from "react"
import { Link, useLocation, useNavigate, useParams } from "react-router-dom"
import { toast } from "sonner"
import { productName } from "../../../shared/brand"
import { CollapsibleBlock } from "@/components/collapsible-text"
import { InboxAttachments, type InboxChecklistItem } from "@/components/inbox-attachments"
import { InboxMarkdown } from "@/components/inbox-markdown"
import { selectedOptionsOnly } from "../../../shared/loop-output"
import { type OutputFileLink } from "@/components/output-files"
import { type ReviewImageSelect } from "@/components/image-select-review"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/input"
import { LoadingBlock } from "@/components/ui-bits"
import { serverSend } from "@/lib/api"
import { demoInboxOutput, demoLoops, demoRuns, demoTasks } from "@/lib/demo-data"
import { requestTaskChanges, usePreviewLock } from "@/lib/task-actions"
import { timeAgo } from "@/lib/types"
import { usePageTitle } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

interface OutputPayload {
  task_id: string
  title: string
  loop_name: string | null
  output: string
  at: string
  can_request_rework?: boolean
  files?: OutputFileLink[]
  image_selects?: ReviewImageSelect[]
  checklist?: InboxChecklistItem[]
}

function demoOutput(taskId: string): OutputPayload | null {
  const task = demoTasks.find((item) => item.id === taskId)
  const output = task?.result_summary?.trim() || task?.brief?.trim() || ""
  if (!task || !output) return null
  const run = demoRuns.find((item) => item.id === task.loop_run_id)
  const loop = demoLoops.find((item) => item.id === run?.loop_id)
  return {
    task_id: task.id,
    title: task.title,
    loop_name: loop?.name ?? null,
    output,
    at: task.completed_at || task.updated_at || task.created_at,
    can_request_rework: true,
    ...demoInboxOutput(task.id),
  }
}

export default function TaskOutputPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const paths = usePaths()
  const { workspaceId, demo } = useWorkspace()
  const qc = useQueryClient()
  const locked = usePreviewLock()
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)
  const query = useQuery({
    queryKey: ["task-output", workspaceId, id, demo],
    enabled: Boolean(id),
    queryFn: async (): Promise<OutputPayload | null> => {
      if (!id) return null
      if (demo) return demoOutput(id)
      try {
        return await serverSend<OutputPayload>("GET", `/workspaces/${workspaceId}/tasks/${id}/output`)
      } catch {
        return null
      }
    },
  })
  const output = query.data
  usePageTitle(output ? `${output.title} — ${productName}` : `Output — ${productName}`)
  const canReturn = location.key !== "default"

  function goBack() {
    if (canReturn) navigate(-1)
    else navigate(paths.inbox)
  }

  return (
    <div>
      <button type="button" className="mb-4 inline-flex min-h-11 items-center gap-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={goBack}>
        <ArrowLeft className="size-4" /> {canReturn ? "Back" : "Inbox"}
      </button>
      {query.isLoading ? <LoadingBlock /> : null}
      {!query.isLoading && !output ? (
        <div className="rounded-lg border border-dashed px-4 py-8">
          <h1 className="text-sm font-medium">This output is not available</h1>
          <p className="mt-1 text-sm text-muted-foreground">It may have been removed, or you are not in this workspace.</p>
          <Link className="mt-3 inline-flex min-h-11 items-center text-sm underline" to={paths.inbox}>Back to inbox</Link>
        </div>
      ) : null}
      {output ? (
        <article>
          {output.loop_name ? <p className="text-sm text-muted-foreground">{output.loop_name}</p> : null}
          <h1 className="text-lg font-semibold">{output.title}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{timeAgo(output.at)}</p>
          <div className="mt-4">
            <CollapsibleBlock source={selectedOptionsOnly(output.output)}>
              <InboxMarkdown source={selectedOptionsOnly(output.output)} />
            </CollapsibleBlock>
          </div>
          <InboxAttachments files={output.files} imageSelects={output.image_selects} checklist={output.checklist} />
          {output.can_request_rework ? <form
            className="mt-6 max-w-xl rounded-lg border p-4"
            onSubmit={(event) => {
              event.preventDefault()
              if (locked("Requesting rework") || !id) return
              setBusy(true)
              void requestTaskChanges(workspaceId, id, note)
                .then(async () => {
                  toast("Sent back to the assistant")
                  setNote("")
                  await qc.invalidateQueries({ queryKey: ["tasks"] })
                })
                .catch((reworkError: Error) => toast.error(reworkError.message))
                .finally(() => setBusy(false))
            }}
          >
            <h2 className="text-sm font-medium">Request rework</h2>
            <p className="mt-1 text-xs text-muted-foreground">The assistant does this step again. Later steps stay and are marked needs re-review.</p>
            <Textarea className="mt-3" value={note} onChange={(event) => setNote(event.target.value)} placeholder="What should change?" />
            <Button className="mt-3" type="submit" disabled={busy || !note.trim()}>Request rework</Button>
          </form> : null}
        </article>
      ) : null}
    </div>
  )
}
