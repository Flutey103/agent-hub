import assert from "node:assert/strict";
import { test } from "node:test";
import { completionMode, taskFromLoopOutput } from "../../shared/loop-result.js";
import { readFileSync } from "node:fs";
import { setDbForTests } from "../src/db.js";
import { advanceLoop, approveLoopApproval, reviseLoopStepInstructions, saveLoopSteps } from "../src/loops.js";
import { listInbox } from "../src/inbox-mail.js";
import { approveTaskRequest, createHumanTask } from "../src/task-requests.js";
import type { Task } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const JORDAN = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
const AGENT = "33333333-3333-4333-8333-333333333333";
const SAM_AGENT = "44444444-4444-4444-8444-444444444444";
const LOOP = "66666666-6666-4666-8666-666666666666";
const RUN = "77777777-7777-4777-8777-777777777777";
const TASK = "88888888-8888-4888-8888-888888888888";

function seed(memory: MemoryDb) {
  memory.rows("workspace_members").push(
    { workspace_id: WS, user_id: JORDAN, role: "owner" },
    { workspace_id: WS, user_id: SAM, role: "member" },
  );
  memory.rows("agents").push(
    { id: AGENT, workspace_id: WS, name: "Claude", slug: "claude", is_active: true, created_by: JORDAN, owner_user_id: JORDAN, capabilities: [] },
    { id: SAM_AGENT, workspace_id: WS, name: "Researcher", slug: "researcher", is_active: true, created_by: SAM, owner_user_id: SAM, capabilities: [] },
  );
  memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Weekly briefing", slug: "weekly", is_active: true, archived_at: null, schedule_kind: "manual" });
  memory.rows("loop_runs").push({ id: RUN, workspace_id: WS, loop_id: LOOP, status: "running", current_stage: 0 });
}

function doneTask(): Task {
  return {
    id: TASK,
    workspace_id: WS,
    title: "Weekly briefing: Draft",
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
    result_summary: "The vendor asked for the price list.",
    system_kind: null,
    created_by_agent: null,
    created_by: JORDAN,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    completed_at: new Date().toISOString(),
  };
}

test("a missing completion mode is just read, and the migration default matches", () => {
  assert.equal(completionMode(undefined), "read");
  assert.equal(completionMode(null), "read");
  assert.equal(completionMode(""), "read");
  assert.equal(completionMode("read"), "read");
  assert.equal(completionMode("approval"), "approval");
  const sql = readFileSync(new URL("../../supabase/migrations/20261209280000_loop_read_results.sql", import.meta.url), "utf8");
  assert.match(sql, /loop_steps[\s\S]*completion_mode text not null default 'read'/);
  assert.match(sql, /set completion_mode = 'read'/);
});

test("an existing final step no longer asks for approval", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("loop_steps").push({ id: "step-0", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Draft", instructions: "Write the note.", agent_id: AGENT, expected_output: "brief", completion_mode: null });
    memory.rows("tasks").push({ ...doneTask() });
    await advanceLoop(doneTask());
    const run = memory.rows("loop_runs").find((row) => row.id === RUN);
    assert.equal(run?.status, "done");
    assert.equal(run?.waiting_on ?? null, null);
    assert.equal(memory.rows("tasks").some((row) => row.system_kind === "loop_delivery" || row.is_human === true), false);
    assert.equal(memory.rows("tasks").find((row) => row.id === TASK)?.result_summary, "The vendor asked for the price list.");
  } finally {
    setDbForTests(null);
  }
});

test("a step marked as needing approval still pauses", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("loop_steps").push({ id: "step-0", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Draft", instructions: "Write the note.", agent_id: AGENT, expected_output: "brief", completion_mode: "approval" });
    memory.rows("tasks").push({ ...doneTask() });
    await advanceLoop(doneTask());
    assert.equal(memory.rows("loop_runs").find((row) => row.id === RUN)?.status, "running");
    const approval = memory.rows("loop_approvals").find((row) => row.status === "open");
    assert.ok(approval);
    assert.equal(memory.rows("tasks").some((row) => row.system_kind === "loop_delivery"), false);
    await approveLoopApproval({ userId: JORDAN, workspaceId: WS, approvalId: String(approval?.id) });
    assert.equal(memory.rows("loop_runs").find((row) => row.id === RUN)?.status, "done");
  } finally {
    setDbForTests(null);
  }
});

