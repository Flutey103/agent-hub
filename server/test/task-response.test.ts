import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { OUTPUT_KINDS, OUTPUT_PICKER } from "../../shared/loop-output.js";
import { RESPONSE_TYPES } from "../../shared/response-types.js";
import { TASK_RETURN_KINDS, taskReturnExpectation, taskReturnKind } from "../../shared/task-return.js";
import { setDbForTests } from "../src/db.js";
import { putLoopChecklist, putTaskChecklist } from "../src/loops.js";
import { createHumanTask } from "../src/task-requests.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const AGENT_ID = "33333333-3333-4333-8333-333333333333";

test("tasks and loops share one list of response types", () => {
  assert.deepEqual(TASK_RETURN_KINDS, OUTPUT_KINDS);
  assert.deepEqual(RESPONSE_TYPES.map((type) => type.label), Object.values(OUTPUT_PICKER));
  assert.equal(taskReturnKind(undefined), "brief");
  assert.equal(taskReturnKind("checklist"), "checklist");
  assert.equal(taskReturnKind("nope"), "brief");
  assert.match(taskReturnExpectation("checklist"), /put_task_checklist/);
  assert.match(taskReturnExpectation("pdf"), /put_task_file/);
  assert.match(taskReturnExpectation("contacts"), /put_task_contacts/);
  assert.match(taskReturnExpectation("image_selects"), /put_task_image_selects/);
  assert.match(taskReturnExpectation("image_selects"), /sha256 checksum on every piece/);
  assert.match(taskReturnExpectation("image_selects"), /400 to 1,000 bytes/);
  assert.match(taskReturnExpectation("image_selects"), /don't ask for signed upload URLs/);
  const sql = readFileSync(new URL("../../supabase/migrations/20261209320000_task_response_types.sql", import.meta.url), "utf8");
  assert.match(sql, /'brief', 'pdf', 'docx', 'csv', 'checklist', 'contacts'/);
  assert.doesNotMatch(sql, /references auth\.users/i);
});

test("a standalone checklist is stored with put_task_checklist and refused by the loop tool", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
    memory.rows("agents").push({ id: AGENT_ID, workspace_id: WS, name: "Claude", is_active: true, created_by: USER, owner_user_id: USER });
    const created = await createHumanTask({ userId: USER, workspaceId: WS, title: "Pick the notes", brief: "Return a checklist.", agentId: AGENT_ID, returnFormat: "checklist" });
    assert.equal("expected_output" in created ? created.expected_output : null, "checklist");
    memory.rows("tasks")[0]!.status = "claimed";
    memory.rows("tasks")[0]!.claimed_by = AGENT_ID;
    const agent = { id: AGENT_ID, workspace_id: WS, created_by: USER } as Agent;
    await assert.rejects(() => putLoopChecklist(agent, { task_id: String(created.id), items: [{ id: "a", title: "One" }] }), /put_task_checklist/);
    const saved = await putTaskChecklist(agent, { task_id: String(created.id), items: [{ id: "a", title: "Publish the note", body: "Short post." }, { id: "b", title: "Hold the price" }] });
    assert.equal(saved.count, 2);
    assert.equal(memory.rows("loop_checklist_items").length, 2);
    assert.equal(memory.rows("loop_checklist_items")[0]?.loop_run_id ?? null, null);
  } finally {
    setDbForTests(null);
  }
});
