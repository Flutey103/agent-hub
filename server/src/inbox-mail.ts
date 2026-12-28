import { agentOwnerId, ownsLoop, seesTask, type InboxAudience } from "../../shared/inbox-audience.js";
import { applyMailQuery, inboxActionCount, trashExpired, type InboxType, type MailItem, type MailQuery } from "../../shared/inbox-mail.js";
import { inboxSnippet } from "../../shared/inbox.js";
import { inboxMessageBody, inboxOutputHref, stripInboxMarkdown } from "../../shared/inbox-summary.js";
import { selectedOptionsOnly } from "../../shared/loop-output.js";
import { db, HubError } from "./db.js";
import { requireMembership } from "./tenant.js";

const KEY = /^[\w:.-]{1,200}$/;
const UPSERT_CHUNK = 500;
const CONTENT = ["subject", "snippet", "body", "sender_name", "item_type", "needs_action", "outcome", "agent_id", "loop_id", "loop_name", "created_at"] as const;

interface Stored extends MailItem {
  user_id: string;
  workspace_id: string;
}

function asType(value: unknown): InboxType {
  if (value === "loop_result" || value === "approval" || value === "task" || value === "contacts" || value === "emails" || value === "knowledge" || value === "message") return value;
  return "message";
}

function text(value: unknown, max = 4000): string {
  return String(value ?? "").trim().slice(0, max);
}

function contentRow(userId: string, workspaceId: string, draft: Draft) {
  return {
    user_id: userId,
    workspace_id: workspaceId,
    item_key: draft.item_key,
    created_at: draft.created_at,
    subject: draft.subject,
    snippet: draft.snippet,
    body: draft.body,
    sender_name: draft.sender_name,
    item_type: draft.item_type,
    needs_action: draft.needs_action,
    outcome: draft.outcome,
    agent_id: draft.agent_id,
    loop_id: draft.loop_id,
    loop_name: draft.loop_name,
  };
}

function contentChanged(prior: Stored, draft: Draft): boolean {
  const next = contentRow("", "", draft);
  return CONTENT.some((field) => (prior[field] ?? null) !== (next[field] ?? null));
}

export async function syncInbox(userId: string, workspaceId: string): Promise<void> {
  const member = await db.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
  if (member.error) throw new HubError(member.error.message, 500);
  if (!member.data) throw new HubError("Not found", 404);
  const role = String((member.data as { role?: string }).role || "member");
  const drafts = await collectInbox(userId, workspaceId, role);
  const existing = await db.from("inbox_reads").select("*").eq("user_id", userId).eq("workspace_id", workspaceId);
  if (existing.error) throw new HubError(existing.error.message, 500);
  const byKey = new Map(((existing.data ?? []) as Stored[]).map((row) => [row.item_key, row]));
  const wanted = new Set(drafts.map((draft) => draft.item_key));
  const stale = [...byKey.keys()].filter((key) => !wanted.has(key));
  if (stale.length) {
    const removed = await db.from("inbox_reads").delete().eq("user_id", userId).eq("workspace_id", workspaceId).in("item_key", stale);
    if (removed.error) throw new HubError(removed.error.message, 500);
  }
  const writes = drafts.filter((draft) => {
    const prior = byKey.get(draft.item_key);
    if (prior?.deleted_at && trashExpired(prior.deleted_at)) return false;
    return !prior || contentChanged(prior, draft);
  }).map((draft) => contentRow(userId, workspaceId, draft));
  for (let index = 0; index < writes.length; index += UPSERT_CHUNK) {
    const saved = await db.from("inbox_reads").upsert(writes.slice(index, index + UPSERT_CHUNK), { onConflict: "user_id,workspace_id,item_key" });
    if (saved.error) throw new HubError(saved.error.message, 500);
  }
}

async function rowsFor(userId: string, workspaceId: string): Promise<MailItem[]> {
  const listed = await db.from("inbox_reads").select("*").eq("user_id", userId).eq("workspace_id", workspaceId);
  if (listed.error) throw new HubError(listed.error.message, 500);
  const now = new Date();
  const rows = (listed.data ?? []) as Stored[];
  // Keep an expired trash row. Deleting it lets the next sync insert a fresh unread copy of the same source.
  return rows.filter((row) => !(row.deleted_at && trashExpired(row.deleted_at, now))).map(present);
}