test("an approval goes to the named reviewers' inbox and not to anyone else", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    const other = "55555555-5555-4555-8555-555555555555";
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: other, role: "member" });
    memory.rows("loop_steps").push({ id: "step-0", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Draft", instructions: "Write the note.", agent_id: AGENT, expected_output: "brief", completion_mode: "approval" });
    memory.rows("loop_step_reviewers").push({ workspace_id: WS, loop_id: LOOP, loop_step_id: "step-0", user_id: SAM });
    memory.rows("tasks").push({ ...doneTask() });
    await advanceLoop(doneTask());
    assert.equal(memory.rows("tasks").some((row) => row.is_human === true || row.system_kind === "loop_delivery"), false);
    const approval = memory.rows("loop_approvals").find((row) => row.status === "open");
    assert.ok(approval);
    const reviewer = await listInbox(SAM, WS, { needsAction: true });
    const owner = await listInbox(JORDAN, WS, { needsAction: true });
    const stranger = await listInbox(other, WS, {});
    assert.equal(reviewer.items.some((item) => item.item_key === `approval:${approval?.id}` && item.needs_action), true);
    assert.equal(owner.items.some((item) => item.item_key === `approval:${approval?.id}`), false);
    assert.equal(stranger.items.some((item) => item.item_key === `approval:${approval?.id}`), false);
    const readNote = await listInbox(JORDAN, WS, {});
    const original = readNote.items.find((item) => item.item_key === `task:${TASK}`);
    assert.equal(original?.needs_action, false);
  } finally {
    setDbForTests(null);
  }
});

test("an approval with no named reviewers goes to the loop owner", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("loop_steps").push({ id: "step-0", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Draft", instructions: "Write the note.", agent_id: AGENT, expected_output: "brief", completion_mode: "approval" });
    memory.rows("tasks").push({ ...doneTask() });
    await advanceLoop(doneTask());
    const approval = memory.rows("loop_approvals").find((row) => row.status === "open");
    assert.ok(approval);
    const owner = await listInbox(JORDAN, WS, { needsAction: true });
    const member = await listInbox(SAM, WS, {});
    assert.equal(owner.items.some((item) => item.item_key === `approval:${approval?.id}` && item.needs_action), true);
    assert.equal(member.items.some((item) => item.item_key === `approval:${approval?.id}`), false);
    assert.equal(memory.rows("tasks").some((row) => row.system_kind === "loop_delivery"), false);
  } finally {
    setDbForTests(null);
  }
});

test("a just-read step between two assistant steps shows its output and continues", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("loop_steps").push(
      { id: "step-0", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Draft", instructions: "Write the note.", agent_id: AGENT, expected_output: "brief" },
      { id: "step-1", workspace_id: WS, loop_id: LOOP, position: 1, kind: "agent", title: "Publish", instructions: "Post it.", agent_id: AGENT, expected_output: "brief" },
    );
    memory.rows("tasks").push({ ...doneTask() });
    await advanceLoop(doneTask());
    assert.equal(memory.rows("loop_runs").find((row) => row.id === RUN)?.status, "running");
    assert.equal(memory.rows("loop_approvals").length, 0);
    assert.equal(memory.rows("tasks").some((row) => row.system_kind === "loop_delivery" || row.is_human === true), false);
    const next = memory.rows("tasks").find((row) => row.stage_index === 1 && row.status === "queued");
    assert.ok(next);
  } finally {
    setDbForTests(null);
  }
});

test("a run already waiting on approval can still be approved", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("loop_steps").push(
      { id: "step-0", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Draft", instructions: "Write the note.", agent_id: AGENT, expected_output: "brief", completion_mode: "read" },
    );
    memory.rows("tasks").push({ ...doneTask() });
    memory.rows("loop_approvals").push({
      id: "appr-open",
      workspace_id: WS,
      loop_id: LOOP,
      loop_run_id: RUN,
      step_position: 0,
      previous_task_id: TASK,
      status: "open",
      summary: "The vendor asked for the price list.",
      review_mode: "approval",
    });
    assert.equal(memory.rows("loop_runs").find((row) => row.id === RUN)?.status, "running");
    await approveLoopApproval({ userId: JORDAN, workspaceId: WS, approvalId: "appr-open" });
    assert.equal(memory.rows("loop_approvals").find((row) => row.id === "appr-open")?.status, "approved");
    assert.equal(memory.rows("loop_runs").find((row) => row.id === RUN)?.status, "done");
  } finally {
    setDbForTests(null);
  }
});

test("a just-read step in the middle shows its output and starts the next step", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("loop_steps").push(
      { id: "step-0", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Draft", instructions: "Write the note.", agent_id: AGENT, expected_output: "brief" },
      { id: "step-1", workspace_id: WS, loop_id: LOOP, position: 1, kind: "approval", title: "Read it", instructions: "", agent_id: null, expected_output: "brief" },
      { id: "step-2", workspace_id: WS, loop_id: LOOP, position: 2, kind: "agent", title: "Publish", instructions: "Post it.", agent_id: AGENT, expected_output: "brief" },
    );
    memory.rows("tasks").push({ ...doneTask() });
    await advanceLoop(doneTask());
    assert.equal(memory.rows("loop_runs").find((row) => row.id === RUN)?.status, "running");
    assert.equal(memory.rows("loop_approvals").some((row) => row.status === "open"), false);
    assert.equal(memory.rows("tasks").some((row) => row.system_kind === "loop_delivery" || row.is_human === true), false);
    const next = memory.rows("tasks").find((row) => row.stage_index === 2 && row.status === "queued");
    assert.ok(next);
  } finally {
    setDbForTests(null);
  }
});

