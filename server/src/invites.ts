import { randomBytes } from "node:crypto";
import { safeNext } from "../../shared/invite-redirect.js";
import { nameFromEmail } from "../../shared/display-name.js";
import { db, HubError } from "./db.js";
import { env } from "./env.js";
import { requireWorkspaceAdmin } from "./tenant.js";

const INVITE_DAYS = 7;
const HOUR_MS = 60 * 60 * 1000;
const SENT = { ok: true as const };

export interface InviteDelivery {
  findUser(email: string): Promise<{ id: string } | null>;
  sendInvite(email: string, inviteId: string): Promise<void>;
  sendMagicLink(email: string, inviteId: string): Promise<void>;
}

let testDelivery: InviteDelivery | null = null;

/** Tests supply this. Production uses the service-role auth admin API. */
export function setInviteDeliveryForTests(delivery: InviteDelivery | null): void {
  testDelivery = delivery;
}

function cleanEmail(email: string): string {
  const trimmed = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed) || trimmed.length > 200) throw new HubError("Enter a valid email address", 400);
  return trimmed;
}

function cleanRole(role: string | undefined, actor: "owner" | "admin"): "member" | "admin" {
  const value = role ?? "member";
  if (value === "owner") throw new HubError("An invite cannot grant the owner role", 403);
  if (value !== "member" && value !== "admin") throw new HubError("Choose member or admin", 400);
  if (value === "admin" && actor !== "owner") throw new HubError("Only an owner can invite an admin", 403);
  return value;
}

interface InviteRow {
  id: string;
  workspace_id: string;
  email: string;
  role: string;
  status: string;
  invited_by: string;
  expires_at: string;
  accepted_at: string | null;
  accepted_by: string | null;
  revoked_at: string | null;
}

async function actorRole(userId: string, workspaceId: string): Promise<"owner" | "admin"> {
  await requireWorkspaceAdmin(userId, workspaceId);
  const found = await db.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const role = (found.data as { role?: string } | null)?.role;
  if (role !== "owner" && role !== "admin") throw new HubError("Only an owner or admin can do that", 403);
  return role;
}

function acceptRedirect(inviteId: string): string {
  return `${env.publicUrl}/invite/accept?invite=${inviteId}`;
}

const liveDelivery: InviteDelivery = {
  async findUser(email) {
    const found = await db.rpc("auth_user_by_email", { p_email: email });
    if (found.error) throw new HubError("Could not send the invite", 500);
    const id = typeof found.data === "string" ? found.data : null;
    return id ? { id } : null;
  },
  async sendInvite(email, inviteId) {
    const sent = await db.auth.admin.inviteUserByEmail(email, {
      redirectTo: acceptRedirect(inviteId),
      data: { invite_id: inviteId },
    });
    if (sent.error) throw new HubError("Could not send the invite", 500);
  },
  async sendMagicLink(email, inviteId) {
    const sent = await db.auth.signInWithOtp({
      email,
      options: {
        shouldCreateUser: false,
        emailRedirectTo: acceptRedirect(inviteId),
        data: { invite_id: inviteId },
      },
    });
    if (sent.error) throw new HubError("Could not send the invite", 500);
  },
};

function delivery(): InviteDelivery {
  return testDelivery ?? liveDelivery;
}

async function audit(workspaceId: string, event: string, detail: Record<string, unknown>) {
  await db.from("activity").insert({ workspace_id: workspaceId, agent_id: null, task_id: null, event, detail, created_at: new Date().toISOString() });
}

async function recentSends(workspaceId: string) {
  const listed = await db.from("activity").select("event, detail, created_at").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(200);
  if (listed.error) throw new HubError(listed.error.message, 500);
  const cutoff = Date.now() - HOUR_MS;
  return ((listed.data ?? []) as { event: string; detail: { invite_id?: string }; created_at: string }[]).filter((row) => {
    return (row.event === "invite_created" || row.event === "invite_resent") && new Date(row.created_at).getTime() >= cutoff;
  });
}

