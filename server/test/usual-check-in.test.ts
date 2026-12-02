import assert from "node:assert/strict";
import { test } from "node:test";
import { estimatedNextCheckIn, formatNextCheckIn, usualCheckIn } from "../../shared/usual-check-in.js";

function hoursBefore(end: Date, count: number, stepHours: number): string[] {
  return Array.from({ length: count }, (_, index) => new Date(end.getTime() - (count - 1 - index) * stepHours * 60 * 60 * 1000).toISOString());
}

test("the next check-in is the last visit plus the usual median gap", () => {
  const now = new Date("2026-12-02T12:00:00.000Z");
  const last = new Date("2026-12-02T11:00:00.000Z");
  const times = hoursBefore(last, 6, 4);
  const usual = usualCheckIn(times, last.toISOString(), now);
  assert.equal(usual.status, "ready");
  assert.equal(usual.seconds, 4 * 60 * 60);
  const estimate = estimatedNextCheckIn({ times, lastCheckInAt: last.toISOString(), now });
  assert.equal(estimate.status, "scheduled");
  assert.equal(estimate.relative, "in ~3h");
  assert.equal(estimate.at, new Date(last.getTime() + 4 * 60 * 60 * 1000).toISOString());
  assert.match(formatNextCheckIn(estimate, "3:00 PM"), /^in ~3h \(3:00 PM\)$/);
});

test("a missed cadence is overdue, and a short history stays unset", () => {
  const now = new Date("2026-12-02T18:00:00.000Z");
  const last = new Date("2026-12-02T10:00:00.000Z");
  const times = hoursBefore(last, 6, 4);
  const late = estimatedNextCheckIn({ times, lastCheckInAt: last.toISOString(), now });
  assert.equal(late.status, "overdue");
  assert.equal(late.relative, "Overdue by 4h");
  assert.equal(formatNextCheckIn(late, "2:00 PM"), "Overdue by 4h");

  const thin = estimatedNextCheckIn({ times: hoursBefore(now, 2, 4), now });
  assert.equal(thin.status, "thin");
  assert.equal(thin.relative, "Not enough check-ins yet");
});

test("a daily cluster uses the usual time of day instead of a drifting gap", () => {
  const zone = "Europe/London";
  const times = [
    "2026-11-26T09:00:00.000Z",
    "2026-11-27T09:05:00.000Z",
    "2026-11-28T09:00:00.000Z",
    "2026-11-29T09:10:00.000Z",
    "2026-11-30T09:00:00.000Z",
    "2026-12-01T11:00:00.000Z",
  ];
  const now = new Date("2026-12-02T08:00:00.000Z");
  const estimate = estimatedNextCheckIn({ times, timeZone: zone, now });
  assert.equal(estimate.status, "scheduled");
  const next = new Date(estimate.at ?? "");
  const hour = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", hourCycle: "h23" }).format(next);
  assert.equal(hour, "09");
  assert.match(estimate.relative, /^in ~/);
});
