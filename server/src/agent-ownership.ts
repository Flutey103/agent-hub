import { db, HubError } from "./db.js";
import { requireMembership } from "./tenant.js";

export type UseKind = "task" | "loop_step";
export type UseStatus = "pending" | "approved" | "declined" | "revoked";

export interface OwnedAgent {
  id: string;
  name: string;
  owner_user_id: string | null;
  created_by: string | null;
  is_active: boolean;
  connection_key: string | null;
  system_prompt: string | null;
}

export function agentOwnerId(agent: { owner_user_id?: string | null; created_by?: string | null }): string | null {
  return agent.owner_user_id ?? agent.created_by ?? null;
}

export function stepFingerprint(step: {
  kind?: string;
  agent_id?: string | null;
  title?: string;
  instructions?: string;
  expected_output?: string | null;
  output_spec?: unknown;
}): string {
  return JSON.stringify({
    kind: step.kind ?? "agent",
    agent_id: step.agent_id ?? null,
    title: (step.title ?? "").trim(),
    instructions: (step.instructions ?? "").trim(),
    expected_output: step.expected_output ?? "brief",
    output_spec: step.output_spec ?? {},
  });
}

export async function loadOwnedAgent(workspaceId: string, agentId: string): Promise<OwnedAgent> {
  const found = await db
    .from("agents")
    .select("id, name, owner_user_id, created_by, is_active, connection_key, system_prompt")
    .eq("id", agentId)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const agent = found.data as OwnedAgent | null;
  if (!agent) throw new HubError("Not found", 404);
  return agent;
}

/** Only the person who connected the assistant can change it or read its secrets. */
export async function assertAgentOwner(userId: string, workspaceId: string, agentId: string): Promise<OwnedAgent> {
  await requireMembership(userId, workspaceId);
  const agent = await loadOwnedAgent(workspaceId, agentId);
  if (agentOwnerId(agent) !== userId) throw new HubError("You can only manage assistants you connected", 403);
  return agent;
}

export async function listAgentDirectory(userId: string, workspaceId: string) {
  await requireMembership(userId, workspaceId);
  const listed = await db
    .from("agents")
    .select("id, name, slug, provider, is_active, owner_user_id, created_by, avatar_url, icon_key, capabilities")
    .eq("workspace_id", workspaceId)
    .order("name");
  if (listed.error) throw new HubError(listed.error.message, 500);
  return {
    agents: ((listed.data ?? []) as {
      id: string;
      name: string;
      slug: string;
      provider: string;
      is_active: boolean;
      owner_user_id: string | null;
      created_by: string | null;
      avatar_url: string | null;
      icon_key: string | null;
      capabilities: string[];
    }[]).map((agent) => ({
      id: agent.id,
      name: agent.name,
      slug: agent.slug,
      provider: agent.provider,
      is_active: agent.is_active,
      owner_user_id: agentOwnerId(agent),
      avatar_url: agent.avatar_url,
      icon_key: agent.icon_key,
      capabilities: agent.capabilities,
    })),
  };
}

export interface UseApproval {
  id: string;
  workspace_id: string;
  agent_id: string;
  owner_user_id: string;
  requester_user_id: string;
  kind: UseKind;
  task_id: string | null;
  board_task_id?: string | null;
  loop_id: string | null;
  loop_step_id: string | null;
  step_fingerprint: string | null;
  title: string;
  instructions: string;
  status: UseStatus;
  created_at: string;
}

