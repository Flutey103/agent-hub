import { useQueryClient } from "@tanstack/react-query"
import { MoreHorizontal } from "lucide-react"
import { useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { toast } from "sonner"
import { productName } from "../../../shared/brand"
import { ActivateSwitch } from "@/components/activate-switch"
import { Button } from "@/components/ui/button"
import { Field, Input } from "@/components/ui/input"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/menu"
import { EmptyState, ErrorText, LoadingBlock, PageHeader } from "@/components/ui-bits"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { cadenceHours, serviceSuggestion, serviceWindow } from "../../../shared/service-flag"
import { useAgents, useLoopRuns, useLoopSteps, useLoops, useServiceEvents } from "@/lib/queries"
import { checkInSummary, hasCheckInSchedule } from "@/lib/check-in"
import { serverPost } from "@/lib/api"
import { usePreviewLock } from "@/lib/task-actions"
import { loopCard } from "@/lib/loop-status"
import { timeAgo } from "@/lib/types"
import { usePageTitle } from "@/lib/utils"
import { useCanAdmin, usePaths, useWorkspace } from "@/lib/workspace"

export default function WorkflowsPage() {
  usePageTitle(`Loops — ${productName}`)
  const paths = usePaths()
  const navigate = useNavigate()
  const { workspaceId } = useWorkspace()
  const canAdmin = useCanAdmin()
  const qc = useQueryClient()
  const locked = usePreviewLock()
  const loops = useLoops()
  const runs = useLoopRuns()
  const steps = useLoopSteps()
  const agents = useAgents()
  const service = useServiceEvents()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [busy, setBusy] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<{ id: string; name: string } | null>(null)

  async function create() {
    if (locked("Creating a loop")) return
    const trimmed = name.trim()
    if (!trimmed) {
      toast.error("Name the loop first")
      return
    }
    setBusy("new")
    try {
      const created = await serverPost<{ loop: { id: string } }>(`/workspaces/${workspaceId}/loops`, { name: trimmed })
      await qc.invalidateQueries({ queryKey: ["loops"] })
      setOpen(false)
      setName("")
      navigate(paths.loop(created.loop.id))
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function removeLoop() {
    if (!deleting || locked("Deleting a loop")) return
    setBusy(deleting.id)
    try {
      await serverPost(`/workspaces/${workspaceId}/loops/${deleting.id}/archive`)
      await qc.invalidateQueries({ queryKey: ["loops"] })
      toast("Loop deleted")
      setDeleting(null)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function setActive(id: string, active: boolean, agentName: string | null, warning: string | null) {
    if (locked(active ? "Activating a loop" : "Deactivating a loop")) return
    setBusy(id)
    try {
      await serverPost(`/workspaces/${workspaceId}/loops/${id}/pause`, { paused: !active })
      await qc.invalidateQueries({ queryKey: ["loops"] })
      toast(active ? `Active. ${agentName ?? "The assistant"} picks it up on the next check-in.` : "Inactive. A run already going will finish. No new run will start.")
      if (active && warning) toast(warning)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(null)
    }
  }

  if (loops.isLoading) return <LoadingBlock />
  if (loops.error) return <ErrorText message={loops.error.message} />

  return (
    <div>
      <PageHeader
        title="Loops"
        description="A loop runs only when it is Active and an assistant checks in."
        actions={
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
            <Button variant="outline" className="w-full sm:w-auto" onClick={() => navigate(`${paths.newLoop}?template=prospect`)}>Prospect research</Button>
            <Button className="w-full sm:w-auto" onClick={() => setOpen(true)}>New loop</Button>
          </div>
        }
      />
      {(loops.data ?? []).length === 0 ? (
        <EmptyState title="No loops yet" body="Start with a name. A new loop stays inactive until you turn it on, and it runs only when an assistant checks in." action={{ label: "New loop", onClick: () => setOpen(true) }} />
      ) : (
        <div className="space-y-3">
          {(loops.data ?? []).map((loop) => {
            const ordered = (steps.data ?? []).filter((step) => step.loop_id === loop.id).slice().sort((left, right) => left.position - right.position)
            const running = (runs.data ?? []).find((run) => run.loop_id === loop.id && run.status === "running")
            const step = (running ? ordered.find((item) => item.position === running.current_stage && item.kind === "agent") : undefined) ?? ordered.find((item) => item.kind === "agent")
            const agent = (agents.data ?? []).find((item) => item.id === step?.agent_id)
            const card = loopCard(loop, runs.data ?? [], agent?.name)
            const pickup = agent ? checkInSummary(agent) : null
            const warning = !agent ? null : !hasCheckInSchedule(agent) ? `${agent.name} has no check-in schedule.` : pickup?.overdue ? `${agent.name} is overdue for a check-in.` : null
            const queued = (runs.data ?? []).filter((run) => run.loop_id === loop.id && run.status === "running").length
            const flag = agent ? serviceWindow(service.data ?? [], agent.id) : null
            const suggestion = agent && flag?.flagged
              ? serviceSuggestion({
                  agentName: agent.name,
                  agentHours: cadenceHours(agent.check_in_kind),
                  loopName: loop.name,
                  loopHours: cadenceHours(loop.schedule_kind, loop.schedule_interval),
                  overdue: Boolean(pickup?.overdue),
                })
              : null
            return (
              <article key={loop.id} className="rounded-lg border p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <h2 className="font-medium">{loop.name}</h2>
                    <p className="mt-1 text-sm font-medium">{card.status}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {card.schedule}
                      {loop.schedule_kind && loop.schedule_kind !== "manual" ? ` · ${loop.overlap_policy === "stack" ? `Stacks up to ${loop.max_queued ?? 5}` : "Waits for the last run"}` : ""}
                      {queued > 1 ? ` · ${queued} queued` : ""}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">{card.last ? `Last run ${timeAgo(card.last)}` : "No runs yet"}</p>
                    <p className="mt-2 text-sm text-muted-foreground">
                      {agent ? `${agent.name} picks this up on their next check-in.` : "The assistant on the first step picks this up on their next check-in."}
                      {card.running && !loop.is_active ? " This run will finish. No new run will start." : ""}
                    </p>
                    {pickup ? <p className="mt-1 text-xs text-muted-foreground">{pickup.line}{pickup.overdue ? " Overdue." : ""}</p> : null}
                    {suggestion ? (
                      <p className="mt-2 text-sm text-amber-800 dark:text-amber-200">
                        <span className="font-medium">{suggestion.headline}. </span>
                        {suggestion.body}
                      </p>
                    ) : null}
                    {loop.description ? <p className="mt-2 text-sm text-muted-foreground">{loop.description}</p> : null}
                  </div>
                  <div className="flex flex-col gap-2 sm:items-end">
                    <ActivateSwitch active={loop.is_active} disabled={busy === loop.id} onChange={(active) => void setActive(loop.id, active, agent?.name ?? null, warning)} />
                    <div className="flex w-full gap-2 sm:w-auto">
                      <Button variant="outline" className="min-h-11 flex-1 sm:flex-none" asChild>
                        <Link to={paths.loop(loop.id)}>Open</Link>
                      </Button>
                      {canAdmin ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="outline" size="icon" className="size-11 shrink-0" aria-label={`Actions for ${loop.name}`}>
                              <MoreHorizontal className="size-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => setDeleting({ id: loop.id, name: loop.name })}>Delete</DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null}
                    </div>
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      )}
      <ResponsiveDialog open={Boolean(deleting)} onOpenChange={(next) => !next && setDeleting(null)} title={`Delete ${deleting?.name ?? "this loop"}?`} description="The loop leaves the list. Assistants will not see it, and no new run will be scheduled. Runs, files, and tasks that already exist stay.">
        <div className="grid gap-2">
          <Button variant="destructive" className="w-full" disabled={busy === deleting?.id} onClick={() => void removeLoop()}>Delete loop</Button>
          <Button variant="outline" className="w-full" onClick={() => setDeleting(null)}>Keep it</Button>
        </div>
      </ResponsiveDialog>
      <ResponsiveDialog open={open} onOpenChange={setOpen} title="New loop" description="Name it first. You will add steps on the next screen.">
        <div className="space-y-3">
          <Field label="Name">
            <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} placeholder="Weekly briefing" />
          </Field>
          <Button className="w-full" disabled={busy === "new"} onClick={() => void create()}>
            Create loop
          </Button>
        </div>
      </ResponsiveDialog>
    </div>
  )
}
