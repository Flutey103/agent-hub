import { isResponseType } from "../../shared/response-types.js";
import { taskReturnKind } from "../../shared/task-return.js";
import { db, HubError } from "./db.js";
import { approvedKnowledge } from "./knowledge.js";
import { approvalForTaskAssignment, assertAgentOwner, loadOwnedAgent } from "./agent-ownership.js";
import { requireMembership, requireWorkspaceAdmin } from "./tenant.js";
import { assertCanMutateTask } from "./task-audience.js";
import { emitWorkReady } from "./work-ready.js";
import type { Agent, Task } from "./types.js";

const PENDING_CAP = 5;
const REQUEST_DAYS = 7;

export interface TaskRequestRow {
  id: string;
  workspace_id: string;
  requester_user_id: string;
  requester_agent_id: string | null;
  target_agent_id: string;
  target_owner_id: string;
  title: string;
  brief: string;
  acceptance_criteria: string | null;
  expected_output?: string | null;
  source_loop_run_id?: string | null;
  due_at: string | null;
  status: "pending" | "approved" | "declined" | "expired" | "withdrawn";
  note: string | null;
  task_id: string | null;
  review_round: number;
  expires_at: string;
  requester_seen_at: string | null;
  owner_seen_at: string | null;
  result_seen_at: string | null;
  created_at: string;
}

interface TargetAgent {
  id: string;
  name: string;
  slug: string;
  created_by: string | null;
  owner_user_id?: string | null;
  is_active: boolean;
  identity_id?: string | null;
  capabilities?: string[];
}

function clean(value: string, label: string, max: number): string {
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > max) throw new HubError(`${label} must be 1-${max} characters`);
  return trimmed;
}

async function loadTarget(workspaceId: string, agentId: string): Promise<TargetAgent> {
  const found = await db
    .from("agents")
    .select("id, name, slug, created_by, owner_user_id, is_active, identity_id, capabilities")
    .eq("id", agentId)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const agent = found.data as TargetAgent | null;
  if (!agent || !agent.is_active) throw new HubError("That assistant is not available", 404);
  if (agent.identity_id) {
    const access = await db
      .from("agent_workspace_access")
      .select("status")
      .eq("identity_id", agent.identity_id)
      .eq("workspace_id", workspaceId)
      .eq("status", "approved")
      .maybeSingle();
    if (access.error) throw new HubError(access.error.message, 500);
    if (!access.data) throw new HubError("That assistant is not approved in this workspace", 403);
  }
  return agent;
}

async function assertUnderCap(workspaceId: string, requesterUserId: string, requesterAgentId: string | null): Promise<void> {
  let query = db.from("agent_task_requests").select("id").eq("workspace_id", workspaceId).eq("status", "pending");
  query = requesterAgentId
    ? query.eq("requester_agent_id", requesterAgentId)
    : query.eq("requester_user_id", requesterUserId).eq("requester_agent_id", null);
  const pending = await query;
  if (pending.error) throw new HubError(pending.error.message, 500);
  if (((pending.data ?? []) as unknown[]).length >= PENDING_CAP) {
    throw new HubError("There are already 5 requests waiting. Withdraw one before sending another.", 429);
  }
}