export async function listUseApprovals(userId: string, workspaceId: string) {
  await requireMembership(userId, workspaceId);
  const listed = await db
    .from("agent_use_approvals")
    .select("id, workspace_id, agent_id, owner_user_id, requester_user_id, kind, task_id, board_task_id, loop_id, loop_step_id, step_fingerprint, title, instructions, status, created_at")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false });
  if (listed.error) throw new HubError(listed.error.message, 500);
  const rows = ((listed.data ?? []) as UseApproval[]).filter((row) => row.owner_user_id === userId || row.requester_user_id === userId);
  const agents = await db.from("agents").select("id, name").eq("workspace_id", workspaceId);
  const names = new Map(((agents.data ?? []) as { id: string; name: string }[]).map((agent) => [agent.id, agent.name]));
  return {
    approvals: rows.map((row) => ({
      ...row,
      agent_name: names.get(row.agent_id) ?? "Assistant",
      mine: row.owner_user_id === userId,
    })),
  };
}

async function insertApproval(row: Record<string, unknown>): Promise<UseApproval> {
  const saved = await db.from("agent_use_approvals").insert(row).select("*").single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not ask the owner", 500);
  return saved.data as UseApproval;
}

/** Assigning someone else's assistant parks the task until that owner approves. */
export async function approvalForTaskAssignment(input: {
  userId: string;
  workspaceId: string;
  taskId?: string | null;
  boardTaskId?: string | null;
  agent: OwnedAgent;
  title: string;
  instructions: string;
}): Promise<{ needed: boolean; approval: UseApproval | null }> {
  const owner = agentOwnerId(input.agent);
  if (!owner || owner === input.userId) return { needed: false, approval: null };
  const approval = await insertApproval({
    workspace_id: input.workspaceId,
    agent_id: input.agent.id,
    owner_user_id: owner,
    requester_user_id: input.userId,
    kind: "task",
    task_id: input.taskId ?? null,
    board_task_id: input.boardTaskId ?? null,
    title: input.title.slice(0, 200),
    instructions: input.instructions.slice(0, 8000),
    status: "pending",
  });
  return { needed: true, approval };
}

export async function prepareLoopStepApprovals(input: {
  userId: string;
  workspaceId: string;
  loopId: string;
  steps: {
    kind: string;
    title: string;
    instructions: string;
    agent_id: string | null;
    expected_output?: string | null;
    output_spec?: unknown;
  }[];
}): Promise<{ use_approval_status: UseStatus | null; use_approval_id: string | null; approval_fingerprint: string | null }[]> {
  const agentIds = [...new Set(input.steps.map((step) => step.agent_id).filter((id): id is string => Boolean(id)))];
  const owners = new Map<string, string | null>();
  if (agentIds.length) {
    const listed = await db.from("agents").select("id, owner_user_id, created_by").eq("workspace_id", input.workspaceId).in("id", agentIds);
    if (listed.error) throw new HubError(listed.error.message, 500);
    for (const agent of (listed.data ?? []) as { id: string; owner_user_id?: string | null; created_by?: string | null }[]) {
      owners.set(agent.id, agentOwnerId(agent));
    }
  }
  const existing = await db
    .from("agent_use_approvals")
    .select("*")
    .eq("workspace_id", input.workspaceId)
    .eq("loop_id", input.loopId)
    .eq("kind", "loop_step");
  if (existing.error) throw new HubError(existing.error.message, 500);
  const prior = (existing.data ?? []) as UseApproval[];
  const kept = new Set<string>();
  const attached: { use_approval_status: UseStatus | null; use_approval_id: string | null; approval_fingerprint: string | null }[] = [];
  for (const step of input.steps) {
    if (step.kind !== "agent" || !step.agent_id) {
      attached.push({ use_approval_status: null, use_approval_id: null, approval_fingerprint: null });
      continue;
    }
    const owner = owners.get(step.agent_id) ?? null;
    const fingerprint = stepFingerprint(step);
    if (!owner || owner === input.userId) {
      attached.push({ use_approval_status: null, use_approval_id: null, approval_fingerprint: null });
      continue;
    }
    const match = prior.find((row) => row.agent_id === step.agent_id && row.step_fingerprint === fingerprint && (row.status === "approved" || row.status === "pending" || row.status === "declined"));
    if (match) {
      kept.add(match.id);
      attached.push({ use_approval_status: match.status, use_approval_id: match.id, approval_fingerprint: fingerprint });
      continue;
    }
    const approval = await insertApproval({
      workspace_id: input.workspaceId,
      agent_id: step.agent_id,
      owner_user_id: owner,
      requester_user_id: input.userId,
      kind: "loop_step",
      loop_id: input.loopId,
      step_fingerprint: fingerprint,
      title: step.title.slice(0, 200),
      instructions: step.instructions.slice(0, 8000),
      status: "pending",
    });
    kept.add(approval.id);
    attached.push({ use_approval_status: "pending", use_approval_id: approval.id, approval_fingerprint: fingerprint });
  }
  for (const row of prior) {
    if (kept.has(row.id) || row.status === "revoked" || row.status === "declined") continue;
    await db.from("agent_use_approvals").update({ status: "revoked", decided_at: new Date().toISOString() }).eq("id", row.id).eq("workspace_id", input.workspaceId);
  }
  return attached;
}

