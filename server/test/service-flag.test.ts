import assert from "node:assert/strict";
import { test } from "node:test";
import { cadenceHours, isLatePickup, serviceSuggestion, serviceWindow, type ServiceEvent } from "../../shared/service-flag.js";

const now = new Date("2026-11-29T12:00:00.000Z");

function event(index: number, kind: ServiceEvent["kind"]): ServiceEvent {
  return {
    id: String(index),
    agent_id: "grok",
    loop_id: "loop",
    kind,
    slot_at: null,
    created_at: new Date(now.getTime() - index * 60 * 60 * 1000).toISOString(),
  };
}

test("three misses in a week flag the assistant, and one miss does not", () => {
  const quiet = serviceWindow([event(1, "offered"), event(2, "skipped")], "grok", now);
  assert.equal(quiet.flagged, false);
  const noisy = serviceWindow([event(1, "skipped"), event(2, "late"), event(3, "skipped"), event(4, "offered")], "grok", now);
  assert.equal(noisy.misses, 3);
  assert.equal(noisy.flagged, true);
});

test("a slower check-in than the loop suggests a cadence change", () => {
  assert.equal(cadenceHours("hourly"), 1);
  assert.equal(cadenceHours("daily"), 24);
  const slower = serviceSuggestion({ agentName: "Claude", agentHours: 24, loopName: "Inbox sweep", loopHours: 1, overdue: false });
  assert.equal(slower.cadence, true);
  assert.match(slower.body, /more often/);
  const gap = serviceSuggestion({ agentName: "Grok", agentHours: 1, loopName: "Weekly briefing", loopHours: 168, overdue: true });
  assert.equal(gap.cadence, false);
  assert.match(gap.body, /not arriving/);
  assert.equal(
    isLatePickup({
      availableAt: "2026-11-29T08:00:00.000Z",
      pickedUpAt: "2026-11-29T11:00:00.000Z",
      slotAt: "2026-11-29T08:00:00.000Z",
      loopHours: 1,
      agentHours: 1,
    }),
    true,
  );
});
