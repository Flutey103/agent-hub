import { WORK_READY_EVENT } from "../../shared/wake-guide.js";
import { db } from "./db.js";
import { decryptSecret, encryptSecret } from "./secret-box.js";
import { decodeWebhookSecret, randomChallenge, signStandardWebhook, timingSafeEqual } from "./standard-webhooks.js";
import { assertPublicHttpsCallback, postWebhook } from "./webhook-target.js";
import type { Agent } from "./types.js";

export const MCP_EVENT_ERROR = {
  callback: -32015,
  invalid: -32602,
} as const;

const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MIN_TTL_MS = 60 * 60 * 1000;
const VERIFY_CACHE_MS = 60 * 60 * 1000;
const ROTATION_MS = 5 * 60 * 1000;

export const WORK_READY_DEFINITION = {
  name: WORK_READY_EVENT,
  description: "Work is ready for this connected assistant. Call list_my_tasks to see it. The event does not include the task body.",
  delivery: ["webhook"],
  inputSchema: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
  payloadSchema: {
    type: "object",
    properties: {
      workspace_id: { type: "string" },
      workspace: { type: ["string", "null"] },
      agent_id: { type: "string" },
      reason: { type: "string" },
      task_id: { type: ["string", "null"] },
    },
    required: ["workspace_id", "agent_id", "reason"],
    additionalProperties: false,
  },
};