/** Ask another member's assistant to do the work. No task row exists until they approve. */
export async function requestAssistantWork(input: {
  workspaceId: string;
  requesterUserId: string;
  requesterAgentId: string | null;
  targetAgentId: string;
  title: string;
  brief: string;
  acceptanceCriteria?: string | null;
  dueAt?: string | null;
  expectedOutput?: string | null;
  sourceLoopRunId?: string | null;
}): Promise<{ id: string; status: "pending"; pending_approval: true }> {
  const target = await loadTarget(input.workspaceId, input.targetAgentId);
  const targetOwner = target.owner_user_id || target.created_by;
  if (!targetOwner) throw new HubError("That assistant has no owner to approve the request", 409);
  if (targetOwner === input.requesterUserId) throw new HubError("Assign your own assistant directly", 409);
  await assertUnderCap(input.workspaceId, input.requesterUserId, input.requesterAgentId);
  const expires = new Date(Date.now() + REQUEST_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const inserted = await db
    .from("agent_task_requests")
    .insert({
      workspace_id: input.workspaceId,
      requester_user_id: input.requesterUserId,
      requester_agent_id: input.requesterAgentId,
      target_agent_id: target.id,
      target_owner_id: targetOwner,
      title: clean(input.title, "Title", 200),
      brief: clean(input.brief, "Brief", 8000),
      acceptance_criteria: input.acceptanceCriteria?.trim() || null,
      expected_output: taskReturnKind(input.expectedOutput),
      source_loop_run_id: input.sourceLoopRunId ?? null,
      due_at: input.dueAt ?? null,
      status: "pending",
      expires_at: expires,
      review_round: 0,
    })
    .select("id")
    .single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not send the request", 500);
  return { id: (inserted.data as { id: string }).id, status: "pending", pending_approval: true };
}

export async function approveTaskRequest(input: { userId: string; workspaceId: string; requestId: string; note?: string | null }): Promise<{ request_id: string; task_id: string }> {
  await requireMembership(input.userId, input.workspaceId);
  const request = await loadRequest(input.workspaceId, input.requestId);
  if (request.target_owner_id !== input.userId) throw new HubError("Only the assistant's owner can approve this", 403);
  if (request.status !== "pending") throw new HubError("This request is no longer waiting", 409);
  if (new Date(request.expires_at).getTime() < Date.now()) {
    await db.from("agent_task_requests").update({ status: "expired", updated_at: new Date().toISOString() }).eq("id", request.id);
    throw new HubError("This request has expired", 409);
  }
  const now = new Date().toISOString();
  const task = await db
    .from("tasks")
    .insert({
      workspace_id: input.workspaceId,
      title: request.title,
      brief: request.brief,
      acceptance_criteria: request.acceptance_criteria,
      expected_output: taskReturnKind(request.expected_output),
      source_loop_run_id: request.source_loop_run_id ?? null,
      priority: 3,
      assignee_agent_id: request.target_agent_id,
      status: "queued",
      due_at: request.due_at,
      is_human: false,
      request_id: request.id,
      requested_by_user_id: request.requester_user_id,
      requested_by_agent_id: request.requester_agent_id,
      review_round: 0,
      created_by: request.requester_user_id,
      created_by_agent: request.requester_agent_id,
    })
    .select("id")
    .single();
  if (task.error || !task.data) throw new HubError(task.error?.message ?? "Could not create the task", 500);
  const taskId = (task.data as { id: string }).id;
  const saved = await db
    .from("agent_task_requests")
    .update({ status: "approved", task_id: taskId, note: input.note?.trim() || null, owner_seen_at: now, updated_at: now })
    .eq("id", request.id)
    .eq("workspace_id", input.workspaceId);
  if (saved.error) throw new HubError(saved.error.message, 500);
  await db.from("activity").insert({
    workspace_id: input.workspaceId,
    task_id: taskId,
    event: "created",
    detail: { by: "request", request_id: request.id },
  });
  emitWorkReady({ workspaceId: input.workspaceId, agentId: request.target_agent_id, reason: "assigned", taskId });
  return { request_id: request.id, task_id: taskId };
}

export async function declineTaskRequest(input: { userId: string; workspaceId: string; requestId: string; note?: string | null }): Promise<{ id: string; status: "declined" }> {
  await requireMembership(input.userId, input.workspaceId);
  const request = await loadRequest(input.workspaceId, input.requestId);
  if (request.target_owner_id !== input.userId) throw new HubError("Only the assistant's owner can decline this", 403);
  if (request.status !== "pending") throw new HubError("This request is no longer waiting", 409);
  const now = new Date().toISOString();
  const saved = await db
    .from("agent_task_requests")
    .update({ status: "declined", note: input.note?.trim() || null, requester_seen_at: null, owner_seen_at: now, updated_at: now })
    .eq("id", request.id);
  if (saved.error) throw new HubError(saved.error.message, 500);
  return { id: request.id, status: "declined" };
}

export async function withdrawTaskRequest(input: {
  userId: string;
  workspaceId: string;
  requestId: string;
  agentId?: string | null;
}): Promise<{ id: string; status: "withdrawn" }> {
  const request = await loadRequest(input.workspaceId, input.requestId);
  const byAgent = input.agentId && request.requester_agent_id === input.agentId;
  const byUser = request.requester_user_id === input.userId;
  if (!byAgent && !byUser) throw new HubError("Only the person who sent this request can withdraw it", 403);
  if (request.status !== "pending") throw new HubError("This request is no longer waiting", 409);
  const now = new Date().toISOString();
  const saved = await db
    .from("agent_task_requests")
    .update({ status: "withdrawn", requester_seen_at: now, updated_at: now })
    .eq("id", request.id);
  if (saved.error) throw new HubError(saved.error.message, 500);
  return { id: request.id, status: "withdrawn" };
}

export async function expireTaskRequests(): Promise<number> {
  const now = new Date().toISOString();
  const due = await db.from("agent_task_requests").select("id, expires_at").eq("status", "pending");
  if (due.error) throw new HubError(due.error.message, 500);
  const rows = (due.data ?? []) as { id: string; expires_at?: string }[];
  const expired = rows.filter((row) => row.expires_at && row.expires_at < now);
  for (const row of expired) {
    await db.from("agent_task_requests").update({ status: "expired", requester_seen_at: null, updated_at: now }).eq("id", row.id).eq("status", "pending");
  }
  return expired.length;
}

async function loadRequest(workspaceId: string, requestId: string): Promise<TaskRequestRow> {
  const found = await db.from("agent_task_requests").select("*").eq("id", requestId).eq("workspace_id", workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  if (!found.data) throw new HubError("Not found", 404);
  return found.data as TaskRequestRow;
}

export async function listTaskRequestsForUser(userId: string, workspaceId: string) {
  await requireMembership(userId, workspaceId);
  await expireTaskRequests().catch(() => 0);
  const listed = await db.from("agent_task_requests").select("*").eq("workspace_id", workspaceId);
  if (listed.error) throw new HubError(listed.error.message, 500);
  const rows = (listed.data ?? []) as TaskRequestRow[];
  const agents = await db.from("agents").select("id, name").eq("workspace_id", workspaceId);
  const names = new Map(((agents.data ?? []) as { id: string; name: string }[]).map((agent) => [agent.id, agent.name]));
  const present = (row: TaskRequestRow) => ({
    ...row,
    target_name: names.get(row.target_agent_id) ?? "Assistant",
    requester_agent_name: row.requester_agent_id ? names.get(row.requester_agent_id) ?? "Assistant" : null,
  });
  const taskIds = rows.map((row) => row.task_id).filter((id): id is string => Boolean(id));
  const tasks = taskIds.length
    ? await db.from("tasks").select("id, status, result_summary").in("id", taskIds)
    : { data: [], error: null };
  if (tasks.error) throw new HubError(tasks.error.message, 500);
  const taskById = new Map(((tasks.data ?? []) as { id: string; status: string; result_summary: string | null }[]).map((task) => [task.id, task]));
  const incoming = rows.filter((row) => row.target_owner_id === userId && row.status === "pending").map(present);
  const waiting = rows.filter((row) => row.requester_user_id === userId && row.status === "pending").map(present);
  const notices = rows
    .filter((row) => row.requester_user_id === userId && (row.status === "declined" || row.status === "expired" || row.status === "withdrawn") && !row.requester_seen_at)
    .map(present);
  const results = rows
    .filter((row) => {
      if (row.requester_user_id !== userId || row.status !== "approved" || !row.task_id || row.result_seen_at) return false;
      const task = taskById.get(row.task_id);
      return task?.status === "done" || task?.status === "awaiting_human";
    })
    .map((row) => ({ ...present(row), result_summary: taskById.get(row.task_id ?? "")?.result_summary ?? null, task_status: taskById.get(row.task_id ?? "")?.status ?? null }));
  return { incoming, waiting, notices, results };
}

export async function markTaskRequestSeen(input: { userId: string; workspaceId: string; requestId: string; part: "result" | "notice" }): Promise<void> {
  await requireMembership(input.userId, input.workspaceId);
  const request = await loadRequest(input.workspaceId, input.requestId);
  if (request.requester_user_id !== input.userId && request.target_owner_id !== input.userId) throw new HubError("Not found", 404);
  const now = new Date().toISOString();
  const patch = input.part === "result" ? { result_seen_at: now } : { requester_seen_at: now };
  const saved = await db.from("agent_task_requests").update({ ...patch, updated_at: now }).eq("id", request.id);
  if (saved.error) throw new HubError(saved.error.message, 500);
}

export async function listWorkspaceAgents(agent: Agent) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace");
  const listed = await db.from("agents").select("id, name, slug, created_by, is_active, identity_id").eq("workspace_id", agent.workspace_id).eq("is_active", true);
  if (listed.error) throw new HubError(listed.error.message, 500);
  const rows = (listed.data ?? []) as TargetAgent[];
  const visible = [];
  for (const row of rows) {
    if (row.id === agent.id) continue;
    if (row.identity_id) {
      const access = await db
        .from("agent_workspace_access")
        .select("status")
        .eq("identity_id", row.identity_id)
        .eq("workspace_id", agent.workspace_id)
        .maybeSingle();
      if (access.error) throw new HubError(access.error.message, 500);
      if ((access.data as { status?: string } | null)?.status !== "approved") continue;
    }
    visible.push({
      id: row.id,
      name: row.name,
      slug: row.slug,
      owner_user_id: row.created_by,
      same_owner: Boolean(row.created_by) && row.created_by === agent.created_by,
    });
  }
  return { agents: visible };
}

export async function listMyRequests(agent: Agent) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace");
  const listed = await db.from("agent_task_requests").select("id, title, status, target_agent_id, task_id, expires_at, note").eq("workspace_id", agent.workspace_id).eq("requester_agent_id", agent.id);
  if (listed.error) throw new HubError(listed.error.message, 500);
  return { requests: listed.data ?? [] };
}

