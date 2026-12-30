/**
 * Loop engine: turns a loop template into a chain of tasks, one stage at a time.
 * Every row stays in the loop's workspace. A human caller must be a member.
 */
import { CronExpressionParser } from "cron-parser";
import { cronFor, DEFAULT_TIMEZONE, isTimezone, scheduleOf, type LoopSchedule } from "../../shared/loop-schedule.js";
import { recordServiceEvent } from "./loop-service.js";
import { db, HubError, must } from "./db.js";
import { commentsForFiles } from "./file-comments.js";
import { assertChecklistImageRoom, discardChecklistImages, prepareChecklistImages, signedImagesByItem, storePreparedImages, type ChecklistImageInput, type PreparedChecklistImage } from "./checklist-images.js";
import { DOCX_TYPE, assertLoopFileInput, docxPreview, signLoopObjects, storeLoopObject, textPreview } from "./loop-files.js";
import { acceptedContactsForRun, assertContactsDecided, listTaskContacts } from "./loop-contacts.js";
import { approvedEmailsForRun, assertEmailsDecided, listTaskEmails, presentEmailRow } from "./loop-emails.js";
import { assertImageSelectsApproved, imageSelectsForRun, listImageSelectsForTasks, listTaskImageSelects } from "./loop-image-selects.js";
import { BRIEF_MIN, CHECKLIST_HARD_CAP, OUTPUT_EXPECTATION, asKind, formatCompletionSelection, formatPrevious, missingOutputMessage, normalizeSpec, selectedOptionsOnly, withCurrentImageSelectBrief, type OutputKind, type OutputSpec, type PreviousOutput } from "../../shared/loop-output.js";
import { assertSingleSelection, assertVoteDecided, pickForTask, voteHandoffForTask, voteItemsFromRows, voteViewsForApprovals } from "./list-vote.js";
import { isListKind } from "../../shared/list-select.js";
import { fileLoopStepDocument } from "./document-folders.js";
import { completionMode, type CompletionMode } from "../../shared/loop-result.js";
import { latestArtifactByKey, logActivity } from "./hub.js";
import { agentOwnerId, loadOwnedAgent, prepareLoopStepApprovals, stepIsBlocked } from "./agent-ownership.js";
import { assertCanDecideOutput, assertCanSign, assigneesForStep, fallbackOwner, progressFor, recordSignoff, replaceStepReviewers, reviewersByStep, signoffsForApproval, workspaceOwnerId } from "./step-reviewers.js";
import { needsHumanReview, resolveAssignees, reviewProgress } from "../../shared/step-reviewers.js";
import { activationBlockers, stageDoneForSave } from "../../shared/step-guide.js";
import { REWORK_MARKER, STALE_HOLD, STALE_MARKER, SUPERSEDED_MARKER, canRequestRework, isParkedTask } from "../../shared/rework.js";
import { cached, forget } from "./request-cache.js";
import { requireMembership, requireWorkspaceAdmin } from "./tenant.js";
import { assertCanMutateLoop } from "./task-audience.js";
import { emitWorkReady } from "./work-ready.js";
import type { Agent, Loop, LoopRun, LoopStage, Task } from "./types.js";

export interface LoopStepRow {
  id: string;
  workspace_id: string;
  loop_id: string;
  position: number;
  kind: "agent" | "approval";
  title: string;
  instructions: string;
  agent_id: string | null;
  expected_output?: string | null;
  output_spec?: OutputSpec | null;
  use_approval_status?: string | null;
  use_approval_id?: string | null;
  approval_fingerprint?: string | null;
  completion_mode?: CompletionMode | null;
  stage_done?: Record<string, unknown> | null;
  document_destination?: "none" | "personal" | "folder" | null;
  document_folder_id?: string | null;
}

export interface LoopApprovalRow {
  id: string;
  workspace_id: string;
  loop_id: string;
  loop_run_id: string;
  step_position: number;
  previous_task_id: string | null;
  agent_id: string | null;
  summary: string;
  status: "open" | "changes_requested" | "approved";
  response: string | null;
  created_at: string;
  resolved_at: string | null;
  review_mode?: CompletionMode | null;
}

export interface LoopFileRow {
  id: string;
  workspace_id: string;
  loop_id: string;
  loop_run_id: string;
  task_id: string | null;
  step_position: number | null;
  name: string;
  content_type: string;
  size_bytes: number;
  storage_path: string;
  created_by_agent: string | null;
  created_at: string;
}

export function scheduleFromLoop(loop: Loop): LoopSchedule {
  const schedule = scheduleOf(loop);
  if (schedule.kind === "manual" && loop.cron) return { ...schedule, kind: "cron", cron: loop.cron };
  return schedule;
}

function isManualLoop(loop: Loop): boolean {
  return !loop.cron && scheduleFromLoop(loop).kind === "manual";
}

/** The next instant strictly after `from`. Missed ticks collapse into this one future time. */
export function nextRunFromCron(cron: string, from = new Date(), timezone = DEFAULT_TIMEZONE): Date | null {
  try {
    const expr = CronExpressionParser.parse(cron, { currentDate: from, tz: isTimezone(timezone) ? timezone : DEFAULT_TIMEZONE });
    let next = expr.next().toDate();
    if (next.getTime() <= from.getTime()) next = expr.next().toDate();
    return next;
  } catch {
    return null;
  }
}

export function nextRunForLoop(loop: Loop, from = new Date()): Date | null {
  const schedule = scheduleFromLoop(loop);
  const cron = cronFor(schedule);
  if (!cron) return null;
  return nextRunFromCron(cron, from, schedule.timezone);
}

export async function loadLoopRun(workspaceId: string, runId: string): Promise<LoopRun | null> {
  return cached(`run:${workspaceId}:${runId}`, async () => ((await db.from("loop_runs").select("*").eq("id", runId).eq("workspace_id", workspaceId).maybeSingle()).data as LoopRun | null));
}

export async function loadLoop(workspaceId: string, loopId: string): Promise<Loop | null> {
  return cached(`loop:${workspaceId}:${loopId}`, async () => ((await db.from("loops").select("*").eq("id", loopId).eq("workspace_id", workspaceId).maybeSingle()).data as Loop | null));
}

export async function assertLoopTaskClaimable(workspaceId: string, taskId: string, knownRunId?: string | null) {
  let runId = knownRunId;
  if (runId === undefined) {
    const task = await db.from("tasks").select("loop_run_id").eq("id", taskId).eq("workspace_id", workspaceId).maybeSingle();
    if (task.error) throw new HubError(task.error.message, 500);
    runId = (task.data as { loop_run_id?: string | null } | null)?.loop_run_id;
  }
  if (!runId) return;
  const run = await loadLoopRun(workspaceId, runId);
  if (run?.status !== "running") {
    throw new HubError("This loop is not available to claim", 409);
  }
}

async function runningRunId(loopId: string, workspaceId: string): Promise<string | null> {
  const rows = await openRuns(loopId, workspaceId);
  return rows[0]?.id ?? null;
}

async function openRuns(loopId: string, workspaceId: string): Promise<{ id: string; picked_up_at: string | null }[]> {
  const result = await db.from("loop_runs").select("id, picked_up_at").eq("loop_id", loopId).eq("workspace_id", workspaceId).eq("status", "running");
  if (result.error) throw new HubError(result.error.message, 500);
  return (result.data ?? []) as { id: string; picked_up_at: string | null }[];
}

async function firstAgentId(loopId: string, workspaceId: string): Promise<string | null> {
  const steps = await stepsFor(loopId, workspaceId);
  return steps.find((step) => step.kind === "agent" && step.agent_id)?.agent_id ?? null;
}

export async function createStageTask(loop: Loop, run: LoopRun, stageIndex: number, carriedArtifactIds: string[]) {
  const stage: LoopStage | undefined = loop.stages[stageIndex];
  if (!stage) throw new HubError(`Loop ${loop.slug} has no stage ${stageIndex}`);
  const workspaceId = loop.workspace_id;
  if (run.workspace_id !== workspaceId) throw new HubError("Loop run is in a different workspace", 409);

  const inputIds = [...carriedArtifactIds];
  for (const key of stage.inputs ?? []) {
    const a = await latestArtifactByKey(key, workspaceId);
    if (a) inputIds.push(a.id);
  }

  let assigneeAgentId: string | null = null;
  if (stage.agent) {
    const a = (await db.from("agents").select("id").eq("workspace_id", workspaceId).eq("slug", stage.agent).maybeSingle()).data;
    if (!a) throw new HubError(`Loop ${loop.slug} stage ${stageIndex} names unknown agent ${stage.agent}`);
    assigneeAgentId = a.id;
  }

  const isHuman = stage.human === true;
  const task = must(
    await db
      .from("tasks")
      .insert({
        workspace_id: workspaceId,
        title: `${loop.name}: ${stage.name}`,
        brief: `${stage.brief}\n\n${OUTPUT_EXPECTATION.brief}`,
        acceptance_criteria: stage.acceptance ?? null,
        status: isHuman ? "awaiting_human" : "queued",
        assignee_capability: stage.capability ?? null,
        assignee_agent_id: assigneeAgentId,
        is_human: isHuman,
        loop_run_id: run.id,
        stage_index: stageIndex,
        review_by_capability: stage.review_by ?? null,
        input_artifact_ids: Array.from(new Set(inputIds)),
        expected_output: "brief",
        output_spec: {},
      })
      .select("*")
      .single(),
    "Stage task insert",
  ) as Task;

  await db.from("loop_runs").update({ current_stage: stageIndex }).eq("id", run.id).eq("workspace_id", workspaceId);
  await logActivity(workspaceId, null, task.id, "stage_opened", { loop: loop.slug, stage: stage.name, index: stageIndex });
  if (!isHuman) emitWorkReady({ workspaceId, agentId: assigneeAgentId, reason: "due_loop", taskId: task.id });
  return task;
}

/** Called when a task reaches done. Opens the next stage or closes the run. */
export async function advanceLoop(task: Task) {
  if (!task.loop_run_id || task.stage_index === null || !task.workspace_id) return;
  const run = (
    await db.from("loop_runs").select("*").eq("id", task.loop_run_id).eq("workspace_id", task.workspace_id).maybeSingle()
  ).data as LoopRun | null;
  if (!run || run.status !== "running") return;
  const loop = (await db.from("loops").select("*").eq("id", run.loop_id).eq("workspace_id", task.workspace_id).maybeSingle()).data as Loop | null;
  if (!loop) return;
  const steps = await stepsFor(loop.id, loop.workspace_id);
  if (steps.length) {
    await advanceStructured(loop, run, task, steps);
    return;
  }

  const next = task.stage_index + 1;
  if (next >= loop.stages.length) {
    await finishRun(loop, run, task.id);
    return;
  }
  await createStageTask(loop, run, next, task.output_artifact_ids);
}

/**
 * A person may start a loop only when the first assistant that would receive
 * work is theirs, or that assistant's owner already approved this loop step.
 * Pending or declined steps do not open work, so starting is allowed and the
 * run waits. Cron and the scheduler call startLoop with no userId.
 * Workspace owner/admin is not a bypass: using someone else's assistant still
 * needs that owner's approval, same as task assignment.
 */
async function assertCallerMayStartLoop(userId: string, loop: Loop, steps: LoopStepRow[]) {
  if (steps.length) {
    for (const step of steps) {
      if (step.kind === "approval") {
        const pause = completionMode(step.completion_mode) === "approval";
        if (pause) return;
        continue;
      }
      if (stepIsBlocked(step)) return;
      if (!step.agent_id) return;
      await assertCallerMayTriggerAgent(userId, loop.workspace_id, step.agent_id, step.use_approval_status);
      return;
    }
    return;
  }
  const first = loop.stages[0];
  if (!first || first.human || !first.agent) return;
  const found = await db.from("agents").select("id").eq("workspace_id", loop.workspace_id).eq("slug", first.agent).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const agentId = (found.data as { id?: string } | null)?.id;
  if (!agentId) return;
  await assertCallerMayTriggerAgent(userId, loop.workspace_id, agentId, null);
}

async function assertCallerMayTriggerAgent(userId: string, workspaceId: string, agentId: string, approvalStatus: string | null | undefined) {
  const agent = await loadOwnedAgent(workspaceId, agentId);
  if (agentOwnerId(agent) === userId) return;
  if (approvalStatus === "approved") return;
  throw new HubError("You can only start a loop that uses your own assistant, or one whose owner approved this step", 403);
}

export async function startLoop(loopId: string, opts?: { userId?: string; slotAt?: string | null }) {
  const loop = must(await db.from("loops").select("*").eq("id", loopId).maybeSingle(), "Loop") as Loop;
  if (opts?.userId) {
    try {
      await requireMembership(opts.userId, loop.workspace_id);
    } catch (error) {
      if (error instanceof HubError && error.status === 404) throw new HubError("Loop: not found", 404);
      throw error;
    }
  }
  if (loop.archived_at) throw new HubError("This loop was deleted", 404);
  if (!loop.is_active) throw new HubError("This loop is inactive", 409);
  const open = await openRuns(loop.id, loop.workspace_id);
  const policy = loop.overlap_policy ?? "wait";
  const cap = loop.max_queued ?? 5;
  if (isManualLoop(loop) || policy !== "stack") {
    if (open.length) throw new HubError("A run is already in progress", 409);
  } else if (open.length >= cap) {
    throw new HubError("This loop already has as many queued runs as it allows", 409);
  }
  const steps = await stepsFor(loop.id, loop.workspace_id);
  if (opts?.userId) await assertCallerMayStartLoop(opts.userId, loop, steps);
  const slot = opts?.slotAt === undefined ? loop.next_run_at : opts.slotAt;
  const exclusive = isManualLoop(loop) || policy !== "stack";
  if (steps.length) {
    const inserted = await db.from("loop_runs").insert({
      loop_id: loop.id,
      workspace_id: loop.workspace_id,
      status: "running",
      current_stage: 0,
      exclusive,
      slot_at: slot,
      available_at: new Date().toISOString(),
      started_at: new Date().toISOString(),
    }).select("*").single();
    if (inserted.error && /duplicate|unique/i.test(inserted.error.message)) throw new HubError("A run is already in progress", 409);
    const run = must(inserted, "Loop run insert") as LoopRun;
    const opened = await openStep(loop, run, steps, steps[0], null);
    const nextRun = nextRunForLoop(loop);
    await db.from("loops").update({ next_run_at: nextRun?.toISOString() ?? null }).eq("id", loop.id).eq("workspace_id", loop.workspace_id);
    await recordServiceEvent({
      workspaceId: loop.workspace_id,
      loopId: loop.id,
      loopRunId: run.id,
      taskId: opened.task_id,
      agentId: steps[0]?.agent_id ?? null,
      kind: "offered",
      slotAt: slot,
    });
    return { run_id: run.id, first_task_id: opened.task_id, approval_id: opened.approval_id, next_run_at: nextRun };
  }
  const inserted = await db.from("loop_runs").insert({
    loop_id: loop.id,
    workspace_id: loop.workspace_id,
    status: "running",
    current_stage: 0,
    exclusive,
    slot_at: slot,
    available_at: new Date().toISOString(),
    started_at: new Date().toISOString(),
  }).select("*").single();
  if (inserted.error && /duplicate|unique/i.test(inserted.error.message)) throw new HubError("A run is already in progress", 409);
  const run = must(inserted, "Loop run insert") as LoopRun;
  const first = await createStageTask(loop, run, 0, []);
  const nextRun = nextRunForLoop(loop);
  await db.from("loops").update({ next_run_at: nextRun?.toISOString() ?? null }).eq("id", loop.id).eq("workspace_id", loop.workspace_id);
  return { run_id: run.id, first_task_id: first.id, next_run_at: nextRun };
}

/**
 * Starts every active loop whose next_run_at has passed.
 * The claim update is guarded by `next_run_at <= now`. Postgres rechecks that
 * predicate after taking the row lock, so two overlapping cron invocations
 * only one of them inserts a run. Each run stays in that loop's workspace.
 */
