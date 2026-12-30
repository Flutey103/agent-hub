/**
 * The hub verbs. Every transport (MCP, REST, headless runner) calls these.
 * The service role bypasses RLS, so every read and write is filtered by the
 * acting agent's workspace.
 */
import { expireBoardLeases } from "./board.js";
import { discardUnreadyImageSelects, sweepUnreadyImageUploads } from "./loop-image-selects.js";
import { db, HubError, must } from "./db.js";
import { env } from "./env.js";
import { noteToolCall } from "./check-ins.js";
import { storeCapabilityReport } from "./capability-sync.js";
import { recordAgentCompletion } from "./completion.js";
import { requestAssistantWork } from "./task-requests.js";
import { logosForClaim } from "./design-systems.js";
import { appendRecordedFact, approvedKnowledge, knowledgeForClaim } from "./knowledge.js";
import { upsertDesignSystem } from "./design-systems.js";
import { noteLoopPickup } from "./loop-service.js";
import { advanceLoop, assertLoopOutput, assertLoopTaskClaimable, failLastLoopStep, loadLoop, loadLoopRun, loopClaimExtras, startDueLoops } from "./loops.js";
import { cleanInboxSummary } from "../../shared/inbox-summary.js";
import { OUTPUT_EXPECTATION, asKind, withCurrentImageSelectBrief } from "../../shared/loop-output.js";
import { IMAGE_SELECT_UPLOAD_GUIDANCE } from "../../shared/response-types.js";
import { taskReturnExpectation } from "../../shared/task-return.js";
import { agentOwnerId } from "./agent-ownership.js";
import { assertAgentCanSeeTask, ownerIdForAgent, visibleTaskIds } from "./task-audience.js";
import { emitWorkReady } from "./work-ready.js";
import type { Agent, Artifact, Task } from "./types.js";

function workspaceOf(agent: Agent): string {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  return agent.workspace_id;
}

export async function logActivity(
  workspaceId: string,
  agentId: string | null,
  taskId: string | null,
  event: string,
  detail: Record<string, unknown> = {},
) {
  await db.from("activity").insert({ workspace_id: workspaceId, agent_id: agentId, task_id: taskId, event, detail });
}

async function latestArtifactsByIds(workspaceId: string, ids: string[]): Promise<Artifact[]> {
  if (!ids.length) return [];
  const { data, error } = await db.from("artifacts").select("*").eq("workspace_id", workspaceId).in("id", ids);
  if (error) throw new HubError(error.message, 500);
  return (data ?? []) as Artifact[];
}

export async function latestArtifactByKey(key: string, workspaceId: string, version?: number): Promise<Artifact | null> {
  let q = db.from("artifacts").select("*").eq("workspace_id", workspaceId).eq("key", key);
  q = version ? q.eq("version", version) : q.order("version", { ascending: false }).limit(1);
  const { data, error } = await q.maybeSingle();
  if (error) throw new HubError(error.message, 500);
  return (data as Artifact | null) ?? null;
}

async function getTaskOwned(agent: Agent, taskId: string): Promise<Task> {
  const workspaceId = workspaceOf(agent);
  const task = must(
    await db.from("tasks").select("*").eq("id", taskId).eq("workspace_id", workspaceId).maybeSingle(),
    "Task",
  ) as Task;
  if (task.workspace_id !== workspaceId || task.claimed_by !== agent.id) throw new HubError("You have not claimed this task", 403);
  return task;
}

async function taskInWorkspace(taskId: string, workspaceId: string): Promise<void> {
  const { data, error } = await db.from("tasks").select("id").eq("id", taskId).eq("workspace_id", workspaceId).maybeSingle();
  if (error) throw new HubError(error.message, 500);
  if (!data) throw new HubError("Task not found", 404);
}

// ---------------------------------------------------------------------------

async function sweepExpiredLeases(opts: { images?: boolean } = {}): Promise<void> {
  const expired = await db.rpc("expire_leases");
  if (expired.error && !String(expired.error.message).includes("unknown rpc")) {
    console.error(JSON.stringify({ message: "lease expiry failed", error: expired.error.message }));
  }
  if (opts.images !== false) {
    try {
      await expireBoardLeases();
    } catch (error) {
      console.error(JSON.stringify({ message: "board lease expiry failed", error: error instanceof Error ? error.message : String(error) }));
    }
  }
  if (opts.images === false) return;
  try {
    await sweepUnreadyImageUploads();
  } catch (error) {
    console.error(JSON.stringify({ message: "image upload cleanup failed", error: error instanceof Error ? error.message : String(error) }));
  }
}

function abandonedClaimNotice(count: number | undefined, at: string | null | undefined) {
  const times = count ?? 0;
  if (!times) return {};
  const when = at ? new Date(at).toISOString() : "an earlier check-in";
  const label = times === 1 ? "1 time" : `${times} times`;
  return {
    abandoned: true as const,
    abandoned_count: times,
    message: `You claimed this task at ${when} but didn't complete or release it (abandoned ${label}). Finish it this check-in, or call release_task with a reason if you can't.`,
  };
}

