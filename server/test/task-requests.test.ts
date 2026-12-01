import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setDbForTests, HubError } from "../src/db.js";
import * as hub from "../src/hub.js";
import { approveTaskRequest, requestAssistantWork } from "../src/task-requests.js";
import { runTool } from "../src/tools.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ADA = "11111111-1111-4111-8111-111111111111";
const BEA = "22222222-2222-4222-8222-222222222222";
const CLAUDE = "33333333-3333-4333-8333-333333333333";
const SAM = "44444444-4444-4444-8444-444444444444";

function person(id: string, slug: string, owner: string): Agent {
  return {
    id,
    slug,
    name: slug,
    provider: "other",
    model: null,
    mode: "connected",
    capabilities: ["editing"],
    system_prompt: null,
    is_active: true,
    workspace_id: WS,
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

test("another owner's assistant waits for approval, and a capability stays with your own", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  const claude = person(CLAUDE, "claude", ADA);
  const researcher = person(SAM, "sam-researcher", BEA);
  memory.rows("agents").push({ ...claude }, { ...researcher });
  memory.rows("workspace_members").push(
    { workspace_id: WS, user_id: ADA, role: "owner" },
    { workspace_id: WS, user_id: BEA, role: "member" },
  );

  const pending = await hub.createTask(claude, { title: "Summarise the notes", brief: "This week's field notes.", agent_slug: "sam-researcher" });
  assert.equal("pending_approval" in pending && pending.pending_approval, true);
  assert.equal(memory.rows("tasks").length, 0);
  assert.equal(memory.rows("agent_task_requests")[0].status, "pending");
  assert.equal(memory.rows("agent_task_requests")[0].target_owner_id, BEA);

  await assert.rejects(
    () => approveTaskRequest({ userId: ADA, workspaceId: WS, requestId: String(pending.id) }),
    (error: unknown) => error instanceof HubError && error.status === 403,
  );
  const approved = await approveTaskRequest({ userId: BEA, workspaceId: WS, requestId: String(pending.id) });
  assert.equal(memory.rows("tasks")[0].id, approved.task_id);
  assert.equal(memory.rows("tasks")[0].assignee_agent_id, SAM);
  assert.equal(memory.rows("tasks")[0].status, "queued");
  assert.equal(memory.rows("tasks")[0].requested_by_agent_id, CLAUDE);

  const own = await hub.createTask(claude, { title: "Own work", brief: "Do it.", capability: "editing" });
  assert.equal("pending_approval" in own, false);
  assert.equal(memory.rows("tasks")[1].owner_scope_user_id, ADA);
  assert.equal(memory.rows("tasks")[1].assignee_agent_id, null);

  const retired = await runTool(claude, "send_agent_message", {
    recipient_agent_id: SAM,
    type: "ask",
    subject: "Hello",
    expected_outcome: "A reply",
    message: "Can you look?",
  });
  assert.equal((retired as { retired: boolean }).retired, true);

  for (let n = 0; n < 5; n += 1) {
    await requestAssistantWork({
      workspaceId: WS,
      requesterUserId: ADA,
      requesterAgentId: CLAUDE,
      targetAgentId: SAM,
      title: `Extra ${n}`,
      brief: "More work",
    });
  }
  await assert.rejects(
    () => requestAssistantWork({ workspaceId: WS, requesterUserId: ADA, requesterAgentId: CLAUDE, targetAgentId: SAM, title: "Too many", brief: "Stop" }),
    (error: unknown) => error instanceof HubError && error.status === 429,
  );
});

after(() => setDbForTests(null));
