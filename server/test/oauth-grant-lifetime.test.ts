import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { after, test } from "node:test";
import { OAuthProvider, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { app } from "../src/app.js";
import { setDbForTests } from "../src/db.js";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  CLIENT_REGISTRATION_TTL_SECONDS,
  createOAuthProvider,
  REFRESH_TOKEN_IDLE_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
} from "../src/worker.js";
import { MemoryDb } from "./memory-db.js";
import { MemoryKv } from "./memory-kv.js";

const DAY = 24 * 60 * 60;
const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "33333333-3333-4333-8333-333333333333";
const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const IDENTITY = "55555555-5555-4555-8555-555555555555";
const REDIRECT = "http://127.0.0.1:9876/callback";
const START_MS = Date.parse("2026-01-01T00:00:00.000Z");

const realNow = Date.now;
let nowMs = START_MS;
Date.now = () => nowMs;

after(() => {
  Date.now = realNow;
  setDbForTests(null);
});

function advance(seconds: number): void {
  nowMs += seconds * 1000;
}

function ctx(): ExecutionContext {
  return { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
}

function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

function seedAgent(memory: MemoryDb, active = true): void {
  memory.rows("agents").push({
    id: AGENT,
    workspace_id: WS,
    slug: "claude",
    name: "Claude",
    provider: "anthropic",
    model: null,
    mode: "connected",
    capabilities: ["editing"],
    system_prompt: null,
    is_active: active,
    created_by: USER,
    owner_user_id: USER,
    oauth_client_id: null,
    avatar_url: null,
    avatar_source: null,
    icon_key: null,
    client_uri: null,
    logo_uri: null,
    website_url: null,
    connection_key: null,
    identity_id: IDENTITY,
  });
  memory.rows("agent_identities").push({
    id: IDENTITY,
    is_active: active,
    created_by: USER,
    home_workspace_id: WS,
  });
}

async function helpersFor(provider: OAuthProvider, env: Env, origin: string): Promise<OAuthHelpers> {
  await provider.fetch(new Request(`${origin}/api/health`), env, ctx());
  const helpers = env.OAUTH_PROVIDER;
  assert.ok(helpers, "OAuth helpers were not injected");
  return helpers;
}

async function registerClient(provider: OAuthProvider, env: Env, origin: string): Promise<string> {
  const response = await provider.fetch(
    new Request(`${origin}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Lifetime Test",
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
    }),
    env,
    ctx(),
  );
  const body = (await response.json()) as { client_id?: string; error?: string };
  assert.equal(response.status, 201, JSON.stringify(body));
  assert.ok(body.client_id);
  return body.client_id;
}

async function authorize(
  helpers: OAuthHelpers,
  origin: string,
  clientId: string,
  challenge: string,
): Promise<string> {
  const request = new Request(
    `${origin}/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(REDIRECT)}&scope=${encodeURIComponent("mcp offline_access")}&state=s&code_challenge=${challenge}&code_challenge_method=S256&resource=${encodeURIComponent(`${origin}/mcp`)}`,
  );
  const parsed = await helpers.parseAuthRequest(request);
  const completed = await helpers.completeAuthorization({
    request: parsed,
    userId: USER,
    metadata: { agentId: AGENT, workspaceId: WS, identityId: IDENTITY },
    scope: ["mcp", "offline_access"],
    props: { agentId: AGENT, workspaceId: WS, userId: USER, identityId: IDENTITY },
    revokeExistingGrants: false,
  });
  const code = new URL(completed.redirectTo).searchParams.get("code");
  assert.ok(code);
  return code;
}

async function exchange(
  provider: OAuthProvider,
  env: Env,
  origin: string,
  clientId: string,
  code: string,
  verifier: string,
): Promise<{ access_token: string; refresh_token: string; expires_in: number }> {
  const response = await provider.fetch(
    new Request(`${origin}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT,
        client_id: clientId,
        code_verifier: verifier,
        resource: `${origin}/mcp`,
      }),
    }),
    env,
    ctx(),
  );
  const body = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.ok(body.access_token && body.refresh_token);
  return { access_token: body.access_token, refresh_token: body.refresh_token, expires_in: body.expires_in ?? 0 };
}

