import assert from "node:assert/strict";
import { test } from "node:test";
import { REWORK_MARKER } from "../../shared/rework.js";
import { setDbForTests } from "../src/db.js";
import { listInbox, taskCoveredByApproval } from "../src/inbox-mail.js";
import { requestRework } from "../src/loops.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const JORDAN = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";

const FORMATS = ["brief", "pdf", "docx", "csv", "checklist", "contacts", "emails", "image_selects"] as const;

test("a finished step that already has an approval is not mailed again, for every response type", async () => {
  for (const format of FORMATS) {
    assert.equal(taskCoveredByApproval({ id: `task-${format}` }, [{ previous_task_id: `task-${format}` }]), true);
  }
  assert.equal(taskCoveredByApproval({ id: "task-brief" }, [{ previous_task_id: "other" }]), false);

  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: JORDAN, role: "owner" });
    memory.rows("agents").push({ id: "agent-1", workspace_id: WS, name: "Claude", owner_user_id: JORDAN, created_by: JORDAN, is_active: true });
    memory.rows("loops").push({ id: "loop-1", workspace_id: WS, name: "Weekly", slug: "weekly", is_active: true, archived_at: null });
    memory.rows("loop_runs").push({ id: "run-1", workspace_id: WS, loop_id: "loop-1", status: "running", current_stage: 1 });
    for (const format of FORMATS) {
      memory.rows("tasks").push({
        id: `done-${format}`,
        workspace_id: WS,
        title: `Done ${format}`,
        brief: "Finished.",
        status: "done",
        assignee_agent_id: "agent-1",
        completed_by_agent_id: "agent-1",
        loop_run_id: "run-1",
        stage_index: 0,
        expected_output: format,
        result_summary: "Ready.",
        updated_at: "2026-12-15T00:00:00.000Z",
      });
      memory.rows("tasks").push({
        id: `rework-${format}`,
        workspace_id: WS,
        title: `Rework ${format}`,
        brief: "Try again.",
        status: format === "emails" ? "claimed" : "queued",
        claimed_by: format === "emails" ? "agent-1" : null,
        assignee_agent_id: "agent-1",
        loop_run_id: "run-1",
        stage_index: 0,
        expected_output: format,
        last_release_reason: REWORK_MARKER,
        updated_at: "2026-12-15T01:00:00.000Z",
      });
      memory.rows("loop_approvals").push({
        id: `appr-${format}`,
        workspace_id: WS,
        loop_id: "loop-1",
        loop_run_id: "run-1",
        step_position: 1,
        previous_task_id: `done-${format}`,
        status: "open",
        summary: `Review the ${format}.`,
        agent_id: "agent-1",
        created_at: "2026-12-15T00:00:00.000Z",
      });
    }
    const inbox = await listInbox(JORDAN, WS, {});
    const keys = inbox.items.map((item) => item.item_key);
    for (const format of FORMATS) {
      assert.equal(keys.includes(`task:done-${format}`), false, format);
      assert.equal(keys.includes(`task:rework-${format}`), false, format);
      assert.equal(keys.includes(`approval:appr-${format}`), true, format);
    }
    const actionable = inbox.items.filter((item) => item.needs_action).map((item) => item.item_key).sort();
    assert.deepEqual(actionable, FORMATS.map((format) => `approval:appr-${format}`).sort());
  } finally {
    setDbForTests(null);
  }
});

test("requesting rework on image selects leaves the changes_requested approval and no agent ticket", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.rows("workspace_members").push(
      { workspace_id: WS, user_id: JORDAN, role: "owner" },
      { workspace_id: WS, user_id: SAM, role: "member" },
    );
    memory.rows("agents").push({ id: "agent-1", workspace_id: WS, name: "Claude", owner_user_id: JORDAN, created_by: JORDAN, is_active: true });
    memory.rows("loops").push({ id: "loop-1", workspace_id: WS, name: "Posts", slug: "posts", is_active: true, archived_at: null });
    memory.rows("loop_runs").push({ id: "run-1", workspace_id: WS, loop_id: "loop-1", status: "running", current_stage: 1 });
    memory.rows("loop_steps").push(
      { id: "step-0", workspace_id: WS, loop_id: "loop-1", position: 0, kind: "agent", title: "Images", instructions: "Pick posts.", agent_id: "agent-1", expected_output: "image_selects", completion_mode: "approval" },
      { id: "step-1", workspace_id: WS, loop_id: "loop-1", position: 1, kind: "approval", title: "Review", instructions: "", agent_id: null, completion_mode: "approval" },
    );
    memory.rows("loop_step_reviewers").push({ workspace_id: WS, loop_id: "loop-1", loop_step_id: "step-1", user_id: JORDAN });
    memory.rows("tasks").push({
      id: "task-done",
      workspace_id: WS,
      title: "Posts: Images",
      brief: "Pick posts.",
      status: "done",
      assignee_agent_id: "agent-1",
      completed_by_agent_id: "agent-1",
      loop_run_id: "run-1",
      stage_index: 0,
      expected_output: "image_selects",
      result_summary: "Seven images.",
      completed_at: "2026-12-15T00:00:00.000Z",
    });
    memory.rows("loop_approvals").push({
      id: "appr-1",
      workspace_id: WS,
      loop_id: "loop-1",
      loop_run_id: "run-1",
      step_position: 1,
      previous_task_id: "task-done",
      status: "open",
      summary: "Seven images.",
      agent_id: "agent-1",
      created_at: "2026-12-15T00:00:00.000Z",
    });
    const sent = await requestRework({ userId: JORDAN, workspaceId: WS, loopRunId: "run-1", stepPosition: 0, note: "Crop the first one." });
    assert.ok(sent.task_id);
    assert.equal(memory.rows("tasks").find((row) => row.id === sent.task_id)?.status, "queued");
    assert.equal(memory.rows("tasks").find((row) => row.id === sent.task_id)?.last_release_reason, REWORK_MARKER);
    assert.equal(memory.rows("loop_approvals").find((row) => row.id === "appr-1")?.status, "changes_requested");
    const inbox = await listInbox(JORDAN, WS, {});
    assert.equal(inbox.items.some((item) => item.item_key === `task:${sent.task_id}`), false);
    assert.equal(inbox.items.some((item) => item.item_key === "task:task-done"), false);
    const approval = inbox.items.find((item) => item.item_key === "approval:appr-1");
    assert.ok(approval);
    assert.equal(approval?.outcome, "changes_requested");
    assert.equal(approval?.needs_action, false);
    const claimed = memory.rows("tasks").find((row) => row.id === sent.task_id);
    if (claimed) {
      claimed.status = "claimed";
      claimed.claimed_by = "agent-1";
    }
    const whileClaimed = await listInbox(JORDAN, WS, {});
    assert.equal(whileClaimed.items.some((item) => item.item_key === `task:${sent.task_id}`), false);
    assert.equal(whileClaimed.items.some((item) => item.item_key === "approval:appr-1"), true);
  } finally {
    setDbForTests(null);
  }
});