function parseDue(value: string | null | undefined): string | null {
  const raw = value?.trim() ?? "";
  if (!raw) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.test(raw) ? `${raw}T00:00:00.000Z` : raw;
  const time = Date.parse(iso);
  if (Number.isNaN(time)) throw new HubError("due_at must be an ISO date or timestamp", 400);
  return new Date(time).toISOString();
}

async function memberRole(userId: string, workspaceId: string): Promise<string> {
  const member = await db.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
  if (member.error) throw new HubError(member.error.message, 500);
  return String((member.data as { role?: string } | null)?.role ?? "");
}

async function agentOwnerFor(workspaceId: string, agentId: string | null | undefined): Promise<string | null> {
  if (!agentId) return null;
  const agent = await db.from("agents").select("owner_user_id, created_by").eq("id", agentId).eq("workspace_id", workspaceId).maybeSingle();
  if (agent.error) throw new HubError(agent.error.message, 500);
  const row = agent.data as { owner_user_id?: string | null; created_by?: string | null } | null;
  return row?.owner_user_id || row?.created_by || null;
}

/**
 * Editing a brief or sending work back changes what an assistant will do.
 * If the task sits on someone else's assistant, only that assistant's owner
 * may rewrite it. Otherwise the creator, the scoped owner, or a workspace
 * owner/admin may edit. Anyone else gets 403.
 */
