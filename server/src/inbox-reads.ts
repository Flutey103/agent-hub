import { db, HubError } from "./db.js";
import { requireMembership } from "./tenant.js";

const KEY = /^[\w:.-]{1,200}$/;

export async function listInboxReads(userId: string, workspaceId: string): Promise<{ item_key: string; read_at: string }[]> {
  await requireMembership(userId, workspaceId);
  const listed = await db.from("inbox_reads").select("item_key, read_at").eq("user_id", userId).eq("workspace_id", workspaceId);
  if (listed.error) throw new HubError(listed.error.message, 500);
  return (listed.data ?? []) as { item_key: string; read_at: string }[];
}

export async function markInboxRead(userId: string, workspaceId: string, itemKey: string): Promise<{ item_key: string; read_at: string }> {
  await requireMembership(userId, workspaceId);
  const key = itemKey.trim();
  if (!KEY.test(key)) throw new HubError("That inbox item is not valid", 400);
  const existing = await db.from("inbox_reads").select("item_key, read_at").eq("user_id", userId).eq("workspace_id", workspaceId).eq("item_key", key).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  if (existing.data) return existing.data as { item_key: string; read_at: string };
  const readAt = new Date().toISOString();
  const inserted = await db.from("inbox_reads").insert({ user_id: userId, workspace_id: workspaceId, item_key: key, read_at: readAt }).select("item_key, read_at").single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not mark the inbox item read", 500);
  return inserted.data as { item_key: string; read_at: string };
}