export function stepIsBlocked(step: { use_approval_status?: string | null }): boolean {
  return step.use_approval_status === "pending" || step.use_approval_status === "declined" || step.use_approval_status === "revoked";
}

export async function decideUseApproval(input: { userId: string; workspaceId: string; approvalId: string; decision: "approved" | "declined" }) {
  await requireMembership(input.userId, input.workspaceId);
  const found = await db.from("agent_use_approvals").select("*").eq("id", input.approvalId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const approval = found.data as UseApproval | null;
  if (!approval) throw new HubError("Not found", 404);
  if (approval.owner_user_id !== input.userId) throw new HubError("Only the assistant's owner can decide this", 403);
  if (approval.status !== "pending") throw new HubError("This request is already decided", 409);
  const now = new Date().toISOString();
  const saved = await db
    .from("agent_use_approvals")
    .update({ status: input.decision, decided_at: now, updated_at: now })
    .eq("id", approval.id)
    .eq("workspace_id", input.workspaceId)
    .select("*")
    .single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not save the decision", 500);
  if (approval.kind === "task" && approval.board_task_id) {
    const boardPatch = input.decision === "approved"
      ? { assignee_agent_id: approval.agent_id, pending_agent_id: approval.agent_id, use_approval_status: "approved", status: "assigned", assignee_user_id: null, claimed_by: null, updated_at: now }
      : { assignee_agent_id: null, pending_agent_id: approval.agent_id, use_approval_status: "declined", status: "inbox", claimed_by: null, updated_at: now };
    await db.from("board_tasks").update(boardPatch).eq("id", approval.board_task_id).eq("workspace_id", input.workspaceId);
  }
  if (approval.kind === "task" && approval.task_id) {
    if (input.decision === "approved") {
      await db
        .from("tasks")
        .update({
          assignee_agent_id: approval.agent_id,
          pending_agent_id: approval.agent_id,
          use_approval_status: "approved",
          status: "queued",
          is_human: false,
          claimed_by: null,
          updated_at: now,
        })
        .eq("id", approval.task_id)
        .eq("workspace_id", input.workspaceId);
    } else {
      await db
        .from("tasks")
        .update({
          assignee_agent_id: null,
          pending_agent_id: approval.agent_id,
          use_approval_status: "declined",
          claimed_by: null,
          updated_at: now,
        })
        .eq("id", approval.task_id)
        .eq("workspace_id", input.workspaceId);
    }
  }
  if (approval.kind === "loop_step") {
    await db
      .from("loop_steps")
      .update({ use_approval_status: input.decision })
      .eq("use_approval_id", approval.id)
      .eq("workspace_id", input.workspaceId);
    if (input.decision === "approved") {
      const { resumeApprovedLoopStep } = await import("./loops.js");
      await resumeApprovedLoopStep(approval.id);
    }
  }
  return saved.data as UseApproval;
}
