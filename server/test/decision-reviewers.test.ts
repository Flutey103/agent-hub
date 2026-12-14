import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { HubError, setDbForTests } from "../src/db.js";
import { putLoopContacts, saveContactDecisions } from "../src/loop-contacts.js";
import { putLoopEmails, saveEmailDecisions } from "../src/loop-emails.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OWNER = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
const AGENT = "33333333-3333-4333-8333-333333333333";
const LOOP = "99999999-9999-4999-8999-999999999999";
const RUN = "77777777-7777-4777-8777-777777777777";
const TASK = "88888888-8888-4888-8888-888888888888";

const agent = { id: AGENT, workspace_id: WS, created_by: OWNER } as Agent;

function seed(memory: MemoryDb) {
  memory.rows("workspace_members").push(
    { workspace_id: WS, user_id: OWNER, role: "owner" },
    { workspace_id: WS, user_id: SAM, role: "member" },
  );
  memory.rows("agents").push({ id: AGENT, workspace_id: WS, is_active: true, created_by: OWNER, owner_user_id: OWNER });
  memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Replies", slug: "replies", is_active: true });
  memory.rows("loop_runs").push({ id: RUN, workspace_id: WS, loop_id: LOOP, status: "running" });
  memory.rows("loop_steps").push(
    { id: "step-emails", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Draft", agent_id: AGENT, expected_output: "emails" },
    { id: "step-review", workspace_id: WS, loop_id: LOOP, position: 1, kind: "approval", title: "Review" },
  );
  memory.rows("tasks").push({
    id: TASK,
    workspace_id: WS,
    title: "Draft",
    status: "claimed",
    claimed_by: AGENT,
    assignee_agent_id: AGENT,
    loop_run_id: RUN,
    stage_index: 0,
    expected_output: "emails",
  });
}

test("only an assigned reviewer can approve or reject email drafts and contacts", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("loop_step_reviewers").push({ workspace_id: WS, loop_id: LOOP, loop_step_id: "step-review", user_id: SAM });
    await putLoopEmails(agent, { task_id: TASK, emails: [{ to_name: "Ada", to_email: "ada@example.com", subject: "Hello", body: "Hi Ada" }] });
    const id = String(memory.rows("loop_emails")[0]?.id);
    await assert.rejects(
      () => saveEmailDecisions({ userId: OWNER, workspaceId: WS, taskId: TASK, decisions: [{ id, decision: "accepted", subject: "Changed", body: "Edited" }] }),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );
    assert.equal(memory.rows("loop_emails")[0]?.decision, null);
    const saved = await saveEmailDecisions({ userId: SAM, workspaceId: WS, taskId: TASK, decisions: [{ id, decision: "accepted", subject: "Changed", body: "Edited" }] });
    assert.equal(saved.accepted, 1);
    assert.equal(memory.rows("loop_emails")[0]?.final_subject, "Changed");

    memory.rows("loop_steps")[0]!.expected_output = "contacts";
    memory.rows("tasks")[0]!.expected_output = "contacts";
    await putLoopContacts(agent, { task_id: TASK, contacts: [{ name: "Ada", email: "ada@example.com" }] });
    const contactId = String(memory.rows("loop_contacts")[0]?.id);
    await assert.rejects(
      () => saveContactDecisions({ userId: OWNER, workspaceId: WS, taskId: TASK, decisions: [{ id: contactId, decision: "accepted" }] }),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );
    const contacts = await saveContactDecisions({ userId: SAM, workspaceId: WS, taskId: TASK, decisions: [{ id: contactId, decision: "rejected", note: "No" }] });
    assert.equal(contacts.rejected, 1);
  } finally {
    setDbForTests(null);
  }
});

test("with no reviewers named, the loop owner can decide and another member cannot", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    await putLoopEmails(agent, { task_id: TASK, emails: [{ to_name: "Ada", to_email: "ada@example.com", subject: "Hello", body: "Hi" }] });
    const id = String(memory.rows("loop_emails")[0]?.id);
    await assert.rejects(
      () => saveEmailDecisions({ userId: SAM, workspaceId: WS, taskId: TASK, decisions: [], continue: true }),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );
    const saved = await saveEmailDecisions({ userId: OWNER, workspaceId: WS, taskId: TASK, decisions: [{ id, decision: "accepted" }] });
    assert.equal(saved.accepted, 1);
    const inbox = readFileSync(new URL("../../web/src/pages/Inbox.tsx", import.meta.url), "utf8");
    const drafts = readFileSync(new URL("../../web/src/components/email-draft-review.tsx", import.meta.url), "utf8");
    assert.match(inbox, /can_decide/);
    assert.match(inbox, /mode=\{canDecide \? "review" : "handoff"\}/);
    assert.match(drafts, /Only an assigned reviewer can approve, reject, or edit these/);
    const sql = readFileSync(new URL("../../supabase/migrations/20261214125848_email_drafts.sql", import.meta.url), "utf8");
    assert.match(sql, /loop_emails/);
  } finally {
    setDbForTests(null);
  }
});