export class McpEventsError extends Error {
  readonly code: number;
  readonly data?: Record<string, unknown>;
  constructor(code: number, message: string, data?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

function missingTable(message: string | undefined): boolean {
  return Boolean(message && /does not exist|schema cache|Could not find the table/i.test(message));
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
}

export async function subscriptionId(agentId: string, callbackUrl: string, eventName: string, args: unknown): Promise<string> {
  const material = `${agentId}|${callbackUrl}|${eventName}|${canonicalJson(args ?? {})}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `sub_${hex.slice(0, 32)}`;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function grantedExpiry(ttlMs: unknown): { expiresAt: string | null; refreshBefore: string | null } {
  if (ttlMs === null) {
    const expires = new Date(Date.now() + DEFAULT_TTL_MS);
    return { expiresAt: expires.toISOString(), refreshBefore: new Date(expires.getTime() - 60 * 60 * 1000).toISOString() };
  }
  const requested = typeof ttlMs === "number" && Number.isFinite(ttlMs) ? ttlMs : DEFAULT_TTL_MS;
  const lifetime = Math.min(DEFAULT_TTL_MS, Math.max(MIN_TTL_MS, requested));
  const expires = new Date(Date.now() + lifetime);
  return { expiresAt: expires.toISOString(), refreshBefore: new Date(expires.getTime() - Math.min(60 * 60 * 1000, lifetime / 4)).toISOString() };
}

async function verifyCallback(agent: Agent, subscription: string, url: string, secret: string): Promise<void> {
  const cached = await db
    .from("mcp_callback_verifications")
    .select("verified_at")
    .eq("agent_id", agent.id)
    .eq("callback_url", url)
    .maybeSingle();
  if (!cached.error && cached.data) {
    const at = new Date(String((cached.data as { verified_at: string }).verified_at)).getTime();
    if (Number.isFinite(at) && Date.now() - at < VERIFY_CACHE_MS) return;
  }
  const challenge = randomChallenge();
  const body = JSON.stringify({ type: "verification", challenge });
  const webhookId = `msg_verification_${crypto.randomUUID().replace(/-/g, "")}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  let response: Response;
  try {
    response = await postWebhook(url, body, {
      "content-type": "application/json",
      "webhook-id": webhookId,
      "webhook-timestamp": timestamp,
      "webhook-signature": await signStandardWebhook(secret, webhookId, timestamp, body),
      "X-MCP-Subscription-Id": subscription,
    });
  } catch (error) {
    const reason = error instanceof Error && /timeout|abort/i.test(error.message) ? "timeout" : "challenge_failed";
    throw new McpEventsError(MCP_EVENT_ERROR.callback, "Callback verification failed", { reason });
  }
  if (!response.ok) throw new McpEventsError(MCP_EVENT_ERROR.callback, "Callback verification failed", { reason: "challenge_failed" });
  const payload = (await response.json().catch(() => null)) as { challenge?: unknown } | null;
  if (!payload || typeof payload.challenge !== "string" || !timingSafeEqual(payload.challenge, challenge)) {
    throw new McpEventsError(MCP_EVENT_ERROR.callback, "Callback verification failed", { reason: "challenge_failed" });
  }
  await db.from("mcp_callback_verifications").upsert({ agent_id: agent.id, callback_url: url, verified_at: new Date().toISOString() }, { onConflict: "agent_id,callback_url" });
}

export async function listMcpEvents(agent: Agent, cursor?: unknown) {
  if (!agent.is_active) throw new McpEventsError(MCP_EVENT_ERROR.invalid, "This assistant is not active");
  if (cursor) return { events: [], nextCursor: undefined };
  return { events: [WORK_READY_DEFINITION] };
}

export async function subscribeMcpEvent(agent: Agent, params: Record<string, unknown>) {
  if (!agent.is_active || !agent.workspace_id) throw new McpEventsError(MCP_EVENT_ERROR.invalid, "This assistant cannot subscribe");
  const name = typeof params.name === "string" ? params.name : "";
  if (name !== WORK_READY_EVENT) throw new McpEventsError(MCP_EVENT_ERROR.invalid, "Unknown event");
  const args = asRecord(params.arguments);
  if (Object.keys(args).length) throw new McpEventsError(MCP_EVENT_ERROR.invalid, "This event takes no filter arguments");
  const delivery = asRecord(params.delivery);
  if (delivery.mode !== "webhook") throw new McpEventsError(MCP_EVENT_ERROR.invalid, "Only webhook delivery is supported");
  const url = typeof delivery.url === "string" ? delivery.url : "";
  const secret = typeof delivery.secret === "string" ? delivery.secret : "";
  try {
    assertPublicHttpsCallback(url);
    decodeWebhookSecret(secret);
  } catch (error) {
    throw new McpEventsError(MCP_EVENT_ERROR.invalid, error instanceof Error ? error.message : "Invalid delivery");
  }
  const id = await subscriptionId(agent.id, url, name, args);
  await verifyCallback(agent, id, url, secret);
  const existing = await db.from("mcp_event_subscriptions").select("*").eq("id", id).maybeSingle();
  if (existing.error && missingTable(existing.error.message)) {
    throw new McpEventsError(MCP_EVENT_ERROR.invalid, "Event subscriptions are not available yet");
  }
  if (existing.error) throw new McpEventsError(MCP_EVENT_ERROR.invalid, "Could not store the subscription");
  const previous = existing.data as { secret_encrypted?: string } | null;
  const lifetime = grantedExpiry(params.ttlMs);
  const encrypted = await encryptSecret(secret);
  const now = new Date().toISOString();
  const row = {
    id,
    agent_id: agent.id,
    workspace_id: agent.workspace_id,
    event_name: name,
    arguments: args,
    callback_url: url,
    secret_encrypted: encrypted,
    previous_secret_encrypted: previous?.secret_encrypted && previous.secret_encrypted !== encrypted ? previous.secret_encrypted : null,
    previous_secret_until: previous?.secret_encrypted && previous.secret_encrypted !== encrypted ? new Date(Date.now() + ROTATION_MS).toISOString() : null,
    status: "active",
    expires_at: lifetime.expiresAt,
    refresh_before: lifetime.refreshBefore,
    verified_at: now,
    updated_at: now,
  };
  const saved = await db.from("mcp_event_subscriptions").upsert(row, { onConflict: "id" });
  if (saved.error) throw new McpEventsError(MCP_EVENT_ERROR.invalid, "Could not store the subscription");
  await db.from("agent_wake_settings").upsert(
    {
      agent_id: agent.id,
      workspace_id: agent.workspace_id,
      owner_user_id: agent.owner_user_id ?? agent.created_by,
      mode: "mcp_events",
      updated_at: now,
    },
    { onConflict: "agent_id" },
  );
  return { id, refreshBefore: lifetime.refreshBefore, cursor: null, truncated: false };
}

export async function unsubscribeMcpEvent(agent: Agent, params: Record<string, unknown>) {
  const name = typeof params.name === "string" ? params.name : "";
  const args = asRecord(params.arguments);
  const delivery = asRecord(params.delivery);
  const url = typeof delivery.url === "string" ? delivery.url : "";
  if (!name || !url) return {};
  const id = await subscriptionId(agent.id, url, name, args);
  const found = await db.from("mcp_event_subscriptions").select("id, agent_id").eq("id", id).maybeSingle();
  if (found.error && missingTable(found.error.message)) return {};
  const row = found.data as { id: string; agent_id: string } | null;
  if (!row || row.agent_id !== agent.id) return {};
  await db.from("mcp_event_subscriptions").update({ status: "stopped", updated_at: new Date().toISOString() }).eq("id", id).eq("agent_id", agent.id);
  return {};
}

export async function activeSubscriptions(agentId: string) {
  const listed = await db.from("mcp_event_subscriptions").select("*").eq("agent_id", agentId).eq("status", "active");
  if (listed.error) {
    if (missingTable(listed.error.message)) return [];
    throw new Error(listed.error.message);
  }
  const now = Date.now();
  return ((listed.data ?? []) as Record<string, unknown>[]).filter((row) => {
    if (!row.expires_at) return true;
    return new Date(String(row.expires_at)).getTime() > now;
  });
}

export async function deliverMcpEvent(subscription: Record<string, unknown>, event: { eventId: string; name: string; timestamp: string; data: Record<string, unknown>; cursor: null }) {
  const url = String(subscription.callback_url ?? "");
  const secret = await decryptSecret(String(subscription.secret_encrypted ?? ""));
  const body = JSON.stringify(event);
  if (body.length > 256 * 1024) throw new Error("Event payload exceeds 256 KiB");
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signatures = [await signStandardWebhook(secret, event.eventId, timestamp, body)];
  if (subscription.previous_secret_encrypted && subscription.previous_secret_until && new Date(String(subscription.previous_secret_until)).getTime() > Date.now()) {
    const previous = await decryptSecret(String(subscription.previous_secret_encrypted));
    signatures.push(await signStandardWebhook(previous, event.eventId, timestamp, body));
  }
  return postWebhook(url, body, {
    "content-type": "application/json",
    "webhook-id": event.eventId,
    "webhook-timestamp": timestamp,
    "webhook-signature": signatures.join(" "),
    "X-MCP-Subscription-Id": String(subscription.id),
  });
}

export async function expireMcpSubscriptions(): Promise<number> {
  const now = new Date().toISOString();
  const listed = await db.from("mcp_event_subscriptions").select("id").eq("status", "active").lte("expires_at", now);
  if (listed.error) {
    if (missingTable(listed.error.message)) return 0;
    throw new Error(listed.error.message);
  }
  const ids = ((listed.data ?? []) as { id: string }[]).map((row) => row.id);
  if (!ids.length) return 0;
  await db.from("mcp_event_subscriptions").update({ status: "stopped", updated_at: now }).in("id", ids);
  return ids.length;
}

export async function stopSubscriptionsForAgent(agentId: string): Promise<void> {
  const stopped = await db.from("mcp_event_subscriptions").update({ status: "stopped", updated_at: new Date().toISOString() }).eq("agent_id", agentId);
  if (stopped.error && !missingTable(stopped.error.message)) {
    console.error(JSON.stringify({ message: "subscription stop failed", agentId, error: stopped.error.message }));
  }
}
