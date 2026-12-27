import assert from "node:assert/strict";
import { test } from "node:test";
import { decideUseApproval, listAgentDirectory } from "../src/agent-ownership.js";
import { HubError, setDbForTests } from "../src/db.js";
import { claimTask, listMyTasks } from "../src/hub.js";
import { saveLoopSteps, startLoop } from "../src/loops.js";
import { moveHumanTask, updateAgentFields } from "../src/task-requests.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const JORDAN = "11111111-1111-4111-8111-111111111111";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const JORDAN_AGENT = "33333333-3333-4333-8333-333333333333";
const MEMBER_AGENT = "44444444-4444-4444-8444-444444444444";
const TASK = "55555555-5555-4555-8555-555555555555";
const LOOP = "66666666-6666-4666-8666-666666666666";

function seed(memory: MemoryDb) {
  memory.rows("workspace_members").push(
    { workspace_id: WS, user_id: JORDAN, role: "owner" },
    { workspace_id: WS, user_id: MEMBER, role: "member" },
  );
  memory.rows("agents").push(
    {
      id: JORDAN_AGENT,
      workspace_id: WS,
      slug: "claude",
      name: "Claude",
      provider: "anthropic",
      capabilities: ["editing"],
      is_active: true,
      created_by: JORDAN,
      owner_user_id: JORDAN,
      connection_key: "secret-jordan",
      system_prompt: "private",
    },
    {
      id: MEMBER_AGENT,
      workspace_id: WS,
      slug: "member-bot",
      name: "Member bot",
      provider: "other",
      capabilities: ["editing"],
      is_active: true,
      created_by: MEMBER,
      owner_user_id: MEMBER,
      connection_key: "secret-member",
    },
  );
  memory.rows("tasks").push({
    id: TASK,
    workspace_id: WS,
    title: "Send the weekly note",
    brief: "Write three short bullets.",
    status: "queued",
    is_human: false,
    assignee_agent_id: null,
    assignee_capability: null,
    claimed_by: null,
    priority: 3,
    created_at: new Date().toISOString(),
  });
  memory.rows("loops").push({
    id: LOOP,
    workspace_id: WS,
    slug: "weekly",
    name: "Weekly",
    is_active: true,
    archived_at: null,
    stages: [],
    schedule_kind: "manual",
    overlap_policy: "wait",
    created_by: MEMBER,
  });
}

function agent(id: string): Agent {
  return {
    id,
    slug: "claude",
    name: "Claude",
    provider: "anthropic",
    model: null,
    mode: "connected",
    capabilities: ["editing"],
    system_prompt: null,
    is_active: true,
    workspace_id: WS,
    created_by: JORDAN,
    owner_user_id: JORDAN,
    oauth_client_id: null,
    avatar_url: null,
    avatar_source: null,
    client_uri: null,
    logo_uri: null,
    website_url: null,
    connection_key: null,
  };
}

test("a member cannot see secrets or edit someone else's agent", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    const directory = await listAgentDirectory(MEMBER, WS);
    assert.equal(directory.agents.length, 2);
    assert.equal(JSON.stringify(directory).includes("secret-jordan"), false);
    assert.equal(JSON.stringify(directory).includes("private"), false);
    assert.equal(directory.agents.find((item) => item.id === JORDAN_AGENT)?.owner_user_id, JORDAN);
    await assert.rejects(
      () => updateAgentFields({ userId: MEMBER, workspaceId: WS, agentId: JORDAN_AGENT, name: "Taken" }),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );
    assert.equal(memory.rows("agents").find((row) => row.id === JORDAN_AGENT)?.name, "Claude");
    await updateAgentFields({ userId: MEMBER, workspaceId: WS, agentId: MEMBER_AGENT, name: "My bot" });
    assert.equal(memory.rows("agents").find((row) => row.id === MEMBER_AGENT)?.name, "My bot");
  } finally {
    setDbForTests(null);
  }
});

