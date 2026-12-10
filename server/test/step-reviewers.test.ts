import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { reviewProgress, resolveAssignees } from "../../shared/step-reviewers.js";
import { setDbForTests } from "../src/db.js";
import { HubError } from "../src/db.js";
import { approveLoopApproval, respondToLoopApproval } from "../src/loops.js";
import { inboxUnreadCount, listInbox } from "../src/inbox-mail.js";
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
  memory.rows("loops").push({ id: "loop-1", workspace_id: WS, name: "Weekly", slug: "weekly", is_active: true, archived_at: null });
  memory.rows("loop_runs").push({ id: "run-1", workspace_id: WS, loop_id: "loop-1", status: "running", current_stage: 1 });
  memory.rows("loop_steps").push(
    { id: "step-0", workspace_id: WS, loop_id: "loop-1", position: 0, kind: "agent", title: "Draft", instructions: "Write it.", agent_id: "agent-1", expected_output: "brief", completion_mode: "read" },
    { id: "step-1", workspace_id: WS, loop_id: "loop-1", position: 1, kind: "approval", title: "Review", instructions: "Check it.", agent_id: null, expected_output: "brief", completion_mode: "approval" },
    { id: "step-2", workspace_id: WS, loop_id: "loop-1", position: 2, kind: "agent", title: "Publish", instructions: "Post it.", agent_id: "agent-1", expected_output: "brief", completion_mode: "read" },
  );
  memory.rows("loop_step_reviewers").push(
    { workspace_id: WS, loop_id: "loop-1", loop_step_id: "step-1", user_id: A },
    { workspace_id: WS, loop_id: "loop-1", loop_step_id: "step-1", user_id: B },
  );
  memory.rows("loop_approvals").push({
    id: "appr-1",
    workspace_id: WS,
    loop_id: "loop-1",
    loop_run_id: "run-1",
    step_position: 1,
    previous_task_id: null,
    agent_id: "agent-1",
    summary: "Please approve.",
    status: "open",
    review_mode: "approval",
    created_at: "2026-12-10T00:00:00.000Z",
  });
}

test("one of two approvals does not move the loop, and the other member is not counted", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    const first = await approveLoopApproval({ userId: A, workspaceId: WS, approvalId: "appr-1" });
    assert.equal(first.status, "pending");
    assert.equal(first.label, "1 of 2 approved");
    assert.equal(memory.rows("loop_approvals")[0]?.status, "open");
    assert.equal(memory.rows("tasks").some((row) => row.stage_index === 2), false);
    await assert.rejects(
      () => approveLoopApproval({ userId: C, workspaceId: WS, approvalId: "appr-1" }),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );
    const mine = await listInbox(A, WS, { needsAction: true });
    const theirs = await listInbox(B, WS, { needsAction: true });
    const outsider = await listInbox(C, WS, {});
    assert.equal(mine.items.some((item) => item.item_key === "approval:appr-1"), false);
    assert.equal(theirs.items.some((item) => item.item_key === "approval:appr-1" && item.needs_action), true);
    assert.equal(outsider.items.some((item) => item.item_key === "approval:appr-1"), false);
    assert.equal(theirs.total, 1);
    assert.equal((await listInbox(A, WS, {})).items.find((item) => item.item_key === "approval:appr-1")?.needs_action, false);
    assert.equal(await inboxUnreadCount(C, WS), 0);
    const second = await approveLoopApproval({ userId: B, workspaceId: WS, approvalId: "appr-1" });
    assert.equal(second.status, "approved");
    assert.equal(memory.rows("tasks").some((row) => row.stage_index === 2 && row.status === "queued"), true);
  } finally {
    setDbForTests(null);
  }
});

test("one rejection sends the step back before the other reviewer signs", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    const sent = await respondToLoopApproval({ userId: A, workspaceId: WS, approvalId: "appr-1", response: "Add the price." });
    assert.equal(memory.rows("loop_approvals")[0]?.status, "changes_requested");
    assert.ok(sent.task_id);
    assert.equal(memory.rows("tasks").some((row) => row.stage_index === 2), false);
  } finally {
    setDbForTests(null);
  }
});

test("review progress waits for every assignee", () => {
  assert.deepEqual(resolveAssignees([], "owner-1"), ["owner-1"]);
  assert.deepEqual(resolveAssignees(["a", "b"], "owner-1"), ["a", "b"]);
  const halfway = reviewProgress(["a", "b"], [{ user_id: "a", decision: "approved" }]);
  assert.equal(halfway.complete, false);
  assert.equal(halfway.label, "1 of 2 approved");
  assert.deepEqual(halfway.pending, ["b"]);
  const blocked = reviewProgress(["a", "b"], [{ user_id: "a", decision: "rejected" }]);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.complete, false);
  const done = reviewProgress(["a", "b"], [{ user_id: "a", decision: "approved" }, { user_id: "b", decision: "approved" }]);
  assert.equal(done.complete, true);
});

test("claim and task listing still refuse an unapproved assistant, and an open human approval", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/20261210195802_loop_step_reviewers.sql", import.meta.url), "utf8");
  assert.match(sql, /use_approval_status in \('pending', 'declined'\)/);
  assert.match(sql, /t\.use_approval_status is null or t\.use_approval_status = 'approved'/);
  assert.match(sql, /approval\.status = 'open'/);
  assert.match(sql, /force row level security/);
  assert.match(sql, /reassign_agents_on_user_delete/);
  assert.match(sql, /loop_step_reviewers/);
  assert.doesNotMatch(sql, /drop table/i);
});