async function assertWorkspaceRate(workspaceId: string) {
  const recent = await recentSends(workspaceId);
  if (recent.length >= 20) throw new HubError("Too many invites for this workspace. Try again in an hour.", 429);
}

async function assertInviteRate(workspaceId: string, inviteId: string) {
  const recent = await recentSends(workspaceId);
  const mine = recent.filter((row) => row.event === "invite_resent" && row.detail?.invite_id === inviteId);
  if (mine.length >= 3) throw new HubError("This invite was resent too many times. Try again in an hour.", 429);
}

async function sendFor(email: string, inviteId: string, existing: { id: string } | null) {
  if (existing) await delivery().sendMagicLink(email, inviteId);
  else await delivery().sendInvite(email, inviteId);
}

export async function createInvite(input: { userId: string; workspaceId: string; email: string; role?: string }) {
  const actor = await actorRole(input.userId, input.workspaceId);
  const email = cleanEmail(input.email);
  const role = cleanRole(input.role, actor);
  const member = await db.from("workspace_members").select("user_id").eq("workspace_id", input.workspaceId);
  if (member.error) throw new HubError(member.error.message, 500);
  const existingUser = await delivery().findUser(email);
  const memberIds = new Set(((member.data ?? []) as { user_id: string }[]).map((row) => row.user_id));
  if (existingUser && memberIds.has(existingUser.id)) return SENT;
  await assertWorkspaceRate(input.workspaceId);
  const pending = await db.from("workspace_invites").select("id, email, status").eq("workspace_id", input.workspaceId).eq("email", email).eq("status", "pending");
  if (pending.error) throw new HubError(pending.error.message, 500);
  const open = ((pending.data ?? []) as { id: string }[])[0];
  if (open) {
    await resendInvite({ userId: input.userId, workspaceId: input.workspaceId, inviteId: open.id });
    return SENT;
  }
  const inserted = await db
    .from("workspace_invites")
    .insert({
      workspace_id: input.workspaceId,
      email,
      role,
      status: "pending",
      token_hash: randomBytes(32).toString("hex"),
      invited_by: input.userId,
      expires_at: new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000).toISOString(),
    })
    .select("id")
    .single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not create the invite", 500);
  const id = (inserted.data as { id: string }).id;
  try {
    await sendFor(email, id, existingUser);
  } catch (error) {
    await db.from("workspace_invites").update({ status: "revoked", revoked_at: new Date().toISOString() }).eq("id", id);
    await audit(input.workspaceId, "invite_failed", { invite_id: id, reason: "send" });
    throw error instanceof HubError ? error : new HubError("Could not send the invite", 500);
  }
  await audit(input.workspaceId, "invite_created", { invite_id: id, role, by: input.userId });
  return SENT;
}

export async function listInvites(userId: string, workspaceId: string) {
  await actorRole(userId, workspaceId);
  const listed = await db.from("workspace_invites").select("id, email, role, status, expires_at, accepted_at, revoked_at, created_at").eq("workspace_id", workspaceId).order("created_at", { ascending: false });
  if (listed.error) throw new HubError(listed.error.message, 500);
  const rows = (listed.data ?? []) as unknown as InviteRow[];
  const now = Date.now();
  for (const row of rows) {
    if (row.status === "pending" && new Date(row.expires_at).getTime() <= now) {
      await db.from("workspace_invites").update({ status: "expired" }).eq("id", row.id).eq("status", "pending");
      row.status = "expired";
    }
  }
  return { invites: rows };
}

export async function revokeInvite(userId: string, workspaceId: string, inviteId: string) {
  await actorRole(userId, workspaceId);
  const saved = await db.from("workspace_invites").update({ status: "revoked", revoked_at: new Date().toISOString() }).eq("id", inviteId).eq("workspace_id", workspaceId).eq("status", "pending").select("id");
  if (saved.error) throw new HubError(saved.error.message, 500);
  if (!saved.data || (Array.isArray(saved.data) && saved.data.length === 0)) throw new HubError("Not found", 404);
  await audit(workspaceId, "invite_revoked", { invite_id: inviteId, by: userId });
  return { ok: true };
}

