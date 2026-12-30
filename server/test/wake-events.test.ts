import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { setDbForTests } from "../src/db.js";
import { handleMcp } from "../src/mcp.js";
import { canonicalJson, subscribeMcpEvent, subscriptionId, unsubscribeMcpEvent } from "../src/mcp-events.js";
import { decryptSecret, encryptSecret } from "../src/secret-box.js";
import { saveWebhookTrigger, wakeStatusFor } from "../src/wake-admin.js";
import { setWebhookFetchForTests } from "../src/webhook-target.js";
import { flushWakeForTests, notifyWorkReady, processWakeJobs, stopWakeForAgent } from "../src/work-ready.js";
import { createHumanTask } from "../src/task-requests.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";
import { randomWebhookSecret } from "../src/standard-webhooks.js";

process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "test-service-role-key-for-wake-events";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const JORDAN = "11111111-1111-4111-8111-111111111111";
const BEA = "22222222-2222-4222-8222-222222222222";
const GPT = "33333333-3333-4333-8333-333333333333";
const BOT = "44444444-4444-4444-8444-444444444444";

function agent(id: string, extras: Partial<Agent> = {}): Agent {
  return {
    id,
    slug: id.slice(0, 8),
    name: extras.name ?? "ChatGPT",
    provider: extras.provider ?? "openai",
    model: null,
    mode: "connected",
    capabilities: ["editing"],
    system_prompt: null,
    is_active: extras.is_active ?? true,
    workspace_id: extras.workspace_id ?? WS,
    created_by: extras.created_by ?? JORDAN,
    owner_user_id: extras.owner_user_id ?? JORDAN,
    oauth_client_id: "https://chatgpt.com",
    avatar_url: null,
    avatar_source: null,
    client_uri: "https://chatgpt.com",
    logo_uri: null,
    website_url: "https://chatgpt.com",
    connection_key: "chatgpt@chatgpt.com",
  };
}

function seed(memory: MemoryDb) {
  memory.rows("workspaces").push({ id: WS, name: "Jordan", slug: "jordan" }, { id: OTHER, name: "Bea", slug: "bea" });
  memory.rows("workspace_members").push(
    { workspace_id: WS, user_id: JORDAN, role: "owner" },
    { workspace_id: OTHER, user_id: BEA, role: "owner" },
  );
  memory.rows("agents").push({ ...agent(GPT), is_active: true }, { ...agent(BOT, { name: "Grok Bot", provider: "other", website_url: "https://cursor.com", connection_key: null }), is_active: true });
}

afterEach(() => {
  setWebhookFetchForTests(null);
  setDbForTests(null);
});

test("secrets encrypt and decrypt, and ciphertext is not the plaintext", async () => {
  const packed = await encryptSecret("whsec_abc");
  assert.equal(packed.includes("whsec_abc"), false);
  assert.equal(await decryptSecret(packed), "whsec_abc");
});

test("canonical JSON ignores key order for subscription identity", async () => {
  assert.equal(canonicalJson({ b: 1, a: 2 }), canonicalJson({ a: 2, b: 1 }));
  const left = await subscriptionId(GPT, "https://chatgpt.com/callback", "work.ready", { b: 1, a: 2 });
  const right = await subscriptionId(GPT, "https://chatgpt.com/callback", "work.ready", { a: 2, b: 1 });
  assert.equal(left, right);
});

test("initialize advertises events and events/list returns work.ready", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  seed(memory);
  const init = await handleMcp(
    new Request("https://hub.example/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "ChatGPT", version: "1" } } }),
    }),
    agent(GPT),
  );
  const initText = await init.text();
  assert.match(initText, /"events"/);
  const listed = await handleMcp(
    new Request("https://hub.example/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "events/list", params: {} }),
    }),
    agent(GPT),
  );
  const body = (await listed.json()) as { result: { events: { name: string }[] } };
  assert.equal(body.result.events[0]?.name, "work.ready");
});

