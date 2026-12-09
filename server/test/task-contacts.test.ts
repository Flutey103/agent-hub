import assert from "node:assert/strict";
import { test } from "node:test";
import { contactsCsv } from "../../shared/task-return.js";
import { HubError, setDbForTests } from "../src/db.js";
import { claimTask, listMyTasks } from "../src/hub.js";
import { putLoopContacts, putTaskContacts, recordContactOutcome, saveContactDecisions } from "../src/loop-contacts.js";
import { createHumanTask } from "../src/task-requests.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const AGENT_ID = "33333333-3333-4333-8333-333333333333";
const agent = { id: AGENT_ID, workspace_id: WS, created_by: USER, capabilities: ["editing"] } as Agent;

test("accepted contacts export as CSV without a postal address", () => {
  const csv = contactsCsv([{ name: "Ada, Lovelace", email: "ada@example.com", company: "Engines", sources: ["https://example.com/ada"] }]);
  assert.match(csv, /^name,email,company,role,url,about,fit_reason,sources/);
  assert.match(csv, /"Ada, Lovelace",ada@example.com,Engines/);
  assert.doesNotMatch(csv, /address|postal/i);
});

test("a standalone contacts task tells the agent the format and stores the people", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
    memory.rows("agents").push({ id: AGENT_ID, workspace_id: WS, name: "Claude", is_active: true, created_by: USER, owner_user_id: USER, capabilities: ["editing"] });
    const created = await createHumanTask({
      userId: USER,
      workspaceId: WS,
      title: "Find people",
      brief: "Return operators who buy notes.",
      agentId: AGENT_ID,
      returnFormat: "contacts",
    });
    assert.equal("expected_output" in created ? created.expected_output : null, "contacts");
    const taskId = created.id;
    const pdf = await createHumanTask({ userId: USER, workspaceId: WS, title: "The report", brief: "Return a PDF.", agentId: AGENT_ID, returnFormat: "pdf" });
    assert.equal("expected_output" in pdf ? pdf.expected_output : null, "pdf");
    await assert.rejects(
      () => createHumanTask({ userId: USER, workspaceId: WS, title: "Nope", brief: "No.", returnFormat: "slides" }),
      (error: unknown) => error instanceof HubError && error.status === 400,
    );

    const parked = "task-parked";
    memory.rows("tasks").push({
      id: parked,
      workspace_id: WS,
      title: "Waiting",
      brief: "Do not list this.",
      status: "queued",
      is_human: false,
      expected_output: "contacts",
      use_approval_status: "pending",
      pending_agent_id: AGENT_ID,
      assignee_agent_id: null,
    });

    const listed = await listMyTasks(agent);
    const row = listed.find((item) => item.id === taskId) as { response_type?: string; instructions?: string; brief_preview?: string } | undefined;
    assert.equal(row?.response_type, "contacts");
    assert.match(row?.instructions ?? "", /operators who buy notes/);
    assert.match(row?.brief_preview ?? "", /put_task_contacts/);
    assert.match(row?.brief_preview ?? "", /postal address/);
    assert.equal(listed.some((item) => item.id === parked), false);

    const claim = await claimTask(agent, { task_id: taskId });
    const claimed = claim.task as { response_type?: string; instructions?: string };
    assert.equal(claimed.response_type, "contacts");
    assert.match(claim.instructions, /put_task_contacts/);
    assert.match(claim.instructions, /operators who buy notes/);

    await assert.rejects(
      () => putLoopContacts(agent, { task_id: taskId, contacts: [{ name: "Ada", email: "ada@example.com" }] }),
      (error: unknown) => error instanceof HubError && /put_task_contacts/.test(error.message),
    );
    const saved = await putTaskContacts(agent, {
      task_id: taskId,
      contacts: [
        { name: "Ada Lovelace", email: "Ada@Example.com", company: "Engines", fit_reason: "Buys notes." },
        { name: "Bad", email: "not-an-email" },
        { name: "Ada again", email: "ada@example.com" },
      ],
    });
    assert.equal(saved.stored, 1);
    assert.equal(saved.errors.length, 2);
    assert.equal(memory.rows("loop_contacts")[0]?.loop_id ?? null, null);
    assert.equal(memory.rows("loop_contacts")[0]?.loop_run_id ?? null, null);

    const contactId = String(memory.rows("loop_contacts")[0]?.id);
    const reviewed = await saveContactDecisions({
      userId: USER,
      workspaceId: WS,
      taskId,
      decisions: [{ id: contactId, decision: "accepted" }],
    });
    assert.equal(reviewed.accepted, 1);
    const marked = await recordContactOutcome(agent, { task_id: taskId, contact_id: contactId, outcome: "done", note: "Copied to the sheet" });
    assert.equal(marked.outcome, "done");
  } finally {
    setDbForTests(null);
  }
});
