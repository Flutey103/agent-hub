import { useQuery } from "@tanstack/react-query"
import { useMemo, useState } from "react"
import { Link, useParams } from "react-router-dom"
import { productName } from "../../../shared/brand"
import { agentMetrics, firstAgentByLoop, formatDuration, formatRate, loadMismatch, trend, type RangeDays } from "../../../shared/analytics"
import { Button } from "@/components/ui/button"
import { ErrorText, LoadingBlock, PageHeader } from "@/components/ui-bits"
import { useActivity, useAgentCheckIns, useAgents, useApprovalHistory, useLoopRuns, useLoopSteps, useLoops, useReworkHistory, useServiceEvents, useTasks, useToolCalls } from "@/lib/queries"
import { estimatedNextCheckIn, formatNextCheckIn, usualCheckIn, type NextCheckInEstimate } from "../../../shared/usual-check-in"
import { serverSend } from "@/lib/api"
import { cn, usePageTitle } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

const RANGES: RangeDays[] = [7, 30, 90]

export default function AnalyticsPage() {
  const { agentId } = useParams()
  const paths = usePaths()
  const { demo, workspaceId } = useWorkspace()
  usePageTitle(`Analytics — ${productName}`)
  const [days, setDays] = useState<RangeDays>(30)
  const agents = useAgents()
  const tasks = useTasks()
  const activity = useActivity(800)
  const calls = useToolCalls()
  const checkIns = useAgentCheckIns()
  const remoteEstimates = useQuery({
    queryKey: ["check-in-estimates", workspaceId, demo],
    enabled: !demo,
    queryFn: () => serverSend<{ estimates: { id: string; estimate: NextCheckInEstimate }[] }>("GET", `/workspaces/${workspaceId}/analytics/check-ins`),
  })
  const runs = useLoopRuns()
  const slots = useServiceEvents()
  const loops = useLoops()
  const steps = useLoopSteps()
  const approvals = useApprovalHistory()
  const reworks = useReworkHistory()

  const owners = useMemo(() => firstAgentByLoop(steps.data ?? []), [steps.data])
  const rows = useMemo(() => {
    const list = agents.data ?? []
    return list.map((agent) => {
      const owned = [...owners.entries()].filter(([, owner]) => owner === agent.id).map(([loopId]) => loopId)
      const input = {
        days,
        agentId: agent.id,
        checkInKind: agent.check_in_kind,
        firstAgentLoopIds: owned,
        tasks: tasks.data ?? [],
        activity: activity.data ?? [],
        calls: calls.data ?? [],
        runs: runs.data ?? [],
        slots: slots.data ?? [],
        approvals: approvals.data ?? [],
        reworks: reworks.data ?? [],
      }
      const metrics = agentMetrics(input)
      const visits = (checkIns.data ?? []).filter((visit) => visit.agent_id === agent.id).map((visit) => visit.checked_in_at)
      const usual = usualCheckIn(visits, agent.last_check_in_at)
      const remote = remoteEstimates.data?.estimates.find((item) => item.id === agent.id)?.estimate
      const next = agent.is_active ? remote ?? estimatedNextCheckIn({ times: visits, lastCheckInAt: agent.last_check_in_at, timeZone: agent.check_in_timezone }) : null
      const advice = loadMismatch({
        agent,
        loops: loops.data ?? [],
        steps: steps.data ?? [],
        queueDepth: metrics.queueDepth,
        observedPerCheckIn: metrics.tasksPerCheckIn,
      })
      return { agent, metrics, usual, next, advice, points: trend(input) }
    }).sort((left, right) => (right.metrics.completionRate ?? -1) - (left.metrics.completionRate ?? -1) || right.metrics.completed - left.metrics.completed)
  }, [agents.data, owners, days, tasks.data, activity.data, calls.data, checkIns.data, remoteEstimates.data, runs.data, slots.data, approvals.data, reworks.data, loops.data, steps.data])

  if (agents.isLoading || tasks.isLoading) return <LoadingBlock />
  if (agents.error) return <ErrorText message={agents.error.message} />
  const focus = agentId ? rows.find((row) => row.agent.id === agentId) : null
  const totals = rows.reduce(
    (sum, row) => ({
      completed: sum.completed + row.metrics.completed,
      released: sum.released + row.metrics.released,
      failed: sum.failed + row.metrics.failed,
      missed: sum.missed + row.metrics.missed,
      queue: sum.queue + row.metrics.queueDepth,
    }),
    { completed: 0, released: 0, failed: 0, missed: 0, queue: 0 },
  )
  const attempts = totals.completed + totals.released + totals.failed

  return (
    <div className="space-y-4">
      <PageHeader
        title={focus ? focus.agent.name : "Analytics"}
        description={focus ? "How this assistant is keeping up." : "How the assistants in this workspace are keeping up."}
        actions={
          <div className="flex flex-wrap gap-2">
            {RANGES.map((range) => (
              <Button key={range} variant={days === range ? "default" : "outline"} onClick={() => setDays(range)} aria-pressed={days === range}>
                {range} days
              </Button>
            ))}
          </div>
        }
      />
      {focus ? (
        <Link to={paths.analytics} className="inline-flex min-h-11 items-center text-sm text-muted-foreground">
          All assistants
        </Link>
      ) : null}
      {demo ? <p className="text-xs text-muted-foreground">Sample figures from the preview workspace.</p> : null}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Completed" value={String(focus ? focus.metrics.completed : totals.completed)} />
        <Stat label="Completion" value={formatRate(focus ? focus.metrics.completionRate : attempts ? totals.completed / attempts : null)} />
        <Stat label="Missed slots" value={String(focus ? focus.metrics.missed : totals.missed)} />
        <Stat label="Queue" value={String(focus ? focus.metrics.queueDepth : totals.queue)} />
      </div>
      {(focus ? [focus] : rows.filter((row) => row.advice)).map((row) =>
        row.advice ? (
          <p key={row.agent.id} className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
            <span className="font-medium">{row.advice.headline}</span>
            {focus ? null : ` · ${row.agent.name}`}
            <span className="mt-1 block">{row.advice.body}</span>
          </p>
        ) : null,
      )}
      {focus ? <AgentDetail row={focus} /> : null}
      <section className="space-y-3">
        <h2 className="text-sm font-medium">Comparison</h2>
        <div className="space-y-2 md:hidden">
          {rows.map((row) => (
            <Link key={row.agent.id} to={paths.agentAnalytics(row.agent.id)} className={cn("block rounded-lg border p-3", row.agent.id === agentId && "border-foreground")}>
              <p className="font-medium">{row.agent.name}</p>
              <p className="mt-1 text-sm text-muted-foreground">{row.metrics.completed} done · {formatRate(row.metrics.completionRate)} · pickup {formatDuration(row.metrics.pickupMedianMs)} · {row.metrics.missed} missed</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Usual interval {row.usual.short}.
                {row.next ? ` Estimated next check-in ${nextCheckInText(row.next)}.` : ""}
                {" "}Check-ins counted here are still every list_my_tasks call.
              </p>
            </Link>
          ))}
        </div>
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th className="py-2 pr-3 font-medium">Assistant</th>
                <th className="py-2 pr-3 font-medium">Done</th>
                <th className="py-2 pr-3 font-medium">Rate</th>
                <th className="py-2 pr-3 font-medium">Pickup</th>
                <th className="py-2 pr-3 font-medium">Finish</th>
                <th className="py-2 pr-3 font-medium">On time</th>
                <th className="py-2 pr-3 font-medium">Missed</th>
                <th className="py-2 pr-3 font-medium">Usual interval</th>
                <th className="py-2 pr-3 font-medium">Next check-in</th>
                <th className="py-2 pr-3 font-medium">Per check-in</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.agent.id} className="border-t">
                  <td className="py-2 pr-3"><Link className="underline-offset-4 hover:underline" to={paths.agentAnalytics(row.agent.id)}>{row.agent.name}</Link></td>
                  <td className="py-2 pr-3">{row.metrics.completed}</td>
                  <td className="py-2 pr-3">{formatRate(row.metrics.completionRate)}</td>
                  <td className="py-2 pr-3">{formatDuration(row.metrics.pickupMedianMs)}</td>
                  <td className="py-2 pr-3">{formatDuration(row.metrics.completeMedianMs)}</td>
                  <td className="py-2 pr-3">{row.metrics.onTime}</td>
                  <td className="py-2 pr-3">{row.metrics.missed}</td>
                  <td className="py-2 pr-3">{row.usual.short}</td>
                  <td className="py-2 pr-3">{row.next ? nextCheckInText(row.next) : ""}</td>
                  <td className="py-2 pr-3">{row.metrics.tasksPerCheckIn ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rows.length === 0 ? <p className="text-sm text-muted-foreground">Connect an assistant and the figures will show here.</p> : null}
      </section>
    </div>
  )
}

