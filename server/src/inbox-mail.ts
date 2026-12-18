import { agentOwnerId, knowledgeNeedsAction, ownsAgent, seesKnowledge, seesLoopApproval, seesTask, type InboxAudience } from "../../shared/inbox-audience.js";
import { applyMailQuery, inboxActionCount, trashExpired, type InboxType, type MailItem, type MailQuery } from "../../shared/inbox-mail.js";
import { inboxSnippet } from "../../shared/inbox.js";
import { inboxMessageBody, inboxOutputHref, stripInboxMarkdown } from "../../shared/inbox-summary.js";
import { db, HubError } from "./db.js";
import { isSilentProgress } from "../../shared/loop-result.js";
import { REWORK_MARKER, STALE_MARKER, isParkedTask } from "../../shared/rework.js";
import { loadApprovalAccess } from "./step-reviewers.js";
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

/** Unread inbox rows for the nav badge. Syncs first so a new message counts before the inbox page is opened. */
export async function inboxUnreadCount(userId: string, workspaceId: string): Promise<number> {
  await syncInbox(userId, workspaceId);
  const listed = await db.from("inbox_reads").select("read_at, deleted_at").eq("user_id", userId).eq("workspace_id", workspaceId);
  if (listed.error) throw new HubError(listed.error.message, 500);
  return ((listed.data ?? []) as { read_at?: string | null; deleted_at?: string | null }[]).filter((row) => !row.deleted_at && !row.read_at).length;
}