function present(row: Stored): MailItem {
  return {
    item_key: row.item_key,
    item_type: asType(row.item_type),
    subject: row.subject || row.item_key,
    snippet: row.snippet || "",
    body: row.body || "",
    sender_name: row.sender_name || "Agent Hub",
    agent_id: row.agent_id ?? null,
    loop_id: row.loop_id ?? null,
    loop_name: row.loop_name ?? null,
    needs_action: Boolean(row.needs_action),
    outcome: row.outcome ?? null,
    created_at: row.created_at || new Date(0).toISOString(),
    read_at: row.read_at ?? null,
    starred_at: row.starred_at ?? null,
    deleted_at: row.deleted_at ?? null,
  };
}

export async function listInbox(userId: string, workspaceId: string, query: MailQuery) {
  await syncInbox(userId, workspaceId);
  const items = await rowsFor(userId, workspaceId);
  if (query.itemKey) {
    const item = items.find((row) => row.item_key === query.itemKey) ?? null;
    const unread = items.filter((row) => !row.deleted_at && !row.read_at).length;
    return { items: item ? [item] : [], total: item ? 1 : 0, unread, actionable: inboxActionCount(items), page: 1, pages: 1 };
  }
  return applyMailQuery(items, query);
}

/** Unread inbox rows for the nav badge. Counts current sources without writing inbox_reads. */
export async function inboxUnreadCount(userId: string, workspaceId: string): Promise<number> {
  const membership = await requireMembership(userId, workspaceId);
  const role = String(membership.role || "member");
  const [sources, listed] = await Promise.all([
    loadInboxSources(workspaceId, UNREAD_TASK_COLUMNS, { names: false, summary: false }),
    db.from("inbox_reads").select("item_key, read_at, deleted_at").eq("user_id", userId).eq("workspace_id", workspaceId),
  ]);
  if (listed.error) throw new HubError(listed.error.message, 500);
  const { runLoop, seesResult } = inboxAudienceFrom(userId, role, sources);
  const reads = new Map(((listed.data ?? []) as { item_key?: string; read_at?: string | null; deleted_at?: string | null }[]).map((row) => [String(row.item_key || ""), row]));
  let unread = 0;
  for (const task of sources.tasks.slice(0, 1000)) {
    if (task.system_kind !== "loop_delivery") continue;
    const loopId = runLoop.get(String(task.loop_run_id || "")) || null;
    if (!seesResult(loopId, task)) continue;
    const row = reads.get(`delivery:${task.id}`);
    if (row?.deleted_at || row?.read_at) continue;
    unread += 1;
  }
  return unread;
}

async function loadOwn(userId: string, workspaceId: string, itemKey: string): Promise<Stored> {
  await requireMembership(userId, workspaceId);
  const key = itemKey.trim();
  if (!KEY.test(key)) throw new HubError("That inbox item is not valid", 400);
  const found = await db.from("inbox_reads").select("*").eq("user_id", userId).eq("workspace_id", workspaceId).eq("item_key", key).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  if (found.data) return found.data as Stored;
  await syncInbox(userId, workspaceId);
  const synced = await db.from("inbox_reads").select("*").eq("user_id", userId).eq("workspace_id", workspaceId).eq("item_key", key).maybeSingle();
  if (synced.error) throw new HubError(synced.error.message, 500);
  if (!synced.data) throw new HubError("Not found", 404);
  return synced.data as Stored;
}

export async function setInboxRead(userId: string, workspaceId: string, itemKey: string, read: boolean) {
  const row = await loadOwn(userId, workspaceId, itemKey);
  const readAt = read ? row.read_at || new Date().toISOString() : null;
  const updated = await db.from("inbox_reads").update({ read_at: readAt }).eq("user_id", userId).eq("workspace_id", workspaceId).eq("item_key", row.item_key);
  if (updated.error) throw new HubError(updated.error.message, 500);
  return { item_key: row.item_key, read_at: readAt };
}

export async function setInboxStar(userId: string, workspaceId: string, itemKey: string, starred: boolean) {
  const row = await loadOwn(userId, workspaceId, itemKey);
  const starredAt = starred ? row.starred_at || new Date().toISOString() : null;
  const updated = await db.from("inbox_reads").update({ starred_at: starredAt }).eq("user_id", userId).eq("workspace_id", workspaceId).eq("item_key", row.item_key);
  if (updated.error) throw new HubError(updated.error.message, 500);
  return { item_key: row.item_key, starred_at: starredAt };
}