async function assertCanInstructTask(
  userId: string,
  workspaceId: string,
  task: {
    created_by?: string | null;
    owner_scope_user_id?: string | null;
    requested_by_user_id?: string | null;
    assignee_agent_id?: string | null;
    pending_agent_id?: string | null;
    completed_by_agent_id?: string | null;
  },
) {
  const agentId = task.assignee_agent_id || task.pending_agent_id || task.completed_by_agent_id || null;
  const owner = await agentOwnerFor(workspaceId, agentId);
  if (owner && owner !== userId) {
    throw new HubError("Only the assistant's owner can change this task", 403);
  }
  if (owner === userId) return;
  if (task.created_by === userId || task.owner_scope_user_id === userId || task.requested_by_user_id === userId) return;
  const role = await memberRole(userId, workspaceId);
  if (role === "owner" || role === "admin") return;
  throw new HubError("Only the person who owns this task can change it", 403);
}

async function loadTaskForMove(workspaceId: string, taskId: string): Promise<Task> {
  const byId = await db.from("tasks").select("*").eq("id", taskId).eq("workspace_id", workspaceId).maybeSingle();
  if (byId.error) throw new HubError(byId.error.message, 500);
  if (byId.data) return byId.data as Task;
  const legacy = await db.from("tasks").select("*").eq("legacy_board_task_id", taskId).eq("workspace_id", workspaceId).maybeSingle();
  if (legacy.error) throw new HubError(legacy.error.message, 500);
  if (legacy.data) return legacy.data as Task;
  throw new HubError("Task not found. Old board tasks are copied into tasks by the unify migration.", 404);
}

