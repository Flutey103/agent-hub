import { useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { toast } from "sonner"
import { productName } from "../../../shared/brand"
import { Button } from "@/components/ui/button"
import { Field, Input } from "@/components/ui/input"
import { EmptyState, ErrorText, LoadingBlock, PageHeader } from "@/components/ui-bits"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { useLoopRuns, useLoops } from "@/lib/queries"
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
      toast("Run started")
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
        description="Name a loop, add steps, then choose when it runs. Agents only see a loop while a run is in progress."
        actions={
          <Button className="w-full sm:w-auto" onClick={() => setOpen(true)}>
            New loop
          </Button>
        }
      />
      {(loops.data ?? []).length === 0 ? (
        <EmptyState title="No loops yet" body="Start with a name. You can add steps after the loop exists." action={{ label: "New loop", onClick: () => setOpen(true) }} />
      ) : (
        <div className="space-y-3">
          {(loops.data ?? []).map((loop) => {
            const card = loopCard(loop, runs.data ?? [])
            return (
              <article key={loop.id} className="rounded-lg border p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <h2 className="font-medium">{loop.name}</h2>
                    <p className="mt-1 text-sm font-medium">{card.status}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{card.schedule}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{card.last ? `Last run ${timeAgo(card.last)}` : "No runs yet"}</p>
                    {loop.description ? <p className="mt-2 text-sm text-muted-foreground">{loop.description}</p> : null}
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:flex">
                    <Button variant="outline" disabled={busy === loop.id} onClick={() => void pause(loop.id, loop.is_active)}>
                      {loop.is_active ? "Pause" : "Resume"}
                    </Button>
                    <Button disabled={busy === loop.id || card.running} onClick={() => void run(loop.id)}>
                      {card.running ? "Running" : busy === loop.id ? "Starting…" : "Run now"}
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
