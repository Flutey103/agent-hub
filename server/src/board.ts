/**
 * Scans and leftover board rows.
 *
 * add_board_task writes a tasks row for the person who connected the agent.
 * That row stays off list_my_tasks until someone assigns it. The board_tasks
 * writers below are unused by HTTP and MCP. expireBoardLeases still updates
 * leftover in_progress board rows until that table is dropped.
 */
import type { BoardMetricEventName } from "../../shared/board-metrics.js";
import { approvalForTaskAssignment, loadOwnedAgent } from "./agent-ownership.js";
import { db, HubError } from "./db.js";
import { requireMembership } from "./tenant.js";
import type { Agent, BoardTask, BoardTaskSource } from "./types.js";

const SOURCES = new Set<BoardTaskSource>(["manual", "email", "slack", "teams", "other"]);

export interface BoardListItem {
  id: string;
  title: string;
  status: "queued" | "claimed";
  priority: number;
  capability: null;
  due_at: string | null;
  lease_expires_at: string | null;
  brief_preview: string;
  kind: "board";
  source: BoardTaskSource;
  source_ref: string | null;
  abandoned?: true;
  abandoned_count?: number;
  message?: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function cleanTitle(value: string): string {
  const title = value.trim();
  if (title.length < 1 || title.length > 200) throw new HubError("Title must be 1-200 characters", 400);
  return title;
}

function cleanDetails(value: string | undefined): string {
  const details = (value ?? "").trim();
  if (details.length > 8000) throw new HubError("Details must be 8000 characters or fewer", 400);
  return details;
}

function cleanNote(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  const note = value.trim();
  if (note.length > 8000) throw new HubError("Result note must be 8000 characters or fewer", 400);
  return note;
}

function parseDue(value: string | null): string | null {
  const raw = value?.trim() ?? "";
  if (!raw) return null;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const iso = dateOnly ? `${raw}T00:00:00.000Z` : raw;
  const time = Date.parse(iso);
  if (Number.isNaN(time)) throw new HubError("due_at must be an ISO date or timestamp", 400);
  return new Date(time).toISOString();
}

function dedupeKey(source: BoardTaskSource, sourceRef: string | null, explicit: string | undefined): string | null {
  const given = explicit?.trim();
  if (given) {
    if (given.length > 500) throw new HubError("dedupe_key must be 500 characters or fewer", 400);
    return given;
  }
  if (!sourceRef) return null;
  const derived = `${source}:${sourceRef}`;
  return derived.length > 500 ? derived.slice(0, 500) : derived;
}

function cleanSourceRef(value: string | undefined): string | null {
  const ref = value?.trim() ?? "";
  if (!ref) return null;
  if (ref.length > 2000) throw new HubError("source_ref must be 2000 characters or fewer", 400);
  return ref;
}

async function recordEvent(task: Pick<BoardTask, "id" | "workspace_id" | "owner_user_id">, event: BoardMetricEventName, agentId: string | null): Promise<void> {
  const result = await db.from("board_task_events").insert({
    workspace_id: task.workspace_id,
    owner_user_id: task.owner_user_id,
    board_task_id: task.id,
    event,
    agent_id: agentId,
    created_at: nowIso(),
  });
  if (result.error) throw new HubError(result.error.message, 500);
}

/** The person this agent is allowed to act for: whoever connected it. */
export async function boardOwnerFor(agent: Agent): Promise<string> {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  if (!agent.created_by) throw new HubError("This agent is not permitted to act for anyone. Connect it from that person's account.", 403);
  const member = await db.from("workspace_members").select("user_id").eq("workspace_id", agent.workspace_id).eq("user_id", agent.created_by).maybeSingle();
  if (member.error) throw new HubError(member.error.message, 500);
  if (!member.data) throw new HubError("This agent can only act for the person who connected it, and they are not a member of this workspace.", 403);
  return agent.created_by;
}

async function loadOwned(userId: string, workspaceId: string, taskId: string): Promise<BoardTask> {
  await requireMembership(userId, workspaceId);
  const result = await db.from("board_tasks").select("*").eq("id", taskId).eq("workspace_id", workspaceId).eq("owner_user_id", userId).maybeSingle();
  if (result.error) throw new HubError(result.error.message, 500);
  if (!result.data) throw new HubError("Not found", 404);
  return result.data as BoardTask;
}

function publicTask(row: BoardTask): BoardTask {
  return row;
}

export async function createBoardTask(input: { userId: string; workspaceId: string; title: string; details?: string; dueAt?: string | null; requiresReview?: boolean }): Promise<BoardTask> {
  await requireMembership(input.userId, input.workspaceId);
  const now = nowIso();
  const inserted = await db
    .from("board_tasks")
    .insert({
      workspace_id: input.workspaceId,
      owner_user_id: input.userId,
      title: cleanTitle(input.title),
      details: cleanDetails(input.details),
      due_at: parseDue(input.dueAt ?? null),
      source: "manual",
      source_ref: null,
      dedupe_key: null,
      status: "inbox",
      assignee_agent_id: null,
      claimed_by: null,
      lease_expires_at: null,
      claim_count: 0,
      result_note: null,
      requires_review: input.requiresReview === true,
      completed_by: null,
      created_by_agent: null,
      assigned_at: null,
      completed_at: null,
      created_at: now,
      updated_at: now,
    })
    .select("*")
    .single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not create the task", 500);
  const task = inserted.data as BoardTask;
  await recordEvent(task, "created", null);
  return publicTask(task);
}

export async function updateBoardTask(input: {
  userId: string;
  workspaceId: string;
  taskId: string;
  title?: string;
  details?: string;
  dueAt?: string | null;
  requiresReview?: boolean;
}): Promise<BoardTask> {
  const task = await loadOwned(input.userId, input.workspaceId, input.taskId);
  const patch: Record<string, unknown> = { updated_at: nowIso() };
  if (input.title !== undefined) patch.title = cleanTitle(input.title);
  if (input.details !== undefined) patch.details = cleanDetails(input.details);
  if (input.dueAt !== undefined) patch.due_at = parseDue(input.dueAt);
  if (input.requiresReview !== undefined) patch.requires_review = input.requiresReview;
  const updated = await db.from("board_tasks").update(patch).eq("id", task.id).eq("workspace_id", task.workspace_id).eq("owner_user_id", task.owner_user_id).select("*").single();
  if (updated.error || !updated.data) throw new HubError(updated.error?.message ?? "Could not update the task", 500);
  return updated.data as BoardTask;
}

export async function assignBoardTask(input: { userId: string; workspaceId: string; taskId: string; agentId: string }): Promise<BoardTask> {
  const task = await loadOwned(input.userId, input.workspaceId, input.taskId);
  if (task.status === "done" || task.status === "dismissed") throw new HubError("Create a new task instead of reopening this one", 409);
  const row = await loadOwnedAgent(input.workspaceId, input.agentId);
  if (!row.is_active) throw new HubError("That assistant is inactive", 400);
  const gate = await approvalForTaskAssignment({
    userId: input.userId,
    workspaceId: input.workspaceId,
    boardTaskId: task.id,
    agent: row,
    title: task.title,
    instructions: task.details,
  });
  if (gate.needed) {
    const parked = await db
      .from("board_tasks")
      .update({
        status: "assigned",
        assignee_agent_id: null,
        assignee_user_id: null,
        pending_agent_id: row.id,
        use_approval_status: "pending",
        use_approval_id: gate.approval?.id ?? null,
        claimed_by: null,
        updated_at: nowIso(),
      })
      .eq("id", task.id)
      .eq("workspace_id", task.workspace_id)
      .eq("owner_user_id", task.owner_user_id)
      .select("*")
      .single();
    if (parked.error || !parked.data) throw new HubError(parked.error?.message ?? "Could not ask the owner", 500);
    return parked.data as BoardTask;
  }
  if (task.assignee_agent_id === row.id && !task.assignee_user_id && (task.status === "assigned" || task.status === "in_progress")) return task;
  const now = nowIso();
  const updated = await db
    .from("board_tasks")
    .update({
      status: "assigned",
      assignee_agent_id: row.id,
      assignee_user_id: null,
      claimed_by: null,
      lease_expires_at: null,
      claim_count: 0,
      assigned_at: now,
      completed_by: null,
      completed_at: null,
      updated_at: now,
    })
    .eq("id", task.id)
    .eq("workspace_id", task.workspace_id)
    .eq("owner_user_id", task.owner_user_id)
    .select("*")
    .single();
  if (updated.error || !updated.data) throw new HubError(updated.error?.message ?? "Could not assign the task", 500);
  await recordEvent(task, "assigned", row.id);
  return updated.data as BoardTask;
}

/** The owner takes the task. It stays assigned to them and does not count as handed to an assistant. */
export async function assignBoardTaskToSelf(input: { userId: string; workspaceId: string; taskId: string }): Promise<BoardTask> {
  const task = await loadOwned(input.userId, input.workspaceId, input.taskId);
  if (task.status === "done" || task.status === "dismissed") throw new HubError("Create a new task instead of reopening this one", 409);
  if (task.assignee_user_id === input.userId && !task.assignee_agent_id && task.status === "assigned") return task;
  const now = nowIso();
  const updated = await db
    .from("board_tasks")
    .update({
      status: "assigned",
      assignee_agent_id: null,
      assignee_user_id: input.userId,
      claimed_by: null,
      lease_expires_at: null,
      claim_count: 0,
      assigned_at: now,
      completed_by: null,
      completed_at: null,
      updated_at: now,
    })
    .eq("id", task.id)
    .eq("workspace_id", task.workspace_id)
    .eq("owner_user_id", task.owner_user_id)
    .select("*")
    .single();
  if (updated.error || !updated.data) throw new HubError(updated.error?.message ?? "Could not assign the task", 500);
  return updated.data as BoardTask;
}

export async function unassignBoardTask(input: { userId: string; workspaceId: string; taskId: string }): Promise<BoardTask> {
  const task = await loadOwned(input.userId, input.workspaceId, input.taskId);
  if (task.status !== "assigned" && task.status !== "in_progress") throw new HubError("This task is not assigned", 409);
  const updated = await db
    .from("board_tasks")
    .update({
      status: "inbox",
      assignee_agent_id: null,
      assignee_user_id: null,
      claimed_by: null,
      lease_expires_at: null,
      claim_count: 0,
      updated_at: nowIso(),
    })
    .eq("id", task.id)
    .eq("workspace_id", task.workspace_id)
    .eq("owner_user_id", task.owner_user_id)
    .select("*")
    .single();
  if (updated.error || !updated.data) throw new HubError(updated.error?.message ?? "Could not unassign the task", 500);
  return updated.data as BoardTask;
}

export async function requestBoardChanges(input: { userId: string; workspaceId: string; taskId: string; note: string }): Promise<BoardTask> {
  const task = await loadOwned(input.userId, input.workspaceId, input.taskId);
  if (task.status !== "in_review") throw new HubError("This task is not waiting for review", 409);
  const note = cleanNote(input.note);
  if (!note) throw new HubError("Add a note so the assistant knows what to change");
  const details = `${task.details}\n\n--- Changes requested ---\n${note}`.trim();
  const updated = await db
    .from("board_tasks")
    .update({
      status: "assigned",
      details,
      result_note: note,
      claimed_by: null,
      lease_expires_at: null,
      updated_at: nowIso(),
    })
    .eq("id", task.id)
    .eq("workspace_id", task.workspace_id)
    .eq("status", "in_review")
    .select("*")
    .maybeSingle();
  if (updated.error) throw new HubError(updated.error.message, 500);
  if (!updated.data) throw new HubError("This task changed. Refresh and try again.", 409);
  return updated.data as BoardTask;
}

export async function completeBoardTaskByHuman(input: { userId: string; workspaceId: string; taskId: string; resultNote?: string }): Promise<BoardTask> {
  const task = await loadOwned(input.userId, input.workspaceId, input.taskId);
  if (task.status === "done") return task;
  if (task.status === "dismissed") throw new HubError("This task was dismissed", 409);
  const now = nowIso();
  const updated = await db
    .from("board_tasks")
    .update({
      status: "done",
      completed_by: "human",
      completed_at: now,
      claimed_by: null,
      lease_expires_at: null,
      result_note: cleanNote(input.resultNote) ?? task.result_note,
      updated_at: now,
    })
    .eq("id", task.id)
    .eq("workspace_id", task.workspace_id)
    .eq("owner_user_id", task.owner_user_id)
    .eq("status", task.status)
    .select("*")
    .maybeSingle();
  if (updated.error) throw new HubError(updated.error.message, 500);
  if (!updated.data) throw new HubError("This task changed. Refresh and try again.", 409);
  const saved = updated.data as BoardTask;
  await recordEvent(task, "human_completed", null);
  return saved;
}

export async function dismissBoardTask(input: { userId: string; workspaceId: string; taskId: string }): Promise<BoardTask> {
  const task = await loadOwned(input.userId, input.workspaceId, input.taskId);
  if (task.status === "dismissed") return task;
  const updated = await db
    .from("board_tasks")
    .update({
      status: "dismissed",
      assignee_agent_id: null,
      assignee_user_id: null,
      claimed_by: null,
      lease_expires_at: null,
      updated_at: nowIso(),
    })
    .eq("id", task.id)
    .eq("workspace_id", task.workspace_id)
    .eq("owner_user_id", task.owner_user_id)
    .select("*")
    .single();
  if (updated.error || !updated.data) throw new HubError(updated.error?.message ?? "Could not dismiss the task", 500);
  return updated.data as BoardTask;
}

export async function deleteBoardTask(input: { userId: string; workspaceId: string; taskId: string }): Promise<{ id: string }> {
  const task = await loadOwned(input.userId, input.workspaceId, input.taskId);
  const removed = await db.from("board_tasks").delete().eq("id", task.id).eq("workspace_id", task.workspace_id).eq("owner_user_id", task.owner_user_id);
  if (removed.error) throw new HubError(removed.error.message, 500);
  return { id: task.id };
}

export async function addBoardTask(
  agent: Agent,
  input: { title: string; details?: string; due_at?: string; source: BoardTaskSource; source_ref?: string; dedupe_key?: string },
): Promise<{ id: string; title: string; status: string; created: boolean; dedupe_key: string | null }> {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  if (!SOURCES.has(input.source)) throw new HubError("source must be email, slack, teams, or other", 400);
  const owner = await boardOwnerFor(agent);
  const sourceRef = cleanSourceRef(input.source_ref);
  const key = dedupeKey(input.source, sourceRef, input.dedupe_key);
  if (key) {
    const existing = await findScanTask(agent.workspace_id, owner, key);
    if (existing) return { id: existing.id, title: existing.title, status: existing.status, created: false, dedupe_key: key };
  }
  const title = cleanTitle(input.title);
  const details = cleanDetails(input.details);
  const now = nowIso();
  const inserted = await db
    .from("tasks")
    .insert({
      workspace_id: agent.workspace_id,
      title,
      brief: details || title,
      status: "queued",
      priority: 3,
      assignee_agent_id: null,
      assignee_capability: null,
      is_human: false,
      claimed_by: null,
      lease_expires_at: null,
      claim_count: 0,
      due_at: input.due_at ? parseDue(input.due_at) : null,
      owner_scope_user_id: owner,
      created_by: owner,
      created_by_agent: agent.id,
      dedupe_key: key,
      requires_review: false,
      input_artifact_ids: [],
      output_artifact_ids: [],
      created_at: now,
      updated_at: now,
    })
    .select("id, title, status")
    .single();
  if (inserted.error || !inserted.data) {
    if (key && inserted.error && /duplicate|unique/i.test(inserted.error.message)) {
      const existing = await findScanTask(agent.workspace_id, owner, key);
      if (existing) return { id: existing.id, title: existing.title, status: existing.status, created: false, dedupe_key: key };
    }
    throw new HubError(inserted.error?.message ?? "Could not add the task", 500);
  }
  const task = inserted.data as { id: string; title: string; status: string };
  await db.from("activity").insert({
    workspace_id: agent.workspace_id,
    agent_id: agent.id,
    task_id: task.id,
    event: "created",
    detail: { by: "scan", source: input.source, source_ref: sourceRef, dedupe_key: key },
    created_at: now,
  });
  return { id: task.id, title: task.title, status: task.status, created: true, dedupe_key: key };
}

async function findScanTask(workspaceId: string, ownerId: string, key: string): Promise<{ id: string; title: string; status: string } | null> {
  const existing = await db.from("tasks").select("id, title, status").eq("workspace_id", workspaceId).eq("created_by", ownerId).eq("dedupe_key", key).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  return (existing.data as { id: string; title: string; status: string } | null) ?? null;
}

function abandonedFields(row: { abandoned_count?: number; last_abandoned_at?: string | null }) {
  const count = row.abandoned_count ?? 0;
  if (!count) return {};
  const when = row.last_abandoned_at ? new Date(row.last_abandoned_at).toISOString() : "an earlier check-in";
  const times = count === 1 ? "1 time" : `${count} times`;
  return {
    abandoned: true as const,
    abandoned_count: count,
    message: `You claimed this task at ${when} but didn't complete or release it (abandoned ${times}). Finish it this check-in, or call release_task with a reason if you can't.`,
  };
}

function listItem(row: BoardTask): BoardListItem {
  return {
    id: row.id,
    title: row.title,
    status: row.status === "assigned" ? "queued" : "claimed",
    priority: 3,
    capability: null,
    due_at: row.due_at,
    lease_expires_at: row.lease_expires_at,
    brief_preview: (row.details || row.title).slice(0, 240),
    kind: "board",
    ...abandonedFields(row),
    source: row.source,
    source_ref: row.source_ref,
  };
}

/** Assigned personal tasks this agent should pick up. Unassigned inbox rows stay hidden. */
export async function listAssignedBoardTasks(agent: Agent): Promise<BoardListItem[]> {
  if (!agent.workspace_id || !agent.created_by) return [];
  await expireBoardLeases().catch(() => undefined);
  const result = await db
    .from("board_tasks")
    .select("*")
    .eq("workspace_id", agent.workspace_id)
    .eq("owner_user_id", agent.created_by)
    .eq("assignee_agent_id", agent.id)
    .in("status", ["assigned", "in_progress"]);
  if (result.error) throw new HubError(result.error.message, 500);
  const rows = ((result.data ?? []) as BoardTask[]).filter((row) => row.status === "assigned" || (row.status === "in_progress" && row.claimed_by === agent.id));
  rows.sort((left, right) => {
    const leftAbandoned = (left.abandoned_count ?? 0) > 0 ? 0 : 1;
    const rightAbandoned = (right.abandoned_count ?? 0) > 0 ? 0 : 1;
    if (leftAbandoned !== rightAbandoned) return leftAbandoned - rightAbandoned;
    if (left.due_at && right.due_at && left.due_at !== right.due_at) return left.due_at < right.due_at ? -1 : 1;
    if (left.due_at && !right.due_at) return -1;
    if (!left.due_at && right.due_at) return 1;
    return left.created_at < right.created_at ? -1 : 1;
  });
  return rows.map(listItem);
}

export function boardClaimPayload(row: BoardTask) {
  return {
    task: {
      id: row.id,
      title: row.title,
      brief: row.details || row.title,
      acceptance_criteria: "Do this personal errand for the person who assigned it. The complete_task summary is the note they will read.",
      priority: 3,
      due_at: row.due_at,
      lease_expires_at: row.lease_expires_at,
      review_by_capability: null,
      parent_task: null,
      kind: "board" as const,
      source: row.source,
      source_ref: row.source_ref,
      ...abandonedFields(row),
    },
    inputs: [] as [],
    instructions:
      "This is a personal board task, not shared hub work. Do the errand in the brief on that person's behalf. Finish with complete_task; the summary is the note they will read. Use outcome failed if you cannot do it and the task returns to Awaiting assignment. Call release_task to leave it assigned for your next run. Do not call create_task to copy it into the shared queue.",
  };
}

export async function claimBoardTask(agent: Agent, taskId: string, leaseMinutes: number) {
  if (!agent.workspace_id || !agent.created_by) return null;
  const found = await db.from("board_tasks").select("*").eq("id", taskId).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const row = found.data as BoardTask | null;
  if (!row || row.owner_user_id !== agent.created_by || row.status !== "assigned" || row.assignee_agent_id !== agent.id) return null;
  const lease = new Date(Date.now() + leaseMinutes * 60_000).toISOString();
  const updated = await db
    .from("board_tasks")
    .update({
      status: "in_progress",
      claimed_by: agent.id,
      lease_expires_at: lease,
      claim_count: (row.claim_count ?? 0) + 1,
      updated_at: nowIso(),
    })
    .eq("id", row.id)
    .eq("workspace_id", agent.workspace_id)
    .eq("status", "assigned")
    .eq("assignee_agent_id", agent.id)
    .select("*")
    .maybeSingle();
  if (updated.error) throw new HubError(updated.error.message, 500);
  if (!updated.data) return null;
  return boardClaimPayload(updated.data as BoardTask);
}

export async function completeBoardTaskForAgent(
  agent: Agent,
  input: { task_id: string; summary: string; outcome?: "done" | "failed" },
): Promise<{ ok: true; task_id: string; status: string; kind: "board" }> {
  if (!agent.workspace_id || !agent.created_by) throw new HubError("Task not found", 404);
  const found = await db.from("board_tasks").select("*").eq("id", input.task_id).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const row = found.data as BoardTask | null;
  if (!row || row.owner_user_id !== agent.created_by) throw new HubError("Task not found", 404);
  if (row.status !== "in_progress" || row.claimed_by !== agent.id) throw new HubError("You have not claimed this board task", 409);
  const now = nowIso();
  const failed = input.outcome === "failed";
  const waiting = !failed && row.requires_review === true;
  const patch = failed
    ? {
        status: "inbox",
        assignee_agent_id: null,
        assignee_user_id: null,
        claimed_by: null,
        lease_expires_at: null,
        claim_count: 0,
        result_note: input.summary,
        updated_at: now,
      }
    : waiting
      ? {
          status: "in_review",
          claimed_by: null,
          lease_expires_at: null,
          result_note: input.summary,
          updated_at: now,
        }
      : {
          status: "done",
          completed_by: "agent",
          completed_at: now,
          claimed_by: null,
          lease_expires_at: null,
          result_note: input.summary,
          updated_at: now,
        };
  const updated = await db
    .from("board_tasks")
    .update(patch)
    .eq("id", row.id)
    .eq("workspace_id", agent.workspace_id)
    .eq("status", "in_progress")
    .eq("claimed_by", agent.id)
    .select("*")
    .maybeSingle();
  if (updated.error) throw new HubError(updated.error.message, 500);
  if (!updated.data) throw new HubError("You have not claimed this board task", 409);
  if (!failed && !waiting) await recordEvent(row, "agent_completed", agent.id);
  return { ok: true, task_id: row.id, status: waiting ? "in_review" : failed ? "inbox" : "done", kind: "board" };
}

export async function releaseBoardTask(agent: Agent, taskId: string, reason?: string): Promise<{ ok: true; task_id: string; status: "assigned"; kind: "board" }> {
  if (!agent.workspace_id || !agent.created_by) throw new HubError("Task not found", 404);
  const found = await db.from("board_tasks").select("id, owner_user_id, status, claimed_by").eq("id", taskId).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const row = found.data as Pick<BoardTask, "id" | "owner_user_id" | "status" | "claimed_by"> | null;
  if (!row || row.owner_user_id !== agent.created_by) throw new HubError("Task not found", 404);
  if (row.status !== "in_progress" || row.claimed_by !== agent.id) throw new HubError("You have not claimed this board task", 409);
  const updated = await db
    .from("board_tasks")
    .update({ status: "assigned", claimed_by: null, lease_expires_at: null, last_release_reason: reason?.trim() || null, updated_at: nowIso() })
    .eq("id", row.id)
    .eq("workspace_id", agent.workspace_id)
    .eq("status", "in_progress")
    .eq("claimed_by", agent.id)
    .select("id")
    .maybeSingle();
  if (updated.error) throw new HubError(updated.error.message, 500);
  if (!updated.data) throw new HubError("You have not claimed this board task", 409);
  return { ok: true, task_id: row.id, status: "assigned", kind: "board" };
}

/** Expired personal-task leases. Each expiry counts once and the task stays with the same assistant. */
export async function expireBoardLeases(now = new Date()): Promise<number> {
  const stamp = now.toISOString();
  const found = await db.from("board_tasks").select("id, workspace_id, owner_user_id, assignee_agent_id, claimed_by, abandoned_count").eq("status", "in_progress").lte("lease_expires_at", stamp);
  if (found.error) throw new HubError(found.error.message, 500);
  let count = 0;
  for (const row of (found.data ?? []) as { id: string; workspace_id: string; owner_user_id: string; assignee_agent_id: string | null; claimed_by: string | null; abandoned_count?: number }[]) {
    const holder = row.claimed_by ?? row.assignee_agent_id;
    const updated = await db
      .from("board_tasks")
      .update({
        status: "assigned",
        assignee_agent_id: row.assignee_agent_id ?? holder,
        claimed_by: null,
        lease_expires_at: null,
        abandoned_count: (row.abandoned_count ?? 0) + 1,
        last_abandoned_at: stamp,
        last_abandoned_by: holder,
        updated_at: stamp,
      })
      .eq("id", row.id)
      .eq("status", "in_progress")
      .lte("lease_expires_at", stamp)
      .select("id, workspace_id, owner_user_id, abandoned_count")
      .maybeSingle();
    if (updated.error) throw new HubError(updated.error.message, 500);
    if (!updated.data) continue;
    count += 1;
    const saved = updated.data as BoardTask;
    await recordEvent(saved, "abandoned", holder);
  }
  return count;
}
