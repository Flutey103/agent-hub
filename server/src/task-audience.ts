/**
 * Who may read a task's output, files, and related knowledge.
 * Matches the inbox audience: workspace owner/admin, loop owner, named
 * reviewer, or the person seesTask already treats as the task's audience.
 * MCP callers are judged as the assistant's owner.
 */
import { agentOwnerId, ownsLoop, seesTask, type InboxAudience } from "../../shared/inbox-audience.js";
import { db, HubError } from "./db.js";
import { cached } from "./request-cache.js";
import { requireMembership } from "./tenant.js";
import type { Agent } from "./types.js";

export interface TaskAudienceRow {
  id?: string;
  assignee_agent_id?: string | null;
  completed_by_agent_id?: string | null;
  created_by?: string | null;
  owner_scope_user_id?: string | null;
  loop_run_id?: string | null;
  loop_id?: string | null;
}

interface AudienceContext {
  audience: InboxAudience;
  reviewersByLoop: Map<string, Set<string>>;
  runLoop: Map<string, string | null>;
}

async function loadAudience(userId: string, workspaceId: string): Promise<AudienceContext> {
  return cached(`audience:${workspaceId}:${userId}`, () => loadAudienceUncached(userId, workspaceId));
}

async function loadAudienceUncached(userId: string, workspaceId: string): Promise<AudienceContext> {
  await requireMembership(userId, workspaceId);
  const member = await db.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
  if (member.error) throw new HubError(member.error.message, 500);
  const role = String((member.data as { role?: string } | null)?.role || "member");
  const agents = await db.from("agents").select("id, owner_user_id, created_by").eq("workspace_id", workspaceId);
  if (agents.error) throw new HubError(agents.error.message, 500);
  const agentRows = (agents.data ?? []) as { id: string; owner_user_id?: string | null; created_by?: string | null }[];
  const owners = new Map(agentRows.map((agent) => [agent.id, agentOwnerId(agent)]));
  const steps = await db.from("loop_steps").select("loop_id, agent_id").eq("workspace_id", workspaceId);
  if (steps.error) throw new HubError(steps.error.message, 500);
  const loopOwners = new Map<string, Set<string>>();
  for (const step of (steps.data ?? []) as { loop_id?: string; agent_id?: string | null }[]) {
    if (!step.loop_id) continue;
    const set = loopOwners.get(step.loop_id) ?? new Set<string>();
    const owner = step.agent_id ? owners.get(step.agent_id) : null;
    if (owner) set.add(owner);
    loopOwners.set(step.loop_id, set);
  }
  const loops = await db.from("loops").select("id, created_by").eq("workspace_id", workspaceId);
  if (loops.error) throw new HubError(loops.error.message, 500);
  for (const loop of (loops.data ?? []) as { id: string; created_by?: string | null }[]) {
    if (!loop.created_by) continue;
    const set = loopOwners.get(loop.id) ?? new Set<string>();
    set.add(loop.created_by);
    loopOwners.set(loop.id, set);
  }
  const runs = await db.from("loop_runs").select("id, loop_id").eq("workspace_id", workspaceId);
  if (runs.error) throw new HubError(runs.error.message, 500);
  const runLoop = new Map(((runs.data ?? []) as { id: string; loop_id?: string | null }[]).map((run) => [run.id, run.loop_id ?? null]));
  const reviewerRows = await db.from("loop_step_reviewers").select("loop_id, user_id").eq("workspace_id", workspaceId);
  if (reviewerRows.error && !/does not exist|schema cache/i.test(reviewerRows.error.message)) throw new HubError(reviewerRows.error.message, 500);
  const reviewersByLoop = new Map<string, Set<string>>();
  for (const row of (reviewerRows.data ?? []) as { loop_id?: string; user_id?: string }[]) {
    if (!row.loop_id || !row.user_id) continue;
    const set = reviewersByLoop.get(row.loop_id) ?? new Set<string>();
    set.add(row.user_id);
    reviewersByLoop.set(row.loop_id, set);
  }
  return { audience: { userId, role, owners, loopOwners }, reviewersByLoop, runLoop };
}

function loopIdOf(task: TaskAudienceRow, runLoop: Map<string, string | null>): string | null {
  if (task.loop_id) return task.loop_id;
  if (task.loop_run_id) return runLoop.get(task.loop_run_id) ?? null;
  return null;
}

export function seesTaskAudience(
  context: AudienceContext,
  task: TaskAudienceRow,
): boolean {
  const { audience, reviewersByLoop, runLoop } = context;
  if (audience.role === "owner" || audience.role === "admin") return true;
  const loopId = loopIdOf(task, runLoop);
  if (loopId && ownsLoop(audience, loopId)) return true;
  if (loopId && reviewersByLoop.get(loopId)?.has(audience.userId)) return true;
  return seesTask(audience, {
    assignee_agent_id: task.assignee_agent_id ?? null,
    completed_by_agent_id: task.completed_by_agent_id ?? null,
    created_by: task.created_by ?? null,
    owner_scope_user_id: task.owner_scope_user_id ?? null,
    loop_id: loopId,
  });
}

