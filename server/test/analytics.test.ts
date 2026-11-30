import assert from "node:assert/strict";
import { test } from "node:test";
import { agentMetrics, expectedTasksPerCheckIn, loadMismatch, percentile, suggestCadenceHours, type LoadLoop } from "../../shared/analytics.js";

const NOW = new Date("2026-11-30T12:00:00.000Z");

test("percentiles use the nearest rank", () => {
  assert.equal(percentile([], 90), null);
  assert.equal(percentile([10, 30, 20], 50), 20);
  assert.equal(percentile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 90), 90);
});

test("a daily check-in cannot keep up with hourly stacked loops", () => {
  const loops: LoadLoop[] = [
    { id: "inbox", name: "Inbox sweep", is_active: true, schedule_kind: "hourly", overlap_policy: "stack", max_queued: 5 },
    { id: "mail", name: "Mail", is_active: true, schedule_kind: "hourly", overlap_policy: "stack", max_queued: 5 },
  ];
  const load = expectedTasksPerCheckIn(24, loops);
  assert.equal(load.expected, 10);
  assert.equal(load.hitsCap, true);
  assert.equal(suggestCadenceHours(loops), 1);
  const advice = loadMismatch({
    agent: { id: "claude", name: "Claude", provider: "anthropic", check_in_kind: "daily", connection_key: "claude@claude.ai" },
    loops,
    steps: [
      { loop_id: "inbox", position: 0, kind: "agent", agent_id: "claude" },
      { loop_id: "mail", position: 0, kind: "agent", agent_id: "claude" },
    ],
  });
  assert.ok(advice);
  assert.equal(advice?.suggestedHours, 1);
  assert.match(advice?.body ?? "", /every 1 hour/);
  assert.match(advice?.body ?? "", /Claude/);
  assert.equal(loadMismatch({
    agent: { id: "grok", name: "Grok", provider: "xai", check_in_kind: "hourly", website_url: "https://grok.com" },
    loops,
    steps: [{ loop_id: "inbox", position: 0, kind: "agent", agent_id: "grok" }],
  }), null);
});

test("agent metrics count finishes, pickup, misses, and check-ins inside the window", () => {
  const metrics = agentMetrics({
    now: NOW,
    days: 7,
    agentId: "claude",
    checkInKind: "daily",
    firstAgentLoopIds: ["loop-1"],
    tasks: [
      { id: "t1", status: "done", assignee_agent_id: "claude", created_at: "2026-11-28T10:00:00.000Z", completed_at: "2026-11-28T12:00:00.000Z" },
      { id: "t2", status: "queued", assignee_agent_id: "claude", created_at: "2026-11-30T09:00:00.000Z", completed_at: null },
      { id: "old", status: "done", assignee_agent_id: "claude", created_at: "2026-10-01T10:00:00.000Z", completed_at: "2026-10-01T11:00:00.000Z" },
    ],
    activity: [
      { agent_id: "claude", task_id: "t1", event: "completed", created_at: "2026-11-28T12:00:00.000Z" },
      { agent_id: "claude", task_id: "t3", event: "released", created_at: "2026-11-29T12:00:00.000Z" },
      { agent_id: "claude", task_id: "t4", event: "failed", created_at: "2026-11-27T12:00:00.000Z" },
      { agent_id: "claude", task_id: "old", event: "completed", created_at: "2026-10-01T11:00:00.000Z" },
      { agent_id: "grok", task_id: "g", event: "completed", created_at: "2026-11-29T12:00:00.000Z" },
    ],
    calls: [
      { agent_id: "claude", tool: "list_my_tasks", created_at: "2026-11-29T09:00:00.000Z" },
      { agent_id: "claude", tool: "list_my_tasks", created_at: "2026-11-28T09:00:00.000Z" },
      { agent_id: "claude", tool: "claim_task", created_at: "2026-11-28T09:05:00.000Z" },
    ],
    runs: [
      { id: "r1", loop_id: "loop-1", status: "done", available_at: "2026-11-28T09:00:00.000Z", picked_up_at: "2026-11-28T10:00:00.000Z", exclusive: true },
      { id: "r2", loop_id: "loop-1", status: "running", available_at: "2026-11-30T09:00:00.000Z", picked_up_at: null, exclusive: false },
    ],
    slots: [
      { id: "s1", agent_id: "claude", loop_id: "loop-1", loop_run_id: "r1", kind: "picked_up", created_at: "2026-11-28T10:00:00.000Z" },
      { id: "s2", agent_id: "claude", loop_id: "loop-1", kind: "skipped", created_at: "2026-11-29T09:00:00.000Z" },
      { id: "s3", agent_id: "claude", loop_id: "loop-1", kind: "late", created_at: "2026-11-27T09:00:00.000Z" },
    ],
    approvals: [{ id: "a1", agent_id: "claude", status: "approved", created_at: "2026-11-26T09:00:00.000Z", resolved_at: "2026-11-26T10:00:00.000Z" }],
    reworks: [{ id: "w1", agent_id: "claude", created_at: "2026-11-25T09:00:00.000Z" }],
  });
  assert.equal(metrics.completed, 1);
  assert.equal(metrics.released, 1);
  assert.equal(metrics.failed, 1);
  assert.equal(metrics.completionRate, 1 / 3);
  assert.equal(metrics.completeMedianMs, 2 * 60 * 60 * 1000);
  assert.equal(metrics.pickupMedianMs, 60 * 60 * 1000);
  assert.equal(metrics.onTime, 1);
  assert.equal(metrics.missed, 2);
  assert.equal(metrics.queueDepth, 1);
  assert.equal(metrics.stackedBacklog, 1);
  assert.equal(metrics.actualCheckIns, 2);
  assert.equal(metrics.expectedCheckIns, 7);
  assert.equal(metrics.tasksPerCheckIn, 0.5);
  assert.equal(metrics.approvals, 1);
  assert.equal(metrics.reworks, 1);
  assert.equal(metrics.approvalRate, 0.5);
});