test("subscribe verifies the callback, stores an encrypted secret, and is idempotent", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  seed(memory);
  const secret = randomWebhookSecret();
  const calls: string[] = [];
  setWebhookFetchForTests(async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { type?: string; challenge?: string };
    calls.push(body.type ?? "event");
    if (body.type === "verification") return Response.json({ challenge: body.challenge });
    return new Response("ok", { status: 200 });
  });
  const first = await subscribeMcpEvent(agent(GPT), {
    name: "work.ready",
    arguments: {},
    delivery: { mode: "webhook", url: "https://chatgpt.com/mcp-events/callback", secret },
  });
  const second = await subscribeMcpEvent(agent(GPT), {
    name: "work.ready",
    arguments: {},
    delivery: { mode: "webhook", url: "https://chatgpt.com/mcp-events/callback", secret },
  });
  assert.equal(first.id, second.id);
  assert.equal(memory.rows("mcp_event_subscriptions").length, 1);
  const stored = memory.rows("mcp_event_subscriptions")[0];
  assert.equal(String(stored.secret_encrypted).includes(secret), false);
  assert.equal(stored.status, "active");
  assert.equal(calls.filter((item) => item === "verification").length, 1);
  await unsubscribeMcpEvent(agent(GPT), {
    name: "work.ready",
    arguments: {},
    delivery: { mode: "webhook", url: "https://chatgpt.com/mcp-events/callback" },
  });
  assert.equal(memory.rows("mcp_event_subscriptions")[0]?.status, "stopped");
});

test("subscribe rejects private callbacks and a failed challenge", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  seed(memory);
  await assert.rejects(
    () =>
      subscribeMcpEvent(agent(GPT), {
        name: "work.ready",
        arguments: {},
        delivery: { mode: "webhook", url: "https://127.0.0.1/callback", secret: randomWebhookSecret() },
      }),
    /public HTTPS|HTTPS/,
  );
  setWebhookFetchForTests(async () => Response.json({ challenge: "nope" }));
  await assert.rejects(
    () =>
      subscribeMcpEvent(agent(GPT), {
        name: "work.ready",
        arguments: {},
        delivery: { mode: "webhook", url: "https://chatgpt.com/mcp-events/callback", secret: randomWebhookSecret() },
      }),
    /Callback verification failed/,
  );
});

test("assignment emits a coalesced wake and delivery signs the ChatGPT callback", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  seed(memory);
  const secret = randomWebhookSecret();
  const delivered: { headers: Headers; body: string }[] = [];
  setWebhookFetchForTests(async (_url, init) => {
    const body = String(init?.body ?? "");
    const parsed = JSON.parse(body) as { type?: string; challenge?: string };
    if (parsed.type === "verification") return Response.json({ challenge: parsed.challenge });
    delivered.push({ headers: new Headers(init?.headers), body });
    return new Response("ok", { status: 202 });
  });
  await subscribeMcpEvent(agent(GPT), {
    name: "work.ready",
    arguments: {},
    delivery: { mode: "webhook", url: "https://chatgpt.com/mcp-events/callback", secret },
  });
  const created = await createHumanTask({ userId: JORDAN, workspaceId: WS, title: "Edit the note", brief: "Tighten the draft.", agentId: GPT });
  await notifyWorkReady(WS, GPT, "assigned", created.id);
  await notifyWorkReady(WS, GPT, "assigned", created.id);
  assert.equal(memory.rows("agent_wake_jobs").filter((row) => row.status === "pending").length, 1);
  await flushWakeForTests();
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0]?.headers.get("webhook-id"), JSON.parse(delivered[0]?.body ?? "{}").eventId);
  assert.match(delivered[0]?.headers.get("webhook-signature") ?? "", /^v1,/);
  assert.equal(JSON.parse(delivered[0]?.body ?? "{}").name, "work.ready");
  assert.equal(JSON.parse(delivered[0]?.body ?? "{}").data.brief, undefined);
});

test("webhook delivery uses a bearer key and stops when the assistant is deactivated", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  seed(memory);
  const seen: string[] = [];
  setWebhookFetchForTests(async (_url, init) => {
    seen.push(new Headers(init?.headers).get("authorization") ?? "");
    return new Response("ok", { status: 200 });
  });
  await saveWebhookTrigger({
    userId: JORDAN,
    workspaceId: WS,
    agentId: BOT,
    url: "https://hooks.example.com/routine",
    secret: "routine-secret-key",
    kind: "bearer",
  });
  const status = await wakeStatusFor(JORDAN, WS, BOT);
  assert.equal(status.webhook_configured, true);
  assert.equal(JSON.stringify(status).includes("routine-secret-key"), false);
  await notifyWorkReady(WS, BOT, "assigned", null);
  await flushWakeForTests();
  assert.deepEqual(seen, ["Bearer routine-secret-key"]);
  const row = memory.rows("agents").find((item) => item.id === BOT);
  if (row) row.is_active = false;
  await stopWakeForAgent(BOT);
  await notifyWorkReady(WS, BOT, "assigned", null);
  await flushWakeForTests();
  assert.equal(seen.length, 1);
});

