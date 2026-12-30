import { WORK_READY_EVENT } from "../../shared/wake-guide.js";
import { currentEnv, waitUntil } from "./context.js";
import { db } from "./db.js";
import { activeSubscriptions, deliverMcpEvent, expireMcpSubscriptions, stopSubscriptionsForAgent } from "./mcp-events.js";
import { decryptSecret } from "./secret-box.js";
import { signStandardWebhook } from "./standard-webhooks.js";
import { postWebhook } from "./webhook-target.js";

export type WorkReadyReason = "assigned" | "loop_step" | "rework" | "due_loop" | "review" | "changes_requested" | "self_task" | "unclaimed";

const COALESCE_MS = 3_000;
const MAX_ATTEMPTS = 5;
const MAX_RENOTIFY = 3;
const RENOTIFY_AFTER_MS = 10 * 60 * 1000;
const MAX_JOBS_PER_TICK = 6;

function missingTable(message: string | undefined): boolean {
  return Boolean(message && /does not exist|schema cache|Could not find the table/i.test(message));
}

const inflight = new Map<string, Promise<void>>();

function backoffMs(attempts: number): number {
  return Math.min(15 * 60 * 1000, 5_000 * 2 ** Math.max(0, attempts - 1));
}

export function emitWorkReady(input: { workspaceId: string; agentId: string | null | undefined; reason: WorkReadyReason; taskId?: string | null }): void {
  if (!input.agentId) return;
  waitUntil(notifyWorkReady(input.workspaceId, input.agentId, input.reason, input.taskId ?? null));
}

export async function notifyWorkReady(workspaceId: string, agentId: string, reason: WorkReadyReason, taskId: string | null): Promise<void> {
  const previous = inflight.get(agentId) ?? Promise.resolve();
  let release: () => void = () => {};
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  inflight.set(agentId, previous.then(() => current));
  await previous;
  try {
    const agent = await db.from("agents").select("id, workspace_id, is_active, owner_user_id, created_by, identity_id").eq("id", agentId).eq("workspace_id", workspaceId).maybeSingle();
    if (agent.error || !agent.data) return;
    const row = agent.data as { is_active?: boolean; owner_user_id?: string | null; created_by?: string | null; identity_id?: string | null };
    if (row.is_active === false) return;
    const owner = row.owner_user_id ?? row.created_by;
    if (owner) {
      const member = await db.from("workspace_members").select("user_id").eq("workspace_id", workspaceId).eq("user_id", owner).maybeSingle();
      if (member.error || !member.data) return;
    }
    if (!(await hasWakeTarget(agentId, row.identity_id ?? null))) return;

    const open = await db.from("agent_wake_jobs").select("*").eq("agent_id", agentId).in("status", ["pending", "delivering"]).order("created_at", { ascending: false }).limit(1);
    if (open.error) {
      if (missingTable(open.error.message)) return;
      throw new Error(open.error.message);
    }
    const current = ((open.data ?? []) as Record<string, unknown>[])[0];
    const now = Date.now();
    if (current) {
      await db.from("agent_wake_jobs").update({ reason, task_id: taskId ?? current.task_id ?? null, updated_at: new Date().toISOString() }).eq("id", current.id);
      return;
    }
    const eventId = `evt_${crypto.randomUUID().replace(/-/g, "")}`;
    const inserted = await db.from("agent_wake_jobs").insert({
      workspace_id: workspaceId,
      agent_id: agentId,
      reason,
      task_id: taskId,
      event_id: eventId,
      status: "pending",
      attempts: 0,
      notify_count: 0,
      created_at: new Date(now).toISOString(),
      next_attempt_at: new Date(now + COALESCE_MS).toISOString(),
    });
    if (inserted.error && !missingTable(inserted.error.message)) throw new Error(inserted.error.message);
    if (currentEnv()) {
      waitUntil(new Promise((resolve) => setTimeout(resolve, COALESCE_MS + 50)).then(() => processWakeJobs()));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/Missing required env var/i.test(message)) {
      console.error(JSON.stringify({ message: "work ready emit failed", agentId, error: message }));
    }
  } finally {
    release();
  }
}

