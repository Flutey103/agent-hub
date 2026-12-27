import { canRequestRework } from "../../shared/rework.js";
import { resolveAssignees, reviewProgress, type ReviewDecision, type ReviewProgress, type ReviewSignoff } from "../../shared/step-reviewers.js";
import { db, HubError } from "./db.js";
import { cached } from "./request-cache.js";

interface StepRef {
  id?: string
  loop_id?: string
  position?: number
  kind?: string
  agent_id?: string | null
}

export interface ApprovalGate {
  gate: (userId: string, approval: { id?: string; loop_id?: string | null; step_position?: number | null; status?: string | null }) => ApprovalAccess
  /** True when this person is a named reviewer for the step, or the loop owner when nobody is named. */
  seesRework: (userId: string, loopId: string, position: number) => boolean
}

export async function memberIds(workspaceId: string): Promise<Set<string>> {
  const members = await db.from("workspace_members").select("user_id, role").eq("workspace_id", workspaceId);
  if (members.error) throw new HubError(members.error.message, 500);
  return new Set(((members.data ?? []) as { user_id?: string }[]).map((member) => String(member.user_id || "")).filter(Boolean));
}

export async function workspaceOwnerId(workspaceId: string): Promise<string | null> {
  const members = await db.from("workspace_members").select("user_id, role").eq("workspace_id", workspaceId);
  if (members.error) throw new HubError(members.error.message, 500);
  const rows = (members.data ?? []) as { user_id?: string; role?: string }[];
  return rows.find((member) => member.role === "owner")?.user_id ?? rows.find((member) => member.role === "admin")?.user_id ?? null;
}

/** Insert rows after the steps exist. Saving steps deletes the old rows, which drops their reviewers. */
export async function replaceStepReviewers(workspaceId: string, loopId: string, steps: { id: string; reviewer_ids?: string[] }[]): Promise<void> {
  const members = await memberIds(workspaceId);
  for (const step of steps) {
    const ids = [...new Set((step.reviewer_ids ?? []).filter((id) => members.has(id)))].slice(0, 20);
    for (const userId of ids) {
      const inserted = await db.from("loop_step_reviewers").insert({
        workspace_id: workspaceId,
        loop_id: loopId,
        loop_step_id: step.id,
        user_id: userId,
      });
      if (inserted.error) throw new HubError(inserted.error.message, 500);
    }
  }
}

export async function reviewersByStep(workspaceId: string, loopId?: string): Promise<Map<string, string[]>> {
  return cached(`reviewers:${workspaceId}:${loopId ?? ""}`, () => reviewersByStepUncached(workspaceId, loopId));
}

async function reviewersByStepUncached(workspaceId: string, loopId?: string): Promise<Map<string, string[]>> {
  let query = db.from("loop_step_reviewers").select("loop_step_id, user_id").eq("workspace_id", workspaceId);
  if (loopId) query = query.eq("loop_id", loopId);
  const listed = await query;
  if (listed.error) throw new HubError(listed.error.message, 500);
  const map = new Map<string, string[]>();
  for (const row of (listed.data ?? []) as { loop_step_id?: string; user_id?: string }[]) {
    if (!row.loop_step_id || !row.user_id) continue;
    map.set(row.loop_step_id, [...(map.get(row.loop_step_id) ?? []), row.user_id]);
  }
  return map;
}

export async function signoffsForApproval(approvalId: string): Promise<ReviewSignoff[]> {
  const listed = await db.from("loop_approval_signoffs").select("user_id, decision").eq("approval_id", approvalId);
  if (listed.error) throw new HubError(listed.error.message, 500);
  return ((listed.data ?? []) as { user_id?: string; decision?: string }[])
    .filter((row) => row.user_id && (row.decision === "approved" || row.decision === "rejected" || row.decision === "changes_requested"))
    .map((row) => ({ user_id: String(row.user_id), decision: row.decision as ReviewDecision }));
}

