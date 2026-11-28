import assert from "node:assert/strict";
import { after, test } from "node:test";
import { deleteDeactivatedAgent, type GrantRevoker } from "../src/agents-admin.js";
import { HubError, setDbForTests } from "../src/db.js";
import { deleteWorkspaceTask } from "../src/tasks-admin.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const AGENT = "33333333-3333-4333-8333-333333333333";
const TASK = "44444444-4444-4444-8444-444444444444";
const CHILD = "55555555-5555-4555-8555-555555555555";

test("deleting an agent keeps history, requeues its claim, and revokes its grant", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" }, { workspace_id: WS, user_id: MEMBER, role: "member" });
  memory.rows("agents").push({
    id: AGENT,
    workspace_id: WS,
    slug: "chatgpt-1",
    name: "ChatGPT",
    is_active: true,
    created_by: USER,
    api_key_hash: "hash",
  });
  const revoked: string[] = [];
  const revoker: GrantRevoker = {
    async listUserGrants() {
      return { items: [{ id: "grant-1", metadata: { agentId: AGENT } }, { id: "grant-2", metadata: { agentId: "other" } }] };
    },
    async revokeGrant(grantId) {
      revoked.push(grantId);
    },
  };
  await assert.rejects(
    () => deleteDeactivatedAgent({ userId: USER, workspaceId: WS, agentId: AGENT, revoker }),
    (error: unknown) => error instanceof HubError && error.status === 409,
  );
  memory.rows("agents")[0].is_active = false;
  memory.rows("tasks").push({
    id: TASK,
    workspace_id: WS,
    status: "claimed",
    claimed_by: AGENT,
    assignee_agent_id: AGENT,
    created_by_agent: AGENT,
    lease_expires_at: "soon",
  });
  memory.rows("artifacts").push({ id: "art", workspace_id: WS, created_by_agent: AGENT, task_id: TASK });
  memory.rows("facts").push({ id: "fact", workspace_id: WS, recorded_by: AGENT });
  memory.rows("handoff_notes").push({ id: "note", workspace_id: WS, agent_id: AGENT });
  memory.rows("activity").push({ id: 1, workspace_id: WS, agent_id: AGENT });
  memory.rows("tool_calls").push({ id: 1, workspace_id: WS, agent_id: AGENT });
  memory.rows("loops").push({ id: "loop", workspace_id: WS, stages: [{ name: "Write", agent: "chatgpt-1" }] });
  const removedAvatars: string[] = [];
  await assert.rejects(
    () => deleteDeactivatedAgent({ userId: MEMBER, workspaceId: WS, agentId: AGENT }),
    (error: unknown) => error instanceof HubError && error.status === 403,
  );
  const result = await deleteDeactivatedAgent({
    userId: USER,
    workspaceId: WS,
    agentId: AGENT,
    revoker,
    deleteAvatar: async (id) => {
      removedAvatars.push(id);
    },
  });
  assert.equal(result.grants_revoked, 1);
  assert.deepEqual(revoked, ["grant-1"]);
  assert.deepEqual(removedAvatars, [AGENT]);
  assert.equal(memory.rows("agents").length, 0);
  const task = memory.rows("tasks")[0];
  assert.equal(task.status, "queued");
  assert.equal(task.claimed_by, null);
  assert.equal(task.assignee_agent_id, null);
  assert.equal(task.created_by_agent, null);
  assert.equal(task.lease_expires_at, null);
  assert.equal(memory.rows("artifacts")[0].created_by_agent, null);
  assert.equal(memory.rows("artifacts")[0].id, "art");
  assert.equal(memory.rows("facts")[0].recorded_by, null);
  assert.equal(memory.rows("handoff_notes")[0].agent_id, null);
  assert.equal(memory.rows("activity")[0].agent_id, null);
  assert.equal(memory.rows("tool_calls")[0].agent_id, null);
  assert.deepEqual(memory.rows("loops")[0].stages, [{ name: "Write" }]);
});

test("deleting a task drops its notes and leaves documents and follow-ups", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  memory.rows("workspace_members").push(
    { workspace_id: WS, user_id: USER, role: "owner" },
    { workspace_id: WS, user_id: MEMBER, role: "member" },
  );
  memory.rows("tasks").push(
    { id: TASK, workspace_id: WS, title: "Draft", created_by: USER, status: "queued" },
    { id: CHILD, workspace_id: WS, title: "Review: Draft", parent_task_id: TASK, status: "queued" },
  );
  memory.rows("artifacts").push({ id: "art", workspace_id: WS, task_id: TASK, title: "Draft" });
  memory.rows("facts").push({ id: "fact", workspace_id: WS, task_id: TASK, statement: "kept" });
  memory.rows("tool_calls").push({ id: 1, workspace_id: WS, task_id: TASK, tool: "put_artifact" });
  memory.rows("handoff_notes").push({ id: "note", workspace_id: WS, task_id: TASK, summary: "gone" });
  memory.rows("activity").push({ id: 1, workspace_id: WS, task_id: TASK, event: "created" });

  await assert.rejects(
    () => deleteWorkspaceTask({ userId: "99999999-9999-4999-8999-999999999999", workspaceId: WS, taskId: TASK }),
    (error: unknown) => error instanceof HubError && error.status === 404,
  );
  memory.rows("tasks")[0].created_by = null;
  await assert.rejects(
    () => deleteWorkspaceTask({ userId: MEMBER, workspaceId: WS, taskId: TASK }),
    (error: unknown) => error instanceof HubError && error.status === 403,
  );
  memory.rows("tasks")[0].created_by = MEMBER;
  await deleteWorkspaceTask({ userId: MEMBER, workspaceId: WS, taskId: TASK });
  assert.equal(memory.rows("tasks").some((row) => row.id === TASK), false);
  assert.equal(memory.rows("tasks").find((row) => row.id === CHILD)?.parent_task_id, null);
  assert.equal(memory.rows("artifacts")[0].task_id, null);
  assert.equal(memory.rows("artifacts")[0].title, "Draft");
  assert.equal(memory.rows("facts")[0].task_id, null);
  assert.equal(memory.rows("facts")[0].statement, "kept");
  assert.equal(memory.rows("tool_calls")[0].task_id, null);
  assert.equal(memory.rows("tool_calls")[0].tool, "put_artifact");
  assert.equal(memory.rows("handoff_notes").length, 0);
  assert.equal(memory.rows("activity").length, 0);
});

after(() => setDbForTests(null));
