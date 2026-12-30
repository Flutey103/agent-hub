import { textSnippet, type ApprovalPerson, type ApprovalView } from "../../shared/approval-display.js";
import { nameFromEmail } from "../../shared/display-name.js";
import { db, HubError } from "./db.js";
import { requireMembership } from "./tenant.js";
import { emitWorkReady } from "./work-ready.js";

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
  const rows = (listed.data ?? []) as {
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
  }[];
  const people = await loadPeople(rows.map((agent) => agentOwnerId(agent) ?? ""));
  return {
    agents: rows.map((agent) => {
      const ownerId = agentOwnerId(agent);
      return {
        id: agent.id,
        name: agent.name,
        slug: agent.slug,
        provider: agent.provider,
        is_active: agent.is_active,
        owner_user_id: ownerId,
        avatar_url: agent.avatar_url,
        icon_key: agent.icon_key,
        capabilities: agent.capabilities,
        owner_name: ownerId ? people.get(ownerId)?.name ?? null : null,
      };
    }),
  };
}

export interface UseApproval {
  id: string;
  workspace_id: string;
  agent_id: string;
  owner_user_id: string;
  requester_user_id: string | null;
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
  decided_at?: string | null;
  decided_by?: string | null;
  decline_reason?: string | null;
  reapproval?: boolean | null;
}

type ListedUser = { id: string; email?: string | null; user_metadata?: Record<string, unknown> | null };

function personName(email: string | null, meta: Record<string, unknown>): string {
  const full = typeof meta.full_name === "string" ? meta.full_name.trim() : "";
  if (full) return full;
  const local = email?.split("@")[0]?.replace(/[._-]+/g, " ").trim();
  if (!local) return "Member";
  return local.replace(/\b\w/g, (letter) => letter.toUpperCase());
}

async function loadPeople(ids: string[]): Promise<Map<string, ApprovalPerson>> {
  const wanted = [...new Set(ids.filter(Boolean))];
  const map = new Map<string, ApprovalPerson>();
  const profiles = wanted.length ? await db.from("profiles").select("user_id, display_name").in("user_id", wanted) : { data: [], error: null };
  const profileName = new Map<string, string>();
  if (!profiles.error) {
    for (const row of (profiles.data ?? []) as { user_id?: string; display_name?: string | null }[]) {
      const name = row.display_name?.trim();
      if (row.user_id && name) profileName.set(row.user_id, name);
    }
  }
  let users: ListedUser[] = [];
  try {
    const listed = await db.auth.admin.listUsers({ page: 1, perPage: 1000 });
    users = (listed.data?.users ?? []) as ListedUser[];
  } catch {
    users = [];
  }
  for (const id of wanted) {
    const user = users.find((row) => row.id === id);
    const meta = user?.user_metadata ?? {};
    const avatar = typeof meta.avatar_url === "string" ? meta.avatar_url : typeof meta.picture === "string" ? meta.picture : null;
    const email = user?.email ?? null;
    map.set(id, { id, name: profileName.get(id) || personName(email, meta) || nameFromEmail(email) || "Member", email, avatar_url: avatar });
  }
  return map;
}

async function rowsByIds(table: string, ids: string[], columns: string): Promise<Record<string, unknown>[]> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return [];
  const listed = await db.from(table).select(columns).in("id", unique);
  if (listed.error) throw new HubError(listed.error.message, 500);
  return (listed.data ?? []) as unknown as Record<string, unknown>[];
}

export async function listUseApprovals(userId: string, workspaceId: string): Promise<{ approvals: ApprovalView[] }> {
  await requireMembership(userId, workspaceId);
  const listed = await db
    .from("agent_use_approvals")
    .select("id, workspace_id, agent_id, owner_user_id, requester_user_id, kind, task_id, board_task_id, loop_id, loop_step_id, step_fingerprint, title, instructions, status, created_at, decided_at, decided_by, decline_reason, reapproval")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false });
  if (listed.error) throw new HubError(listed.error.message, 500);
  const rows = ((listed.data ?? []) as UseApproval[]).filter((row) => row.owner_user_id === userId || row.requester_user_id === userId);
  const [agents, tasks, boards, loops, steps, workspace, memberships, people] = await Promise.all([
    db.from("agents").select("id, name, avatar_url, avatar_source, icon_key").eq("workspace_id", workspaceId),
    rowsByIds("tasks", rows.map((row) => row.task_id ?? ""), "id, title, brief"),
    rowsByIds("board_tasks", rows.map((row) => row.board_task_id ?? ""), "id, title, brief"),
    rowsByIds("loops", rows.map((row) => row.loop_id ?? ""), "id, name"),
    (async () => {
      const loopIds = [...new Set(rows.map((row) => row.loop_id).filter((id): id is string => Boolean(id)))];
      if (!loopIds.length) return [] as Record<string, unknown>[];
      const listedSteps = await db.from("loop_steps").select("id, loop_id, position, title, instructions, use_approval_id").in("loop_id", loopIds);
      if (listedSteps.error) throw new HubError(listedSteps.error.message, 500);
      return (listedSteps.data ?? []) as unknown as Record<string, unknown>[];
    })(),
    db.from("workspaces").select("id, name").eq("id", workspaceId).maybeSingle(),
    db.from("workspace_members").select("workspace_id").eq("user_id", userId),
    loadPeople(rows.flatMap((row) => [row.requester_user_id, row.owner_user_id, row.decided_by].filter((id): id is string => Boolean(id)))),
  ]);
  if (agents.error) throw new HubError(agents.error.message, 500);
  if (workspace.error) throw new HubError(workspace.error.message, 500);
  if (memberships.error) throw new HubError(memberships.error.message, 500);
  const agentById = new Map(((agents.data ?? []) as { id: string; name: string; avatar_url?: string | null; icon_key?: string | null; avatar_source?: string | null }[]).map((agent) => [agent.id, agent]));
  const taskById = new Map([...tasks, ...boards].map((row) => [String(row.id), row]));
  const loopById = new Map(loops.map((row) => [String(row.id), row]));
  const stepByApproval = new Map<string, Record<string, unknown>>();
  for (const step of steps) {
    if (typeof step.use_approval_id === "string") stepByApproval.set(step.use_approval_id, step);
    stepByApproval.set(`step:${String(step.id)}`, step);
  }
  const workspaceName = (workspace.data as { name?: string } | null)?.name ?? null;
  const showWorkspace = new Set(((memberships.data ?? []) as { workspace_id: string }[]).map((row) => row.workspace_id)).size > 1;
  const person = (id: string) => people.get(id) ?? { id, name: "Member", email: null, avatar_url: null };
  const approvals = rows
    .map((row) => presentApproval(row, { userId, agentById, taskById, loopById, stepByApproval, workspaceName, showWorkspace, person }))
    .sort((left, right) => new Date(right.requested_at).getTime() - new Date(left.requested_at).getTime());
  return { approvals };
}