async function loadOwn(userId: string, workspaceId: string, itemKey: string): Promise<Stored> {
  await requireMembership(userId, workspaceId);
  const key = itemKey.trim();
  if (!KEY.test(key)) throw new HubError("That inbox item is not valid", 400);
  const found = await db.from("inbox_reads").select("*").eq("user_id", userId).eq("workspace_id", workspaceId).eq("item_key", key).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  if (!found.data) throw new HubError("Not found", 404);
  return found.data as Stored;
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

/** A loop approval already stands for this task, whatever the response type. Do not also mail the task. */
export function taskCoveredByApproval(task: { id?: unknown }, approvals: { previous_task_id?: unknown }[]): boolean {
  if (!task.id) return false;
  return approvals.some((approval) => approval.previous_task_id === task.id);
}

/** @deprecated Use taskCoveredByApproval. Image selects are not a special case. */
export function imageSelectCoveredByApproval(task: { id?: unknown; expected_output?: unknown }, approvals: { previous_task_id?: unknown }[]): boolean {
  return taskCoveredByApproval(task, approvals);
}

async function collectInbox(userId: string, workspaceId: string, role: string): Promise<Draft[]> {
  const agents = await db.from("agents").select("id, name, owner_user_id, created_by").eq("workspace_id", workspaceId);
  if (agents.error) throw new HubError(agents.error.message, 500);
  const agentRows = (agents.data ?? []) as { id: string; name?: string; owner_user_id?: string | null; created_by?: string | null }[];
  const agentName = new Map(agentRows.map((agent) => [agent.id, agent.name || "Assistant"]));
  const steps = await db.from("loop_steps").select("loop_id, agent_id, position, completion_mode").eq("workspace_id", workspaceId);
  if (steps.error) throw new HubError(steps.error.message, 500);
  const owners = new Map(agentRows.map((agent) => [agent.id, agentOwnerId(agent)]));
  const loopOwners = new Map<string, Set<string>>();
  const stepMode = new Map<string, string | null>();
  for (const step of (steps.data ?? []) as { loop_id?: string; agent_id?: string | null; position?: number | null; completion_mode?: string | null }[]) {
    if (step.loop_id != null && step.position != null) stepMode.set(`${step.loop_id}:${step.position}`, step.completion_mode ?? null);
    if (!step.loop_id) continue;
    const set = loopOwners.get(step.loop_id) ?? new Set<string>();
    const owner = step.agent_id ? owners.get(step.agent_id) : null;
    if (owner) set.add(owner);
    loopOwners.set(step.loop_id, set);
  }
  const audience: InboxAudience = { userId, role, owners, loopOwners };
  const loops = await db.from("loops").select("id, name").eq("workspace_id", workspaceId);
  if (loops.error) throw new HubError(loops.error.message, 500);
  const loopName = new Map(((loops.data ?? []) as { id: string; name?: string }[]).map((loop) => [loop.id, loop.name || "Loop"]));
  const runs = await db.from("loop_runs").select("id, loop_id").eq("workspace_id", workspaceId);
  if (runs.error) throw new HubError(runs.error.message, 500);
  const runLoop = new Map(((runs.data ?? []) as { id: string; loop_id?: string }[]).map((run) => [run.id, run.loop_id || null]));
  const taskColumns = "id, title, brief, result_summary, status, system_kind, review_mode, assignee_agent_id, completed_by_agent_id, loop_run_id, stage_index, updated_at, created_at, requires_review, archived_at, abandoned_count, expected_output, created_by, owner_scope_user_id, last_release_reason, scheduled_for";
  const withSummary = await db.from("tasks").select(`${taskColumns}, inbox_summary`).eq("workspace_id", workspaceId);
  const tasks = withSummary.error && /inbox_summary|does not exist|schema cache/i.test(withSummary.error.message)
    ? await db.from("tasks").select(taskColumns).eq("workspace_id", workspaceId)
    : withSummary;
  if (tasks.error) throw new HubError(tasks.error.message, 500);
  const taskRows = ((tasks.data ?? []) as Record<string, unknown>[]).filter((task) => !task.archived_at);
  const approvals = await db.from("loop_approvals").select("id, loop_id, status, summary, created_at, resolved_at, agent_id, previous_task_id").eq("workspace_id", workspaceId);
  if (approvals.error) throw new HubError(approvals.error.message, 500);
  const useApprovals = await db.from("agent_use_approvals").select("id, agent_id, owner_user_id, requester_user_id, status, title, created_at, kind, loop_id, decline_reason").eq("workspace_id", workspaceId);
  if (useApprovals.error) throw new HubError(useApprovals.error.message, 500);
  const withFolders = await db.from("knowledge_documents").select("id, title, created_by_user, folder_id").eq("workspace_id", workspaceId);
  const documents = withFolders.error ? await db.from("knowledge_documents").select("id, title, created_by_user").eq("workspace_id", workspaceId) : withFolders;
  if (documents.error) throw new HubError(documents.error.message, 500);
  const folders = withFolders.error ? { data: [], error: null } : await db.from("knowledge_folders").select("id, kind, owner_user_id").eq("workspace_id", workspaceId);
  if (folders.error && !/does not exist|schema cache/i.test(folders.error.message)) throw new HubError(folders.error.message, 500);
  const personalOwner = new Map(((folders.data ?? []) as { id: string; kind?: string; owner_user_id?: string | null }[]).filter((folder) => folder.kind === "personal").map((folder) => [folder.id, folder.owner_user_id ?? null]));
  const hiddenKnowledge = new Set(((documents.data ?? []) as { id: string; folder_id?: string | null }[]).filter((document) => document.folder_id && personalOwner.has(String(document.folder_id)) && personalOwner.get(String(document.folder_id)) !== userId).map((document) => document.id));
  const documentTitle = new Map(((documents.data ?? []) as { id: string; title?: string }[]).map((document) => [document.id, document.title || "Knowledge"]));
  const documentAuthor = new Map(((documents.data ?? []) as { id: string; created_by_user?: string | null }[]).map((document) => [document.id, document.created_by_user ?? null]));
  const knowledge = await db.from("knowledge_versions").select("id, document_id, summary, status, created_at, created_by_agent, created_by_user").eq("workspace_id", workspaceId);
  if (knowledge.error) throw new HubError(knowledge.error.message, 500);
  const notices = await db.from("agent_service_notices").select("id, agent_id, headline, body, created_at").eq("workspace_id", workspaceId);
  if (notices.error) throw new HubError(notices.error.message, 500);
  const requests = await db.from("agent_task_requests").select("id, title, brief, status, target_agent_id, requester_user_id, target_owner_id, note, created_at, result_seen_at").eq("workspace_id", workspaceId);
  if (requests.error) throw new HubError(requests.error.message, 500);

  const drafts: Draft[] = [];
  const push = (draft: Draft) => {
    drafts.push({ ...draft, snippet: inboxSnippet(stripInboxMarkdown(draft.snippet || draft.body || draft.subject)) });
  };
  const sender = (agentId: unknown) => agentName.get(String(agentId || "")) || "Assistant";

  const stageKey = (row: Record<string, unknown>) => {
    if (row.loop_run_id == null || row.stage_index == null || row.stage_index === "") return null;
    return `${row.loop_run_id}:${row.stage_index}`;
  };
  const stepStages = new Set(taskRows.filter((task) => task.system_kind !== "loop_delivery" && stageKey(task) && (task.status === "done" || task.status === "awaiting_human" || (task.status === "in_review" && task.requires_review))).map((task) => stageKey(task) as string));
  const copyFor = (task: Record<string, unknown>) => {
    const loopId = runLoop.get(String(task.loop_run_id || "")) || null;
    const source = String(task.inbox_summary || task.result_summary || task.brief || "").trim();
    const href = source ? inboxOutputHref({ taskId: String(task.id || "") }) : null;
    return { loopId, body: inboxMessageBody(source, href, { link: Boolean(href) }) };
  };

  const access = await loadApprovalAccess(workspaceId);
  const approvalRows = (approvals.data ?? []) as { previous_task_id?: string | null }[];
  for (const task of taskRows.slice(0, 1000)) {
    const loopIdForTask = runLoop.get(String(task.loop_run_id || "")) || null;
    if (isParkedTask({ status: String(task.status || ""), scheduled_for: task.scheduled_for ? String(task.scheduled_for) : null, last_release_reason: task.last_release_reason ? String(task.last_release_reason) : null })) continue;
    const reopened = task.last_release_reason === REWORK_MARKER && (task.status === "queued" || task.status === "claimed");
    const mine = seesTask(audience, {
      assignee_agent_id: task.assignee_agent_id ? String(task.assignee_agent_id) : null,
      completed_by_agent_id: task.completed_by_agent_id ? String(task.completed_by_agent_id) : null,
      created_by: task.created_by ? String(task.created_by) : null,
      owner_scope_user_id: task.owner_scope_user_id ? String(task.owner_scope_user_id) : null,
      loop_id: loopIdForTask,
    });
    const reviewer = Boolean(reopened && loopIdForTask && task.stage_index != null && access.seesRework(userId, loopIdForTask, Number(task.stage_index)));
    const delivery = task.system_kind === "loop_delivery";
    const waiting = task.status === "awaiting_human" || (task.status === "in_review" && task.requires_review);
    const stalled = Number(task.abandoned_count || 0) >= 3 && !["done", "cancelled", "failed"].includes(String(task.status));
    const loopId = runLoop.get(String(task.loop_run_id || "")) || null;
    const agentId = String(task.completed_by_agent_id || task.assignee_agent_id || "") || null;
    const when = String(task.updated_at || task.created_at || new Date().toISOString());
    const stage = stageKey(task);
    if (reopened && !delivery) {
      if (stalled && (mine || reviewer)) {
        push({
          item_key: `stalled:${task.id}`,
          item_type: "message",
          subject: text(task.title, 200) || "Needs a look",
          snippet: `Claimed and not finished ${task.abandoned_count} times.`,
          body: text(task.brief, 8000),
          sender_name: sender(agentId),
          agent_id: agentId,
          loop_id: loopId,
          loop_name: loopId ? loopName.get(loopId) || null : null,
          needs_action: false,
          outcome: null,
          created_at: when,
          read_at: null,
          starred_at: null,
          deleted_at: null,
        });
      }
      continue;
    }
    if (!mine) continue;
    if (!delivery && !waiting && task.status !== "done" && !stalled) continue;
    if (delivery) {
      if (stage && stepStages.has(stage)) continue;
      const readOnly = task.review_mode === "read";
      const copy = copyFor(task);
      push({
        item_key: `delivery:${task.id}`,
        item_type: "loop_result",
        subject: text(task.title, 200) || "Loop result",
        snippet: stripInboxMarkdown(copy.body),
        body: copy.body,
        sender_name: sender(agentId),
        agent_id: agentId,
        loop_id: loopId,
        loop_name: loopId ? loopName.get(loopId) || null : null,
        needs_action: readOnly ? false : task.status === "awaiting_human",
        outcome: task.status === "awaiting_human" ? null : text(task.status, 40),
        created_at: when,
        read_at: null,
        starred_at: null,
        deleted_at: null,
      });
      continue;
    }
    const coveredByApproval = taskCoveredByApproval(task, approvalRows);
    if ((waiting || task.status === "done") && !coveredByApproval) {
      const stageMode = loopId && task.stage_index != null ? stepMode.get(`${loopId}:${Number(task.stage_index)}`) : null;
      if (task.status === "done" && !waiting && isSilentProgress(stageMode)) continue;
      const copy = copyFor(task);
      const stale = task.last_release_reason === STALE_MARKER;
      push({
        item_key: `task:${task.id}`,
        item_type: "task",
        subject: text(task.title, 200) || "Task",
        snippet: stripInboxMarkdown(copy.body),
        body: copy.body,
        sender_name: sender(agentId),
        agent_id: agentId,
        loop_id: loopId,
        loop_name: loopId ? loopName.get(loopId) || null : null,
        needs_action: Boolean(waiting),
        outcome: stale ? "needs re-review" : waiting ? null : "done",
        created_at: when,
        read_at: null,
        starred_at: null,
        deleted_at: null,
      });
    }
    if (stalled) {
      push({
        item_key: `stalled:${task.id}`,
        item_type: "message",
        subject: text(task.title, 200) || "Needs a look",
        snippet: `Claimed and not finished ${task.abandoned_count} times.`,
        body: text(task.brief, 8000),
        sender_name: sender(agentId),
        agent_id: agentId,
        loop_id: loopId,
        loop_name: loopId ? loopName.get(loopId) || null : null,
        needs_action: false,
        outcome: null,
        created_at: when,
        read_at: null,
        starred_at: null,
        deleted_at: null,
      });
    }
  }

  for (const approval of ((approvals.data ?? []) as Record<string, unknown>[]).slice(0, 1000)) {
    const gate = access.gate(userId, {
      id: String(approval.id || ""),
      loop_id: approval.loop_id ? String(approval.loop_id) : null,
      step_position: approval.step_position == null ? null : Number(approval.step_position),
      status: approval.status ? String(approval.status) : null,
    });
    const owns = seesLoopApproval(audience, { agent_id: approval.agent_id ? String(approval.agent_id) : null, loop_id: approval.loop_id ? String(approval.loop_id) : null });
    if (gate.restricted ? !gate.visible : !owns) continue;
    const open = approval.status === "open";
    const sourceTask = taskRows.find((task) => task.id === approval.previous_task_id);
    const contacts = sourceTask?.expected_output === "contacts";
    const emails = sourceTask?.expected_output === "emails";
    const short = String(sourceTask?.inbox_summary || "").trim();
    const summaryText = short || String(approval.summary || "");
    const loopId = String(approval.loop_id || "") || null;
    push({
      item_key: `approval:${approval.id}`,
      item_type: emails ? "emails" : contacts ? "contacts" : "approval",
      subject: loopId ? loopName.get(loopId) || "Loop approval" : "Loop approval",
      snippet: text([summaryText, gate.label].filter(Boolean).join(" · "), 240),
      body: text([summaryText, gate.label].filter(Boolean).join("\n"), 8000),
      sender_name: sender(approval.agent_id),
      agent_id: String(approval.agent_id || "") || null,
      loop_id: loopId,
      loop_name: loopId ? loopName.get(loopId) || null : null,
      needs_action: gate.needsAction,
      outcome: open ? null : text(approval.status, 40),
      created_at: String(approval.created_at || approval.resolved_at || new Date().toISOString()),
      read_at: null,
      starred_at: null,
      deleted_at: null,
    });
  }

  for (const approval of ((useApprovals.data ?? []) as Record<string, unknown>[]).slice(0, 1000)) {
    if (approval.owner_user_id !== userId && approval.requester_user_id !== userId) continue;
    const pending = approval.status === "pending";
    push({
      item_key: `use:${approval.id}`,
      item_type: "approval",
      subject: text(approval.title, 200) || "Assistant approval",
      snippet: text(approval.decline_reason || approval.title, 240),
      body: text(approval.title, 8000),
      sender_name: sender(approval.agent_id),
      agent_id: String(approval.agent_id || "") || null,
      loop_id: String(approval.loop_id || "") || null,
      loop_name: approval.loop_id ? loopName.get(String(approval.loop_id)) || null : null,
      needs_action: pending && approval.owner_user_id === userId,
      outcome: pending ? null : text(approval.status, 40),
      created_at: String(approval.created_at || new Date().toISOString()),
      read_at: null,
      starred_at: null,
      deleted_at: null,
    });
  }

  for (const version of ((knowledge.data ?? []) as Record<string, unknown>[]).filter((row) => row.status === "pending" || row.status === "current" || row.status === "rejected").slice(0, 1000)) {
    if (hiddenKnowledge.has(String(version.document_id || ""))) continue;
    const author = (version.created_by_user as string | null) || documentAuthor.get(String(version.document_id || "")) || null;
    if (!seesKnowledge(audience, { status: String(version.status || ""), created_by_user: author })) continue;
    push({
      item_key: `knowledge:${version.id}`,
      item_type: "knowledge",
      subject: text(documentTitle.get(String(version.document_id || "")) || version.summary, 200) || "Knowledge",
      snippet: text(version.summary, 240),
      body: text(version.summary, 8000),
      sender_name: sender(version.created_by_agent),
      agent_id: String(version.created_by_agent || "") || null,
      loop_id: null,
      loop_name: null,
      needs_action: knowledgeNeedsAction(audience, String(version.status || "")),
      outcome: version.status === "pending" ? null : text(version.status, 40),
      created_at: String(version.created_at || new Date().toISOString()),
      read_at: null,
      starred_at: null,
      deleted_at: null,
    });
  }

  for (const notice of ((notices.data ?? []) as Record<string, unknown>[]).slice(0, 1000)) {
    if (!ownsAgent(audience, notice.agent_id ? String(notice.agent_id) : null)) continue;
    push({
      item_key: `checkin:${notice.id}`,
      item_type: "message",
      subject: text(notice.headline, 200) || "Check-in",
      snippet: text(notice.body, 240),
      body: text(notice.body, 8000),
      sender_name: sender(notice.agent_id),
      agent_id: String(notice.agent_id || "") || null,
      loop_id: null,
      loop_name: null,
      needs_action: false,
      outcome: null,
      created_at: String(notice.created_at || new Date().toISOString()),
      read_at: null,
      starred_at: null,
      deleted_at: null,
    });
  }

  for (const request of ((requests.data ?? []) as Record<string, unknown>[]).slice(0, 1000)) {
    const mine = request.target_owner_id === userId;
    const asked = request.requester_user_id === userId;
    if (!mine && !asked) continue;
    const pending = request.status === "pending";
    push({
      item_key: mine && pending ? `request:${request.id}` : `result:${request.id}`,
      item_type: "task",
      subject: text(request.title, 200) || "Task request",
      snippet: text(request.brief || request.note, 240),
      body: text(request.brief || request.note, 8000),
      sender_name: sender(request.target_agent_id),
      agent_id: String(request.target_agent_id || "") || null,
      loop_id: null,
      loop_name: null,
      needs_action: Boolean(mine && pending),
      outcome: pending ? null : text(request.status, 40),
      created_at: String(request.created_at || new Date().toISOString()),
      read_at: null,
      starred_at: null,
      deleted_at: null,
    });
  }

  return drafts;
}