async function withoutArchivedLoops(tasks: Task[]): Promise<Task[]> {
  const runIds = [...new Set(tasks.map((task) => task.loop_run_id).filter((id): id is string => Boolean(id)))];
  if (!runIds.length) return tasks;
  const runs = await db.from("loop_runs").select("id, loop_id").in("id", runIds);
  if (runs.error) return tasks;
  const loopIds = [...new Set(((runs.data ?? []) as { loop_id: string }[]).map((run) => run.loop_id))];
  if (!loopIds.length) return tasks;
  const loops = await db.from("loops").select("id, archived_at").in("id", loopIds);
  if (loops.error) return tasks;
  const hidden = new Set(((loops.data ?? []) as { id: string; archived_at?: string | null }[]).filter((loop) => loop.archived_at).map((loop) => loop.id));
  if (!hidden.size) return tasks;
  const hiddenRuns = new Set(((runs.data ?? []) as { id: string; loop_id: string }[]).filter((run) => hidden.has(run.loop_id)).map((run) => run.id));
  return tasks.filter((task) => !task.loop_run_id || !hiddenRuns.has(task.loop_run_id));
}

async function assertLoopNotArchived(workspaceId: string, loopRunId: string | null): Promise<void> {
  if (!loopRunId) return;
  const run = await loadLoopRun(workspaceId, loopRunId);
  if (!run) return;
  const loop = await loadLoop(workspaceId, run.loop_id);
  if (loop?.archived_at) throw new HubError("This loop was deleted", 404);
}

export async function listMyTasks(agent: Agent, opts: { include_claimed?: boolean } = {}) {
  await noteToolCall(agent, "list_my_tasks");
  await sweepExpiredLeases();
  const workspaceId = workspaceOf(agent);
  try {
    await startDueLoops(workspaceId);
  } catch (error) {
    console.error(JSON.stringify({ message: "due loop check failed", error: error instanceof Error ? error.message : String(error) }));
  }
  const { data, error } = await db.rpc("tasks_for_agent", { p_agent_id: agent.id });
  if (error) throw new HubError(error.message, 500);
  const openRuns = await db.from("loop_runs").select("id, started_at").eq("workspace_id", workspaceId).eq("status", "running").order("started_at");
  if (openRuns.error) throw new HubError(openRuns.error.message, 500);
  const openRunIds = new Set(((openRuns.data ?? []) as { id: string }[]).map((run) => run.id));
  const runStarted = new Map(((openRuns.data ?? []) as { id: string; started_at?: string }[]).map((run) => [run.id, run.started_at ?? ""]));
  const visible = await withoutArchivedLoops(((data ?? []) as Task[]).filter((task) => {
    if (task.workspace_id !== workspaceId) return false;
    if (task.archived_at) return false;
    if (task.is_human) return false;
    if (task.review_mode === "approval" && (task.status === "awaiting_human" || task.status === "in_review")) return false;
    if (task.loop_run_id && !openRunIds.has(task.loop_run_id)) return false;
    if (task.use_approval_status === "pending" || task.use_approval_status === "declined") return false;
    if (task.pending_agent_id && task.use_approval_status !== "approved") return false;
    if (task.dedupe_key && !task.assignee_agent_id && task.status === "queued") return false;
    if (task.owner_scope_user_id && task.assignee_agent_id !== agent.id && task.owner_scope_user_id !== agent.created_by) return false;
    return true;
  }));
  const tasks = visible;
  const filtered = opts.include_claimed === false ? tasks.filter((t) => t.status === "queued") : tasks;
  const queue = [];
  for (const t of filtered) {
    const responseType = t.expected_output ?? "brief";
    const item = {
      id: t.id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      capability: t.assignee_capability,
      due_at: t.due_at,
      lease_expires_at: t.lease_expires_at,
      brief_preview: taskListPreview(agentFacingBrief(t), t.expected_output, Boolean(t.loop_run_id)),
      instructions: agentFacingBrief(t),
      expected_output: t.expected_output ?? null,
      response_type: responseType,
      output_spec: t.output_spec ?? null,
      kind: t.system_kind ? t.system_kind : t.loop_run_id ? ("loop_step" as const) : t.parent_task_id && t.request_id ? ("review" as const) : ("queue" as const),
      step_index: t.stage_index,
      loop_run_id: t.loop_run_id,
      requested_by: t.requested_by_user_id || t.requested_by_agent_id ? { user_id: t.requested_by_user_id ?? null, agent_id: t.requested_by_agent_id ?? null } : null,
      ...abandonedClaimNotice(t.abandoned_count, t.last_abandoned_at),
    };
    if (!t.loop_run_id) {
      queue.push(item);
      continue;
    }
    const extra = await loopClaimExtras(t);
    queue.push(extra ? { ...item, ...extra } : item);
  }
  queue.sort((left, right) => {
    const leftAbandoned = "abandoned" in left && left.abandoned ? 0 : 1;
    const rightAbandoned = "abandoned" in right && right.abandoned ? 0 : 1;
    if (leftAbandoned !== rightAbandoned) return leftAbandoned - rightAbandoned;
    if (left.kind !== "loop_step" || right.kind !== "loop_step") return 0;
    const started = (runStarted.get(left.loop_run_id ?? "") ?? "").localeCompare(runStarted.get(right.loop_run_id ?? "") ?? "");
    if (started !== 0) return started;
    return (left.step_index ?? 0) - (right.step_index ?? 0);
  });
  return queue;
}

