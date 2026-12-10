import assert from "node:assert/strict";
import { test } from "node:test";
import { inboxActionCount } from "../../shared/inbox-mail.js";
import { ownsLoop, seesKnowledge, seesLoopApproval, seesTask, type InboxAudience } from "../../shared/inbox-audience.js";

const ME = "11111111-1111-4111-8111-111111111111";
const THEM = "22222222-2222-4222-8222-222222222222";

function audience(role = "member"): InboxAudience {
  return {
    userId: ME,
    role,
    owners: new Map([["mine", ME], ["theirs", THEM]]),
    loopOwners: new Map([["loop-mine", new Set([ME])], ["loop-theirs", new Set([THEM])], ["loop-empty", new Set()]]),
  };
}

test("a member does not see another member's loop approval or task", () => {
  const mine = audience();
  assert.equal(seesLoopApproval(mine, { agent_id: "theirs", loop_id: "loop-theirs" }), false);
  assert.equal(seesLoopApproval(mine, { agent_id: "mine", loop_id: "loop-mine" }), true);
  assert.equal(seesLoopApproval(mine, { agent_id: null, loop_id: "loop-theirs" }), false);
  assert.equal(seesLoopApproval(mine, { agent_id: null, loop_id: "loop-mine" }), true);
  assert.equal(seesTask(mine, { assignee_agent_id: "theirs" }), false);
  assert.equal(seesTask(mine, { completed_by_agent_id: "mine" }), true);
  assert.equal(seesTask(mine, { created_by: ME }), true);
  assert.equal(seesTask(mine, { created_by: THEM }), false);
  assert.equal(ownsLoop(mine, "loop-empty"), false);
  assert.equal(ownsLoop({ ...mine, role: "owner" }, "loop-empty"), true);
  assert.equal(seesKnowledge(mine, { status: "pending", created_by_user: THEM }), false);
  assert.equal(seesKnowledge({ ...mine, role: "admin" }, { status: "pending", created_by_user: THEM }), true);
  assert.equal(seesKnowledge(mine, { status: "current", created_by_user: ME }), true);
});

test("handled and trashed rows are not the needs-action count", () => {
  assert.equal(inboxActionCount([
    { needs_action: true, deleted_at: null },
    { needs_action: true, deleted_at: "2026-12-01T00:00:00.000Z" },
    { needs_action: false, deleted_at: null },
  ]), 1);
});
