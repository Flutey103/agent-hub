import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { toast } from "sonner"
import { formatAskedAt, textSnippet, type ApprovalPerson, type ApprovalView } from "../../../shared/approval-display"
import { AgentAvatar } from "@/components/agent-avatar"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/input"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { serverPost } from "@/lib/api"
import { useAgentUseApprovals } from "@/lib/queries"
import { usePreviewLock } from "@/lib/task-actions"
import { cn } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

function initials(name: string) {
  const parts = name.trim().split(/\s+/).slice(0, 2)
  return parts.map((part) => part[0]?.toUpperCase() ?? "").join("") || "?"
}

function PersonFace({ person }: { person: ApprovalPerson }) {
  return (
    <Avatar className="size-9 bg-muted text-xs">
      {person.avatar_url ? <AvatarImage src={person.avatar_url} alt="" /> : null}
      <AvatarFallback className="bg-muted text-xs font-medium">{initials(person.name)}</AvatarFallback>
    </Avatar>
  )
}

function When({ iso }: { iso: string }) {
  const when = formatAskedAt(iso)
  return (
    <span className="text-xs text-muted-foreground">
      <time dateTime={iso}>{when.absolute}</time>
      <span> · {when.relative}</span>
    </span>
  )
}

const STATUS_STYLE = {
  pending: "bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-100",
  approved: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100",
  declined: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-100",
  revoked: "bg-muted text-muted-foreground",
} as const

export function approvalContextLine(approval: ApprovalView): string {
  const when = formatAskedAt(approval.requested_at)
  const kind = approval.kind === "loop_step" ? "Loop step" : "Task"
  const who = approval.mine ? `${approval.requester.name} asked` : `Waiting on ${approval.owner.name}`
  return `${kind} · ${approval.agent.name} · ${who} · ${when.absolute} · ${when.relative}`
}

export function loopApprovalLine(rows: ApprovalView[], step: { title: string; use_approval_id?: string | null }, loopId?: string): string | null {
  const gate = rows.find((item) => step.use_approval_id && item.id === step.use_approval_id)
    ?? rows.find((item) => item.kind === "loop_step" && item.loop != null && item.loop.id === loopId && item.loop.step_title === step.title && item.status !== "revoked")
  if (!gate) return null
  const notes = ["Approving covers every run until the step is edited."]
  if (gate.reapproval && gate.status === "pending") notes.push("Step was edited, so it needs approving again.")
  if (gate.decline_reason) notes.push(`Reason: ${gate.decline_reason}`)
  if (gate.decider && gate.decided_at) {
    const decided = formatAskedAt(gate.decided_at)
    notes.push(`${gate.status === "approved" ? "Approved" : "Declined"} by ${gate.decider.name} · ${decided.absolute} · ${decided.relative}`)
  }
  return `${approvalContextLine(gate)}. ${notes.join(" ")}`
}