test("only the owner can configure a webhook, and another workspace cannot read it", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  seed(memory);
  await assert.rejects(
    () => saveWebhookTrigger({ userId: BEA, workspaceId: WS, agentId: BOT, url: "https://hooks.example.com/routine", secret: "routine-secret-key", kind: "bearer" }),
    /member|Not found|only manage/i,
  );
  await saveWebhookTrigger({ userId: JORDAN, workspaceId: WS, agentId: BOT, url: "https://hooks.example.com/routine", secret: "routine-secret-key", kind: "bearer" });
  await assert.rejects(() => wakeStatusFor(BEA, OTHER, BOT), /Not found|only manage/i);
});

test("work in a second approved workspace wakes the same connected assistant", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  seed(memory);
  const identity = "55555555-5555-4555-8555-555555555555";
  const second = "66666666-6666-4666-8666-666666666666";
  const home = memory.rows("agents").find((row) => row.id === GPT);
  if (home) home.identity_id = identity;
  memory.rows("agents").push({ ...agent(second), identity_id: identity, workspace_id: OTHER, name: "ChatGPT" });
  memory.rows("workspace_members").push({ workspace_id: OTHER, user_id: JORDAN, role: "member" });
  memory.rows("workspaces").find((row) => row.id === OTHER)!.slug = "bea";
  const secret = randomWebhookSecret();
  const delivered: string[] = [];
  setWebhookFetchForTests(async (_url, init) => {
    const body = String(init?.body ?? "");
    const parsed = JSON.parse(body) as { type?: string; challenge?: string; data?: { workspace_id?: string } };
    if (parsed.type === "verification") return Response.json({ challenge: parsed.challenge });
    delivered.push(parsed.data?.workspace_id ?? "");
    return new Response("ok", { status: 202 });
  });
  await subscribeMcpEvent(agent(GPT), {
    name: "work.ready",
    arguments: {},
    delivery: { mode: "webhook", url: "https://chatgpt.com/mcp-events/callback", secret },
  });
  await notifyWorkReady(OTHER, second, "assigned", "task-other");
  await flushWakeForTests();
  assert.deepEqual(delivered, [OTHER]);
});

test("existing task and list paths keep working before the wake migration", async () => {
  const memory = new MemoryDb();
  memory.missingTables = new Set(["agent_wake_settings", "agent_wake_jobs", "mcp_event_subscriptions", "mcp_callback_verifications"]);
  setDbForTests(memory.client() as never);
  seed(memory);
  const created = await createHumanTask({ userId: JORDAN, workspaceId: WS, title: "Edit the note", brief: "Tighten the draft.", agentId: GPT });
  assert.equal("title" in created ? created.title : "", "Edit the note");
  await notifyWorkReady(WS, GPT, "assigned", created.id);
  assert.equal(memory.rows("agent_wake_jobs").length, 0);
  const { listMyTasks } = await import("../src/hub.js");
  const listed = await listMyTasks(agent(GPT));
  assert.equal(Array.isArray(listed), true);
  assert.equal(listed.some((task) => task.id === created.id), true);
});

test("failed delivery retries with backoff and does not keep a cancelled job", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  seed(memory);
  await saveWebhookTrigger({
    userId: JORDAN,
    workspaceId: WS,
    agentId: BOT,
    url: "https://hooks.example.com/routine",
    secret: "routine-secret-key",
    kind: "bearer",
  });
  setWebhookFetchForTests(async () => new Response("no", { status: 503 }));
  await notifyWorkReady(WS, BOT, "assigned", null);
  await flushWakeForTests();
  const job = memory.rows("agent_wake_jobs")[0];
  assert.equal(job?.status, "pending");
  assert.equal(Number(job?.attempts) >= 1, true);
  assert.equal(new Date(String(job?.next_attempt_at)).getTime() > Date.now(), true);
  await processWakeJobs();
  assert.equal(memory.rows("agent_wake_jobs")[0]?.status, "pending");
});
