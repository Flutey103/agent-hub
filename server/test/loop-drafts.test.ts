import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { saveFailureMessage, stepForSave } from "../../shared/loop-editor.js";
import { setDbForTests, HubError } from "../src/db.js";
import { saveLoopSteps, setLoopPaused } from "../src/loops.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const JORDAN = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
const LOOP = "33333333-3333-4333-8333-333333333333";
const MINE = "44444444-4444-4444-8444-444444444444";
const THEIRS = "55555555-5555-4555-8555-555555555555";

const finished = {
  title: true,
  instructions: true,
  agent: true,
  format: true,
  action: true,
  document: true,
  extras: true,
};

test("a step with only a title is saved, and the loop stays off until every stage is marked", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: JORDAN, role: "owner" }, { workspace_id: WS, user_id: SAM, role: "member" });
  memory.rows("agents").push(
    { id: MINE, workspace_id: WS, name: "Claude", is_active: true, created_by: JORDAN, owner_user_id: JORDAN },
    { id: THEIRS, workspace_id: WS, name: "Researcher", is_active: true, created_by: SAM, owner_user_id: SAM },
  );
  memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Test", slug: "test", is_active: false, archived_at: null, schedule_kind: "manual" });
  const draft = await saveLoopSteps({
    userId: JORDAN,
    workspaceId: WS,
    loopId: LOOP,
    steps: [{ kind: "agent", title: "Draft title", instructions: "", agent_id: null, stage_done: { title: true } }],
  });
  assert.equal(draft.steps[0]?.title, "Draft title");
  assert.equal(draft.steps[0]?.agent_id, null);
  assert.equal((draft.steps[0]?.stage_done as { title?: boolean }).title, true);
  assert.equal((draft.steps[0]?.stage_done as { instructions?: boolean }).instructions, undefined);
  const editor = readFileSync(new URL("../../web/src/pages/WorkflowEditor.tsx", import.meta.url), "utf8");
  assert.equal(editor.includes("Save schedule"), false);
  assert.equal(editor.includes("Save steps"), false);
  assert.match(editor, /Saving…/);
  assert.match(editor, /: "Save"/);
  assert.match(editor, /fixed inset-x-0/);
  assert.match(editor, /bottom-\[calc\(3\.5rem\+env\(safe-area-inset-bottom\)\)\]/);
  assert.match(editor, /md:bottom-0/);
  assert.equal(saveFailureMessage([], "steps", "Each step needs a title of 1-200 characters"), "Each step needs a title of 1-200 characters");
  assert.match(saveFailureMessage(["name", "schedule"], "steps", "Not found"), /Couldn't save the steps\. name, schedule were saved\. Not found/);
  const titleOnly = stepForSave({ kind: "agent", title: "Draft title", instructions: "", agent_id: "", expected_output: "brief", stage_done: { title: true } });
  assert.equal(titleOnly.agent_id, null);
  assert.equal((titleOnly.stage_done as { format?: boolean }).format, undefined);
  assert.equal((titleOnly.stage_done as { action?: boolean }).action, undefined);
  const started = stepForSave({
    kind: "agent",
    title: "Research",
    instructions: "Collect the notes.",
    agent_id: MINE,
    expected_output: "brief",
    completion_mode: "read",
    stage_done: { title: true, instructions: true, agent: true },
  });
  assert.equal(started.agent_id, MINE);
  assert.equal((started.stage_done as { format?: boolean }).format, undefined);
  assert.equal((started.stage_done as { action?: boolean }).action, undefined);
  const kept = await saveLoopSteps({
    userId: JORDAN,
    workspaceId: WS,
    loopId: LOOP,
    steps: [started],
  });
  assert.equal(kept.steps[0]?.title, "Research");
  assert.equal(kept.steps[0]?.instructions, "Collect the notes.");
  assert.equal(kept.steps[0]?.agent_id, MINE);
  assert.equal((kept.steps[0]?.stage_done as { format?: boolean }).format, undefined);
  assert.equal((kept.steps[0]?.stage_done as { action?: boolean }).action, undefined);
  assert.equal((kept.steps[0]?.stage_done as { agent?: boolean }).agent, true);
  await assert.rejects(
    () => setLoopPaused({ userId: JORDAN, workspaceId: WS, loopId: LOOP, paused: false }),
    (error: unknown) => error instanceof HubError && error.status === 400 && /still needs/.test((error as Error).message),
  );
  assert.equal(memory.rows("loops").find((row) => row.id === LOOP)?.is_active, false);

  await saveLoopSteps({
    userId: JORDAN,
    workspaceId: WS,
    loopId: LOOP,
    steps: [{ kind: "agent", title: "Draft title", instructions: "Write the note.", agent_id: THEIRS, expected_output: "brief", stage_done: finished }],
  });
  await assert.rejects(
    () => setLoopPaused({ userId: JORDAN, workspaceId: WS, loopId: LOOP, paused: false }),
    (error: unknown) => error instanceof HubError && error.status === 400 && /sign-off/.test((error as Error).message),
  );
  assert.equal(memory.rows("loop_steps")[0]?.use_approval_status, "pending");

  memory.rows("loop_steps")[0].use_approval_status = "approved";
  const active = await setLoopPaused({ userId: JORDAN, workspaceId: WS, loopId: LOOP, paused: false });
  assert.equal(active.is_active, true);
  memory.rows("loop_steps")[0].stage_done = { title: true };
  memory.rows("loop_steps")[0].instructions = "";
  const paused = await setLoopPaused({ userId: JORDAN, workspaceId: WS, loopId: LOOP, paused: true });
  assert.equal(paused.is_active, false);
  const migration = readFileSync(new URL("../../supabase/migrations/20261214162706_loop_step_stage_done.sql", import.meta.url), "utf8");
  assert.match(migration, /stage_done/);
  assert.equal(/update\s+public\.loops[\s\S]*is_active/i.test(migration), false);
  assert.match(migration, /loops_require_ready_steps/);
  assert.match(migration, /workspace_members_approve_agents/);
});
