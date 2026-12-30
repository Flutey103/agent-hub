import { randomBytes } from "node:crypto";
import { defaultIconPath, resolveAgentIcon, type AgentIconHints } from "../../shared/agent-icons.js";
import { sourcesFromHints, type AvatarHints } from "./avatar.js";
import { generateKey, hashKey } from "./auth.js";
import { providerFromClientName, resolveCapabilities } from "./capabilities.js";
import { connectionKey } from "./connection.js";
import { db, HubError } from "./db.js";
import { requireMembership, requireWorkspaceAdmin } from "./tenant.js";
import { AGENT_COLUMNS, type Agent, type LoopStage } from "./types.js";
import { stopWakeForAgent } from "./work-ready.js";
import { assertAgentOwner } from "./agent-ownership.js";
import { ensureIdentity, grantWorkspaceAccess, setHomeIfEmpty } from "./workspace-access.js";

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

function bundledIcon(hints: AgentIconHints): { icon_key: string; avatar_url: string } {
  const icon_key = resolveAgentIcon(hints);
  return { icon_key, avatar_url: defaultIconPath(icon_key) };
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
  await requireWorkspaceAdmin(input.userId, input.workspaceId);
  const provider = input.provider ?? "other";
  const mode = input.mode ?? "connected";
  if (!PROVIDERS.has(provider)) throw new HubError("Unknown provider");
  if (!MODES.has(mode)) throw new HubError("Unknown mode");
  const name = cleanName(input.name);
  const capabilities = resolveCapabilities(input.preset, input.capabilities ?? []);
  const apiKey = generateKey();
  const apiKeyHash = hashKey(apiKey);
  const identity = await ensureIdentity({
    userId: input.userId,
    name,
    provider: provider as Agent["provider"],
    connectionKey: null,
    oauthClientId: null,
    clientUri: null,
    logoUri: null,
    websiteUrl: null,
    capabilities,
    apiKeyHash,
  });
  const icon = bundledIcon({ name, provider });
  const agent = await insertAgent({
    workspace_id: input.workspaceId,
    slug: agentSlug(name),
    name,
    provider,
    model: input.model?.trim() || null,
    mode,
    capabilities,
    system_prompt: input.systemPrompt?.trim() || null,
    api_key_hash: apiKeyHash,
    is_active: true,
    created_by: input.userId,
    owner_user_id: input.userId,
    avatar_url: icon.avatar_url,
    avatar_source: null,
    icon_key: icon.icon_key,
    client_uri: null,
    logo_uri: null,
    website_url: null,
    connection_key: null,
    identity_id: identity.id,
  });
  await grantWorkspaceAccess({
    identityId: identity.id,
    workspaceId: input.workspaceId,
    status: "approved",
    userId: input.userId,
    agentId: agent.id,
  });
  await setHomeIfEmpty(identity.id, input.workspaceId);
  return { agent, apiKey };
}

