export type OverlapPolicy = "wait" | "stack";

export type ServiceKind = "offered" | "picked_up" | "skipped" | "late";

export interface ServiceEvent {
  id: string;
  agent_id: string | null;
  loop_id: string;
  kind: ServiceKind;
  slot_at: string | null;
  created_at: string;
}

const MISS = new Set<ServiceKind>(["skipped", "late"]);

/** Last 10 slot events in the past 7 days. A miss is a skipped pickup or a late pickup. */
export function serviceWindow(events: ServiceEvent[], agentId: string, now = new Date()): { slots: number; misses: number; flagged: boolean } {
  const since = now.getTime() - 7 * 24 * 60 * 60 * 1000;
  const latest = events
    .filter((event) => event.agent_id === agentId && new Date(event.created_at).getTime() >= since && (event.kind === "offered" || MISS.has(event.kind)))
    .slice()
    .sort((left, right) => right.created_at.localeCompare(left.created_at))
    .slice(0, 10);
  const misses = latest.filter((event) => MISS.has(event.kind)).length;
  const slots = latest.length;
  const flagged = misses >= 3 || (slots >= 3 && misses / slots > 0.3);
  return { slots, misses, flagged };
}

/** Rough hours between occurrences. Unknown crons return null. */
export function cadenceHours(kind: string | null | undefined, interval?: number | null): number | null {
  if (kind === "hourly") return 1;
  if (kind === "every_n_hours") return interval && interval > 0 ? interval : null;
  if (kind === "daily" || kind === "weekdays") return 24;
  if (kind === "weekly") return 24 * 7;
  return null;
}

export function isLatePickup(input: { availableAt: string; pickedUpAt: string; slotAt?: string | null; loopHours: number | null; agentHours: number | null }): boolean {
  const available = new Date(input.availableAt).getTime();
  const picked = new Date(input.pickedUpAt).getTime();
  if (input.slotAt && input.loopHours) {
    const nextSlot = new Date(input.slotAt).getTime() + input.loopHours * 60 * 60 * 1000;
    if (picked > nextSlot) return true;
  }
  if (input.agentHours && picked > available + input.agentHours * 60 * 60 * 1000) return true;
  return false;
}

export interface ServiceSuggestion {
  headline: string;
  body: string;
  /** True when the fix is a faster check-in or a slower loop. */
  cadence: boolean;
}

export function serviceSuggestion(input: {
  agentName: string;
  agentHours: number | null;
  loopName: string | null;
  loopHours: number | null;
  overdue: boolean;
}): ServiceSuggestion {
  const slower = input.agentHours != null && input.loopHours != null && input.agentHours > input.loopHours + 0.5;
  if (slower) {
    return {
      cadence: true,
      headline: "Missing loop runs",
      body: `${input.agentName} checks in less often than ${input.loopName ?? "this loop"} comes due. Check in more often, or slow the loop down.`,
    };
  }
  return {
    cadence: false,
    headline: "Missing loop runs",
    body: input.overdue
      ? `${input.agentName}'s check-ins should be often enough, but they are not arriving. Check that the scheduled task is actually running.`
      : `${input.agentName} is missing runs even though the check-in cadence should cover them. Check that the scheduled task is actually running.`,
  };
}