export function ApprovalCard({
  approval,
  compact = false,
  onDecide,
}: {
  approval: ApprovalView
  compact?: boolean
  onDecide?: (id: string, decision: "approved" | "declined", reason?: string) => void
}) {
  const paths = usePaths()
  const [reasonOpen, setReasonOpen] = useState(false)
  const [reason, setReason] = useState("")
  const kind = approval.kind === "loop_step" ? "Loop step" : "Task"
  const brief = approval.task?.brief || textSnippet(approval.instructions)
  const stepText = approval.loop?.instructions || textSnippet(approval.instructions)
  const canDecide = Boolean(onDecide) && approval.mine && approval.status === "pending"

  return (
    <article className="flex min-w-0 flex-col rounded-lg border bg-card p-3 shadow-sm" data-kind={approval.kind} data-status={approval.status}>
      <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <PersonFace person={approval.requester} />
          <div className="min-w-0">
            <p className="text-sm font-medium">{approval.requester.name}</p>
            {approval.requester.email ? <p className="break-all text-xs text-muted-foreground">{approval.requester.email}</p> : null}
          </div>
        </div>
        <When iso={approval.requested_at} />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <span className="rounded-full bg-foreground px-2 py-0.5 text-xs font-medium text-background">{kind}</span>
        <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium capitalize", STATUS_STYLE[approval.status])}>{approval.status}</span>
        {approval.show_workspace && approval.workspace_name ? <span className="rounded-full border px-2 py-0.5 text-xs">{approval.workspace_name}</span> : null}
      </div>
      <p className="mt-3 inline-flex min-w-0 items-center gap-2 text-sm">
        <AgentAvatar name={approval.agent.name} avatarUrl={approval.agent.avatar_url} avatarSource={approval.agent.avatar_source} iconKey={approval.agent.icon_key} size="sm" />
        <span className="truncate font-medium">{approval.agent.name}</span>
      </p>
      {approval.kind === "task" && approval.task ? (
        <div className="mt-2 min-w-0">
          <Link to={paths.task(approval.task.id)} className="text-sm font-medium underline-offset-2 hover:underline">
            {approval.task.title}
          </Link>
          {brief ? <p className={cn("mt-1 text-sm text-muted-foreground", compact && "line-clamp-2")}>{brief}</p> : null}
        </div>
      ) : null}
      {approval.kind === "loop_step" && approval.loop ? (
        <div className="mt-2 min-w-0">
          <Link to={paths.loop(approval.loop.id)} className="text-sm font-medium underline-offset-2 hover:underline">
            {approval.loop.name}
          </Link>
          <p className="mt-1 text-sm">
            Step {approval.loop.step_number ?? "—"}
            {approval.loop.step_title ? ` · ${approval.loop.step_title}` : ""}
          </p>
          {stepText ? <p className={cn("mt-1 text-sm text-muted-foreground", compact && "line-clamp-2")}>{stepText}</p> : null}
          <p className="mt-2 text-xs text-muted-foreground">Approving covers every run until the step is edited.</p>
          {approval.reapproval && approval.status === "pending" ? <p className="mt-1 text-xs font-medium">Step was edited, so it needs approving again.</p> : null}
        </div>
      ) : null}
      {approval.status !== "pending" && approval.decided_at ? (
        <p className="mt-3 text-xs text-muted-foreground">
          {approval.status === "approved" ? "Approved" : "Declined"}
          {approval.decider ? ` by ${approval.decider.name}` : ""}
          {approval.decider?.email ? ` (${approval.decider.email})` : ""}
          {" · "}
          <When iso={approval.decided_at} />
        </p>
      ) : null}
      {approval.decline_reason ? <p className="mt-2 rounded-md bg-muted px-2 py-1.5 text-sm">Reason: {approval.decline_reason}</p> : null}
      {canDecide ? (
        <div className="mt-3 flex flex-col gap-2">
          {reasonOpen ? (
            <>
              <Textarea className="min-h-20" value={reason} maxLength={500} placeholder="Reason for declining (optional)" aria-label="Decline reason" onChange={(event) => setReason(event.target.value)} />
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button variant="destructive" className="sm:flex-1" onClick={() => onDecide?.(approval.id, "declined", reason.trim())}>
                  Decline
                </Button>
                <Button variant="outline" className="sm:flex-1" onClick={() => setReasonOpen(false)}>
                  Cancel
                </Button>
              </div>
            </>
          ) : (
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button className="sm:flex-1" onClick={() => onDecide?.(approval.id, "approved")}>
                Approve
              </Button>
              <Button variant="destructive" className="sm:flex-1" onClick={() => setReasonOpen(true)}>
                Decline
              </Button>
            </div>
          )}
        </div>
      ) : null}
    </article>
  )
}

export function ApprovalNavMenu({ count, inline = false }: { count: number; inline?: boolean }) {
  const approvals = useAgentUseApprovals()
  const paths = usePaths()
  const { workspaceId } = useWorkspace()
  const locked = usePreviewLock()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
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
  const root = useRef<HTMLDivElement>(null)
  const pending = (approvals.data ?? []).filter((item) => item.mine && item.status === "pending")
  useEffect(() => {
    if (!open) return
    function onPointer(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false)
    }
    document.addEventListener("pointerdown", onPointer)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("pointerdown", onPointer)
      document.removeEventListener("keydown", onKey)
    }
  }, [open])
  if (count <= 0) return null
  return (
    <div ref={root} className={cn("relative", inline && "w-full")}>
      <button
        type="button"
        className="rounded-full bg-amber-500/15 px-1.5 text-xs text-amber-700 dark:text-amber-300"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`${count} waiting on you`}
        onClick={() => setOpen((value) => !value)}
      >
        {count}
      </button>
      {open ? (
        <div className={cn("z-50 mt-2 flex max-h-96 w-[min(22rem,calc(100vw-2rem))] flex-col gap-2 overflow-auto rounded-lg border bg-background p-2 shadow-lg", inline ? "static" : "absolute left-full top-0 ml-2")} role="dialog" aria-label="Waiting on you">
          {pending.map((item) => (
            <ApprovalCard key={item.id} approval={item} compact onDecide={(id, decision, reason) => void decide(id, decision, reason)} />
          ))}
          <Link to={paths.approvals} className="inline-flex min-h-11 items-center justify-center rounded-md px-3 text-sm font-medium hover:bg-accent" onClick={() => setOpen(false)}>
            Open approvals
          </Link>
        </div>
      ) : null}
    </div>
  )
}
