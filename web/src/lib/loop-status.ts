import { describeSchedule, formatInZone, scheduleOf } from "../../../shared/loop-schedule"
import type { Loop, LoopRun } from "./types"

export function loopCard(loop: Loop, runs: LoopRun[], agentName?: string | null) {
  const history = runs.filter((run) => run.loop_id === loop.id).slice().sort((left, right) => right.started_at.localeCompare(left.started_at))
  const schedule = scheduleOf(loop)
  const running = history.some((run) => run.status === "running")
  const due = Boolean(loop.next_run_at && new Date(loop.next_run_at).getTime() <= Date.now())
  const manual = schedule.kind === "manual"
  const who = agentName ? `waiting for ${agentName} to check in` : "waiting for an assistant to check in"
  let status = "Inactive"
  if (!loop.is_active) status = "Inactive"
  else if (manual || due || running) status = `Active, ${who}`
  else if (loop.next_run_at) status = `Active, next due ${formatInZone(loop.next_run_at, schedule.timezone)}`
  else status = "Active"
  return { status, schedule: describeSchedule(schedule), last: history[0]?.started_at ?? null, running, due, manual }
}
