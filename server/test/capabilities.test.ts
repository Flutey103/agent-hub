import assert from "node:assert/strict";
import { after, test } from "node:test";
import { issueSelfTask, parseCapabilityReport, storeCapabilityReport } from "../src/capability-sync.js";
import { setDbForTests, HubError } from "../src/db.js";
import * as hub from "../src/hub.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER = "11111111-1111-4111-8111-111111111111";
const STRANGER = "22222222-2222-4222-8222-222222222222";
const CLAUDE = "33333333-3333-4333-8333-333333333333";

function person(): Agent {
  return {
    id: CLAUDE,
    slug: "claude",
    name: "Claude",
    provider: "anthropic",
    model: null,
    mode: "connected",
    capabilities: ["editing"],
    system_prompt: null,
    is_active: true,
    workspace_id: WS,
    created_by: USER,
    oauth_client_id: null,
    avatar_url: null,
    avatar_source: null,
    client_uri: null,
    logo_uri: null,
    website_url: null,
    connection_key: null,
  };
}

function catalogue() {
  return {
    schema_version: 1,
    agent: { name: "Claude", platform: "Claude" },
    connections: [{ name: "Gmail", provider: "google", status: "connected" }],
    skills: [{ name: "Draft", description: "Writes.", source: "user" }],
    reported_at: "2026-11-29T12:00:00.000Z",
  };
}

test("a capability sync is issued once, reported as JSON, and can be synced again", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" }, { workspace_id: OTHER, user_id: STRANGER, role: "owner" });
  memory.rows("agents").push({ ...person() });

  const first = await issueSelfTask({ userId: USER, workspaceId: WS, agentId: CLAUDE, template: "system_capability_sync" });
  assert.equal(first.created, true);
  const again = await issueSelfTask({ userId: USER, workspaceId: WS, agentId: CLAUDE, template: "system_capability_sync" });
  assert.equal(again.created, false);
  assert.equal(again.task.id, first.task.id);
  await assert.rejects(() => issueSelfTask({ userId: STRANGER, workspaceId: WS, agentId: CLAUDE, template: "system_capability_sync" }), (error: unknown) => error instanceof HubError && error.status === 404);

  const listed = await hub.listMyTasks(person());
  const item = listed.find((task) => task.id === first.task.id) as { kind?: string } | undefined;
  assert.equal(item?.kind, "system_capability_sync");
  await hub.claimTask(person(), { task_id: first.task.id });
  await assert.rejects(() => storeCapabilityReport(person(), first.task.id, { schema_version: 1 }), /not valid/);
  const stored = await storeCapabilityReport(person(), first.task.id, catalogue());
  assert.equal(stored.status, "done");
  assert.equal(memory.rows("agent_capability_snapshots").length, 1);
  assert.equal(memory.rows("tasks").find((row) => row.id === first.task.id)?.status, "done");
  assert.equal(memory.rows("tasks").find((row) => row.id === first.task.id)?.completed_by_agent_id, CLAUDE);
  assert.equal(memory.rows("activity").filter((row) => row.task_id === first.task.id && row.event === "completed" && row.agent_id === CLAUDE).length, 1);

  const next = await issueSelfTask({ userId: USER, workspaceId: WS, agentId: CLAUDE, template: "system_capability_sync" });
  assert.equal(next.created, true);
  await hub.claimTask(person(), { task_id: next.task.id });
  await hub.completeTask(person(), { task_id: next.task.id, summary: JSON.stringify(catalogue()) });
  assert.equal(memory.rows("agent_capability_snapshots").length, 2);
  assert.equal(memory.rows("tasks").find((row) => row.id === next.task.id)?.completed_by_agent_id, CLAUDE);
  assert.equal(memory.rows("activity").filter((row) => row.task_id === next.task.id && row.event === "completed" && row.agent_id === CLAUDE).length, 1);

  assert.throws(() => parseCapabilityReport({ ...catalogue(), notes: "x".repeat(300_000) }), /256KB/);
});

after(() => setDbForTests(null));
