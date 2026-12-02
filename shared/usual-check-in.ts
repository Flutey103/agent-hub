/** A list_my_tasks call counts as a new visit only after this quiet gap. */
export const VISIT_DEBOUNCE_MS = 15 * 60 * 1000;
export const USUAL_WINDOW_DAYS = 30;
export const USUAL_MAX_VISITS = 20;
export const USUAL_MIN_VISITS = 5;

export interface UsualCheckIn {
  status: "ready" | "thin" | "none";
  /** Sentence for the profile. */
  label: string;
  /** Short value for a table. */
  short: string;
  seconds: number | null;
  sampleCount: number;
}

export interface NextCheckInEstimate {
  status: "scheduled" | "overdue" | "thin";
  /** When the next visit is expected, or when it was expected if it is overdue. */
  at: string | null;
  /** "in ~2h" or "Overdue by 2h". The clock is added in the browser. */
  relative: string;
}

export function debounceVisitTimes(times: string[], gapMs = VISIT_DEBOUNCE_MS): string[] {
  const sorted = [...times].filter(Boolean).sort();
  const kept: string[] = [];
  for (const time of sorted) {
    const at = new Date(time).getTime();
    if (Number.isNaN(at)) continue;
    const previous = kept.length ? new Date(kept[kept.length - 1]).getTime() : Number.NEGATIVE_INFINITY;
    if (at - previous > gapMs) kept.push(new Date(at).toISOString());
  }
  return kept;
}

export function formatUsualInterval(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 90) return minutes === 1 ? "every minute" : `every ${minutes} minutes`;
  const hours = Math.max(1, Math.round(seconds / 3600));
  if (hours < 20) return hours === 1 ? "every hour" : `every ${hours} hours`;
  if (hours < 36) return "about once a day";
  const days = Math.max(2, Math.round(hours / 24));
  return `about every ${days} days`;
}

/** The same visits the usual interval uses: last 30 days, at most the latest 20. */
export function recentVisitTimes(times: string[], now = new Date()): string[] {
  const cutoff = now.getTime() - USUAL_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  return debounceVisitTimes(times).filter((time) => new Date(time).getTime() >= cutoff).slice(-USUAL_MAX_VISITS);
}

/**
 * Median gap between visits. Uses the last 30 days, and at most the latest 20
 * of those. A number needs 5 visits. Gaps far above the typical gap, such as a
 * weekend, are left out of the median.
 */
