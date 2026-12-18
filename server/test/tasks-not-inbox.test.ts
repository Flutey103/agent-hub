import assert from "node:assert/strict";
import { test } from "node:test";
import { setDbForTests } from "../src/db.js";
import { claimTask, listMyTasks } from "../src/hub.js";
import { listInbox } from "../src/inbox-mail.js";
import { approveImageSelects } from "../src/loop-image-selects.js";
import { setLoopStorageForTests } from "../src/loop-files.js";
import { advanceLoop, completeHumanTask, requestRework } from "../src/loops.js";
import type { Agent, Task } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const JORDAN = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
const AGENT = "33333333-3333-4333-8333-333333333333";
const SAM_AGENT = "44444444-4444-4444-8444-444444444444";
const LOOP = "66666666-6666-4666-8666-666666666666";
const RUN = "77777777-7777-4777-8777-777777777777";
const TASK = "88888888-8888-4888-8888-888888888888";

const FORMATS = ["brief", "pdf", "docx", "csv", "checklist", "contacts", "emails", "image_selects"] as const;

function seed(memory: MemoryDb) {
  memory.rows("workspace_members").push(
    { workspace_id: WS, user_id: JORDAN, role: "owner" },
    { workspace_id: WS, user_id: SAM, role: "member" },
  );
  memory.rows("agents").push(
    { id: AGENT, workspace_id: WS, name: "Claude", slug: "claude", is_active: true, created_by: JORDAN, owner_user_id: JORDAN, capabilities: ["editing"] },
    { id: SAM_AGENT, workspace_id: WS, name: "Researcher", slug: "researcher", is_active: true, created_by: SAM, owner_user_id: SAM, capabilities: ["editing"] },
  );
  memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Weekly", slug: "weekly", is_active: true, archived_at: null, schedule_kind: "manual" });
  memory.rows("loop_runs").push({ id: RUN, workspace_id: WS, loop_id: LOOP, status: "running", current_stage: 0 });
}

function finished(format: string, agentId = AGENT): Task {
  return {
    id: TASK,
    workspace_id: WS,
    title: `Weekly: ${format}`,
    brief: "Do the step.",
    acceptance_criteria: null,
    status: "done",
    priority: 3,
    assignee_capability: null,
    assignee_agent_id: agentId,
    is_human: false,
    claimed_by: agentId,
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
    result_summary: `Ready ${format}.`,
    system_kind: null,
    created_by_agent: null,
    created_by: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    completed_at: new Date().toISOString(),
    expected_output: format,
  };
}

const claude = { id: AGENT, workspace_id: WS, created_by: JORDAN, owner_user_id: JORDAN, capabilities: ["editing"] } as Agent;

test("approval steps become a human task and add nothing to the inbox", async () => {
  for (const format of FORMATS) {
    const memory = new MemoryDb();
    setDbForTests(memory.client() as never);
    setLoopStorageForTests({ put: async () => {}, sign: async (path) => `https://files.example/${path}`, get: async () => null, remove: async () => {} });
    try {
      seed(memory);
      memory.rows("loop_steps").push(
        { id: "step-0", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: format, instructions: "Produce it.", agent_id: AGENT, expected_output: format, completion_mode: "approval" },
        { id: "step-1", workspace_id: WS, loop_id: LOOP, position: 1, kind: "agent", title: "Next", instructions: "Use it.", agent_id: AGENT, expected_output: "brief", completion_mode: "read" },
      );
      memory.rows("loop_step_reviewers").push({ workspace_id: WS, loop_id: LOOP, loop_step_id: "step-0", user_id: JORDAN });
      const done = finished(format);
      memory.rows("tasks").push({ ...done });
      if (format === "image_selects") {
        memory.rows("loop_image_selects").push({ id: "img-1", workspace_id: WS, loop_run_id: RUN, task_id: TASK, text: "Hero", image_ready: true, status: "pending", selected: false, round: 1 });
      }
      await advanceLoop(done);
      const review = memory.rows("tasks").find((row) => row.is_human === true && row.review_mode === "approval" && row.status === "awaiting_human");
      assert.ok(review, format);
      assert.equal(review?.parent_task_id, TASK, format);
      assert.equal(review?.expected_output, format, format);
      assert.equal(memory.rows("loop_runs").find((row) => row.id === RUN)?.status, "running", format);
      const before = await listInbox(JORDAN, WS, {});
      assert.equal(before.items.length, 0, format);
      assert.equal(before.items.some((item) => item.needs_action), false, format);
      const opened = memory.rows("tasks").find((row) => row.id === review?.id);
      assert.equal(opened?.status, "awaiting_human", format);
      assert.equal(memory.rows("loop_runs").find((row) => row.id === RUN)?.status, "running", format);
      if (format === "image_selects") await approveImageSelects({ userId: JORDAN, workspaceId: WS, taskId: TASK, selectedIds: ["img-1"] });
      if (format === "contacts") {
        memory.rows("loop_contacts").push({ id: "c1", workspace_id: WS, task_id: TASK, name: "Ada", email: "ada@example.com", decision: "accepted", sources: [] });
      }
      if (format === "emails") {
        memory.rows("loop_emails").push({ id: "e1", workspace_id: WS, task_id: TASK, to_name: "Ada", to_email: "ada@example.com", subject: "Hello", body: "Hi", decision: "accepted", cc: [] });
      }
      await completeHumanTask(String(review?.id), "Approved", { id: JORDAN });
      assert.equal(memory.rows("tasks").find((row) => row.id === review?.id)?.status, "done", format);
      const next = memory.rows("tasks").find((row) => row.stage_index === 1 && row.status === "queued" && row.is_human !== true);
      assert.ok(next, format);
      if (format === "image_selects") {
        const listed = await listMyTasks(claude);
        const step = listed.find((item) => item.id === next?.id) as { approved_image_selects?: { id: string }[] } | undefined;
        assert.ok(step?.approved_image_selects?.some((item) => item.id === "img-1"));
      }
      const mine = await listMyTasks(claude);
      assert.equal(mine.some((item) => item.id === review?.id), false, format);
      await assert.rejects(() => claimTask(claude, { task_id: String(review?.id) }), /not available/i);
    } finally {
      setLoopStorageForTests(null);
      setDbForTests(null);
    }
  }
});

