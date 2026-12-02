import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCsv } from "../../shared/loop-output.js";
import { HubError, setDbForTests } from "../src/db.js";
import { assertFileSignature } from "../src/loop-files.js";
import { approveLoopApproval, putLoopChecklist, saveLoopSteps } from "../src/loops.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "33333333-3333-4333-8333-333333333333";
const LOOP = "99999999-9999-4999-8999-999999999999";

test("a csv header must match the columns, and a pdf must start with %PDF", () => {
  assert.deepEqual(parseCsv("Source,Note\nClinic,Shipped\n"), [["Source", "Note"], ["Clinic", "Shipped"]]);
  assert.throws(() => assertFileSignature("text/csv", new TextEncoder().encode("A,B\n1,2\n"), ["Source", "Note"]), /CSV header/);
  assert.doesNotThrow(() => assertFileSignature("text/csv", new TextEncoder().encode("Source,Note\n1,2\n"), ["Source", "Note"]));
  assert.throws(() => assertFileSignature("application/pdf", new TextEncoder().encode("not a pdf")), /not a PDF/);
  assert.doesNotThrow(() => assertFileSignature("application/pdf", new TextEncoder().encode("%PDF-1.4")));
});

test("a checklist step must be followed by an approval, and zero picks are sent back", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
    memory.rows("agents").push({ id: AGENT, workspace_id: WS, is_active: true, created_by: USER });
    memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Weekly", slug: "weekly" });
    await assert.rejects(
      () => saveLoopSteps({
        userId: USER,
        workspaceId: WS,
        loopId: LOOP,
        steps: [{ kind: "agent", title: "Pick", agent_id: AGENT, expected_output: "checklist" }],
      }),
      (error: unknown) => error instanceof HubError && /approval/.test(error.message),
    );
    await saveLoopSteps({
      userId: USER,
      workspaceId: WS,
      loopId: LOOP,
      steps: [
        { kind: "agent", title: "Pick", agent_id: AGENT, expected_output: "checklist", output_spec: { min_items: 1, max_items: 5, pick: "multi" } },
        { kind: "approval", title: "Review" },
        { kind: "agent", title: "Write it up", agent_id: AGENT, expected_output: "brief" },
      ],
    });
    const step = memory.rows("loop_steps").find((row) => row.kind === "agent");
    assert.equal(step?.expected_output, "checklist");

    const taskId = "88888888-8888-4888-8888-888888888888";
    memory.rows("tasks").push({
      id: taskId,
      workspace_id: WS,
      title: "Pick",
      brief: "Expected output: a checklist.",
      status: "claimed",
      claimed_by: AGENT,
      is_human: false,
      loop_run_id: "run-1",
      stage_index: 0,
      expected_output: "checklist",
      output_spec: { min_items: 1, max_items: 5, pick: "multi" },
    });
    memory.rows("loop_runs").push({ id: "run-1", workspace_id: WS, loop_id: LOOP, status: "running" });
    memory.rows("loop_approvals").push({
      id: "appr-1",
      workspace_id: WS,
      loop_id: LOOP,
      loop_run_id: "run-1",
      step_position: 1,
      previous_task_id: taskId,
      status: "open",
      summary: "Pick one",
    });
    const agent = { id: AGENT, workspace_id: WS, created_by: USER } as Agent;
    const saved = await putLoopChecklist(agent, {
      task_id: taskId,
      items: [
        { id: "a", title: "Publish the note", body: "Short" },
        { id: "b", title: "Skip the recap", body: "Nothing new" },
      ],
    });
    assert.equal(saved.count, 2);
    await assert.rejects(
      () => approveLoopApproval({ userId: USER, workspaceId: WS, approvalId: "appr-1", picks: [] }),
      (error: unknown) => error instanceof HubError && error.status === 409,
    );
    await approveLoopApproval({
      userId: USER,
      workspaceId: WS,
      approvalId: "appr-1",
      picks: [{ id: "a", selected: true }, { id: "b", selected: false }],
    });
    const items = memory.rows("loop_checklist_items");
    assert.equal(items.find((row) => row.agent_item_id === "a")?.selected, true);
    assert.equal(items.find((row) => row.agent_item_id === "b")?.selected, false);
    const next = memory.rows("tasks").find((row) => row.id !== taskId && row.loop_run_id === "run-1");
    assert.match(String(next?.brief ?? ""), /Publish the note/);
    assert.doesNotMatch(String(next?.brief ?? ""), /Skip the recap/);
  } finally {
    setDbForTests(null);
  }
});
