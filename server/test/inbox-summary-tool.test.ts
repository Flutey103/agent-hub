import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanInboxSummary } from "../../shared/inbox-summary.js";
import { HubError, setDbForTests } from "../src/db.js";
import * as hub from "../src/hub.js";
import { listInbox } from "../src/inbox-mail.js";
import { putLoopEmails } from "../src/loop-emails.js";
import { tools } from "../src/tools.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "33333333-3333-4333-8333-333333333333";
const LOOP = "99999999-9999-4999-8999-999999999999";
const RUN = "77777777-7777-4777-8777-777777777777";
const TASK = "88888888-8888-4888-8888-888888888888";

const agent = { id: AGENT, workspace_id: WS, created_by: USER, owner_user_id: USER } as Agent;

test("an inbox summary is short plain text", () => {
  assert.equal(cleanInboxSummary("  Drafted two replies for Ada.  "), "Drafted two replies for Ada.");
  assert.equal(cleanInboxSummary(undefined), null);
  assert.throws(() => cleanInboxSummary("## Summary"), /without markdown/);
  assert.throws(() => cleanInboxSummary("x".repeat(401)), /400 characters/);
});

test("email drafts and complete_task store the short summary the inbox shows", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
    memory.rows("agents").push({ id: AGENT, workspace_id: WS, name: "Claude", is_active: true, created_by: USER, owner_user_id: USER });
    memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Replies", slug: "replies", is_active: true });
    memory.rows("loop_runs").push({ id: RUN, workspace_id: WS, loop_id: LOOP, status: "running" });
    memory.rows("loop_steps").push({ id: "step-0", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", agent_id: AGENT, expected_output: "emails", completion_mode: "approval" });
    memory.rows("tasks").push({
      id: TASK,
      workspace_id: WS,
      title: "Draft replies",
      brief: "Write the emails.",
      status: "claimed",
      claimed_by: AGENT,
      assignee_agent_id: AGENT,
      loop_run_id: RUN,
      stage_index: 0,
      expected_output: "emails",
      is_human: false,
      priority: 3,
      input_artifact_ids: [],
      output_artifact_ids: [],
    });
    await assert.rejects(
      () => putLoopEmails(agent, { task_id: TASK, inbox_summary: "## Done", emails: [{ to_name: "Ada", to_email: "ada@example.com", subject: "Hello", body: "Hi" }] }),
      (error: unknown) => error instanceof HubError && error.status === 400 && /without markdown/.test(error.message),
    );
    assert.equal(memory.rows("loop_emails").length, 0);
    const saved = await putLoopEmails(agent, {
      task_id: TASK,
      inbox_summary: "Drafted a hello for Ada.",
      emails: [{ to_name: "Ada", to_email: "ada@example.com", subject: "Hello", body: "Hi Ada" }],
    });
    assert.equal(saved.inbox_summary, "Drafted a hello for Ada.");
    assert.equal(memory.rows("tasks")[0]?.inbox_summary, "Drafted a hello for Ada.");
    await hub.completeTask(agent, { task_id: TASK, summary: "# A very long handoff\n\n" + "detail ".repeat(40), inbox_summary: "Sent the approved hello to Ada." });
    assert.equal(memory.rows("tasks").find((row) => row.id === TASK)?.inbox_summary, "Sent the approved hello to Ada.");
    const inbox = await listInbox(USER, WS, {});
    assert.equal(inbox.items.some((item) => item.item_key === "task:" + TASK), false);
    const message = inbox.items.find((item) => item.item_key.startsWith("approval:"));
    assert.ok(message, inbox.items.map((item) => item.item_key).join(","));
    assert.equal(message.needs_action, true);
    assert.match(message.body, /Sent the approved hello to Ada/);
    assert.equal(message.body.includes("very long handoff"), false);
    for (const name of ["complete_task", "submit_for_approval", "put_loop_emails", "put_task_emails"]) {
      assert.match(tools.find((tool) => tool.name === name)?.description ?? "", /inbox_summary/);
      assert.match(tools.find((tool) => tool.name === name)?.description ?? "", /no markdown/);
    }
  } finally {
    setDbForTests(null);
  }
});
