import assert from "node:assert/strict";
import { after, test } from "node:test";
import { authenticateAgent, hashKey, loadAgentForGrant } from "../src/auth.js";
import { setDbForTests } from "../src/db.js";
import { handleMcp } from "../src/mcp.js";
import { runTool } from "../src/tools.js";
import type { Agent } from "../src/types.js";
import { createOAuthProvider } from "../src/worker.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const CLAUDE = "33333333-3333-4333-8333-333333333333";
const TASK = "44444444-4444-4444-8444-444444444444";
const SENTINEL = "2020-01-01T00:00:00.000Z";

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

function agentRow(memory: MemoryDb) {
  return memory.rows("agents").find((row) => row.id === CLAUDE);
}

async function protocol(method: string, params?: Record<string, unknown>) {
  const request = new Request("https://hub.example/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(8000),
  });
  await handleMcp(request, person());
}

test("protocol traffic does not move activity, and a check-in matches Analytics", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  memory.rows("agents").push({ ...person(), api_key_hash: hashKey("ah_test"), last_seen_at: SENTINEL, last_check_in_at: SENTINEL });
  memory.rows("tasks").push({
    id: TASK,
    workspace_id: WS,
    title: "Write the note",
    brief: "A short note.",
    status: "queued",
    priority: 1,
    is_human: false,
    assignee_agent_id: null,
    claimed_by: null,
    input_artifact_ids: [],
  });

  const authed = await authenticateAgent(new Request("https://hub.example/mcp", { headers: { authorization: "Bearer ah_test" } }));
  assert.equal(authed instanceof Response, false);
  assert.equal(agentRow(memory)?.last_seen_at, SENTINEL);
  assert.equal(agentRow(memory)?.last_check_in_at, SENTINEL);

  const granted = await loadAgentForGrant({ agentId: CLAUDE, workspaceId: WS, userId: USER });
  assert.equal(granted?.id, CLAUDE);
  assert.equal(agentRow(memory)?.last_seen_at, SENTINEL);

  for (const method of ["initialize", "tools/list", "ping"]) {
    try {
      await protocol(method, method === "initialize" ? { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "0" } } : {});
    } catch {
      // A protocol error is still not a tool call.
    }
    assert.equal(agentRow(memory)?.last_seen_at, SENTINEL, method);
    assert.equal(agentRow(memory)?.last_check_in_at, SENTINEL, method);
  }

  const provider = createOAuthProvider("https://hub.example");
  try {
    await provider.fetch(
      new Request("https://hub.example/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "grant_type=refresh_token&refresh_token=not-a-token&client_id=https://claude.ai",
      }),
      {} as unknown as Env,
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    );
  } catch {
    // A rejected refresh must not write a clock.
  }
  assert.equal(agentRow(memory)?.last_seen_at, SENTINEL);
  assert.equal(agentRow(memory)?.last_check_in_at, SENTINEL);
  assert.equal(memory.rows("agent_check_ins").length, 0);

  await runTool(person(), "list_my_tasks", {});
  const visit = memory.rows("agent_check_ins").find((row) => row.agent_id === CLAUDE);
  assert.ok(visit?.checked_in_at);
  assert.equal(agentRow(memory)?.last_check_in_at, visit?.checked_in_at);
  assert.equal(agentRow(memory)?.last_seen_at, visit?.checked_in_at);
  const checkIn = String(visit?.checked_in_at);
  assert.notEqual(checkIn, SENTINEL);

  agentRow(memory)!.last_seen_at = SENTINEL;
  await runTool(person(), "claim_task", { task_id: TASK });
  assert.notEqual(agentRow(memory)?.last_seen_at, SENTINEL);
  assert.equal(agentRow(memory)?.last_check_in_at, checkIn);
  assert.equal(memory.rows("agent_check_ins").length, 1);
  const latest = memory.rows("agent_check_ins").map((row) => String(row.checked_in_at)).sort().at(-1);
  assert.equal(agentRow(memory)?.last_check_in_at, latest);
});

after(() => setDbForTests(null));