export function usualCheckIn(times: string[], lastCheckInAt: string | null | undefined, now = new Date()): UsualCheckIn {
  const recent = recentVisitTimes(times, now);
  if (recent.length === 0 && !lastCheckInAt) {
    return { status: "none", label: "No check-ins recorded yet", short: "None", seconds: null, sampleCount: 0 };
  }
  if (recent.length < USUAL_MIN_VISITS) {
    return { status: "thin", label: "Usual interval will show after a few more check-ins", short: "Not enough yet", seconds: null, sampleCount: recent.length };
  }
  const gaps = recent.slice(1).map((time, index) => new Date(time).getTime() - new Date(recent[index]).getTime()).filter((gap) => gap > 0);
  const typical = median(gaps);
  const kept = gaps.filter((gap) => gap <= Math.max(typical * 3, 60 * 60 * 1000));
  const sample = kept.length >= 2 ? kept : gaps;
  const seconds = Math.round(median(sample) / 1000);
  const phrase = formatUsualInterval(seconds);
  return { status: "ready", label: `Usually checks in ${phrase}`, short: phrase, seconds, sampleCount: recent.length };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const CLOCK_ALIGN_MS = 18 * 60 * 60 * 1000;
const CLOCK_SPREAD_MINUTES = 3 * 60;

/**
 * Next visit from the usual cadence. The gap is the same median usualCheckIn
 * uses. When that gap is about a day or longer, and recent visits cluster
 * around one time of day, the estimate uses that clock time.
 */
export function estimatedNextCheckIn(input: {
  times: string[];
  lastCheckInAt?: string | null;
  timeZone?: string | null;
  now?: Date;
}): NextCheckInEstimate {
  const now = input.now ?? new Date();
  const usual = usualCheckIn(input.times, input.lastCheckInAt, now);
  if (usual.status !== "ready" || usual.seconds == null) {
    return { status: "thin", at: null, relative: "Not enough check-ins yet" };
  }
  const recent = recentVisitTimes(input.times, now);
  const lastIso = recent[recent.length - 1] ?? input.lastCheckInAt;
  if (!lastIso) return { status: "thin", at: null, relative: "Not enough check-ins yet" };
  const lastMs = new Date(lastIso).getTime();
  if (Number.isNaN(lastMs)) return { status: "thin", at: null, relative: "Not enough check-ins yet" };
  const cadenceMs = usual.seconds * 1000;
  let nextMs = lastMs + cadenceMs;
  if (cadenceMs >= CLOCK_ALIGN_MS) {
    const zone = input.timeZone || "UTC";
    const minutes = recent.map((time) => minuteOfDay(time, zone)).filter((value): value is number => value != null);
    if (minutes.length >= USUAL_MIN_VISITS && Math.max(...minutes) - Math.min(...minutes) <= CLOCK_SPREAD_MINUTES) {
      const aligned = nearestClock(lastMs, nextMs, Math.round(median(minutes)), zone);
      if (aligned != null) nextMs = aligned;
    }
  }
  const at = new Date(nextMs).toISOString();
  const delta = nextMs - now.getTime();
  if (delta < 0) return { status: "overdue", at, relative: `Overdue by ${span(Math.abs(delta))}` };
  return { status: "scheduled", at, relative: `in ~${span(delta)}` };
}

/** Relative phrase plus a local clock, such as "in ~2h (3:40 PM)". */
export function formatNextCheckIn(estimate: NextCheckInEstimate, localClock: string | null): string {
  if (estimate.status === "thin") return "Not enough check-ins yet";
  if (estimate.status === "overdue" || !localClock) return estimate.relative;
  return `${estimate.relative} (${localClock})`;
}

function span(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 90) return minutes === 1 ? "1m" : `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return hours === 1 ? "1h" : `${hours}h`;
  const days = Math.max(2, Math.round(hours / 24));
  return `${days}d`;
}

function minuteOfDay(iso: string, timeZone: string): number | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
    const rawHour = Number(parts.find((part) => part.type === "hour")?.value);
    const hour = rawHour === 24 ? 0 : rawHour;
    const minute = Number(parts.find((part) => part.type === "minute")?.value);
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
    return hour * 60 + minute;
  } catch {
    return null;
  }
}

function nearestClock(lastMs: number, naiveMs: number, minuteOfDayValue: number, timeZone: string): number | null {
  let best: number | null = null;
  for (let delta = -1; delta <= 2; delta += 1) {
    const at = zonedClock(naiveMs + delta * DAY_MS, minuteOfDayValue, timeZone);
    if (at == null || at <= lastMs) continue;
    if (best == null || Math.abs(at - naiveMs) < Math.abs(best - naiveMs)) best = at;
  }
  return best;
}

function zonedClock(nearMs: number, minuteOfDayValue: number, timeZone: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(nearMs));
    const year = Number(parts.find((part) => part.type === "year")?.value);
    const month = Number(parts.find((part) => part.type === "month")?.value);
    const day = Number(parts.find((part) => part.type === "day")?.value);
    const hour = Math.floor(minuteOfDayValue / 60);
    const minute = minuteOfDayValue % 60;
    const guess = Date.UTC(year, month - 1, day, hour, minute);
    const offset = zoneOffset(guess, timeZone);
    return guess - offset;
  } catch {
    return null;
  }
}

function zoneOffset(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const asUtc = Date.UTC(value("year"), value("month") - 1, value("day"), value("hour"), value("minute"), value("second"));
  return asUtc - utcMs;
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}
