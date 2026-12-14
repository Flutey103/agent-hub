import assert from "node:assert/strict";
import { test } from "node:test";
import { OUTPUT_BLURB, OUTPUT_KINDS, OUTPUT_PICKER, dedupeBrief, invalidLoopStepIndexes, parseCsv, picksFromBrief } from "../../shared/loop-output.js";
import { HubError, setDbForTests } from "../src/db.js";
import * as hub from "../src/hub.js";
import { assertFileSignature } from "../src/loop-files.js";
import { approveLoopApproval, putLoopChecklist, saveLoopSteps } from "../src/loops.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "33333333-3333-4333-8333-333333333333";
const LOOP = "99999999-9999-4999-8999-999999999999";

test("return type menu labels stay on one line", () => {
  assert.deepEqual(OUTPUT_PICKER, {
    brief: "Brief",
    pdf: "PDF report",
    docx: "Word document",
    csv: "CSV",
    checklist: "Checklist",
    contacts: "Contacts",
    emails: "Email drafts",
    image_selects: "Image Selects",
  });
  for (const kind of OUTPUT_KINDS) {
    assert.equal(OUTPUT_PICKER[kind].includes("—"), false);
    assert.ok(!OUTPUT_PICKER[kind].includes(OUTPUT_BLURB[kind]));
  }
});

test("a step can be saved with a title before an assistant is chosen", () => {
  assert.deepEqual(invalidLoopStepIndexes([
    { kind: "agent", title: "Research", agent_id: "claude" },
    { kind: "agent", title: "  ", agent_id: "claude" },
    { kind: "approval", title: "Review", agent_id: "" },
    { kind: "agent", title: "Write", agent_id: "" },
  ]), [1]);
});

test("a csv header must match the columns, and a pdf must start with %PDF", () => {
  assert.deepEqual(parseCsv("Source,Note\nClinic,Shipped\n"), [["Source", "Note"], ["Clinic", "Shipped"]]);
  assert.throws(() => assertFileSignature("text/csv", new TextEncoder().encode("A,B\n1,2\n"), ["Source", "Note"]), /CSV header/);
  assert.doesNotThrow(() => assertFileSignature("text/csv", new TextEncoder().encode("Source,Note\n1,2\n"), ["Source", "Note"]));
  assert.throws(() => assertFileSignature("application/pdf", new TextEncoder().encode("not a pdf")), /not a PDF/);
  assert.doesNotThrow(() => assertFileSignature("application/pdf", new TextEncoder().encode("%PDF-1.4")));
});

test("a checklist is reviewed on the step, and zero picks are sent back", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
    memory.rows("agents").push({ id: AGENT, workspace_id: WS, is_active: true, created_by: USER });
    memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Weekly", slug: "weekly" });
    const alone = await saveLoopSteps({
      userId: USER,
      workspaceId: WS,
      loopId: LOOP,
      steps: [{ kind: "agent", title: "Pick", agent_id: AGENT, expected_output: "checklist" }],
    });
    assert.equal(alone.steps[0]?.completion_mode, "approval");
    memory.rows("loop_steps").push({ id: "existing-review", workspace_id: WS, loop_id: LOOP, position: 9, kind: "approval", title: "Review" });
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
    const checklist = memory.rows("tasks").find((row) => row.id === taskId);
    if (checklist) {
      checklist.result_summary = "Ten posts were drafted for review.";
      checklist.output_spec = { min_items: 1, max_items: 5, pick: "multi", allow_edits: true };
    }
    const approval = memory.rows("loop_approvals").find((row) => row.id === "appr-1");
    if (approval) approval.summary = "Ten posts were drafted for review.";
    await approveLoopApproval({
      userId: USER,
      workspaceId: WS,
      approvalId: "appr-1",
      picks: [{ id: "a", selected: true, edited_title: "Publish the revised note", edited_body: "Edited body", note: "Lead with the date" }, { id: "b", selected: false }],
    });
    const items = memory.rows("loop_checklist_items");
    assert.equal(items.find((row) => row.agent_item_id === "a")?.selected, true);
    assert.equal(items.find((row) => row.agent_item_id === "b")?.selected, false);
    const next = memory.rows("tasks").find((row) => row.id !== taskId && row.loop_run_id === "run-1");
    const brief = String(next?.brief ?? "");
    assert.match(brief, /Publish the revised note/);
    assert.match(brief, /Edited body/);
    assert.match(brief, /Lead with the date/);
    assert.match(brief, /These picked items are the input/);
    assert.doesNotMatch(brief, /Skip the recap/);
    assert.equal(brief.split("Ten posts were drafted for review.").length - 1, 1);
    assert.doesNotMatch(brief, /Approval 2/);
    const repeated = "--- Earlier steps ---\nDraft\nTen posts were drafted for review.\n\nApproval 2\nTen posts were drafted for review.";
    assert.doesNotMatch(dedupeBrief(repeated), /Approval 2/);
    assert.match(dedupeBrief(repeated), /Draft/);
    assert.equal(picksFromBrief(brief)[0]?.title, "Publish the revised note");
    assert.equal(picksFromBrief(brief)[0]?.body, "Edited body");
    assert.doesNotMatch(dedupeBrief(`${brief}`), /Approval 2/);
    const listed = await hub.listMyTasks(agent);
    const preview = listed.find((row) => row.id === next?.id) as { brief_preview?: string; previous_output?: { items?: { title: string }[] } } | undefined;
    assert.match(String(preview?.brief_preview ?? ""), /Publish the revised note/);
    assert.equal(preview?.previous_output?.items?.[0]?.title, "Publish the revised note");
    const claim = await hub.claimTask(agent, { task_id: String(next?.id) });
    const payload = claim.task as unknown as {
      brief: string
      instructions: string
      previous_output: { kind: string; items: { title: string; body: string; note: string | null; edited_title: string | null; edited_body: string | null }[] }
    };
    assert.equal(payload.previous_output.kind, "checklist");
    assert.equal(payload.previous_output.items.length, 1);
    assert.equal(payload.previous_output.items[0].title, "Publish the revised note");
    assert.equal(payload.previous_output.items[0].body, "Edited body");
    assert.equal(payload.previous_output.items[0].note, "Lead with the date");
    assert.equal(payload.previous_output.items[0].edited_title, "Publish the revised note");
    assert.equal(payload.previous_output.items[0].edited_body, "Edited body");
    assert.match(payload.brief, /Publish the revised note/);
    assert.doesNotMatch(payload.brief, /Skip the recap/);
    assert.match(payload.instructions, /These picked items are the input/);
    assert.match(payload.instructions, /Publish the revised note/);
    assert.match(claim.instructions, /previous_output/);
  } finally {
    setDbForTests(null);
  }
});