async function refresh(
  provider: OAuthProvider,
  env: Env,
  origin: string,
  clientId: string,
  refreshToken: string,
): Promise<{ status: number; body: { access_token?: string; refresh_token?: string; error?: string; error_description?: string } }> {
  const response = await provider.fetch(
    new Request(`${origin}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: clientId,
        resource: `${origin}/mcp`,
      }),
    }),
    env,
    ctx(),
  );
  return { status: response.status, body: (await response.json()) as { access_token?: string; refresh_token?: string; error?: string; error_description?: string } };
}

async function mcpStatus(provider: OAuthProvider, env: Env, origin: string, accessToken: string): Promise<number> {
  const response = await provider.fetch(
    new Request(`${origin}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "lifetime-test", version: "0" } },
      }),
    }),
    env,
    ctx(),
  );
  return response.status;
}

async function issueConnection(origin: string, provider = createOAuthProvider(origin)) {
  nowMs = START_MS;
  const kv = new MemoryKv();
  const env = { OAUTH_KV: kv } as unknown as Env;
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  seedAgent(memory);
  const helpers = await helpersFor(provider, env, origin);
  const clientId = await registerClient(provider, env, origin);
  const { verifier, challenge } = pkce();
  const code = await authorize(helpers, origin, clientId, challenge);
  const tokens = await exchange(provider, env, origin, clientId, code, verifier);
  return { provider, env, kv, memory, helpers, clientId, tokens };
}

function grantRecord(kv: MemoryKv): Promise<{ expiresAt?: number; createdAt: number } | null> {
  const key = kv.keys().find((name) => name.startsWith("grant:"));
  assert.ok(key);
  return kv.get(key, { type: "json" }) as Promise<{ expiresAt?: number; createdAt: number } | null>;
}

test("configured lifetimes keep access tokens short and slide refresh expiry by 90 days", () => {
  assert.equal(ACCESS_TOKEN_TTL_SECONDS, 3600);
  assert.equal(REFRESH_TOKEN_TTL_SECONDS, 90 * DAY);
  assert.equal(REFRESH_TOKEN_IDLE_TTL_SECONDS, 90 * DAY);
  assert.equal(CLIENT_REGISTRATION_TTL_SECONDS, 180 * DAY);
});

test("a connection refreshed periodically still works well past 90 days from authorization", async () => {
  const origin = "https://oauth-lifetime-active.example";
  const session = await issueConnection(origin);
  assert.equal(session.tokens.expires_in, ACCESS_TOKEN_TTL_SECONDS);
  assert.equal(await mcpStatus(session.provider, session.env, origin, session.tokens.access_token), 200);

  let refreshToken = session.tokens.refresh_token;
  for (let day = 30; day <= 180; day += 30) {
    advance(30 * DAY);
    const refreshed = await refresh(session.provider, session.env, origin, session.clientId, refreshToken);
    assert.equal(refreshed.status, 200, `refresh at day ${day}: ${JSON.stringify(refreshed.body)}`);
    assert.ok(refreshed.body.access_token && refreshed.body.refresh_token);
    assert.notEqual(refreshed.body.refresh_token, refreshToken);
    refreshToken = refreshed.body.refresh_token;
    assert.equal(await mcpStatus(session.provider, session.env, origin, refreshed.body.access_token), 200);
  }

  const grant = await grantRecord(session.kv);
  assert.ok(grant?.expiresAt);
  assert.equal(grant.expiresAt, Math.floor(Date.now() / 1000) + REFRESH_TOKEN_IDLE_TTL_SECONDS);
});

test("a new connection that is never refreshed expires after 90 days, not 30", async () => {
  const origin = "https://oauth-lifetime-fresh.example";
  const session = await issueConnection(origin);

  advance(31 * DAY);
  const stillFresh = await refresh(session.provider, session.env, origin, session.clientId, session.tokens.refresh_token);
  assert.equal(stillFresh.status, 200, JSON.stringify(stillFresh.body));

  const idle = await issueConnection(origin);
  advance(90 * DAY + 60);
  const expired = await refresh(idle.provider, idle.env, origin, idle.clientId, idle.tokens.refresh_token);
  assert.equal(expired.status, 400);
  assert.equal(expired.body.error, "invalid_grant");
  assert.match(expired.body.error_description ?? "", /Grant not found|expired/i);
});