async function assertOldestLoopStep(agent: Agent, taskId: string, knownRunId?: string | null) {
  const workspaceId = workspaceOf(agent);
  let loopRunId = knownRunId;
  if (loopRunId === undefined) {
    const loaded = await db.from("tasks").select("loop_run_id").eq("id", taskId).eq("workspace_id", workspaceId).maybeSingle();
    if (loaded.error) throw new HubError(loaded.error.message, 500);
    loopRunId = (loaded.data as { loop_run_id?: string | null } | null)?.loop_run_id;
  }
  if (!loopRunId) return;
  const current = await loadLoopRun(workspaceId, loopRunId);
  if (!current) return;
  const siblings = await db.from("loop_runs").select("id, started_at").eq("loop_id", current.loop_id).eq("workspace_id", workspaceId).eq("status", "running");
  if (siblings.error) throw new HubError(siblings.error.message, 500);
  const older = ((siblings.data ?? []) as { id: string; started_at?: string }[]).filter((item) => item.id !== current.id && (item.started_at ?? "") < (current.started_at ?? ""));
  if (!older.length) return;
  const tasks = await db.from("tasks").select("status, assignee_agent_id").eq("workspace_id", workspaceId).in("loop_run_id", older.map((item) => item.id));
  if (tasks.error) throw new HubError(tasks.error.message, 500);
  const waiting = ((tasks.data ?? []) as { status: string; assignee_agent_id: string | null }[]).some((item) => item.status === "queued" && (!item.assignee_agent_id || item.assignee_agent_id === agent.id));
  if (waiting) throw new HubError("An earlier run of this loop is still waiting", 409);
}

