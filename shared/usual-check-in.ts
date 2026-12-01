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

/**
 * Median gap between visits. Uses the last 30 days, and at most the latest 20
 * of those. A number needs 5 visits. Gaps far above the typical gap, such as a
 * weekend, are left out of the median.
 */
export function usualCheckIn(times: string[], lastCheckInAt: string | null | undefined, now = new Date()): UsualCheckIn {
  const cutoff = now.getTime() - USUAL_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const recent = debounceVisitTimes(times).filter((time) => new Date(time).getTime() >= cutoff).slice(-USUAL_MAX_VISITS);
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

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}