export async function createHumanTask(input: {
  userId: string;
  workspaceId: string;
  title: string;
  brief: string;
  acceptanceCriteria?: string | null;
  priority?: number;
  capability?: string | null;
  agentId?: string | null;
  forHuman?: boolean;
  reviewBy?: string | null;
  requiresReview?: boolean;
  documentIds?: string[];
  inputArtifactIds?: string[];
  dueAt?: string | null;
  returnFormat?: string | null;
  sourceLoopRunId?: string | null;
}) {
  await requireMembership(input.userId, input.workspaceId);
  if (input.returnFormat && !isResponseType(input.returnFormat)) {
    throw new HubError("Choose a return format from the list", 400);
  }
  const title = clean(input.title, "Title", 200);
  const brief = clean(input.brief, "Brief", 8000);
  let sourceLoopRunId: string | null = null;
  if (input.sourceLoopRunId) {
    const run = await db.from("loop_runs").select("id").eq("id", input.sourceLoopRunId).eq("workspace_id", input.workspaceId).maybeSingle();
    if (run.error) throw new HubError(run.error.message, 500);
    if (!run.data) throw new HubError("That loop run was not found", 404);
    sourceLoopRunId = input.sourceLoopRunId;
  }
  if (input.agentId) {
    const target = await loadTarget(input.workspaceId, input.agentId);
    if (target.created_by && target.created_by !== input.userId) {
      return requestAssistantWork({
        workspaceId: input.workspaceId,
        requesterUserId: input.userId,
        requesterAgentId: null,
        targetAgentId: target.id,
        title,
        brief,
        acceptanceCriteria: input.acceptanceCriteria,
        expectedOutput: input.returnFormat,
        sourceLoopRunId,
      });
    }
  }
  const attached = await approvedKnowledge(input.workspaceId, input.documentIds ?? [], input.userId);
  const briefWithDocs = attached.length ? `${brief}\n\nAttached knowledge:\n${attached.map((document) => `- ${document.title}`).join("\n")}` : brief;
  const row = {
    workspace_id: input.workspaceId,
    title,
    brief: briefWithDocs,
    acceptance_criteria: input.acceptanceCriteria?.trim() || null,
    priority: input.priority ?? 3,
    assignee_capability: input.agentId ? null : input.capability ?? null,
    assignee_agent_id: input.agentId ?? null,
    owner_scope_user_id: input.agentId || input.forHuman ? null : input.userId,
    is_human: input.forHuman ?? false,
    status: input.forHuman ? "awaiting_human" : "queued",
    created_by: input.userId,
    review_by_capability: input.reviewBy ?? null,
    requires_review: input.requiresReview === true,
    expected_output: taskReturnKind(input.returnFormat),
    source_loop_run_id: sourceLoopRunId,
    due_at: parseDue(input.dueAt),
    input_document_ids: attached.map((document) => document.id),
    input_artifact_ids: input.inputArtifactIds ?? [],
    output_artifact_ids: [],
  };
  const inserted = await db.from("tasks").insert(row).select("id, title, brief, status, due_at, requires_review, assignee_agent_id, is_human, expected_output").single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not create the task", 500);
  const saved = inserted.data as { id: string; title: string; brief: string; status: string; due_at: string | null; requires_review: boolean; assignee_agent_id: string | null; is_human: boolean; expected_output: string | null };
  await db.from("activity").insert({ workspace_id: input.workspaceId, task_id: saved.id, event: "created", detail: { by: "human" } });
  if (!saved.is_human) emitWorkReady({ workspaceId: input.workspaceId, agentId: saved.assignee_agent_id, reason: "assigned", taskId: saved.id });
  return { ...saved, pending_approval: false as const };
}