export async function revokeAgentKey(userId: string, workspaceId: string, agentId: string): Promise<void> {
  await assertAgentOwner(userId, workspaceId, agentId);
  const existing = await db.from("agents").select("id, identity_id").eq("id", agentId).eq("workspace_id", workspaceId).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  if (!existing.data) throw new HubError("Not found", 404);
  const identityId = (existing.data as { identity_id?: string | null }).identity_id ?? null;
  const { error } = await db.from("agents").update({ api_key_hash: null }).eq("id", agentId).eq("workspace_id", workspaceId);
  if (error) throw new HubError(error.message, 500);
  if (!identityId) return;
  const identity = await db.from("agent_identities").update({ api_key_hash: null }).eq("id", identityId);
  if (identity.error) throw new HubError(identity.error.message, 500);
  const others = await db.from("agents").update({ api_key_hash: null }).eq("identity_id", identityId);
  if (others.error) throw new HubError(others.error.message, 500);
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
export async function registerConnectedAgent(input: ConnectedAgentInput): Promise<{
  agent: Agent;
  reconnected: boolean;
  identityId: string;
  homeWorkspaceId: string;
}> {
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
  const provider = providerFromClientName(input.clientName);
  const capabilities = resolveCapabilities(input.preset);
  const icon = bundledIcon({
    name,
    clientName: input.clientName,
    clientUri: sources.client_uri,
    clientId: input.clientId,
    redirectUris: input.redirectUris,
    websiteUrl: sources.website_url,
    connectionKey: key,
    provider,
  });
  const identity = await ensureIdentity({
    userId: input.userId,
    name,
    provider,
    connectionKey: key,
    oauthClientId: input.clientId,
    clientUri: sources.client_uri,
    logoUri: sources.logo_uri,
    websiteUrl: sources.website_url,
    capabilities,
  });
  const existing = key ? await findConnection(input.workspaceId, input.userId, key) : null;
  const linked = existing ?? (await findIdentityAgent(input.workspaceId, identity.id));
  if (linked) {
    const agent = await refreshConnection(linked, input, sources, key, name, identity.id);
    await grantWorkspaceAccess({
      identityId: identity.id,
      workspaceId: input.workspaceId,
      status: "approved",
      userId: input.userId,
      agentId: agent.id,
    });
    const homeWorkspaceId = await setHomeIfEmpty(identity.id, input.workspaceId);
    return { agent, reconnected: true, identityId: identity.id, homeWorkspaceId };
  }
  try {
    const agent = await insertAgent({
      workspace_id: input.workspaceId,
      slug: agentSlug(name),
      name,
      provider,
      mode: "connected",
      capabilities,
      is_active: true,
      created_by: input.userId,
      owner_user_id: input.userId,
      oauth_client_id: input.clientId,
      avatar_url: icon.avatar_url,
      avatar_source: null,
      icon_key: icon.icon_key,
      client_uri: sources.client_uri,
      logo_uri: sources.logo_uri,
      website_url: sources.website_url,
      connection_key: key,
      identity_id: identity.id,
    });
    await grantWorkspaceAccess({
      identityId: identity.id,
      workspaceId: input.workspaceId,
      status: "approved",
      userId: input.userId,
      agentId: agent.id,
    });
    const homeWorkspaceId = await setHomeIfEmpty(identity.id, input.workspaceId);
    return { agent, reconnected: false, identityId: identity.id, homeWorkspaceId };
  } catch (error) {
    if (key && error instanceof HubError && error.status === 409) {
      const raced = await findConnection(input.workspaceId, input.userId, key);
      if (raced) {
        const agent = await refreshConnection(raced, input, sources, key, name, identity.id);
        await grantWorkspaceAccess({
          identityId: identity.id,
          workspaceId: input.workspaceId,
          status: "approved",
          userId: input.userId,
          agentId: agent.id,
        });
        const homeWorkspaceId = await setHomeIfEmpty(identity.id, input.workspaceId);
        return { agent, reconnected: true, identityId: identity.id, homeWorkspaceId };
      }
    }
    throw error;
  }
}

export async function findReconnects(userId: string, key: string): Promise<{ workspaceId: string; agentName: string }[]> {
  const { data, error } = await db.from("agents").select("name, workspace_id").eq("created_by", userId).eq("connection_key", key);
  if (error) throw new HubError(error.message, 500);
  return ((data ?? []) as { name: string; workspace_id: string }[]).map((row) => ({ workspaceId: row.workspace_id, agentName: row.name }));
}

async function findIdentityAgent(workspaceId: string, identityId: string): Promise<Agent | null> {
  const result = await db.from("agents").select(AGENT_COLUMNS).eq("workspace_id", workspaceId).eq("identity_id", identityId).maybeSingle();
  if (result.error) throw new HubError(result.error.message, 500);
  return (result.data as Agent | null) ?? null;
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
  key: string | null,
  name: string,
  identityId: string,
): Promise<Agent> {
  const iconKey = resolveAgentIcon({
    name,
    clientName: input.clientName,
    clientUri: sources.client_uri,
    clientId: input.clientId,
    redirectUris: input.redirectUris,
    websiteUrl: sources.website_url,
    connectionKey: key,
    provider: providerFromClientName(input.clientName),
  });
  const patch: Record<string, unknown> = {
    name,
    provider: providerFromClientName(input.clientName),
    capabilities: resolveCapabilities(input.preset),
    oauth_client_id: input.clientId,
    client_uri: sources.client_uri,
    website_url: sources.website_url,
    connection_key: key,
    identity_id: identityId,
    is_active: true,
    icon_key: iconKey,
  };
  if (existing.avatar_source !== "upload") {
    patch.avatar_url = defaultIconPath(iconKey);
    patch.avatar_source = null;
  }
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
  listUserGrants(userId: string, options?: { cursor?: string; limit?: number }): Promise<{ items: { id: string; metadata?: { agentId?: string; identityId?: string } | null }[]; cursor?: string }>;
  revokeGrant(grantId: string, userId: string): Promise<void>;
}

/** Revoke grants whose metadata names this agent. Shared CIMD clients are not deleted. */
export async function revokeAgentGrants(revoker: GrantRevoker | undefined, userId: string | null, agentId: string): Promise<number> {
  return revokeProductGrants(revoker, userId, null, [agentId]);
}

/** Revoke every grant for this product connection, including older tokens that only name a workspace agents row. */
export async function revokeProductGrants(
  revoker: GrantRevoker | undefined,
  userId: string | null,
  identityId: string | null,
  agentIds: string[],
): Promise<number> {
  if (!revoker || !userId) return 0;
  const ids = new Set(agentIds);
  let cursor: string | undefined;
  let revoked = 0;
  do {
    const page = await revoker.listUserGrants(userId, { cursor, limit: 100 });
    for (const grant of page.items) {
      const meta = grant.metadata;
      const namedAgent = meta?.agentId && ids.has(meta.agentId);
      const namedIdentity = identityId && meta?.identityId === identityId;
      if (!namedAgent && !namedIdentity) continue;
      await revoker.revokeGrant(grant.id, userId);
      revoked += 1;
    }
    cursor = page.cursor;
  } while (cursor);
  return revoked;
}

/**
 * An owner or admin approves a product connection in this workspace and
 * creates the workspace agents row the first time. The API key stays on the
 * identity. Other members could not see the pending connection.
 */
export async function approveProductAccess(input: { userId: string; workspaceId: string; accessId: string }): Promise<{ agent_id: string }> {
  await requireWorkspaceAdmin(input.userId, input.workspaceId);
  const existing = await db
    .from("agent_workspace_access")
    .select("id, identity_id, status, agent_id")
    .eq("id", input.accessId)
    .eq("workspace_id", input.workspaceId)
    .maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  const access = existing.data as { id: string; identity_id: string; status: string; agent_id: string | null } | null;
  if (!access) throw new HubError("Not found", 404);
  if (access.status === "revoked") throw new HubError("This assistant was disconnected from the product", 409);
  const ident = await db
    .from("agent_identities")
    .select("id, is_active, name, provider, capabilities, connection_key, oauth_client_id, avatar_url, avatar_source, client_uri, logo_uri, website_url, created_by")
    .eq("id", access.identity_id)
    .maybeSingle();
  if (ident.error) throw new HubError(ident.error.message, 500);
  const identity = ident.data as {
    id: string;
    is_active: boolean;
    name: string;
    provider: Agent["provider"];
    capabilities: string[] | null;
    connection_key: string | null;
    oauth_client_id: string | null;
    avatar_url: string | null;
    avatar_source: "fetch" | "upload" | null;
    client_uri: string | null;
    logo_uri: string | null;
    website_url: string | null;
    created_by: string | null;
  } | null;
  if (!identity?.is_active) throw new HubError("This assistant was disconnected from the product", 409);
  let agentId = access.agent_id;
  if (!agentId) {
    const agent = await insertAgent({
      workspace_id: input.workspaceId,
      slug: agentSlug(identity.name),
      name: identity.name,
      provider: identity.provider,
      mode: "connected",
      capabilities: identity.capabilities ?? [],
      is_active: true,
      created_by: identity.created_by,
      owner_user_id: identity.created_by,
      oauth_client_id: identity.oauth_client_id,
      avatar_url: identity.avatar_url,
      avatar_source: identity.avatar_source,
      client_uri: identity.client_uri,
      logo_uri: identity.logo_uri,
      website_url: identity.website_url,
      connection_key: identity.connection_key,
      identity_id: identity.id,
    });
    agentId = agent.id;
  }
  await grantWorkspaceAccess({
    identityId: identity.id,
    workspaceId: input.workspaceId,
    status: "approved",
    userId: input.userId,
    agentId,
  });
  await setHomeIfEmpty(identity.id, input.workspaceId);
  return { agent_id: agentId };
}

/**
 * Signs the product connection out everywhere. Workspace rows, tasks, and
 * check-in history stay. Deactivating one workspace does not do this.
 */
export async function disconnectProductAgent(input: {
  userId: string;
  workspaceId: string;
  agentId: string;
  revoker?: GrantRevoker;
}): Promise<{ identity_id: string; grants_revoked: number }> {
  await requireMembership(input.userId, input.workspaceId);
  const existing = await db.from("agents").select(AGENT_COLUMNS).eq("id", input.agentId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  const agent = existing.data as Agent | null;
  if (!agent?.identity_id) throw new HubError("This assistant is not a product connection", 404);
  const ident = await db.from("agent_identities").select("created_by").eq("id", agent.identity_id).maybeSingle();
  if (ident.error) throw new HubError(ident.error.message, 500);
  await assertAgentOwner(input.userId, input.workspaceId, input.agentId);
  const createdBy = (ident.data as { created_by: string | null } | null)?.created_by ?? agent.created_by;
  const cleared = await db.from("agent_identities").update({ is_active: false, api_key_hash: null }).eq("id", agent.identity_id);
  if (cleared.error) throw new HubError(cleared.error.message, 500);
  const keys = await db.from("agents").update({ api_key_hash: null }).eq("identity_id", agent.identity_id);
  if (keys.error) throw new HubError(keys.error.message, 500);
  const access = await db.from("agent_workspace_access").update({ status: "revoked" }).eq("identity_id", agent.identity_id);
  if (access.error) throw new HubError(access.error.message, 500);
  const linked = await db.from("agents").select("id").eq("identity_id", agent.identity_id);
  if (linked.error) throw new HubError(linked.error.message, 500);
  const agentIds = ((linked.data ?? []) as { id: string }[]).map((row) => row.id);
  const grants = await revokeProductGrants(input.revoker, createdBy, agent.identity_id, agentIds);
  for (const id of agentIds) await stopWakeForAgent(id);
  return { identity_id: agent.identity_id, grants_revoked: grants };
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
  await assertAgentOwner(input.userId, input.workspaceId, input.agentId);
  const existing = await db.from("agents").select(AGENT_COLUMNS).eq("id", input.agentId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  const agent = existing.data as Agent | null;
  if (!agent) throw new HubError("Not found", 404);
  if (agent.is_active) throw new HubError("Deactivate the assistant before deleting it", 409);
  await retargetAgent(input.workspaceId, agent, null);
  const grants = await revokeAgentGrants(input.revoker, agent.created_by, agent.id);
  if (input.deleteAvatar) await input.deleteAvatar(agent.id);
  await stopWakeForAgent(agent.id);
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