export async function claimTask(agent: Agent, input: { task_id: string; lease_minutes?: number }) {
  await sweepExpiredLeases({ images: false });
  const workspaceId = workspaceOf(agent);
  const loaded = await db.from("tasks").select("*").eq("id", input.task_id).eq("workspace_id", workspaceId).maybeSingle();
  if (loaded.error) throw new HubError(loaded.error.message, 500);
  const current = loaded.data as Task | null;
  if (!current) {
    throw new HubError("Task is not available to claim (already claimed, not yet scheduled, or outside your capabilities)", 409);
  }
  await assertLoopTaskClaimable(workspaceId, input.task_id, current.loop_run_id);
  await assertOldestLoopStep(agent, input.task_id, current.loop_run_id);
  const approval = current;
  if (approval?.is_human || (approval?.review_mode === "approval" && (approval.status === "awaiting_human" || approval.status === "in_review"))) {
    throw new HubError("Task is not available to claim (already claimed, not yet scheduled, or outside your capabilities)", 409);
  }
  if (approval && (approval.use_approval_status === "pending" || approval.use_approval_status === "declined" || (approval.pending_agent_id && approval.use_approval_status !== "approved"))) {
    throw new HubError("Task is not available to claim (already claimed, not yet scheduled, or outside your capabilities)", 409);
  }
  const owner = agentOwnerId(agent);
  if (approval?.owner_scope_user_id && approval.assignee_agent_id !== agent.id && approval.owner_scope_user_id !== owner) {
    throw new HubError("Task is not available to claim (already claimed, not yet scheduled, or outside your capabilities)", 409);
  }
  const lease = input.lease_minutes ?? env.defaultLeaseMinutes;
  const { data, error } = await db.rpc("claim_task", { p_task_id: input.task_id, p_agent_id: agent.id, p_lease_minutes: lease });
  if (error) throw new HubError(error.message, 500);
  const task = data as Task | null;
  if (!task?.id) {
    throw new HubError("Task is not available to claim (already claimed, not yet scheduled, or outside your capabilities)", 409);
  }
  if (task.workspace_id !== workspaceId || task.archived_at) {
    throw new HubError("Task is not available to claim (already claimed, not yet scheduled, or outside your capabilities)", 409);
  }
  await assertLoopNotArchived(workspaceId, task.loop_run_id);
  if (task.loop_run_id) await noteLoopPickup(agent, task);
  const inputs = await latestArtifactsByIds(workspaceId, task.input_artifact_ids);
  const parent = task.parent_task_id
    ? ((
        await db
          .from("tasks")
          .select("id,title,brief,acceptance_criteria,result_summary")
          .eq("id", task.parent_task_id)
          .eq("workspace_id", workspaceId)
          .maybeSingle()
      ).data as Partial<Task> | null)
    : null;
  const knowledge = await knowledgeForClaim({
    workspaceId,
    taskId: task.id,
    loopRunId: task.loop_run_id,
    stageIndex: task.stage_index,
    viewerId: agent.owner_user_id || agent.created_by,
  });
  const brief = agentFacingBrief(task);
  const design = await logosForClaim(workspaceId, { title: task.title, brief, systemKind: task.system_kind });
  const built = {
    task: {
      id: task.id,
      title: task.title,
      brief,
      acceptance_criteria: task.acceptance_criteria,
      priority: task.priority,
      due_at: task.due_at,
      lease_expires_at: task.lease_expires_at,
      review_by_capability: task.review_by_capability,
      parent_task: parent,
      kind: task.system_kind ? task.system_kind : task.loop_run_id ? ("loop_step" as const) : ("queue" as const),
      expected_output: task.expected_output ?? null,
      output_spec: task.output_spec ?? null,
      ...abandonedClaimNotice(task.abandoned_count, task.last_abandoned_at),
    },
    inputs: inputs.map((a) => ({ id: a.id, key: a.key, version: a.version, title: a.title, kind: a.kind, content: a.content, metadata: a.metadata })),
    instructions:
      "Do the work described in brief. Read knowledge.required before you start. That includes General sections set to always include. knowledge.available can be opened with read_knowledge. Save any output with put_artifact (pass task_id so it is attached). record_fact stores a fact and adds it to the General section Recorded facts. Finish with complete_task including a handoff note. Call release_task with a reason if you cannot do it. Every claimed task must end in complete_task, submit_for_approval, or release_task before this check-in ends. Do not hand the work off to another environment mid-task.",
    knowledge,
  };
  if (task.system_kind === "system_capability_sync") {
    return attachDesign({
      ...built,
      instructions: "Call report_capabilities with this task_id and the JSON catalogue described in the brief. That marks the task done. complete_task accepts the same JSON as the summary if report_capabilities is unavailable.",
    }, design);
  }
  if (task.system_kind === "system_health_check") {
    return attachDesign({ ...built, instructions: "Reply with complete_task and a short summary of what you can reach." }, design);
  }
  if (task.system_kind === "design_system_build") {
    return attachDesign({
      ...built,
      instructions: "This is a design_system_build task. Write the draft with put_design_tokens, put_design_asset, put_design_card, put_design_component, put_design_screen, and put_design_guide. Static HTML only: scripts are rejected. Then call submit_design_build. Colour and type tokens are required, and every component needs a usage note and a preview. Do not call upsert_design_system. complete_task does not publish this draft. The person approves it before it can become the default.",
    }, design);
  }
  if (task.system_kind === "design_system_share") {
    return attachDesign({
      ...built,
      instructions: "Call upsert_design_system with this task_id and the design token JSON in the brief. That stores a version and marks the task done. complete_task accepts the same JSON as the summary if upsert_design_system is unavailable. If you have logo files, call upload_design_logo once per variant with a name, a short description, and use instructions. Do not put image bytes in the token JSON.",
    }, design);
  }
  if (!task.loop_run_id) {
    const kind = asKind(task.expected_output);
    const expectation = taskReturnExpectation(kind);
    return attachDesign({
      ...built,
      task: { ...built.task, response_type: kind, instructions: brief },
      instructions: kind === "brief"
        ? built.instructions
        : kind === "image_selects"
          ? `${expectation}\n\nBrief:\n${brief}\n\nDo the work described in brief. Read knowledge.required before you start. That includes General sections set to always include. knowledge.available can be opened with read_knowledge. Send the image selects with put_task_image_selects. ${IMAGE_SELECT_UPLOAD_GUIDANCE} Every claimed task must end in complete_task, submit_for_approval, or release_task before this check-in ends. Do not hand the work off to another environment mid-task.`
          : `${expectation}\n\nBrief:\n${brief}\n\n${built.instructions}`,
    }, design);
  }
  const loop = await loopClaimExtras(task);
  if (!loop) return attachDesign(built, design);
  const loopDesign = loop.design_system_id && loop.design_system_id !== design.system?.id
    ? await logosForClaim(workspaceId, { title: task.title, brief, systemKind: task.system_kind }, loop.design_system_id)
    : design;
  return attachDesign({
    task: {
      ...built.task,
      kind: "loop_step" as const,
      step_index: loop.step_index,
      instructions: loop.instructions,
      next_is_approval: loop.next_is_approval,
      completion_mode: loop.completion_mode,
      earlier: loop.earlier,
      files: loop.files,
      comments: loop.comments,
      open_comments: loop.open_comments,
      rework_notes: loop.rework_notes,
      rework_count: loop.rework_count,
      previous_output: loop.previous_output,
      accepted_contacts: loop.accepted_contacts,
      approved_emails: loop.approved_emails,
    },
    inputs: built.inputs,
    instructions: loop.approved_emails?.length
      ? "The approved email drafts in approved_emails, and in previous_output.emails when this step follows them, are ready to send. Send each one from your own connected Gmail or Outlook account. Use the approved to, cc, subject, body, and thread reference exactly. Agent Hub does not send email. Then call record_email_send with sent or failed. Never send a draft that is not in that approved list."
      : loop.previous_output?.contacts?.length
      ? "The accepted contacts in previous_output.contacts and accepted_contacts are the input for this step. Add them as leads, then call record_contact_outcome for each one with done or failed and a note. Read knowledge.required, then finish with complete_task."
      : loop.previous_output?.items?.length
      ? "The picked items in previous_output, and the same list in the brief and instructions, are the input for this step. Each item may include images with a signed url and alt text. Use those images. Do not redo items that were not picked. Read knowledge.required, then finish with complete_task or submit_for_approval. Call release_task with a reason if you cannot do it."
      : asKind(task.expected_output) === "image_selects"
      ? `This is a loop step. Read knowledge.required, the instructions, earlier steps, files, comments (open ones are flagged), and any rework note. Send the image selects with put_loop_image_selects. ${IMAGE_SELECT_UPLOAD_GUIDANCE}`
      : loop.next_is_approval
      ? "This is a loop step. Read knowledge.required, the instructions, earlier steps, files, comments (open ones are flagged), and any rework note. Save files with put_loop_file. The next step is a person's approval: call submit_for_approval with a summary they can read."
      : loop.completion_mode === "progress"
      ? "This is a loop step set to just complete and progress. Read knowledge.required, the instructions, earlier steps, files, comments (open ones are flagged), and any rework note. Save files with put_loop_file. Finish with complete_task. The loop moves on. Nobody is asked to read or approve this step."
      : "This is a loop step. Read knowledge.required, the instructions, earlier steps, files, comments (open ones are flagged), and any rework note. Save files with put_loop_file. Finish with complete_task. The summary is given to the next step.",
    knowledge,
  }, loopDesign);
}

function readInboxSummary(value: unknown): string | null {
  try {
    return cleanInboxSummary(value);
  } catch (error) {
    throw new HubError(error instanceof Error ? error.message : "The inbox summary is not valid", 400);
  }
}

