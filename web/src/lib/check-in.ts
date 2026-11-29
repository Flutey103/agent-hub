import { describeCheckIn, isCheckInOverdue, nextCheckIn, usuallyChecksIn, type CheckInSchedule } from "../../../shared/check-in"
import { formatInZone } from "../../../shared/loop-schedule"
import { timeAgo, type Agent } from "./types"

export function scheduleOfAgent(agent: Agent): CheckInSchedule {
  return {
    kind: agent.check_in_kind ?? null,
    time: agent.check_in_time ?? null,
    timezone: agent.check_in_timezone || "Europe/London",
    cron: agent.check_in_cron ?? null,
    setAt: agent.check_in_set_at ?? null,
    lastCheckInAt: agent.last_check_in_at ?? agent.last_seen_at ?? null,
  }
}

export function checkInSummary(agent: Agent, now = new Date()): { line: string; overdue: boolean; next: string | null } {
  const schedule = scheduleOfAgent(agent)
  const seenAt = agent.last_check_in_at ?? agent.last_seen_at
  const seen = seenAt ? `Last seen ${timeAgo(seenAt)}` : "Not seen yet"
  if (!schedule.kind) return { line: `${seen}. No check-in schedule.`, overdue: false, next: null }
  const overdue = isCheckInOverdue(schedule, now)
  const upcoming = nextCheckIn(schedule, now)
  const next = upcoming ? formatInZone(upcoming.toISOString(), schedule.timezone) : null
  const line = `${agent.name} usually checks in ${usuallyChecksIn(schedule)}. ${seen}.${next ? ` Next check-in ${next}.` : ""}`
  return { line, overdue, next }
}

export function checkInLabel(agent: Agent): string {
  return describeCheckIn(scheduleOfAgent(agent))
}