/** Hides the inbox copy. Does not approve, decline, or cancel the underlying work. */
export async function deleteInboxItems(userId: string, workspaceId: string, itemKeys: string[]) {
  const now = new Date().toISOString();
  const keys = [];
  for (const itemKey of itemKeys) {
    const row = await loadOwn(userId, workspaceId, itemKey);
    const updated = await db.from("inbox_reads").update({ deleted_at: row.deleted_at || now }).eq("user_id", userId).eq("workspace_id", workspaceId).eq("item_key", row.item_key);
    if (updated.error) throw new HubError(updated.error.message, 500);
    keys.push(row.item_key);
  }
  return { deleted: keys };
}

export async function restoreInboxItems(userId: string, workspaceId: string, itemKeys: string[]) {
  const keys = [];
  for (const itemKey of itemKeys) {
    const row = await loadOwn(userId, workspaceId, itemKey);
    const updated = await db.from("inbox_reads").update({ deleted_at: null }).eq("user_id", userId).eq("workspace_id", workspaceId).eq("item_key", row.item_key);
    if (updated.error) throw new HubError(updated.error.message, 500);
    keys.push(row.item_key);
  }
  return { restored: keys };
}

export async function emptyInboxTrash(userId: string, workspaceId: string) {
  await requireMembership(userId, workspaceId);
  const listed = await db.from("inbox_reads").select("item_key, deleted_at").eq("user_id", userId).eq("workspace_id", workspaceId);
  if (listed.error) throw new HubError(listed.error.message, 500);
  const doomed = ((listed.data ?? []) as { item_key: string; deleted_at?: string | null }[]).filter((row) => row.deleted_at && !trashExpired(row.deleted_at));
  const hidden = new Date(0).toISOString();
  for (const row of doomed) {
    const removed = await db.from("inbox_reads").update({ deleted_at: hidden }).eq("user_id", userId).eq("workspace_id", workspaceId).eq("item_key", row.item_key);
    if (removed.error) throw new HubError(removed.error.message, 500);
  }
  return { removed: doomed.length };
}

interface Draft extends MailItem {}

/** A finished image-selects step already has one approval message. Do not also mail the task summary. */
export function imageSelectCoveredByApproval(task: { id?: unknown; expected_output?: unknown }, approvals: { previous_task_id?: unknown }[]): boolean {
  if (task.expected_output !== "image_selects" || !task.id) return false;
  return approvals.some((approval) => approval.previous_task_id === task.id);
}

const LIST_TASK_COLUMNS = "id, title, brief, result_summary, status, system_kind, review_mode, assignee_agent_id, completed_by_agent_id, loop_run_id, stage_index, updated_at, created_at, requires_review, archived_at, abandoned_count, expected_output, created_by, owner_scope_user_id, last_release_reason, scheduled_for";
const UNREAD_TASK_COLUMNS = "id, status, system_kind, assignee_agent_id, completed_by_agent_id, loop_run_id, archived_at, created_by, owner_scope_user_id";

async function loadInboxSources(workspaceId: string, taskColumns: string, options?: { names?: boolean; summary?: boolean }) {
  const taskSelect = options?.summary === false ? taskColumns : `${taskColumns}, inbox_summary`;
  const [agents, steps, loops, runs, reviewerRows, withSummary] = await Promise.all([
    db.from("agents").select("id, name, owner_user_id, created_by").eq("workspace_id", workspaceId),
    db.from("loop_steps").select("loop_id, agent_id, position, completion_mode").eq("workspace_id", workspaceId),
    options?.names === false ? Promise.resolve({ data: [], error: null }) : db.from("loops").select("id, name").eq("workspace_id", workspaceId),
    db.from("loop_runs").select("id, loop_id").eq("workspace_id", workspaceId),
    db.from("loop_step_reviewers").select("loop_id, user_id").eq("workspace_id", workspaceId),
    db.from("tasks").select(taskSelect).eq("workspace_id", workspaceId),
  ]);
  if (agents.error) throw new HubError(agents.error.message, 500);
  if (steps.error) throw new HubError(steps.error.message, 500);
  if (loops.error) throw new HubError(loops.error.message, 500);
  if (runs.error) throw new HubError(runs.error.message, 500);
  if (reviewerRows.error && !/does not exist|schema cache/i.test(reviewerRows.error.message)) throw new HubError(reviewerRows.error.message, 500);
  const tasks = options?.summary !== false && withSummary.error && /inbox_summary|does not exist|schema cache/i.test(withSummary.error.message)
    ? await db.from("tasks").select(taskColumns).eq("workspace_id", workspaceId)
    : withSummary;
  if (tasks.error) throw new HubError(tasks.error.message, 500);
  return {
    agents: (agents.data ?? []) as { id: string; name?: string; owner_user_id?: string | null; created_by?: string | null }[],
    steps: (steps.data ?? []) as { loop_id?: string; agent_id?: string | null }[],
    loops: (loops.data ?? []) as { id: string; name?: string }[],
    runs: (runs.data ?? []) as { id: string; loop_id?: string }[],
    tasks: ((tasks.data ?? []) as unknown as Record<string, unknown>[]).filter((task) => !task.archived_at),
    reviewers: (reviewerRows.data ?? []) as { loop_id?: string; user_id?: string }[],
  };
}

