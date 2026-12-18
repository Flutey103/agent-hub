import assert from "node:assert/strict";
import { test } from "node:test";
import { STALE_HOLD, STALE_MARKER, REWORK_MARKER, SUPERSEDED_MARKER, isParkedTask } from "../../shared/rework.js";
import { setDbForTests, HubError } from "../src/db.js";
import { approveLoopApproval, archiveLoop, completeHumanTask, requestRework } from "../src/loops.js";
import { listInbox } from "../src/inbox-mail.js";
import { requestHumanChanges } from "../src/task-requests.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";

function seed(memory: MemoryDb) {
  memory.rows("workspace_members").push(
    { workspace_id: WS, user_id: A, role: "owner" },
    { workspace_id: WS, user_id: B, role: "member" },
    { workspace_id: WS, user_id: C, role: "member" },
  );
  memory.rows("agents").push({ id: "agent-1", workspace_id: WS, name: "Claude", owner_user_id: A, created_by: A, is_active: true });
  memory.rows("loops").push({ id: "loop-1", workspace_id: WS, name: "Weekly", slug: "weekly", is_active: false, archived_at: null });
  memory.rows("loop_runs").push({ id: "run-1", workspace_id: WS, loop_id: "loop-1", status: "done", current_stage: 2, completed_at: "2026-12-10T00:00:00.000Z" });
  memory.rows("loop_steps").push(
    { id: "step-0", workspace_id: WS, loop_id: "loop-1", position: 0, kind: "agent", title: "Draft", instructions: "Write it.", agent_id: "agent-1", expected_output: "brief", completion_mode: "read" },
    { id: "step-1", workspace_id: WS, loop_id: "loop-1", position: 1, kind: "approval", title: "Review", instructions: "", agent_id: null, expected_output: "brief", completion_mode: "approval" },
    { id: "step-2", workspace_id: WS, loop_id: "loop-1", position: 2, kind: "agent", title: "Publish", instructions: "Post it.", agent_id: "agent-1", expected_output: "brief", completion_mode: "read" },
  );
  memory.rows("loop_step_reviewers").push(
    { workspace_id: WS, loop_id: "loop-1", loop_step_id: "step-1", user_id: A },
    { workspace_id: WS, loop_id: "loop-1", loop_step_id: "step-1", user_id: B },
  );
  memory.rows("tasks").push(
    { id: "task-0", workspace_id: WS, title: "Weekly: Draft", brief: "Write it.", status: "done", assignee_agent_id: "agent-1", loop_run_id: "run-1", stage_index: 0, completed_at: "2026-12-09T00:00:00.000Z", result_summary: "The draft." },
    { id: "task-2", workspace_id: WS, title: "Weekly: Publish", brief: "Post it.", status: "done", assignee_agent_id: "agent-1", loop_run_id: "run-1", stage_index: 2, completed_at: "2026-12-10T00:00:00.000Z", result_summary: "Posted." },
    { id: "task-parked", workspace_id: WS, title: "Weekly: Publish again", brief: "Still queued.", status: "queued", assignee_agent_id: "agent-1", loop_run_id: "run-1", stage_index: 2 },
    { id: "solo", workspace_id: WS, title: "Standalone", brief: "Do the thing.", status: "done", assignee_agent_id: "agent-1", completed_by_agent_id: "agent-1", created_by: C, result_summary: "Done." },
  );
  memory.rows("loop_approvals").push({
    id: "appr-old",
    workspace_id: WS,
    loop_id: "loop-1",
    loop_run_id: "run-1",
    step_position: 1,
    status: "approved",
    summary: "Already signed off.",
    created_at: "2026-12-09T12:00:00.000Z",
  });
}