function agentFacingBrief(task: { brief: string; expected_output?: string | null; loop_run_id?: string | null }): string {
  return withCurrentImageSelectBrief(task.brief, task.expected_output, Boolean(task.loop_run_id));
}

function taskListPreview(brief: string, expected: string | null | undefined, loop: boolean): string {
  if (!loop && asKind(expected) !== "brief" && !brief.includes("Expected output:")) {
    return `${taskReturnExpectation(asKind(expected))}\n${brief}`.slice(0, 800);
  }
  return briefPreview(brief, expected);
}

function briefPreview(brief: string, expected?: string | null): string {
  const text = expected && !brief.includes("Expected output:") ? `${OUTPUT_EXPECTATION[asKind(expected)]}\n${brief}` : brief;
  const marker = "Previous output:";
  const at = text.indexOf(marker);
  if (at === -1) return text.slice(0, 240);
  return `${text.slice(0, 160).trim()}\n\n${text.slice(at)}`.slice(0, 4000);
}

function attachDesign<T extends { instructions: string }>(payload: T, design: Awaited<ReturnType<typeof logosForClaim>>): T & { design: Awaited<ReturnType<typeof logosForClaim>> } {
  if (!design.logos.length) return { ...payload, design };
  return { ...payload, design, instructions: `${payload.instructions} ${design.note}` };
}

export async function releaseTask(agent: Agent, input: { task_id: string; reason?: string }) {
  const workspaceId = workspaceOf(agent);
  const existing = await db.from("tasks").select("id").eq("id", input.task_id).eq("workspace_id", workspaceId).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  if (!existing.data) throw new HubError("Task not found. Old board tasks are copied into tasks by the unify migration.", 404);
  const task = await getTaskOwned(agent, input.task_id);
  if (task.status !== "claimed") throw new HubError(`Task is ${task.status}, not claimed`, 409);
  const { error } = await db
    .from("tasks")
    .update({ status: "queued", claimed_by: null, lease_expires_at: null, last_release_reason: input.reason?.trim() || null })
    .eq("id", task.id)
    .eq("workspace_id", task.workspace_id);
  if (error) throw new HubError(error.message, 500);
  await discardUnreadyImageSelects(task.workspace_id, task.id);
  await logActivity(task.workspace_id, agent.id, task.id, "released", { reason: input.reason ?? null });
  return { ok: true, task_id: task.id, status: "queued" };
}

export async function getArtifact(agent: Agent, input: { id?: string; key?: string; version?: number }) {
  const workspaceId = workspaceOf(agent);
  let artifact: Artifact | null = null;
  if (input.id) {
    artifact = must(
      await db.from("artifacts").select("*").eq("id", input.id).eq("workspace_id", workspaceId).maybeSingle(),
      "Artifact",
    ) as Artifact;
  } else if (input.key) {
    artifact = await latestArtifactByKey(input.key, workspaceId, input.version);
    if (!artifact) throw new HubError(`No artifact with key ${input.key}`, 404);
  } else {
    throw new HubError("Provide id or key");
  }
  if (artifact.workspace_id !== workspaceId) throw new HubError("Artifact not found", 404);
  await assertArtifactVisible(agent, artifact);
  return artifact;
}

async function assertArtifactVisible(agent: Agent, artifact: Artifact): Promise<void> {
  if (!artifact.task_id) return;
  if (artifact.created_by_agent === agent.id) return;
  try {
    await assertAgentCanSeeTask(agent, workspaceOf(agent), artifact.task_id);
  } catch (error) {
    if (error instanceof HubError && (error.status === 404 || error.status === 403)) throw new HubError("Artifact not found", 404);
    throw error;
  }
}

export async function putArtifact(
  agent: Agent,
  input: { key: string; title: string; content: string; kind?: Artifact["kind"]; metadata?: Record<string, unknown>; task_id?: string },
) {
  const workspaceId = workspaceOf(agent);
  if (input.task_id) await getTaskOwned(agent, input.task_id);
  const latest = await latestArtifactByKey(input.key, workspaceId);
  const version = (latest?.version ?? 0) + 1;
  const row = {
    workspace_id: workspaceId,
    key: input.key,
    version,
    title: input.title,
    kind: input.kind ?? "markdown",
    content: input.content,
    metadata: input.metadata ?? {},
    created_by_agent: agent.id,
    task_id: input.task_id ?? null,
  };
  const artifact = must(await db.from("artifacts").insert(row).select("*").single(), "Artifact insert") as Artifact;
  if (input.task_id) {
    const task = await getTaskOwned(agent, input.task_id);
    await db
      .from("tasks")
      .update({ output_artifact_ids: [...task.output_artifact_ids, artifact.id] })
      .eq("id", task.id)
      .eq("workspace_id", workspaceId);
  }
  await logActivity(workspaceId, agent.id, input.task_id ?? null, "artifact_saved", { key: artifact.key, version, title: artifact.title });
  return { id: artifact.id, key: artifact.key, version: artifact.version, title: artifact.title };
}

