import assert from "node:assert/strict";
import { after, test } from "node:test";
import { issueDesignShare, saveDesignSystem, upsertDesignSystem } from "../src/design-systems.js";
import { setDbForTests, HubError } from "../src/db.js";
import type { Agent } from "../src/types.js";
import { starterTokens } from "../../shared/design-tokens.js";
import { contrastRatio } from "../../shared/design-tokens.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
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

test("a design system is saved, shared once, and stored again by the agent", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
  memory.rows("agents").push({ ...person() });
  assert.ok(contrastRatio("#000000", "#ffffff") > 20);

  const saved = await saveDesignSystem({ userId: USER, workspaceId: WS, name: "Northwind", payload: starterTokens() });
  assert.equal(saved.version, 1);
  const again = await saveDesignSystem({ userId: USER, workspaceId: WS, id: saved.id, name: "Northwind", payload: starterTokens(), merge: true });
  assert.equal(again.version, 2);
  await assert.rejects(() => saveDesignSystem({ userId: STRANGER, workspaceId: WS, name: "Northwind", payload: starterTokens() }), (error: unknown) => error instanceof HubError && error.status === 404);
  await assert.rejects(() => saveDesignSystem({ userId: USER, workspaceId: WS, name: "Northwind", payload: { schema_version: 1 } }), /not valid/);

  const first = await issueDesignShare({ userId: USER, workspaceId: WS, agentId: CLAUDE });
  assert.equal(first.created, true);
  const second = await issueDesignShare({ userId: USER, workspaceId: WS, agentId: CLAUDE });
  assert.equal(second.created, false);
  assert.equal(second.task.id, first.task.id);

  memory.rows("tasks")[0].status = "claimed";
  memory.rows("tasks")[0].claimed_by = CLAUDE;
  const stored = await upsertDesignSystem(person(), { taskId: first.task.id, id: saved.id, name: "Northwind", payload: starterTokens() });
  assert.equal(stored.status, "done");
  assert.equal(memory.rows("tasks")[0].status, "done");
  assert.equal(memory.rows("tasks")[0].completed_by_agent_id, CLAUDE);
  assert.equal(memory.rows("activity").find((row) => row.event === "completed")?.agent_id, CLAUDE);
  assert.equal(memory.rows("design_system_versions").length, 3);
});

after(() => setDbForTests(null));