export function fallbackOwner(step: StepRef | undefined, previous: StepRef | undefined, owners: Map<string, string | null>, workspaceOwner: string | null): string | null {
  const agentId = step?.agent_id || previous?.agent_id || null;
  if (agentId && owners.get(agentId)) return owners.get(agentId) ?? null;
  return workspaceOwner;
}

export async function assigneesForStep(input: {
  workspaceId: string
  step: StepRef | undefined
  previous?: StepRef | undefined
  named?: string[]
}): Promise<string[]> {
  const named = input.named ?? (input.step?.id ? (await reviewersByStep(input.workspaceId)).get(input.step.id) ?? [] : []);
  if (named.length) return resolveAssignees(named, null);
  const agents = await db.from("agents").select("id, owner_user_id, created_by").eq("workspace_id", input.workspaceId);
  if (agents.error) throw new HubError(agents.error.message, 500);
  const owners = new Map(((agents.data ?? []) as { id: string; owner_user_id?: string | null; created_by?: string | null }[]).map((agent) => [agent.id, agent.owner_user_id || agent.created_by || null]));
  const owner = fallbackOwner(input.step, input.previous, owners, await workspaceOwnerId(input.workspaceId));
  return resolveAssignees([], owner);
}

export async function recordSignoff(input: { workspaceId: string; approvalId: string; userId: string; decision: ReviewDecision; note?: string | null }): Promise<void> {
  const existing = await db.from("loop_approval_signoffs").select("id").eq("approval_id", input.approvalId).eq("user_id", input.userId).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  if (existing.data) {
    const updated = await db.from("loop_approval_signoffs").update({ decision: input.decision, note: input.note ?? null }).eq("approval_id", input.approvalId).eq("user_id", input.userId);
    if (updated.error) throw new HubError(updated.error.message, 500);
    return;
  }
  const inserted = await db.from("loop_approval_signoffs").insert({
    workspace_id: input.workspaceId,
    approval_id: input.approvalId,
    user_id: input.userId,
    decision: input.decision,
    note: input.note ?? null,
  });
  if (inserted.error) throw new HubError(inserted.error.message, 500);
}

export function progressFor(assignees: string[], signoffs: ReviewSignoff[]): ReviewProgress {
  return reviewProgress(assignees, signoffs);
}

/** Whether this person may send a finished task or loop step back. Same rule the rework route enforces. */
export async function taskReworkAllowed(userId: string, workspaceId: string, task: {
  status?: string | null
  created_by?: string | null
  assignee_agent_id?: string | null
  completed_by_agent_id?: string | null
  loop_run_id?: string | null
  stage_index?: number | null
}): Promise<boolean> {
  if (task.status !== "done" && task.status !== "failed") return false;
  const member = await db.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
  if (member.error) throw new HubError(member.error.message, 500);
  const role = (member.data as { role?: string } | null)?.role ?? null;
  if (task.loop_run_id && task.stage_index != null) {
    const run = await db.from("loop_runs").select("loop_id").eq("id", task.loop_run_id).eq("workspace_id", workspaceId).maybeSingle();
    if (run.error) throw new HubError(run.error.message, 500);
    const loopId = (run.data as { loop_id?: string } | null)?.loop_id;
    if (!loopId) return false;
    const steps = await db.from("loop_steps").select("id, position, kind, agent_id").eq("loop_id", loopId).eq("workspace_id", workspaceId);
    if (steps.error) throw new HubError(steps.error.message, 500);
    const stepRows = (steps.data ?? []) as StepRef[];
    const step = stepRows.find((item) => item.position === task.stage_index && item.kind === "agent") ?? stepRows.find((item) => item.position === task.stage_index);
    const next = stepRows.find((item) => item.position === (step?.position ?? -1) + 1);
    const namedMap = await reviewersByStep(workspaceId, loopId);
    const reviewerIds = [...new Set([...(step?.id ? namedMap.get(step.id) ?? [] : []), ...(next?.kind === "approval" && next.id ? namedMap.get(next.id) ?? [] : [])])];
    const agents = await db.from("agents").select("id, owner_user_id, created_by").eq("workspace_id", workspaceId);
    if (agents.error) throw new HubError(agents.error.message, 500);
    const owners = new Map(((agents.data ?? []) as { id: string; owner_user_id?: string | null; created_by?: string | null }[]).map((agent) => [agent.id, agent.owner_user_id || agent.created_by || null]));
    const agentOwnerId = (step?.agent_id ? owners.get(step.agent_id) : null) || await workspaceOwnerId(workspaceId);
    return canRequestRework({ userId, role, reviewerIds, agentOwnerId, loopStep: true });
  }
  const agentId = task.assignee_agent_id || task.completed_by_agent_id;
  let agentOwnerId: string | null = null;
  if (agentId) {
    const agent = await db.from("agents").select("owner_user_id, created_by").eq("id", agentId).eq("workspace_id", workspaceId).maybeSingle();
    if (agent.error) throw new HubError(agent.error.message, 500);
    const owner = agent.data as { owner_user_id?: string | null; created_by?: string | null } | null;
    agentOwnerId = owner?.owner_user_id || owner?.created_by || null;
  }
  return canRequestRework({ userId, role, createdBy: task.created_by, agentOwnerId, loopStep: false });
}