export async function completeTask(
  agent: Agent,
  input: {
    task_id: string;
    summary: string;
    decisions?: string[];
    open_questions?: string[];
    suggested_next?: string;
    outcome?: "done" | "failed";
    verdict?: "approved" | "changes_requested";
    inbox_summary?: string | null;
  },
) {
  const workspaceId = workspaceOf(agent);
  const existing = await db.from("tasks").select("id").eq("id", input.task_id).eq("workspace_id", workspaceId).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  if (!existing.data) throw new HubError("Task not found. Old board tasks are copied into tasks by the unify migration.", 404);
  const task = await getTaskOwned(agent, input.task_id);
  if (task.status !== "claimed") throw new HubError(`Task is ${task.status}, not claimed`, 409);
  const inboxNote = readInboxSummary(input.inbox_summary);
  if (inboxNote) {
    const noted = await db.from("tasks").update({ inbox_summary: inboxNote }).eq("id", task.id).eq("workspace_id", workspaceId);
    if (noted.error) throw new HubError(noted.error.message, 500);
  }
  if ((input.outcome ?? "done") !== "failed" && task.loop_run_id) await assertLoopOutput(task, input.summary);
  if (task.system_kind === "system_capability_sync") {
    let raw: unknown = input.summary;
    try {
      raw = JSON.parse(input.summary);
    } catch {
      throw new HubError("This sync needs the JSON catalogue. Call report_capabilities, or pass that JSON as the complete_task summary.", 400);
    }
    return storeCapabilityReport(agent, task.id, raw);
  }
  if (task.system_kind === "design_system_build") {
    throw new HubError("This draft is submitted with submit_design_build, not complete_task.", 409);
  }
  if (task.system_kind === "design_system_share") {
    let raw: unknown = input.summary;
    try {
      raw = JSON.parse(input.summary);
    } catch {
      throw new HubError("This share needs the design token JSON. Call upsert_design_system, or pass that JSON as the complete_task summary.", 400);
    }
    return upsertDesignSystem(agent, { taskId: task.id, payload: raw });
  }

  await db.from("handoff_notes").insert({
    workspace_id: workspaceId,
    task_id: task.id,
    agent_id: agent.id,
    summary: input.summary,
    decisions: input.decisions ?? [],
    open_questions: input.open_questions ?? [],
    suggested_next: input.suggested_next ?? null,
  });

  const outcome = input.outcome ?? "done";
  const now = new Date().toISOString();
  const questions = (input.open_questions ?? []).map((question) => question.trim()).filter(Boolean);
  const resultText = questions.length ? `${input.summary}\n\nOpen questions:\n${questions.map((question) => `- ${question}`).join("\n")}` : input.summary;

  if (outcome === "failed") {
    if (task.loop_run_id && (await failLastLoopStep(task, input.summary))) {
      return { ok: true, task_id: task.id, status: "failed" };
    }
    await db
      .from("tasks")
      .update({ status: "awaiting_human", claimed_by: null, lease_expires_at: null, result_summary: resultText })
      .eq("id", task.id)
      .eq("workspace_id", workspaceId);
    await logActivity(workspaceId, agent.id, task.id, "failed", { summary: input.summary });
    return { ok: true, task_id: task.id, status: "awaiting_human" };
  }

  if (task.request_id && task.requested_by_agent_id && !task.parent_task_id) {
    await db
      .from("tasks")
      .update({ status: "in_review", claimed_by: null, lease_expires_at: null, result_summary: resultText })
      .eq("id", task.id)
      .eq("workspace_id", workspaceId);
    await db.from("tasks").insert({
      workspace_id: workspaceId,
      title: `Review: ${task.title}`,
      brief: `Review this work for the person who asked you to request it.\n\nBrief:\n${task.brief}\n\nResult:\n${resultText}\n\nComplete this task with verdict "approved" or "changes_requested". After two rounds of changes, it goes to your owner.`,
      acceptance_criteria: "A clear verdict.",
      priority: task.priority,
      assignee_agent_id: task.requested_by_agent_id,
      parent_task_id: task.id,
      request_id: task.request_id,
      requested_by_user_id: task.requested_by_user_id ?? null,
      requested_by_agent_id: task.requested_by_agent_id,
      input_artifact_ids: task.output_artifact_ids,
      created_by_agent: agent.id,
      status: "queued",
      is_human: false,
    });
    await logActivity(workspaceId, agent.id, task.id, "sent_for_review", { requested_by_agent_id: task.requested_by_agent_id });
    emitWorkReady({ workspaceId, agentId: task.requested_by_agent_id, reason: "review", taskId: task.id });
    return { ok: true, task_id: task.id, status: "in_review" };
  }

  if (task.requires_review && !task.parent_task_id && !task.request_id) {
    await db
      .from("tasks")
      .update({
        status: "in_review",
        claimed_by: null,
        lease_expires_at: null,
        result_summary: resultText,
        completed_by_agent_id: agent.id,
      })
      .eq("id", task.id)
      .eq("workspace_id", workspaceId);
    await logActivity(workspaceId, agent.id, task.id, "sent_for_review", { requires_review: true });
    return { ok: true, task_id: task.id, status: "in_review" };
  }

  if (task.review_by_capability && !task.requires_review && !task.parent_task_id && !task.request_id) {
    await db
      .from("tasks")
      .update({ status: "in_review", claimed_by: null, lease_expires_at: null, result_summary: input.summary })
      .eq("id", task.id)
      .eq("workspace_id", workspaceId);
    await db.from("tasks").insert({
      workspace_id: workspaceId,
      title: `Review: ${task.title}`,
      brief: `Review the outputs of the parent task against its acceptance criteria.\n\nParent brief:\n${task.brief}\n\nAcceptance criteria:\n${task.acceptance_criteria ?? "(none given)"}\n\nComplete this task with verdict "approved" or "changes_requested". If changes are requested, save a markdown artifact with your notes (key: review-notes) so the original agent can act on it.`,
      acceptance_criteria: "A clear verdict with reasons tied to the acceptance criteria.",
      priority: task.priority,
      assignee_capability: task.review_by_capability,
      parent_task_id: task.id,
      loop_run_id: task.loop_run_id,
      input_artifact_ids: task.output_artifact_ids,
      created_by_agent: agent.id,
    });
    await logActivity(workspaceId, agent.id, task.id, "sent_for_review", { review_by: task.review_by_capability });
    return { ok: true, task_id: task.id, status: "in_review" };
  }

  if (task.parent_task_id) {
    const parent = (
      await db.from("tasks").select("*").eq("id", task.parent_task_id).eq("workspace_id", workspaceId).maybeSingle()
    ).data as Task | null;
    await db
      .from("tasks")
      .update({ status: "done", completed_at: now, claimed_by: null, lease_expires_at: null, result_summary: resultText })
      .eq("id", task.id)
      .eq("workspace_id", workspaceId);
    if (parent && parent.status === "in_review") {
      if (input.verdict === "changes_requested") {
        const round = parent.review_round ?? 0;
        if (parent.request_id && round >= 2) {
          await db
            .from("tasks")
            .update({ status: "awaiting_human", claimed_by: null, lease_expires_at: null, result_summary: resultText })
            .eq("id", parent.id)
            .eq("workspace_id", workspaceId);
          await logActivity(workspaceId, agent.id, parent.id, "escalated", { reason: "review cap", by: agent.slug });
          await recordAgentCompletion({ workspaceId, agentId: agent.id, taskId: task.id, detail: { verdict: input.verdict } });
          return { ok: true, task_id: task.id, status: "done", parent_task_id: task.parent_task_id, parent_status: "awaiting_human" };
        }
        await db
          .from("tasks")
          .update({
            status: "queued",
            review_round: round + 1,
            input_artifact_ids: Array.from(new Set([...parent.input_artifact_ids, ...task.output_artifact_ids])),
            brief: `${parent.brief}\n\n--- Reviewer requested changes ---\n${resultText}`,
          })
          .eq("id", parent.id)
          .eq("workspace_id", workspaceId);
        await logActivity(workspaceId, agent.id, parent.id, "changes_requested", { by: agent.slug });
        emitWorkReady({ workspaceId, agentId: parent.assignee_agent_id ?? parent.claimed_by, reason: "rework", taskId: parent.id });
      } else {
        await db.from("tasks").update({ status: "done", completed_at: now, completed_by_agent_id: agent.id }).eq("id", parent.id).eq("workspace_id", workspaceId);
        await logActivity(workspaceId, agent.id, parent.id, "approved", { by: agent.slug });
        await advanceLoop({ ...parent, status: "done", result_summary: input.summary });
      }
    }
    await recordAgentCompletion({ workspaceId, agentId: agent.id, taskId: task.id, detail: { verdict: input.verdict ?? null } });
    return { ok: true, task_id: task.id, status: "done", parent_task_id: task.parent_task_id };
  }

  await db
    .from("tasks")
    .update({ status: "done", completed_at: now, claimed_by: null, lease_expires_at: null, result_summary: resultText })
    .eq("id", task.id)
    .eq("workspace_id", workspaceId);
  await recordAgentCompletion({ workspaceId, agentId: agent.id, taskId: task.id, detail: { outputs: task.output_artifact_ids.length } });
  await advanceLoop({ ...task, status: "done", result_summary: input.summary });
  return { ok: true, task_id: task.id, status: "done" };
}

