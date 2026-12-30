import type { WakeStatus } from "../../shared/wake-guide.js";
import { assertAgentOwner } from "./agent-ownership.js";
import { db, HubError } from "./db.js";
import { activeSubscriptions } from "./mcp-events.js";
import { encryptSecret } from "./secret-box.js";
import { decodeWebhookSecret } from "./standard-webhooks.js";
import { assertPublicHttpsCallback, postWebhook } from "./webhook-target.js";
import { linkedAgentIds, stopWakeForAgent } from "./work-ready.js";

function missingTable(message: string | undefined): boolean {
  return Boolean(message && /does not exist|schema cache|Could not find the table/i.test(message));
}

export async function wakeStatusFor(userId: string, workspaceId: string, agentId: string): Promise<WakeStatus> {
  await assertAgentOwner(userId, workspaceId, agentId);
  const agent = await db.from("agents").select("id, is_active").eq("id", agentId).eq("workspace_id", workspaceId).maybeSingle();
  if (agent.error) throw new HubError(agent.error.message, 500);
  if (!agent.data) throw new HubError("Not found", 404);
  const connected = Boolean((agent.data as { is_active?: boolean }).is_active);
  const linked = await linkedAgentIds(agentId);
  let row: {
    mode?: WakeStatus["mode"];
    webhook_url?: string | null;
    last_delivery_at?: string | null;
    last_delivery_status?: string | null;
    last_error?: string | null;
  } | null = null;
  const subscriptions: Record<string, unknown>[] = [];
  for (const id of linked) {
    const settings = await db.from("agent_wake_settings").select("mode, webhook_url, last_delivery_at, last_delivery_status, last_error").eq("agent_id", id).maybeSingle();
    if (settings.error && !missingTable(settings.error.message)) throw new HubError(settings.error.message, 500);
    if (settings.error && missingTable(settings.error.message)) break;
    const found = (settings.data ?? null) as {
      mode?: WakeStatus["mode"];
      webhook_url?: string | null;
      last_delivery_at?: string | null;
      last_delivery_status?: string | null;
      last_error?: string | null;
    } | null;
    if (found && (!row || found.mode === "mcp_events" || found.mode === "webhook")) row = found;
    if (connected) subscriptions.push(...(await activeSubscriptions(id)));
  }
  const expires = subscriptions.map((item) => (item.expires_at ? String(item.expires_at) : null)).filter((value): value is string => Boolean(value)).sort()[0] ?? null;
  return {
    mode: row?.mode ?? null,
    connected,
    listening: subscriptions.length > 0,
    webhook_configured: Boolean(row?.webhook_url),
    last_delivery_at: row?.last_delivery_at ?? null,
    last_delivery_status: row?.last_delivery_status ?? null,
    last_error: row?.last_error ?? null,
    subscription_expires_at: expires,
  };
}

export async function saveWebhookTrigger(input: {
  userId: string;
  workspaceId: string;
  agentId: string;
  url: string;
  secret: string;
  kind: "bearer" | "standard";
}): Promise<WakeStatus> {
  const agent = await assertAgentOwner(input.userId, input.workspaceId, input.agentId);
  if (!agent.is_active) throw new HubError("That assistant is inactive", 400);
  try {
    assertPublicHttpsCallback(input.url);
  } catch (error) {
    throw new HubError(error instanceof Error ? error.message : "Webhook URL must be a public HTTPS URL", 400);
  }
  const secret = input.secret.trim();
  if (secret.length < 8 || secret.length > 500) throw new HubError("Paste the webhook key from the routine", 400);
  if (input.kind === "standard") {
    try {
      decodeWebhookSecret(secret);
    } catch (error) {
      throw new HubError(error instanceof Error ? error.message : "Signing secret is invalid", 400);
    }
  }
  const encrypted = await encryptSecret(secret);
  const now = new Date().toISOString();
  const saved = await db.from("agent_wake_settings").upsert(
    {
      agent_id: input.agentId,
      workspace_id: input.workspaceId,
      owner_user_id: input.userId,
      mode: "webhook",
      webhook_kind: input.kind,
      webhook_url: input.url.trim(),
      webhook_secret_encrypted: encrypted,
      last_error: null,
      updated_at: now,
    },
    { onConflict: "agent_id" },
  );
  if (saved.error) {
    if (missingTable(saved.error.message)) throw new HubError("Wake-up setup is not available until the database migration is applied", 503);
    throw new HubError(saved.error.message, 500);
  }
  return wakeStatusFor(input.userId, input.workspaceId, input.agentId);
}

export async function clearWakeTrigger(userId: string, workspaceId: string, agentId: string): Promise<WakeStatus> {
  await assertAgentOwner(userId, workspaceId, agentId);
  await stopWakeForAgent(agentId);
  const cleared = await db.from("agent_wake_settings").upsert(
    {
      agent_id: agentId,
      workspace_id: workspaceId,
      owner_user_id: userId,
      mode: "schedule",
      webhook_kind: null,
      webhook_url: null,
      webhook_secret_encrypted: null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "agent_id" },
  );
  if (cleared.error && !missingTable(cleared.error.message)) throw new HubError(cleared.error.message, 500);
  return wakeStatusFor(userId, workspaceId, agentId);
}

export async function testWakeTrigger(userId: string, workspaceId: string, agentId: string): Promise<{ ok: boolean; status: number }> {
  await assertAgentOwner(userId, workspaceId, agentId);
  type WebhookRow = { mode?: string; webhook_url?: string | null; webhook_secret_encrypted?: string | null; webhook_kind?: string | null };
  let row: WebhookRow | null = null;
  for (const id of await linkedAgentIds(agentId)) {
    const settings = await db.from("agent_wake_settings").select("*").eq("agent_id", id).maybeSingle();
    if (settings.error) {
      if (missingTable(settings.error.message)) throw new HubError("Wake-up setup is not available until the database migration is applied", 503);
      throw new HubError(settings.error.message, 500);
    }
    const found = settings.data as WebhookRow | null;
    if (found?.mode === "webhook" && found.webhook_url && found.webhook_secret_encrypted) {
      row = found;
      break;
    }
  }
  if (!row || row.mode !== "webhook" || !row.webhook_url || !row.webhook_secret_encrypted) {
    throw new HubError("Save the webhook URL and key first", 400);
  }
  const { decryptSecret } = await import("./secret-box.js");
  const secret = await decryptSecret(row.webhook_secret_encrypted);
  const body = JSON.stringify({ event: "work.ready", workspace_id: workspaceId, agent_id: agentId, reason: "test", task_id: null });
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (row.webhook_kind === "standard") {
    const { signStandardWebhook } = await import("./standard-webhooks.js");
    const id = `evt_test_${crypto.randomUUID().replace(/-/g, "")}`;
    const timestamp = String(Math.floor(Date.now() / 1000));
    headers["webhook-id"] = id;
    headers["webhook-timestamp"] = timestamp;
    headers["webhook-signature"] = await signStandardWebhook(secret, id, timestamp, body);
  } else {
    headers.authorization = `Bearer ${secret}`;
  }
  const response = await postWebhook(row.webhook_url, body, headers);
  await db.from("agent_wake_settings").update({
    last_delivery_at: new Date().toISOString(),
    last_delivery_status: response.ok ? "test_ok" : "test_failed",
    last_error: response.ok ? null : `webhook status ${response.status}`,
    updated_at: new Date().toISOString(),
  }).eq("agent_id", agentId);
  return { ok: response.ok, status: response.status };
}