function inboxAudienceFrom(userId: string, role: string, sources: Awaited<ReturnType<typeof loadInboxSources>>) {
  const owners = new Map(sources.agents.map((agent) => [agent.id, agentOwnerId(agent)]));
  const loopOwners = new Map<string, Set<string>>();
  for (const step of sources.steps) {
    if (!step.loop_id) continue;
    const set = loopOwners.get(step.loop_id) ?? new Set<string>();
    const owner = step.agent_id ? owners.get(step.agent_id) : null;
    if (owner) set.add(owner);
    loopOwners.set(step.loop_id, set);
  }
  const reviewersByLoop = new Map<string, Set<string>>();
  for (const row of sources.reviewers) {
    if (!row.loop_id || !row.user_id) continue;
    const set = reviewersByLoop.get(row.loop_id) ?? new Set<string>();
    set.add(row.user_id);
    reviewersByLoop.set(row.loop_id, set);
  }
  const audience: InboxAudience = { userId, role, owners, loopOwners };
  const runLoop = new Map(sources.runs.map((run) => [run.id, run.loop_id || null]));
  const seesResult = (loopId: string | null, task: Record<string, unknown>) => {
    if (role === "owner" || role === "admin") return true;
    if (loopId && ownsLoop(audience, loopId)) return true;
    if (loopId && reviewersByLoop.get(loopId)?.has(userId)) return true;
    return seesTask(audience, {
      assignee_agent_id: task.assignee_agent_id ? String(task.assignee_agent_id) : null,
      completed_by_agent_id: task.completed_by_agent_id ? String(task.completed_by_agent_id) : null,
      created_by: task.created_by ? String(task.created_by) : null,
      owner_scope_user_id: task.owner_scope_user_id ? String(task.owner_scope_user_id) : null,
      loop_id: loopId,
    });
  };
  return { audience, runLoop, seesResult };
}

async function collectInbox(userId: string, workspaceId: string, role: string): Promise<Draft[]> {
  const sources = await loadInboxSources(workspaceId, LIST_TASK_COLUMNS);
  const agentName = new Map(sources.agents.map((agent) => [agent.id, agent.name || "Assistant"]));
  const { runLoop, seesResult } = inboxAudienceFrom(userId, role, sources);
  const loopName = new Map(sources.loops.map((loop) => [loop.id, loop.name || "Loop"]));
  const taskRows = sources.tasks;

  const drafts: Draft[] = [];
  const push = (draft: Draft) => {
    drafts.push({ ...draft, snippet: inboxSnippet(stripInboxMarkdown(draft.snippet || draft.body || draft.subject)) });
  };
  const sender = (agentId: unknown) => agentName.get(String(agentId || "")) || "Assistant";
  const copyFor = (task: Record<string, unknown>) => {
    const source = selectedOptionsOnly(String(task.inbox_summary || task.result_summary || task.brief || "").trim());
    const href = source ? inboxOutputHref({ taskId: String(task.id || "") }) : null;
    return inboxMessageBody(source, href, { link: Boolean(href) });
  };
  for (const task of taskRows.slice(0, 1000)) {
    if (task.system_kind !== "loop_delivery") continue;
    const loopId = runLoop.get(String(task.loop_run_id || "")) || null;
    if (!seesResult(loopId, task)) continue;
    const agentId = String(task.completed_by_agent_id || task.assignee_agent_id || "") || null;
    const body = copyFor(task);
    const when = String(task.updated_at || task.created_at || new Date().toISOString());
    push({
      item_key: `delivery:${task.id}`,
      item_type: "loop_result",
      subject: text(task.title, 200) || "Loop result",
      snippet: stripInboxMarkdown(body),
      body,
      sender_name: sender(agentId),
      agent_id: agentId,
      loop_id: loopId,
      loop_name: loopId ? loopName.get(loopId) || null : null,
      needs_action: false,
      outcome: "read",
      created_at: when,
      read_at: null,
      starred_at: null,
      deleted_at: null,
    });
  }

  return drafts;
}