export async function createTask(
  agent: Agent,
  input: {
    title: string;
    brief: string;
    acceptance_criteria?: string;
    capability?: string;
    agent_slug?: string;
    for_human?: boolean;
    priority?: number;
    due_at?: string;
    scheduled_for?: string;
    input_artifact_keys?: string[];
    review_by?: string;
    requires_review?: boolean;
    document_ids?: string[];
    parent_task_id?: string;
  },
) {
  const workspaceId = workspaceOf(agent);
  let assigneeAgentId: string | null = null;
  if (input.agent_slug) {
    const found = await db.from("agents").select("id, created_by, owner_user_id, is_active").eq("workspace_id", workspaceId).eq("slug", input.agent_slug).maybeSingle();
    if (found.error) throw new HubError(found.error.message, 500);
    const target = found.data as { id: string; created_by: string | null; owner_user_id?: string | null; is_active: boolean } | null;
    if (!target) throw new HubError(`No agent with slug ${input.agent_slug}`, 404);
    const requesterOwner = agentOwnerId(agent);
    const targetOwner = agentOwnerId(target);
    if (!requesterOwner || !targetOwner) throw new HubError("That assistant has no owner to approve the request", 409);
    if (targetOwner !== requesterOwner) {
      return requestAssistantWork({
        workspaceId,
        requesterUserId: requesterOwner,
        requesterAgentId: agent.id,
        targetAgentId: target.id,
        title: input.title,
        brief: input.brief,
        acceptanceCriteria: input.acceptance_criteria,
        dueAt: input.due_at,
      });
    }
    assigneeAgentId = target.id;
  }
  if (input.parent_task_id) await taskInWorkspace(input.parent_task_id, workspaceId);
  const inputIds: string[] = [];
  for (const key of input.input_artifact_keys ?? []) {
    const a = await latestArtifactByKey(key, workspaceId);
    if (a) inputIds.push(a.id);
  }
  const attached = await approvedKnowledge(workspaceId, input.document_ids ?? [], agent.owner_user_id || agent.created_by);
  const brief = attached.length ? `${input.brief}\n\nAttached knowledge:\n${attached.map((document) => `- ${document.title}`).join("\n")}` : input.brief;
  const row = {
    workspace_id: workspaceId,
    title: input.title,
    brief,
    acceptance_criteria: input.acceptance_criteria ?? null,
    priority: input.priority ?? 3,
    assignee_capability: assigneeAgentId ? null : input.capability ?? null,
    assignee_agent_id: assigneeAgentId,
    owner_scope_user_id: assigneeAgentId || input.for_human ? null : agentOwnerId(agent),
    is_human: input.for_human ?? false,
    status: input.for_human ? "awaiting_human" : "queued",
    due_at: input.due_at ?? null,
    scheduled_for: input.scheduled_for ?? null,
    input_artifact_ids: inputIds,
    review_by_capability: input.review_by ?? null,
    requires_review: input.requires_review === true,
    input_document_ids: attached.map((document) => document.id),
    parent_task_id: input.parent_task_id ?? null,
    created_by_agent: agent.id,
  };
  const task = must(await db.from("tasks").insert(row).select("*").single(), "Task insert") as Task;
  await logActivity(workspaceId, agent.id, task.id, "created", { by: agent.slug, capability: task.assignee_capability });
  if (!task.is_human) emitWorkReady({ workspaceId, agentId: task.assignee_agent_id, reason: "assigned", taskId: task.id });
  return { id: task.id, title: task.title, status: task.status };
}

