import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronDown } from "lucide-react"
import { useEffect, useState } from "react"
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom"
import { toast } from "sonner"
import { productName } from "../../../shared/brand"
import { scheduleOf, type LoopSchedule } from "../../../shared/loop-schedule"
import { OUTPUT_PICKER, asKind, invalidLoopStepIndexes, normalizeSpec, type OutputKind, type OutputSpec } from "../../../shared/loop-output"
import { activationBlockers, stageDoneForSave, type StageDone } from "../../../shared/step-guide"
import { saveFailureMessage, stepForSave } from "../../../shared/loop-editor"
import { StepGuide } from "@/components/step-guide"
import { LoopScheduleForm } from "@/components/loop-schedule-form"
import { demoApprovals, demoLoopSteps, demoLoops, demoRuns, demoTasks } from "@/lib/demo-data"
import { loopApprovalLine } from "@/components/approval-card"
import { ActivateSwitch } from "@/components/activate-switch"
import { Button } from "@/components/ui/button"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { Field, Input, Textarea } from "@/components/ui/input"
import { Select } from "@/components/ui/menu"
import { ErrorText, LoadingBlock, PageHeader } from "@/components/ui-bits"
import { serverPost, serverSend } from "@/lib/api"
import { RunHistory } from "@/components/run-history"
import { useAgentDirectory, useAgentUseApprovals, useDesignSystems, useLoopSteps, useLoops, useMembers } from "@/lib/queries"
import { supabase } from "@/lib/supabase"
import { refreshLoopLists } from "@/lib/loop-refresh"
import { usePreviewLock } from "@/lib/task-actions"
import { cn, usePageTitle } from "@/lib/utils"
import { loadMismatch } from "../../../shared/analytics"
import { checkInSummary, hasCheckInSchedule } from "@/lib/check-in"
import { useCanAdmin, usePaths, useWorkspace } from "@/lib/workspace"
import { COMPLETION_OPTIONS, completionDescription, completionLabel, completionMode, type CompletionMode } from "../../../shared/loop-result"
import { PROSPECT_LOOP } from "@/config/workflows"