/** Move one task between unassigned, the signed-in person, and one of their assistants. */
export async function moveHumanTask(input: {
  userId: string;
  workspaceId: string;
  taskId: string;
  self?: boolean;
  unassigned?: boolean;
  agentId?: string | null;
}) {
  await requireMembership(input.userId, input.workspaceId);
  const task = await loadTaskForMove(input.workspaceId, input.taskId);
  if (task.loop_run_id || task.system_kind) throw new HubError("Only the assistant can change this", 409);
  if (task.status === "done" || task.status === "cancelled" || task.status === "failed") throw new HubError("This task is closed", 409);
  const now = new Date().toISOString();
  let patch: Record<string, unknown>;
  if (input.unassigned) {
    patch = {
      status: "queued",
      is_human: false,
      assignee_agent_id: null,
      claimed_by: null,
      lease_expires_at: null,
      owner_scope_user_id: task.owner_scope_user_id ?? task.created_by ?? input.userId,
      updated_at: now,
    };
  } else if (input.self) {
    patch = {
      status: "awaiting_human",
      is_human: true,
      assignee_agent_id: null,
      claimed_by: null,
      lease_expires_at: null,
      updated_at: now,
    };
  } else if (input.agentId) {
    const target = await loadOwnedAgent(input.workspaceId, input.agentId);
    if (!target.is_active) throw new HubError("That assistant is inactive", 400);
    const gate = await approvalForTaskAssignment({
      userId: input.userId,
      workspaceId: input.workspaceId,
      taskId: task.id,
      boardTaskId: null,
      agent: target,
      title: task.title,
      instructions: task.brief,
    });
    patch = gate.needed
      ? {
          status: "queued",
          is_human: false,
          assignee_agent_id: null,
          pending_agent_id: target.id,
          use_approval_status: "pending",
          use_approval_id: gate.approval?.id ?? null,
          assignee_capability: null,
          claimed_by: null,
          lease_expires_at: null,
          updated_at: now,
        }
      : {
          status: "queued",
          is_human: false,
          assignee_agent_id: target.id,
          pending_agent_id: null,
          use_approval_status: null,
          use_approval_id: null,
          assignee_capability: null,
          claimed_by: null,
          lease_expires_at: null,
          updated_at: now,
        };
  } else {
    throw new HubError("Choose yourself, an assistant, or unassigned", 400);
  }
  const previousAssignee = task.assignee_agent_id;
  const saved = await db.from("tasks").update(patch).eq("id", task.id).eq("workspace_id", input.workspaceId).select("*").single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not update the task", 500);
  if (patch.assignee_agent_id && patch.assignee_agent_id !== previousAssignee) {
    await db.from("activity").insert({
      workspace_id: input.workspaceId,
      task_id: task.id,
      event: "assigned",
      detail: { agent_id: input.agentId, by: input.userId },
    });
    emitWorkReady({ workspaceId: input.workspaceId, agentId: String(patch.assignee_agent_id), reason: "assigned", taskId: task.id });
  }
  return saved.data as Task;
}

export async function editHumanTask(input: {
  userId: string;
  workspaceId: string;
  taskId: string;
  title?: string;
  brief?: string;
  dueAt?: string | null;
  requiresReview?: boolean;
}) {
  await requireMembership(input.userId, input.workspaceId);
  const task = await loadTaskForMove(input.workspaceId, input.taskId);
  await assertCanInstructTask(input.userId, input.workspaceId, task);
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (typeof input.title === "string") patch.title = clean(input.title, "Title", 200);
  if (typeof input.brief === "string") patch.brief = clean(input.brief, "Brief", 8000);
  if (input.dueAt !== undefined) patch.due_at = parseDue(input.dueAt);
  if (typeof input.requiresReview === "boolean") patch.requires_review = input.requiresReview;
  const saved = await db.from("tasks").update(patch).eq("id", task.id).eq("workspace_id", input.workspaceId).select("*").single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not update the task", 500);
  return saved.data as Task;
}

export async function finishHumanTask(input: { userId: string; email?: string | null; workspaceId: string; taskId: string; summary?: string }) {
  const task = await loadTaskForMove(input.workspaceId, input.taskId);
  const { completeHumanTask } = await import("./loops.js");
  await completeHumanTask(task.id, input.summary?.trim() || "Done", { id: input.userId, email: input.email });
  return loadTaskForMove(input.workspaceId, task.id);
}

export async function sendHumanTaskBack(input: { userId: string; workspaceId: string; taskId: string; note: string }) {
  const task = await loadTaskForMove(input.workspaceId, input.taskId);
  await requestHumanChanges(input.userId, input.workspaceId, task.id, input.note);
  return loadTaskForMove(input.workspaceId, task.id);
}

export async function setTaskArchived(input: { userId: string; workspaceId: string; taskId: string; archived: boolean }) {
  await requireMembership(input.userId, input.workspaceId);
  const task = await loadTaskForMove(input.workspaceId, input.taskId);
  await assertCanMutateTask(input.userId, input.workspaceId, task);
  if (input.archived && task.status !== "done" && task.status !== "cancelled") {
    throw new HubError("Only a finished or cancelled task can be archived", 409);
  }
  const archivedAt = input.archived ? task.archived_at || new Date().toISOString() : null;
  const saved = await db.from("tasks").update({ archived_at: archivedAt }).eq("id", task.id).eq("workspace_id", input.workspaceId).select("id, archived_at, status").single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not archive the task", 500);
  return saved.data as { id: string; archived_at: string | null; status: string };
}

