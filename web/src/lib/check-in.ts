import { describeCheckIn, isCheckInOverdue, nextCheckIn, usuallyChecksIn, type CheckInKind, type CheckInSchedule } from "../../../shared/check-in"
import { formatInZone } from "../../../shared/loop-schedule"
import { timeAgo, type Agent } from "./types"

export const LAST_CHECK_IN_HINT = "When this assistant last called list_my_tasks. Event-driven assistants do this after a wake-up. Others use a schedule in their own app."
export const LAST_ACTIVITY_HINT = "The last meaningful tool call, such as list, claim, complete, or submit. Token refresh, initialize, tools/list, and ping are not included."

/** Last meaningful tool call. Always `last_seen_at`, never the check-in clock. */
export function lastActivityLabel(iso: string | null | undefined): string {
  if (!iso) return "Last activity not yet"
  return `Last activity ${timeAgo(iso)}`
}

export function lastCheckInLabel(iso: string | null | undefined): string {
  if (!iso) return "Last check-in not yet"
  return `Last check-in ${timeAgo(iso)}`
}

export function lastSeenLabel(iso: string | null | undefined): string {
  return lastActivityLabel(iso)
}

function savedKind(agent: Agent): CheckInKind | null {
  if (agent.check_in_kind) return agent.check_in_kind
  const fields = (agent.check_in_cron ?? "").trim().split(/\s+/)
  return fields.length === 5 && fields.every(Boolean) ? "custom" : null
}

export function scheduleOfAgent(agent: Agent): CheckInSchedule {
  return {
    kind: savedKind(agent),
    time: agent.check_in_time ?? null,
    timezone: agent.check_in_timezone || "Europe/London",
    cron: agent.check_in_cron ?? null,
    setAt: agent.check_in_set_at ?? null,
    lastCheckInAt: agent.last_check_in_at ?? null,
  }
}

export function hasCheckInSchedule(agent: Agent): boolean {
  return scheduleOfAgent(agent).kind != null
}

export function checkInSummary(agent: Agent, now = new Date()): { line: string; overdue: boolean; next: string | null } {
  const schedule = scheduleOfAgent(agent)
  const checkIn = lastCheckInLabel(agent.last_check_in_at)
  const activity = lastActivityLabel(agent.last_seen_at)
  if (!schedule.kind) return { line: `${checkIn}. ${activity}.`, overdue: false, next: null }
  const overdue = isCheckInOverdue(schedule, now)
  const upcoming = nextCheckIn(schedule, now)
  const next = upcoming ? formatInZone(upcoming.toISOString(), schedule.timezone) : null
  const line = `${agent.name} usually checks in ${usuallyChecksIn(schedule)}. ${checkIn}. ${activity}.${next ? ` Next check-in ${next}.` : ""}`
  return { line, overdue, next }
}

export function checkInLabel(agent: Agent): string {
  return describeCheckIn(scheduleOfAgent(agent))
}
