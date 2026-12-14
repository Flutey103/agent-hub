import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeContact } from "../../shared/loop-output.js";
import { HubError, setDbForTests } from "../src/db.js";
import * as hub from "../src/hub.js";
import { putLoopContacts, recordContactOutcome, saveContactDecisions } from "../src/loop-contacts.js";
import { approveLoopApproval, saveLoopSteps } from "../src/loops.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "33333333-3333-4333-8333-333333333333";
const LOOP = "99999999-9999-4999-8999-999999999999";
const TASK = "88888888-8888-4888-8888-888888888888";
const RUN = "77777777-7777-4777-8777-777777777777";

const agent = { id: AGENT, workspace_id: WS, created_by: USER } as Agent;

test("a contact needs a name and a real email", () => {
  assert.equal("error" in normalizeContact({ name: "", email: "ada@example.com" }, 0), true);
  assert.equal("error" in normalizeContact({ name: "Ada", email: "not-an-email" }, 1), true);
  assert.equal("error" in normalizeContact({ name: "Ada", email: "ada@example.com", url: "linkedin.com/in/ada" }, 2), true);
  const ok = normalizeContact({ name: " Ada ", email: "Ada@Example.com", sources: ["https://example.com/ada"] }, 3);
  assert.equal("contact" in ok && ok.contact.email, "ada@example.com");
  assert.equal("contact" in ok && ok.contact.name, "Ada");
});

test("contacts are validated, deduped, reviewed, and only accepted people reach the next step", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
    memory.rows("agents").push({ id: AGENT, workspace_id: WS, is_active: true, created_by: USER, capabilities: ["editing"] });
    memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Prospects", slug: "prospects", is_active: true, stages: [] });
    const alone = await saveLoopSteps({
      userId: USER,
      workspaceId: WS,
      loopId: LOOP,
      steps: [{ kind: "agent", title: "Research", agent_id: AGENT, expected_output: "contacts" }],
    });
    assert.equal(alone.steps.length, 1);
    assert.equal(alone.steps[0]?.completion_mode, "approval");
    memory.rows("loop_steps").push({ id: "existing-review", workspace_id: WS, loop_id: LOOP, position: 9, kind: "approval", title: "Review the contacts" });
    await saveLoopSteps({
      userId: USER,
      workspaceId: WS,
      loopId: LOOP,
      steps: [
        { kind: "agent", title: "Research", agent_id: AGENT, expected_output: "contacts" },
        { kind: "approval", title: "Review the contacts" },
        { kind: "agent", title: "Add to CRM", agent_id: AGENT, expected_output: "brief", instructions: "Add these as leads in HubSpot." },
      ],
    });
    memory.rows("tasks").push({
      id: TASK,
      workspace_id: WS,
      title: "Research",
      brief: "Expected output: a contact list.",
      status: "claimed",
      claimed_by: AGENT,
      is_human: false,
      loop_run_id: RUN,
      stage_index: 0,
      expected_output: "contacts",
      output_spec: { min_items: 1, max_items: 25 },
      priority: 3,
    });
    memory.rows("loop_runs").push({ id: RUN, workspace_id: WS, loop_id: LOOP, status: "running" });
    memory.rows("loop_approvals").push({
      id: "appr-contacts",
      workspace_id: WS,
      loop_id: LOOP,
      loop_run_id: RUN,
      step_position: 1,
      previous_task_id: TASK,
      status: "open",
      summary: "Review the contacts",
    });

    await assert.rejects(
      () => putLoopContacts(agent, {
        task_id: TASK,
        contacts: [{ name: "", email: "nope" }, { name: "Bad link", email: "bad@example.com", url: "not a url" }],
      }),
      (error: unknown) => error instanceof HubError && /Name is required/.test(error.message) && /profile link/.test(error.message),
    );
    assert.equal(memory.rows("loop_contacts").length, 0);

    const saved = await putLoopContacts(agent, {
      task_id: TASK,
      contacts: [
        { name: "Ada Lovelace", email: "Ada@Example.com", company: "Analytical Engines", role: "Mathematician", fit_reason: "Writes to buyers.", sources: ["https://example.com/ada"] },
        { name: "Ada again", email: "ada@example.com" },
        { name: "Grace Hopper", email: "grace@example.com", role: "Scientist" },
      ],
    });
    assert.equal(saved.stored, 2);
    assert.equal(saved.errors.length, 1);
    assert.match(saved.errors[0]?.message ?? "", /already in this list/);
    const again = await putLoopContacts(agent, { task_id: TASK, contacts: [{ name: "Ada Lovelace", email: "ada@example.com" }] });
    assert.equal(again.stored, 0);
  } catch (error) {
    if (error instanceof HubError && /already in this run/.test(error.message)) {
      assert.equal(memory.rows("loop_contacts").length, 2);
    } else throw error;
  }

  try {
    const pending = await saveContactDecisions({
      userId: USER,
      workspaceId: WS,
      taskId: TASK,
      decisions: [{ id: String(memory.rows("loop_contacts").find((row) => row.email === "ada@example.com")?.id), decision: "accepted" }],
    });
    assert.equal(pending.accepted, 1);
    assert.equal(pending.pending, 1);
    assert.equal(pending.ready, false);
    await assert.rejects(
      () => approveLoopApproval({ userId: USER, workspaceId: WS, approvalId: "appr-contacts" }),
      (error: unknown) => error instanceof HubError && /Decide every contact/.test(error.message),
    );
    const finished = await saveContactDecisions({ userId: USER, workspaceId: WS, taskId: TASK, decisions: [], continue: true });
    assert.equal(finished.pending, 0);
    assert.equal(finished.rejected, 1);
    await approveLoopApproval({ userId: USER, workspaceId: WS, approvalId: "appr-contacts" });
    const next = memory.rows("tasks").find((row) => row.id !== TASK && row.loop_run_id === RUN);
    assert.match(String(next?.brief ?? ""), /Ada Lovelace/);
    assert.match(String(next?.brief ?? ""), /ada@example.com/);
    assert.doesNotMatch(String(next?.brief ?? ""), /grace@example.com/);

    const listed = await hub.listMyTasks(agent);
    const preview = listed.find((row) => row.id === next?.id) as { accepted_contacts?: { email: string }[]; previous_output?: { contacts: { email: string }[] } } | undefined;
    assert.deepEqual(preview?.accepted_contacts?.map((contact) => contact.email), ["ada@example.com"]);
    assert.deepEqual(preview?.previous_output?.contacts.map((contact) => contact.email), ["ada@example.com"]);

    const claim = await hub.claimTask(agent, { task_id: String(next?.id) });
    const payload = claim.task as unknown as { accepted_contacts?: { id: string; email: string }[] };
    const contactId = payload.accepted_contacts?.[0]?.id ?? String(memory.rows("loop_contacts").find((row) => row.email === "ada@example.com")?.id);
    const marked = await recordContactOutcome(agent, { task_id: String(next?.id), contact_id: contactId, outcome: "done", note: "Created in HubSpot" });
    assert.equal(marked.outcome, "done");
    assert.equal(marked.outcome_note, "Created in HubSpot");
    await assert.rejects(
      () => recordContactOutcome(agent, { task_id: String(next?.id), contact_id: String(memory.rows("loop_contacts").find((row) => row.email === "grace@example.com")?.id), outcome: "done" }),
      (error: unknown) => error instanceof HubError && error.status === 404,
    );
  } finally {
    setDbForTests(null);
  }
});
