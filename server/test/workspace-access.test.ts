import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setDbForTests } from "../src/db.js";
import { runTool } from "../src/tools.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WS_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const WS_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const WS_D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const USER = "11111111-1111-4111-8111-111111111111";
const IDENTITY = "99999999-9999-4999-8999-999999999999";
const AGENT_A = "33333333-3333-4333-8333-333333333333";
const AGENT_B = "44444444-4444-4444-8444-444444444444";

function agent(id: string, workspaceId: string, slug: string): Agent {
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
    workspace_id: workspaceId,
    created_by: USER,
    oauth_client_id: null,
    avatar_url: null,
    avatar_source: null,
    client_uri: null,
    logo_uri: null,
    website_url: null,
    connection_key: "claude@claude.ai",
    identity_id: IDENTITY,
  };
}

test("a product connection can use only approved workspaces the person still belongs to", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  const home = agent(AGENT_A, WS_A, "claude");
  const acme = agent(AGENT_B, WS_B, "claude-acme");
  memory.rows("agent_identities").push({
    id: IDENTITY,
    created_by: USER,
    is_active: true,
    home_workspace_id: WS_A,
    name: "Claude",
  });
  memory.rows("agents").push({ ...home }, { ...acme });
  memory.rows("workspaces").push(
    { id: WS_A, slug: "personal", name: "Personal" },
    { id: WS_B, slug: "acme", name: "Acme" },
    { id: WS_C, slug: "left", name: "Left" },
    { id: WS_D, slug: "waiting", name: "Waiting" },
  );
  memory.rows("workspace_members").push(
    { workspace_id: WS_A, user_id: USER, role: "owner" },
    { workspace_id: WS_B, user_id: USER, role: "member" },
    { workspace_id: WS_D, user_id: USER, role: "member" },
  );
  memory.rows("agent_workspace_access").push(
    { id: "access-a", identity_id: IDENTITY, workspace_id: WS_A, status: "approved", agent_id: AGENT_A },
    { id: "access-b", identity_id: IDENTITY, workspace_id: WS_B, status: "approved", agent_id: AGENT_B },
    { id: "access-left", identity_id: IDENTITY, workspace_id: WS_C, status: "approved", agent_id: null },
    { id: "access-pending", identity_id: IDENTITY, workspace_id: WS_D, status: "pending", agent_id: null },
  );
  memory.rows("tasks").push(
    { id: "task-a", workspace_id: WS_A, title: "Secret personal brief", brief: "do not mix", status: "queued", is_human: false, assignee_capability: "editing", input_artifact_ids: [], output_artifact_ids: [], priority: 1 },
    { id: "task-b", workspace_id: WS_B, title: "Secret acme brief", brief: "do not mix", status: "queued", is_human: false, assignee_capability: "editing", input_artifact_ids: [], output_artifact_ids: [], priority: 1 },
    { id: "task-b2", workspace_id: WS_B, title: "Second acme brief", brief: "do not mix", status: "claimed", is_human: false, assignee_capability: "editing", input_artifact_ids: [], output_artifact_ids: [], priority: 1 },
  );

  const counts = (await runTool(home, "list_my_tasks", {})) as { needs_workspace: boolean; workspaces: { slug: string; task_count: number }[] };
  assert.equal(counts.needs_workspace, true);
  assert.deepEqual(
    counts.workspaces.map((workspace) => ({ slug: workspace.slug, task_count: workspace.task_count })),
    [
      { slug: "personal", task_count: 1 },
      { slug: "acme", task_count: 2 },
    ],
  );
  const dumped = JSON.stringify(counts);
  assert.equal(dumped.includes("Secret"), false);
  assert.equal(dumped.includes("brief"), false);

  const listed = (await runTool(home, "list_accessible_workspaces", {})) as {
    approved: { slug: string; home: boolean }[];
    pending: { slug: string }[];
  };
  assert.deepEqual(listed.approved.map((workspace) => workspace.slug), ["personal", "acme"]);
  assert.equal(listed.approved.find((workspace) => workspace.slug === "personal")?.home, true);
  assert.deepEqual(listed.pending.map((workspace) => workspace.slug), ["waiting"]);

  await assert.rejects(() => runTool(home, "list_my_tasks", { workspace: WS_B }), /not an id/);
  await assert.rejects(() => runTool(home, "list_my_tasks", { workspace: "left" }), /not approved/);
  await assert.rejects(() => runTool(home, "claim_task", { task_id: "task-a" }), /Pass workspace/);

  const personal = (await runTool(home, "list_my_tasks", { workspace: "personal" })) as { items: { title: string }[]; workspace: { slug: string } };
  assert.equal(personal.workspace.slug, "personal");
  assert.equal(personal.items.length, 1);
  assert.equal(personal.items[0].title, "Secret personal brief");
  assert.equal(JSON.stringify(personal.items).includes("acme"), false);

  memory.rows("workspace_members").splice(1, 1);
  const afterLeave = (await runTool(home, "list_accessible_workspaces", {})) as { approved: { slug: string }[] };
  assert.deepEqual(afterLeave.approved.map((workspace) => workspace.slug), ["personal"]);

  memory.rows("agents")[0].is_active = false;
  await assert.rejects(() => runTool(home, "list_my_tasks", {}), /deactivated in this workspace/);
  assert.equal(memory.rows("agent_identities")[0].is_active, true);
});

after(() => setDbForTests(null));
