export type CheckInKind = "hourly" | "daily" | "weekdays" | "custom";

export const CHECK_IN_TIMEZONE = "Europe/London";

export interface CheckInSchedule {
  kind: CheckInKind | null;
  /** HH:MM in the schedule timezone. Used by daily and weekdays. */
  time: string | null;
  timezone: string;
  /** Five-field cron. Required for custom, stored for the other kinds too. */
  cron: string | null;
  setAt: string | null;
  lastCheckInAt: string | null;
}

const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function cronForCheckIn(schedule: Pick<CheckInSchedule, "kind" | "time" | "cron">): string | null {
  if (schedule.kind === "hourly") return "0 * * * *";
  const clock = /^(\d{2}):(\d{2})$/.exec(schedule.time ?? "");
  if (schedule.kind === "daily" && clock) return `${Number(clock[2])} ${Number(clock[1])} * * *`;
  if (schedule.kind === "weekdays" && clock) return `${Number(clock[2])} ${Number(clock[1])} * * 1-5`;
  if (schedule.kind === "custom") {
    const fields = (schedule.cron ?? "").trim().split(/\s+/);
    return fields.length === 5 ? fields.join(" ") : null;
  }
  return null;
}

export function describeCheckIn(schedule: Pick<CheckInSchedule, "kind" | "time" | "timezone" | "cron">): string {
  const zone = schedule.timezone || CHECK_IN_TIMEZONE;
  if (schedule.kind === "hourly") return `Hourly · ${zone}`;
  if (schedule.kind === "daily") return `Daily at ${schedule.time ?? "?"} · ${zone}`;
  if (schedule.kind === "weekdays") return `Weekdays at ${schedule.time ?? "?"} · ${zone}`;
  if (schedule.kind === "custom") return `Custom ${schedule.cron ?? ""} · ${zone}`.trim();
  return "Set in the assistant's own app";
}

/** Short phrase for "usually checks in …". */
export function usuallyChecksIn(schedule: Pick<CheckInSchedule, "kind" | "time" | "cron">): string {
  if (schedule.kind === "hourly") return "hourly";
  if (schedule.kind === "daily") return `daily around ${schedule.time ?? "?"}`;
  if (schedule.kind === "weekdays") return `on weekdays around ${schedule.time ?? "?"}`;
  if (schedule.kind === "custom") return `on ${schedule.cron ?? "a custom schedule"}`;
  return "only when someone sends them";
}

interface Clock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

function clockOf(date: Date, timeZone: string): Clock {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return {
    year: Number(value("year")),
    month: Number(value("month")),
    day: Number(value("day")),
    hour: Number(value("hour")),
    minute: Number(value("minute")),
    weekday: WEEKDAY[value("weekday")] ?? 0,
  };
}

function fieldMatches(field: string, value: number, min: number, max: number): boolean {
  if (field === "*") return true;
  return field.split(",").some((piece) => {
    const [span, stepRaw] = piece.split("/");
    const step = stepRaw ? Number(stepRaw) : 1;
    if (!Number.isFinite(step) || step < 1) return false;
    let start = min;
    let end = max;
    if (span !== "*") {
      if (span.includes("-")) {
        const [from, to] = span.split("-").map(Number);
        start = from;
        end = to;
      } else {
        start = Number(span);
        end = start;
      }
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || value < start || value > end) return false;
    return (value - start) % step === 0;
  });
}

function matches(schedule: CheckInSchedule, clock: Clock): boolean {
  const cron = cronForCheckIn(schedule);
  if (!cron) return false;
  const [minute, hour, day, month, weekday] = cron.split(/\s+/);
  return (
    fieldMatches(minute, clock.minute, 0, 59) &&
    fieldMatches(hour, clock.hour, 0, 23) &&
    fieldMatches(day, clock.day, 1, 31) &&
    fieldMatches(month, clock.month, 1, 12) &&
    fieldMatches(weekday, clock.weekday, 0, 6)
  );
}

function scan(schedule: CheckInSchedule, now: Date, direction: 1 | -1): Date | null {
  const zone = schedule.timezone || CHECK_IN_TIMEZONE;
  const limit = 14 * 24 * 60;
  for (let step = direction === 1 ? 1 : 0; step <= limit; step += 1) {
    const cursor = new Date(now.getTime() + direction * step * 60_000);
    if (matches(schedule, clockOf(cursor, zone))) return cursor;
  }
  return null;
}

export function nextCheckIn(schedule: CheckInSchedule, now = new Date()): Date | null {
  if (!schedule.kind || !cronForCheckIn(schedule)) return null;
  return scan(schedule, now, 1);
}

export function previousCheckIn(schedule: CheckInSchedule, now = new Date()): Date | null {
  if (!schedule.kind || !cronForCheckIn(schedule)) return null;
  return scan(schedule, now, -1);
}

/** A slot has passed since the schedule was saved, and no check-in has covered it. */
export function isCheckInOverdue(schedule: CheckInSchedule, now = new Date()): boolean {
  const previous = previousCheckIn(schedule, now);
  if (!previous) return false;
  if (schedule.setAt && previous.getTime() < new Date(schedule.setAt).getTime()) return false;
  const last = schedule.lastCheckInAt ? new Date(schedule.lastCheckInAt).getTime() : 0;
  return last < previous.getTime();
}

export function checkInPrompt(cadence: string): string {
  return [
    `Check Agent Hub ${cadence}.`,
    "",
    "Call list_my_tasks.",
    "Every claimed task must end in complete_task, submit_for_approval, or release_task with a reason before this check-in ends. Do not hand the work off to another environment mid-task.",
    "If nothing is listed, do nothing and stop.",
    "For a loop step (kind loop_step): claim_task, do the work, and put_loop_file for each file you produce. A checklist step uses put_loop_checklist. Add images with that call, or with put_checklist_item_image, so the person can pick from the picture too. Remove one with remove_checklist_item_image. An image selects step uses put_loop_image_selects, then append_image_chunk with a sha256 checksum on every piece, then finish_image_upload. Never upload those images to a storage URL. If the next step is an approval, submit_for_approval with a summary. Otherwise complete_task with a summary. If you cannot do it, release_task. For image selects, only call release_task after a small test piece has failed. Picked items in previous_output may include images (a signed url and alt text). Use those images.",
    "For a board task (kind board) assigned to you: claim_task, do the errand, then complete_task with the note the person will read. release_task if you need to leave it for the next check-in.",
    "Then stop.",
  ].join("\n");
}
