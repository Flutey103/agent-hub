import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { columnForHub } from "../../shared/board-columns.js";
import { COMPLETION_OPTIONS, completionMode } from "../../shared/loop-result.js";
import { REWORK_MARKER } from "../../shared/rework.js";
import { setDbForTests } from "../src/db.js";
import { listInbox } from "../src/inbox-mail.js";
import { advanceLoop, listLoopDetail, saveLoopSteps } from "../src/loops.js";
import { readTaskOutput } from "../src/task-output.js";
import { tools } from "../src/tools.js";
import type { Task } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const JORDAN = "11111111-1111-4111-8111-111111111111";
const AGENT = "33333333-3333-4333-8333-333333333333";
const LOOP = "66666666-6666-4666-8666-666666666666";
const RUN = "77777777-7777-4777-8777-777777777777";
const TASK = "88888888-8888-4888-8888-888888888888";

function seed(memory: MemoryDb) {
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: JORDAN, role: "owner" });
  memory.rows("agents").push({ id: AGENT, workspace_id: WS, name: "Claude", slug: "claude", is_active: true, created_by: JORDAN, owner_user_id: JORDAN, capabilities: [] });
  memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Sales Report", slug: "sales", is_active: true, archived_at: null, schedule_kind: "manual" });
  memory.rows("loop_runs").push({ id: RUN, workspace_id: WS, loop_id: LOOP, status: "running", current_stage: 0 });
}

function doneTask(): Task {
  return {
    id: TASK,
    workspace_id: WS,
    title: "Sales Report: Draft",
    brief: "Write the note.",
    acceptance_criteria: null,
    status: "done",
    priority: 3,
    assignee_capability: null,
    assignee_agent_id: AGENT,
    is_human: false,
    claimed_by: null,
    lease_expires_at: null,
    claim_count: 1,
    scheduled_for: null,
    due_at: null,
    parent_task_id: null,
    loop_run_id: RUN,
    stage_index: 0,
    review_by_capability: null,
    input_artifact_ids: [],
    output_artifact_ids: [],
    result_summary: "Revenue was up.",
    system_kind: null,
    created_by_agent: null,
    created_by: JORDAN,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    completed_at: new Date().toISOString(),
  };
}

test("just complete and progress is a finish setting, and new steps still default to just read", () => {
  assert.equal(completionMode(undefined), "read");
  assert.equal(completionMode("progress"), "progress");
  assert.equal(completionMode("approval"), "approval");
  const option = COMPLETION_OPTIONS.find((item) => item.value === "progress");
  assert.equal(option?.label, "Just complete and progress");
  assert.match(option?.description ?? "", /moves on/);
  const sql = readFileSync(new URL("../../supabase/migrations/20261214094404_loop_complete_and_progress.sql", import.meta.url), "utf8");
  assert.match(sql, /completion_mode in \('approval', 'read', 'progress'\)/);
  assert.doesNotMatch(sql, /update\s+public\.loop_steps/i);
  assert.doesNotMatch(sql, /default 'progress'/);
  for (const name of ["claim_task", "complete_task", "submit_for_approval"]) {
    assert.match(tools.find((tool) => tool.name === name)?.description ?? "", /Just complete and progress/);
  }
});

test("a progress step advances without a human task, an inbox message, or an approval", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("loop_steps").push(
      { id: "step-0", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Draft", instructions: "Write the note.", agent_id: AGENT, expected_output: "brief", completion_mode: "progress" },
      { id: "step-1", workspace_id: WS, loop_id: LOOP, position: 1, kind: "agent", title: "Send", instructions: "Post it.", agent_id: AGENT, expected_output: "brief", completion_mode: "read" },
    );
    memory.rows("tasks").push({ ...doneTask() });
    await advanceLoop(doneTask());
    assert.equal(memory.rows("loop_runs").find((row) => row.id === RUN)?.status, "running");
    assert.equal(memory.rows("loop_approvals").length, 0);
    assert.equal(memory.rows("tasks").some((row) => row.is_human === true || row.system_kind === "loop_delivery" || row.status === "awaiting_human" || row.status === "in_review"), false);
    const next = memory.rows("tasks").find((row) => row.stage_index === 1 && row.status === "queued");
    assert.ok(next);
    assert.equal(memory.rows("tasks").find((row) => row.id === TASK)?.result_summary, "Revenue was up.");
    const place = columnForHub({ status: "done", is_human: false, assignee_agent_id: AGENT, system_kind: null, review_mode: null });
    assert.equal(place.column, "done");
    const inbox = await listInbox(JORDAN, WS, {});
    assert.equal(inbox.items.some((item) => item.item_key === `task:${TASK}`), false);
    assert.equal(inbox.actionable, 0);
    const output = await readTaskOutput(JORDAN, WS, TASK);
    assert.equal(output.output, "Revenue was up.");
  } finally {
    setDbForTests(null);
  }
});

