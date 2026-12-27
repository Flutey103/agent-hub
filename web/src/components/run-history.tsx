import { Check, CircleAlert } from "lucide-react"
import { useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { countCompletedSteps, formatRunDuration, RUN_BADGE_LABEL, runBadge, runTrigger, stepState, STEP_STATE_LABEL, type RunBadge, type StepState } from "../../../shared/run-history"
import { STALE_LABEL, STALE_MARKER } from "../../../shared/rework"
import { OUTPUT_LABEL, asKind } from "../../../shared/loop-output"
import { ChecklistThumbs } from "@/components/checklist-images"
import { MarkdownView } from "@/components/markdown-view"
import { AgentAvatar } from "@/components/agent-avatar"
import { Button } from "@/components/ui/button"
import { useIsDesktop } from "@/lib/media"
import { timeAgo, type Agent } from "@/lib/types"
import { cn } from "@/lib/utils"

const PAGE = 5

export interface HistoryRun {
  id: string
  status: string
  current_stage: number
  started_at: string
  completed_at?: string | null
}

export interface HistoryStep {
  title: string
  kind: "agent" | "approval"
  agent_id: string
  canRequestRework?: boolean
}

export interface HistoryTask {
  id: string
  status: string
  stage_index: number | null
  result_summary: string | null
  loop_run_id: string
  assignee_agent_id: string | null
  completed_at?: string | null
  expected_output?: string | null
  last_release_reason?: string | null
  images?: { url: string; alt: string }[]
}

export interface HistoryApproval {
  loop_run_id: string
  step_position: number
  summary: string
  status: string
  response: string | null
}

export interface HistoryFile {
  id: string
  name: string
  loop_run_id: string
  step_position: number | null
}

export interface HistoryRework {
  id: string
  loop_run_id: string
  step_position: number
  note: string
}

export function RunHistory({
  runs,
  steps,
  tasks,
  approvals,
  files,
  reworks,
  agents,
  scheduleKind,
  loopId,
  taskPath,
  filePath,
  onRework,
  initialOpenId,
  hasMoreRemote,
  loadingMore,
  onLoadMoreRemote,
}: {
  runs: HistoryRun[]
  steps: HistoryStep[]
  tasks: HistoryTask[]
  approvals: HistoryApproval[]
  files: HistoryFile[]
  reworks: HistoryRework[]
  agents: Agent[]
  scheduleKind?: string | null
  loopId: string
  taskPath: (id: string) => string
  filePath: (loopId: string, fileId: string) => string
  onRework: (runId: string, stepPosition: number) => void
  initialOpenId?: string | null
  hasMoreRemote?: boolean
  loadingMore?: boolean
  onLoadMoreRemote?: () => void
}) {
  const desktop = useIsDesktop()
  const [openId, setOpenId] = useState<string | null>(initialOpenId ?? null)
  const [shown, setShown] = useState(PAGE)
  const ordered = useMemo(() => [...runs].sort((left, right) => right.started_at.localeCompare(left.started_at)), [runs])
  const visible = ordered.slice(0, shown)
  const trigger = runTrigger(scheduleKind)
  const canLoadMore = shown < ordered.length || Boolean(hasMoreRemote)

  if (ordered.length === 0) return <p className="mt-3 text-sm text-muted-foreground">No runs yet.</p>

  return (
    <div className="mt-3 space-y-2">
      {visible.map((run, index) => {
        const built = steps.map((step, stepIndex) => {
          const task = tasks.find((item) => item.loop_run_id === run.id && item.stage_index === stepIndex)
          const approval = approvals.find((item) => item.loop_run_id === run.id && item.step_position === stepIndex)
          const stepFiles = files.filter((file) => file.loop_run_id === run.id && file.step_position === stepIndex)
          const notes = reworks.filter((item) => item.loop_run_id === run.id && item.step_position === stepIndex)
          const state = stepState({
            index: stepIndex,
            currentStage: run.current_stage,
            runStatus: run.status,
            taskStatus: task?.status,
            approvalStatus: approval?.status,
          })
          const agent = agents.find((item) => item.id === (task?.assignee_agent_id || step.agent_id))
          return { step, stepIndex, task, approval, stepFiles, notes, state, agent }
        })
        const states = built.map((item) => item.state)
        const completed = countCompletedSteps(states)
        const badge = runBadge({ status: run.status, completedSteps: completed, totalSteps: steps.length })
        const people = [...new Map(built.flatMap((item) => (item.agent ? [[item.agent.id, item.agent] as const] : []))).values()]
        const open = openId === run.id
        const number = ordered.length - index
        return (
          <article key={run.id} className="rounded-lg border">
            <button
              type="button"
              className="flex w-full min-h-11 flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 text-left"
              aria-expanded={open}
              onClick={() => setOpenId(open ? null : run.id)}
            >
              <span className="text-sm font-medium">Run {number}</span>
              <StatusBadge badge={badge} />
              <span className="text-xs text-muted-foreground">{trigger === "manual" ? "Manual" : "Schedule"}</span>
              <span className="text-xs text-muted-foreground">{timeAgo(run.started_at)}</span>
              <span className="text-xs text-muted-foreground">{formatRunDuration(run.started_at, run.completed_at ?? null)}</span>
              <span className="text-xs text-muted-foreground">{completed} of {steps.length} steps</span>
              <span className="ml-auto flex items-center gap-1">
                {people.map((agent) => (
                  <AgentAvatar key={agent.id} name={agent.name} avatarUrl={agent.avatar_url} seed={agent.id} size="sm" />
                ))}
              </span>
            </button>
            {open ? (
              <div className="border-t px-3 py-3">
                {desktop ? <HorizontalStepper items={built} loopId={loopId} taskPath={taskPath} filePath={filePath} onRework={onRework} runId={run.id} /> : <VerticalStepper items={built} loopId={loopId} taskPath={taskPath} filePath={filePath} onRework={onRework} runId={run.id} />}
              </div>
            ) : null}
          </article>
        )
      })}
      {canLoadMore ? (
        <Button
          variant="outline"
          className="w-full"
          disabled={loadingMore}
          onClick={() => {
            if (shown < ordered.length) {
              setShown((count) => count + PAGE)
              return
            }
            onLoadMoreRemote?.()
            setShown((count) => count + PAGE)
          }}
        >
          {loadingMore ? "Loading more runs…" : "Load more runs"}
        </Button>
      ) : null}
    </div>
  )
}

function StatusBadge({ badge }: { badge: RunBadge }) {
  const tone = badge === "failed" ? "bg-red-100 text-red-800" : badge === "running" ? "bg-primary/10 text-primary" : badge === "completed" ? "bg-emerald-100 text-emerald-800" : "bg-muted text-muted-foreground"
  return <span className={cn("rounded-full px-2 py-0.5 text-xs", tone)}>{RUN_BADGE_LABEL[badge]}</span>
}

interface BuiltStep {
  step: HistoryStep
  stepIndex: number
  task?: HistoryTask
  approval?: HistoryApproval
  stepFiles: HistoryFile[]
  notes: HistoryRework[]
  state: StepState
  agent?: Agent
}

function StepBody({ item, loopId, taskPath, filePath, onRework, runId }: { item: BuiltStep; loopId: string; taskPath: (id: string) => string; filePath: (loopId: string, fileId: string) => string; onRework: (runId: string, step: number) => void; runId: string }) {
  const summary = item.task?.result_summary || item.approval?.summary || item.notes[0]?.note || null
  const when = item.task?.completed_at
  const href = item.task ? taskPath(item.task.id) : null
  const body = (
    <>
      <div className="text-sm font-medium">{item.step.title || `Step ${item.stepIndex + 1}`}</div>
      <p className="mt-1 text-xs text-muted-foreground">
        {STEP_STATE_LABEL[item.state]}
        {item.agent ? ` · ${item.agent.name}` : item.step.kind === "approval" ? " · You" : ""}
        {when ? ` · ${timeAgo(when)}` : ""}
        {item.task?.last_release_reason === STALE_MARKER ? ` · ${STALE_LABEL}` : ""}
      </p>
      {item.task?.expected_output ? <p className="mt-1 text-xs text-muted-foreground">{OUTPUT_LABEL[asKind(item.task.expected_output)]}</p> : null}
      {summary && item.task?.expected_output === "brief" ? <div className="mt-1 line-clamp-6 text-xs"><MarkdownView content={summary} /></div> : summary ? <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{summary}</p> : null}
      {item.task?.expected_output === "csv" ? <p className="mt-1 text-xs text-muted-foreground">CSV table is on the task.</p> : null}
      {item.task?.expected_output === "checklist" ? <p className="mt-1 text-xs text-muted-foreground">Checklist picks are on the task.</p> : null}
      {item.approval?.summary && item.approval.summary !== summary ? <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{item.approval.summary}</p> : null}
    </>
  )
  return (
    <div className={cn("min-w-0 rounded-lg p-2", item.state === "active" && "bg-primary/10")}>
      {href ? <Link to={href} className="block min-h-11">{body}</Link> : <div className="min-h-11">{body}</div>}
      {item.task?.images?.length ? <ChecklistThumbs images={item.task.images} label={item.step.title} /> : null}
      {item.stepFiles.length > 0 ? (
        <div className="mt-1 flex flex-wrap gap-1">
          {item.stepFiles.map((file) => (
            <Link key={file.id} to={filePath(loopId, file.id)} className="inline-flex min-h-11 items-center rounded-md border px-2 text-xs">{file.name}</Link>
          ))}
        </div>
      ) : null}
      {item.approval?.response ? <p className="mt-1 text-xs text-muted-foreground">Response: {item.approval.response}</p> : null}
      {item.notes.map((note) => <p key={note.id} className="mt-1 text-xs text-muted-foreground">Rework: {note.note}</p>)}
      {item.state === "done" && item.step.kind === "agent" && item.step.canRequestRework ? (
        <Button variant="outline" className="mt-2" onClick={() => onRework(runId, item.stepIndex)}>Request rework</Button>
      ) : null}
    </div>
  )
}

function Node({ state, index }: { state: StepState; index: number }) {
  if (state === "done") return <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground"><Check className="size-4" /></span>
  if (state === "failed") return <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-red-600 text-white"><CircleAlert className="size-4" /></span>
  if (state === "active") return <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-medium text-primary-foreground">{index + 1}</span>
  return <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full border text-sm text-muted-foreground">{index + 1}</span>
}

function HorizontalStepper(props: { items: BuiltStep[]; loopId: string; taskPath: (id: string) => string; filePath: (loopId: string, fileId: string) => string; onRework: (runId: string, step: number) => void; runId: string }) {
  return (
    <ol className="flex gap-0 overflow-x-auto pb-1">
      {props.items.map((item, index) => (
        <li key={item.stepIndex} className="flex w-48 shrink-0 flex-col">
          <div className="flex items-center">
            <span className={cn("h-0.5 flex-1", index === 0 ? "bg-transparent" : props.items[index - 1]?.state === "done" ? "bg-primary" : "bg-border")} />
            <Node state={item.state} index={item.stepIndex} />
            <span className={cn("h-0.5 flex-1", index === props.items.length - 1 ? "bg-transparent" : item.state === "done" ? "bg-primary" : "bg-border")} />
          </div>
          <div className="px-1 pt-2">
            <StepBody item={item} loopId={props.loopId} taskPath={props.taskPath} filePath={props.filePath} onRework={props.onRework} runId={props.runId} />
          </div>
        </li>
      ))}
    </ol>
  )
}

function VerticalStepper(props: { items: BuiltStep[]; loopId: string; taskPath: (id: string) => string; filePath: (loopId: string, fileId: string) => string; onRework: (runId: string, step: number) => void; runId: string }) {
  return (
    <ol>
      {props.items.map((item, index) => (
        <li key={item.stepIndex} className="flex gap-3">
          <div className="flex flex-col items-center">
            <Node state={item.state} index={item.stepIndex} />
            {index < props.items.length - 1 ? <span className={cn("my-1 w-0.5 min-h-8 flex-1", item.state === "done" ? "bg-primary" : "bg-border")} /> : null}
          </div>
          <div className="min-w-0 flex-1 pb-3">
            <StepBody item={item} loopId={props.loopId} taskPath={props.taskPath} filePath={props.filePath} onRework={props.onRework} runId={props.runId} />
          </div>
        </li>
      ))}
    </ol>
  )
}
