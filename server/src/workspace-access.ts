import { waitUntil } from "./context.js";
import { db, HubError } from "./db.js";
import { AGENT_COLUMNS, type Agent } from "./types.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OPEN_TASK = ["queued", "claimed", "in_review", "awaiting_human"];

export interface WorkspaceEcho {
  id: string;
  slug: string;
  name: string;
}

export interface ApprovedWorkspace extends WorkspaceEcho {
  home: boolean;
  agent: Agent;
}

export interface PendingWorkspace {
  id: string;
  slug: string;
  name: string;
}

interface Picture {
  identityActive: boolean;
  homeId: string | null;
  approved: ApprovedWorkspace[];
  pending: PendingWorkspace[];
}

export type ToolWorkspace =
  | { kind: "legacy" }
  | { kind: "counts"; workspaces: { slug: string; name: string; task_count: number }[] }
  | { kind: "ready"; agent: Agent; workspace: WorkspaceEcho | null; picture: Picture };

export async function memberRole(userId: string, workspaceId: string): Promise<string | null> {
  const { data, error } = await db.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
  if (error) throw new HubError(error.message, 500);
  return ((data as { role?: string } | null)?.role) ?? null;
}

export async function ensureIdentity(input: {
  userId: string;
  name: string;
  provider: Agent["provider"];
  connectionKey: string | null;
  oauthClientId: string | null;
  clientUri: string | null;
  logoUri: string | null;
  websiteUrl: string | null;
  capabilities: string[];
  apiKeyHash?: string | null;
  avatarUrl?: string | null;
  avatarSource?: "fetch" | "upload" | null;
}): Promise<{ id: string; home_workspace_id: string | null }> {
  if (input.connectionKey) {
    const found = await db
      .from("agent_identities")
      .select("id, home_workspace_id")
      .eq("created_by", input.userId)
      .eq("connection_key", input.connectionKey)
      .maybeSingle();
    if (found.error) throw new HubError(found.error.message, 500);
    const existing = found.data as { id: string; home_workspace_id: string | null } | null;
    if (existing) {
      const patch: Record<string, unknown> = {
        name: input.name,
        provider: input.provider,
        oauth_client_id: input.oauthClientId,
        client_uri: input.clientUri,
        logo_uri: input.logoUri,
        website_url: input.websiteUrl,
        capabilities: input.capabilities,
        is_active: true,
      };
      if (input.apiKeyHash) patch.api_key_hash = input.apiKeyHash;
      if (input.avatarUrl) patch.avatar_url = input.avatarUrl;
      if (input.avatarSource) patch.avatar_source = input.avatarSource;
      const updated = await db.from("agent_identities").update(patch).eq("id", existing.id);
      if (updated.error) throw new HubError(updated.error.message, 500);
      return existing;
    }
  }
  const inserted = await db
    .from("agent_identities")
    .insert({
      created_by: input.userId,
      connection_key: input.connectionKey,
      oauth_client_id: input.oauthClientId,
      name: input.name,
      provider: input.provider,
      client_uri: input.clientUri,
      logo_uri: input.logoUri,
      website_url: input.websiteUrl,
      capabilities: input.capabilities,
      is_active: true,
      api_key_hash: input.apiKeyHash ?? null,
      avatar_url: input.avatarUrl ?? null,
      avatar_source: input.avatarSource ?? null,
      home_workspace_id: null,
    })
    .select("id, home_workspace_id")
    .single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not save the product connection", 500);
  return inserted.data as { id: string; home_workspace_id: string | null };
}

/** Pending never downgrades an approval. Revoked stays revoked until an owner approves again. */
export async function grantWorkspaceAccess(input: {
  identityId: string;
  workspaceId: string;
  status: "pending" | "approved";
  userId: string;
  agentId: string | null;
}): Promise<void> {
  const existing = await db
    .from("agent_workspace_access")
    .select("id, status, agent_id")
    .eq("identity_id", input.identityId)
    .eq("workspace_id", input.workspaceId)
    .maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  const row = existing.data as { id: string; status: string; agent_id: string | null } | null;
  if (!row) {
    const inserted = await db.from("agent_workspace_access").insert({
      identity_id: input.identityId,
      workspace_id: input.workspaceId,
      status: input.status,
      offered_by: input.userId,
      approved_by: input.status === "approved" ? input.userId : null,
      approved_at: input.status === "approved" ? new Date().toISOString() : null,
      agent_id: input.agentId,
    });
    if (inserted.error) throw new HubError(inserted.error.message, 500);
    return;
  }
  if (input.status === "pending" && row.status === "approved") return;
  if (row.status === "revoked" && input.status !== "approved") {
    throw new HubError("This workspace revoked the assistant. An owner has to approve it again.", 403);
  }
  const patch: Record<string, unknown> = {
    status: input.status,
    agent_id: input.agentId ?? row.agent_id,
  };
  if (input.status === "approved") {
    patch.approved_by = input.userId;
    patch.approved_at = new Date().toISOString();
  }
  const updated = await db.from("agent_workspace_access").update(patch).eq("id", row.id);
  if (updated.error) throw new HubError(updated.error.message, 500);
}

