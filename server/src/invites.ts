import { createHash, randomBytes } from "node:crypto";
import { db, HubError } from "./db.js";
import { requireWorkspaceAdmin } from "./tenant.js";

const INVITE_DAYS = 7;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function newToken(): string {
  return randomBytes(32).toString("base64url");
}

function cleanEmail(email: string): string {
  const trimmed = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed) || trimmed.length > 200) throw new HubError("Enter a valid email address");
  return trimmed;
}

interface InviteRow {
  id: string;
  workspace_id: string;
  email: string;
  role: string;
  token_hash: string;
  invited_by: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
}

async function workspaceName(workspaceId: string): Promise<string> {
  const found = await db.from("workspaces").select("name, archived_at").eq("id", workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const row = found.data as { name: string; archived_at?: string | null } | null;
  if (!row || row.archived_at) throw new HubError("Not found", 404);
  return row.name;
}

export async function createInvite(input: { userId: string; workspaceId: string; email: string; origin: string }) {
  await requireWorkspaceAdmin(input.userId, input.workspaceId);
  const email = cleanEmail(input.email);
  const token = newToken();
  const inserted = await db
    .from("workspace_invites")
    .insert({
      workspace_id: input.workspaceId,
      email,
      role: "member",
      token_hash: hashToken(token),
      invited_by: input.userId,
      expires_at: new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000).toISOString(),
    })
    .select("id, email, expires_at")
    .single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not create the invite", 500);
  const row = inserted.data as { id: string; email: string; expires_at: string };
  return { id: row.id, email: row.email, expires_at: row.expires_at, link: `${input.origin.replace(/\/$/, "")}/invite/${token}` };
}

export async function listInvites(userId: string, workspaceId: string) {
  await requireWorkspaceAdmin(userId, workspaceId);
  const listed = await db.from("workspace_invites").select("id, email, role, expires_at, accepted_at, revoked_at, created_at").eq("workspace_id", workspaceId).order("created_at", { ascending: false });
  if (listed.error) throw new HubError(listed.error.message, 500);
  return { invites: listed.data ?? [] };
}

export async function revokeInvite(userId: string, workspaceId: string, inviteId: string) {
  await requireWorkspaceAdmin(userId, workspaceId);
  const saved = await db.from("workspace_invites").update({ revoked_at: new Date().toISOString() }).eq("id", inviteId).eq("workspace_id", workspaceId);
  if (saved.error) throw new HubError(saved.error.message, 500);
  return { ok: true };
}