function presentApproval(
  row: UseApproval,
  context: {
    userId: string;
    agentById: Map<string, { id: string; name: string; avatar_url?: string | null; icon_key?: string | null; avatar_source?: string | null }>;
    taskById: Map<string, Record<string, unknown>>;
    loopById: Map<string, Record<string, unknown>>;
    stepByApproval: Map<string, Record<string, unknown>>;
    workspaceName: string | null;
    showWorkspace: boolean;
    person: (id: string) => ApprovalPerson;
  },
): ApprovalView {
  const agent = context.agentById.get(row.agent_id);
  const taskRow = context.taskById.get(row.task_id ?? "") ?? context.taskById.get(row.board_task_id ?? "");
  const loopRow = row.loop_id ? context.loopById.get(row.loop_id) : undefined;
  const step = context.stepByApproval.get(row.id) ?? (row.loop_step_id ? context.stepByApproval.get(`step:${row.loop_step_id}`) : undefined);
  const brief = typeof taskRow?.brief === "string" ? taskRow.brief : row.instructions;
  const stepInstructions = typeof step?.instructions === "string" ? step.instructions : row.instructions;
  const position = typeof step?.position === "number" ? step.position : null;
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    title: row.title,
    instructions: row.instructions,
    mine: row.owner_user_id === context.userId,
    requested_at: row.created_at,
    decided_at: row.decided_at ?? null,
    decline_reason: row.decline_reason ?? null,
    reapproval: row.reapproval === true,
    workspace_name: context.workspaceName,
    show_workspace: context.showWorkspace,
    requester: row.requester_user_id
      ? context.person(row.requester_user_id)
      : { id: "", name: "Deleted user", email: null, avatar_url: null },
    owner: context.person(row.owner_user_id),
    decider: row.decided_by ? context.person(row.decided_by) : null,
    agent: {
      id: row.agent_id,
      name: agent?.name ?? "Assistant",
      avatar_url: agent?.avatar_url ?? null,
      icon_key: agent?.icon_key ?? null,
      avatar_source: agent?.avatar_source ?? null,
    },
    agent_name: agent?.name ?? "Assistant",
    task: row.kind === "task"
      ? {
          id: row.task_id ?? row.board_task_id ?? row.id,
          title: typeof taskRow?.title === "string" ? taskRow.title : row.title,
          brief: textSnippet(brief),
        }
      : null,
    loop: row.kind === "loop_step"
      ? {
          id: row.loop_id ?? "",
          name: typeof loopRow?.name === "string" ? loopRow.name : row.title,
          step_number: position == null ? null : position + 1,
          step_title: typeof step?.title === "string" ? step.title : row.title,
          instructions: textSnippet(stepInstructions),
        }
      : null,
    requester_user_id: row.requester_user_id,
    owner_user_id: row.owner_user_id,
  };
}

async function insertApproval(row: Record<string, unknown>): Promise<UseApproval> {
  const now = new Date().toISOString();
  const saved = await db.from("agent_use_approvals").insert({ created_at: now, updated_at: now, reapproval: false, ...row }).select("*").single();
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
      reapproval: prior.some((row) => row.agent_id === step.agent_id),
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

export async function decideUseApproval(input: { userId: string; workspaceId: string; approvalId: string; decision: "approved" | "declined"; reason?: string | null }) {
  await requireMembership(input.userId, input.workspaceId);
  const found = await db.from("agent_use_approvals").select("*").eq("id", input.approvalId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const approval = found.data as UseApproval | null;
  if (!approval) throw new HubError("Not found", 404);
  if (approval.owner_user_id !== input.userId) throw new HubError("Only the assistant's owner can decide this", 403);
  if (approval.status !== "pending") throw new HubError("This request is already decided", 409);
  const reason = input.reason?.trim() ?? "";
  if (reason.length > 500) throw new HubError("Keep the decline reason to 500 characters", 400);
  const now = new Date().toISOString();
  const saved = await db
    .from("agent_use_approvals")
    .update({
      status: input.decision,
      decided_at: now,
      decided_by: input.userId,
      decline_reason: input.decision === "declined" && reason ? reason : null,
      updated_at: now,
    })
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
      emitWorkReady({ workspaceId: input.workspaceId, agentId: approval.agent_id, reason: "assigned", taskId: approval.task_id });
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