export async function linkedAgentIds(agentId: string, identityId?: string | null): Promise<string[]> {
  let identity = identityId ?? null;
  if (identityId === undefined) {
    const found = await db.from("agents").select("id, identity_id").eq("id", agentId).maybeSingle();
    if (found.error || !found.data) return [agentId];
    identity = (found.data as { identity_id?: string | null }).identity_id ?? null;
  }
  if (!identity) return [agentId];
  const linked = await db.from("agents").select("id").eq("identity_id", identity);
  if (linked.error) return [agentId];
  const ids = ((linked.data ?? []) as { id: string }[]).map((row) => row.id);
  return ids.length ? ids : [agentId];
}

async function hasWakeTarget(agentId: string, identityId: string | null): Promise<boolean> {
  const ids = await linkedAgentIds(agentId, identityId);
  const settings = await db.from("agent_wake_settings").select("agent_id, mode").in("agent_id", ids);
  if (settings.error) {
    if (missingTable(settings.error.message)) return false;
    throw new Error(settings.error.message);
  }
  if (((settings.data ?? []) as { mode?: string }[]).some((row) => row.mode === "mcp_events" || row.mode === "webhook")) return true;
  const subscriptions = await db.from("mcp_event_subscriptions").select("id").in("agent_id", ids).eq("status", "active").limit(1);
  if (subscriptions.error) {
    if (missingTable(subscriptions.error.message)) return false;
    throw new Error(subscriptions.error.message);
  }
  return ((subscriptions.data ?? []) as unknown[]).length > 0;
}

async function subscriptionsForAgent(agentId: string) {
  const found: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const id of await linkedAgentIds(agentId)) {
    for (const row of await activeSubscriptions(id)) {
      const key = String(row.id ?? "");
      if (!key || seen.has(key)) continue;
      seen.add(key);
      found.push(row);
    }
  }
  return found;
}

async function webhookSettingsFor(agentId: string) {
  for (const id of await linkedAgentIds(agentId)) {
    const settings = await db.from("agent_wake_settings").select("*").eq("agent_id", id).maybeSingle();
    if (settings.error) {
      if (missingTable(settings.error.message)) return null;
      throw new Error(settings.error.message);
    }
    const row = settings.data as { mode?: string; webhook_kind?: string | null; webhook_url?: string | null; webhook_secret_encrypted?: string | null } | null;
    if (row?.mode === "webhook" && row.webhook_url && row.webhook_secret_encrypted) return row;
  }
  return null;
}

async function workspaceSlug(workspaceId: string): Promise<string | null> {
  const found = await db.from("workspaces").select("slug").eq("id", workspaceId).maybeSingle();
  return ((found.data as { slug?: string } | null)?.slug ?? null);
}

async function agentStillAllowed(workspaceId: string, agentId: string): Promise<boolean> {
  const agent = await db.from("agents").select("id, is_active, owner_user_id, created_by, workspace_id").eq("id", agentId).eq("workspace_id", workspaceId).maybeSingle();
  if (agent.error || !agent.data) return false;
  const row = agent.data as { is_active?: boolean; owner_user_id?: string | null; created_by?: string | null };
  if (row.is_active === false) return false;
  const owner = row.owner_user_id ?? row.created_by;
  if (!owner) return false;
  const member = await db.from("workspace_members").select("user_id").eq("workspace_id", workspaceId).eq("user_id", owner).maybeSingle();
  return Boolean(member.data);
}