test("a progress step at the end completes the run with no finished note", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("loop_steps").push({ id: "step-0", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Draft", instructions: "Write the note.", agent_id: AGENT, expected_output: "brief", completion_mode: "progress" });
    memory.rows("tasks").push({ ...doneTask() });
    await advanceLoop(doneTask());
    assert.equal(memory.rows("loop_runs").find((row) => row.id === RUN)?.status, "done");
    assert.equal(memory.rows("tasks").filter((row) => row.loop_run_id === RUN).length, 1);
    assert.equal(memory.rows("loop_approvals").length, 0);
    assert.equal(memory.rows("tasks").some((row) => row.system_kind === "loop_delivery" || row.is_human === true), false);
    const inbox = await listInbox(JORDAN, WS, {});
    assert.equal(inbox.total, 0);
    assert.equal(inbox.actionable, 0);
  } finally {
    setDbForTests(null);
  }
});

test("the editor saves and loads just complete and progress", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("loop_steps").push({ id: "old-review", workspace_id: WS, loop_id: LOOP, position: 2, kind: "approval", title: "Review", instructions: "" });
    const saved = await saveLoopSteps({
      userId: JORDAN,
      workspaceId: WS,
      loopId: LOOP,
      steps: [
        { kind: "agent", title: "Draft", instructions: "Write the note.", agent_id: AGENT, expected_output: "brief", completion_mode: "progress" },
        { kind: "agent", title: "Send", instructions: "Post it.", agent_id: AGENT, expected_output: "brief" },
        { kind: "approval", title: "Review", instructions: "", completion_mode: "approval" },
      ],
    });
    assert.equal(saved.steps[0]?.completion_mode, "progress");
    assert.equal(saved.steps[1]?.completion_mode, "read");
    assert.equal(saved.steps[2]?.completion_mode, "approval");
    const loaded = await listLoopDetail({ userId: JORDAN, workspaceId: WS, loopId: LOOP });
    assert.equal(loaded.steps[0]?.completion_mode, "progress");
    assert.equal(loaded.steps[1]?.completion_mode, "read");
    assert.equal(loaded.steps[2]?.completion_mode, "approval");
  } finally {
    setDbForTests(null);
  }
});

test("a reworked progress step still waits for approval", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("loop_steps").push(
      { id: "step-0", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Draft", instructions: "Write the note.", agent_id: AGENT, expected_output: "brief", completion_mode: "progress" },
      { id: "step-1", workspace_id: WS, loop_id: LOOP, position: 1, kind: "agent", title: "Send", instructions: "Post it.", agent_id: AGENT, expected_output: "brief", completion_mode: "progress" },
    );
    memory.rows("tasks").push({ ...doneTask(), last_release_reason: REWORK_MARKER });
    await advanceLoop({ ...doneTask(), last_release_reason: REWORK_MARKER });
    assert.equal(memory.rows("loop_runs").find((row) => row.id === RUN)?.status, "running");
    assert.equal(memory.rows("loop_approvals").filter((row) => row.status === "open").length, 1);
    assert.equal(memory.rows("tasks").some((row) => row.stage_index === 1), false);
    assert.equal(memory.rows("tasks").some((row) => row.system_kind === "loop_delivery"), false);
  } finally {
    setDbForTests(null);
  }
});
