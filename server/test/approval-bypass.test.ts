import assert from "node:assert/strict";
import { test } from "node:test";
import { setDbForTests } from "../src/db.js";
import { decideUseApproval } from "../src/agent-ownership.js";
import { claimTask, listMyTasks } from "../src/hub.js";
import { requestRework, respondToLoopApproval, reviseLoopStepInstructions } from "../src/loops.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const JORDAN = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
const AGENT_ID = "33333333-3333-4333-8333-333333333333";
const LOOP = "66666666-6666-4666-8666-666666666666";
const RUN = "77777777-7777-4777-8777-777777777777";
const DONE = "88888888-8888-4888-8888-888888888888";
const APPROVAL = "99999999-9999-4999-8999-999999999999";

const agent = { id: AGENT_ID, workspace_id: WS, created_by: JORDAN, capabilities: ["editing"] } as Agent;

function seed(memory: MemoryDb) {
  memory.rows("workspace_members").push(
    { workspace_id: WS, user_id: JORDAN, role: "owner" },
    { workspace_id: WS, user_id: SAM, role: "member" },
  );
  memory.rows("agents").push({
    id: AGENT_ID,
    workspace_id: WS,
    name: "Claude",
    is_active: true,
    created_by: JORDAN,
    owner_user_id: JORDAN,
    capabilities: ["editing"],
  });
  memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Weekly", slug: "weekly", is_active: true, archived_at: null });
  memory.rows("loop_runs").push({ id: RUN, workspace_id: WS, loop_id: LOOP, status: "running", current_stage: 1 });
  memory.rows("loop_steps").push(
    {
      id: "step-agent",
      workspace_id: WS,
      loop_id: LOOP,
      position: 0,
      kind: "agent",
      title: "Research",
      instructions: "Collect the week.",
      agent_id: AGENT_ID,
      expected_output: "checklist",
      output_spec: {},
      use_approval_status: "approved",
      use_approval_id: "old-approval",
    },
    {
      id: "step-gate",
      workspace_id: WS,
      loop_id: LOOP,
      position: 1,
      kind: "approval",
      title: "Review",
      instructions: "",
      agent_id: null,
      expected_output: "brief",
      output_spec: {},
    },
  );
  memory.rows("agent_use_approvals").push({
    id: "old-approval",
    workspace_id: WS,
    agent_id: AGENT_ID,
    owner_user_id: JORDAN,
    requester_user_id: SAM,
    kind: "loop_step",
    loop_id: LOOP,
    step_fingerprint: "stale",
    title: "Research",
    instructions: "Collect the week.",
    status: "approved",
    created_at: new Date().toISOString(),
  });
  memory.rows("tasks").push({
    id: DONE,
    workspace_id: WS,
    title: "Weekly: Research",
    brief: "Collect the week.",
    status: "done",
    is_human: false,
    loop_run_id: RUN,
    stage_index: 0,
    assignee_agent_id: AGENT_ID,
    expected_output: "checklist",
  });
  memory.rows("loop_approvals").push({
    id: APPROVAL,
    workspace_id: WS,
    loop_id: LOOP,
    loop_run_id: RUN,
    step_position: 1,
    previous_task_id: DONE,
    status: "open",
    summary: "Review the checklist",
  });
}

function claimable(memory: MemoryDb) {
  return memory.rows("tasks").filter((row) => row.loop_run_id === RUN && row.status === "queued" && (row.use_approval_status == null || row.use_approval_status === "approved"));
}

test("sending a checklist back after an instruction edit does not queue another member's agent", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    const revised = await reviseLoopStepInstructions({
      userId: SAM,
      workspaceId: WS,
      loopId: LOOP,
      position: 0,
      instructions: "Collect the week and name the source.",
      loopRunId: RUN,
    });
    assert.equal(revised.needs_approval, true);

    const sent = await respondToLoopApproval({ userId: JORDAN, workspaceId: WS, approvalId: APPROVAL, response: "Try the new instructions." });
    assert.equal(sent.needs_approval, true);
    assert.equal(sent.task_id, null);
    assert.equal(claimable(memory).length, 0);
    assert.equal(memory.rows("loop_runs")[0]?.waiting_on, "approval");
    const listed = await listMyTasks(agent);
    assert.equal(listed.some((row) => row.status === "queued"), false);
    await assert.rejects(() => claimTask(agent, { task_id: DONE }), (error: unknown) => error instanceof Error);

    const pending = memory.rows("agent_use_approvals").find((row) => row.status === "pending");
    assert.ok(pending);
    await decideUseApproval({ userId: JORDAN, workspaceId: WS, approvalId: String(pending?.id), decision: "approved" });
    const opened = claimable(memory);
    assert.equal(opened.length, 1);
    const claimed = await claimTask(agent, { task_id: String(opened[0]?.id) });
    assert.equal(claimed.task.id, opened[0]?.id);
  } finally {
    setDbForTests(null);
  }
});

test("a non-owner rework after an instruction edit waits for the owner", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    await reviseLoopStepInstructions({
      userId: SAM,
      workspaceId: WS,
      loopId: LOOP,
      position: 0,
      instructions: "Collect the week and name the source.",
      loopRunId: RUN,
    });
    const rework = await requestRework({ userId: JORDAN, workspaceId: WS, loopRunId: RUN, stepPosition: 0, note: "Please use the new instructions." });
    assert.equal(rework.needs_approval, true);
    assert.equal(rework.task_id, null);
    assert.equal(claimable(memory).length, 0);
    const listed = await listMyTasks(agent);
    assert.equal(listed.some((row) => row.status === "queued"), false);
  } finally {
    setDbForTests(null);
  }
});
