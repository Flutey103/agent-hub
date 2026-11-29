import assert from "node:assert/strict";
import { test } from "node:test";
import { checkInPrompt, describeCheckIn, isCheckInOverdue, nextCheckIn, previousCheckIn, type CheckInSchedule } from "../../shared/check-in.js";

const london = "Europe/London";

function schedule(partial: Partial<CheckInSchedule>): CheckInSchedule {
  return {
    kind: "daily",
    time: "09:00",
    timezone: london,
    cron: "0 9 * * *",
    setAt: "2026-01-01T00:00:00.000Z",
    lastCheckInAt: null,
    ...partial,
  };
}

test("a daily check-in is due at 09:00 London and overdue after that slot is missed", () => {
  const daily = schedule({});
  const morning = new Date("2026-11-29T08:00:00.000Z");
  const next = nextCheckIn(daily, morning);
  assert.equal(next?.toISOString().slice(0, 13), "2026-11-29T09");
  assert.equal(isCheckInOverdue(schedule({ lastCheckInAt: "2026-11-28T09:05:00.000Z" }), morning), false);

  const after = new Date("2026-11-29T11:00:00.000Z");
  assert.equal(previousCheckIn(daily, after)?.toISOString().slice(0, 13), "2026-11-29T09");
  assert.equal(isCheckInOverdue(schedule({ lastCheckInAt: "2026-11-29T09:05:00.000Z" }), after), false);
  assert.equal(isCheckInOverdue(schedule({ lastCheckInAt: "2026-11-28T09:05:00.000Z" }), after), true);
  assert.match(describeCheckIn(daily), /Daily at 09:00/);
});

test("hourly is overdue once the hour starts without a check-in, and weekdays skip the weekend", () => {
  const hourly = schedule({ kind: "hourly", time: null, cron: "0 * * * *" });
  const now = new Date("2026-11-29T15:30:00.000Z");
  assert.equal(isCheckInOverdue(schedule({ ...hourly, lastCheckInAt: "2026-11-29T15:05:00.000Z" }), now), false);
  assert.equal(isCheckInOverdue(schedule({ ...hourly, lastCheckInAt: "2026-11-29T12:05:00.000Z" }), now), true);
  const weekdays = schedule({ kind: "weekdays", cron: "0 9 * * 1-5" });
  const sunday = new Date("2026-11-29T12:00:00.000Z");
  const upcoming = nextCheckIn(weekdays, sunday);
  assert.equal(upcoming?.toISOString().slice(0, 10), "2026-11-30");
  assert.equal(isCheckInOverdue(schedule({ ...weekdays, lastCheckInAt: "2026-11-27T09:10:00.000Z" }), sunday), false);
});

test("the check-in prompt tells the assistant to list work and stop when there is none", () => {
  const prompt = checkInPrompt("daily at 09:00 Europe/London");
  for (const word of ["list_my_tasks", "claim_task", "put_loop_file", "submit_for_approval", "complete_task", "release_task", "do nothing"]) {
    assert.match(prompt, new RegExp(word));
  }
});