/** Who may approve or reject contacts and email drafts on a task. Named reviewers on the producing step or the following review win. With none, the same owner fallback as a loop approval applies. */
export async function decisionAssignees(workspaceId: string, taskId: string): Promise<string[]> {
  const found = await db.from("tasks").select("id, loop_run_id, stage_index, assignee_agent_id").eq("id", taskId).eq("workspace_id", workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const task = found.data as { loop_run_id?: string | null; stage_index?: number | null; assignee_agent_id?: string | null } | null;
  if (!task) throw new HubError("Not found", 404);
  const stage = task.stage_index;
  if (task.loop_run_id && stage != null) {
    const run = await db.from("loop_runs").select("loop_id").eq("id", task.loop_run_id).eq("workspace_id", workspaceId).maybeSingle();
    if (run.error) throw new HubError(run.error.message, 500);
    const loopId = (run.data as { loop_id?: string } | null)?.loop_id;
    if (loopId) {
      const steps = await db.from("loop_steps").select("id, position, kind, agent_id").eq("loop_id", loopId).eq("workspace_id", workspaceId);
      if (steps.error) throw new HubError(steps.error.message, 500);
      const rows = (steps.data ?? []) as StepRef[];
      const agentStep = rows.find((item) => item.position === stage && item.kind === "agent") ?? rows.find((item) => item.position === stage);
      const approval = rows.find((item) => item.kind === "approval" && item.position === (agentStep?.position ?? stage) + 1);
      const namedMap = await reviewersByStep(workspaceId, loopId);
      const named = [...new Set([...(agentStep?.id ? namedMap.get(agentStep.id) ?? [] : []), ...(approval?.id ? namedMap.get(approval.id) ?? [] : [])])];
      if (named.length) return resolveAssignees(named, null);
      return assigneesForStep({ workspaceId, step: approval ?? agentStep, previous: agentStep, named: [] });
    }
  }
  return assigneesForStep({ workspaceId, step: { agent_id: task.assignee_agent_id ?? null }, named: [] });
}

export function userCanDecide(userId: string, assignees: string[]): boolean {
  return assignees.length === 0 || assignees.includes(userId);
}

export async function assertCanDecideOutput(userId: string, workspaceId: string, taskId: string): Promise<void> {
  await assertCanSign(userId, await decisionAssignees(workspaceId, taskId));
}

export async function assertCanSign(userId: string, assignees: string[]): Promise<void> {
  if (!assignees.length) return;
  if (!assignees.includes(userId)) throw new HubError("Only an assigned reviewer can sign off on this step", 403);
}

export interface ApprovalAccess {
  visible: boolean
  needsAction: boolean
  label: string
  /** Named reviewers exist, so ownership does not widen who can see it. */
  restricted: boolean
}

/** One batched lookup. The inbox uses it so a non-assignee never gets the row. */
export async function loadApprovalAccess(workspaceId: string): Promise<ApprovalGate> {
  let steps: { data: unknown; error: { message: string } | null }
  let reviewers: Map<string, string[]>
  let signoffs: { data: unknown; error: { message: string } | null }
  let agents: { data: unknown; error: { message: string } | null }
  let ownerId: string | null
  try {
    ;[steps, reviewers, signoffs, agents, ownerId] = await Promise.all([
      db.from("loop_steps").select("id, loop_id, position, kind, agent_id").eq("workspace_id", workspaceId),
      reviewersByStep(workspaceId),
      db.from("loop_approval_signoffs").select("approval_id, user_id, decision").eq("workspace_id", workspaceId),
      db.from("agents").select("id, owner_user_id, created_by").eq("workspace_id", workspaceId),
      workspaceOwnerId(workspaceId),
    ])
  } catch (error) {
    if (error instanceof HubError && /does not exist|schema cache/i.test(error.message)) {
      return {
        gate: (_userId, approval) => ({ visible: true, needsAction: approval.status === "open", label: "", restricted: false }),
        seesRework: () => false,
      }
    }
    throw error
  }
  if (steps.error) throw new HubError(steps.error.message, 500);
  if (signoffs.error) throw new HubError(signoffs.error.message, 500);
  if (agents.error) throw new HubError(agents.error.message, 500);
  const stepRows = (steps.data ?? []) as StepRef[];
  const owners = new Map(((agents.data ?? []) as { id: string; owner_user_id?: string | null; created_by?: string | null }[]).map((agent) => [agent.id, agent.owner_user_id || agent.created_by || null]));
  const signed = new Map<string, ReviewSignoff[]>();
  for (const row of (signoffs.data ?? []) as { approval_id?: string; user_id?: string; decision?: string }[]) {
    if (!row.approval_id || !row.user_id) continue;
    if (row.decision !== "approved" && row.decision !== "rejected" && row.decision !== "changes_requested") continue;
    signed.set(row.approval_id, [...(signed.get(row.approval_id) ?? []), { user_id: row.user_id, decision: row.decision }]);
  }
  const seesRework = (userId: string, loopId: string, position: number) => {
    const step = stepRows.find((item) => item.loop_id === loopId && item.position === position);
    const next = stepRows.find((item) => item.loop_id === loopId && item.position === position + 1);
    const named = [
      ...(step?.id ? reviewers.get(step.id) ?? [] : []),
      ...(next?.kind === "approval" && next.id ? reviewers.get(next.id) ?? [] : []),
    ];
    if (named.length) return named.includes(userId);
    return fallbackOwner(step, undefined, owners, ownerId) === userId;
  };
  const gate = (userId: string, approval: { id?: string; loop_id?: string | null; step_position?: number | null; status?: string | null }) => {
    const position = approval.step_position ?? null;
    const step = stepRows.find((item) => item.loop_id === approval.loop_id && item.position === position);
    const previous = stepRows.find((item) => item.loop_id === approval.loop_id && item.position === (position ?? 0) - 1);
    const named = step?.id ? reviewers.get(step.id) ?? [] : [];
    const restricted = named.length > 0;
    const assignees = resolveAssignees(named, restricted ? null : fallbackOwner(step, previous, owners, ownerId));
    const open = approval.status === "open";
    const signedOff = (signed.get(String(approval.id || "")) ?? []).some((item) => item.user_id === userId && item.decision === "approved");
    if (restricted && !assignees.includes(userId)) return { visible: false, needsAction: false, label: "", restricted: true };
    const progress = reviewProgress(assignees, signed.get(String(approval.id || "")) ?? []);
    return {
      visible: true,
      needsAction: Boolean(open && !signedOff),
      label: assignees.length > 1 ? progress.label : "",
      restricted,
    };
  };
  return { gate, seesRework };
}
