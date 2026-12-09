import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setDbForTests, HubError } from "../src/db.js";
import { completeHumanTask, deliverFinishedRun, dismissLoopDelivery } from "../src/loops.js";
import type { Loop, LoopRun } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const STRANGER = "22222222-2222-4222-8222-222222222222";
const CLAUDE = "33333333-3333-4333-8333-333333333333";

function loop(): Loop {
  return {
    id: "loop-1",
    workspace_id: WS,
    slug: "weekly",
    name: "Weekly briefing",
    description: null,
    cron: null,
    next_run_at: null,
    is_active: true,
    stages: [],
  };
}

function run(id: string, status: LoopRun["status"]): LoopRun {
  return { id, workspace_id: WS, loop_id: "loop-1", status, current_stage: 0, started_at: "2026-11-30T10:00:00.000Z", completed_at: "2026-11-30T11:00:00.000Z" };
}

test("a finished run leaves one inbox note and keeps the agent's credit", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
  memory.rows("agents").push({ id: CLAUDE, workspace_id: WS, name: "Claude" });
  memory.rows("loop_steps").push(
    { id: "step-0", workspace_id: WS, loop_id: "loop-1", position: 0, kind: "agent", title: "Research", instructions: "Look.", agent_id: CLAUDE },
  );
  memory.rows("tasks").push({ id: "task-0", workspace_id: WS, assignee_agent_id: CLAUDE, result_summary: "Three notes.", stage_index: 0, status: "done", loop_run_id: "run-1" });
  const first = await deliverFinishedRun(loop(), run("run-1", "done"), "task-0", "done");
  assert.equal(first.created, true);
  const second = await deliverFinishedRun(loop(), run("run-1", "done"), "task-0", "done");
  assert.equal(second.created, false);
  const notes = memory.rows("tasks").filter((row) => row.system_kind === "loop_delivery");
  assert.equal(notes.length, 1);
  assert.equal(notes[0]?.completed_by_agent_id, CLAUDE);
  assert.match(String(notes[0]?.title), /Weekly briefing: finished/);
  assert.match(String(notes[0]?.brief), /From Claude/);
  assert.match(String(notes[0]?.brief), /Three notes/);
  await completeHumanTask(String(notes[0]?.id), "Approved", { id: USER });
  assert.equal(memory.rows("tasks").find((row) => row.id === notes[0]?.id)?.status, "done");
  assert.equal(memory.rows("tasks").find((row) => row.id === notes[0]?.id)?.completed_by_agent_id, CLAUDE);
  await assert.rejects(() => dismissLoopDelivery({ userId: STRANGER, workspaceId: WS, taskId: String(notes[0]?.id) }), (error: unknown) => error instanceof HubError && error.status === 404);
});

test("a final approval does not add a second inbox note, and an empty failure still does", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  memory.rows("loop_steps").push(
    { id: "step-a", workspace_id: WS, loop_id: "loop-1", position: 0, kind: "agent", title: "Research", instructions: "", agent_id: CLAUDE },
    { id: "step-b", workspace_id: WS, loop_id: "loop-1", position: 1, kind: "approval", title: "Approve", instructions: "", agent_id: null, completion_mode: "approval" },
  );
  const skipped = await deliverFinishedRun(loop(), run("run-2", "done"), "task-x", "done");
  assert.equal(skipped.created, false);
  memory.rows("tasks").push({ id: "task-fail", workspace_id: WS, assignee_agent_id: CLAUDE, result_summary: "", stage_index: 0, status: "failed", loop_run_id: "run-3" });
  memory.rows("loop_steps").length = 1;
  const failed = await deliverFinishedRun(loop(), run("run-3", "failed"), "task-fail", "failed");
  assert.equal(failed.created, true);
  const note = memory.rows("tasks").find((row) => row.loop_run_id === "run-3" && row.system_kind === "loop_delivery");
  assert.match(String(note?.title), /stopped/);
  assert.match(String(note?.brief), /did not leave a written summary/);
});

after(() => setDbForTests(null));