async function openDueLoop(loopId: string): Promise<boolean> {
  const loaded = await db.from("loops").select("*").eq("id", loopId).maybeSingle();
  if (loaded.error || !loaded.data) return false;
  const loop = loaded.data as Loop;
  if (loop.archived_at || !loop.is_active || !loop.next_run_at || new Date(loop.next_run_at).getTime() > Date.now()) return false;
  const schedule = scheduleFromLoop(loop);
  if (schedule.kind === "manual" || !cronFor(schedule)) {
    await db.from("loops").update({ next_run_at: null }).eq("id", loop.id).eq("workspace_id", loop.workspace_id);
    return false;
  }
  const slot = loop.next_run_at;
  const next = nextRunForLoop(loop);
  const claim = await db
    .from("loops")
    .update({ next_run_at: next?.toISOString() ?? null })
    .eq("id", loop.id)
    .eq("workspace_id", loop.workspace_id)
    .lte("next_run_at", new Date().toISOString())
    .select("id");
  if (claim.error || !claim.data?.length) return false;
  const open = await openRuns(loop.id, loop.workspace_id);
  const policy = loop.overlap_policy ?? "wait";
  const cap = loop.max_queued ?? 5;
  const blocked = policy === "stack" ? open.length >= cap : open.length > 0;
  if (blocked) {
    const waiting = open.some((run) => !run.picked_up_at);
    if (waiting) {
      const agentId = await firstAgentId(loop.id, loop.workspace_id);
      await recordServiceEvent({
        workspaceId: loop.workspace_id,
        loopId: loop.id,
        loopRunId: open[0]?.id ?? null,
        agentId,
        kind: "skipped",
        slotAt: slot,
      });
    }
    return false;
  }
  try {
    await startLoop(loop.id, { slotAt: slot });
    return true;
  } catch (error) {
    if (error instanceof HubError && error.status === 409) return false;
    throw error;
  }
}

async function openActiveManualLoop(loopId: string): Promise<boolean> {
  const loaded = await db.from("loops").select("*").eq("id", loopId).maybeSingle();
  if (loaded.error || !loaded.data) return false;
  const loop = loaded.data as Loop;
  if (loop.archived_at || !loop.is_active || !isManualLoop(loop)) return false;
  if (await runningRunId(loop.id, loop.workspace_id)) return false;
  try {
    await startLoop(loop.id);
    return true;
  } catch (error) {
    if (error instanceof HubError && (error.status === 409)) return false;
    throw error;
  }
}

/** Worker cron, and a lazy fallback when an agent checks in. At most one new run if several windows were missed. */
export async function startDueLoops(workspaceId?: string) {
  const now = new Date().toISOString();
  let query = db.from("loops").select("id,slug,workspace_id,archived_at").eq("is_active", true).lte("next_run_at", now);
  if (workspaceId) query = query.eq("workspace_id", workspaceId);
  const { data, error } = await query;
  if (error) {
    console.error(JSON.stringify({ message: "due loops query failed", error: error.message }));
    return;
  }
  for (const loop of (data ?? []) as { id: string; slug?: string; workspace_id?: string; archived_at?: string | null }[]) {
    if (loop.archived_at) continue;
    try {
      const started = await openDueLoop(loop.id);
      if (started) console.log(JSON.stringify({ message: "loop started", slug: loop.slug, workspaceId: loop.workspace_id }));
    } catch (error) {
      console.error(JSON.stringify({ message: "loop start failed", slug: loop.slug, error: error instanceof Error ? error.message : String(error) }));
    }
  }
  let manual = db.from("loops").select("id,slug,workspace_id,archived_at").eq("is_active", true).eq("schedule_kind", "manual");
  if (workspaceId) manual = manual.eq("workspace_id", workspaceId);
  const waiting = await manual;
  if (waiting.error) {
    console.error(JSON.stringify({ message: "manual loops query failed", error: waiting.error.message }));
    return;
  }
  for (const loop of (waiting.data ?? []) as { id: string; slug?: string; workspace_id?: string; archived_at?: string | null }[]) {
    if (loop.archived_at) continue;
    try {
      const started = await openActiveManualLoop(loop.id);
      if (started) console.log(JSON.stringify({ message: "manual loop started", slug: loop.slug, workspaceId: loop.workspace_id }));
    } catch (error) {
      console.error(JSON.stringify({ message: "manual loop start failed", slug: loop.slug, error: error instanceof Error ? error.message : String(error) }));
    }
  }
}

