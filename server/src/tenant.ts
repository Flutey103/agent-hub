import { db, HubError } from "./db.js";

/** 404, not 403, so a caller cannot tell a foreign id from a missing one. */
export async function requireMembership(userId: string, workspaceId: string): Promise<void> {
  const { data, error } = await db.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
  if (error) throw new HubError(error.message, 500);
  if (!data) throw new HubError("Not found", 404);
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
  const role = (data as { role?: string }).role;
  if (role === "owner" || role === "admin") return;
  if (createdBy && createdBy === userId) return;
  throw new HubError("Only an owner, admin, or the person who added this assistant can change its image", 403);
}

/** Creates the single workspace only when none is active. Does not add later sign-ups. */
export async function bootstrapWorkspace(userId: string): Promise<void> {
  const listed = await db.from("workspaces").select("id, archived_at");
  if (listed.error) throw new HubError(listed.error.message, 500);
  const active = ((listed.data ?? []) as { id: string; archived_at?: string | null }[]).some((row) => !row.archived_at);
  if (active) return;
  const slug = `workspace-${userId.replace(/-/g, "").slice(0, 12)}`;
  const created = await db.from("workspaces").insert({ name: "Workspace", slug, created_by: userId }).select("id").single();
  if (created.error || !created.data) throw new HubError(created.error?.message ?? "Could not create the workspace", 500);
  const member = await db.from("workspace_members").insert({ workspace_id: (created.data as { id: string }).id, user_id: userId, role: "owner" });
  if (member.error) throw new HubError(member.error.message, 500);
}

export async function ensurePersonalWorkspace(userId: string): Promise<void> {
  await bootstrapWorkspace(userId);
}