export async function resendInvite(input: { userId: string; workspaceId: string; inviteId: string }) {
  await actorRole(input.userId, input.workspaceId);
  await assertWorkspaceRate(input.workspaceId);
  await assertInviteRate(input.workspaceId, input.inviteId);
  const found = await db.from("workspace_invites").select("*").eq("id", input.inviteId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const row = found.data as InviteRow | null;
  if (!row || row.status === "accepted" || row.status === "revoked") throw new HubError("Not found", 404);
  const expires = new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const saved = await db.from("workspace_invites").update({ status: "pending", expires_at: expires, revoked_at: null }).eq("id", row.id).eq("workspace_id", input.workspaceId).select("id");
  if (saved.error) throw new HubError(saved.error.message, 500);
  try {
    await sendFor(row.email, row.id, await delivery().findUser(row.email));
  } catch (error) {
    await audit(input.workspaceId, "invite_failed", { invite_id: row.id, reason: "resend" });
    throw error instanceof HubError ? error : new HubError("Could not send the invite", 500);
  }
  await audit(input.workspaceId, "invite_resent", { invite_id: row.id, by: input.userId });
  return SENT;
}

const INVITE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type InvitePreview =
  | { state: "missing" }
  | { state: "revoked" | "expired" | "accepted" }
  | { state: "pending"; workspace_id: string; workspace_name: string };

/** Public status for the accept page. Does not include the invited email. */
export async function previewInvite(inviteId: string): Promise<InvitePreview> {
  if (!INVITE_ID.test(inviteId)) return { state: "missing" };
  const found = await db.from("workspace_invites").select("id, status, expires_at, revoked_at, accepted_at, workspace_id").eq("id", inviteId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const invite = found.data as Pick<InviteRow, "id" | "status" | "expires_at" | "revoked_at" | "accepted_at" | "workspace_id"> | null;
  if (!invite) return { state: "missing" };
  if (invite.status === "revoked" || invite.revoked_at) return { state: "revoked" };
  if (invite.status === "accepted" || invite.accepted_at) return { state: "accepted" };
  if (invite.status === "expired" || new Date(invite.expires_at).getTime() <= Date.now()) {
    await db.from("workspace_invites").update({ status: "expired" }).eq("id", invite.id).eq("status", "pending");
    return { state: "expired" };
  }
  const workspace = await db.from("workspaces").select("name").eq("id", invite.workspace_id).maybeSingle();
  const name = (workspace.data as { name?: string } | null)?.name?.trim() || "the workspace";
  return { state: "pending", workspace_id: invite.workspace_id, workspace_name: name };
}

async function loadInvite(id: string): Promise<InviteRow> {
  const found = await db.from("workspace_invites").select("*").eq("id", id).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const invite = found.data as InviteRow | null;
  if (!invite) throw new HubError("This invite link is not valid", 404);
  return invite;
}

export async function acceptInvite(input: { inviteId: string; userId: string; email: string | null; emailConfirmed: boolean }) {
  const invite = await loadInvite(input.inviteId);
  const email = input.email?.trim().toLowerCase() ?? "";
  const fail = async (message: string, status: number) => {
    await audit(invite.workspace_id, "invite_failed", { invite_id: invite.id, reason: message });
    throw new HubError(message, status);
  };
  if (!input.emailConfirmed) return fail("Confirm the email address before joining", 403);
  if (invite.status === "revoked" || invite.revoked_at) return fail("This invite has been revoked", 403);
  if (invite.status === "accepted" || invite.accepted_at) return fail("This invite has already been used", 409);
  if (invite.status === "expired" || new Date(invite.expires_at).getTime() <= Date.now()) {
    await db.from("workspace_invites").update({ status: "expired" }).eq("id", invite.id).eq("status", "pending");
    return fail("This invite has expired", 410);
  }
  if (!email || email !== invite.email) return fail("This invite is for a different account. Sign out and open the email again.", 403);
  const member = await db.from("workspace_members").select("user_id").eq("workspace_id", invite.workspace_id).eq("user_id", input.userId).maybeSingle();
  if (member.error) throw new HubError(member.error.message, 500);
  if (member.data) {
    await db.from("workspace_invites").update({ status: "accepted", accepted_at: new Date().toISOString(), accepted_by: input.userId }).eq("id", invite.id).eq("status", "pending");
    return fail("You are already a member of this workspace", 409);
  }
  const rpc = await db.rpc("accept_workspace_invite", { p_invite: invite.id, p_user: input.userId, p_email: email });
  if (rpc.error && !String(rpc.error.message).includes("unknown rpc")) {
    const message = rpc.error.message;
    if (message.includes("email mismatch")) return fail("This invite is for a different account. Sign out and open the email again.", 403);
    if (message.includes("expired")) return fail("This invite has expired", 410);
    if (message.includes("revoked")) return fail("This invite has been revoked", 403);
    return fail("This invite has already been used", 409);
  }
  if (rpc.error) {
    const claimed = await db.from("workspace_invites").update({ status: "accepted", accepted_at: new Date().toISOString(), accepted_by: input.userId }).eq("id", invite.id).eq("status", "pending").select("id");
    if (claimed.error) throw new HubError(claimed.error.message, 500);
    if (!claimed.data || (Array.isArray(claimed.data) && claimed.data.length === 0)) return fail("This invite has already been used", 409);
    const existing = await db.from("workspace_members").select("user_id").eq("workspace_id", invite.workspace_id).eq("user_id", input.userId).maybeSingle();
    if (existing.error) throw new HubError(existing.error.message, 500);
    if (!existing.data) {
      const inserted = await db.from("workspace_members").insert({ workspace_id: invite.workspace_id, user_id: input.userId, role: invite.role === "admin" ? "admin" : "member" });
      if (inserted.error) throw new HubError(inserted.error.message, 500);
    }
  }
  await audit(invite.workspace_id, "invite_accepted", { invite_id: invite.id, by: input.userId });
  return { ok: true, workspace_id: invite.workspace_id };
}

export { safeNext };

export async function listPeople(userId: string, workspaceId: string) {
  await requireWorkspaceAdmin(userId, workspaceId);
  const members = await db.from("workspace_members").select("user_id, role").eq("workspace_id", workspaceId);
  if (members.error) throw new HubError(members.error.message, 500);
  const rows = (members.data ?? []) as { user_id: string; role: string }[];
  if (!db.auth.admin?.listUsers) {
    return { people: rows.map((row) => ({ user_id: row.user_id, email: null, name: null, role: row.role })) };
  }
  const listed = await db.auth.admin.listUsers({ page: 1, perPage: 200 });
  if (listed.error) throw new HubError(listed.error.message, 500);
  const byId = new Map((listed.data.users ?? []).map((user) => [user.id, user]));
  const profiles = await db.from("profiles").select("user_id, display_name").in("user_id", rows.map((row) => row.user_id));
  const profileName = new Map<string, string>();
  if (!profiles.error) {
    for (const row of (profiles.data ?? []) as { user_id?: string; display_name?: string | null }[]) {
      const name = row.display_name?.trim();
      if (row.user_id && name) profileName.set(row.user_id, name);
    }
  }
  return {
    people: rows.map((row) => {
      const user = byId.get(row.user_id);
      const meta = (user?.user_metadata ?? {}) as { full_name?: string; name?: string };
      const email = user?.email ?? null;
      return { user_id: row.user_id, email, name: profileName.get(row.user_id) || meta.full_name || meta.name || nameFromEmail(email), role: row.role };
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