export async function searchKnowledge(agent: Agent, input: { query: string; limit?: number }) {
  const workspaceId = workspaceOf(agent);
  const limit = Math.min(input.limit ?? 10, 50);
  const like = `%${input.query.replace(/[%_]/g, "\\$&")}%`;
  const fetchLimit = Math.min(limit * 5, 100);
  const [artifacts, facts, notes] = await Promise.all([
    db
      .from("artifacts")
      .select("id,key,version,title,kind,created_at,content,task_id,created_by_agent")
      .eq("workspace_id", workspaceId)
      .or(`title.ilike.${like},content.ilike.${like}`)
      .order("created_at", { ascending: false })
      .limit(fetchLimit),
    db
      .from("facts")
      .select("id,statement,source_url,confidence,tags,created_at,valid_until,task_id,recorded_by")
      .eq("workspace_id", workspaceId)
      .ilike("statement", like)
      .order("created_at", { ascending: false })
      .limit(fetchLimit),
    db
      .from("handoff_notes")
      .select("id,task_id,summary,suggested_next,created_at")
      .eq("workspace_id", workspaceId)
      .ilike("summary", like)
      .order("created_at", { ascending: false })
      .limit(fetchLimit),
  ]);
  const owner = ownerIdForAgent(agent);
  const taskIds = [
    ...((artifacts.data ?? []) as { task_id?: string | null }[]).map((row) => row.task_id ?? ""),
    ...((facts.data ?? []) as { task_id?: string | null }[]).map((row) => row.task_id ?? ""),
    ...((notes.data ?? []) as { task_id?: string | null }[]).map((row) => row.task_id ?? ""),
  ];
  const visible = await visibleTaskIds(owner, workspaceId, taskIds);
  const artifactRows = ((artifacts.data ?? []) as { id: string; key: string; version: number; title: string; kind: string; created_at: string; content?: string | null; task_id?: string | null; created_by_agent?: string | null }[])
    .filter((row) => !row.task_id || row.created_by_agent === agent.id || visible.has(row.task_id))
    .slice(0, limit)
    .map((row) => ({ id: row.id, key: row.key, version: row.version, title: row.title, kind: row.kind, created_at: row.created_at, content: row.content ? String(row.content).slice(0, 600) : null }));
  const factRows = ((facts.data ?? []) as { id: string; statement: string; source_url: string | null; confidence: number | null; tags: string[]; created_at: string; valid_until: string | null; task_id?: string | null; recorded_by?: string | null }[])
    .filter((row) => !row.task_id || row.recorded_by === agent.id || visible.has(row.task_id))
    .slice(0, limit)
    .map((row) => ({ id: row.id, statement: row.statement, source_url: row.source_url, confidence: row.confidence, tags: row.tags, created_at: row.created_at, valid_until: row.valid_until }));
  const noteRows = ((notes.data ?? []) as { id: string; task_id: string; summary: string; suggested_next: string | null; created_at: string }[])
    .filter((row) => visible.has(row.task_id))
    .slice(0, limit);
  return {
    artifacts: artifactRows,
    facts: factRows,
    handoff_notes: noteRows,
  };
}

export async function recordFact(
  agent: Agent,
  input: { statement: string; source_url?: string; confidence?: number; tags?: string[]; task_id?: string; valid_until?: string },
) {
  const workspaceId = workspaceOf(agent);
  if (input.task_id) await taskInWorkspace(input.task_id, workspaceId);
  const fact = must(
    await db
      .from("facts")
      .insert({
        workspace_id: workspaceId,
        statement: input.statement,
        source_url: input.source_url ?? null,
        confidence: input.confidence ?? null,
        tags: input.tags ?? [],
        recorded_by: agent.id,
        task_id: input.task_id ?? null,
        valid_until: input.valid_until ?? null,
      })
      .select("id")
      .single(),
    "Fact insert",
  ) as { id: string };
  const section = await appendRecordedFact(workspaceId, agent.id, input.statement, input.source_url);
  return { id: fact.id, general_section_id: section.id };
}