export async function dismissHumanTask(input: { userId: string; workspaceId: string; taskId: string }) {
  await requireMembership(input.userId, input.workspaceId);
  const task = await loadTaskForMove(input.workspaceId, input.taskId);
  await assertCanMutateTask(input.userId, input.workspaceId, task);
  if (task.status === "cancelled") return task;
  const saved = await db
    .from("tasks")
    .update({
      status: "cancelled",
      assignee_agent_id: null,
      is_human: false,
      claimed_by: null,
      lease_expires_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", task.id)
    .eq("workspace_id", input.workspaceId)
    .select("*")
    .single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not cancel the task", 500);
  return saved.data as Task;
}

export async function cancelHumanTask(userId: string, workspaceId: string, taskId: string): Promise<void> {
  await requireMembership(userId, workspaceId);
  const task = await loadTaskForMove(workspaceId, taskId);
  await assertCanMutateTask(userId, workspaceId, task);
  const saved = await db.from("tasks").update({ status: "cancelled" }).eq("id", taskId).eq("workspace_id", workspaceId);
  if (saved.error) throw new HubError(saved.error.message, 500);
}

export async function requestHumanChanges(userId: string, workspaceId: string, taskId: string, note: string): Promise<void> {
  await requireMembership(userId, workspaceId);
  const summary = note.trim();
  if (!summary) throw new HubError("Add a note so the assistant knows what to change");
  const found = await db.from("tasks").select("brief, status, created_by, owner_scope_user_id, requested_by_user_id, assignee_agent_id, pending_agent_id, completed_by_agent_id").eq("id", taskId).eq("workspace_id", workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const row = found.data as { brief?: string; status?: string; created_by?: string | null; owner_scope_user_id?: string | null; requested_by_user_id?: string | null; assignee_agent_id?: string | null; pending_agent_id?: string | null; completed_by_agent_id?: string | null } | null;
  if (!row) throw new HubError("Not found", 404);
  await assertCanInstructTask(userId, workspaceId, row);
  const brief = `${row.brief ?? ""}\n\n--- Changes requested ---\n${summary}`;
  const saved = await db
    .from("tasks")
    .update({
      status: "queued",
      is_human: false,
      claimed_by: null,
      lease_expires_at: null,
      assignee_agent_id: row.assignee_agent_id || row.completed_by_agent_id || null,
      brief,
      result_summary: summary,
    })
    .eq("id", taskId)
    .eq("workspace_id", workspaceId);
  if (saved.error) throw new HubError(saved.error.message, 500);
  await db.from("activity").insert({ workspace_id: workspaceId, task_id: taskId, event: "changes_requested", detail: { note: summary } });
  emitWorkReady({ workspaceId, agentId: row.assignee_agent_id || row.completed_by_agent_id, reason: "changes_requested", taskId });
}

export async function updateAgentFields(input: {
  userId: string;
  workspaceId: string;
  agentId: string;
  isActive?: boolean;
  name?: string;
  checkIn?: { kind: string | null; time: string | null; timezone: string; cron: string; setAt: string };
}): Promise<void> {
  const agent = await assertAgentOwner(input.userId, input.workspaceId, input.agentId);
  const found = await db.from("agents").select("id, identity_id").eq("id", agent.id).eq("workspace_id", input.workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const identityId = (found.data as { identity_id?: string | null } | null)?.identity_id ?? null;
  const patch: Record<string, unknown> = {};
  if (typeof input.isActive === "boolean") patch.is_active = input.isActive;
  if (typeof input.name === "string") patch.name = clean(input.name, "Name", 80);
  if (input.checkIn) {
    patch.check_in_kind = input.checkIn.kind;
    patch.check_in_time = input.checkIn.time;
    patch.check_in_timezone = input.checkIn.timezone;
    patch.check_in_cron = input.checkIn.cron;
    patch.check_in_set_at = input.checkIn.setAt;
  }
  if (!Object.keys(patch).length) return;
  const saved = await db.from("agents").update(patch).eq("id", agent.id).eq("workspace_id", input.workspaceId);
  if (saved.error) throw new HubError(saved.error.message, 500);
  if (identityId && typeof patch.name === "string") {
    await db.from("agent_identities").update({ name: patch.name }).eq("id", identityId);
  }
  if (input.isActive === false) {
    const { stopWakeForAgent } = await import("./work-ready.js");
    await stopWakeForAgent(agent.id);
  }
}