export async function setHomeIfEmpty(identityId: string, workspaceId: string): Promise<string> {
  const current = await db.from("agent_identities").select("home_workspace_id").eq("id", identityId).maybeSingle();
  if (current.error) throw new HubError(current.error.message, 500);
  const home = (current.data as { home_workspace_id: string | null } | null)?.home_workspace_id;
  if (home) return home;
  const updated = await db.from("agent_identities").update({ home_workspace_id: workspaceId }).eq("id", identityId);
  if (updated.error) throw new HubError(updated.error.message, 500);
  return workspaceId;
}

export async function homeAgent(identityId: string): Promise<Agent | null> {
  const ident = await db.from("agent_identities").select("home_workspace_id").eq("id", identityId).maybeSingle();
  if (ident.error) throw new HubError(ident.error.message, 500);
  const home = (ident.data as { home_workspace_id: string | null } | null)?.home_workspace_id;
  if (!home) return null;
  const agent = await db.from("agents").select(AGENT_COLUMNS).eq("identity_id", identityId).eq("workspace_id", home).maybeSingle();
  if (agent.error) throw new HubError(agent.error.message, 500);
  return (agent.data as Agent | null) ?? null;
}

export function touchIdentitySeen(identityId: string): void {
  const now = new Date().toISOString();
  waitUntil(
    Promise.resolve(db.from("agent_identities").update({ last_seen_at: now }).eq("id", identityId)).then(({ error }) => {
      if (error) console.error(JSON.stringify({ message: "identity last_seen update failed", error: error.message }));
    }),
  );
}

async function accessPicture(agent: Agent): Promise<Picture> {
  if (!agent.identity_id) return { identityActive: false, homeId: null, approved: [], pending: [] };
  const ident = await db
    .from("agent_identities")
    .select("is_active, home_workspace_id, created_by")
    .eq("id", agent.identity_id)
    .maybeSingle();
  if (ident.error) throw new HubError(ident.error.message, 500);
  const identity = ident.data as { is_active: boolean; home_workspace_id: string | null; created_by: string | null } | null;
  if (!identity) return { identityActive: false, homeId: null, approved: [], pending: [] };
  if (!identity.is_active) return { identityActive: false, homeId: identity.home_workspace_id, approved: [], pending: [] };
  const userId = identity.created_by ?? agent.created_by;
  const access = await db.from("agent_workspace_access").select("workspace_id, status, agent_id").eq("identity_id", agent.identity_id);
  if (access.error) throw new HubError(access.error.message, 500);
  const members = userId
    ? await db.from("workspace_members").select("workspace_id").eq("user_id", userId)
    : { data: [], error: null };
  if (members.error) throw new HubError(members.error.message, 500);
  const memberIds = new Set(((members.data ?? []) as { workspace_id: string }[]).map((row) => row.workspace_id));
  const rows = ((access.data ?? []) as { workspace_id: string; status: string; agent_id: string | null }[]).filter((row) => memberIds.has(row.workspace_id));
  const workspaceIds = [...new Set(rows.map((row) => row.workspace_id))];
  const agentIds = rows.map((row) => row.agent_id).filter((id): id is string => Boolean(id));
  const workspaces = workspaceIds.length
    ? await db.from("workspaces").select("id, slug, name, archived_at").in("id", workspaceIds)
    : { data: [], error: null };
  if (workspaces.error) throw new HubError(workspaces.error.message, 500);
  const agents = agentIds.length
    ? await db.from("agents").select(AGENT_COLUMNS).in("id", agentIds)
    : { data: [], error: null };
  if (agents.error) throw new HubError(agents.error.message, 500);
  const workspaceById = new Map(
    ((workspaces.data ?? []) as (WorkspaceEcho & { archived_at?: string | null })[])
      .filter((row) => !row.archived_at)
      .map((row) => [row.id, row]),
  );
  const agentById = new Map(((agents.data ?? []) as Agent[]).map((row) => [row.id, row]));
  const approved: ApprovedWorkspace[] = [];
  const pending: PendingWorkspace[] = [];
  for (const row of rows) {
    const workspace = workspaceById.get(row.workspace_id);
    if (!workspace) continue;
    if (row.status === "pending") {
      pending.push(workspace);
      continue;
    }
    if (row.status !== "approved" || !row.agent_id) continue;
    const linked = agentById.get(row.agent_id);
    if (!linked || linked.workspace_id !== row.workspace_id) continue;
    approved.push({ ...workspace, home: workspace.id === identity.home_workspace_id, agent: linked });
  }
  return { identityActive: true, homeId: identity.home_workspace_id, approved, pending };
}