async function deliverJob(job: Record<string, unknown>): Promise<{ ok: boolean; retry: boolean; gone: boolean; error?: string }> {
  const agentId = String(job.agent_id);
  const workspaceId = String(job.workspace_id);
  if (!(await agentStillAllowed(workspaceId, agentId))) return { ok: false, retry: false, gone: true, error: "assistant is no longer available" };
  const event = {
    eventId: String(job.event_id),
    name: WORK_READY_EVENT,
    timestamp: new Date().toISOString(),
    data: {
      workspace_id: workspaceId,
      workspace: await workspaceSlug(workspaceId),
      agent_id: agentId,
      reason: String(job.reason ?? "assigned"),
      task_id: job.task_id ? String(job.task_id) : null,
    },
    cursor: null as null,
  };
  const subscriptions = await subscriptionsForAgent(agentId);
  if (subscriptions.length) {
    let accepted = false;
    let lastStatus = 0;
    for (const subscription of subscriptions) {
      const response = await deliverMcpEvent(subscription, event);
      lastStatus = response.status;
      if (response.status === 410) {
        await db.from("mcp_event_subscriptions").update({ status: "stopped", updated_at: new Date().toISOString() }).eq("id", subscription.id);
        continue;
      }
      if (response.status === 413) return { ok: false, retry: false, gone: false, error: "payload too large" };
      if (response.ok) accepted = true;
    }
    if (accepted) return { ok: true, retry: false, gone: false };
    return { ok: false, retry: lastStatus !== 410, gone: false, error: `callback status ${lastStatus}` };
  }

  const target = await webhookSettingsFor(agentId);
  if (!target?.webhook_url || !target.webhook_secret_encrypted) {
    return { ok: false, retry: false, gone: true, error: "no wake target" };
  }
  const secret = await decryptSecret(target.webhook_secret_encrypted);
  const body = JSON.stringify({
    event: WORK_READY_EVENT,
    workspace_id: workspaceId,
    workspace: event.data.workspace,
    agent_id: agentId,
    reason: event.data.reason,
    task_id: event.data.task_id,
  });
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (target.webhook_kind === "standard") {
    const timestamp = String(Math.floor(Date.now() / 1000));
    headers["webhook-id"] = event.eventId;
    headers["webhook-timestamp"] = timestamp;
    headers["webhook-signature"] = await signStandardWebhook(secret, event.eventId, timestamp, body);
  } else {
    headers.authorization = `Bearer ${secret}`;
  }
  const response = await postWebhook(target.webhook_url, body, headers);
  if (response.status === 410 || response.status === 413) return { ok: false, retry: false, gone: false, error: `webhook status ${response.status}` };
  if (response.ok) return { ok: true, retry: false, gone: false };
  return { ok: false, retry: true, gone: false, error: `webhook status ${response.status}` };
}