export async function reissueInvite(input: { userId: string; workspaceId: string; inviteId: string; origin: string }) {
  await requireWorkspaceAdmin(input.userId, input.workspaceId);
  const found = await db.from("workspace_invites").select("id, email").eq("id", input.inviteId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const row = found.data as { id: string; email: string } | null;
  if (!row) throw new HubError("Not found", 404);
  await db.from("workspace_invites").update({ revoked_at: new Date().toISOString() }).eq("id", row.id);
  return createInvite({ userId: input.userId, workspaceId: input.workspaceId, email: row.email, origin: input.origin });
}

async function openInvite(token: string): Promise<InviteRow & { workspace_name: string }> {
  const found = await db.from("workspace_invites").select("*").eq("token_hash", hashToken(token)).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const invite = found.data as InviteRow | null;
  if (!invite || invite.revoked_at || invite.accepted_at) throw new HubError("This invite is no longer valid", 404);
  if (new Date(invite.expires_at).getTime() < Date.now()) throw new HubError("This invite has expired", 410);
  const name = await workspaceName(invite.workspace_id);
  return { ...invite, workspace_name: name };
}

async function accountExists(email: string): Promise<boolean> {
  const listed = await db.auth.admin.listUsers({ page: 1, perPage: 200 });
  if (listed.error) throw new HubError(listed.error.message, 500);
  return (listed.data.users ?? []).some((user) => user.email?.toLowerCase() === email);
}

export async function previewInvite(token: string) {
  const invite = await openInvite(token);
  return {
    workspace_name: invite.workspace_name,
    email: invite.email,
    account_exists: await accountExists(invite.email),
  };
}

async function addMember(invite: InviteRow, userId: string) {
  const existing = await db.from("workspace_members").select("user_id").eq("workspace_id", invite.workspace_id).eq("user_id", userId).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  if (!existing.data) {
    const inserted = await db.from("workspace_members").insert({ workspace_id: invite.workspace_id, user_id: userId, role: "member" });
    if (inserted.error) throw new HubError(inserted.error.message, 500);
  }
  const saved = await db.from("workspace_invites").update({ accepted_at: new Date().toISOString() }).eq("id", invite.id);
  if (saved.error) throw new HubError(saved.error.message, 500);
}

export async function acceptInviteAsNewUser(token: string, password: string) {
  if (password.length < 8 || password.length > 200) throw new HubError("Password must be at least 8 characters");
  const invite = await openInvite(token);
  if (await accountExists(invite.email)) throw new HubError("That email already has an account. Sign in, then open this link again.", 409);
  const created = await db.auth.admin.createUser({ email: invite.email, password, email_confirm: true });
  if (created.error || !created.data.user) throw new HubError(created.error?.message ?? "Could not create the account", 500);
  await addMember(invite, created.data.user.id);
  return { ok: true, email: invite.email };
}

export async function acceptInviteAsSignedIn(token: string, userId: string, email: string | null) {
  const invite = await openInvite(token);
  if (!email || email.toLowerCase() !== invite.email) throw new HubError("Sign in as the invited email to join", 403);
  await addMember(invite, userId);
  return { ok: true, workspace_id: invite.workspace_id };
}

export async function listPeople(userId: string, workspaceId: string) {
  await requireWorkspaceAdmin(userId, workspaceId);
  const members = await db.from("workspace_members").select("user_id, role").eq("workspace_id", workspaceId);
  if (members.error) throw new HubError(members.error.message, 500);
  const rows = (members.data ?? []) as { user_id: string; role: string }[];
  const listed = await db.auth.admin.listUsers({ page: 1, perPage: 200 });
  if (listed.error) throw new HubError(listed.error.message, 500);
  const byId = new Map((listed.data.users ?? []).map((user) => [user.id, user]));
  return {
    people: rows.map((row) => {
      const user = byId.get(row.user_id);
      const meta = (user?.user_metadata ?? {}) as { full_name?: string; name?: string };
      return {
        user_id: row.user_id,
        email: user?.email ?? null,
        name: meta.full_name || meta.name || null,
        role: row.role,
      };
    }),
  };
}

export async function promoteMember(actorId: string, workspaceId: string, userId: string) {
  await requireWorkspaceAdmin(actorId, workspaceId);
  const found = await db.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const role = (found.data as { role?: string } | null)?.role;
  if (!role) throw new HubError("Not found", 404);
  if (role === "owner") throw new HubError("The owner already administers this workspace", 409);
  const saved = await db.from("workspace_members").update({ role: "admin" }).eq("workspace_id", workspaceId).eq("user_id", userId);
  if (saved.error) throw new HubError(saved.error.message, 500);
  return { ok: true };
}

export async function removeMember(actorId: string, workspaceId: string, userId: string) {
  await requireWorkspaceAdmin(actorId, workspaceId);
  const found = await db.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const role = (found.data as { role?: string } | null)?.role;
  if (!role) throw new HubError("Not found", 404);
  if (role === "owner") {
    const owners = await db.from("workspace_members").select("user_id").eq("workspace_id", workspaceId).eq("role", "owner");
    if (owners.error) throw new HubError(owners.error.message, 500);
    if (((owners.data ?? []) as unknown[]).length <= 1) throw new HubError("The last owner cannot leave", 409);
  }
  const removed = await db.from("workspace_members").delete().eq("workspace_id", workspaceId).eq("user_id", userId);
  if (removed.error) throw new HubError(removed.error.message, 500);
  return { ok: true };
}

export async function renameWorkspace(userId: string, workspaceId: string, name: string) {
  await requireWorkspaceAdmin(userId, workspaceId);
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 80) throw new HubError("Name must be 1-80 characters");
  const saved = await db.from("workspaces").update({ name: trimmed }).eq("id", workspaceId);
  if (saved.error) throw new HubError(saved.error.message, 500);
  return { name: trimmed };
}
