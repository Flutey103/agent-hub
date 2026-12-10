import { useQuery } from "@tanstack/react-query"
import { ArrowLeft } from "lucide-react"
import { Link, useLocation, useNavigate, useParams } from "react-router-dom"
import { productName } from "../../../shared/brand"
import { InboxMarkdown } from "@/components/inbox-markdown"
import { LoadingBlock } from "@/components/ui-bits"
import { serverSend } from "@/lib/api"
import { demoLoops, demoRuns, demoTasks } from "@/lib/demo-data"
import { timeAgo } from "@/lib/types"
import { usePageTitle } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

interface OutputPayload {
  task_id: string
  title: string
  loop_name: string | null
  output: string
  at: string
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
  }
}

export default function TaskOutputPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const paths = usePaths()
  const { workspaceId, demo } = useWorkspace()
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
            <InboxMarkdown source={output.output} />
          </div>
        </article>
      ) : null}
    </div>
  )
}