export async function listAccessibleWorkspaces(agent: Agent, currentSlug: string | null): Promise<{
  approved: { id: string; slug: string; name: string; home: boolean; current: boolean }[];
  pending: PendingWorkspace[];
  workspace: WorkspaceEcho | null;
}> {
  const picture = agent.identity_id ? await accessPicture(agent) : { identityActive: true, homeId: agent.workspace_id, approved: [], pending: [] };
  if (agent.identity_id && !picture.identityActive) throw new Error("This assistant is disconnected from the product");
  if (agent.identity_id) touchIdentitySeen(agent.identity_id);
  const current = currentSlug ? picture.approved.find((workspace) => workspace.slug === currentSlug) ?? null : picture.approved.length === 1 ? picture.approved[0] : null;
  return {
    approved: picture.approved.map((workspace) => ({
      id: workspace.id,
      slug: workspace.slug,
      name: workspace.name,
      home: workspace.home,
      current: current?.id === workspace.id,
    })),
    pending: picture.pending,
    workspace: current ? { id: current.id, slug: current.slug, name: current.name } : null,
  };
}

/**
 * Picks the per-workspace agents row for this call. There is no saved current
 * workspace: the slug on this call, or the only approved workspace, decides.
 * A slug is accepted only when that workspace is approved and the connecting
 * user still belongs to it. A raw id is refused.
 */
export async function resolveToolWorkspace(agent: Agent, toolName: string, requestedSlug: string): Promise<ToolWorkspace> {
  if (!agent.identity_id) return { kind: "legacy" };
  const picture = await accessPicture(agent);
  if (!picture.identityActive) throw new Error("This assistant is disconnected from the product");
  touchIdentitySeen(agent.identity_id);
  if (requestedSlug && UUID.test(requestedSlug)) {
    throw new Error("Pass a workspace slug from list_accessible_workspaces, not an id");
  }
  const chosen = requestedSlug ? picture.approved.find((workspace) => workspace.slug === requestedSlug) : undefined;
  if (requestedSlug && !chosen) {
    throw new Error("That workspace is not approved for this assistant. Call list_accessible_workspaces.");
  }
  const single = !requestedSlug && picture.approved.length === 1 ? picture.approved[0] : undefined;
  const selected = chosen ?? single;
  if (!selected && !requestedSlug && picture.approved.length > 1 && toolName === "list_my_tasks") {
    const workspaces = [];
    for (const workspace of picture.approved) {
      const tasks = await db.from("tasks").select("id").eq("workspace_id", workspace.id).in("status", OPEN_TASK);
      if (tasks.error) throw new HubError(tasks.error.message, 500);
      workspaces.push({ slug: workspace.slug, name: workspace.name, task_count: ((tasks.data ?? []) as unknown[]).length });
    }
    return { kind: "counts", workspaces };
  }
  if (!selected && toolName === "list_accessible_workspaces") {
    return { kind: "ready", agent, workspace: null, picture };
  }
  if (!selected && picture.approved.length > 1) {
    const slugs = picture.approved.map((workspace) => workspace.slug).join(", ");
    throw new Error(`Pass workspace as one of: ${slugs}. Call list_accessible_workspaces.`);
  }
  if (!selected) throw new Error("This assistant is not approved in a workspace you still belong to.");
  if (!selected.agent.is_active && toolName !== "list_accessible_workspaces") {
    throw new Error("This assistant is deactivated in this workspace. That does not disconnect it from the product.");
  }
  return {
    kind: "ready",
    agent: selected.agent,
    workspace: { id: selected.id, slug: selected.slug, name: selected.name },
    picture,
  };
}