test("an instruction edit only notes a run that belongs to the loop", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    const other = "99999999-9999-4999-8999-999999999999";
    memory.rows("loops").push({ id: other, workspace_id: WS, name: "Other", slug: "other", is_active: true, archived_at: null });
    memory.rows("loop_runs").push({ id: "run-other", workspace_id: WS, loop_id: other, status: "running" });
    memory.rows("loop_steps").push({ id: "step-0", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Draft", instructions: "Write the note.", agent_id: AGENT, expected_output: "brief" });
    await assert.rejects(
      () => reviseLoopStepInstructions({ userId: JORDAN, workspaceId: WS, loopId: LOOP, position: 0, instructions: "Name the source.", loopRunId: "run-other" }),
      (error: unknown) => error instanceof Error && error.message === "Not found",
    );
    assert.equal(memory.rows("loop_steps")[0]?.instructions, "Write the note.");
    assert.equal(memory.rows("loop_reworks").length, 0);
    const saved = await reviseLoopStepInstructions({ userId: JORDAN, workspaceId: WS, loopId: LOOP, position: 0, instructions: "Name the source.", loopRunId: RUN });
    assert.equal(saved.changed, true);
    assert.equal(memory.rows("loop_reworks")[0]?.loop_run_id, RUN);
  } finally {
    setDbForTests(null);
  }
});

test("a contacts review stays accept or reject", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("loop_steps").push(
      { id: "step-0", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Find people", instructions: "List them.", agent_id: AGENT, expected_output: "contacts", completion_mode: "read" },
      { id: "step-1", workspace_id: WS, loop_id: LOOP, position: 1, kind: "approval", title: "Review", instructions: "", agent_id: null, expected_output: "brief", completion_mode: "read" },
    );
    memory.rows("tasks").push({ ...doneTask(), expected_output: "contacts" } as never);
    await advanceLoop({ ...doneTask(), expected_output: "contacts" });
    const approval = memory.rows("loop_approvals").find((row) => row.loop_run_id === RUN);
    assert.equal(approval?.review_mode, "approval");
    const saved = await saveLoopSteps({
      userId: JORDAN,
      workspaceId: WS,
      loopId: LOOP,
      steps: [
        { kind: "agent", title: "Find people", instructions: "List them.", agent_id: AGENT, expected_output: "contacts", completion_mode: "read" },
        { kind: "approval", title: "Review", instructions: "", completion_mode: "read" },
      ],
    });
    assert.equal(saved.steps[0]?.completion_mode, "approval");
    assert.equal(saved.steps[1]?.completion_mode, "approval");
  } finally {
    setDbForTests(null);
  }
});

test("a task created from a loop result keeps the link, including through an owner approval", async () => {
  const draft = taskFromLoopOutput({ loopName: "Weekly briefing", stepTitle: "Draft", output: "The vendor asked for the price list.", runHref: "/loops/weekly?run=1" });
  assert.equal(draft.title, "Weekly briefing: Draft");
  assert.match(draft.brief, /price list/);
  assert.match(draft.brief, /\/loops\/weekly\?run=1/);
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    const own = await createHumanTask({ userId: JORDAN, workspaceId: WS, title: draft.title, brief: draft.brief, agentId: AGENT, sourceLoopRunId: RUN });
    assert.equal("pending_approval" in own && own.pending_approval, false);
    assert.equal(memory.rows("tasks").find((row) => row.id === own.id)?.source_loop_run_id, RUN);
    const asked = await createHumanTask({ userId: JORDAN, workspaceId: WS, title: draft.title, brief: draft.brief, agentId: SAM_AGENT, returnFormat: "contacts", sourceLoopRunId: RUN });
    assert.equal(asked.pending_approval, true);
    const request = memory.rows("agent_task_requests").find((row) => row.id === asked.id);
    assert.equal(request?.source_loop_run_id, RUN);
    assert.equal(request?.expected_output, "contacts");
    const approved = await approveTaskRequest({ userId: SAM, workspaceId: WS, requestId: asked.id });
    assert.equal(memory.rows("tasks").find((row) => row.id === approved.task_id)?.source_loop_run_id, RUN);
  } finally {
    setDbForTests(null);
  }
});
