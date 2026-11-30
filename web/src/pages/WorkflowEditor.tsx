import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { toast } from "sonner"
import { productName } from "../../../shared/brand"
import { scheduleOf, type LoopSchedule } from "../../../shared/loop-schedule"
import { KnowledgeLinks } from "@/components/knowledge-links"
import { LoopScheduleForm } from "@/components/loop-schedule-form"
import { demoLoops } from "@/lib/demo-data"
import { AgentAvatar } from "@/components/agent-avatar"
import { ActivateSwitch } from "@/components/activate-switch"
import { Button } from "@/components/ui/button"
import { Field, Input, Textarea } from "@/components/ui/input"
import { ErrorText, LoadingBlock, PageHeader } from "@/components/ui-bits"
import { serverPost, serverSend } from "@/lib/api"
import { demoApprovals, demoLoopSteps, demoRuns, sampleSketch } from "@/lib/demo-data"
import { useAgents, useLoopSteps, useLoops } from "@/lib/queries"
import { usePreviewLock } from "@/lib/task-actions"
import { timeAgo } from "@/lib/types"
import { cn, usePageTitle } from "@/lib/utils"
import { loadMismatch } from "../../../shared/analytics"
import { checkInSummary } from "@/lib/check-in"
import { usePaths, useWorkspace } from "@/lib/workspace"

interface DraftStep {
  kind: "agent" | "approval"
  title: string
  instructions: string
  agent_id: string
}

interface DetailFile {
  id: string
  name: string
  loop_run_id: string
  step_position: number | null
  url?: string
}

interface DetailTask {
  id: string
  title: string
  status: string
  stage_index: number | null
  result_summary: string | null
  loop_run_id: string
  assignee_agent_id: string | null
}

interface DetailApproval {
  id: string
  loop_run_id: string
  step_position: number
  summary: string
  status: string
  response: string | null
  agent_id: string | null
}

const emptyAgent = (): DraftStep => ({ kind: "agent", title: "", instructions: "", agent_id: "" })

