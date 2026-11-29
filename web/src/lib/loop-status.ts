import { describeSchedule, formatInZone, scheduleOf } from "../../../shared/loop-schedule"
import type { Loop, LoopRun } from "./types"

export function loopCard(loop: Loop, runs: LoopRun[], agentName?: string | null) {
  const history = runs.filter((run) => run.loop_id === loop.id).slice().sort((left, right) => right.started_at.localeCompare(left.started_at))
  const schedule = scheduleOf(loop)
  const running = history.some((run) => run.status === "running")
  const due = Boolean(loop.next_run_at && new Date(loop.next_run_at).getTime() <= Date.now())
  const who = agentName ? `waiting for ${agentName} to check in` : "waiting for an assistant to check in"
  let status = "Manual"
  if (running || (due && loop.is_active)) status = `Due, ${who}`
  else if (!loop.is_active) status = "Paused"
  else if (loop.next_run_at) status = `Waiting until ${formatInZone(loop.next_run_at, schedule.timezone)}`
  return { status, schedule: describeSchedule(schedule), last: history[0]?.started_at ?? null, running, due }
}
