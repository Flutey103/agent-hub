import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mergeDuplicateAgents, registerConnectedAgent } from "../src/agents-admin.js";
import { connectionKey } from "../src/connection.js";
import { HubError, setDbForTests } from "../src/db.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const OLDEST = "33333333-3333-4333-8333-333333333333";
const UPLOAD = "44444444-4444-4444-8444-444444444444";
const NEWER = "55555555-5555-4555-8555-555555555555";

test("connection key uses the client name and public host, not the client id", () => {
  assert.equal(
    connectionKey({
      clientName: "ChatGPT",
      clientId: "11111111-1111-4111-8111-111111111111",
      clientUri: "https://www.chatgpt.com/apps",
      redirectUris: ["http://127.0.0.1/callback"],
    }),
    "chatgpt@chatgpt.com",
  );
  assert.equal(connectionKey({ clientName: "Chat GPT", clientId: "https://chatgpt.com/oauth/client.json" }), "chatgpt@chatgpt.com");
  assert.equal(connectionKey({ clientName: "ChatGPT", clientId: "fresh-dcr-id", redirectUris: ["http://localhost/cb"] }), null);
});

test("a second approval refreshes the same agent and keeps an uploaded avatar", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
  const first = await registerConnectedAgent({
    userId: USER,
    workspaceId: WS,
    name: "ChatGPT",
    clientId: "client-one",
    clientName: "ChatGPT",
    clientUri: "https://chatgpt.com",
    redirectUris: ["https://chatgpt.com/callback"],
  });
  assert.equal(first.reconnected, false);
  memory.rows("agents")[0].avatar_source = "upload";
  memory.rows("agents")[0].avatar_url = `/api/agents/${first.agent.id}/avatar?v=aaaa`;
  const slug = first.agent.slug;

  const second = await registerConnectedAgent({
    userId: USER,
    workspaceId: WS,
    name: "ChatGPT",
    preset: "research",
    clientId: "client-two",
    clientName: "ChatGPT",
    clientUri: "https://chatgpt.com/apps",
    redirectUris: ["https://chatgpt.com/callback2"],
  });
  assert.equal(second.reconnected, true);
  assert.equal(second.agent.id, first.agent.id);
  assert.equal(second.agent.slug, slug);
  assert.equal(second.agent.oauth_client_id, "client-two");
  assert.equal(second.agent.avatar_source, "upload");
  assert.equal(second.agent.avatar_url, `/api/agents/${first.agent.id}/avatar?v=aaaa`);
  assert.equal(second.agent.connection_key, "chatgpt@chatgpt.com");
  assert.equal(memory.rows("agents").length, 1);
  assert.ok(second.agent.capabilities.includes("web-research"));
  assert.equal(memory.rows("agents")[0].last_seen_at ?? null, null);
});