interface DraftStep {
  id?: string
  kind: "agent" | "approval"
  title: string
  instructions: string
  agent_id: string
  expected_output: OutputKind
  output_spec: OutputSpec
  use_approval_status?: "pending" | "approved" | "declined" | "revoked" | null
  use_approval_id?: string | null
  completion_mode?: CompletionMode
  document_destination?: "none" | "personal" | "folder"
  document_folder_id?: string | null
  reviewer_ids?: string[]
  can_request_rework?: boolean
  /** Keeps the staged form with this step when the list is reordered. Not saved. */
  local_key: string
  stage_done?: StageDone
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

function SpawnedTasks({ runs, spawned }: { runs: { id: string }[]; spawned: { id: string; title: string; source_loop_run_id: string | null }[] }) {
  const paths = usePaths()
  const runIds = new Set(runs.map((run) => run.id))
  const rows = spawned.filter((task) => task.source_loop_run_id && runIds.has(task.source_loop_run_id))
  if (!rows.length) return null
  return (
    <div className="mt-4">
      <h3 className="text-sm font-medium">Tasks created from these runs</h3>
      <ul className="mt-2 space-y-1">
        {rows.map((task) => (
          <li key={task.id}>
            <Link className="inline-flex min-h-11 items-center text-sm underline" to={paths.task(task.id)}>{task.title}</Link>
          </li>
        ))}
      </ul>
    </div>
  )
}

function CompletionModeField({ step, previous, onChange }: { step: DraftStep; previous?: DraftStep; onChange: (mode: CompletionMode) => void }) {
  const contacts = (step.kind === "agent" && step.expected_output === "contacts") || (step.kind === "approval" && previous?.expected_output === "contacts")
  const emails = (step.kind === "agent" && step.expected_output === "emails") || (step.kind === "approval" && previous?.expected_output === "emails")
  if (emails) return <p className="text-sm text-muted-foreground">Email drafts wait for a person. Each draft is approved, rejected, or edited before the loop continues. Just read and Just complete and progress are not available.</p>
  if (contacts) return <p className="text-sm text-muted-foreground">Contacts keep accept or reject. Each person is accepted or rejected before the loop continues.</p>
  const mode = completionMode(step.completion_mode)
  return (
    <Field label="When this finishes" hint={completionDescription(mode)}>
      <Select
        value={mode}
        onValueChange={(value) => onChange(completionMode(value))}
        options={COMPLETION_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
      />
    </Field>
  )
}

const emptyAgent = (): DraftStep => ({ kind: "agent", title: "", instructions: "", agent_id: "", expected_output: "brief", output_spec: {}, completion_mode: "read", local_key: crypto.randomUUID(), stage_done: {} })

function savedShape(step: DraftStep) {
  return {
    kind: step.kind,
    title: step.title,
    instructions: step.instructions,
    agent_id: step.agent_id,
    expected_output: step.expected_output,
    output_spec: step.output_spec,
    completion_mode: step.completion_mode ?? "read",
    document_destination: step.document_destination ?? "none",
    document_folder_id: step.document_folder_id ?? null,
    reviewer_ids: step.reviewer_ids ?? [],
    stage_done: step.stage_done ?? {},
  }
}

function remapIndexes(indexes: Set<number>, from: number, to: number): Set<number> {
  const next = new Set<number>()
  for (const item of indexes) {
    if (item === from) next.add(to)
    else if (item === to) next.add(from)
    else next.add(item)
  }
  return next
}

export default function WorkflowEditorPage() {
  const { id } = useParams()
  const creating = !id
  const [name, setName] = useState(() => (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("template") === "prospect" ? PROSPECT_LOOP.name : ""))
  usePageTitle(`${creating ? "New loop" : name.trim() || "Loop"} — ${productName}`)
  const paths = usePaths()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { workspaceId, demo, userId } = useWorkspace()
  const canAdmin = useCanAdmin()
  const locked = usePreviewLock()
  const agentsQuery = useAgentDirectory()
  const loopList = useLoops()
  const stepList = useLoopSteps()
  const useApprovals = useAgentUseApprovals()
  const members = useMembers()
  const memberNames = useQuery({
    queryKey: ["member-names", workspaceId, demo],
    enabled: !demo,
    queryFn: async () => {
      const { data, error } = await supabase.from("profiles").select("user_id, display_name")
      if (error) return [] as { user_id: string; display_name: string | null }[]
      return (data ?? []) as { user_id: string; display_name: string | null }[]
    },
  })
  const [steps, setSteps] = useState<DraftStep[]>([])
  const [freshSteps, setFreshSteps] = useState<Set<number>>(new Set())
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null)
  const [savedNotice, setSavedNotice] = useState(false)
  const [designSystemId, setDesignSystemId] = useState<string | null>(null)
  const [searchParams] = useSearchParams()
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [schedule, setSchedule] = useState<LoopSchedule>(() => scheduleOf({}))
  const [overlap, setOverlap] = useState<"wait" | "stack">("wait")
  const [maxQueued, setMaxQueued] = useState(5)
  const [scheduleReady, setScheduleReady] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [openSteps, setOpenSteps] = useState<Set<number>>(() => new Set([0]))
  const [invalidSteps, setInvalidSteps] = useState<number[]>([])

  const designSystems = useDesignSystems()
  const folderQuery = useQuery({
    queryKey: ["document-folders", workspaceId, demo],
    enabled: Boolean(workspaceId) && !demo,
    queryFn: () => serverSend<{ folders: { id: string; name: string; kind: string; parent_id: string | null }[] }>("GET", `/workspaces/${workspaceId}/document-folders`),
  })
  const detail = useQuery({
    queryKey: ["loop-detail", workspaceId, id, demo],
    enabled: Boolean(id) && !demo,
    refetchOnMount: "always",
    queryFn: () =>
      serverSend<{
        loop: { name: string; is_active?: boolean; design_system_id?: string | null; overlap_policy?: "wait" | "stack"; max_queued?: number; schedule_kind?: LoopSchedule["kind"]; schedule_interval?: number | null; schedule_time?: string | null; schedule_days?: number[] | null; schedule_timezone?: string | null; cron?: string | null }
        steps: DraftStep[]
        runs: { id: string; status: string; current_stage: number; started_at: string; completed_at?: string | null; waiting_on?: string | null }[]
        approvals: DetailApproval[]
        files: DetailFile[]
        tasks: DetailTask[]
        reworks: { id: string; loop_run_id: string; step_position: number; note: string }[]
        spawned?: { id: string; title: string; status: string; source_loop_run_id: string | null }[]
      }>("GET", `/workspaces/${workspaceId}/loops/${id}`),
  })

  const sampleLoop = demo ? demoLoops.find((item) => item.id === id) : undefined
  const sample = Boolean(sampleLoop)
  useEffect(() => {
    if (loaded || creating) return
    if (sample) {
      setSteps(demoLoopSteps.filter((step) => step.loop_id === id).map((step) => {
        const draft = { kind: step.kind, title: step.title, instructions: step.instructions, agent_id: step.agent_id ?? "", expected_output: asKind((step as { expected_output?: string }).expected_output), output_spec: normalizeSpec(asKind((step as { expected_output?: string }).expected_output), (step as { output_spec?: unknown }).output_spec), completion_mode: completionMode((step as { completion_mode?: string }).completion_mode) }
        return { ...draft, can_request_rework: true, local_key: step.id, stage_done: stageDoneForSave(draft, undefined) }
      }))
      setName(sampleLoop?.name ?? "")
      setDesignSystemId(null)
      setLoaded(true)
      return
    }
    if (!detail.isFetchedAfterMount || !detail.data) return
    if (detail.data) {
      setName(detail.data.loop.name)
      setDesignSystemId(detail.data.loop.design_system_id ?? null)
      if (searchParams.get("template") === "prospect" && detail.data.steps.length === 0) {
        const agentId = agentsQuery.data?.[0]?.id ?? ""
        setSteps([
          { kind: "agent", title: PROSPECT_LOOP.steps[0].title, instructions: PROSPECT_LOOP.steps[0].instructions, agent_id: agentId, expected_output: "contacts", output_spec: normalizeSpec("contacts", { review_note: PROSPECT_LOOP.steps[1].instructions }), completion_mode: "approval", local_key: crypto.randomUUID(), stage_done: {} },
          { kind: "agent", title: PROSPECT_LOOP.steps[2].title, instructions: PROSPECT_LOOP.steps[2].instructions, agent_id: agentId, expected_output: "brief", output_spec: {}, completion_mode: "read", local_key: crypto.randomUUID(), stage_done: {} },
        ])
      } else {
        setSteps(detail.data.steps.map((step) => {
          const draft = { kind: step.kind, title: step.title, instructions: step.instructions ?? "", agent_id: step.agent_id ?? "", expected_output: asKind((step as { expected_output?: string }).expected_output), completion_mode: completionMode(step.completion_mode) }
          return { ...draft, output_spec: normalizeSpec(draft.expected_output, (step as { output_spec?: unknown }).output_spec), use_approval_status: step.use_approval_status ?? null, use_approval_id: (step as { use_approval_id?: string | null }).use_approval_id ?? null, document_destination: step.document_destination === "personal" || step.document_destination === "folder" ? step.document_destination : "none", document_folder_id: step.document_folder_id ?? null, reviewer_ids: step.reviewer_ids ?? [], can_request_rework: step.can_request_rework === true, local_key: step.id ?? crypto.randomUUID(), stage_done: stageDoneForSave(draft, (step as { stage_done?: unknown }).stage_done ?? {}) }
        }))
      }
      setLoaded(true)
    }
  }, [agentsQuery.data, creating, detail.data, detail.isFetchedAfterMount, id, loaded, sample, sampleLoop, searchParams])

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
    if (!detail.isFetchedAfterMount || !detail.data?.loop) return
    if (detail.data?.loop) {
      setSchedule(scheduleOf(detail.data.loop))
      setOverlap(detail.data.loop.overlap_policy ?? "wait")
      setMaxQueued(detail.data.loop.max_queued ?? 5)
      setScheduleReady(true)
    }
  }, [creating, detail.data, detail.isFetchedAfterMount, id, sample, scheduleReady])

  function pageSnapshot() {
    return JSON.stringify({
      name: name.trim(),
      designSystemId,
      schedule,
      overlap,
      maxQueued,
      steps: steps.map(savedShape),
    })
  }
  const snapshot = pageSnapshot()
  const dirty = savedSnapshot !== null && snapshot !== savedSnapshot
  useEffect(() => {
    if (!loaded || !scheduleReady || savedSnapshot) return
    setSavedSnapshot(pageSnapshot())
  }, [savedSnapshot, loaded, scheduleReady, name, steps, schedule, overlap, maxQueued, designSystemId])
  useEffect(() => {
    if (dirty) setSavedNotice(false)
  }, [dirty])
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    const onClick = (event: MouseEvent) => {
      const anchor = (event.target as HTMLElement | null)?.closest("a")
      if (!anchor) return
      const href = anchor.getAttribute("href")
      if (!href || href.startsWith("#")) return
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
      if (!window.confirm("This loop has unsaved changes. Leave without saving?")) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.addEventListener("beforeunload", warn)
    document.addEventListener("click", onClick, true)
    return () => {
      window.removeEventListener("beforeunload", warn)
      document.removeEventListener("click", onClick, true)
    }
  }, [dirty])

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
                .then(async (created) => {
                  await refreshLoopLists(qc)
                  navigate(`${paths.loop(created.loop.id)}${searchParams.get("template") === "prospect" ? "?template=prospect" : ""}`)
                })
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
  const liveRun = demoRuns.find((run) => run.id === "run-live")
  const doneRun = demoRuns.find((run) => run.id === "run-done")
  const historyRuns = sample && liveRun && doneRun
    ? [
        { ...liveRun, current_stage: 1 },
        { id: "run-failed", status: "failed", current_stage: 1, started_at: doneRun.started_at, completed_at: liveRun.started_at },
        doneRun,
      ]
    : runs
  const tasks = sample
    ? [
        { id: "sample-task", title: "Research the week (sample)", status: "done", stage_index: 0, result_summary: "Three notes from last week, ready for approval.", loop_run_id: "run-live", assignee_agent_id: "agent-claude", completed_at: liveRun?.started_at ?? null, expected_output: "checklist", images: [{ url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", alt: "Research visual" }] },
        { id: "sample-active", title: "Approve the briefing (sample)", status: "awaiting_human", stage_index: 1, result_summary: "Waiting for a decision.", loop_run_id: "run-live", assignee_agent_id: null, completed_at: null },
        { id: "sample-failed", title: "Approve the briefing (sample)", status: "failed", stage_index: 1, result_summary: "The source file had no rows.", loop_run_id: "run-failed", assignee_agent_id: "agent-claude", completed_at: liveRun?.started_at ?? null },
      ]
    : (detail.data?.tasks ?? [])
  const files = sample
    ? [
        { id: "file-md", name: "briefing-sample.md", loop_run_id: "run-live", step_position: 0, content_type: "text/markdown" },
        { id: "file-pdf", name: "brief-sample.pdf", loop_run_id: "run-live", step_position: 0, content_type: "application/pdf" },
        { id: "file-img", name: "sketch-sample.svg", loop_run_id: "run-live", step_position: 0, content_type: "image/svg+xml" },
      ]
    : (detail.data?.files ?? [])
  const reworks = sample ? [{ id: "rw-sample", loop_run_id: "run-live", step_position: 0, note: "Sample rework. Ask Claude to name the source of each note." }] : ((detail.data?.reworks ?? []) as { id: string; loop_run_id: string; step_position: number; note: string }[])

  function revealStep(index: number) {
    setOpenSteps((current) => new Set(current).add(index))
    requestAnimationFrame(() => document.getElementById(`loop-step-${index}`)?.scrollIntoView({ block: "nearest" }))
  }

  function move(index: number, direction: -1 | 1) {
    const target = index + direction
    if (target < 0 || target >= steps.length) return
    setSteps((current) => {
      const next = [...current]
      const [item] = next.splice(index, 1)
      next.splice(target, 0, item)
      return next
    })
    setOpenSteps((current) => {
      const next = new Set<number>()
      for (const item of current) {
        if (item === index) next.add(target)
        else if (item === target) next.add(index)
        else next.add(item)
      }
      return next
    })
    setFreshSteps((current) => remapIndexes(current, index, target))
    setInvalidSteps([])
  }

  function removeStep(index: number) {
    setSteps((current) => current.filter((_, item) => item !== index))
    setOpenSteps((current) => {
      const next = new Set<number>()
      for (const item of current) {
        if (item === index) continue
        next.add(item > index ? item - 1 : item)
      }
      return next
    })
    setFreshSteps((current) => {
      const next = new Set<number>()
      for (const item of current) {
        if (item === index) continue
        next.add(item > index ? item - 1 : item)
      }
      return next
    })
    setInvalidSteps([])
  }

  function addStep(step: DraftStep) {
    const index = steps.length
    setSteps((current) => [...current, step])
    setFreshSteps((current) => new Set(current).add(index))
    revealStep(index)
  }

  async function save() {
    const trimmedName = name.trim()
    if (trimmedName.length < 1 || trimmedName.length > 80) {
      setError("Name must be 1-80 characters.")
      setSavedNotice(false)
      return
    }
    const invalid = invalidLoopStepIndexes(steps)
    if (invalid.length) {
      setInvalidSteps(invalid)
      setError("Every step needs a title.")
      setSavedNotice(false)
      revealStep(invalid[0])
      return
    }
    if (!id || !savedSnapshot || locked("Saving the loop")) return
    const previous = JSON.parse(savedSnapshot) as {
      name: string
      designSystemId: string | null
      schedule: LoopSchedule
      overlap: "wait" | "stack"
      maxQueued: number
      steps: ReturnType<typeof savedShape>[]
    }
    setInvalidSteps([])
    setBusy(true)
    setError(null)
    const savedParts: string[] = []
    const next = { ...previous }
    let part = "loop"
    try {
      if (previous.name !== trimmedName) {
        part = "name"
        await serverPost(`/workspaces/${workspaceId}/loops/${id}`, { name: trimmedName })
        setName(trimmedName)
        next.name = trimmedName
        savedParts.push("name")
      }
      if (previous.designSystemId !== designSystemId) {
        part = "design system"
        await serverPost(`/workspaces/${workspaceId}/loops/${id}/design-system`, { design_system_id: designSystemId })
        next.designSystemId = designSystemId
        savedParts.push("design system")
      }
      if (JSON.stringify({ schedule: previous.schedule, overlap: previous.overlap, maxQueued: previous.maxQueued }) !== JSON.stringify({ schedule, overlap, maxQueued })) {
        part = "schedule"
        await serverPost(`/workspaces/${workspaceId}/loops/${id}/schedule`, {
          kind: schedule.kind,
          interval: schedule.interval,
          time: schedule.time,
          days: schedule.days,
          timezone: schedule.timezone,
          cron: schedule.cron,
          overlap,
          max_queued: maxQueued,
        })
        next.schedule = schedule
        next.overlap = overlap
        next.maxQueued = maxQueued
        savedParts.push("schedule")
      }
      if (JSON.stringify(previous.steps) !== JSON.stringify(steps.map(savedShape))) {
        part = "steps"
        await serverPost(`/workspaces/${workspaceId}/loops/${id}/steps`, { steps: steps.map(stepForSave) })
        next.steps = steps.map(savedShape)
        savedParts.push("steps")
      }
      setSavedSnapshot(JSON.stringify(next))
      setFreshSteps(new Set())
      setSavedNotice(true)
      toast("Saved")
    } catch (saveError) {
      setSavedSnapshot(JSON.stringify(next))
      setSavedNotice(false)
      setError(saveFailureMessage(savedParts, part, (saveError as Error).message))
      return
    } finally {
      setBusy(false)
    }
    try {
      await refreshLoopLists(qc)
    } catch (refreshError) {
      toast.error((refreshError as Error).message)
    }
  }

  if (!demo && (detail.isLoading || (Boolean(id) && !detail.isFetchedAfterMount && !detail.error))) return <LoadingBlock />
  if (!demo && detail.error) return <ErrorText message={detail.error.message} />

  function setReturn(index: number, kind: OutputKind) {
    setSteps((current) => current.map((step, item) => (item === index ? {
      ...step,
      expected_output: kind,
      output_spec: normalizeSpec(kind, step.output_spec),
      completion_mode: kind === "contacts" || kind === "emails" || kind === "checklist" || kind === "image_selects" ? "approval" : step.completion_mode,
      stage_done: kind === "contacts" || kind === "emails" || kind === "checklist" || kind === "image_selects" ? { ...step.stage_done, action: true } : step.stage_done,
    } : step)))
  }

  function update(index: number, patch: Partial<DraftStep>) {
    setSteps((current) => current.map((step, item) => (item === index ? { ...step, ...patch } : step)))
    setInvalidSteps((current) => current.filter((item) => item !== index))
  }

  return (
    <div className="pb-28">
      <Link to={paths.loops} className="mb-3 inline-flex min-h-11 items-center text-sm text-muted-foreground">
        Loops
      </Link>
      <PageHeader
        title={sample ? sampleLoop?.name || "Loop" : name.trim() || "Loop"}
        description={sample ? "Sample loop. Nothing you change here is saved. A loop runs only when it is Active and an assistant checks in." : "Steps run in order. Turn it Active for an assistant to pick up the next check-in. An approval stops in your inbox."}
        actions={
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
          {canAdmin && id ? (
            <Button variant="outline" className="w-full sm:w-auto" onClick={() => setConfirmDelete(true)}>Delete</Button>
          ) : null}
          <ActivateSwitch
            active={sample ? Boolean(sampleLoop?.is_active) : Boolean(detail.data?.loop.is_active)}
            disabled={busy}
            onChange={(active) => {
              const blockers = activationBlockers(steps)
              if (active && blockers.length) {
                setError(blockers.join(" "))
                return
              }
              const owner = agents.find((agent) => agent.id === steps.find((step) => step.kind === "agent")?.agent_id)
              const summary = owner ? checkInSummary(owner) : null
              const warning = !owner ? null : !hasCheckInSchedule(owner) ? `${owner.name} has no check-in schedule.` : summary?.overdue ? `${owner.name} is overdue for a check-in.` : null
              if (sample || locked(active ? "Activating a loop" : "Deactivating a loop")) {
                if (active && warning) toast(warning)
                return
              }
              setBusy(true)
              void serverPost(`/workspaces/${workspaceId}/loops/${id}/pause`, { paused: !active })
                .then(() => {
                  toast(active ? "Active" : "Inactive. A run already going will finish.")
                  if (active && warning) toast(warning)
                  return refreshLoopLists(qc)
                })
                .catch((saveError: Error) => setError(saveError.message))
                .finally(() => setBusy(false))
            }}
          />
          </div>
        }
      />
      {!(sample ? Boolean(sampleLoop?.is_active) : Boolean(detail.data?.loop.is_active)) && activationBlockers(steps).length ? (
        <ul className="mb-3 space-y-1 rounded-md border border-amber-200 bg-amber-50 px-3 py-3 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100" aria-label="What is blocking this loop">
          {activationBlockers(steps).map((line) => <li key={line}>{line}</li>)}
        </ul>
      ) : null}
      {detail.data?.runs?.some((run) => run.waiting_on === "approval") ? (
        <p className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-3 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">This run is waiting on the assistant owner's approval. It has not failed.</p>
      ) : null}
      {(() => {
        const runList = sample ? demoRuns.filter((run) => run.loop_id === id) : (detail.data?.runs ?? [])
        const running = runList.find((run) => run.status === "running")
        const index = running ? running.current_stage : steps.findIndex((step) => step.kind === "agent")
        const focus = steps[index]
        const owner = focus?.kind === "agent" ? agents.find((agent) => agent.id === focus.agent_id) : undefined
        if (!owner) return null
        const summary = checkInSummary(owner)
        if (!hasCheckInSchedule(owner)) return <p className="mb-3 text-sm text-amber-800 dark:text-amber-200">{owner.name} has no check-in schedule. This step waits until they call in.</p>
        if (summary.overdue) return <p className="mb-3 text-sm text-amber-800 dark:text-amber-200">{owner.name} is overdue for a check-in. {summary.line}</p>
        return null
      })()}
      {error ? <ErrorText message={error} /> : null}
      <div className="mb-4">
        <Field label="Name">
          <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} aria-label="Loop name" className="w-full" />
        </Field>
      </div>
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
      <div className="mt-6 flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => setOpenSteps(new Set(steps.map((_, index) => index)))}>Expand all</Button>
        <Button type="button" variant="outline" onClick={() => setOpenSteps(new Set())}>Collapse all</Button>
      </div>
      <div className="mt-3">
        {steps.map((step, index) => {
          const owner = agents.find((agent) => agent.id === step.agent_id)
          const open = openSteps.has(index)
          const invalid = invalidSteps.includes(index)
          const summary = (step.title || step.instructions || "Untitled step").replace(/\s+/g, " ").trim()
          const short = summary.length > 48 ? `${summary.slice(0, 47)}…` : summary
          const panelId = `loop-step-panel-${index}`
          return (
            <div key={step.local_key}>
              <section id={`loop-step-${index}`} className={cn("rounded-lg border bg-card shadow-sm", invalid && "border-red-400")}>
              <div className="flex items-stretch">
                <button
                  type="button"
                  className="flex min-h-11 min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  aria-expanded={open}
                  aria-controls={panelId}
                  aria-invalid={invalid || undefined}
                  onClick={() => setOpenSteps((current) => {
                    const next = new Set(current)
                    if (next.has(index)) next.delete(index)
                    else next.add(index)
                    return next
                  })}
                >
                  <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-foreground text-xs font-medium text-background">{index + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{short}</span>
                    <span className="mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                      <span>{step.kind === "approval" ? "You" : owner?.name ?? "No assistant"}</span>
                      {step.kind === "agent" ? <span>{OUTPUT_PICKER[step.expected_output]}</span> : <span>{completionLabel(step.completion_mode)}</span>}
                      {step.kind === "agent" && steps[index + 1]?.kind === "approval" ? <span>{completionMode(steps[index + 1]?.completion_mode) === "progress" ? "Then it continues" : completionMode(steps[index + 1]?.completion_mode) === "read" ? "Then you read it" : "Then you approve"}</span> : null}
                      {step.kind === "agent" && (index === steps.length - 1 || completionMode(step.completion_mode) === "progress") ? <span>{completionLabel(step.completion_mode)}</span> : null}
                      {step.use_approval_status === "pending" ? <span className="basis-full font-medium text-amber-800 dark:text-amber-200">{loopApprovalLine(useApprovals.data ?? [], step, id) ?? "Waiting on the owner's approval"}</span> : null}
                      {step.use_approval_status === "approved" ? <span>{loopApprovalLine(useApprovals.data ?? [], step, id) ?? "Owner approved"}</span> : null}
                      {step.use_approval_status === "declined" || step.use_approval_status === "revoked" ? <span className="basis-full font-medium text-red-700 dark:text-red-300">{loopApprovalLine(useApprovals.data ?? [], step, id) ?? "Owner declined. This step will not run."}</span> : null}
                      {invalid ? <span className="font-medium text-red-700 dark:text-red-300">Check this step</span> : null}
                    </span>
                  </span>
                  <ChevronDown className={cn("size-4 shrink-0 transition-transform", open && "rotate-180")} />
                </button>
                <div className="flex shrink-0 items-center pr-1">
                  <Button variant="ghost" className="px-3" disabled={index === 0} onClick={() => move(index, -1)} aria-label={`Move step ${index + 1} up`}>
                    Up
                  </Button>
                  <Button variant="ghost" className="px-3" disabled={index === steps.length - 1} onClick={() => move(index, 1)} aria-label={`Move step ${index + 1} down`}>
                    Down
                  </Button>
                </div>
              </div>
              <div id={panelId} hidden={!open} className="space-y-2 border-t px-3 py-3">
                {step.kind === "agent" ? (
                  <StepGuide
                    step={step}
                    fresh={freshSteps.has(index)}
                    nudge={invalid && !step.title.trim() ? "title" : invalid && !step.agent_id ? "agent" : null}
                    agents={agents}
                    userId={userId}
                    members={members.data ?? []}
                    memberNames={memberNames.data ?? []}
                    folders={folderQuery.data?.folders ?? []}
                    designSystems={designSystems.data ?? []}
                    designSystemId={designSystemId}
                    loopId={id}
                    onDesignSystem={sample ? undefined : setDesignSystemId}
                    stepId={sample ? demoLoopSteps.find((item) => item.loop_id === id && item.position === index)?.id : (detail.data?.steps?.[index] as { id?: string } | undefined)?.id}
                    onChange={(patch) => update(index, patch)}
                    onReturn={(kind) => setReturn(index, kind)}
                  />
                ) : (
                  <>
                <Field label="Title">
                  <Input value={step.title} onChange={(event) => update(index, { title: event.target.value })} maxLength={200} />
                </Field>
                <Field label="Instructions">
                  <Textarea value={step.instructions} onChange={(event) => update(index, { instructions: event.target.value })} maxLength={8000} />
                </Field>
                <p className="text-sm text-muted-foreground">This older review step stays here. New reviews are chosen on the assistant step.</p>
                <CompletionModeField step={step} previous={steps[index - 1]} onChange={(mode) => update(index, { completion_mode: mode })} />
                  </>
                )}
                <Button variant="ghost" onClick={() => removeStep(index)}>
                  Delete step
                </Button>
              </div>
              </section>
              {index < steps.length - 1 ? (
                <div className="flex justify-center py-1 text-muted-foreground" aria-hidden>
                  <ChevronDown className="size-4" />
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
      <div className="mt-3">
        <Button variant="outline" className="w-full sm:w-auto" onClick={() => addStep(emptyAgent())}>
          Add step
        </Button>
      </div>
      <div className="fixed inset-x-0 z-20 border-t bg-background/95 px-4 py-3 backdrop-blur bottom-[calc(3.5rem+env(safe-area-inset-bottom))] pb-3 md:bottom-0 md:z-30 md:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 sm:flex-row sm:items-center">
          <Button type="button" className="w-full sm:w-auto" disabled={busy || !dirty} onClick={() => void save()}>
            {busy ? "Saving…" : "Save"}
          </Button>
          {savedNotice && !dirty ? <p className="text-sm text-muted-foreground" role="status">Saved.</p> : null}
          {dirty ? <p className="text-sm text-amber-800 dark:text-amber-200" role="status">Unsaved changes.</p> : null}
          {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
        </div>
      </div>
      <section className="mt-8">
        <h2 className="text-sm font-medium">Run history</h2>
        <p className="mt-1 text-xs text-muted-foreground">Each run opens into the steps. A step still links to its task, files, and rework note.</p>
        <RunHistory
          runs={historyRuns}
          steps={steps.map((step) => ({ title: step.title, kind: step.kind, agent_id: step.agent_id, canRequestRework: step.can_request_rework }))}
          tasks={tasks}
          approvals={approvals}
          files={files}
          reworks={reworks}
          agents={agentsQuery.data ?? []}
          scheduleKind={sample ? sampleLoop?.schedule_kind : detail.data?.loop.schedule_kind}
          loopId={id ?? ""}
          taskPath={paths.task}
          filePath={paths.loopFile}
          initialOpenId={searchParams.get("run")}
          onRework={(runId, stepPosition) => {
            if (sample) {
              toast("Sample rework", { description: "This reopens the step for the assistant who just finished it." })
              return
            }
            const note = window.prompt("What should the assistant change?")
            if (!note?.trim() || locked("Requesting rework")) return
            void serverPost(`/workspaces/${workspaceId}/loop-reworks`, { loop_run_id: runId, step_position: stepPosition, note: note.trim() }).then(async () => {
              await refreshLoopLists(qc)
              toast("Sent back to the assistant")
            }).catch((reworkError: Error) => toast.error(reworkError.message))
          }}
        />
        <SpawnedTasks runs={historyRuns} spawned={sample ? demoTasks.flatMap((task) => task.source_loop_run_id ? [{ id: task.id, title: task.title, status: task.status, source_loop_run_id: task.source_loop_run_id }] : []) : (detail.data?.spawned ?? [])} />
      </section>
      <ResponsiveDialog open={confirmDelete} onOpenChange={setConfirmDelete} title="Delete this loop?" description="The loop leaves the list. Assistants will not see it, and no new run will be scheduled. Runs, files, and tasks that already exist stay.">
        <div className="grid gap-2">
          <Button
            variant="destructive"
            className="w-full"
            disabled={busy}
            onClick={() => {
              if (!id || locked("Deleting a loop")) return
              setBusy(true)
              void serverPost(`/workspaces/${workspaceId}/loops/${id}/archive`)
                .then(async () => {
                  toast("Loop deleted")
                  await refreshLoopLists(qc)
                  navigate(paths.loops)
                })
                .catch((saveError: Error) => setError(saveError.message))
                .finally(() => setBusy(false))
            }}
          >
            Delete loop
          </Button>
          <Button variant="outline" className="w-full" onClick={() => setConfirmDelete(false)}>Keep it</Button>
        </div>
      </ResponsiveDialog>
    </div>
  )
}
