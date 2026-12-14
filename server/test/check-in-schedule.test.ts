import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { activationBlockers } from "../../shared/step-guide.js";
import { setDbForTests } from "../src/db.js";
import { saveLoopSteps, setLoopPaused } from "../src/loops.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const JORDAN = "11111111-1111-4111-8111-111111111111";
const LOOP = "33333333-3333-4333-8333-333333333333";
const CLAUDE = "44444444-4444-4444-8444-444444444444";

const ready = {
  title: true,
  instructions: true,
  agent: true,
  format: true,
  document: true,
  action: true,
  extras: true,
};

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

test("turning a loop on does not require a check-in schedule", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: JORDAN, role: "owner" });
  memory.rows("agents").push({ id: CLAUDE, workspace_id: WS, name: "Claude", is_active: true, created_by: JORDAN, owner_user_id: JORDAN, check_in_kind: null });
  memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Weekly", slug: "weekly", is_active: false, archived_at: null, schedule_kind: "manual" });
  await saveLoopSteps({
    userId: JORDAN,
    workspaceId: WS,
    loopId: LOOP,
    steps: [{ kind: "agent", title: "Draft", instructions: "Write the note.", agent_id: CLAUDE, expected_output: "brief", completion_mode: "read", stage_done: ready }],
  });
  const active = await setLoopPaused({ userId: JORDAN, workspaceId: WS, loopId: LOOP, paused: false });
  assert.equal(active.is_active, true);
  assert.equal(memory.rows("agents").find((row) => row.id === CLAUDE)?.check_in_kind ?? null, null);
  const blockers = activationBlockers([{ kind: "agent", title: "Draft", instructions: "Write the note.", agent_id: CLAUDE, expected_output: "brief", completion_mode: "read", stage_done: ready }]);
  assert.equal(blockers.join(" "), "");
  assert.equal(/check-in schedule/i.test(blockers.join(" ")), false);
});

test("the loop page, the assistant picker, and activation do not warn about a check-in schedule", () => {
  const pages = [
    "../../web/src/pages/WorkflowEditor.tsx",
    "../../web/src/pages/Workflows.tsx",
    "../../web/src/components/step-guide.tsx",
    "../../web/src/pages/CheckInSetup.tsx",
    "../../web/src/pages/Agents.tsx",
    "../../server/src/loops.ts",
  ].map(source).join("\n");
  assert.equal(pages.includes("has no check-in schedule"), false);
  assert.equal(pages.includes("set a check-in schedule"), false);
  assert.equal(pages.includes("No check-in schedule is saved"), false);
  assert.equal(pages.includes("Save cadence"), false);
  assert.equal(pages.includes("overdue for a check-in"), false);
  assert.match(source("../../web/src/pages/CheckInSetup.tsx"), /own app/);
  assert.match(source("../../web/src/pages/CheckInSetup.tsx"), /does not set it/);
  const stageDone = source("../../supabase/migrations/20261214162706_loop_step_stage_done.sql");
  const documentStage = source("../../supabase/migrations/20261214164643_loop_step_document_stage.sql");
  assert.match(stageDone, /loops_require_ready_steps/);
  assert.match(stageDone, /loop_step_is_ready/);
  assert.equal(stageDone.includes("check_in"), false);
  assert.match(documentStage, /loop_step_is_ready/);
  assert.equal(documentStage.includes("check_in"), false);
});
