import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { emailDraftStatus, normalizeEmailDraft } from "../../shared/loop-output.js";
import { needsHumanReview } from "../../shared/step-reviewers.js";
import { HubError, setDbForTests } from "../src/db.js";
import { listApprovedEmails, putLoopEmails, recordEmailSend, saveEmailDecisions } from "../src/loop-emails.js";
import { advanceLoop, saveLoopSteps } from "../src/loops.js";
import { tools } from "../src/tools.js";
import type { Agent, Task } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "33333333-3333-4333-8333-333333333333";
const LOOP = "99999999-9999-4999-8999-999999999999";
const TASK = "88888888-8888-4888-8888-888888888888";
const RUN = "77777777-7777-4777-8777-777777777777";
const NEXT = "66666666-6666-4666-8666-666666666666";

const agent = { id: AGENT, workspace_id: WS, created_by: USER } as Agent;

function seed(memory: MemoryDb) {
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
  memory.rows("agents").push({ id: AGENT, workspace_id: WS, is_active: true, created_by: USER, owner_user_id: USER, capabilities: [] });
  memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Replies", slug: "replies", is_active: true, stages: [] });
  memory.rows("loop_runs").push({ id: RUN, workspace_id: WS, loop_id: LOOP, status: "running", current_stage: 0 });
}

test("an email draft needs a recipient, subject, and body", () => {
  assert.equal("error" in normalizeEmailDraft({ to_name: "", to_email: "ada@example.com", subject: "Hello", body: "Hi" }, 0), true);
  assert.equal("error" in normalizeEmailDraft({ to_name: "Ada", to_email: "not-an-email", subject: "Hello", body: "Hi" }, 1), true);
  assert.equal("error" in normalizeEmailDraft({ to_name: "Ada", to_email: "ada@example.com", subject: "Hello", body: "Hi", cc: [{ email: "nope" }] }, 2), true);
  const ok = normalizeEmailDraft({ to_name: " Ada ", to_email: "Ada@Example.com", subject: " Hello ", body: "Thanks for the note.", cc: [{ name: "Grace", email: "Grace@Example.com" }], reason: "Answers the intro." }, 3);
  assert.equal("draft" in ok && ok.draft.to_email, "ada@example.com");
  assert.equal("draft" in ok && ok.draft.cc[0]?.email, "grace@example.com");
  assert.equal(emailDraftStatus({ decision: null, send_status: null }), "pending");
  assert.equal(emailDraftStatus({ decision: "accepted", send_status: null }), "approved");
  assert.equal(emailDraftStatus({ decision: "accepted", send_status: "sent" }), "sent");
  assert.equal(emailDraftStatus({ decision: "rejected", send_status: null }), "rejected");
  assert.equal(needsHumanReview({ kind: "agent", expected_output: "emails", completion_mode: "progress" }), true);
});

test("email drafts cannot be saved as just read or just complete and progress", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    await assert.rejects(
      () => saveLoopSteps({
        userId: USER,
        workspaceId: WS,
        loopId: LOOP,
        steps: [{ kind: "agent", title: "Draft replies", agent_id: AGENT, expected_output: "emails", completion_mode: "progress" }],
      }),
      (error: unknown) => error instanceof HubError && error.status === 400 && /wait for a person/.test(error.message),
    );
    await assert.rejects(
      () => saveLoopSteps({
        userId: USER,
        workspaceId: WS,
        loopId: LOOP,
        steps: [
          { kind: "agent", title: "Draft replies", agent_id: AGENT, expected_output: "emails", completion_mode: "approval" },
          { kind: "approval", title: "Review the emails" },
        ],
      }),
      (error: unknown) => error instanceof HubError && error.status === 400 && /separate approval step/.test(error.message),
    );
    const saved = await saveLoopSteps({
      userId: USER,
      workspaceId: WS,
      loopId: LOOP,
      steps: [{ kind: "agent", title: "Draft replies", agent_id: AGENT, expected_output: "emails", output_spec: { review_note: "Check the greeting." } }],
    });
    assert.equal(saved.steps.length, 1);
    assert.equal(saved.steps[0]?.completion_mode, "approval");
    assert.equal(saved.steps[0]?.expected_output, "emails");
    assert.equal((saved.steps[0]?.output_spec as { review_note?: string } | undefined)?.review_note, "Check the greeting.");
    const editor = readFileSync(new URL("../../web/src/pages/WorkflowEditor.tsx", import.meta.url), "utf8");
    const guide = readFileSync(new URL("../../web/src/components/step-guide.tsx", import.meta.url), "utf8");
    const reasons = readFileSync(new URL("../../shared/step-guide.ts", import.meta.url), "utf8");
    assert.equal(editor.includes("Add approval"), false);
    assert.match(reasons, /Email drafts always need review before anything happens with them/);
    assert.match(reasons, /Contacts always need review before anything happens with them/);
    assert.match(guide, /forcedActionReason/);
    assert.match(guide, /aria-disabled/);
    assert.match(guide, /COMPLETION_OPTIONS.map/);
    const sql = readFileSync(new URL("../../supabase/migrations/20261214125848_email_drafts.sql", import.meta.url), "utf8");
    assert.match(sql, /loop_steps_emails_need_approval/);
    assert.match(sql, /send_status is null or decision = 'accepted'/);
    assert.doesNotMatch(sql, /delete from/i);
    for (const name of ["put_loop_emails", "list_approved_emails", "record_email_send"]) {
      assert.match(tools.find((tool) => tool.name === name)?.description ?? "", /does not send/i);
    }
  } finally {
    setDbForTests(null);
  }
});

