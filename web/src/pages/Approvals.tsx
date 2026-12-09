import { useMemo, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { productName } from "../../../shared/brand"
import type { ApprovalView } from "../../../shared/approval-display"
import { ApprovalCard } from "@/components/approval-card"
import { Button } from "@/components/ui/button"
import { ErrorText, LoadingBlock, PageHeader } from "@/components/ui-bits"
import { serverPost } from "@/lib/api"
import { useAgentUseApprovals } from "@/lib/queries"
import { usePreviewLock } from "@/lib/task-actions"
import { cn, usePageTitle } from "@/lib/utils"
import { useWorkspace } from "@/lib/workspace"
import { toast } from "sonner"

const STATUSES = ["all", "pending", "approved", "declined"] as const
const KINDS = ["all", "task", "loop_step"] as const

function matches(row: ApprovalView, status: (typeof STATUSES)[number], kind: (typeof KINDS)[number]) {
  if (row.status === "revoked") return false
  if (status !== "all" && row.status !== status) return false
  if (kind !== "all" && row.kind !== kind) return false
  return true
}

export default function ApprovalsPage() {
  usePageTitle(`Approvals — ${productName}`)
  const { workspaceId } = useWorkspace()
  const locked = usePreviewLock()
  const qc = useQueryClient()
  const approvals = useAgentUseApprovals()
  const [status, setStatus] = useState<(typeof STATUSES)[number]>("all")
  const [kind, setKind] = useState<(typeof KINDS)[number]>("all")

  async function decide(id: string, decision: "approved" | "declined", reason?: string) {
    if (locked(decision === "approved" ? "Approving" : "Declining")) return
    try {
      await serverPost(`/workspaces/${workspaceId}/agent-use-approvals/${id}`, { decision, reason: reason ?? null })
      toast(decision === "approved" ? "Approved" : "Declined")
      await qc.invalidateQueries({ queryKey: ["agent-use-approvals"] })
      await qc.invalidateQueries({ queryKey: ["tasks"] })
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  const rows = useMemo(() => {
    const list = [...(approvals.data ?? [])].sort((left, right) => new Date(right.requested_at).getTime() - new Date(left.requested_at).getTime())
    return list.filter((row) => matches(row, status, kind))
  }, [approvals.data, status, kind])
  const waiting = rows.filter((row) => row.mine)
  const sent = rows.filter((row) => !row.mine)

  return (
    <div>
      <PageHeader title="Approvals" description="Who asked to use an assistant, and whether that owner said yes." />
      {approvals.isLoading ? <LoadingBlock /> : null}
      {approvals.error ? <ErrorText message={(approvals.error as Error).message} /> : null}
      <div className="mb-4 flex flex-col gap-2">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Status">
          {STATUSES.map((item) => (
            <Button key={item} variant={status === item ? "default" : "outline"} className="capitalize" aria-pressed={status === item} onClick={() => setStatus(item)}>
              {item}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Kind">
          {KINDS.map((item) => (
            <Button key={item} variant={kind === item ? "secondary" : "outline"} aria-pressed={kind === item} onClick={() => setKind(item)}>
              {item === "all" ? "All kinds" : item === "loop_step" ? "Loop step" : "Task"}
            </Button>
          ))}
        </div>
      </div>
      <section data-testid="waiting-on-you">
        <h2 className="text-sm font-medium">Waiting on you</h2>
        <p className="mt-1 text-sm text-muted-foreground">Newest first. Approve or decline stays on the card.</p>
        {waiting.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">Nothing is waiting on you in this filter.</p> : null}
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          {waiting.map((row) => (
            <ApprovalCard key={row.id} approval={row} onDecide={(id, decision, reason) => void decide(id, decision, reason)} />
          ))}
        </div>
      </section>
      <section className="mt-8" data-testid="waiting-on-approval">
        <h2 className="text-sm font-medium">Waiting on approval</h2>
        <p className="mt-1 text-sm text-muted-foreground">Requests you sent. The assistant's owner decides.</p>
        {sent.length === 0 ? <p className={cn("mt-3 text-sm text-muted-foreground")}>You have no requests in this filter.</p> : null}
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          {sent.map((row) => (
            <ApprovalCard key={row.id} approval={row} />
          ))}
        </div>
      </section>
    </div>
  )
}