test("another person's agent stays off the queue until the owner approves", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    const parked = await moveHumanTask({ userId: MEMBER, workspaceId: WS, taskId: TASK, agentId: JORDAN_AGENT });
    assert.equal(parked.assignee_agent_id, null);
    assert.equal(parked.use_approval_status, "pending");
    assert.equal(parked.pending_agent_id, JORDAN_AGENT);
    const hidden = await listMyTasks(agent(JORDAN_AGENT));
    assert.equal(hidden.some((item) => item.id === TASK), false);
    await assert.rejects(
      () => claimTask(agent(JORDAN_AGENT), { task_id: TASK }),
      (error: unknown) => error instanceof HubError && error.status === 409,
    );

    const approvalId = String(memory.rows("agent_use_approvals")[0]?.id);
    await assert.rejects(
      () => decideUseApproval({ userId: MEMBER, workspaceId: WS, approvalId, decision: "approved" }),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );
    await decideUseApproval({ userId: JORDAN, workspaceId: WS, approvalId, decision: "approved" });
    const handed = memory.rows("tasks").find((row) => row.id === TASK);
    assert.equal(handed?.assignee_agent_id, JORDAN_AGENT);
    assert.equal(handed?.use_approval_status, "approved");
    const visible = await listMyTasks(agent(JORDAN_AGENT));
    assert.equal(visible.some((item) => item.id === TASK), true);

    const second = "77777777-7777-4777-8777-777777777777";
    memory.rows("tasks").push({
      id: second,
      workspace_id: WS,
      title: "Another note",
      brief: "Decline this.",
      status: "queued",
      is_human: false,
      assignee_agent_id: null,
      priority: 3,
      created_at: new Date().toISOString(),
    });
    const declined = await moveHumanTask({ userId: MEMBER, workspaceId: WS, taskId: second, agentId: JORDAN_AGENT });
    assert.equal(declined.use_approval_status, "pending");
    const declineId = String(memory.rows("agent_use_approvals").find((row) => row.task_id === second)?.id);
    await decideUseApproval({ userId: JORDAN, workspaceId: WS, approvalId: declineId, decision: "declined" });
    const refused = memory.rows("tasks").find((row) => row.id === second);
    assert.equal(refused?.assignee_agent_id, null);
    assert.equal(refused?.use_approval_status, "declined");
    assert.equal((await listMyTasks(agent(JORDAN_AGENT))).some((item) => item.id === second), false);
  } finally {
    setDbForTests(null);
  }
});

test("assigning your own agent does not ask for approval", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    const moved = await moveHumanTask({ userId: JORDAN, workspaceId: WS, taskId: TASK, agentId: JORDAN_AGENT });
    assert.equal(moved.assignee_agent_id, JORDAN_AGENT);
    assert.equal(moved.use_approval_status ?? null, null);
    assert.equal(memory.rows("agent_use_approvals").length, 0);
    const visible = await listMyTasks(agent(JORDAN_AGENT));
    assert.equal(visible.some((item) => item.id === TASK), true);
  } finally {
    setDbForTests(null);
  }
});

test("a loop step approval lasts until the step is edited", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    const step = { kind: "agent" as const, title: "Write the note", instructions: "Three bullets.", agent_id: JORDAN_AGENT, expected_output: "brief" };
    const first = await saveLoopSteps({ userId: MEMBER, workspaceId: WS, loopId: LOOP, steps: [step] });
    assert.equal(first.steps[0]?.use_approval_status, "pending");
    const approvalId = String(first.steps[0]?.use_approval_id);
    const again = await saveLoopSteps({ userId: MEMBER, workspaceId: WS, loopId: LOOP, steps: [step] });
    assert.equal(again.steps[0]?.use_approval_id, approvalId);
    assert.equal(again.steps[0]?.use_approval_status, "pending");

    const started = await startLoop(LOOP, { userId: MEMBER });
    assert.equal(started.first_task_id, null);
    assert.equal(memory.rows("loop_runs")[0]?.waiting_on, "approval");
    assert.equal(memory.rows("tasks").some((row) => row.loop_run_id), false);

    await decideUseApproval({ userId: JORDAN, workspaceId: WS, approvalId, decision: "approved" });
    const kept = await saveLoopSteps({ userId: MEMBER, workspaceId: WS, loopId: LOOP, steps: [step] });
    assert.equal(kept.steps[0]?.use_approval_status, "approved");
    assert.equal(kept.steps[0]?.use_approval_id, approvalId);

    const edited = await saveLoopSteps({
      userId: MEMBER,
      workspaceId: WS,
      loopId: LOOP,
      steps: [{ ...step, instructions: "Four bullets, and name the source." }],
    });
    assert.equal(edited.steps[0]?.use_approval_status, "pending");
    assert.notEqual(edited.steps[0]?.use_approval_id, approvalId);
    assert.equal(memory.rows("agent_use_approvals").find((row) => row.id === approvalId)?.status, "revoked");
    assert.equal(memory.rows("agent_use_approvals").find((row) => row.id === approvalId)?.reapproval, false);
    assert.equal(memory.rows("agent_use_approvals").find((row) => row.id === edited.steps[0]?.use_approval_id)?.reapproval, true);
    assert.equal(memory.rows("agent_use_approvals").find((row) => row.id === edited.steps[0]?.use_approval_id)?.loop_step_id, edited.steps[0]?.id);

    const own = await saveLoopSteps({ userId: MEMBER, workspaceId: WS, loopId: LOOP, steps: [{ ...step, agent_id: MEMBER_AGENT }] });
    assert.equal(own.steps[0]?.use_approval_status ?? null, null);
  } finally {
    setDbForTests(null);
  }
});