test("a connection idle for more than 90 days after its last refresh is rejected", async () => {
  const origin = "https://oauth-lifetime-idle.example";
  const session = await issueConnection(origin);
  advance(10 * DAY);
  const refreshed = await refresh(session.provider, session.env, origin, session.clientId, session.tokens.refresh_token);
  assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
  assert.ok(refreshed.body.refresh_token);

  advance(89 * DAY);
  const stillValid = await refresh(session.provider, session.env, origin, session.clientId, refreshed.body.refresh_token);
  assert.equal(stillValid.status, 200, JSON.stringify(stillValid.body));
  assert.ok(stillValid.body.refresh_token);

  advance(90 * DAY + 60);
  const expired = await refresh(session.provider, session.env, origin, session.clientId, stillValid.body.refresh_token);
  assert.equal(expired.status, 400);
  assert.equal(expired.body.error, "invalid_grant");
});

test("a dynamic client registration outlives a grant that refreshed just before the renewal window", async () => {
  const origin = "https://oauth-lifetime-client.example";
  const session = await issueConnection(origin);
  const clientKey = `client:${session.clientId}`;
  assert.ok(await session.kv.get(clientKey, { type: "json" }));

  advance(89 * DAY);
  const refreshed = await refresh(session.provider, session.env, origin, session.clientId, session.tokens.refresh_token);
  assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
  assert.ok(refreshed.body.refresh_token);

  advance(80 * DAY);
  assert.ok(await session.kv.get(clientKey, { type: "json" }), "client registration expired while the grant was still valid");
  const later = await refresh(session.provider, session.env, origin, session.clientId, refreshed.body.refresh_token);
  assert.equal(later.status, 200, JSON.stringify(later.body));
});

test("an existing 30-day grant picks up the sliding 90-day expiry on its next refresh", async () => {
  const origin = "https://oauth-lifetime-legacy.example";
  nowMs = START_MS;
  const kv = new MemoryKv();
  const env = { OAUTH_KV: kv } as unknown as Env;
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  seedAgent(memory);

  const legacy = new OAuthProvider({
    apiRoute: "/mcp",
    apiHandler: { fetch: async () => new Response("ok") },
    defaultHandler: { fetch: (request, requestEnv, requestCtx) => app.fetch(request, requestEnv, requestCtx) },
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/token",
    clientRegistrationEndpoint: "/register",
    scopesSupported: ["mcp", "offline_access"],
    requiredScopes: ["mcp"],
    resourceMetadata: {
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      resource_name: "Agent Hub",
    },
    allowPrivateUseRedirectUris: true,
  });

  const helpers = await helpersFor(legacy, env, origin);
  const clientId = await registerClient(legacy, env, origin);
  const { verifier, challenge } = pkce();
  const code = await authorize(helpers, origin, clientId, challenge);
  const tokens = await exchange(legacy, env, origin, clientId, code, verifier);
  const issued = await grantRecord(kv);
  assert.equal(issued?.expiresAt, Math.floor(START_MS / 1000) + 30 * DAY);

  advance(20 * DAY);
  const current = createOAuthProvider(origin);
  const refreshed = await refresh(current, env, origin, clientId, tokens.refresh_token);
  assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
  const slid = await grantRecord(kv);
  assert.equal(slid?.expiresAt, Math.floor(Date.now() / 1000) + REFRESH_TOKEN_IDLE_TTL_SECONDS);

  advance(40 * DAY);
  assert.ok(refreshed.body.refresh_token);
  const later = await refresh(current, env, origin, clientId, refreshed.body.refresh_token);
  assert.equal(later.status, 200, JSON.stringify(later.body));
});

test("revoking a grant and deactivating the agent both cut access immediately", async () => {
  const origin = "https://oauth-lifetime-revoke.example";
  const session = await issueConnection(origin);
  assert.equal(await mcpStatus(session.provider, session.env, origin, session.tokens.access_token), 200);

  const grants = await session.helpers.listUserGrants(USER);
  assert.equal(grants.items.length, 1);
  await session.helpers.revokeGrant(grants.items[0].id, USER);

  assert.equal(await mcpStatus(session.provider, session.env, origin, session.tokens.access_token), 401);
  const revoked = await refresh(session.provider, session.env, origin, session.clientId, session.tokens.refresh_token);
  assert.equal(revoked.status, 400);
  assert.equal(revoked.body.error, "invalid_grant");

  const live = await issueConnection(origin);
  assert.equal(await mcpStatus(live.provider, live.env, origin, live.tokens.access_token), 200);
  live.memory.rows("agent_identities")[0].is_active = false;
  live.memory.rows("agents")[0].is_active = false;
  assert.equal(await mcpStatus(live.provider, live.env, origin, live.tokens.access_token), 401);
});
