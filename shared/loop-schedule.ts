export type ScheduleKind = "manual" | "hourly" | "every_n_hours" | "daily" | "weekly" | "cron";

export const DEFAULT_TIMEZONE = "Europe/London";

export interface LoopSchedule {
  kind: ScheduleKind;
  /** Used when kind is every_n_hours. 1–23. */
  interval: number | null;
  /** HH:MM, 24-hour, in the schedule timezone. */
  time: string | null;
  /** Cron weekday numbers, 0 = Sunday … 6 = Saturday. */
  days: number[] | null;
  timezone: string;
  cron: string | null;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function scheduleOf(loop: {
  schedule_kind?: ScheduleKind | null;
  schedule_interval?: number | null;
  schedule_time?: string | null;
  schedule_days?: number[] | null;
  schedule_timezone?: string | null;
  cron?: string | null;
}): LoopSchedule {
  const kind = loop.schedule_kind ?? (loop.cron ? "cron" : "manual");
  return {
    kind,
    interval: loop.schedule_interval ?? null,
    time: loop.schedule_time ?? null,
    days: loop.schedule_days ?? null,
    timezone: loop.schedule_timezone && isTimezone(loop.schedule_timezone) ? loop.schedule_timezone : DEFAULT_TIMEZONE,
    cron: loop.cron ?? null,
  };
}

export function isTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: value }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

function clock(time: string | null): { minute: number; hour: number } | null {
  const match = /^(\d{2}):(\d{2})$/.exec(time ?? "");
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

/** Five-field cron in the schedule's timezone. Manual schedules have no cron. */
export function cronFor(schedule: LoopSchedule): string | null {
  if (schedule.kind === "manual") return null;
  if (schedule.kind === "hourly") return "0 * * * *";
  if (schedule.kind === "every_n_hours") {
    const n = schedule.interval ?? 0;
    if (n < 1 || n > 23) return null;
    return `0 */${n} * * *`;
  }
  const at = clock(schedule.time);
  if ((schedule.kind === "daily" || schedule.kind === "weekly") && !at) return null;
  if (schedule.kind === "daily" && at) return `${at.minute} ${at.hour} * * *`;
  if (schedule.kind === "weekly" && at) {
    const days = [...new Set(schedule.days ?? [])].filter((day) => day >= 0 && day <= 6).sort((a, b) => a - b);
    if (!days.length) return null;
    return `${at.minute} ${at.hour} * * ${days.join(",")}`;
  }
  if (schedule.kind === "cron") {
    const fields = (schedule.cron ?? "").trim().split(/\s+/);
    return fields.length === 5 ? fields.join(" ") : null;
  }
  return null;
}

export function describeSchedule(schedule: LoopSchedule): string {
  const zone = schedule.timezone || DEFAULT_TIMEZONE;
  if (schedule.kind === "manual") return "Manual";
  if (schedule.kind === "hourly") return `Hourly · ${zone}`;
  if (schedule.kind === "every_n_hours") return `Every ${schedule.interval ?? "?"} hours · ${zone}`;
  if (schedule.kind === "daily") return `Daily at ${schedule.time ?? "?"} · ${zone}`;
  if (schedule.kind === "weekly") {
    const names = (schedule.days ?? []).filter((day) => day >= 0 && day <= 6).map((day) => WEEKDAYS[day]);
    return `${names.join(", ") || "No days"} at ${schedule.time ?? "?"} · ${zone}`;
  }
  return `Custom ${schedule.cron ?? ""} · ${zone}`.trim();
}

export function formatInZone(iso: string, timezone: string): string {
  const zone = isTimezone(timezone) ? timezone : DEFAULT_TIMEZONE;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}
