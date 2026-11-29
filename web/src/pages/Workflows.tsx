import { useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { toast } from "sonner"
import { productName } from "../../../shared/brand"
import { Button } from "@/components/ui/button"
import { Field, Input } from "@/components/ui/input"
import { EmptyState, ErrorText, LoadingBlock, PageHeader } from "@/components/ui-bits"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { useAgents, useLoopRuns, useLoopSteps, useLoops } from "@/lib/queries"
import { checkInSummary } from "@/lib/check-in"
import { serverPost } from "@/lib/api"
import { usePreviewLock } from "@/lib/task-actions"
import { loopCard } from "@/lib/loop-status"
import { timeAgo } from "@/lib/types"
import { usePageTitle } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

export default function WorkflowsPage() {
  usePageTitle(`Loops — ${productName}`)
  const paths = usePaths()
  const navigate = useNavigate()
  const { workspaceId } = useWorkspace()
  const qc = useQueryClient()
  const locked = usePreviewLock()
  const loops = useLoops()
  const runs = useLoopRuns()
  const steps = useLoopSteps()
  const agents = useAgents()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [busy, setBusy] = useState<string | null>(null)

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

  async function run(id: string) {
    if (locked("Running a loop")) return
    setBusy(id)
    try {
      await serverPost(`/human/loops/${id}/run`)
      await qc.invalidateQueries({ queryKey: ["tasks"] })
      await qc.invalidateQueries({ queryKey: ["loops"] })
      await qc.invalidateQueries({ queryKey: ["loop_runs"] })
      await qc.invalidateQueries({ queryKey: ["loop-approvals"] })
      toast("Queued for the next check-in")
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function pause(id: string, paused: boolean) {
    if (locked(paused ? "Pausing a loop" : "Resuming a loop")) return
    setBusy(id)
    try {
      await serverPost(`/workspaces/${workspaceId}/loops/${id}/pause`, { paused })
      await qc.invalidateQueries({ queryKey: ["loops"] })
      toast(paused ? "Paused" : "Resumed")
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
        description="A loop runs only when an assistant checks in. Queueing opens the run now. The assistant picks it up on their next check-in."
        actions={
          <Button className="w-full sm:w-auto" onClick={() => setOpen(true)}>
            New loop
          </Button>
        }
      />
      {(loops.data ?? []).length === 0 ? (
        <EmptyState title="No loops yet" body="Start with a name. A loop runs only when an assistant checks in." action={{ label: "New loop", onClick: () => setOpen(true) }} />
      ) : (
        <div className="space-y-3">
          {(loops.data ?? []).map((loop) => {
            const ordered = (steps.data ?? []).filter((step) => step.loop_id === loop.id).slice().sort((left, right) => left.position - right.position)
            const running = (runs.data ?? []).find((run) => run.loop_id === loop.id && run.status === "running")
            const step = (running ? ordered.find((item) => item.position === running.current_stage && item.kind === "agent") : undefined) ?? ordered.find((item) => item.kind === "agent")
            const agent = (agents.data ?? []).find((item) => item.id === step?.agent_id)
            const card = loopCard(loop, runs.data ?? [], agent?.name)
            const pickup = agent ? checkInSummary(agent) : null
            return (
              <article key={loop.id} className="rounded-lg border p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <h2 className="font-medium">{loop.name}</h2>
                    <p className="mt-1 text-sm font-medium">{card.status}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{card.schedule}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{card.last ? `Last run ${timeAgo(card.last)}` : "No runs yet"}</p>
                    <p className="mt-2 text-sm text-muted-foreground">
                      Queueing opens the run now. {agent ? `${agent.name} picks it up on their next check-in.` : "The assistant on the first step picks it up on their next check-in."}
                    </p>
                    {pickup ? <p className="mt-1 text-xs text-muted-foreground">{pickup.line}{pickup.overdue ? " Overdue." : ""}</p> : null}
                    {loop.description ? <p className="mt-2 text-sm text-muted-foreground">{loop.description}</p> : null}
                  </div>
                  <div className="grid w-full shrink-0 grid-cols-2 gap-2 sm:w-52">
                    <Button variant="outline" disabled={busy === loop.id} onClick={() => void pause(loop.id, loop.is_active)}>
                      {loop.is_active ? "Pause" : "Resume"}
                    </Button>
                    <Button className="h-auto min-h-11 whitespace-normal" disabled={busy === loop.id || card.running} onClick={() => void run(loop.id)}>
                      {card.running ? "In progress" : busy === loop.id ? "Queuing…" : "Queue for next check-in"}
                    </Button>
                    <Button variant="outline" className="col-span-2 sm:col-span-1" asChild>
                      <Link to={paths.loop(loop.id)}>Open</Link>
                    </Button>
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      )}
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