test("rework closes the human task and does not mail the agent ticket", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("loop_steps").push({ id: "step-0", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Draft", instructions: "Write it.", agent_id: AGENT, expected_output: "brief", completion_mode: "approval" });
    memory.rows("loop_step_reviewers").push({ workspace_id: WS, loop_id: LOOP, loop_step_id: "step-0", user_id: JORDAN });
    const done = finished("brief");
    memory.rows("tasks").push({ ...done });
    await advanceLoop(done);
    const review = memory.rows("tasks").find((row) => row.is_human === true && row.status === "awaiting_human");
    assert.ok(review);
    await requestRework({ userId: JORDAN, workspaceId: WS, loopRunId: RUN, stepPosition: 0, note: "Tighten the opening." });
    assert.notEqual(memory.rows("tasks").find((row) => row.id === review?.id)?.status, "awaiting_human");
    const ticket = memory.rows("tasks").find((row) => row.status === "queued" && row.last_release_reason === "rework");
    assert.ok(ticket);
    assert.equal(ticket?.is_human, false);
    const inbox = await listInbox(JORDAN, WS, {});
    assert.equal(inbox.items.some((item) => item.item_key === `task:${ticket?.id}` || item.item_key === `task:${review?.id}`), false);
    assert.equal(inbox.items.some((item) => item.needs_action), false);
    const openHuman = memory.rows("tasks").filter((row) => row.is_human === true && row.status === "awaiting_human" && row.review_mode === "approval");
    assert.equal(openHuman.length, 0);
    const listed = await listMyTasks(claude);
    assert.equal(listed.some((item) => item.id === review?.id), false);
    assert.equal(listed.some((item) => item.id === ticket?.id), true);
  } finally {
    setDbForTests(null);
  }
});

test("a finished loop leaves one read-only inbox result for the owner and the other participant", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("loop_steps").push(
      { id: "step-0", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Draft", instructions: "Write it.", agent_id: AGENT, expected_output: "brief", completion_mode: "read" },
      { id: "step-1", workspace_id: WS, loop_id: LOOP, position: 1, kind: "agent", title: "Check", instructions: "Check it.", agent_id: SAM_AGENT, expected_output: "brief", completion_mode: "read" },
    );
    const done = finished("brief");
    memory.rows("tasks").push({ ...done });
    await advanceLoop(done);
    const second = memory.rows("tasks").find((row) => row.stage_index === 1 && row.status === "queued");
    assert.ok(second);
    second.status = "done";
    second.result_summary = "Checked.";
    second.completed_at = new Date().toISOString();
    await advanceLoop(second as unknown as Task);
    assert.equal(memory.rows("loop_runs").find((row) => row.id === RUN)?.status, "done");
    const owner = await listInbox(JORDAN, WS, {});
    const participant = await listInbox(SAM, WS, {});
    assert.equal(owner.items.filter((item) => item.needs_action).length, 0);
    assert.equal(owner.items.length, 1);
    assert.equal(owner.items[0]?.item_type, "loop_result");
    assert.equal(owner.items[0]?.needs_action, false);
    assert.equal(participant.items.length, 1);
    assert.equal(participant.items[0]?.needs_action, false);
    assert.equal(participant.items[0]?.item_key, owner.items[0]?.item_key);
  } finally {
    setDbForTests(null);
  }
});
