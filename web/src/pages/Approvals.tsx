import { useQueryClient } from "@tanstack/react-query"
import { productName } from "../../../shared/brand"
import { Button } from "@/components/ui/button"
import { ErrorText, LoadingBlock, PageHeader } from "@/components/ui-bits"
import { serverPost } from "@/lib/api"
import { useAgentUseApprovals } from "@/lib/queries"
import { usePreviewLock } from "@/lib/task-actions"
import { usePageTitle } from "@/lib/utils"
import { useWorkspace } from "@/lib/workspace"
import { toast } from "sonner"

export default function ApprovalsPage() {
  usePageTitle(`Approvals — ${productName}`)
  const { workspaceId, demo } = useWorkspace()
  const locked = usePreviewLock()
  const qc = useQueryClient()
  const approvals = useAgentUseApprovals()

  async function decide(id: string, decision: "approved" | "declined") {
    if (locked(decision === "approved" ? "Approving" : "Declining")) return
    try {
      await serverPost(`/workspaces/${workspaceId}/agent-use-approvals/${id}`, { decision })
      toast(decision === "approved" ? "Approved" : "Declined")
      await qc.invalidateQueries({ queryKey: ["agent-use-approvals"] })
      await qc.invalidateQueries({ queryKey: ["tasks"] })
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  if (approvals.isLoading) return <LoadingBlock />
  if (approvals.error) return <ErrorText message={approvals.error.message} />
  const rows = approvals.data ?? []
  const pending = rows.filter((row) => row.mine && row.status === "pending")
  const mine = rows.filter((row) => !row.mine)

  return (
    <div className="space-y-6">
      <PageHeader title="Approvals" description="When someone assigns your assistant, or a loop step uses it, you approve that here. Nothing is emailed." />
      <section className="space-y-3">
        <h2 className="font-medium">Waiting on you</h2>
        {pending.length === 0 ? <p className="text-sm text-muted-foreground">Nothing is waiting on you.</p> : null}
        <ul className="space-y-3">
          {pending.map((row) => (
            <li key={row.id} className="space-y-3 rounded-lg border p-4">
              <div className="min-w-0">
                <p className="text-sm font-medium">{row.title}</p>
                <p className="mt-1 text-xs text-muted-foreground">{row.kind === "loop_step" ? "Loop step" : "Task"} · {row.agent_name}</p>
                <p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">{row.instructions}</p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button className="w-full sm:w-auto" disabled={demo} onClick={() => void decide(row.id, "approved")}>Approve</Button>
                <Button variant="outline" className="w-full sm:w-auto" disabled={demo} onClick={() => void decide(row.id, "declined")}>Decline</Button>
              </div>
            </li>
          ))}
        </ul>
      </section>
      <section className="space-y-3">
        <h2 className="font-medium">Requests you sent</h2>
        {mine.length === 0 ? <p className="text-sm text-muted-foreground">You have not asked to use someone else's assistant.</p> : null}
        <ul className="space-y-2">
          {mine.map((row) => (
            <li key={row.id} className="rounded-lg border p-4">
              <p className="text-sm font-medium">{row.title}</p>
              <p className="mt-1 text-xs text-muted-foreground">{row.agent_name} · {row.status}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
