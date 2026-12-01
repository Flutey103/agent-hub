import assert from "node:assert/strict";
import { test } from "node:test";
import {
  approveCrossOwnerDelegate,
  decideApproval,
  expireDueConversations,
  getAgentInbox,
  replyToAgentMessage,
  sendAgentMessage,
  upsertGrant,
} from "../src/agent-messages.js";
import { HubError, setDbForTests } from "../src/db.js";
import * as hub from "../src/hub.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ADA = "11111111-1111-4111-8111-111111111111";
const BEA = "22222222-2222-4222-8222-222222222222";
const CLAUDE = "33333333-3333-4333-8333-333333333333";
const GROK = "44444444-4444-4444-8444-444444444444";
const FOREIGN = "55555555-5555-4555-8555-555555555555";

function agent(id: string, name: string, owner: string, workspace = WS): Agent {
  return {
    id,
    slug: name.toLowerCase(),
    name,
    provider: "anthropic",
    model: null,
    mode: "connected",
    capabilities: [],
    system_prompt: null,
    is_active: true,
    workspace_id: workspace,
    created_by: owner,
    oauth_client_id: null,
    avatar_url: null,
    avatar_source: null,
    client_uri: null,
    logo_uri: null,
    website_url: null,
    connection_key: null,
  };
}

function seed(memory: MemoryDb) {
  memory.rows("workspace_members").push(
    { workspace_id: WS, user_id: ADA, role: "owner" },
    { workspace_id: WS, user_id: BEA, role: "member" },
    { workspace_id: OTHER, user_id: BEA, role: "owner" },
  );
  memory.rows("agents").push(
    { ...agent(CLAUDE, "Claude", ADA) },
    { ...agent(GROK, "Grok", ADA) },
    { ...agent(FOREIGN, "Other", BEA, OTHER) },
  );
}

const ask = {
  type: "ask" as const,
  subject: "Which price",
  expectedOutcome: "Name the price to use.",
  message: "Is it the early-access price?",
};

test("messages stay inside a grant, a turn, and a cap", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  seed(memory);
  const claude = agent(CLAUDE, "Claude", ADA);
  const grok = agent(GROK, "Grok", BEA);
  memory.rows("agents")[1].created_by = BEA;

  await assert.rejects(
    () => sendAgentMessage(claude, { ...ask, recipientAgentId: FOREIGN }),
    (error: unknown) => error instanceof HubError && /not in this workspace|Cross-workspace/.test(error.message),
  );
  await assert.rejects(
    () => sendAgentMessage(claude, { ...ask, recipientAgentId: GROK }),
    (error: unknown) => error instanceof HubError && error.status === 403,
  );
  await upsertGrant(ADA, WS, { fromAgentId: CLAUDE, toAgentId: GROK, allowedTypes: ["ask", "inform"] });
  await assert.rejects(
    () => sendAgentMessage(claude, { ...ask, type: "delegate", recipientAgentId: GROK }),
    (error: unknown) => error instanceof HubError && error.status === 403,
  );

  const sent = await sendAgentMessage(claude, { ...ask, recipientAgentId: GROK });
  assert.equal(sent.status, "awaiting_recipient");
  await assert.rejects(
    () => replyToAgentMessage(claude, { conversationId: sent.conversation_id, response: "Too soon" }),
    (error: unknown) => error instanceof HubError && /not your turn/.test(error.message),
  );
  await assert.rejects(
    () => replyToAgentMessage(grok, { conversationId: sent.conversation_id, response: "I will do it", delegate: "accept" }),
    (error: unknown) => error instanceof HubError && /cannot create/.test(error.message),
  );
  const replied = await replyToAgentMessage(grok, { conversationId: sent.conversation_id, response: "Use the early-access price." });
  assert.equal(replied.turn_agent_id, CLAUDE);

  const inform = await sendAgentMessage(claude, { ...ask, type: "inform", subject: "Filed", recipientAgentId: GROK, message: "It is filed." });
  assert.equal(inform.status, "closed");
  await assert.rejects(
    () => replyToAgentMessage(grok, { conversationId: inform.conversation_id, response: "Thanks" }),
    (error: unknown) => error instanceof HubError && /does not take a reply/.test(error.message),
  );

  memory.rows("agents")[1].created_by = ADA;
  const approval = await sendAgentMessage(claude, { ...ask, type: "approve", subject: "Publish", recipientAgentId: GROK });
  await assert.rejects(
    () => decideApproval(GROK, WS, approval.conversation_id, "approved"),
    /Only an approval|owner|Not found|membership/i,
  );
  await assert.rejects(
    () => replyToAgentMessage(grok, { conversationId: approval.conversation_id, response: "I approve", delegate: "accept" }),
    (error: unknown) => error instanceof HubError && /cannot approve/.test(error.message),
  );

  const capped = await sendAgentMessage(claude, { ...ask, subject: "Short", recipientAgentId: GROK, maxMessages: 2 });
  const hit = await replyToAgentMessage(grok, { conversationId: capped.conversation_id, response: "This is the last turn." });
  assert.equal(hit.status, "escalated");

  memory.rows("agent_conversations").find((row) => row.id === sent.conversation_id)!.deadline_at = new Date(Date.now() - 60_000).toISOString();
  memory.rows("agent_conversations").find((row) => row.id === sent.conversation_id)!.status = "awaiting_initiator";
  const expired = await expireDueConversations();
  assert.equal(expired, 1);
  assert.equal(memory.rows("agent_conversations").find((row) => row.id === sent.conversation_id)?.status, "expired");

  const listed = await hub.listMyTasks(grok);
  assert.equal(listed.some((item) => (item as { kind?: string }).kind === "agent_message"), false);
});

test("a delegation creates a task only when the owners allow it", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  seed(memory);
  const claude = agent(CLAUDE, "Claude", ADA);
  const same = await sendAgentMessage(claude, { ...ask, type: "delegate", subject: "Write the note", recipientAgentId: GROK, message: "Please write it." });
  const accepted = await replyToAgentMessage(agent(GROK, "Grok", ADA), { conversationId: same.conversation_id, response: "I will write it.", delegate: "accept" });
  assert.ok(accepted.linked_task_id);
  assert.equal(memory.rows("tasks")[0].assignee_agent_id, GROK);
  assert.equal(memory.rows("tasks")[0].conversation_id, same.conversation_id);

  const sameOwnerInbox = await getAgentInbox(claude);
  assert.ok(sameOwnerInbox.contacts.some((contact) => contact.id === GROK && contact.allowed_types.includes("delegate")));
  memory.rows("agents")[1].created_by = BEA;
  await upsertGrant(ADA, WS, { fromAgentId: CLAUDE, toAgentId: GROK, allowedTypes: ["delegate"] });
  const cross = await sendAgentMessage(claude, { ...ask, type: "delegate", subject: "Write another note", recipientAgentId: GROK, message: "Please write this too." });
  const waiting = await replyToAgentMessage(agent(GROK, "Grok", BEA), { conversationId: cross.conversation_id, response: "I can, if my owner agrees.", delegate: "accept" });
  assert.equal(waiting.linked_task_id, null);
  assert.equal(waiting.status, "escalated");
  assert.equal(memory.rows("tasks").length, 1);
  const allowed = await approveCrossOwnerDelegate(BEA, WS, cross.conversation_id);
  assert.ok(allowed.task_id);
  assert.equal(memory.rows("tasks").length, 2);

});