export default function WorkflowEditorPage() {
  const { id } = useParams()
  const creating = !id
  usePageTitle(`${creating ? "New loop" : "Loop"} — ${productName}`)
  const paths = usePaths()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { workspaceId, demo } = useWorkspace()
  const locked = usePreviewLock()
  const agentsQuery = useAgents()
  const loopList = useLoops()
  const stepList = useLoopSteps()
  const [name, setName] = useState("")
  const [steps, setSteps] = useState<DraftStep[]>([])
  const [tab, setTab] = useState<"steps" | "knowledge">("steps")
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [schedule, setSchedule] = useState<LoopSchedule>(() => scheduleOf({}))
  const [overlap, setOverlap] = useState<"wait" | "stack">("wait")
  const [maxQueued, setMaxQueued] = useState(5)
  const [scheduleReady, setScheduleReady] = useState(false)

  const detail = useQuery({
    queryKey: ["loop-detail", workspaceId, id, demo],
    enabled: Boolean(id) && !demo,
    queryFn: () =>
      serverSend<{
        loop: { name: string; is_active?: boolean; overlap_policy?: "wait" | "stack"; max_queued?: number; schedule_kind?: LoopSchedule["kind"]; schedule_interval?: number | null; schedule_time?: string | null; schedule_days?: number[] | null; schedule_timezone?: string | null; cron?: string | null }
        steps: DraftStep[]
        runs: { id: string; status: string; current_stage: number; started_at: string }[]
        approvals: DetailApproval[]
        files: DetailFile[]
        tasks: DetailTask[]
        reworks: { id: string; loop_run_id: string; step_position: number; note: string }[]
      }>("GET", `/workspaces/${workspaceId}/loops/${id}`),
  })

  const sampleLoop = demo ? demoLoops.find((item) => item.id === id) : undefined
  const sample = Boolean(sampleLoop)
  useEffect(() => {
    if (loaded || creating) return
    if (sample) {
      setSteps(demoLoopSteps.filter((step) => step.loop_id === id).map((step) => ({ kind: step.kind, title: step.title, instructions: step.instructions, agent_id: step.agent_id ?? "" })))
      setName(sampleLoop?.name ?? "")
      setLoaded(true)
      return
    }
    if (detail.data) {
      setName(detail.data.loop.name)
      setSteps(detail.data.steps.map((step) => ({ kind: step.kind, title: step.title, instructions: step.instructions ?? "", agent_id: step.agent_id ?? "" })))
      setLoaded(true)
    }
  }, [creating, detail.data, id, loaded, sample, sampleLoop])

  useEffect(() => {
    if (scheduleReady || creating) return
    if (sample) {
      const loop = demoLoops.find((item) => item.id === id)
      if (loop) {
        setSchedule(scheduleOf(loop))
        setOverlap(loop.overlap_policy ?? "wait")
        setMaxQueued(loop.max_queued ?? 5)
      }
      setScheduleReady(true)
      return
    }
    if (detail.data?.loop) {
      setSchedule(scheduleOf(detail.data.loop))
      setOverlap(detail.data.loop.overlap_policy ?? "wait")
      setMaxQueued(detail.data.loop.max_queued ?? 5)
      setScheduleReady(true)
    }
  }, [creating, detail.data, id, sample, scheduleReady])

  if (creating) {
    return (
      <div className="mx-auto max-w-lg">
        <Link to={paths.loops} className="mb-3 inline-flex min-h-11 items-center text-sm text-muted-foreground">
          Loops
        </Link>
        <PageHeader title="New loop" description="Name it first. Steps come after the loop exists." />
        <div className="space-y-3">
          <Field label="Name">
            <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} placeholder="Weekly briefing" />
          </Field>
          {error ? <ErrorText message={error} /> : null}
          <Button
            className="w-full"
            disabled={busy}
            onClick={() => {
              if (locked("Creating a loop")) return
              const trimmed = name.trim()
              if (!trimmed) {
                setError("Name the loop first.")
                return
              }
              setBusy(true)
              void serverPost<{ loop: { id: string } }>(`/workspaces/${workspaceId}/loops`, { name: trimmed })
                .then((created) => navigate(paths.loop(created.loop.id)))
                .catch((createError: Error) => setError(createError.message))
                .finally(() => setBusy(false))
            }}
          >
            Create loop
          </Button>
        </div>
      </div>
    )
  }

  const agents = (agentsQuery.data ?? []).filter((agent) => agent.is_active)
  const runs = sample ? demoRuns.filter((run) => run.loop_id === id) : (detail.data?.runs ?? [])
  const approvals = sample ? demoApprovals.filter((item) => item.loop_id === id) : (detail.data?.approvals ?? [])
  const tasks = sample
    ? [{ id: "sample-task", title: "Research the week (sample)", status: "done", stage_index: 0, result_summary: "Sample output. Three notes from last week, ready for approval.", loop_run_id: "run-live", assignee_agent_id: "agent-claude" }]
    : (detail.data?.tasks ?? [])
  const files = sample
    ? [
        { id: "file-md", name: "briefing-sample.md", loop_run_id: "run-live", step_position: 0, content_type: "text/markdown" },
        { id: "file-pdf", name: "brief-sample.pdf", loop_run_id: "run-live", step_position: 0, content_type: "application/pdf" },
        { id: "file-img", name: "sketch-sample.svg", loop_run_id: "run-live", step_position: 0, content_type: "image/svg+xml" },
      ]
    : (detail.data?.files ?? [])
  const reworks = sample ? [{ id: "rw-sample", loop_run_id: "run-live", step_position: 0, note: "Sample rework. Ask Claude to name the source of each note." }] : ((detail.data?.reworks ?? []) as { id: string; loop_run_id: string; step_position: number; note: string }[])

  function move(index: number, direction: -1 | 1) {
    setSteps((current) => {
      const next = [...current]
      const target = index + direction
      if (target < 0 || target >= next.length) return current
      const [item] = next.splice(index, 1)
      next.splice(target, 0, item)
      return next
    })
  }

  async function save() {
    if (locked("Saving steps")) return
    for (const step of steps) {
      if (!step.title.trim()) {
        setError("Every step needs a title.")
        return
      }
      if (step.kind === "agent" && !step.agent_id) {
        setError("Choose an assistant for each step that is not an approval.")
        return
      }
    }
    setBusy(true)
    setError(null)
    try {
      await serverPost(`/workspaces/${workspaceId}/loops/${id}/steps`, {
        steps: steps.map((step) => ({ kind: step.kind, title: step.title.trim(), instructions: step.instructions.trim(), agent_id: step.kind === "agent" ? step.agent_id : null })),
      })
      toast("Steps saved")
    } catch (saveError) {
      setError((saveError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (!demo && detail.isLoading) return <LoadingBlock />
  if (!demo && detail.error) return <ErrorText message={detail.error.message} />

  function update(index: number, patch: Partial<DraftStep>) {
    setSteps((current) => current.map((step, item) => (item === index ? { ...step, ...patch } : step)))
  }

  return (
    <div>
      <Link to={paths.loops} className="mb-3 inline-flex min-h-11 items-center text-sm text-muted-foreground">
        Loops
      </Link>
      <PageHeader
        title={sample ? sampleLoop?.name || "Loop" : name || "Loop"}
        description={sample ? "Sample loop. Nothing you change here is saved. A loop runs only when it is Active and an assistant checks in." : "Steps run in order. Turn it Active for an assistant to pick up the next check-in. An approval stops in your inbox."}
        actions={
          <ActivateSwitch
            active={sample ? Boolean(sampleLoop?.is_active) : Boolean(detail.data?.loop.is_active)}
            disabled={busy}
            onChange={(active) => {
              const owner = agents.find((agent) => agent.id === steps.find((step) => step.kind === "agent")?.agent_id)
              const summary = owner ? checkInSummary(owner) : null
              const warning = !owner ? null : !owner.check_in_kind ? `${owner.name} has no check-in schedule.` : summary?.overdue ? `${owner.name} is overdue for a check-in.` : null
              if (sample || locked(active ? "Activating a loop" : "Deactivating a loop")) {
                if (active && warning) toast(warning)
                return
              }
              setBusy(true)
              void serverPost(`/workspaces/${workspaceId}/loops/${id}/pause`, { paused: !active })
                .then(() => {
                  toast(active ? "Active" : "Inactive. A run already going will finish.")
                  if (active && warning) toast(warning)
                  return qc.invalidateQueries({ queryKey: ["loop-detail", workspaceId, id] })
                })
                .catch((saveError: Error) => setError(saveError.message))
                .finally(() => setBusy(false))
            }}
          />
        }
      />
      {(() => {
        const runList = sample ? demoRuns.filter((run) => run.loop_id === id) : (detail.data?.runs ?? [])
        const running = runList.find((run) => run.status === "running")
        const index = running ? running.current_stage : steps.findIndex((step) => step.kind === "agent")
        const focus = steps[index]
        const owner = focus?.kind === "agent" ? agents.find((agent) => agent.id === focus.agent_id) : undefined
        if (!owner) return null
        const summary = checkInSummary(owner)
        if (!owner.check_in_kind) return <p className="mb-3 text-sm text-amber-800 dark:text-amber-200">{owner.name} has no check-in schedule. This step waits until they call in.</p>
        if (summary.overdue) return <p className="mb-3 text-sm text-amber-800 dark:text-amber-200">{owner.name} is overdue for a check-in. {summary.line}</p>
        return null
      })()}
      {error ? <ErrorText message={error} /> : null}
      <div className="mb-4 flex gap-2">
        <Button variant={tab === "steps" ? "secondary" : "outline"} onClick={() => setTab("steps")}>Steps</Button>
        <Button variant={tab === "knowledge" ? "secondary" : "outline"} onClick={() => setTab("knowledge")}>Knowledge</Button>
      </div>
      {tab === "knowledge" && id ? <KnowledgeLinks entityType="loop" entityId={id} inherit={["workspace", "board"]} /> : null}
      {tab === "steps" ? <>
      <LoopScheduleForm value={schedule} onChange={setSchedule} overlap={overlap} maxQueued={maxQueued} onOverlap={(next, cap) => { setOverlap(next); setMaxQueued(cap) }} />
      {overlap === "stack" && schedule.kind !== "manual" && id ? (
        <div className="mt-3 space-y-2">
          {agents.map((agent) => {
            const advice = loadMismatch({
              agent,
              loops: [
                ...(loopList.data ?? []).filter((loop) => loop.id !== id && loop.is_active),
                { id, name: name || "This loop", is_active: true, schedule_kind: schedule.kind, schedule_interval: schedule.interval ?? null, overlap_policy: overlap, max_queued: maxQueued },
              ],
              steps: [
                ...(stepList.data ?? []).filter((step) => step.loop_id !== id).map((step) => ({ loop_id: step.loop_id, position: step.position, kind: step.kind, agent_id: step.agent_id })),
                ...steps.map((step, index) => ({ loop_id: id, position: index, kind: step.kind, agent_id: step.agent_id || null })),
              ],
            })
            if (!advice) return null
            return <p key={agent.id} className="text-sm text-amber-800 dark:text-amber-200">{agent.name}: {advice.body}</p>
          })}
        </div>
      ) : null}
      <Button
        className="mt-3 w-full sm:w-auto"
        disabled={busy}
        onClick={() => {
          if (locked("Saving the schedule")) return
          setBusy(true)
          setError(null)
          void serverPost(`/workspaces/${workspaceId}/loops/${id}/schedule`, {
            kind: schedule.kind,
            interval: schedule.interval,
            time: schedule.time,
            days: schedule.days,
            timezone: schedule.timezone,
            cron: schedule.cron,
            overlap,
            max_queued: maxQueued,
          })
            .then(() => toast("Schedule saved"))
            .catch((saveError: Error) => setError(saveError.message))
            .finally(() => setBusy(false))
        }}
      >
        Save schedule
      </Button>
      <div className="mt-6 space-y-3">
        {steps.map((step, index) => {
          const owner = agents.find((agent) => agent.id === step.agent_id)
          return (
            <section key={`${step.kind}-${index}`} className="rounded-lg border p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h2 className="text-sm font-medium">
                  {index + 1}. {step.kind === "approval" ? "Approval" : "Assistant step"}
                </h2>
                <div className="flex">
                  <Button variant="ghost" className="px-3" disabled={index === 0} onClick={() => move(index, -1)} aria-label={`Move step ${index + 1} up`}>
                    Up
                  </Button>
                  <Button variant="ghost" className="px-3" disabled={index === steps.length - 1} onClick={() => move(index, 1)} aria-label={`Move step ${index + 1} down`}>
                    Down
                  </Button>
                </div>
              </div>
              <div className="space-y-2">
                <Field label="Title">
                  <Input value={step.title} onChange={(event) => update(index, { title: event.target.value })} maxLength={200} />
                </Field>
                <Field label="Instructions">
                  <Textarea value={step.instructions} onChange={(event) => update(index, { instructions: event.target.value })} maxLength={8000} />
                </Field>
                {step.kind === "agent" ? (
                  <div>
                    <div className="mb-1.5 text-sm font-medium">Assistant</div>
                    <div className="flex flex-wrap gap-2">
                      {agents.map((agent) => (
                        <button
                          key={agent.id}
                          type="button"
                          onClick={() => update(index, { agent_id: agent.id })}
                          className={cn("inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm", step.agent_id === agent.id && "border-foreground")}
                        >
                          <AgentAvatar name={agent.name} avatarUrl={agent.avatar_url} seed={agent.id} size="sm" />
                          {agent.name}
                        </button>
                      ))}
                      {agents.length === 0 ? <p className="text-sm text-muted-foreground">Connect an assistant before assigning a step.</p> : null}
                    </div>
                    {owner ? (
                      <p className="mt-2 text-xs text-muted-foreground">
                        Responsible: {owner.name}. {checkInSummary(owner).line}
                        {checkInSummary(owner).overdue ? " Overdue." : ""}
                        {!owner.check_in_kind ? " This step waits until you set a check-in schedule." : ""}
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">When this opens, the previous assistant's summary and files land in your inbox.</p>
                )}
                {(() => {
                  const stepId = sample ? demoLoopSteps.find((item) => item.loop_id === id && item.position === index)?.id : (detail.data?.steps?.[index] as { id?: string } | undefined)?.id
                  return stepId ? <div className="pt-2"><KnowledgeLinks entityType="loop_step" entityId={stepId} title="Knowledge for this step" /></div> : null
                })()}
                <Button variant="ghost" onClick={() => setSteps((current) => current.filter((_, item) => item !== index))}>
                  Delete step
                </Button>
              </div>
            </section>
          )
        })}
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <Button variant="outline" onClick={() => setSteps((current) => [...current, emptyAgent()])}>
          Add step
        </Button>
        <Button variant="outline" onClick={() => setSteps((current) => [...current, { kind: "approval", title: "Approval", instructions: "", agent_id: "" }])}>
          Add approval
        </Button>
      </div>
      <Button className="mt-3 w-full sm:w-auto" disabled={busy} onClick={() => void save()}>
        {busy ? "Saving…" : "Save steps"}
      </Button>
      </> : null}
      <section className="mt-8">
        <h2 className="text-sm font-medium">Run history</h2>
        <p className="mt-1 text-xs text-muted-foreground">{sample ? "Sample timeline." : "Each run keeps the step, the summary, the files, and the approval."}</p>
        {runs.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">No runs yet.</p> : null}
        <div className="mt-3 space-y-4">
          {runs.map((run) => (
            <article key={run.id} className="rounded-lg border p-3">
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
                <span className="font-medium capitalize">{run.status}</span>
                <span className="text-muted-foreground">Step {run.current_stage + 1}</span>
                <span className="text-muted-foreground">{timeAgo(run.started_at)}</span>
              </div>
              <ol className="mt-3 space-y-3">
                {steps.map((step, index) => {
                  const task = tasks.find((item) => item.loop_run_id === run.id && item.stage_index === index)
                  const approval = approvals.find((item) => item.loop_run_id === run.id && item.step_position === index)
                  const stepFiles = files.filter((file) => file.loop_run_id === run.id && file.step_position === index)
                  const owner = agents.find((agent) => agent.id === (task?.assignee_agent_id || step.agent_id))
                  return (
                    <li key={`${run.id}-${index}`} className="border-l-2 pl-3">
                      <div className="text-sm font-medium">{step.title || `Step ${index + 1}`}</div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        {step.kind === "approval" ? <span>Approval · {approval?.status ?? "waiting"}</span> : <span>{task?.status ?? "not opened"}</span>}
                        {owner ? (
                          <span className="inline-flex items-center gap-1">
                            <AgentAvatar name={owner.name} avatarUrl={owner.avatar_url} seed={owner.id} size="sm" />
                            {owner.name}
                          </span>
                        ) : null}
                      </div>
                      {task?.result_summary ? <p className="mt-1 text-sm whitespace-pre-wrap">{task.result_summary}</p> : null}
                      {approval ? <p className="mt-1 text-sm whitespace-pre-wrap">{approval.summary}</p> : null}
                      {approval?.response ? <p className="mt-1 text-sm text-muted-foreground">Response: {approval.response}</p> : null}
                      {stepFiles.length ? (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {stepFiles.map((file) => (
                            <Link key={file.id} to={paths.loopFile(id ?? "", file.id)} className="inline-flex min-h-11 items-center gap-2 rounded-md border px-2 text-sm">
                              <FileThumb name={file.name} contentType={"content_type" in file ? String(file.content_type) : ""} src={file.id === "file-img" ? sampleSketch : undefined} />
                              {file.name}
                            </Link>
                          ))}
                        </div>
                      ) : null}
                      {reworks
                        .filter((item) => item.loop_run_id === run.id && item.step_position === index)
                        .map((item) => (
                          <p key={item.id} className="mt-1 text-sm text-muted-foreground">
                            Rework: {item.note}
                          </p>
                        ))}
                      {task?.status === "done" ? (
                        <Button
                          variant="outline"
                          className="mt-2"
                          onClick={() => {
                            if (sample) {
                              toast("Sample rework", { description: "This reopens the step for the assistant who just finished it." })
                              return
                            }
                            const note = window.prompt("What should the assistant change?")
                            if (!note?.trim() || locked("Requesting rework")) return
                            void serverPost(`/workspaces/${workspaceId}/loop-reworks`, { loop_run_id: run.id, step_position: index, note: note.trim() }).then(() => toast("Sent back to the assistant"))
                          }}
                        >
                          Request rework
                        </Button>
                      ) : null}
                    </li>
                  )
                })}
              </ol>
            </article>
          ))}
        </div>
      </section>
    </div>
  )
}

function FileThumb({ name, contentType, src }: { name: string; contentType: string; src?: string }) {
  if (src || contentType.startsWith("image/")) return <img src={src} alt="" className="size-10 rounded object-cover" />
  const ext = name.split(".").pop()?.slice(0, 4).toUpperCase() || "FILE"
  return <span className="inline-flex size-10 items-center justify-center rounded bg-muted text-[10px] font-medium">{ext}</span>
}
