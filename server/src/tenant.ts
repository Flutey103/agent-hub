import { db, HubError } from "./db.js";
import { cached } from "./request-cache.js";

/** 404, not 403, so a caller cannot tell a foreign id from a missing one. */
export async function requireMembership(userId: string, workspaceId: string): Promise<{ role: string | null }> {
  return cached(`membership:${workspaceId}:${userId}`, async () => {
    const { data, error } = await db.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
    if (error) throw new HubError(error.message, 500);
    if (!data) throw new HubError("Not found", 404);
    return { role: ((data as { role?: string }).role ?? null) };
  });
}

/** Owner or admin. 404 when the caller is not a member, so foreign workspaces stay hidden. */
export async function requireWorkspaceAdmin(userId: string, workspaceId: string): Promise<void> {
  const { data, error } = await db.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
  if (error) throw new HubError(error.message, 500);
  if (!data) throw new HubError("Not found", 404);
  const role = (data as { role?: string }).role;
  if (role !== "owner" && role !== "admin") throw new HubError("Only an owner or admin can do that", 403);
}

/**
 * Who may replace an agent's image: a workspace owner or admin, or the member
 * who added that agent. Callers must already have loaded the agent inside this
 * workspace. Non-members get 404.
 */
export async function requireAvatarEditor(userId: string, workspaceId: string, createdBy: string | null): Promise<void> {
  const { data, error } = await db.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
  if (error) throw new HubError(error.message, 500);
  if (!data) throw new HubError("Not found", 404);
  if (createdBy && createdBy === userId) return;
  throw new HubError("You can only change the image of an assistant you connected", 403);
}

export interface WorkspaceHeal {
  workspaceId: string | null;
  skipped: "invite" | null;
}

function invitePattern(email: string): string {
  return email.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Gives this caller their own workspace when they have no active membership
 * and no pending invite. An archived workspace is left archived. A second
 * call returns the workspace the first call created. The user id is the
 * caller's; this never provisions someone else.
 */
export async function healOwnWorkspace(user: { id: string; email?: string | null }): Promise<WorkspaceHeal> {
  const members = await db.from("workspace_members").select("workspace_id").eq("user_id", user.id);
  if (members.error) throw new HubError(members.error.message, 500);
  const ids = ((members.data ?? []) as { workspace_id: string }[]).map((row) => row.workspace_id).filter(Boolean);
  if (ids.length) {
    const spaces = await db.from("workspaces").select("id, archived_at").in("id", ids);
    if (spaces.error) throw new HubError(spaces.error.message, 500);
    const active = ((spaces.data ?? []) as { id: string; archived_at?: string | null }[]).find((row) => !row.archived_at);
    if (active) return { workspaceId: active.id, skipped: null };
  }
  const email = user.email?.trim().toLowerCase() ?? "";
  if (email) {
    const invites = await db.from("workspace_invites").select("email, expires_at").eq("status", "pending").ilike("email", invitePattern(email)).limit(5);
    if (invites.error) throw new HubError(invites.error.message, 500);
    const waiting = ((invites.data ?? []) as { expires_at?: string | null }[]).some((row) => {
      const expires = row.expires_at ? new Date(row.expires_at).getTime() : 0;
      return expires > Date.now();
    });
    if (waiting) return { workspaceId: null, skipped: "invite" };
  }
  const created = await db.rpc("provision_personal_workspace", { p_user_id: user.id });
  if (created.error || created.data == null || created.data === "") throw new HubError(created.error?.message ?? "Could not set up your workspace", 500);
  return { workspaceId: String(created.data), skipped: null };
}

export async function ensurePersonalWorkspace(user: { id: string; email?: string | null }): Promise<void> {
  await healOwnWorkspace(user);
}