test("rework after the loop has finished keeps later steps and waits for every reviewer", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    await assert.rejects(
      () => requestRework({ userId: C, workspaceId: WS, loopRunId: "run-1", stepPosition: 0, note: "Change the opening." }),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );
    const sent = await requestRework({ userId: A, workspaceId: WS, loopRunId: "run-1", stepPosition: 0, note: "Change the opening." });
    assert.ok(sent.task_id);
    assert.equal(memory.rows("loop_runs")[0]?.status, "running");
    const later = memory.rows("tasks").find((row) => row.id === "task-2");
    assert.equal(later?.status, "done");
    assert.equal(later?.last_release_reason, STALE_MARKER);
    const parked = memory.rows("tasks").find((row) => row.id === "task-parked");
    assert.equal(isParkedTask(parked ?? {}), true);
    assert.equal(parked?.scheduled_for, STALE_HOLD);
    const before = await listInbox(A, WS, { needsAction: true });
    assert.equal(before.items.some((item) => item.item_key === "task:task-parked"), false);
    const reopened = memory.rows("tasks").find((row) => row.id === sent.task_id);
    assert.equal(reopened?.status, "queued");
    assert.equal(reopened?.stage_index, 0);
    assert.equal(reopened?.last_release_reason, REWORK_MARKER);
    const mine = await listInbox(A, WS, {});
    const outsider = await listInbox(C, WS, {});
    assert.equal(mine.items.some((item) => item.item_key === `task:${sent.task_id}`), false);
    assert.equal(outsider.items.some((item) => item.item_key === `task:${sent.task_id}`), false);

    await completeHumanTask(String(sent.task_id), "Rewritten.", { id: A });
    const waitingEarly = memory.rows("loop_approvals").find((row) => row.status === "open");
    assert.ok(waitingEarly);
    const afterSubmit = await listInbox(A, WS, { needsAction: true });
    assert.deepEqual(afterSubmit.items.filter((item) => item.needs_action).map((item) => item.item_key), [`approval:${waitingEarly?.id}`]);
    assert.equal((await listInbox(A, WS, {})).items.some((item) => item.item_key === `task:${sent.task_id}`), false);
    assert.equal(memory.rows("tasks").filter((row) => row.stage_index === 2 && row.status === "queued" && !isParkedTask(row)).length, 0);
    const waiting = memory.rows("loop_approvals").find((row) => row.status === "open");
    assert.ok(waiting);
    const first = await approveLoopApproval({ userId: A, workspaceId: WS, approvalId: String(waiting?.id) });
    assert.equal(first.status, "pending");
    assert.equal(memory.rows("tasks").filter((row) => row.stage_index === 2 && row.status === "queued" && !isParkedTask(row)).length, 0);
    const second = await approveLoopApproval({ userId: B, workspaceId: WS, approvalId: String(waiting?.id) });
    assert.equal(second.status, "approved");
    assert.equal(memory.rows("tasks").filter((row) => row.stage_index === 2 && row.status === "queued").length, 1);
    assert.equal(memory.rows("tasks").some((row) => isParkedTask(row)), false);
    assert.equal(memory.rows("tasks").find((row) => row.id === "task-parked")?.status, "cancelled");
    assert.equal(memory.rows("tasks").find((row) => row.id === "task-parked")?.last_release_reason, SUPERSEDED_MARKER);
    assert.equal(memory.rows("tasks").find((row) => row.id === "task-2")?.status, "done");
  } finally {
    setDbForTests(null);
  }
});

test("abandoning the loop closes parked rows that were never reopened", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    await requestRework({ userId: A, workspaceId: WS, loopRunId: "run-1", stepPosition: 0, note: "Change the opening." });
    assert.equal(isParkedTask(memory.rows("tasks").find((row) => row.id === "task-parked") ?? {}), true);
    await archiveLoop({ userId: A, workspaceId: WS, loopId: "loop-1" });
    const parked = memory.rows("tasks").find((row) => row.id === "task-parked");
    assert.equal(parked?.status, "cancelled");
    assert.equal(parked?.last_release_reason, SUPERSEDED_MARKER);
    assert.equal(parked?.scheduled_for, null);
  } finally {
    setDbForTests(null);
  }
});

test("a completed standalone task reopens for its assistant, and a stranger cannot", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    await assert.rejects(
      () => requestHumanChanges(B, WS, "solo", "Try again."),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );
    await requestHumanChanges(A, WS, "solo", "Try again.");
    assert.equal(memory.rows("tasks").find((row) => row.id === "solo")?.status, "queued");
    assert.match(String(memory.rows("tasks").find((row) => row.id === "solo")?.brief), /Try again/);
  } finally {
    setDbForTests(null);
  }
});