export async function saveLoopSchedule(input: {
  userId: string;
  workspaceId: string;
  loopId: string;
  schedule: LoopSchedule & { overlap?: "wait" | "stack"; maxQueued?: number };
}) {
  await requireMembership(input.userId, input.workspaceId);
  const timezone = isTimezone(input.schedule.timezone) ? input.schedule.timezone : null;
  if (!timezone) throw new HubError("Choose a known timezone", 400);
  const cron = cronFor({ ...input.schedule, timezone });
  if (input.schedule.kind !== "manual" && !cron) throw new HubError("That schedule is incomplete", 400);
  const existing = await db.from("loops").select("*").eq("id", input.loopId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  if (!existing.data) throw new HubError("Not found", 404);
  const next = cron ? nextRunFromCron(cron, new Date(), timezone) : null;
  if (cron && !next) throw new HubError("That schedule is incomplete", 400);
  const saved = await db
    .from("loops")
    .update({
      schedule_kind: input.schedule.kind,
      schedule_interval: input.schedule.kind === "every_n_hours" ? input.schedule.interval : null,
      schedule_time: input.schedule.kind === "daily" || input.schedule.kind === "weekly" ? input.schedule.time : null,
      schedule_days: input.schedule.kind === "weekly" ? input.schedule.days : null,
      schedule_timezone: timezone,
      cron,
      next_run_at: next?.toISOString() ?? null,
      ...(input.schedule.overlap ? { overlap_policy: input.schedule.overlap, max_queued: Math.min(20, Math.max(1, input.schedule.maxQueued ?? 5)) } : {}),
    })
    .eq("id", input.loopId)
    .eq("workspace_id", input.workspaceId)
    .select("id, cron, next_run_at, schedule_kind, schedule_timezone")
    .single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not save the schedule", 500);
  return saved.data;
}

export async function archiveLoop(input: { userId: string; workspaceId: string; loopId: string }): Promise<{ id: string; archived_at: string }> {
  await requireWorkspaceAdmin(input.userId, input.workspaceId);
  const found = await db.from("loops").select("id, archived_at").eq("id", input.loopId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const loop = found.data as { id: string; archived_at?: string | null } | null;
  if (!loop) throw new HubError("Not found", 404);
  if (loop.archived_at) return { id: loop.id, archived_at: loop.archived_at };
  const runs = await db.from("loop_runs").select("id").eq("loop_id", loop.id).eq("workspace_id", input.workspaceId);
  if (runs.error) throw new HubError(runs.error.message, 500);
  for (const run of (runs.data ?? []) as { id: string }[]) await releaseParkedTasks(input.workspaceId, run.id);
  const archivedAt = new Date().toISOString();
  const saved = await db
    .from("loops")
    .update({ archived_at: archivedAt, is_active: false, next_run_at: null })
    .eq("id", loop.id)
    .eq("workspace_id", input.workspaceId)
    .select("id, archived_at")
    .single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not delete the loop", 500);
  return saved.data as { id: string; archived_at: string };
}

export async function setLoopPaused(input: { userId: string; workspaceId: string; loopId: string; paused: boolean }) {
  await requireMembership(input.userId, input.workspaceId);
  await assertCanMutateLoop(input.userId, input.workspaceId, input.loopId);
  const loaded = await db.from("loops").select("*").eq("id", input.loopId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (loaded.error) throw new HubError(loaded.error.message, 500);
  const loop = loaded.data as Loop | null;
  if (!loop) throw new HubError("Not found", 404);
  if (loop.archived_at) throw new HubError("This loop was deleted", 404);
  if (!input.paused) {
    const steps = await stepsFor(input.loopId, input.workspaceId);
    const blockers = activationBlockers(steps);
    if (blockers.length) throw new HubError(blockers.join(" "), 400);
    if (isManualLoop(loop) && (loop.overlap_policy ?? "wait") === "wait" && (await runningRunId(loop.id, loop.workspace_id))) {
      throw new HubError("A run is already in progress. This loop waits until that run finishes.", 409);
    }
  }
  const saved = await db
    .from("loops")
    .update({ is_active: !input.paused })
    .eq("id", input.loopId)
    .eq("workspace_id", input.workspaceId)
    .select("id, is_active")
    .single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Not found", 404);
  return saved.data as { id: string; is_active: boolean };
}

function isHumanReviewTask(task: { is_human?: boolean; review_mode?: string | null; system_kind?: string | null }): boolean {
  return task.is_human === true && task.review_mode === "approval" && task.system_kind !== "loop_delivery";
}

/** Close the human review tasks a rework or an approval decision has finished. */
async function closeHumanReviewTasks(workspaceId: string, loopRunId: string, fromStep: number, status: "done" | "cancelled", summary: string, exact = false) {
  const listed = await cached(`run-tasks:${workspaceId}:${loopRunId}`, async () => db.from("tasks").select("*").eq("workspace_id", workspaceId).eq("loop_run_id", loopRunId));
  if (listed.error) throw new HubError(listed.error.message, 500);
  const now = new Date().toISOString();
  const ids = ((listed.data ?? []) as { id: string; stage_index?: number | null; status?: string; is_human?: boolean; review_mode?: string | null }[])
    .filter((row) => isHumanReviewTask(row) && (row.status === "awaiting_human" || row.status === "in_review") && row.stage_index != null && (exact ? row.stage_index === fromStep : row.stage_index >= fromStep))
    .map((row) => row.id);
  if (!ids.length) return;
  const saved = await db.from("tasks").update({
    status,
    completed_at: now,
    result_summary: summary,
    claimed_by: null,
    lease_expires_at: null,
  }).eq("workspace_id", workspaceId).in("id", ids);
  if (saved.error) throw new HubError(saved.error.message, 500);
}

/** The task a person completes to approve a step. Opening it does not change it. */
async function openHumanReviewTask(loop: Loop, run: LoopRun, step: LoopStepRow, from: Task | null, summary: string): Promise<string> {
  const existing = await db
    .from("tasks")
    .select("id")
    .eq("workspace_id", loop.workspace_id)
    .eq("loop_run_id", run.id)
    .eq("stage_index", step.position)
    .eq("is_human", true)
    .eq("review_mode", "approval")
    .in("status", ["awaiting_human", "in_review"]);
  if (existing.error) throw new HubError(existing.error.message, 500);
  const already = ((existing.data ?? []) as { id: string }[])[0];
  if (already) return already.id;
  const reviewers = await assigneesForStep({ workspaceId: loop.workspace_id, step });
  const ownerScope = reviewers.length === 1 ? reviewers[0] : null;
  const kind = from ? asKind(from.expected_output) : "brief";
  const inserted = await db
    .from("tasks")
    .insert({
      workspace_id: loop.workspace_id,
      title: `Review: ${loop.name}`,
      brief: summary,
      status: "awaiting_human",
      priority: 2,
      assignee_agent_id: null,
      is_human: true,
      review_mode: "approval",
      parent_task_id: from?.id ?? null,
      loop_run_id: run.id,
      stage_index: step.position,
      expected_output: kind,
      output_spec: from?.output_spec ?? {},
      result_summary: from?.result_summary?.trim() || summary,
      inbox_summary: (from as { inbox_summary?: string | null } | null)?.inbox_summary ?? null,
      owner_scope_user_id: ownerScope,
      created_by: ownerScope,
      input_artifact_ids: [],
      output_artifact_ids: [],
    })
    .select("id")
    .single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not open the review task", 500);
  await logActivity(loop.workspace_id, null, (inserted.data as { id: string }).id, "review_opened", { loop: loop.slug, step: step.position });
  return (inserted.data as { id: string }).id;
}

async function ensureReviewTasks(workspaceId: string, approvals: { loop_id: string; loop_run_id: string; step_position: number; previous_task_id: string | null; summary: string }[]) {
  if (!approvals.length) return;
  const runIds = [...new Set(approvals.map((approval) => approval.loop_run_id))];
  const existing = await db
    .from("tasks")
    .select("loop_run_id, stage_index, status, is_human, review_mode")
    .eq("workspace_id", workspaceId)
    .in("loop_run_id", runIds)
    .eq("is_human", true)
    .eq("review_mode", "approval")
    .in("status", ["awaiting_human", "in_review"]);
  if (existing.error) throw new HubError(existing.error.message, 500);
  const have = new Set(((existing.data ?? []) as { loop_run_id?: string; stage_index?: number | null }[]).map((row) => `${row.loop_run_id}:${row.stage_index}`));
  for (const approval of approvals) {
    if (have.has(`${approval.loop_run_id}:${approval.step_position}`)) continue;
    await ensureReviewTask(workspaceId, approval);
  }
}

/** An approval that was opened before review tasks existed still needs one. */
async function ensureReviewTask(workspaceId: string, approval: { loop_id: string; loop_run_id: string; step_position: number; previous_task_id: string | null; summary: string }) {
  const loop = (await db.from("loops").select("*").eq("id", approval.loop_id).eq("workspace_id", workspaceId).maybeSingle()).data as Loop | null;
  const run = (await db.from("loop_runs").select("*").eq("id", approval.loop_run_id).eq("workspace_id", workspaceId).maybeSingle()).data as LoopRun | null;
  if (!loop || !run) return;
  const steps = await stepsFor(loop.id, workspaceId);
  const step = steps.find((item) => item.position === approval.step_position);
  if (!step) return;
  const from = approval.previous_task_id
    ? ((await db.from("tasks").select("*").eq("id", approval.previous_task_id).eq("workspace_id", workspaceId).maybeSingle()).data as Task | null)
    : null;
  await openHumanReviewTask(loop, run, step, from, approval.summary);
}

/** Human completion from the web UI: marks done and advances the loop. A review task approves the loop instead. */
export async function completeHumanTask(taskId: string, summary: string, user: { id: string; email?: string | null }) {
  const loaded = await db.from("tasks").select("*").eq("id", taskId).maybeSingle();
  if (loaded.error) throw new HubError(loaded.error.message, 500);
  if (!loaded.data) throw new HubError("Task: not found", 404);
  const task = loaded.data as Task;
  try {
    await requireMembership(user.id, task.workspace_id);
  } catch (error) {
    if (error instanceof HubError && error.status === 404) throw new HubError("Task: not found", 404);
    throw error;
  }
  if (isHumanReviewTask(task)) return completeReviewTask(task, user);
  if (!["awaiting_human", "in_review", "queued", "claimed"].includes(task.status)) throw new HubError(`Task is ${task.status}`, 409);
  const now = new Date().toISOString();
  if (task.system_kind === "design_system_build") {
    const { publishDesignBuild } = await import("./design-build.js");
    await publishDesignBuild({ userId: user.id, workspaceId: task.workspace_id, taskId: task.id, makeDefault: false, summary });
    return { ok: true };
  }
  if (task.system_kind === "loop_delivery") {
    await db
      .from("tasks")
      .update({ status: "done", completed_at: now, claimed_by: null, lease_expires_at: null, result_summary: task.result_summary || summary, completed_by_agent_id: task.completed_by_agent_id })
      .eq("id", task.id)
      .eq("workspace_id", task.workspace_id);
    await logActivity(task.workspace_id, task.completed_by_agent_id ?? null, task.id, task.review_mode === "read" ? "delivery_read" : "delivery_accepted", { by: user.id });
    if (task.review_mode === "read" && task.loop_run_id) await finishHeldRead(task);
    return { ok: true };
  }
  await db
    .from("tasks")
    .update({ status: "done", completed_at: now, claimed_by: null, lease_expires_at: null, result_summary: summary, completed_by_agent_id: null })
    .eq("id", task.id)
    .eq("workspace_id", task.workspace_id);
  await db.from("handoff_notes").insert({ workspace_id: task.workspace_id, task_id: task.id, summary, decisions: [], open_questions: [] });
  await logActivity(task.workspace_id, null, task.id, "completed", { by: user.email ?? "user" });
  await advanceLoop({ ...task, status: "done", result_summary: summary });
  return { ok: true };
}

async function stepsFor(loopId: string, workspaceId: string): Promise<LoopStepRow[]> {
  return cached(`steps:${workspaceId}:${loopId}`, async () => {
    const result = await db.from("loop_steps").select("*").eq("loop_id", loopId).eq("workspace_id", workspaceId).order("position");
    if (result.error) throw new HubError(result.error.message, 500);
    return (result.data ?? []) as LoopStepRow[];
  });
}

async function advanceStructured(loop: Loop, run: LoopRun, task: Task, steps: LoopStepRow[]) {
  const current = steps.find((step) => step.position === (task.stage_index ?? 0));
  const next = steps.find((step) => step.position === (task.stage_index ?? 0) + 1);
  if (current) await fileLoopStepDocument(loop, current, task);
  if (next?.kind === "approval") {
    await openStep(loop, run, steps, next, task);
    return;
  }
  if (current && pausesForApproval(current)) {
    await openApproval(loop, run, current, task, "approval");
    return;
  }
  if (current && task.last_release_reason === REWORK_MARKER) {
    await openApproval(loop, run, current, task, "approval");
    return;
  }
  if (current && asKind(current.expected_output) === "checklist") await acceptUnreadChecklist(task.workspace_id, task.id);
  if (!next) {
    await finishRun(loop, run, task.id);
    return;
  }
  await openStep(loop, run, steps, next, task);
}

function pausesForApproval(step: LoopStepRow): boolean {
  if (step.kind !== "agent") return false;
  if (asKind(step.expected_output) === "contacts" || asKind(step.expected_output) === "emails" || asKind(step.expected_output) === "image_selects") return true;
  return completionMode(step.completion_mode) === "approval";
}

async function acceptUnreadChecklist(workspaceId: string, taskId: string) {
  const items = await db.from("loop_checklist_items").select("id, selected").eq("task_id", taskId).eq("workspace_id", workspaceId);
  if (items.error) throw new HubError(items.error.message, 500);
  for (const item of (items.data ?? []) as { id: string; selected?: boolean | null }[]) {
    if (item.selected != null) continue;
    const saved = await db.from("loop_checklist_items").update({ selected: true }).eq("id", item.id).eq("workspace_id", workspaceId);
    if (saved.error) throw new HubError(saved.error.message, 500);
  }
}

async function finishHeldRead(task: Task) {
  const run = (await db.from("loop_runs").select("*").eq("id", task.loop_run_id!).eq("workspace_id", task.workspace_id).maybeSingle()).data as LoopRun | null;
  if (!run || run.status !== "running" || run.waiting_on !== "read") return;
  const loop = (await db.from("loops").select("*").eq("id", run.loop_id).eq("workspace_id", task.workspace_id).maybeSingle()).data as Loop | null;
  if (!loop) return;
  await finishRun(loop, run, task.id);
}

/** Close parked copies of a step. A fresh task is about to open, or the run will not reach them. */
async function releaseParkedTasks(workspaceId: string, runId: string, stageIndex?: number): Promise<void> {
  const listed = await cached(`run-tasks:${workspaceId}:${runId}`, async () => db.from("tasks").select("*").eq("workspace_id", workspaceId).eq("loop_run_id", runId));
  if (listed.error) throw new HubError(listed.error.message, 500);
  const ids = ((listed.data ?? []) as { id: string; status?: string; stage_index?: number | null; scheduled_for?: string | null; last_release_reason?: string | null }[])
    .filter((row) => isParkedTask(row) && (stageIndex == null || row.stage_index === stageIndex))
    .map((row) => row.id);
  if (!ids.length) return;
  const closed = await db.from("tasks").update({
    status: "cancelled",
    claimed_by: null,
    lease_expires_at: null,
    scheduled_for: null,
    last_release_reason: SUPERSEDED_MARKER,
  }).eq("workspace_id", workspaceId).in("id", ids);
  if (closed.error) throw new HubError(closed.error.message, 500);
}

async function finishRun(loop: Loop, run: LoopRun, taskId: string | null, status: "done" | "failed" | "cancelled" = "done") {
  await releaseParkedTasks(loop.workspace_id, run.id);
  await db.from("loop_runs").update({ status, completed_at: new Date().toISOString(), waiting_on: null, waiting_approval_id: null }).eq("id", run.id).eq("workspace_id", loop.workspace_id);
  if (isManualLoop(loop)) {
    await db.from("loops").update({ is_active: false }).eq("id", loop.id).eq("workspace_id", loop.workspace_id);
  }
  await logActivity(loop.workspace_id, null, taskId, "loop_completed", { loop: loop.slug, run_id: run.id, status });
  if (status === "done" || status === "failed") await deliverFinishedRun(loop, { ...run, status }, taskId, status, status === "failed" ? "approval" : undefined);
}

/** One read-only inbox note when a run finishes, whoever's assistants did the work. A cancelled run does not write one. */
export async function deliverFinishedRun(loop: Loop, run: LoopRun, taskId: string | null, status: "done" | "failed", _requested?: CompletionMode) {
  const steps = await stepsFor(loop.id, loop.workspace_id);
  const last = steps.length ? steps[steps.length - 1] : null;
  const finished = taskId
    ? ((await db.from("tasks").select("*").eq("id", taskId).eq("workspace_id", loop.workspace_id).maybeSingle()).data as Task | null)
    : null;
  const prior = await db.from("tasks").select("id").eq("workspace_id", loop.workspace_id).eq("loop_run_id", run.id).eq("system_kind", "loop_delivery");
  if (prior.error) throw new HubError(prior.error.message, 500);
  if ((prior.data ?? []).length > 0) return { created: false as const };
  const agentId = finished?.assignee_agent_id ?? finished?.claimed_by ?? last?.agent_id ?? null;
  const agent = agentId
    ? ((await db.from("agents").select("name").eq("id", agentId).eq("workspace_id", loop.workspace_id).maybeSingle()).data as { name?: string } | null)
    : null;
  const agentName = agent?.name?.trim() || "Your assistant";
  const summary = finished?.result_summary?.trim() || "";
  const selection = finished ? await selectionNote(finished) : "";
  const inboxSummary = (finished as { inbox_summary?: string | null } | null)?.inbox_summary?.trim() || null;
  const outcome = selectedOptionsOnly([summary || "The last step did not leave a written summary. The files are attached.", selection].filter(Boolean).join("\n\n"));
  const title = status === "done" ? `${loop.name}: finished` : `${loop.name}: stopped`;
  const opening = status === "done"
    ? `I finished ${loop.name}. Here is what came out of it.`
    : `I had to stop ${loop.name} before it was finished.`;
  const brief = `From ${agentName} · ${loop.name}\n\n${opening}\n\n${outcome}`;
  const now = new Date().toISOString();
  const inserted = await db
    .from("tasks")
    .insert({
      workspace_id: loop.workspace_id,
      title,
      brief,
      status: "done",
      priority: 2,
      assignee_agent_id: agentId,
      is_human: true,
      system_kind: "loop_delivery",
      review_mode: "read",
      loop_run_id: run.id,
      stage_index: finished?.stage_index ?? last?.position ?? run.current_stage,
      result_summary: outcome,
      inbox_summary: inboxSummary,
      completed_by_agent_id: agentId,
      input_artifact_ids: [],
      output_artifact_ids: [],
      created_at: now,
      updated_at: now,
    })
    .select("id")
    .single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not leave the inbox note", 500);
  await logActivity(loop.workspace_id, agentId, (inserted.data as { id: string }).id, "loop_delivered", { run_id: run.id, status });
  return { created: true as const, id: (inserted.data as { id: string }).id };
}

/** The last step of a loop failed. Close the run and leave one inbox note. Earlier steps keep the old failure path. */
export async function failLastLoopStep(task: Task, summary: string): Promise<boolean> {
  if (!task.loop_run_id || task.stage_index == null || !task.workspace_id) return false;
  const run = (await db.from("loop_runs").select("*").eq("id", task.loop_run_id).eq("workspace_id", task.workspace_id).maybeSingle()).data as LoopRun | null;
  if (!run || run.status !== "running") return false;
  const loop = (await db.from("loops").select("*").eq("id", run.loop_id).eq("workspace_id", task.workspace_id).maybeSingle()).data as Loop | null;
  if (!loop) return false;
  const steps = await stepsFor(loop.id, task.workspace_id);
  if (steps.some((step) => step.position === (task.stage_index ?? 0) + 1)) return false;
  const now = new Date().toISOString();
  await db
    .from("tasks")
    .update({ status: "failed", claimed_by: null, lease_expires_at: null, result_summary: summary, updated_at: now })
    .eq("id", task.id)
    .eq("workspace_id", task.workspace_id);
  await logActivity(task.workspace_id, task.assignee_agent_id, task.id, "failed", { summary });
  await finishRun(loop, run, task.id, "failed");
  return true;
}

export async function dismissLoopDelivery(input: { userId: string; workspaceId: string; taskId: string }) {
  const task = await loadDelivery(input.userId, input.workspaceId, input.taskId);
  refuseReadReceipt(task);
  const updated = await db.from("tasks").update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("id", task.id).eq("workspace_id", input.workspaceId).eq("status", "awaiting_human");
  if (updated.error) throw new HubError(updated.error.message, 500);
  await logActivity(input.workspaceId, null, task.id, "delivery_dismissed", { by: input.userId });
  return { id: task.id, status: "cancelled" as const };
}

export async function requestLoopDeliveryChanges(input: { userId: string; workspaceId: string; taskId: string; note: string }) {
  const task = await loadDelivery(input.userId, input.workspaceId, input.taskId);
  refuseReadReceipt(task);
  if (!task.loop_run_id) throw new HubError("This note is not attached to a run", 409);
  const run = (await db.from("loop_runs").select("*").eq("id", task.loop_run_id).eq("workspace_id", input.workspaceId).maybeSingle()).data as LoopRun | null;
  const loop = run ? ((await db.from("loops").select("*").eq("id", run.loop_id).eq("workspace_id", input.workspaceId).maybeSingle()).data as Loop | null) : null;
  if (!run || !loop) throw new HubError("Not found", 404);
  const steps = await stepsFor(loop.id, input.workspaceId);
  const position = task.stage_index ?? run.current_stage;
  const step = [...steps].reverse().find((item) => item.kind === "agent" && item.position <= position) ?? steps.find((item) => item.kind === "agent");
  if (!step) throw new HubError("There is no assistant step to send this back to", 409);
  await db.from("loop_runs").update({ status: "running", completed_at: null }).eq("id", run.id).eq("workspace_id", input.workspaceId);
  await db.from("loops").update({ is_active: true }).eq("id", loop.id).eq("workspace_id", input.workspaceId);
  const rework = await requestRework({ userId: input.userId, workspaceId: input.workspaceId, loopRunId: run.id, stepPosition: step.position, note: input.note });
  await db.from("tasks").update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("id", task.id).eq("workspace_id", input.workspaceId);
  return rework;
}

async function loadDelivery(userId: string, workspaceId: string, taskId: string): Promise<Task> {
  await requireMembership(userId, workspaceId);
  const found = await db.from("tasks").select("*").eq("id", taskId).eq("workspace_id", workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const task = found.data as Task | null;
  if (!task || task.system_kind !== "loop_delivery" || task.status !== "awaiting_human") throw new HubError("Not found", 404);
  return task;
}

function refuseReadReceipt(task: Task) {
  if (task.review_mode === "read") throw new HubError("This result is marked read. It is not sent back.", 409);
}

async function openStep(loop: Loop, run: LoopRun, steps: LoopStepRow[], step: LoopStepRow, from: Task | null, feedback?: string) {
  await db.from("loop_runs").update({ current_stage: step.position }).eq("id", run.id).eq("workspace_id", loop.workspace_id);
  if (step.kind === "approval") {
    const previous = steps.find((item) => item.position === step.position - 1);
    const structured = Boolean(previous && (asKind(previous.expected_output) === "contacts" || asKind(previous.expected_output) === "emails" || asKind(previous.expected_output) === "image_selects"));
    const pause = structured || completionMode(step.completion_mode) === "approval" || (previous ? pausesForApproval(previous) : false);
    if (pause) {
      const approvalId = await openApproval(loop, run, step, from, "approval");
      return { task_id: null as string | null, approval_id: approvalId };
    }
    if (from && asKind(from.expected_output) === "checklist") await acceptUnreadChecklist(from.workspace_id, from.id);
    const after = steps.find((item) => item.position === step.position + 1);
    if (!after) {
      await finishRun(loop, run, from?.id ?? null);
      return { task_id: null as string | null, approval_id: null as string | null };
    }
    return openStep(loop, run, steps, after, from, feedback);
  }
  if (stepIsBlocked(step)) {
    await db.from("loop_runs").update({ waiting_on: "approval", waiting_approval_id: step.use_approval_id ?? null, status: "running" }).eq("id", run.id).eq("workspace_id", loop.workspace_id);
    await logActivity(loop.workspace_id, null, null, "waiting_approval", { loop: loop.slug, step: step.position, approval_id: step.use_approval_id ?? null });
    return { task_id: null as string | null, approval_id: null as string | null };
  }
  await db.from("loop_runs").update({ waiting_on: null, waiting_approval_id: null }).eq("id", run.id).eq("workspace_id", loop.workspace_id);
  const task = await openAgentStep(loop, run, step, feedback ? { label: "Sent back", text: feedback } : undefined, undefined, from);
  return { task_id: task.id, approval_id: null as string | null };
}

/** After the owner approves a loop step, open it on any run that was waiting. */
export async function resumeApprovedLoopStep(approvalId: string): Promise<void> {
  const waiting = await db.from("loop_runs").select("*").eq("waiting_approval_id", approvalId).eq("status", "running");
  if (waiting.error) throw new HubError(waiting.error.message, 500);
  for (const run of (waiting.data ?? []) as LoopRun[]) {
    const loop = (await db.from("loops").select("*").eq("id", run.loop_id).eq("workspace_id", run.workspace_id).maybeSingle()).data as Loop | null;
    if (!loop || loop.archived_at) continue;
    const steps = await stepsFor(loop.id, loop.workspace_id);
    const step = steps.find((item) => item.use_approval_id === approvalId && item.kind === "agent");
    if (!step || stepIsBlocked(step)) continue;
    await openStep(loop, run, steps, step, null);
  }
}

async function earlierNotes(workspaceId: string, runId: string, knownTasks?: Task[]): Promise<{ title: string; summary: string }[]> {
  const tasks = knownTasks
    ? { data: knownTasks, error: null }
    : await db.from("tasks").select("title, result_summary, stage_index").eq("workspace_id", workspaceId).eq("loop_run_id", runId).order("stage_index");
  if (tasks.error) throw new HubError(tasks.error.message, 500);
  const seen = new Set<string>();
  const notes: { title: string; summary: string }[] = [];
  for (const row of (tasks.data ?? []) as { title: string; result_summary: string | null }[]) {
    const summary = row.result_summary?.trim() ?? "";
    if (!summary || seen.has(summary)) continue;
    seen.add(summary);
    notes.push({ title: row.title, summary });
  }
  const approvals = await db.from("loop_approvals").select("summary, response, status, step_position").eq("workspace_id", workspaceId).eq("loop_run_id", runId).order("step_position");
  if (approvals.error) throw new HubError(approvals.error.message, 500);
  for (const row of (approvals.data ?? []) as { summary: string; response: string | null; status: string; step_position: number }[]) {
    if (row.status === "open") continue;
    const summary = row.summary.trim();
    const response = row.response?.trim() ?? "";
    if (seen.has(summary)) {
      if (response && !seen.has(response)) {
        seen.add(response);
        notes.push({ title: `Approval ${row.step_position + 1}`, summary: response });
      }
      continue;
    }
    const text = response ? `${summary}\n${response}` : summary;
    if (!text || seen.has(text)) continue;
    seen.add(text);
    notes.push({ title: `Approval ${row.step_position + 1}`, summary: text });
  }
  return notes;
}

async function previousOutput(task: Task): Promise<PreviousOutput> {
  const kind = asKind(task.expected_output);
  const vote = await voteHandoffForTask(task.workspace_id, task.id, task);
  if (kind === "contacts") {
    const rows = await listTaskContacts(task.workspace_id, task.id);
    return {
      kind,
      text: task.result_summary,
      files: [],
      items: [],
      vote,
      contacts: rows.filter((row) => row.decision === "accepted").map((row) => ({
        id: row.id,
        name: row.name,
        email: row.email,
        company: row.company,
        role: row.role,
        url: row.url,
        about: row.about,
        fit_reason: row.fit_reason,
        sources: row.sources,
        outcome: row.outcome,
        outcome_note: row.outcome_note,
      })),
      emails: [],
    };
  }
  if (kind === "emails") {
    const emails = await listTaskEmails(task.workspace_id, task.id);
    return { kind, text: task.result_summary, files: [], items: [], contacts: [], emails: emails.filter((row) => row.status === "approved" || row.status === "sent" || row.status === "failed"), vote };
  }
  if (kind === "image_selects") {
    const imageSelects = await listTaskImageSelects(task.workspace_id, task.id);
    return { kind, text: task.result_summary, files: [], items: [], contacts: [], emails: [], vote, image_selects: imageSelects.filter((row) => row.selected).map((row) => ({ ...row, selected: true })) };
  }
  if (kind === "checklist") {
    const items = await cached(`checklist:${task.workspace_id}:${task.id}`, async () => db.from("loop_checklist_items").select("id, title, body, edited_title, edited_body, note, selected, round").eq("task_id", task.id).eq("workspace_id", task.workspace_id));
    const rows = ((items.data ?? []) as { id: string; title: string; body: string; edited_title?: string | null; edited_body?: string | null; note?: string | null; selected?: boolean | null }[])
      .filter((item) => item.selected === true);
    const images = rows.length ? await signedImagesByItem(task.workspace_id, rows.map((item) => item.id)) : new Map<string, { url: string; alt: string }[]>();
    const picked = rows.map((item) => ({
      title: item.edited_title?.trim() || item.title,
      body: item.edited_body?.trim() || item.body,
      note: item.note ?? null,
      edited_title: item.edited_title ?? null,
      edited_body: item.edited_body ?? null,
      images: (images.get(item.id) ?? []).map((image) => ({ url: image.url, alt: image.alt })),
    }));
    return { kind, text: task.result_summary, files: [], items: picked, contacts: [], emails: [], vote };
  }
  if (kind === "brief") return { kind, text: task.result_summary, files: [], items: [], contacts: [], emails: [] };
  const files = await db.from("loop_files").select("id, name, content_type").eq("task_id", task.id).eq("workspace_id", task.workspace_id);
  return {
    kind,
    text: task.result_summary,
    files: ((files.data ?? []) as { id: string; name: string; content_type: string }[]),
    items: [],
    contacts: [],
    emails: [],
  };
}

export async function assertLoopOutput(task: Task, summary: string): Promise<void> {
  if (!task.loop_run_id) return;
  const kind = asKind(task.expected_output ?? "brief");
  if (!task.expected_output && kind === "brief") return;
  const spec = normalizeSpec(kind, task.output_spec);
  if (kind === "brief") {
    if (summary.trim().length < BRIEF_MIN) throw new HubError(missingOutputMessage(kind), 409);
    return;
  }
  if (kind === "checklist") {
    const items = await db.from("loop_checklist_items").select("id").eq("task_id", task.id).eq("workspace_id", task.workspace_id);
    if (items.error) throw new HubError(items.error.message, 500);
    const count = (items.data ?? []).length;
    const min = spec.min_items ?? 1;
    const max = spec.max_items ?? 20;
    if (count < min || count > max) throw new HubError(count ? `This checklist needs between ${min} and ${max} items.` : missingOutputMessage(kind), 409);
    return;
  }
  if (kind === "contacts") {
    const rows = await listTaskContacts(task.workspace_id, task.id);
    const min = spec.min_items ?? 1;
    const max = spec.max_items ?? 25;
    if (rows.length < min || rows.length > max) throw new HubError(rows.length ? `This step needs between ${min} and ${max} contacts.` : missingOutputMessage(kind), 409);
    return;
  }
  if (kind === "emails") {
    const rows = await listTaskEmails(task.workspace_id, task.id);
    const min = spec.min_items ?? 1;
    const max = spec.max_items ?? 10;
    if (rows.length < min || rows.length > max) throw new HubError(rows.length ? `This step needs between ${min} and ${max} email drafts.` : missingOutputMessage(kind), 409);
    return;
  }
  if (kind === "image_selects") {
    const rows = await listTaskImageSelects(task.workspace_id, task.id);
    const min = spec.min_items ?? 1;
    const max = spec.max_items ?? 12;
    if (rows.length < min || rows.length > max) throw new HubError(rows.length ? `This step needs between ${min} and ${max} image selects.` : missingOutputMessage(kind), 409);
    return;
  }
  const wanted = kind === "pdf" ? "application/pdf" : kind === "docx" ? DOCX_TYPE : "text/csv";
  const files = await db.from("loop_files").select("content_type").eq("task_id", task.id).eq("workspace_id", task.workspace_id);
  if (files.error) throw new HubError(files.error.message, 500);
  const match = ((files.data ?? []) as { content_type: string }[]).some((file) => file.content_type === wanted);
  if (!match || !summary.trim()) throw new HubError(missingOutputMessage(kind), 409);
}

export async function putLoopChecklist(
  agent: Agent,
  input: { task_id: string; items: { id: string; title: string; body?: string; metadata?: Record<string, unknown>; images?: ChecklistImageInput[] }[] },
) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const found = await db.from("tasks").select("*").eq("id", input.task_id).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const task = found.data as Task | null;
  if (!task || task.claimed_by !== agent.id || task.status !== "claimed" || asKind(task.expected_output) !== "checklist") {
    throw new HubError("You can send a checklist only for the checklist step you hold", 403);
  }
  if (!task.loop_run_id) throw new HubError("This task is not a loop step. Send the checklist with put_task_checklist.", 400);
  const spec = normalizeSpec("checklist", task.output_spec);
  const max = spec.max_items ?? 20;
  if (!input.items.length) throw new HubError("An empty checklist is rejected.", 400);
  if (input.items.length > Math.min(max, CHECKLIST_HARD_CAP)) throw new HubError(`A checklist can have at most ${Math.min(max, CHECKLIST_HARD_CAP)} items.`, 400);
  const prior = await db.from("tasks").select("id").eq("workspace_id", task.workspace_id).eq("loop_run_id", task.loop_run_id).eq("stage_index", task.stage_index);
  if (prior.error) throw new HubError(prior.error.message, 500);
  const round = ((prior.data ?? []) as { id: string }[]).filter((row) => row.id !== task.id).length + 1;
  const prepared = new Map<string, PreparedChecklistImage[]>();
  for (const item of input.items) {
    prepared.set(item.id.trim().slice(0, 80), await prepareChecklistImages(task, item.images ?? []));
  }
  const adding = [...prepared.values()].reduce((sum, images) => sum + images.length, 0);
  await assertChecklistImageRoom(task.workspace_id, task.loop_run_id!, task.id, round, adding);
  await discardChecklistImages(task.workspace_id, task.id, round);
  const removed = await db.from("loop_checklist_items").delete().eq("task_id", task.id).eq("round", round).eq("workspace_id", task.workspace_id);
  if (removed.error) throw new HubError(removed.error.message, 500);
  const rows = input.items.map((item) => ({
    workspace_id: task.workspace_id,
    loop_run_id: task.loop_run_id,
    task_id: task.id,
    round,
    agent_item_id: item.id.trim().slice(0, 80),
    title: item.title.trim().slice(0, 200),
    body: (item.body ?? "").trim().slice(0, 4000),
    metadata: item.metadata ?? {},
    selected: null,
  }));
  if (rows.some((row) => !row.agent_item_id || !row.title)) throw new HubError("Each item needs an id and a title.", 400);
  const inserted = await db.from("loop_checklist_items").insert(rows).select("id, agent_item_id");
  if (inserted.error) throw new HubError(inserted.error.message, 500);
  let images = 0;
  for (const row of (inserted.data ?? []) as { id: string; agent_item_id: string }[]) {
    const imagesForItem = prepared.get(row.agent_item_id) ?? [];
    if (!imagesForItem.length) continue;
    images += await storePreparedImages({
      workspaceId: task.workspace_id,
      runId: task.loop_run_id!,
      taskId: task.id,
      itemId: row.id,
      round,
      agentId: agent.id,
      images: imagesForItem,
    });
  }
  return { task_id: task.id, round, count: rows.length, images };
}

export async function putTaskChecklist(
  agent: Agent,
  input: { task_id: string; items: { id: string; title: string; body?: string }[] },
) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const found = await db.from("tasks").select("*").eq("id", input.task_id).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const task = found.data as Task | null;
  if (!task || task.claimed_by !== agent.id || task.status !== "claimed" || asKind(task.expected_output) !== "checklist") {
    throw new HubError("You can send a checklist only for the checklist task you hold", 403);
  }
  if (task.loop_run_id) throw new HubError("This is a loop step. Send the checklist with put_loop_checklist.", 400);
  if (!input.items.length) throw new HubError("An empty checklist is rejected.", 400);
  if (input.items.length > CHECKLIST_HARD_CAP) throw new HubError(`A checklist can have at most ${CHECKLIST_HARD_CAP} items.`, 400);
  const removed = await db.from("loop_checklist_items").delete().eq("task_id", task.id).eq("round", 1).eq("workspace_id", task.workspace_id);
  if (removed.error) throw new HubError(removed.error.message, 500);
  const rows = input.items.map((item) => ({
    workspace_id: task.workspace_id,
    loop_run_id: null,
    task_id: task.id,
    round: 1,
    agent_item_id: item.id.trim().slice(0, 80),
    title: item.title.trim().slice(0, 200),
    body: (item.body ?? "").trim().slice(0, 4000),
    metadata: {},
    selected: null,
  }));
  if (rows.some((row) => !row.agent_item_id || !row.title)) throw new HubError("Each item needs an id and a title.", 400);
  const inserted = await db.from("loop_checklist_items").insert(rows).select("id");
  if (inserted.error) throw new HubError(inserted.error.message, 500);
  return { task_id: task.id, count: rows.length };
}

export async function listTaskChecklist(workspaceId: string, taskId: string) {
  const items = await db.from("loop_checklist_items").select("id, agent_item_id, title, body, selected, note").eq("workspace_id", workspaceId).eq("task_id", taskId).order("created_at");
  if (items.error) throw new HubError(items.error.message, 500);
  return (items.data ?? []) as { id: string; agent_item_id: string; title: string; body: string; selected: boolean | null; note: string | null }[];
}

export async function saveTaskChecklistPicks(workspaceId: string, taskId: string, picks: { id: string; selected: boolean }[], userId?: string) {
  if (userId) await assertCanDecideOutput(userId, workspaceId, taskId);
  const task = (await db.from("tasks").select("*").eq("id", taskId).eq("workspace_id", workspaceId).maybeSingle()).data as Task | null;
  if (!task) throw new HubError("Not found", 404);
  const mode = pickForTask(task);
  if (mode === "vote") throw new HubError("This checklist is a vote. Rank the items instead of checking them.", 409);
  const items = await listTaskChecklist(workspaceId, taskId);
  if (mode === "single") {
    const chosen = picks.filter((pick) => pick.selected);
    if (chosen.length > 1) throw new HubError("This checklist allows one pick.", 400);
  }
  for (const pick of picks) {
    const item = items.find((row) => row.id === pick.id || row.agent_item_id === pick.id);
    if (!item) continue;
    const saved = await db.from("loop_checklist_items").update({ selected: pick.selected }).eq("id", item.id).eq("workspace_id", workspaceId);
    if (saved.error) throw new HubError(saved.error.message, 500);
    if (mode === "single" && pick.selected) {
      for (const other of items) {
        if (other.id === item.id) continue;
        const cleared = await db.from("loop_checklist_items").update({ selected: false }).eq("id", other.id).eq("workspace_id", workspaceId);
        if (cleared.error) throw new HubError(cleared.error.message, 500);
      }
    }
  }
  return listTaskChecklist(workspaceId, taskId);
}

export async function attachTaskFile(agent: Agent, input: { task_id: string; filename: string; content_base64: string; media_type: string }) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const found = await db.from("tasks").select("*").eq("id", input.task_id).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const task = found.data as Task | null;
  const kind = asKind(task?.expected_output);
  if (!task || task.claimed_by !== agent.id || task.status !== "claimed" || task.loop_run_id || (kind !== "pdf" && kind !== "docx" && kind !== "csv")) {
    throw new HubError("You can attach this file only to the PDF, Word, or CSV task you hold", 403);
  }
  const count = await db.from("loop_files").select("id").eq("task_id", task.id).eq("workspace_id", agent.workspace_id);
  if (count.error) throw new HubError(count.error.message, 500);
  if ((count.data ?? []).length >= 10) throw new HubError("This task already has 10 files", 400);
  const file = assertLoopFileInput(input.filename, input.media_type, input.content_base64);
  const id = crypto.randomUUID();
  const storagePath = `${agent.workspace_id}/tasks/${task.id}/${id}/${file.name}`;
  await storeLoopObject(storagePath, file.bytes, input.media_type);
  const inserted = await db.from("loop_files").insert({
    id,
    workspace_id: agent.workspace_id,
    loop_id: null,
    loop_run_id: null,
    task_id: task.id,
    step_position: null,
    name: file.name,
    content_type: input.media_type,
    size_bytes: file.bytes.byteLength,
    storage_path: storagePath,
    text_preview: input.media_type === DOCX_TYPE ? await docxPreview(file.bytes) : textPreview(input.media_type, file.bytes),
    created_by_agent: agent.id,
  }).select("id, name, content_type, size_bytes").single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not save the file", 500);
  return inserted.data;
}

export async function listTaskFiles(workspaceId: string, taskId: string) {
  const files = await db.from("loop_files").select("id, name, content_type, size_bytes, storage_path").eq("workspace_id", workspaceId).eq("task_id", taskId);
  if (files.error) throw new HubError(files.error.message, 500);
  const listed = (files.data ?? []) as { id: string; name: string; content_type: string; size_bytes: number; storage_path: string }[];
  const urls = await signLoopObjects(listed.map((file) => file.storage_path));
  return listed.map((file) => ({ id: file.id, name: file.name, content_type: file.content_type, size_bytes: file.size_bytes, url: urls.get(file.storage_path) ?? "" }));
}

async function openAgentStep(
  loop: Loop,
  run: LoopRun,
  step: LoopStepRow,
  note?: { label: string; text: string },
  agentId?: string,
  from?: Task | null,
): Promise<Task> {
  const assignee = agentId ?? step.agent_id;
  if (!assignee) throw new HubError(`Loop step "${step.title}" has no assistant`, 409);
  const kind = asKind(step.expected_output);
  const spec = normalizeSpec(kind, step.output_spec);
  const notes = await earlierNotes(loop.workspace_id, run.id);
  const previous = from ? await previousOutput(from) : null;
  const parts = [step.instructions || step.title, OUTPUT_EXPECTATION[kind]];
  if (previous?.kind === "checklist" && previous.items.length) parts.push(`These picked items are the input for this step.\n${formatPrevious(previous)}`);
  else if (previous) parts.push(formatPrevious(previous));
  if (note) parts.push(`--- ${note.label} ---\n${note.text}`);
  if (notes.length) parts.push(`--- Earlier steps ---\n${notes.map((item) => `${item.title}\n${item.summary}`).join("\n\n")}`);
  await releaseParkedTasks(loop.workspace_id, run.id, step.position);
  const blocked = stepIsBlocked(step);
  const openApprovals = await db.from("loop_approvals").select("id, step_position").eq("loop_run_id", run.id).eq("workspace_id", loop.workspace_id).eq("status", "open");
  if (openApprovals.error) throw new HubError(openApprovals.error.message, 500);
  if (((openApprovals.data ?? []) as { step_position?: number }[]).some((row) => Number(row.step_position) < step.position)) {
    throw new HubError("This step is waiting on approval", 409);
  }
  const task = must(
    await db
      .from("tasks")
      .insert({
        workspace_id: loop.workspace_id,
        title: `${loop.name}: ${step.title}`,
        brief: parts.join("\n\n"),
        status: "queued",
        priority: 3,
        assignee_agent_id: blocked ? null : assignee,
        pending_agent_id: blocked ? assignee : null,
        use_approval_status: blocked ? (step.use_approval_status === "declined" || step.use_approval_status === "revoked" ? "declined" : "pending") : null,
        use_approval_id: blocked ? step.use_approval_id ?? null : null,
        is_human: false,
        loop_run_id: run.id,
        stage_index: step.position,
        input_artifact_ids: [],
        output_artifact_ids: [],
        expected_output: kind,
        output_spec: spec,
        last_release_reason: note?.label === "Rework" ? REWORK_MARKER : null,
      })
      .select("*")
      .single(),
    "Loop step task",
  ) as Task;
  forget(`run-tasks:${loop.workspace_id}:${run.id}`);
  await logActivity(loop.workspace_id, null, task.id, "stage_opened", { loop: loop.slug, stage: step.title, index: step.position, kind: "loop_step" });
  if (!blocked) emitWorkReady({ workspaceId: loop.workspace_id, agentId: assignee, reason: note?.label === "Rework" || note?.label === "Sent back" ? "rework" : "loop_step", taskId: task.id });
  return task;
}

async function openApproval(loop: Loop, run: LoopRun, step: LoopStepRow, from: Task | null, reviewMode: CompletionMode = "approval"): Promise<string> {
  const reviewNote = typeof step.output_spec?.review_note === "string" ? step.output_spec.review_note.trim() : "";
  const written = from?.expected_output === "image_selects"
    ? ((from as { inbox_summary?: string | null }).inbox_summary?.trim() || from.result_summary?.trim())
    : from?.result_summary?.trim();
  const summary = [written, reviewNote].filter(Boolean).join("\n\n") || step.instructions.trim() || "Please review this step.";
  const row = must(
    await db
      .from("loop_approvals")
      .insert({
        workspace_id: loop.workspace_id,
        loop_id: loop.id,
        loop_run_id: run.id,
        step_position: step.position,
        previous_task_id: from?.id ?? null,
        agent_id: from?.claimed_by ?? null,
        summary,
        status: "open",
        review_mode: reviewMode,
      })
      .select("id")
      .single(),
    "Approval",
  ) as { id: string };
  await logActivity(loop.workspace_id, from?.claimed_by ?? null, from?.id ?? null, "approval_requested", { loop: loop.slug, approval_id: row.id, step: step.position });
  await openHumanReviewTask(loop, run, step, from, summary);
  return row.id;
}

async function completeReviewTask(task: Task, user: { id: string }) {
  if (!["awaiting_human", "in_review"].includes(task.status)) throw new HubError(`Task is ${task.status}`, 409);
  if (!task.loop_run_id || task.stage_index == null) throw new HubError("This review is not attached to a loop", 409);
  const found = await db.from("loop_approvals").select("id").eq("workspace_id", task.workspace_id).eq("loop_run_id", task.loop_run_id).eq("step_position", task.stage_index).eq("status", "open").maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const approval = found.data as { id: string } | null;
  if (!approval) throw new HubError("This review is already closed", 409);
  if (task.parent_task_id) {
    const previous = (await db.from("tasks").select("*").eq("id", task.parent_task_id).eq("workspace_id", task.workspace_id).maybeSingle()).data as Task | null;
    if (previous && pickForTask(previous) === "vote") await assertVoteDecided(task.workspace_id, previous);
  }
  const result = await approveLoopApproval({ userId: user.id, workspaceId: task.workspace_id, approvalId: approval.id });
  return { ok: true as const, ...result };
}

export async function createNamedLoop(input: { userId: string; workspaceId: string; name: string }): Promise<{ id: string; name: string; slug: string }> {
  await requireMembership(input.userId, input.workspaceId);
  const name = input.name.trim();
  if (name.length < 1 || name.length > 80) throw new HubError("Name must be 1-80 characters", 400);
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "loop";
  let slug = base;
  for (let n = 2; n < 50; n += 1) {
    const existing = await db.from("loops").select("id").eq("workspace_id", input.workspaceId).eq("slug", slug).maybeSingle();
    if (existing.error) throw new HubError(existing.error.message, 500);
    if (!existing.data) break;
    slug = `${base}-${n}`.slice(0, 48);
  }
  const workspace = await db.from("workspaces").select("timezone").eq("id", input.workspaceId).maybeSingle();
  const workspaceZone = (workspace.data as { timezone?: string } | null)?.timezone;
  const timezone = workspaceZone && isTimezone(workspaceZone) ? workspaceZone : DEFAULT_TIMEZONE;
  const created = await db
    .from("loops")
    .insert({
      workspace_id: input.workspaceId,
      slug,
      name,
      description: null,
      cron: null,
      is_active: false,
      stages: [],
      schedule_kind: "manual",
      schedule_timezone: timezone,
      created_by: input.userId,
    })
    .select("id, name, slug")
    .single();
  if (created.error || !created.data) throw new HubError(created.error?.message ?? "Could not create the loop", 500);
  return created.data as { id: string; name: string; slug: string };
}

/** Change the display name. The slug stays put so existing links keep working. */
export async function renameLoop(input: { userId: string; workspaceId: string; loopId: string; name: string }): Promise<{ id: string; name: string }> {
  await requireMembership(input.userId, input.workspaceId);
  await assertCanMutateLoop(input.userId, input.workspaceId, input.loopId);
  const name = input.name.trim();
  if (name.length < 1 || name.length > 80) throw new HubError("Name must be 1-80 characters", 400);
  const found = await db.from("loops").select("id, archived_at").eq("id", input.loopId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const loop = found.data as { id: string; archived_at?: string | null } | null;
  if (!loop || loop.archived_at) throw new HubError("Not found", 404);
  const saved = await db.from("loops").update({ name }).eq("id", loop.id).eq("workspace_id", input.workspaceId).select("id, name").single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not rename the loop", 500);
  return saved.data as { id: string; name: string };
}

export async function saveLoopSteps(
  input: {
    userId: string;
    workspaceId: string;
    loopId: string;
    steps: { kind: "agent" | "approval"; title: string; instructions?: string; agent_id?: string | null; expected_output?: string; output_spec?: unknown; completion_mode?: unknown; reviewer_ids?: string[]; document_destination?: unknown; document_folder_id?: string | null; stage_done?: unknown }[];
  },
) {
  await requireMembership(input.userId, input.workspaceId);
  await assertCanMutateLoop(input.userId, input.workspaceId, input.loopId);
  const loop = await db.from("loops").select("id").eq("id", input.loopId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (loop.error) throw new HubError(loop.error.message, 500);
  if (!loop.data) throw new HubError("Not found", 404);
  if (input.steps.length > 30) throw new HubError("A loop can have at most 30 steps", 400);
  const stored = await db.from("loop_steps").select("kind").eq("loop_id", input.loopId).eq("workspace_id", input.workspaceId);
  if (stored.error) throw new HubError(stored.error.message, 500);
  const existingApprovals = ((stored.data ?? []) as { kind?: string }[]).filter((step) => step.kind === "approval").length;
  const nextApprovals = input.steps.filter((step) => step.kind === "approval").length;
  if (nextApprovals > existingApprovals) throw new HubError("Reviewers are chosen on the step. A separate approval step is no longer added.", 400);
  const rows = [];
  for (let position = 0; position < input.steps.length; position += 1) {
    const step = input.steps[position];
    const title = step.title?.trim() ?? "";
    if (title.length < 1 || title.length > 200) throw new HubError("Each step needs a title of 1-200 characters", 400);
    const instructions = (step.instructions ?? "").trim();
    if (instructions.length > 8000) throw new HubError("Instructions must be 8000 characters or fewer", 400);
    const kind = step.kind === "agent" ? asKind(step.expected_output) : "brief";
    const spec = normalizeSpec(kind, step.output_spec);
    const reviewsOnStep = step.kind === "agent" && (kind === "contacts" || kind === "emails" || kind === "image_selects" || (kind === "checklist" && input.steps[position + 1]?.kind !== "approval"));
    if (step.kind === "agent" && kind === "emails" && (step.completion_mode === "read" || step.completion_mode === "progress")) {
      throw new HubError("Email drafts must wait for a person to approve them.", 400);
    }
    if (step.kind === "agent" && kind === "image_selects" && (step.completion_mode === "read" || step.completion_mode === "progress")) {
      throw new HubError("Image selects must wait for a person to approve them.", 400);
    }
    const mode = reviewsOnStep ? "approval" : completionMode(step.completion_mode);
    const destination = step.document_destination === "personal" || step.document_destination === "folder" ? step.document_destination : "none";
    const documentFolderId = destination === "folder" && step.document_folder_id ? step.document_folder_id : null;
    if (step.kind === "approval") {
      const stageDone = stageDoneForSave({ kind: "approval", title, instructions, completion_mode: mode, stage_done: step.stage_done }, step.stage_done);
      rows.push({ workspace_id: input.workspaceId, loop_id: input.loopId, position, kind: "approval", title, instructions, agent_id: null, expected_output: "brief", output_spec: {}, completion_mode: mode, stage_done: stageDone, document_destination: "none", document_folder_id: null });
      continue;
    }
    if (step.kind !== "agent") throw new HubError("Each assistant step needs an assistant", 400);
    let agentId: string | null = null;
    if (step.agent_id) {
      const agent = await db.from("agents").select("id, is_active").eq("id", step.agent_id).eq("workspace_id", input.workspaceId).maybeSingle();
      if (agent.error) throw new HubError(agent.error.message, 500);
      const row = agent.data as { id: string; is_active: boolean } | null;
      if (!row) throw new HubError("Not found", 404);
      if (!row.is_active) throw new HubError("That assistant is inactive", 400);
      agentId = row.id;
    }
    if (documentFolderId) {
      const folder = await db.from("knowledge_folders").select("id, kind").eq("id", documentFolderId).eq("workspace_id", input.workspaceId).maybeSingle();
      if (folder.error) throw new HubError(folder.error.message, 500);
      const found = folder.data as { kind?: string } | null;
      if (!found || found.kind !== "shared") throw new HubError("Choose a shared folder, or Personal", 400);
    }
    const stageDone = stageDoneForSave({ kind: "agent", title, instructions, agent_id: agentId, expected_output: kind, completion_mode: mode, stage_done: step.stage_done }, step.stage_done);
    rows.push({ workspace_id: input.workspaceId, loop_id: input.loopId, position, kind: "agent", title, instructions, agent_id: agentId, expected_output: kind, output_spec: spec, completion_mode: mode, stage_done: stageDone, document_destination: destination, document_folder_id: documentFolderId });
  }
  const gates = await prepareLoopStepApprovals({
    userId: input.userId,
    workspaceId: input.workspaceId,
    loopId: input.loopId,
    steps: rows.map((row) => ({
      kind: String(row.kind),
      title: String(row.title),
      instructions: String(row.instructions ?? ""),
      agent_id: (row.agent_id as string | null) ?? null,
      expected_output: (row.expected_output as string | null) ?? null,
      output_spec: row.output_spec,
    })),
  });
  const stamped = rows.map((row, index) => ({ ...row, ...gates[index] }));
  const removed = await db.from("loop_steps").delete().eq("loop_id", input.loopId).eq("workspace_id", input.workspaceId);
  if (removed.error) throw new HubError(removed.error.message, 500);
  if (!stamped.length) return { steps: [] as LoopStepRow[] };
  const inserted = await db.from("loop_steps").insert(stamped).select("*").order("position");
  if (inserted.error) throw new HubError(inserted.error.message, 500);
  const steps = (inserted.data ?? []) as LoopStepRow[];
  for (const step of steps) {
    if (!step.use_approval_id) continue;
    const linked = await db.from("agent_use_approvals").update({ loop_step_id: step.id }).eq("id", step.use_approval_id).eq("workspace_id", input.workspaceId);
    if (linked.error) throw new HubError(linked.error.message, 500);
  }
  await replaceStepReviewers(input.workspaceId, input.loopId, steps.map((step, index) => ({
    id: step.id,
    reviewer_ids: needsHumanReview(input.steps[index] ?? {}) ? input.steps[index]?.reviewer_ids : [],
  })));
  const named = await reviewersByStep(input.workspaceId, input.loopId);
  return { steps: steps.map((step) => ({ ...step, reviewer_ids: named.get(step.id) ?? [] })) };
}

const DEFAULT_RUNS_LIMIT = 10;
const MAX_RUNS_LIMIT = 100;

function clampRunsLimit(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_RUNS_LIMIT;
  return Math.min(MAX_RUNS_LIMIT, Math.max(1, Math.floor(parsed)));
}

export async function listLoopDetail(input: { userId: string; workspaceId: string; loopId: string; runsLimit?: number; runsOffset?: number; includeRunId?: string | null }) {
  const membership = await requireMembership(input.userId, input.workspaceId);
  const loop = await db.from("loops").select("*").eq("id", input.loopId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (loop.error) throw new HubError(loop.error.message, 500);
  if (!loop.data || (loop.data as Loop).archived_at) throw new HubError("Not found", 404);
  const runsLimit = clampRunsLimit(input.runsLimit);
  const runsOffset = Math.max(0, Math.floor(Number(input.runsOffset) || 0));
  const [steps, runs, namedReviewers, agentRows, loopOwner] = await Promise.all([
    stepsFor(input.loopId, input.workspaceId),
    db.from("loop_runs").select("*").eq("loop_id", input.loopId).eq("workspace_id", input.workspaceId).order("started_at", { ascending: false }).range(runsOffset, runsOffset + runsLimit),
    reviewersByStep(input.workspaceId, input.loopId),
    db.from("agents").select("id, owner_user_id, created_by").eq("workspace_id", input.workspaceId),
    workspaceOwnerId(input.workspaceId),
  ]);
  if (runs.error) throw new HubError(runs.error.message, 500);
  if (agentRows.error) throw new HubError(agentRows.error.message, 500);
  const fetched = (runs.data ?? []) as LoopRun[];
  const runsHasMore = fetched.length > runsLimit;
  const page = fetched.slice(0, runsLimit);
  const includeRunId = input.includeRunId?.trim() || "";
  if (includeRunId && !page.some((run) => run.id === includeRunId)) {
    const extra = await db.from("loop_runs").select("*").eq("id", includeRunId).eq("loop_id", input.loopId).eq("workspace_id", input.workspaceId).maybeSingle();
    if (extra.error) throw new HubError(extra.error.message, 500);
    if (extra.data) page.push(extra.data as LoopRun);
  }
  const runIds = page.map((run) => run.id);
  const empty = { data: [] as unknown[], error: null };
  const [approvals, files, tasks, reworks, spawned] = await Promise.all([
    runIds.length ? db.from("loop_approvals").select("*").eq("workspace_id", input.workspaceId).in("loop_run_id", runIds).order("created_at") : empty,
    runIds.length ? db.from("loop_files").select("*").eq("workspace_id", input.workspaceId).in("loop_run_id", runIds).order("created_at") : empty,
    runIds.length ? db.from("tasks").select("id, title, status, stage_index, result_summary, assignee_agent_id, loop_run_id, completed_at, expected_output, last_release_reason").eq("workspace_id", input.workspaceId).in("loop_run_id", runIds) : empty,
    runIds.length ? db.from("loop_reworks").select("*").eq("workspace_id", input.workspaceId).in("loop_run_id", runIds).order("created_at") : empty,
    runIds.length ? db.from("tasks").select("id, title, status, source_loop_run_id").eq("workspace_id", input.workspaceId).in("source_loop_run_id", runIds) : empty,
  ]);
  if (approvals.error) throw new HubError(approvals.error.message, 500);
  if (files.error) throw new HubError(files.error.message, 500);
  if (tasks.error) throw new HubError(tasks.error.message, 500);
  if (reworks.error) throw new HubError(reworks.error.message, 500);
  if (spawned.error) throw new HubError(spawned.error.message, 500);
  const fileRows = (files.data ?? []) as LoopFileRow[];
  const taskRows = (tasks.data ?? []) as { id: string }[];
  const checklistForRun = taskRows.length
    ? await db.from("loop_checklist_items").select("id, task_id, round").eq("workspace_id", input.workspaceId).in("task_id", taskRows.map((task) => task.id))
    : empty;
  if (checklistForRun.error) throw new HubError(checklistForRun.error.message, 500);
  const checklistRows = (checklistForRun.data ?? []) as { id: string; task_id: string; round: number }[];
  const latestRound = new Map<string, number>();
  for (const item of checklistRows) latestRound.set(item.task_id, Math.max(latestRound.get(item.task_id) ?? 0, item.round));
  const currentItems = checklistRows.filter((item) => item.round === latestRound.get(item.task_id));
  const imageLoad = currentItems.length
    ? await db.from("loop_checklist_item_images").select("*").eq("workspace_id", input.workspaceId).in("item_id", currentItems.map((item) => item.id))
    : empty;
  if (imageLoad.error) throw new HubError(imageLoad.error.message, 500);
  const imageRows = ((imageLoad.data ?? []) as { id: string; item_id: string; storage_path: string; alt_text: string; sort: number }[]).sort((left, right) => left.sort - right.sort);
  const urls = await signLoopObjects([...fileRows.map((file) => file.storage_path), ...imageRows.map((image) => image.storage_path)]);
  const signed = fileRows.map((file) => ({ ...file, url: urls.get(file.storage_path) ?? "" }));
  const imagesByItem = new Map<string, { url: string; alt: string }[]>();
  for (const image of imageRows) {
    const url = urls.get(image.storage_path);
    if (!url) continue;
    const list = imagesByItem.get(image.item_id) ?? [];
    list.push({ url, alt: image.alt_text });
    imagesByItem.set(image.item_id, list);
  }
  const imagesByTask = new Map<string, { url: string; alt: string }[]>();
  for (const item of currentItems) {
    const list = imagesByTask.get(item.task_id) ?? [];
    list.push(...(imagesByItem.get(item.id) ?? []));
    imagesByTask.set(item.task_id, list);
  }
  const role = membership.role;
  const owners = new Map(((agentRows.data ?? []) as { id: string; owner_user_id?: string | null; created_by?: string | null }[]).map((agent) => [agent.id, agent.owner_user_id || agent.created_by || null]));
  return {
    loop: loop.data,
    steps: steps.map((step) => {
      const next = steps.find((item) => item.position === step.position + 1);
      const reviewerIds = [...new Set([...(namedReviewers.get(step.id) ?? []), ...(next?.kind === "approval" ? namedReviewers.get(next.id) ?? [] : [])])];
      const agentOwnerId = (step.agent_id ? owners.get(step.agent_id) : null) || loopOwner;
      return {
        ...step,
        reviewer_ids: namedReviewers.get(step.id) ?? [],
        can_request_rework: canRequestRework({ userId: input.userId, role, reviewerIds, agentOwnerId, loopStep: true }),
      };
    }),
    runs: page,
    runs_limit: runsLimit,
    runs_offset: runsOffset,
    runs_has_more: runsHasMore,
    approvals: approvals.data ?? [],
    files: signed,
    tasks: taskRows.map((task) => ({ ...task, images: imagesByTask.get(task.id) ?? [] })),
    reworks: reworks.data ?? [],
    spawned: spawned.data ?? [],
  };
}

export async function reviseLoopStepInstructions(input: {
  userId: string;
  workspaceId: string;
  loopId: string;
  position: number;
  instructions: string;
  loopRunId?: string | null;
}) {
  await requireMembership(input.userId, input.workspaceId);
  const instructions = input.instructions.trim();
  if (instructions.length > 8000) throw new HubError("Instructions must be 8000 characters or fewer", 400);
  const steps = await stepsFor(input.loopId, input.workspaceId);
  const step = steps.find((item) => item.position === input.position && item.kind === "agent");
  if (!step) throw new HubError("Not found", 404);
  if ((step.instructions ?? "") === instructions) return { changed: false, needs_approval: false };
  if (input.loopRunId) {
    const run = await db.from("loop_runs").select("id, loop_id").eq("id", input.loopRunId).eq("workspace_id", input.workspaceId).maybeSingle();
    if (run.error) throw new HubError(run.error.message, 500);
    const row = run.data as { id?: string; loop_id?: string } | null;
    if (!row || row.loop_id !== input.loopId) throw new HubError("Not found", 404);
  }
  const drafted = steps.map((item) => (item.id === step.id ? { ...item, instructions } : item));
  const gates = await prepareLoopStepApprovals({
    userId: input.userId,
    workspaceId: input.workspaceId,
    loopId: input.loopId,
    steps: drafted.map((item) => ({
      kind: item.kind,
      title: item.title,
      instructions: item.instructions ?? "",
      agent_id: item.agent_id,
      expected_output: item.expected_output ?? null,
      output_spec: item.output_spec ?? null,
    })),
  });
  const gate = gates[drafted.findIndex((item) => item.id === step.id)];
  const saved = await db
    .from("loop_steps")
    .update({ instructions, ...gate })
    .eq("id", step.id)
    .eq("workspace_id", input.workspaceId);
  if (saved.error) throw new HubError(saved.error.message, 500);
  const needsApproval = gate?.use_approval_status === "pending";
  if (input.loopRunId) {
    const noted = await db.from("loop_reworks").insert({
      workspace_id: input.workspaceId,
      loop_id: input.loopId,
      loop_run_id: input.loopRunId,
      step_position: step.position,
      task_id: null,
      previous_task_id: null,
      agent_id: step.agent_id,
      note: needsApproval
        ? "Updated the step instructions for future runs. The assistant's owner needs to approve the step again."
        : "Updated the step instructions for future runs.",
      created_by: input.userId,
    });
    if (noted.error) throw new HubError(noted.error.message, 500);
  }
  return { changed: true, needs_approval: needsApproval };
}

export async function requestRework(input: { userId: string; workspaceId: string; loopRunId: string; stepPosition: number; note: string }) {
  await requireMembership(input.userId, input.workspaceId);
  const note = input.note.trim();
  if (note.length < 1 || note.length > 8000) throw new HubError("Write a rework note of 1-8000 characters", 400);
  const run = (await db.from("loop_runs").select("*").eq("id", input.loopRunId).eq("workspace_id", input.workspaceId).maybeSingle()).data as LoopRun | null;
  if (!run || (run.status !== "running" && run.status !== "done")) throw new HubError("Not found", 404);
  const loop = (await db.from("loops").select("*").eq("id", run.loop_id).eq("workspace_id", input.workspaceId).maybeSingle()).data as Loop | null;
  if (!loop) throw new HubError("Not found", 404);
  const steps = await stepsFor(loop.id, input.workspaceId);
  const direct = steps.find((item) => item.position === input.stepPosition && item.kind === "agent");
  const step = direct ?? [...steps].reverse().find((item) => item.kind === "agent" && item.position < input.stepPosition);
  const done = await db
    .from("tasks")
    .select("*")
    .eq("workspace_id", input.workspaceId)
    .eq("loop_run_id", run.id)
    .eq("stage_index", step?.position ?? input.stepPosition)
    .in("status", ["done", "failed"])
    .order("completed_at", { ascending: false })
    .limit(1);
  if (done.error) throw new HubError(done.error.message, 500);
  const previous = ((done.data ?? []) as Task[])[0];
  if (!previous) throw new HubError("That step has not been finished yet", 409);
  const agentId = previous.assignee_agent_id ?? step?.agent_id ?? null;
  if (!agentId || !step) throw new HubError("That step has no assistant to send it back to", 409);
  const next = steps.find((item) => item.position === step.position + 1);
  const namedMap = await reviewersByStep(input.workspaceId, loop.id);
  const named = [...new Set([...(namedMap.get(step.id) ?? []), ...(next?.kind === "approval" ? namedMap.get(next.id) ?? [] : [])])];
  const assignees = named.length ? named : await assigneesForStep({ workspaceId: input.workspaceId, step });
  if (!canRequestRework({ userId: input.userId, reviewerIds: named, loopStep: true, agentOwnerId: named.length ? null : assignees[0] ?? null })) {
    throw new HubError("Only an assigned reviewer can request rework", 403);
  }
  const later = await db.from("tasks").select("id, status, stage_index").eq("workspace_id", input.workspaceId).eq("loop_run_id", run.id);
  if (later.error) throw new HubError(later.error.message, 500);
  for (const row of (later.data ?? []) as { id: string; status?: string; stage_index?: number | null }[]) {
    if (row.stage_index == null || row.status === "cancelled") continue;
    if (row.stage_index === step.position && (row.status === "queued" || row.status === "claimed")) {
      const replaced = await db.from("tasks").update({ status: "cancelled", claimed_by: null, lease_expires_at: null, scheduled_for: null, last_release_reason: SUPERSEDED_MARKER }).eq("id", row.id).eq("workspace_id", input.workspaceId);
      if (replaced.error) throw new HubError(replaced.error.message, 500);
      continue;
    }
    if (row.stage_index <= step.position) continue;
    const patch: Record<string, unknown> = { last_release_reason: STALE_MARKER };
    if (row.status === "queued" || row.status === "claimed") {
      patch.status = "queued";
      patch.claimed_by = null;
      patch.lease_expires_at = null;
      patch.scheduled_for = STALE_HOLD;
    }
    const marked = await db.from("tasks").update(patch).eq("id", row.id).eq("workspace_id", input.workspaceId);
    if (marked.error) throw new HubError(marked.error.message, 500);
  }
  const openApprovals = await db.from("loop_approvals").select("id, step_position").eq("workspace_id", input.workspaceId).eq("loop_run_id", run.id).eq("status", "open");
  if (openApprovals.error) throw new HubError(openApprovals.error.message, 500);
  for (const row of (openApprovals.data ?? []) as { id: string; step_position?: number }[]) {
    if (Number(row.step_position) < step.position) continue;
    const closed = await db.from("loop_approvals").update({ status: "changes_requested", response: "Needs re-review", resolved_at: new Date().toISOString() }).eq("id", row.id).eq("workspace_id", input.workspaceId);
    if (closed.error) throw new HubError(closed.error.message, 500);
  }
  await closeHumanReviewTasks(input.workspaceId, run.id, step.position, "cancelled", note);
  const reopened = await db.from("loop_runs").update({ status: "running", completed_at: null, current_stage: step.position, waiting_on: null, waiting_approval_id: null }).eq("id", run.id).eq("workspace_id", input.workspaceId);
  if (reopened.error) throw new HubError(reopened.error.message, 500);
  if (run.status === "done") {
    const active = await db.from("loops").update({ is_active: true }).eq("id", loop.id).eq("workspace_id", input.workspaceId);
    if (active.error) throw new HubError(active.error.message, 500);
  }
  if (stepIsBlocked(step)) {
    const waiting = await db.from("loop_runs").update({ waiting_on: "approval", waiting_approval_id: step.use_approval_id ?? null, status: "running", current_stage: step.position }).eq("id", run.id).eq("workspace_id", input.workspaceId);
    if (waiting.error) throw new HubError(waiting.error.message, 500);
    const recorded = await db
      .from("loop_reworks")
      .insert({
        workspace_id: input.workspaceId,
        loop_id: loop.id,
        loop_run_id: run.id,
        step_position: step.position,
        task_id: null,
        previous_task_id: previous.id,
        agent_id: agentId,
        note,
        created_by: input.userId,
      })
      .select("id")
      .single();
    if (recorded.error) throw new HubError(recorded.error.message, 500);
    return { task_id: null, agent_id: agentId, rework_count: 0, needs_approval: true };
  }
  const task = await openAgentStep(loop, run, step, { label: "Rework", text: note }, agentId);
  const recorded = await db
    .from("loop_reworks")
    .insert({
      workspace_id: input.workspaceId,
      loop_id: loop.id,
      loop_run_id: run.id,
      step_position: step.position,
      task_id: task.id,
      previous_task_id: previous.id,
      agent_id: agentId,
      note,
      created_by: input.userId,
    })
    .select("id")
    .single();
  if (recorded.error) throw new HubError(recorded.error.message, 500);
  const history = await db.from("loop_reworks").select("id").eq("workspace_id", input.workspaceId).eq("loop_run_id", run.id).eq("step_position", step.position);
  if (history.error) throw new HubError(history.error.message, 500);
  await logActivity(input.workspaceId, null, task.id, "rework_requested", { note, agent_id: agentId, count: (history.data ?? []).length });
  return { task_id: task.id, agent_id: agentId, rework_count: (history.data ?? []).length };
}

export async function listOpenApprovals(workspaceId: string, userId?: string) {
  const result = await db.from("loop_approvals").select("*").eq("workspace_id", workspaceId).eq("status", "open").order("created_at", { ascending: false });
  if (result.error) throw new HubError(result.error.message, 500);
  const approvals = (result.data ?? []) as LoopApprovalRow[];
  if (!approvals.length) return [];
  await ensureReviewTasks(workspaceId, approvals);
  const runIds = approvals.map((approval) => approval.loop_run_id);
  const loopIds = approvals.map((approval) => approval.loop_id);
  const taskIds = approvals.map((approval) => approval.previous_task_id).filter((id): id is string => Boolean(id));
  const empty = { data: [] as unknown[], error: null };
  const [files, loops, stepRows, tasks, checklist, reviewerMap, signoffRows, loopOwner, contactRows, emailRows] = await Promise.all([
    db.from("loop_files").select("id, name, content_type, size_bytes, step_position, loop_run_id").eq("workspace_id", workspaceId).in("loop_run_id", runIds),
    db.from("loops").select("id, name").eq("workspace_id", workspaceId).in("id", loopIds),
    db.from("loop_steps").select("id, loop_id, position, kind, title, instructions, agent_id").eq("workspace_id", workspaceId).in("loop_id", loopIds),
    taskIds.length ? db.from("tasks").select("id, expected_output, output_spec").in("id", taskIds).eq("workspace_id", workspaceId) : empty,
    taskIds.length ? db.from("loop_checklist_items").select("*").eq("workspace_id", workspaceId).in("task_id", taskIds) : empty,
    reviewersByStep(workspaceId),
    db.from("loop_approval_signoffs").select("approval_id, user_id, decision").eq("workspace_id", workspaceId).in("approval_id", approvals.map((approval) => approval.id)),
    workspaceOwnerId(workspaceId),
    taskIds.length ? db.from("loop_contacts").select("*").eq("workspace_id", workspaceId).in("task_id", taskIds) : empty,
    taskIds.length ? db.from("loop_emails").select("*").eq("workspace_id", workspaceId).in("task_id", taskIds) : empty,
  ]);
  if (files.error) throw new HubError(files.error.message, 500);
  if (loops.error) throw new HubError(loops.error.message, 500);
  if (stepRows.error) throw new HubError(stepRows.error.message, 500);
  if (tasks.error) throw new HubError(tasks.error.message, 500);
  if (checklist.error) throw new HubError(checklist.error.message, 500);
  if (signoffRows.error) throw new HubError(signoffRows.error.message, 500);
  if (contactRows.error) throw new HubError(contactRows.error.message, 500);
  if (emailRows.error) throw new HubError(emailRows.error.message, 500);
  const names = new Map(((loops.data ?? []) as { id: string; name: string }[]).map((loop) => [loop.id, loop.name]));
  const agentIds = [...new Set(((stepRows.data ?? []) as { agent_id?: string | null }[]).map((step) => step.agent_id).filter((id): id is string => Boolean(id)))];
  const agentRows = agentIds.length ? await db.from("agents").select("id, name, owner_user_id, created_by").eq("workspace_id", workspaceId).in("id", agentIds) : { data: [], error: null };
  if (agentRows.error) throw new HubError(agentRows.error.message, 500);
  const agentById = new Map(((agentRows.data ?? []) as { id: string; name: string; owner_user_id?: string | null; created_by?: string | null }[]).map((agent) => [agent.id, agent]));
  const taskById = new Map(((tasks.data ?? []) as { id: string; expected_output?: string | null; output_spec?: OutputSpec | null }[]).map((task) => [task.id, task]));
  const checklistRows = (checklist.data ?? []) as { id: string; task_id: string; round: number }[];
  const visibleItems = approvals.flatMap((approval) => {
    const items = checklistRows.filter((item) => item.task_id === approval.previous_task_id);
    const round = items.reduce((max, item) => Math.max(max, item.round), 0);
    return items.filter((item) => item.round === round);
  });
  const [images, imageSelectsByTask] = await Promise.all([
    signedImagesByItem(workspaceId, visibleItems.map((item) => item.id)),
    listImageSelectsForTasks(workspaceId, taskIds),
  ]);
  const signoffMap = new Map<string, { user_id: string; decision: "approved" | "rejected" | "changes_requested" }[]>();
  for (const row of (signoffRows.data ?? []) as { approval_id?: string; user_id?: string; decision?: string }[]) {
    if (!row.approval_id || !row.user_id) continue;
    if (row.decision !== "approved" && row.decision !== "rejected" && row.decision !== "changes_requested") continue;
    signoffMap.set(row.approval_id, [...(signoffMap.get(row.approval_id) ?? []), { user_id: row.user_id, decision: row.decision }]);
  }
  const ownerByAgent = new Map([...agentById].map(([id, agent]) => [id, agent.owner_user_id || agent.created_by || null]));
  const stepList = (stepRows.data ?? []) as { id: string; loop_id: string; position: number; kind: string; agent_id: string | null }[];
  const contactsByTask = new Map<string, Record<string, unknown>[]>();
  for (const row of (contactRows.data ?? []) as Record<string, unknown>[]) {
    const taskId = String(row.task_id);
    contactsByTask.set(taskId, [...(contactsByTask.get(taskId) ?? []), row]);
  }
  const emailsByTask = new Map<string, Record<string, unknown>[]>();
  for (const row of (emailRows.data ?? []) as Record<string, unknown>[]) {
    const taskId = String(row.task_id);
    emailsByTask.set(taskId, [...(emailsByTask.get(taskId) ?? []), row]);
  }
  const visibleApprovals = approvals.filter((approval) => {
    if (!userId) return true;
    const at = stepList.find((step) => step.loop_id === approval.loop_id && step.position === approval.step_position);
    const named = at ? reviewerMap.get(at.id) ?? [] : [];
    if (!named.length) return true;
    const before = stepList.find((step) => step.loop_id === approval.loop_id && step.position === approval.step_position - 1);
    const assignees = resolveAssignees(named, named.length ? null : fallbackOwner(at, before, ownerByAgent, loopOwner));
    return assignees.includes(userId);
  });
  const itemsByTask = new Map<string, ReturnType<typeof voteItemsFromRows>>();
  for (const taskId of taskIds) {
    const source = taskById.get(taskId);
    const kind = asKind(source?.expected_output);
    if (kind === "checklist") itemsByTask.set(taskId, voteItemsFromRows(kind, checklistRows.filter((item) => item.task_id === taskId) as unknown as Record<string, unknown>[]));
    else if (kind === "contacts") itemsByTask.set(taskId, voteItemsFromRows(kind, contactsByTask.get(taskId) ?? []));
    else if (kind === "emails") itemsByTask.set(taskId, voteItemsFromRows(kind, emailsByTask.get(taskId) ?? []));
    else if (kind === "image_selects") itemsByTask.set(taskId, voteItemsFromRows(kind, (imageSelectsByTask.get(taskId) ?? []).map((row) => ({ id: row.id, alt: row.alt, text: row.text }))));
  }
  const voteViews = userId
    ? await voteViewsForApprovals({
      userId,
      workspaceId,
      approvals: visibleApprovals.map((approval) => {
        const at = stepList.find((step) => step.loop_id === approval.loop_id && step.position === approval.step_position);
        const before = stepList.find((step) => step.loop_id === approval.loop_id && step.position === approval.step_position - 1);
        const named = at ? reviewerMap.get(at.id) ?? [] : [];
        return {
          id: approval.id,
          previous_task_id: approval.previous_task_id,
          loop_id: approval.loop_id,
          step_position: approval.step_position,
          assignees: resolveAssignees(named, named.length ? null : fallbackOwner(at, before, ownerByAgent, loopOwner)),
        };
      }),
      tasks: taskById,
      itemsByTask,
    })
    : new Map();
  return visibleApprovals.map((approval) => {
    const source = approval.previous_task_id ? taskById.get(approval.previous_task_id) : undefined;
    const reviewed = ((stepRows.data ?? []) as { id: string; loop_id: string; position: number; kind: string; title: string; instructions: string; agent_id: string | null }[]).find(
      (step) => step.loop_id === approval.loop_id && step.kind === "agent" && step.position === Math.max(0, approval.step_position - 1),
    );
    const reviewedAgent = reviewed?.agent_id ? agentById.get(reviewed.agent_id) : undefined;
    const at = stepList.find((step) => step.loop_id === approval.loop_id && step.position === approval.step_position);
    const before = stepList.find((step) => step.loop_id === approval.loop_id && step.position === approval.step_position - 1);
    const named = at ? reviewerMap.get(at.id) ?? [] : [];
    const assignees = resolveAssignees(named, named.length ? null : fallbackOwner(at, before, ownerByAgent, loopOwner));
    const progress = reviewProgress(assignees, signoffMap.get(approval.id) ?? []);
    const items = checklistRows.filter((item) => item.task_id === approval.previous_task_id);
    const round = items.reduce((max, item) => Math.max(max, item.round), 0);
    return {
      ...approval,
      loop_name: names.get(approval.loop_id) ?? "Loop",
      edited_step_position: reviewed?.position ?? null,
      step_id: reviewed?.id ?? null,
      step_instructions: reviewed?.instructions ?? "",
      step_title: reviewed?.title ?? null,
      step_agent_id: reviewed?.agent_id ?? null,
      step_agent_name: reviewedAgent?.name ?? null,
      step_owner_user_id: reviewedAgent?.owner_user_id ?? reviewedAgent?.created_by ?? null,
      review: assignees.length ? { approved: progress.approved, total: progress.total, pending: progress.pending, label: progress.label, complete: progress.complete } : null,
      can_request_rework: Boolean(userId && assignees.includes(userId)),
      can_decide: assignees.length === 0 || Boolean(userId && assignees.includes(userId)),
      expected_output: source?.expected_output ?? null,
      output_spec: source?.output_spec ?? null,
      checklist: items.filter((item) => item.round === round).map((item) => ({ ...item, images: images.get(item.id) ?? [] })),
      contacts: (contactsByTask.get(approval.previous_task_id ?? "") ?? []).map((row) => ({
        id: String(row.id),
        name: String(row.name),
        email: String(row.email),
        company: (row.company as string | null) ?? null,
        role: (row.role as string | null) ?? null,
        url: (row.url as string | null) ?? null,
        about: (row.about as string | null) ?? null,
        fit_reason: (row.fit_reason as string | null) ?? null,
        sources: Array.isArray(row.sources) ? row.sources : [],
        decision: row.decision === "accepted" || row.decision === "rejected" ? row.decision : null,
        decision_note: (row.decision_note as string | null) ?? null,
        outcome: row.outcome === "done" || row.outcome === "failed" ? row.outcome : null,
        outcome_note: (row.outcome_note as string | null) ?? null,
      })),
      emails: (emailsByTask.get(approval.previous_task_id ?? "") ?? []).map(presentEmailRow),
      image_selects: imageSelectsByTask.get(approval.previous_task_id ?? "") ?? [],
      vote: voteViews.get(approval.id) ?? null,
      files: ((files.data ?? []) as { id: string; name: string; content_type: string; size_bytes: number; step_position: number | null; loop_run_id: string }[]).filter(
        (file) => file.loop_run_id === approval.loop_run_id && (approval.step_position == null || file.step_position == null || file.step_position < approval.step_position),
      ),
    };
  });
}

async function selectionNote(task: Task): Promise<string> {
  const source = isListKind(asKind(task.expected_output)) ? task : await latestListTask(task);
  if (!source) return "";
  const previous = await previousOutput(source);
  if (!isListKind(previous.kind)) return "";
  return formatCompletionSelection(previous);
}

async function latestListTask(task: Task): Promise<Task | null> {
  if (!task.loop_run_id) return null;
  const listed = await db.from("tasks").select("*").eq("workspace_id", task.workspace_id).eq("loop_run_id", task.loop_run_id);
  if (listed.error) throw new HubError(listed.error.message, 500);
  const rows = ((listed.data ?? []) as Task[])
    .filter((row) => !row.is_human && isListKind(asKind(row.expected_output)) && (row.stage_index ?? -1) <= (task.stage_index ?? 0))
    .sort((left, right) => (right.stage_index ?? 0) - (left.stage_index ?? 0));
  return rows[0] ?? null;
}

async function loadOpenApproval(userId: string, workspaceId: string, approvalId: string): Promise<{ approval: LoopApprovalRow; loop: Loop; run: LoopRun; steps: LoopStepRow[] }> {
  await requireMembership(userId, workspaceId);
  const found = await cached(`approval:${workspaceId}:${approvalId}`, async () => db.from("loop_approvals").select("*").eq("id", approvalId).eq("workspace_id", workspaceId).maybeSingle());
  if (found.error) throw new HubError(found.error.message, 500);
  const approval = found.data as LoopApprovalRow | null;
  if (!approval || approval.status !== "open") throw new HubError("Not found", 404);
  const loop = await cached(`loop:${workspaceId}:${approval.loop_id}`, async () => ((await db.from("loops").select("*").eq("id", approval.loop_id).eq("workspace_id", workspaceId).maybeSingle()).data as Loop | null));
  const run = await cached(`run:${workspaceId}:${approval.loop_run_id}`, async () => ((await db.from("loop_runs").select("*").eq("id", approval.loop_run_id).eq("workspace_id", workspaceId).maybeSingle()).data as LoopRun | null));
  if (!loop || !run) throw new HubError("Not found", 404);
  const steps = await stepsFor(loop.id, workspaceId);
  return { approval, loop, run, steps };
}

export async function approveLoopApproval(input: {
  userId: string;
  workspaceId: string;
  approvalId: string;
  picks?: { id: string; selected?: boolean; note?: string; edited_title?: string; edited_body?: string }[];
}) {
  const { approval, loop, run, steps } = await loadOpenApproval(input.userId, input.workspaceId, input.approvalId);
  const gate = steps.find((step) => step.position === approval.step_position);
  const earlier = steps.find((step) => step.position === approval.step_position - 1);
  const assignees = await assigneesForStep({ workspaceId: input.workspaceId, step: gate, previous: earlier });
  if (assignees.length) await assertCanSign(input.userId, assignees);
  let voteDecided = false;
  if (approval.previous_task_id) {
    const previous = await cached(`task:${input.workspaceId}:${approval.previous_task_id}`, async () => ((await db.from("tasks").select("*").eq("id", approval.previous_task_id).eq("workspace_id", input.workspaceId).maybeSingle()).data as Task | null));
    if (previous && pickForTask(previous) === "vote") {
      await assertVoteDecided(input.workspaceId, previous);
      voteDecided = true;
    } else {
      if (previous && asKind(previous.expected_output) === "checklist" && input.picks) {
        await saveChecklistPicks(input.workspaceId, previous, input.picks);
      }
      if (previous && asKind(previous.expected_output) === "checklist") {
        await assertSingleSelection(input.workspaceId, previous);
      }
      if (previous && asKind(previous.expected_output) === "contacts") {
        await assertContactsDecided(input.workspaceId, previous.id);
      }
      if (previous && asKind(previous.expected_output) === "emails") {
        await assertEmailsDecided(input.workspaceId, previous.id);
      }
      if (previous && asKind(previous.expected_output) === "image_selects") {
        await assertImageSelectsApproved(input.workspaceId, previous.id);
      }
    }
  }
  if (assignees.length) {
    await recordSignoff({ workspaceId: input.workspaceId, approvalId: approval.id, userId: input.userId, decision: "approved" });
    if (!voteDecided) {
      const progress = progressFor(assignees, await signoffsForApproval(approval.id));
      if (!progress.complete) return { status: "pending" as const, approved: progress.approved, total: progress.total, label: progress.label, pending: progress.pending };
    }
  }
  const now = new Date().toISOString();
  const updated = await db.from("loop_approvals").update({ status: "approved", resolved_at: now }).eq("id", approval.id).eq("workspace_id", input.workspaceId).eq("status", "open").select("id");
  if (updated.error) throw new HubError(updated.error.message, 500);
  if (!updated.data || (Array.isArray(updated.data) && updated.data.length === 0)) throw new HubError("Not found", 404);
  forget(`approval:${input.workspaceId}:${approval.id}`);
  await closeHumanReviewTasks(input.workspaceId, run.id, approval.step_position, "done", "Approved", true);
  const next = steps.find((step) => step.position === approval.step_position + 1);
    const previousTask = approval.previous_task_id
    ? await cached(`task:${input.workspaceId}:${approval.previous_task_id}`, async () => ((await db.from("tasks").select("*").eq("id", approval.previous_task_id).eq("workspace_id", input.workspaceId).maybeSingle()).data as Task | null))
    : null;
  if (!next) {
    await finishRun(loop, run, approval.previous_task_id);
    return { status: "done" as const };
  }
  const opened = await openStep(loop, run, steps, next, previousTask);
  await logActivity(input.workspaceId, null, opened.task_id, "approved", { approval_id: approval.id, by: input.userId });
  return { status: "approved" as const, ...opened };
}

export async function respondToLoopApproval(input: { userId: string; workspaceId: string; approvalId: string; response: string }) {
  const response = input.response.trim();
  if (response.length < 1 || response.length > 8000) throw new HubError("Write a response of 1-8000 characters", 400);
  const { approval, loop, run, steps } = await loadOpenApproval(input.userId, input.workspaceId, input.approvalId);
  if (approval.review_mode === "read") throw new HubError("This result is marked read. It is not sent back.", 409);
  const gate = steps.find((step) => step.position === approval.step_position);
  const earlier = steps.find((step) => step.position === approval.step_position - 1);
  const assignees = await assigneesForStep({ workspaceId: input.workspaceId, step: gate, previous: earlier });
  if (assignees.length) {
    await assertCanSign(input.userId, assignees);
    await recordSignoff({ workspaceId: input.workspaceId, approvalId: approval.id, userId: input.userId, decision: "changes_requested", note: response });
  }
  const atGate = steps.find((step) => step.position === approval.step_position);
  const previous = atGate?.kind === "agent" ? atGate : steps.find((step) => step.position === approval.step_position - 1);
  if (!previous || previous.kind !== "agent") throw new HubError("There is no earlier assistant step to send this back to", 409);
  const now = new Date().toISOString();
  const updated = await db
    .from("loop_approvals")
    .update({ status: "changes_requested", response, resolved_at: now })
    .eq("id", approval.id)
    .eq("workspace_id", input.workspaceId)
    .eq("status", "open")
    .select("id");
  if (updated.error) throw new HubError(updated.error.message, 500);
  if (!updated.data || (Array.isArray(updated.data) && updated.data.length === 0)) throw new HubError("Not found", 404);
  await closeHumanReviewTasks(input.workspaceId, run.id, approval.step_position, "cancelled", response);
  if (stepIsBlocked(previous)) {
    const waiting = await db
      .from("loop_runs")
      .update({ waiting_on: "approval", waiting_approval_id: previous.use_approval_id ?? null, status: "running", current_stage: previous.position })
      .eq("id", run.id)
      .eq("workspace_id", loop.workspace_id);
    if (waiting.error) throw new HubError(waiting.error.message, 500);
    const recorded = await db.from("loop_reworks").insert({
      workspace_id: input.workspaceId,
      loop_id: loop.id,
      loop_run_id: run.id,
      step_position: previous.position,
      task_id: null,
      previous_task_id: approval.previous_task_id,
      agent_id: previous.agent_id,
      note: response,
      created_by: input.userId,
    });
    if (recorded.error) throw new HubError(recorded.error.message, 500);
    await logActivity(input.workspaceId, null, null, "waiting_approval", { approval_id: approval.id, loop: loop.slug, step: previous.position });
    return { status: "changes_requested" as const, task_id: null, needs_approval: true };
  }
  const history = approval.previous_task_id ? await checklistHistory(input.workspaceId, approval.previous_task_id) : "";
  const task = await openAgentStep(loop, run, previous, { label: "Sent back", text: history ? `${response}\n\n${history}` : response });
  await db.from("loop_runs").update({ current_stage: previous.position, waiting_on: null, waiting_approval_id: null }).eq("id", run.id).eq("workspace_id", loop.workspace_id);
  await logActivity(input.workspaceId, null, task.id, "changes_requested", { approval_id: approval.id });
  return { status: "changes_requested" as const, task_id: task.id, needs_approval: false };
}

export async function attachLoopFile(agent: Agent, input: { task_id: string; filename: string; content_base64: string; media_type: string }) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const found = await db.from("tasks").select("*").eq("id", input.task_id).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const task = found.data as Task | null;
  if (!task || task.claimed_by !== agent.id || task.status !== "claimed" || !task.loop_run_id) throw new HubError("You can attach files only to a loop step you hold", 403);
  const run = (await db.from("loop_runs").select("loop_id").eq("id", task.loop_run_id).eq("workspace_id", agent.workspace_id).maybeSingle()).data as { loop_id: string } | null;
  if (!run) throw new HubError("You can attach files only to a loop step you hold", 403);
  const count = await db.from("loop_files").select("id").eq("loop_run_id", task.loop_run_id).eq("workspace_id", agent.workspace_id);
  if (count.error) throw new HubError(count.error.message, 500);
  if ((count.data ?? []).length >= 10) throw new HubError("This run already has 10 files", 400);
  const spec = normalizeSpec(asKind(task.expected_output), task.output_spec);
  const file = assertLoopFileInput(input.filename, input.media_type, input.content_base64, spec.columns);
  const id = crypto.randomUUID();
  const storagePath = `${agent.workspace_id}/${task.loop_run_id}/${id}/${file.name}`;
  await storeLoopObject(storagePath, file.bytes, input.media_type);
  const inserted = await db
    .from("loop_files")
    .insert({
      id,
      workspace_id: agent.workspace_id,
      loop_id: run.loop_id,
      loop_run_id: task.loop_run_id,
      task_id: task.id,
      step_position: task.stage_index,
      name: file.name,
      content_type: input.media_type,
      size_bytes: file.bytes.byteLength,
      storage_path: storagePath,
      text_preview: input.media_type === DOCX_TYPE ? await docxPreview(file.bytes) : textPreview(input.media_type, file.bytes),
      created_by_agent: agent.id,
    })
    .select("id, name, content_type, size_bytes")
    .single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not save the file", 500);
  return inserted.data;
}

/** A file on the loop step or the personal board task the agent currently holds. */
export async function attachHeldFile(agent: Agent, input: { task_id: string; filename: string; content_base64: string; media_type: string }) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const found = await db.from("tasks").select("id, loop_run_id, claimed_by, status").eq("id", input.task_id).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const task = found.data as { id: string; loop_run_id: string | null; claimed_by: string | null; status: string } | null;
  if (task?.loop_run_id && task.claimed_by === agent.id && task.status === "claimed") return attachLoopFile(agent, input);
  const board = await db.from("board_tasks").select("id, status, claimed_by").eq("id", input.task_id).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (board.error) throw new HubError(board.error.message, 500);
  const row = board.data as { id: string; status: string; claimed_by: string | null } | null;
  if (!row || row.claimed_by !== agent.id || row.status !== "in_progress") throw new HubError("You can attach files only to a loop step or board task you hold", 403);
  const count = await db.from("board_files").select("id").eq("board_task_id", row.id).eq("workspace_id", agent.workspace_id);
  if (count.error) throw new HubError(count.error.message, 500);
  if ((count.data ?? []).length >= 10) throw new HubError("This task already has 10 files", 400);
  const file = assertLoopFileInput(input.filename, input.media_type, input.content_base64);
  const id = crypto.randomUUID();
  const storagePath = `${agent.workspace_id}/board/${row.id}/${id}/${file.name}`;
  await storeLoopObject(storagePath, file.bytes, input.media_type);
  const inserted = await db
    .from("board_files")
    .insert({
      id,
      workspace_id: agent.workspace_id,
      board_task_id: row.id,
      name: file.name,
      content_type: input.media_type,
      size_bytes: file.bytes.byteLength,
      storage_path: storagePath,
      text_preview: textPreview(input.media_type, file.bytes),
      created_by_agent: agent.id,
    })
    .select("id, name, content_type, size_bytes")
    .single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not save the file", 500);
  return inserted.data;
}

export async function loopClaimExtras(task: Task) {
  if (!task.loop_run_id || !task.workspace_id) return null;
  const run = await loadLoopRun(task.workspace_id, task.loop_run_id);
  if (!run) return null;
  const steps = await stepsFor(run.loop_id, task.workspace_id);
  if (!steps.length) {
    const bareFiles = await db.from("loop_files").select("*").eq("workspace_id", task.workspace_id).eq("loop_run_id", run.id);
    if (bareFiles.error) throw new HubError(bareFiles.error.message, 500);
    const bareRows = (bareFiles.data ?? []) as LoopFileRow[];
    const bareUrls = await signLoopObjects(bareRows.map((file) => file.storage_path));
    const signedBare = bareRows.map((file) => ({ id: file.id, name: file.name, content_type: file.content_type, size_bytes: file.size_bytes, step_position: file.step_position, url: bareUrls.get(file.storage_path) ?? "" }));
    const comments = await commentsForFiles(task.workspace_id, signedBare.map((file) => file.id));
    const previous = await previousStepOutput(task);
    const picks = previous?.kind === "checklist" && previous.items.length ? `These picked items are the input for this step.\n${formatPrevious(previous)}` : "";
    const attached = await loopDesignSystemId(task.workspace_id, run.loop_id);
    const approvedEmails = previous?.kind === "emails" ? previous.emails : await approvedEmailsBefore(task);
    return { kind: "loop_step" as const, step_index: task.stage_index, instructions: [withCurrentImageSelectBrief(task.brief, task.expected_output, true), picks].filter(Boolean).join("\n\n"), next_is_approval: false, completion_mode: "read" as const, design_system_id: attached, earlier: [], files: signedBare, comments, open_comments: comments.filter((comment) => comment.open).length, rework_notes: [], rework_count: 0, ...(await imageSelectClaimExtras(task.workspace_id, task.loop_run_id)), previous_output: previous, accepted_contacts: previous?.kind === "contacts" ? previous.contacts : [], approved_emails: approvedEmails };
  }
  const next = steps.find((step) => step.position === (task.stage_index ?? 0) + 1);
  const runTasks = (((await cached(`run-tasks:${task.workspace_id}:${run.id}`, async () => db.from("tasks").select("*").eq("workspace_id", task.workspace_id).eq("loop_run_id", run.id))).data ?? []) as Task[]);
  const earlier = await earlierNotes(task.workspace_id, run.id, runTasks);
  const files = await db.from("loop_files").select("*").eq("workspace_id", task.workspace_id).eq("loop_run_id", run.id);
  if (files.error) throw new HubError(files.error.message, 500);
  const fileRows = (files.data ?? []) as LoopFileRow[];
  const fileUrls = await signLoopObjects(fileRows.map((file) => file.storage_path));
  const signed = fileRows.map((file) => ({ id: file.id, name: file.name, content_type: file.content_type, size_bytes: file.size_bytes, step_position: file.step_position, url: fileUrls.get(file.storage_path) ?? "" }));
  const current = steps.find((step) => step.position === task.stage_index);
  const previous = await previousStepOutputFrom(task, runTasks);
  const picks = previous?.kind === "checklist" && previous.items.length
    ? `These picked items are the input for this step.\n${formatPrevious(previous)}`
    : previous
      ? formatPrevious(previous)
      : "";
  const comments = await commentsForFiles(task.workspace_id, signed.map((file) => file.id));
  const reworks = await db.from("loop_reworks").select("id, note, step_position, created_at, agent_id").eq("workspace_id", task.workspace_id).eq("loop_run_id", run.id).order("created_at");
  if (reworks.error) throw new HubError(reworks.error.message, 500);
  const reworkRows = (reworks.data ?? []) as { id: string; note: string; step_position: number; created_at: string; agent_id: string | null }[];
  return {
    kind: "loop_step" as const,
    step_index: task.stage_index,
    instructions: [current?.instructions, picks].filter(Boolean).join("\n\n") || withCurrentImageSelectBrief(task.brief, task.expected_output, true),
    next_is_approval: next?.kind === "approval",
    completion_mode: completionMode(current?.completion_mode),
    design_system_id: await loopDesignSystemId(task.workspace_id, run.loop_id),
    earlier,
    files: signed,
    comments,
    open_comments: comments.filter((comment) => comment.open).length,
    rework_notes: reworkRows.filter((row) => row.step_position === task.stage_index),
    rework_count: reworkRows.filter((row) => row.step_position === task.stage_index).length,
    ...(await imageSelectClaimExtras(task.workspace_id, task.loop_run_id)),
    expected_output: asKind(task.expected_output ?? "brief"),
    output_spec: normalizeSpec(asKind(task.expected_output ?? "brief"), task.output_spec),
    previous_output: previous,
    accepted_contacts: previous?.kind === "contacts" ? previous.contacts : runTasks.some((row) => asKind(row.expected_output) === "contacts") ? await acceptedContactsBefore(task) : [],
    approved_emails: previous?.kind === "emails" ? previous.emails : runTasks.some((row) => asKind(row.expected_output) === "emails") ? await approvedEmailsBefore(task) : [],
  };
}

async function imageSelectClaimExtras(workspaceId: string, runId: string | null) {
  if (!runId) return { image_select_feedback: [], approved_image_selects: [] };
  const rows = await imageSelectsForRun(workspaceId, runId);
  return { image_select_feedback: rows.feedback, approved_image_selects: rows.approved };
}

async function loopDesignSystemId(workspaceId: string, loopId: string): Promise<string | null> {
  const loop = await loadLoop(workspaceId, loopId);
  return (loop as { design_system_id?: string | null } | null)?.design_system_id ?? null;
}

export async function setLoopDesignSystem(input: { userId: string; workspaceId: string; loopId: string; designSystemId: string | null }) {
  await requireMembership(input.userId, input.workspaceId);
  await assertCanMutateLoop(input.userId, input.workspaceId, input.loopId);
  if (input.designSystemId) {
    const system = await db.from("design_systems").select("id").eq("id", input.designSystemId).eq("workspace_id", input.workspaceId).maybeSingle();
    if (system.error) throw new HubError(system.error.message, 500);
    if (!system.data) throw new HubError("Not found", 404);
  }
  const updated = await db.from("loops").update({ design_system_id: input.designSystemId }).eq("id", input.loopId).eq("workspace_id", input.workspaceId).select("id, design_system_id").maybeSingle();
  if (updated.error) throw new HubError(updated.error.message, 500);
  if (!updated.data) throw new HubError("Not found", 404);
  return updated.data as { id: string; design_system_id: string | null };
}

async function approvedEmailsBefore(task: Task) {
  if (!task.loop_run_id) return [];
  return approvedEmailsForRun(task.workspace_id, task.loop_run_id);
}

async function acceptedContactsBefore(task: Task) {
  if (!task.loop_run_id) return [];
  return acceptedContactsForRun(task.workspace_id, task.loop_run_id);
}

async function previousStepOutput(task: Task): Promise<PreviousOutput | null> {
  if (task.stage_index == null || !task.loop_run_id) return null;
  const earlier = await cached(`run-tasks:${task.workspace_id}:${task.loop_run_id}`, async () => db.from("tasks").select("*").eq("workspace_id", task.workspace_id).eq("loop_run_id", task.loop_run_id));
  if (earlier.error || !earlier.data?.length) return null;
  const rows = (earlier.data as Task[])
    .filter((row) => row.id !== task.id && (row.stage_index ?? -1) < (task.stage_index ?? 0))
    .sort((left, right) => (right.stage_index ?? 0) - (left.stage_index ?? 0));
  if (!rows.length) return null;
  return previousOutput(rows[0]);
}

async function previousStepOutputFrom(task: Task, runTasks: Task[]): Promise<PreviousOutput | null> {
  if (task.stage_index == null || !task.loop_run_id) return null;
  const rows = runTasks
    .filter((row) => row.id !== task.id && (row.stage_index ?? -1) < (task.stage_index ?? 0))
    .sort((left, right) => (right.stage_index ?? 0) - (left.stage_index ?? 0));
  if (!rows.length) return null;
  return previousOutput(rows[0]);
}

async function saveChecklistPicks(
  workspaceId: string,
  task: Task,
  picks: { id: string; selected?: boolean; note?: string; edited_title?: string; edited_body?: string }[],
) {
  const spec = normalizeSpec("checklist", task.output_spec);
  const loaded = await db.from("loop_checklist_items").select("*").eq("task_id", task.id).eq("workspace_id", workspaceId);
  if (loaded.error) throw new HubError(loaded.error.message, 500);
  const items = (loaded.data ?? []) as { id: string; agent_item_id: string; round: number }[];
  const round = items.reduce((max, item) => Math.max(max, item.round), 0);
  const current = items.filter((item) => item.round === round);
  const chosen = picks.filter((pick) => pick.selected);
  if (!chosen.length) throw new HubError("Pick at least one item, or send it back with a note.", 409);
  if (spec.pick === "vote") throw new HubError("This checklist is a vote. Rank the items instead of checking them.", 409);
  if (spec.pick === "single" && chosen.length !== 1) throw new HubError("This checklist allows one pick.", 400);
  const byAgent = new Map(picks.map((pick) => [pick.id, pick]));
  for (const item of current) {
    const pick = byAgent.get(item.agent_item_id) ?? byAgent.get(item.id);
    const selected = Boolean(pick?.selected);
    const saved = await db.from("loop_checklist_items").update({
      selected,
      note: pick?.note?.trim() || null,
      edited_title: spec.allow_edits ? pick?.edited_title?.trim() || null : null,
      edited_body: spec.allow_edits ? pick?.edited_body?.trim() || null : null,
    }).eq("id", item.id).eq("workspace_id", workspaceId);
    if (saved.error) throw new HubError(saved.error.message, 500);
  }
}

async function checklistHistory(workspaceId: string, taskId: string): Promise<string> {
  const loaded = await db.from("loop_checklist_items").select("title, selected, note").eq("task_id", taskId).eq("workspace_id", workspaceId);
  if (loaded.error || !loaded.data?.length) return "";
  const rows = loaded.data as { title: string; selected?: boolean | null; note?: string | null }[];
  const picked = rows.filter((row) => row.selected === true).map((row) => row.title);
  const rejected = rows.filter((row) => row.selected === false).map((row) => row.title);
  return `Previous checklist.\nPicked: ${picked.join(", ") || "none"}\nRejected: ${rejected.join(", ") || "none"}`;
}

export async function submitLoopForApproval(agent: Agent, input: { task_id: string; summary: string }) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const found = await db.from("tasks").select("*").eq("id", input.task_id).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const task = found.data as Task | null;
  const stepIndex = task?.stage_index;
  if (!task || !task.loop_run_id || stepIndex === null || stepIndex === undefined) throw new HubError("This task is not a loop step", 404);
  const run = (await db.from("loop_runs").select("*").eq("id", task.loop_run_id).eq("workspace_id", agent.workspace_id).maybeSingle()).data as LoopRun | null;
  if (!run) throw new HubError("This task is not a loop step", 404);
  const steps = await stepsFor(run.loop_id, agent.workspace_id);
  const next = steps.find((step) => step.position === stepIndex + 1);
  if (next?.kind !== "approval") throw new HubError("The next step is not an approval. Finish with complete_task.", 409);
  if (!input.summary.trim()) throw new HubError("An approval needs a summary of the work so far", 400);
  await assertLoopOutput(task, input.summary);
  return { ready: true as const };
}
