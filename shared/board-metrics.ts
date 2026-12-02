export type BoardMetricEventName = "created" | "assigned" | "agent_completed" | "human_completed" | "abandoned";

export interface BoardMetricEvent {
  event: BoardMetricEventName;
  created_at: string;
}

export interface BoardWeekCounts {
  created: number;
  assigned: number;
  agentCompleted: number;
  humanCompleted: number;
}

export function startOfLocalWeek(date: Date): Date {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = start.getDay();
  const mondayOffset = day === 0 ? 6 : day - 1;
  start.setDate(start.getDate() - mondayOffset);
  return start;
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function emptyCounts(): BoardWeekCounts {
  return { created: 0, assigned: 0, agentCompleted: 0, humanCompleted: 0 };
}

/** Monday-start weeks in the viewer's local timezone. */
export function summarizeBoardWeeks(events: BoardMetricEvent[], now = new Date()): { thisWeek: BoardWeekCounts; lastWeek: BoardWeekCounts } {
  const thisStart = startOfLocalWeek(now);
  const lastStart = addDays(thisStart, -7);
  const nextStart = addDays(thisStart, 7);
  const thisWeek = emptyCounts();
  const lastWeek = emptyCounts();
  for (const event of events) {
    const time = new Date(event.created_at).getTime();
    if (Number.isNaN(time)) continue;
    const bucket = time >= thisStart.getTime() && time < nextStart.getTime() ? thisWeek : time >= lastStart.getTime() && time < thisStart.getTime() ? lastWeek : null;
    if (!bucket) continue;
    if (event.event === "created") bucket.created += 1;
    else if (event.event === "assigned") bucket.assigned += 1;
    else if (event.event === "agent_completed") bucket.agentCompleted += 1;
    else if (event.event === "human_completed") bucket.humanCompleted += 1;
  }
  return { thisWeek, lastWeek };
}

/** Hub completions live on activity, not the personal-board event log. */
export function completionEventsFromActivity(rows: { event: string; agent_id: string | null; created_at: string }[]): BoardMetricEvent[] {
  return rows
    .filter((row) => row.event === "completed")
    .map((row) => ({ event: row.agent_id ? "agent_completed" : "human_completed", created_at: row.created_at }));
}

export function handedToAiTrend(current: number, previous: number): string {
  const delta = current - previous;
  if (delta === 0) return "Same as last week";
  const sign = delta > 0 ? "+" : "−";
  const noun = Math.abs(delta) === 1 ? "task" : "tasks";
  return `${sign}${Math.abs(delta)} ${noun} vs last week`;
}
