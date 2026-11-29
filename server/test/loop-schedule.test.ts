import assert from "node:assert/strict";
import { test } from "node:test";
import { cronFor, describeSchedule, type LoopSchedule } from "../../shared/loop-schedule.js";
import { nextRunFromCron } from "../src/loops.js";

const london: LoopSchedule = { kind: "weekly", interval: null, time: "09:00", days: [1], timezone: "Europe/London", cron: null };

test("schedules become one cron in the loop timezone", () => {
  assert.equal(cronFor({ kind: "manual", interval: null, time: null, days: null, timezone: "Europe/London", cron: null }), null);
  assert.equal(cronFor({ kind: "hourly", interval: null, time: null, days: null, timezone: "Europe/London", cron: null }), "0 * * * *");
  assert.equal(cronFor({ kind: "every_n_hours", interval: 3, time: null, days: null, timezone: "Europe/London", cron: null }), "0 */3 * * *");
  assert.equal(cronFor({ kind: "daily", interval: null, time: "08:30", days: null, timezone: "Europe/London", cron: null }), "30 8 * * *");
  assert.equal(cronFor(london), "0 9 * * 1");
  assert.equal(cronFor({ kind: "cron", interval: null, time: null, days: null, timezone: "UTC", cron: "15 7 * * 1-5" }), "15 7 * * 1-5");
  assert.equal(cronFor({ kind: "cron", interval: null, time: null, days: null, timezone: "UTC", cron: "not cron" }), null);
  assert.match(describeSchedule(london), /Monday at 09:00/);
});

test("the next run is one future instant, including after a missed window", () => {
  const overdue = nextRunFromCron("0 * * * *", new Date("2026-03-02T08:10:00Z"), "UTC");
  assert.equal(overdue?.toISOString(), "2026-03-02T09:00:00.000Z");
  const onTheHour = nextRunFromCron("0 * * * *", new Date("2026-03-02T09:00:00Z"), "UTC");
  assert.equal(onTheHour?.toISOString(), "2026-03-02T10:00:00.000Z");
  const monday = nextRunFromCron("0 9 * * 1", new Date("2026-03-01T12:00:00Z"), "Europe/London");
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(monday ?? new Date(0));
  assert.equal(parts.find((part) => part.type === "weekday")?.value, "Mon");
  assert.equal(parts.find((part) => part.type === "hour")?.value, "09");
  assert.equal(parts.find((part) => part.type === "minute")?.value, "00");
});