test("approved drafts keep the edited text, and an agent cannot send one that was not approved", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("loop_steps").push(
      { id: "step-0", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Draft replies", agent_id: AGENT, expected_output: "emails", completion_mode: "progress" },
      { id: "step-1", workspace_id: WS, loop_id: LOOP, position: 1, kind: "approval", title: "Review the emails", completion_mode: "read" },
      { id: "step-2", workspace_id: WS, loop_id: LOOP, position: 2, kind: "agent", title: "Send", agent_id: AGENT, expected_output: "brief", completion_mode: "progress" },
    );
    const done = {
      id: TASK,
      workspace_id: WS,
      title: "Draft replies",
      brief: "Write the emails.",
      status: "done",
      priority: 3,
      assignee_agent_id: AGENT,
      is_human: false,
      claimed_by: AGENT,
      loop_run_id: RUN,
      stage_index: 0,
      expected_output: "emails",
      result_summary: "Two drafts.",
      input_artifact_ids: [],
      output_artifact_ids: [],
    } as unknown as Task;
    memory.rows("tasks").push({ ...done, status: "claimed" });
    const saved = await putLoopEmails(agent, {
      task_id: TASK,
      emails: [
        { to_name: "Ada", to_email: "Ada@Example.com", subject: "Intro", body: "Hello Ada", reason: "From the contact list.", in_reply_to: "thread-1", cc: [{ email: "grace@example.com" }] },
        { to_name: "Grace", to_email: "grace@example.com", subject: "Follow up", body: "Hello Grace" },
      ],
    });
    assert.equal(saved.stored, 2);
    const ada = String(memory.rows("loop_emails").find((row) => row.to_email === "ada@example.com")?.id);
    const grace = String(memory.rows("loop_emails").find((row) => row.to_email === "grace@example.com")?.id);
    const hidden = await listApprovedEmails(agent, TASK);
    assert.equal(hidden.emails.length, 0);
    await assert.rejects(
      () => recordEmailSend(agent, { task_id: TASK, email_id: ada, outcome: "sent", provider: "gmail" }),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );
    const reviewed = await saveEmailDecisions({
      userId: USER,
      workspaceId: WS,
      taskId: TASK,
      decisions: [
        { id: ada, decision: "accepted", subject: "Intro, edited", body: "Hello Ada, edited." },
        { id: grace, decision: "rejected", note: "Not now" },
      ],
    });
    assert.equal(reviewed.accepted, 1);
    assert.equal(reviewed.rejected, 1);
    const adaRow = memory.rows("loop_emails").find((row) => row.id === ada);
    assert.equal(adaRow?.final_subject, "Intro, edited");
    assert.equal(adaRow?.final_body, "Hello Ada, edited.");
    assert.equal(adaRow?.decision, "accepted");
    assert.equal(memory.rows("loop_emails").find((row) => row.id === grace)?.decision, "rejected");
    const ready = await listApprovedEmails(agent, TASK);
    assert.equal(ready.emails.length, 1);
    assert.equal(ready.emails[0]?.subject, "Intro, edited");
    assert.equal(ready.emails[0]?.body, "Hello Ada, edited.");
    assert.equal(ready.emails[0]?.to_email, "ada@example.com");
    assert.equal(ready.emails.some((item) => item.id === grace), false);
    const sent = await recordEmailSend(agent, { task_id: TASK, email_id: ada, outcome: "sent", provider: "gmail", provider_message_id: "msg-1" });
    assert.equal(sent.status, "sent");
    assert.equal(sent.provider, "gmail");
    const after = await listApprovedEmails(agent, TASK);
    assert.equal(after.emails.length, 0);
    memory.rows("tasks")[0]!.status = "done";
    await advanceLoop(done);
    assert.equal(memory.rows("loop_runs").find((row) => row.id === RUN)?.status, "running");
    assert.equal(memory.rows("loop_approvals").filter((row) => row.status === "open").length, 1);
    assert.equal(memory.rows("tasks").some((row) => row.id === NEXT || row.stage_index === 2), false);
  } finally {
    setDbForTests(null);
  }
});