export async function canSeeTask(userId: string, workspaceId: string, task: TaskAudienceRow): Promise<boolean> {
  const context = await loadAudience(userId, workspaceId);
  return seesTaskAudience(context, task);
}

export async function assertCanSeeTask(userId: string, workspaceId: string, taskId: string): Promise<TaskAudienceRow> {
  const task = await cached(`task:${workspaceId}:${taskId}`, async () => {
    const found = await db
      .from("tasks")
      .select("*")
      .eq("id", taskId)
      .eq("workspace_id", workspaceId)
      .maybeSingle();
    if (found.error) throw new HubError(found.error.message, 500);
    return found.data as (TaskAudienceRow & Record<string, unknown>) | null;
  });
  if (!task) throw new HubError("Not found", 404);
  if (!(await canSeeTask(userId, workspaceId, task))) throw new HubError("Not found", 404);
  return task;
}

export function ownerIdForAgent(agent: Agent): string {
  const owner = agentOwnerId(agent);
  if (!owner) throw new HubError("This assistant has no owner", 403);
  return owner;
}

export async function assertAgentCanSeeTask(agent: Agent, workspaceId: string, taskId: string): Promise<void> {
  await assertCanSeeTask(ownerIdForAgent(agent), workspaceId, taskId);
}

export async function visibleTaskIds(userId: string, workspaceId: string, taskIds: string[]): Promise<Set<string>> {
  const unique = [...new Set(taskIds.filter(Boolean))];
  if (!unique.length) return new Set();
  const context = await loadAudience(userId, workspaceId);
  const listed = await db
    .from("tasks")
    .select("id, assignee_agent_id, completed_by_agent_id, created_by, owner_scope_user_id, loop_run_id")
    .eq("workspace_id", workspaceId)
    .in("id", unique);
  if (listed.error) throw new HubError(listed.error.message, 500);
  const visible = new Set<string>();
  for (const task of (listed.data ?? []) as TaskAudienceRow[]) {
    if (task.id && seesTaskAudience(context, task)) visible.add(task.id);
  }
  return visible;
}

export async function canSeeLoopFile(
  userId: string,
  workspaceId: string,
  file: { task_id?: string | null; loop_id?: string | null; created_by_agent?: string | null },
): Promise<boolean> {
  const context = await loadAudience(userId, workspaceId);
  if (context.audience.role === "owner" || context.audience.role === "admin") return true;
  if (file.created_by_agent && context.audience.owners.get(file.created_by_agent) === userId) return true;
  if (file.loop_id && ownsLoop(context.audience, file.loop_id)) return true;
  if (file.loop_id && context.reviewersByLoop.get(file.loop_id)?.has(userId)) return true;
  if (file.task_id) {
    const found = await db
      .from("tasks")
      .select("id, assignee_agent_id, completed_by_agent_id, created_by, owner_scope_user_id, loop_run_id")
      .eq("id", file.task_id)
      .eq("workspace_id", workspaceId)
      .maybeSingle();
    if (found.error) throw new HubError(found.error.message, 500);
    if (found.data && seesTaskAudience(context, found.data as TaskAudienceRow)) return true;
  }
  return false;
}

export async function assertCanMutateLoop(userId: string, workspaceId: string, loopId: string): Promise<void> {
  const context = await loadAudience(userId, workspaceId);
  if (context.audience.role === "owner" || context.audience.role === "admin") return;
  if (ownsLoop(context.audience, loopId)) return;
  throw new HubError("Only the loop owner or a workspace admin can change this loop", 403);
}

export async function assertCanMutateTask(
  userId: string,
  workspaceId: string,
  task: {
    created_by?: string | null;
    assignee_agent_id?: string | null;
    pending_agent_id?: string | null;
    completed_by_agent_id?: string | null;
  },
): Promise<void> {
  await requireMembership(userId, workspaceId);
  const member = await db.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
  if (member.error) throw new HubError(member.error.message, 500);
  const role = String((member.data as { role?: string } | null)?.role || "");
  if (role === "owner" || role === "admin") return;
  if (task.created_by && task.created_by === userId) return;
  const agentId = task.assignee_agent_id || task.pending_agent_id || task.completed_by_agent_id || null;
  if (agentId) {
    const agent = await db.from("agents").select("owner_user_id, created_by").eq("id", agentId).eq("workspace_id", workspaceId).maybeSingle();
    if (agent.error) throw new HubError(agent.error.message, 500);
    if (agentOwnerId(agent.data as { owner_user_id?: string | null; created_by?: string | null } | null) === userId) return;
  }
  throw new HubError("Only the task creator, the assigned assistant's owner, or a workspace admin can change this task", 403);
}