export async function processWakeJobs(limit = MAX_JOBS_PER_TICK): Promise<number> {
  const now = new Date().toISOString();
  const due = await db.from("agent_wake_jobs").select("*").eq("status", "pending").lte("next_attempt_at", now).order("next_attempt_at").limit(limit);
  if (due.error) {
    if (missingTable(due.error.message)) return 0;
    throw new Error(due.error.message);
  }
  let delivered = 0;
  for (const job of (due.data ?? []) as Record<string, unknown>[]) {
    await db.from("agent_wake_jobs").update({ status: "delivering", updated_at: now }).eq("id", job.id).eq("status", "pending");
    try {
      const result = await deliverJob(job);
      const attempts = Number(job.attempts ?? 0) + 1;
      if (result.ok) {
        delivered += 1;
        await db.from("agent_wake_jobs").update({
          status: "delivered",
          attempts,
          notify_count: Number(job.notify_count ?? 0) + 1,
          last_error: null,
          updated_at: new Date().toISOString(),
        }).eq("id", job.id);
        await db.from("agent_wake_settings").update({
          last_delivery_at: new Date().toISOString(),
          last_delivery_status: "delivered",
          last_error: null,
          updated_at: new Date().toISOString(),
        }).eq("agent_id", job.agent_id);
        continue;
      }
      if (result.gone || !result.retry || attempts >= MAX_ATTEMPTS) {
        await db.from("agent_wake_jobs").update({
          status: result.gone ? "cancelled" : "failed",
          attempts,
          last_error: result.error ?? "delivery failed",
          updated_at: new Date().toISOString(),
        }).eq("id", job.id);
        await db.from("agent_wake_settings").update({
          last_delivery_status: result.gone ? "cancelled" : "failed",
          last_error: result.error ?? "delivery failed",
          updated_at: new Date().toISOString(),
        }).eq("agent_id", job.agent_id);
        continue;
      }
      await db.from("agent_wake_jobs").update({
        status: "pending",
        attempts,
        last_error: result.error ?? "delivery failed",
        next_attempt_at: new Date(Date.now() + backoffMs(attempts)).toISOString(),
        updated_at: new Date().toISOString(),
      }).eq("id", job.id);
    } catch (error) {
      const attempts = Number(job.attempts ?? 0) + 1;
      const message = error instanceof Error ? error.message : String(error);
      await db.from("agent_wake_jobs").update({
        status: attempts >= MAX_ATTEMPTS ? "failed" : "pending",
        attempts,
        last_error: message,
        next_attempt_at: new Date(Date.now() + backoffMs(attempts)).toISOString(),
        updated_at: new Date().toISOString(),
      }).eq("id", job.id);
    }
  }
  return delivered;
}

export async function renotifyUnclaimed(): Promise<number> {
  const cutoff = new Date(Date.now() - RENOTIFY_AFTER_MS).toISOString();
  const delivered = await db.from("agent_wake_jobs").select("*").eq("status", "delivered").lte("updated_at", cutoff).limit(20);
  if (delivered.error) {
    if (missingTable(delivered.error.message)) return 0;
    throw new Error(delivered.error.message);
  }
  let queued = 0;
  for (const job of (delivered.data ?? []) as Record<string, unknown>[]) {
    if (Number(job.notify_count ?? 0) >= MAX_RENOTIFY) continue;
    if (!(await agentStillAllowed(String(job.workspace_id), String(job.agent_id)))) continue;
    let waiting = false;
    if (job.task_id) {
      const task = await db.from("tasks").select("id, status, claimed_by").eq("id", job.task_id).maybeSingle();
      const row = task.data as { status?: string; claimed_by?: string | null } | null;
      waiting = Boolean(row && row.status === "queued" && !row.claimed_by);
    } else {
      const tasks = await db.from("tasks").select("id").eq("workspace_id", job.workspace_id).eq("assignee_agent_id", job.agent_id).eq("status", "queued").limit(1);
      waiting = Boolean((tasks.data ?? []).length);
    }
    if (!waiting) continue;
    await db.from("agent_wake_jobs").update({
      status: "pending",
      next_attempt_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }).eq("id", job.id);
    queued += 1;
  }
  return queued;
}

export async function runWakeScheduler(): Promise<void> {
  try {
    await expireMcpSubscriptions();
    await processWakeJobs();
    await renotifyUnclaimed();
    await processWakeJobs();
  } catch (error) {
    console.error(JSON.stringify({ message: "wake scheduler failed", error: error instanceof Error ? error.message : String(error) }));
  }
}

export async function stopWakeForAgent(agentId: string): Promise<void> {
  await stopSubscriptionsForAgent(agentId);
  const jobs = await db.from("agent_wake_jobs").update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("agent_id", agentId).in("status", ["pending", "delivering"]);
  if (jobs.error && !missingTable(jobs.error.message)) {
    console.error(JSON.stringify({ message: "wake cancel failed", agentId, error: jobs.error.message }));
  }
}

export async function flushWakeForTests(): Promise<void> {
  await db.from("agent_wake_jobs").update({ next_attempt_at: new Date(0).toISOString() }).eq("status", "pending");
  await processWakeJobs(20);
}
