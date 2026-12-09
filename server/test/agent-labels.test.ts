import assert from "node:assert/strict";
import { test } from "node:test";
import { agentPickerLabel, sortAgentsForPicker } from "../../shared/agent-label.js";
import { approvalAskLine, type ApprovalView } from "../../shared/approval-display.js";
import { setDbForTests } from "../src/db.js";
import { listAgentDirectory } from "../src/agent-ownership.js";
import { reviseLoopStepInstructions } from "../src/loops.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const JORDAN = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
const JORDAN_AGENT = "33333333-3333-4333-8333-333333333333";
const SAM_AGENT = "44444444-4444-4444-8444-444444444444";
const LOOP = "66666666-6666-4666-8666-666666666666";

test("another member's assistant is labelled with their name, and your own come first", () => {
  assert.equal(agentPickerLabel({ name: "Claude", ownerUserId: SAM, ownerName: "Sam Rivera", viewerId: JORDAN }), "Sam Rivera's Claude");
  assert.equal(agentPickerLabel({ name: "Claude", ownerUserId: JORDAN, ownerName: "Jordan Lee", viewerId: JORDAN }), "Claude");
  assert.equal(agentPickerLabel({ name: "Claude", ownerUserId: SAM, ownerName: null, viewerId: JORDAN }), "Member's Claude");
  const ordered = sortAgentsForPicker(
    [
      { name: "Zebra", owner_user_id: SAM },
      { name: "Claude", owner_user_id: JORDAN },
    ],
    JORDAN,
  );
  assert.deepEqual(ordered.map((agent) => agent.name), ["Claude", "Zebra"]);
});

test("an approval says who is asking to use whose agent", () => {
  const base = {
    requester: { id: SAM, name: "Sam Rivera", email: "sam@example.com", avatar_url: null },
    owner: { id: JORDAN, name: "Jordan Lee", email: "jordan@example.com", avatar_url: null },
    agent: { id: JORDAN_AGENT, name: "Claude", avatar_url: null, icon_key: "claude" },
  } as Pick<ApprovalView, "requester" | "owner" | "agent">;
  assert.equal(
    approvalAskLine({ ...base, mine: true, kind: "task", loop: null }),
    "Sam Rivera is requesting to use your agent Claude",
  );
  assert.equal(
    approvalAskLine({ ...base, mine: false, kind: "task", loop: null }),
    "Waiting for Jordan Lee to approve use of their agent Claude",
  );
  assert.equal(
    approvalAskLine({
      ...base,
      mine: true,
      kind: "loop_step",
      loop: { id: LOOP, name: "Weekly briefing", step_number: 2, step_title: "Draft", instructions: "Write it." },
    }),
    "Sam Rivera is requesting to use your agent Claude in loop step 2 Draft of Weekly briefing",
  );
});

test("editing another member's loop step asks for approval again", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.setDirectoryUser({ id: SAM, email: "sam@example.com", user_metadata: { full_name: "Sam Rivera" } });
    memory.rows("workspace_members").push(
      { workspace_id: WS, user_id: JORDAN, role: "owner" },
      { workspace_id: WS, user_id: SAM, role: "member" },
    );
    memory.rows("agents").push(
      { id: JORDAN_AGENT, workspace_id: WS, name: "Claude", is_active: true, created_by: JORDAN, owner_user_id: JORDAN },
      { id: SAM_AGENT, workspace_id: WS, name: "Researcher", is_active: true, created_by: SAM, owner_user_id: SAM },
    );
    memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Weekly", slug: "weekly", is_active: true, archived_at: null });
    memory.rows("loop_runs").push({ id: "run-1", workspace_id: WS, loop_id: LOOP, status: "running" });
    memory.rows("loop_steps").push({
      id: "step-1",
      workspace_id: WS,
      loop_id: LOOP,
      position: 0,
      kind: "agent",
      title: "Draft",
      instructions: "Three bullets.",
      agent_id: JORDAN_AGENT,
      expected_output: "brief",
      output_spec: {},
      use_approval_status: "approved",
      use_approval_id: "old-approval",
      approval_fingerprint: "old",
    });
    memory.rows("agent_use_approvals").push({
      id: "old-approval",
      workspace_id: WS,
      agent_id: JORDAN_AGENT,
      owner_user_id: JORDAN,
      requester_user_id: SAM,
      kind: "loop_step",
      loop_id: LOOP,
      step_fingerprint: JSON.stringify({ kind: "brief", agent_id: JORDAN_AGENT, title: "Draft", instructions: "Three bullets.", expected_output: "brief", output_spec: {} }),
      title: "Draft",
      instructions: "Three bullets.",
      status: "approved",
      created_at: new Date().toISOString(),
    });
    const revised = await reviseLoopStepInstructions({
      userId: SAM,
      workspaceId: WS,
      loopId: LOOP,
      position: 0,
      instructions: "Four bullets, and name the source.",
      loopRunId: "run-1",
    });
    assert.equal(revised.changed, true);
    assert.equal(revised.needs_approval, true);
    assert.equal(memory.rows("loop_steps")[0]?.instructions, "Four bullets, and name the source.");
    assert.equal(memory.rows("loop_steps")[0]?.use_approval_status, "pending");
    assert.notEqual(memory.rows("loop_steps")[0]?.use_approval_id, "old-approval");
    assert.equal(memory.rows("agent_use_approvals").find((row) => row.id === "old-approval")?.status, "revoked");
    assert.equal(memory.rows("agent_use_approvals").some((row) => row.status === "pending" && row.reapproval === true), true);
    assert.match(String(memory.rows("loop_reworks")[0]?.note), /future runs/);

    const own = await reviseLoopStepInstructions({
      userId: SAM,
      workspaceId: WS,
      loopId: LOOP,
      position: 0,
      instructions: "Four bullets, and name the source.",
    });
    assert.equal(own.changed, false);

    memory.rows("loop_steps")[0]!.agent_id = SAM_AGENT;
    memory.rows("loop_steps")[0]!.instructions = "Keep it.";
    const self = await reviseLoopStepInstructions({
      userId: SAM,
      workspaceId: WS,
      loopId: LOOP,
      position: 0,
      instructions: "Write it in my voice.",
    });
    assert.equal(self.needs_approval, false);

    const directory = await listAgentDirectory(JORDAN, WS);
    assert.equal(directory.agents.find((agent) => agent.id === SAM_AGENT)?.owner_name, "Sam Rivera");
  } finally {
    setDbForTests(null);
  }
});