function nextCheckInText(estimate: NextCheckInEstimate): string {
  const clock = estimate.at
    ? new Date(estimate.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : null
  return formatNextCheckIn(estimate, clock)
}

function AgentDetail({ row }: { row: { metrics: ReturnType<typeof agentMetrics>; usual: ReturnType<typeof usualCheckIn>; next: NextCheckInEstimate | null; points: ReturnType<typeof trend> } }) {
  const metrics = row.metrics
  const max = Math.max(1, ...row.points.map((point) => point.completed))
  return (
    <section className="space-y-3 rounded-lg border p-3">
      <h2 className="text-sm font-medium">This period</h2>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Stat label="Released" value={String(metrics.released)} />
        <Stat label="Failed" value={String(metrics.failed)} />
        <Stat label="Pickup p90" value={formatDuration(metrics.pickupP90Ms)} />
        <Stat label="Finish p90" value={formatDuration(metrics.completeP90Ms)} />
        <Stat label="Usual interval" value={row.usual.short} />
        {row.next ? <Stat label="Estimated next check-in" value={nextCheckInText(row.next)} /> : null}
        <Stat label="Check-ins" value={metrics.expectedCheckIns == null ? String(metrics.actualCheckIns) : `${metrics.actualCheckIns} of ${metrics.expectedCheckIns}`} />
        <Stat label="Adherence" value={formatRate(metrics.adherence)} />
        <Stat label="Tasks per check-in" value={metrics.tasksPerCheckIn == null ? "—" : String(metrics.tasksPerCheckIn)} />
        <Stat label="Stacked backlog" value={String(metrics.stackedBacklog)} />
        <Stat label="Approved vs rework" value={`${metrics.approvals} / ${metrics.reworks}`} />
      </div>
      <div>
        <h3 className="text-sm font-medium">Completed tasks</h3>
        <div className="mt-2 overflow-x-auto">
          <div className="flex h-32 items-end gap-1" style={{ minWidth: Math.max(row.points.length * 28, 0) }}>
            {row.points.map((point) => (
              <div key={point.label} className="flex w-6 shrink-0 flex-col items-center gap-1">
                <div className="flex h-20 w-full items-end">
                  <div className="w-full rounded-sm bg-foreground/80" style={{ height: `${Math.max(point.completed ? 8 : 0, (point.completed / max) * 100)}%` }} title={`${point.completed} completed, ${point.missed} missed`} />
                </div>
                <span className="text-[10px] text-muted-foreground">{point.label}</span>
              </div>
            ))}
          </div>
        </div>
        <p className="text-xs text-muted-foreground">Each bar is completed tasks. A 90 day view groups them by week.</p>
      </div>
    </section>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-lg font-medium">{value}</p>
    </div>
  )
}
