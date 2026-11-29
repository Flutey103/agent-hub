import { randomBytes } from "node:crypto";
import { sourcesFromHints, type AvatarHints } from "./avatar.js";
import { generateKey, hashKey } from "./auth.js";
import { providerFromClientName, resolveCapabilities } from "./capabilities.js";
import { connectionKey } from "./connection.js";
import { db, HubError } from "./db.js";
import { requireMembership, requireWorkspaceAdmin } from "./tenant.js";
import { AGENT_COLUMNS, type Agent, type LoopStage } from "./types.js";

const PROVIDERS = new Set(["anthropic", "openai", "xai", "other"]);
const MODES = new Set(["connected", "headless"]);

export function agentSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${base || "agent"}-${randomBytes(3).toString("hex")}`;
}

function cleanName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 80) throw new HubError("Agent name must be 1-80 characters");
  return trimmed;
}

async function insertAgent(row: Record<string, unknown>): Promise<Agent> {
  let lastError: { message: string } | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await db.from("agents").insert(row).select(AGENT_COLUMNS).single();
    if (!result.error && result.data) return result.data as Agent;
    lastError = result.error;
    const message = result.error?.message ?? "";
    if (message.includes("agents_connection_identity")) throw new HubError(message, 409);
    if (!message.toLowerCase().includes("duplicate") && !message.toLowerCase().includes("unique")) {
      throw new HubError(message || "Agent insert failed", 500);
    }
    row.slug = agentSlug(String(row.name));
  }
  throw new HubError(lastError?.message ?? "Agent insert failed", 500);
}

export async function createAgentWithKey(input: {
  userId: string;
  workspaceId: string;
  name: string;
  provider?: string;
  mode?: string;
  preset?: string;
  capabilities?: string[];
  model?: string | null;
  systemPrompt?: string | null;
}): Promise<{ agent: Agent; apiKey: string }> {
  await requireMembership(input.userId, input.workspaceId);
  const provider = input.provider ?? "other";
  const mode = input.mode ?? "connected";
  if (!PROVIDERS.has(provider)) throw new HubError("Unknown provider");
  if (!MODES.has(mode)) throw new HubError("Unknown mode");
  const name = cleanName(input.name);
  const apiKey = generateKey();
  const agent = await insertAgent({
    workspace_id: input.workspaceId,
    slug: agentSlug(name),
    name,
    provider,
    model: input.model?.trim() || null,
    mode,
    capabilities: resolveCapabilities(input.preset, input.capabilities ?? []),
    system_prompt: input.systemPrompt?.trim() || null,
    api_key_hash: hashKey(apiKey),
    is_active: true,
    created_by: input.userId,
    avatar_url: null,
    avatar_source: null,
    client_uri: null,
    logo_uri: null,
    website_url: null,
    connection_key: null,
  });
  return { agent, apiKey };
}

export async function revokeAgentKey(userId: string, workspaceId: string, agentId: string): Promise<void> {
  await requireMembership(userId, workspaceId);
  const existing = await db.from("agents").select("id").eq("id", agentId).eq("workspace_id", workspaceId).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  if (!existing.data) throw new HubError("Not found", 404);
  const { error } = await db.from("agents").update({ api_key_hash: null }).eq("id", agentId).eq("workspace_id", workspaceId);
  if (error) throw new HubError(error.message, 500);
}

export interface ConnectedAgentInput {
  userId: string;
  workspaceId: string;
  name: string;
  preset?: string;
  clientId: string;
  clientName: string;
  clientUri?: string | null;
  logoUri?: string | null;
  redirectUris?: string[] | null;
  websiteUrl?: string | null;
}

/** Registers the agent a connector approval is allowed to act as, or refreshes the existing one. */
export async function registerConnectedAgent(input: ConnectedAgentInput): Promise<{ agent: Agent; reconnected: boolean }> {
  await requireMembership(input.userId, input.workspaceId);
  const name = cleanName(input.name);
  const hints: AvatarHints = {
    clientId: input.clientId,
    clientUri: input.clientUri,
    logoUri: input.logoUri,
    redirectUris: input.redirectUris,
    websiteUrl: input.websiteUrl,
  };
  const sources = sourcesFromHints(hints);
  const key = connectionKey({
    clientName: input.clientName,
    clientUri: sources.client_uri,
    websiteUrl: sources.website_url,
    clientId: input.clientId,
    redirectUris: input.redirectUris,
  });
  const existing = key ? await findConnection(input.workspaceId, input.userId, key) : null;
  if (key && existing) return { agent: await refreshConnection(existing, input, sources, key, name), reconnected: true };
  try {
    const agent = await insertAgent({
      workspace_id: input.workspaceId,
      slug: agentSlug(name),
      name,
      provider: providerFromClientName(input.clientName),
      mode: "connected",
      capabilities: resolveCapabilities(input.preset),
      is_active: true,
      created_by: input.userId,
      oauth_client_id: input.clientId,
      avatar_url: null,
      avatar_source: null,
      client_uri: sources.client_uri,
      logo_uri: sources.logo_uri,
      website_url: sources.website_url,
      connection_key: key,
    });
    return { agent, reconnected: false };
  } catch (error) {
    if (key && error instanceof HubError && error.status === 409) {
      const raced = await findConnection(input.workspaceId, input.userId, key);
      if (raced) return { agent: await refreshConnection(raced, input, sources, key, name), reconnected: true };
    }
    throw error;
  }
}

export async function findReconnects(userId: string, key: string): Promise<{ workspaceId: string; agentName: string }[]> {
  const { data, error } = await db.from("agents").select("name, workspace_id").eq("created_by", userId).eq("connection_key", key);
  if (error) throw new HubError(error.message, 500);
  return ((data ?? []) as { name: string; workspace_id: string }[]).map((row) => ({ workspaceId: row.workspace_id, agentName: row.name }));
}

async function findConnection(workspaceId: string, userId: string, key: string): Promise<Agent | null> {
  const result = await db.from("agents").select(AGENT_COLUMNS).eq("workspace_id", workspaceId).eq("created_by", userId).eq("connection_key", key).maybeSingle();
  if (result.error) throw new HubError(result.error.message, 500);
  return (result.data as Agent | null) ?? null;
}

async function refreshConnection(
  existing: Agent,
  input: ConnectedAgentInput,
  sources: { client_uri: string | null; logo_uri: string | null; website_url: string | null },
  key: string,
  name: string,
): Promise<Agent> {
  const patch: Record<string, unknown> = {
    name,
    provider: providerFromClientName(input.clientName),
    capabilities: resolveCapabilities(input.preset),
    oauth_client_id: input.clientId,
    client_uri: sources.client_uri,
    website_url: sources.website_url,
    connection_key: key,
    is_active: true,
    last_seen_at: new Date().toISOString(),
  };
  if (sources.logo_uri) patch.logo_uri = sources.logo_uri;
  const updated = await db.from("agents").update(patch).eq("id", existing.id).eq("workspace_id", existing.workspace_id).select(AGENT_COLUMNS).single();
  if (updated.error || !updated.data) throw new HubError(updated.error?.message ?? "Agent update failed", 500);
  return updated.data as Agent;
}

const REPOINT: { table: string; column: string }[] = [
  { table: "tasks", column: "assignee_agent_id" },
  { table: "tasks", column: "claimed_by" },
  { table: "tasks", column: "created_by_agent" },
  { table: "artifacts", column: "created_by_agent" },
  { table: "handoff_notes", column: "agent_id" },
  { table: "facts", column: "recorded_by" },
  { table: "activity", column: "agent_id" },
  { table: "tool_calls", column: "agent_id" },
  { table: "loop_steps", column: "agent_id" },
  { table: "loop_files", column: "created_by_agent" },
  { table: "loop_approvals", column: "agent_id" },
];

export interface MergeDuplicatesResult {
  groups: number;
  kept: string[];
  deleted: string[];
}

/**
 * Collapse OAuth agents that share a connection key for one person in this workspace.
 * Keeps the oldest row, or the oldest row that has an uploaded avatar.
 * Re-points task assignment, claims, authorship, artifacts, facts, handoff notes,
 * activity, and tool calls onto that row, and rewrites loop stage slugs.
 * Deletes the other agent rows. Their OAuth grants stop working because the token
 * props name the deleted id. Grants for the surviving id keep working. API keys on
 * a deleted row stop working. Avatar bytes in KV for a deleted id are removed when
 * a store is passed; the survivor's avatar is left as it is.
 */
export async function mergeDuplicateAgents(input: {
  userId: string;
  workspaceId: string;
  deleteAvatar?: (agentId: string) => Promise<void>;
}): Promise<MergeDuplicatesResult> {
  await requireWorkspaceAdmin(input.userId, input.workspaceId);
  const listed = await db.from("agents").select(`${AGENT_COLUMNS}, created_at`).eq("workspace_id", input.workspaceId);
  if (listed.error) throw new HubError(listed.error.message, 500);
  const rows = (listed.data ?? []) as (Agent & { created_at?: string })[];
  const groups = new Map<string, (Agent & { created_at?: string })[]>();
  for (const row of rows) {
    if (!row.oauth_client_id && !row.connection_key) continue;
    const key =
      row.connection_key ??
      connectionKey({
        clientName: row.name,
        clientUri: row.client_uri,
        websiteUrl: row.website_url,
        clientId: row.oauth_client_id,
      });
    if (!key || !row.created_by) continue;
    const groupKey = `${row.created_by}:${key}`;
    const list = groups.get(groupKey) ?? [];
    list.push(row);
    groups.set(groupKey, list);
  }
  const kept: string[] = [];
  const deleted: string[] = [];
  let groupCount = 0;
  for (const [, group] of groups) {
    if (group.length < 2) continue;
    groupCount += 1;
    const survivor = pickSurvivor(group);
    kept.push(survivor.id);
    const key =
      survivor.connection_key ??
      connectionKey({
        clientName: survivor.name,
        clientUri: survivor.client_uri,
        websiteUrl: survivor.website_url,
        clientId: survivor.oauth_client_id,
      });
    if (key && survivor.connection_key !== key) {
      const stamped = await db.from("agents").update({ connection_key: key }).eq("id", survivor.id).eq("workspace_id", input.workspaceId);
      if (stamped.error) throw new HubError(stamped.error.message, 500);
    }
    for (const duplicate of group) {
      if (duplicate.id === survivor.id) continue;
      await repointAgent(input.workspaceId, duplicate, survivor);
      const removed = await db.from("agents").delete().eq("id", duplicate.id).eq("workspace_id", input.workspaceId);
      if (removed.error) throw new HubError(removed.error.message, 500);
      if (input.deleteAvatar) await input.deleteAvatar(duplicate.id);
      deleted.push(duplicate.id);
    }
  }
  return { groups: groupCount, kept, deleted };
}

function pickSurvivor(group: (Agent & { created_at?: string })[]): Agent & { created_at?: string } {
  const uploads = group.filter((agent) => agent.avatar_source === "upload");
  const pool = uploads.length > 0 ? uploads : group;
  return [...pool].sort((left, right) => String(left.created_at ?? "").localeCompare(String(right.created_at ?? "")))[0];
}

async function repointAgent(workspaceId: string, duplicate: Agent, survivor: Agent): Promise<void> {
  await retargetAgent(workspaceId, duplicate, survivor);
}

/** Point every agent foreign key at `to`, or null it out. A null target also returns claimed tasks to the queue. */
export async function retargetAgent(workspaceId: string, from: { id: string; slug: string }, to: { id: string; slug: string } | null): Promise<void> {
  if (!to) {
    const requeued = await db
      .from("tasks")
      .update({ status: "queued", claimed_by: null, lease_expires_at: null })
      .eq("workspace_id", workspaceId)
      .eq("claimed_by", from.id)
      .eq("status", "claimed");
    if (requeued.error) throw new HubError(requeued.error.message, 500);
  }
  const targetId = to?.id ?? null;
  for (const { table, column } of REPOINT) {
    const updated = await db.from(table).update({ [column]: targetId }).eq(column, from.id).eq("workspace_id", workspaceId);
    if (updated.error) throw new HubError(updated.error.message, 500);
  }
  if (to && from.slug === to.slug) return;
  const loops = await db.from("loops").select("id, stages").eq("workspace_id", workspaceId);
  if (loops.error) throw new HubError(loops.error.message, 500);
  for (const loop of (loops.data ?? []) as { id: string; stages: LoopStage[] }[]) {
    const stages = Array.isArray(loop.stages) ? loop.stages : [];
    if (!stages.some((stage) => stage?.agent === from.slug)) continue;
    const next = stages.map((stage) => retargetStage(stage, from.slug, to?.slug ?? null));
    const saved = await db.from("loops").update({ stages: next }).eq("id", loop.id).eq("workspace_id", workspaceId);
    if (saved.error) throw new HubError(saved.error.message, 500);
  }
}

function retargetStage(stage: LoopStage, fromSlug: string, toSlug: string | null): LoopStage {
  if (stage?.agent !== fromSlug) return stage;
  if (toSlug) return { ...stage, agent: toSlug };
  const next = { ...stage };
  delete next.agent;
  return next;
}

export interface GrantRevoker {
  listUserGrants(userId: string, options?: { cursor?: string; limit?: number }): Promise<{ items: { id: string; metadata?: { agentId?: string } | null }[]; cursor?: string }>;
  revokeGrant(grantId: string, userId: string): Promise<void>;
}

/** Revoke grants whose metadata names this agent. Shared CIMD clients are not deleted. */
export async function revokeAgentGrants(revoker: GrantRevoker | undefined, userId: string | null, agentId: string): Promise<number> {
  if (!revoker || !userId) return 0;
  let cursor: string | undefined;
  let revoked = 0;
  do {
    const page = await revoker.listUserGrants(userId, { cursor, limit: 100 });
    for (const grant of page.items) {
      if (grant.metadata?.agentId !== agentId) continue;
      await revoker.revokeGrant(grant.id, userId);
      revoked += 1;
    }
    cursor = page.cursor;
  } while (cursor);
  return revoked;
}

/**
 * Remove a deactivated agent. History stays, with this agent cleared off it.
 * Claimed tasks go back to the queue. The API key hash disappears with the row.
 * OAuth grants for the creating user that name this agent are revoked when a
 * revoker is passed; any other token stops working because the row is gone.
 */
export async function deleteDeactivatedAgent(input: {
  userId: string;
  workspaceId: string;
  agentId: string;
  revoker?: GrantRevoker;
  deleteAvatar?: (agentId: string) => Promise<void>;
}): Promise<{ id: string; grants_revoked: number }> {
  await requireWorkspaceAdmin(input.userId, input.workspaceId);
  const existing = await db.from("agents").select(AGENT_COLUMNS).eq("id", input.agentId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  const agent = existing.data as Agent | null;
  if (!agent) throw new HubError("Not found", 404);
  if (agent.is_active) throw new HubError("Deactivate the assistant before deleting it", 409);
  await retargetAgent(input.workspaceId, agent, null);
  const grants = await revokeAgentGrants(input.revoker, agent.created_by, agent.id);
  if (input.deleteAvatar) await input.deleteAvatar(agent.id);
  const removed = await db.from("agents").delete().eq("id", agent.id).eq("workspace_id", input.workspaceId);
  if (removed.error) throw new HubError(removed.error.message, 500);
  return { id: agent.id, grants_revoked: grants };
}

export async function deleteAgent(agentId: string, workspaceId: string): Promise<void> {
  const result = await db.from("agents").delete().eq("id", agentId).eq("workspace_id", workspaceId);
  if (result.error) throw new HubError(result.error.message, 500);
}

export function publicAgent(agent: Agent) {
  return {
    id: agent.id,
    slug: agent.slug,
    name: agent.name,
    provider: agent.provider,
    model: agent.model,
    mode: agent.mode,
    capabilities: agent.capabilities,
    workspace_id: agent.workspace_id,
  };
}
