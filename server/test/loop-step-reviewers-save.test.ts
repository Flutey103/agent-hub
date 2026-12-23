import assert from "node:assert/strict";
import { test } from "node:test";
import { app } from "../src/app.js";
import { setDbForTests } from "../src/db.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const JORDAN = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
const LOOP = "33333333-3333-4333-8333-333333333333";
const AGENT = "44444444-4444-4444-8444-444444444444";

test("saving loop steps keeps the named reviewers and the editor can load them again", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.setUser({ id: JORDAN, email: "jordan@example.com", email_confirmed_at: "2026-12-01T00:00:00.000Z" });
    memory.rows("workspace_members").push(
      { workspace_id: WS, user_id: JORDAN, role: "owner" },
      { workspace_id: WS, user_id: SAM, role: "member" },
    );
    memory.rows("agents").push({ id: AGENT, workspace_id: WS, name: "Claude", is_active: true, created_by: JORDAN, owner_user_id: JORDAN });
    memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Weekly", slug: "weekly", is_active: false, archived_at: null, schedule_kind: "manual" });

    const saved = await app.request(`http://localhost/api/workspaces/${WS}/loops/${LOOP}/steps`, {
      method: "POST",
      headers: { authorization: "Bearer session", "content-type": "application/json" },
      body: JSON.stringify({
        steps: [{
          kind: "agent",
          title: "Draft",
          instructions: "Write the note.",
          agent_id: AGENT,
          expected_output: "brief",
          completion_mode: "approval",
          reviewer_ids: [JORDAN, SAM],
          stage_done: { title: true, instructions: true, agent: true, format: true, document: true, action: true, review: true, extras: true },
        }],
      }),
    });
    assert.equal(saved.status, 200);
    const savedBody = await saved.json() as { steps: { reviewer_ids?: string[] }[] };
    assert.deepEqual([...(savedBody.steps[0]?.reviewer_ids ?? [])].sort(), [JORDAN, SAM].sort());
    assert.equal(memory.rows("loop_step_reviewers").length, 2);

    const loaded = await app.request(`http://localhost/api/workspaces/${WS}/loops/${LOOP}`, {
      headers: { authorization: "Bearer session" },
    });
    assert.equal(loaded.status, 200);
    const detail = await loaded.json() as { steps: { reviewer_ids?: string[]; completion_mode?: string }[] };
    assert.equal(detail.steps[0]?.completion_mode, "approval");
    assert.deepEqual([...(detail.steps[0]?.reviewer_ids ?? [])].sort(), [JORDAN, SAM].sort());
  } finally {
    setDbForTests(null);
  }
});