test("merge keeps the uploaded avatar, re-points work, and deletes the other rows", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "member" }, { workspace_id: WS, user_id: OTHER, role: "admin" });
  memory.rows("agents").push(
    {
      id: OLDEST,
      workspace_id: WS,
      slug: "chatgpt-old",
      name: "ChatGPT",
      created_by: USER,
      oauth_client_id: "old-client",
      client_uri: "https://chatgpt.com",
      website_url: "https://chatgpt.com",
      connection_key: null,
      avatar_source: null,
      avatar_url: null,
      created_at: "2026-01-01T00:00:00.000Z",
    },
    {
      id: UPLOAD,
      workspace_id: WS,
      slug: "chatgpt-upload",
      name: "ChatGPT",
      created_by: USER,
      oauth_client_id: "upload-client",
      client_uri: "https://chatgpt.com",
      website_url: "https://chatgpt.com",
      connection_key: "chatgpt@chatgpt.com",
      avatar_source: "upload",
      avatar_url: `/api/agents/${UPLOAD}/avatar?v=bbbb`,
      created_at: "2026-02-01T00:00:00.000Z",
    },
    {
      id: NEWER,
      workspace_id: WS,
      slug: "chatgpt-new",
      name: "ChatGPT",
      created_by: USER,
      oauth_client_id: "new-client",
      client_uri: "https://www.chatgpt.com",
      website_url: null,
      connection_key: null,
      avatar_source: "fetch",
      avatar_url: `/api/agents/${NEWER}/avatar?v=cccc`,
      created_at: "2026-03-01T00:00:00.000Z",
    },
    {
      id: "66666666-6666-4666-8666-666666666666",
      workspace_id: WS,
      slug: "keyed-chatgpt",
      name: "ChatGPT",
      created_by: USER,
      oauth_client_id: null,
      connection_key: null,
      client_uri: null,
      website_url: "https://chatgpt.com",
      avatar_source: null,
      created_at: "2026-01-02T00:00:00.000Z",
    },
  );
  memory.rows("tasks").push({ id: "task-1", workspace_id: WS, assignee_agent_id: NEWER, claimed_by: OLDEST, created_by_agent: NEWER, title: "Draft" });
  memory.rows("artifacts").push({ id: "art-1", workspace_id: WS, created_by_agent: NEWER });
  memory.rows("facts").push({ id: "fact-1", workspace_id: WS, recorded_by: OLDEST });
  memory.rows("handoff_notes").push({ id: "note-1", workspace_id: WS, agent_id: NEWER });
  memory.rows("activity").push({ id: 1, workspace_id: WS, agent_id: OLDEST });
  memory.rows("tool_calls").push({ id: 1, workspace_id: WS, agent_id: NEWER });
  memory.rows("loops").push({ id: "loop-1", workspace_id: WS, stages: [{ name: "Write", agent: "chatgpt-new" }, { name: "Keep", agent: "keyed-chatgpt" }] });
  const removedAvatars: string[] = [];

  await assert.rejects(
    () => mergeDuplicateAgents({ userId: USER, workspaceId: WS, deleteAvatar: async () => {} }),
    (error: unknown) => error instanceof HubError && error.status === 403,
  );
  const result = await mergeDuplicateAgents({
    userId: OTHER,
    workspaceId: WS,
    deleteAvatar: async (agentId) => {
      removedAvatars.push(agentId);
    },
  });
  assert.deepEqual(result.kept, [UPLOAD]);
  assert.deepEqual(result.deleted.sort(), [OLDEST, NEWER].sort());
  assert.equal(memory.rows("agents").some((row) => row.id === UPLOAD), true);
  assert.equal(memory.rows("agents").some((row) => row.id === OLDEST || row.id === NEWER), false);
  assert.equal(memory.rows("agents").find((row) => row.id === UPLOAD)?.avatar_url, `/api/agents/${UPLOAD}/avatar?v=bbbb`);
  assert.equal(memory.rows("agents").find((row) => row.id === "66666666-6666-4666-8666-666666666666")?.slug, "keyed-chatgpt");
  const task = memory.rows("tasks")[0];
  assert.equal(task.assignee_agent_id, UPLOAD);
  assert.equal(task.claimed_by, UPLOAD);
  assert.equal(task.created_by_agent, UPLOAD);
  assert.equal(memory.rows("artifacts")[0].created_by_agent, UPLOAD);
  assert.equal(memory.rows("facts")[0].recorded_by, UPLOAD);
  assert.equal(memory.rows("handoff_notes")[0].agent_id, UPLOAD);
  assert.equal(memory.rows("activity")[0].agent_id, UPLOAD);
  assert.equal(memory.rows("tool_calls")[0].agent_id, UPLOAD);
  assert.deepEqual(memory.rows("loops")[0].stages, [
    { name: "Write", agent: "chatgpt-upload" },
    { name: "Keep", agent: "keyed-chatgpt" },
  ]);
  assert.deepEqual(removedAvatars.sort(), [OLDEST, NEWER].sort());
  assert.equal(memory.rows("tasks").length, 1);
});

after(() => setDbForTests(null));
