import { isListKind, listPickFromSpec, rankingIsComplete, tallyRankings, tallyTieChoices, type ListPick } from "../../shared/list-select.js";
import { asKind, normalizeSpec, type VoteHandoff } from "../../shared/loop-output.js";
import { db, HubError } from "./db.js";
import { listTaskContacts } from "./loop-contacts.js";
import { listTaskEmails } from "./loop-emails.js";
import { listTaskImageSelects } from "./loop-image-selects.js";
import { assertCanSign, assigneesForStep, recordSignoff } from "./step-reviewers.js";
import { assertCanSeeTask } from "./task-audience.js";
import { cached, forget, remember, remembered } from "./request-cache.js";
import { requireMembership } from "./tenant.js";
import type { Task } from "./types.js";

export interface VoteItem {
  id: string;
  label: string;
  detail: string;
}

export interface VoteView {
  pick: ListPick;
  phase: "rank" | "tie" | "decided" | "idle";
  voted: number;
  total: number;
  waiting: boolean;
  items: VoteItem[];
  my_ranking: string[] | null;
  my_tie_choice: string | null;
  scores: { id: string; label: string; score: number }[] | null;
  tied_ids: string[];
  winner_id: string | null;
  winner_label: string | null;
  label: string;
}

interface BallotRow {
  user_id: string;
  ranking: unknown;
  tie_choice: string | null;
  tie_round: number;
}

interface ResultRow {
  phase: "rank" | "tie" | "decided";
  winner_id: string | null;
  scores: unknown;
  tied_ids: unknown;
  tie_round: number;
}

interface ApprovalRef {
  id: string;
  status?: string;
  loop_id: string;
  loop_run_id?: string;
  step_position: number;
  previous_task_id: string | null;
}

function asIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && id.length > 0) : [];
}

function asScores(value: unknown): { id: string; score: number }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const item = row as { id?: unknown; score?: unknown };
    if (typeof item.id !== "string" || typeof item.score !== "number") return [];
    return [{ id: item.id, score: item.score }];
  });
}

async function loadTask(workspaceId: string, taskId: string): Promise<Task> {
  return cached(`task:${workspaceId}:${taskId}`, async () => {
    const found = await db.from("tasks").select("*").eq("id", taskId).eq("workspace_id", workspaceId).maybeSingle();
    if (found.error) throw new HubError(found.error.message, 500);
    const task = found.data as Task | null;
    if (!task) throw new HubError("Not found", 404);
    return task;
  });
}

/** The assistant step that holds the list. A human review task points at it. */
export async function listSourceTask(workspaceId: string, taskId: string): Promise<Task> {
  const task = await loadTask(workspaceId, taskId);
  if (task.is_human && task.parent_task_id) return loadTask(workspaceId, task.parent_task_id);
  return task;
}

export function pickForTask(task: { expected_output?: string | null; output_spec?: unknown }): ListPick {
  const kind = asKind(task.expected_output);
  if (!isListKind(kind)) return "multi";
  return listPickFromSpec(normalizeSpec(kind, task.output_spec));
}

export function voteItemsFromRows(kind: string, rows: Record<string, unknown>[]): VoteItem[] {
  if (kind === "checklist") {
    const items = rows as { id?: unknown; title?: unknown; body?: unknown; round?: unknown }[];
    const round = items.reduce((max, row) => Math.max(max, Number(row.round ?? 0)), 0);
    return items
      .filter((row) => Number(row.round ?? 0) === round && typeof row.id === "string")
      .map((row) => ({ id: String(row.id), label: String(row.title ?? ""), detail: String(row.body ?? "") }));
  }
  if (kind === "contacts") {
    return rows.flatMap((row) => (typeof row.id === "string" ? [{ id: row.id, label: String(row.name ?? ""), detail: String(row.email ?? "") }] : []));
  }
  if (kind === "emails") {
    return rows.flatMap((row) => (typeof row.id === "string"
      ? [{ id: row.id, label: String(row.subject ?? ""), detail: `${String(row.to_name ?? "")} <${String(row.to_email ?? "")}>` }]
      : []));
  }
  if (kind === "image_selects") {
    return rows.flatMap((row) => (typeof row.id === "string"
      ? [{ id: row.id, label: String(row.alt_text || row.alt || String(row.text ?? "").slice(0, 80)), detail: String(row.text ?? "") }]
      : []));
  }
  return [];
}

export async function voteItemsForTask(workspaceId: string, task: Task): Promise<VoteItem[]> {
  const kind = asKind(task.expected_output);
  if (kind === "checklist") {
    const listed = await cached(`checklist:${workspaceId}:${task.id}`, async () => db.from("loop_checklist_items").select("id, title, body, edited_title, edited_body, note, selected, round").eq("workspace_id", workspaceId).eq("task_id", task.id));
    if (listed.error) throw new HubError(listed.error.message, 500);
    return voteItemsFromRows(kind, (listed.data ?? []) as Record<string, unknown>[]);
  }
  if (kind === "contacts") {
    const rows = await listTaskContacts(workspaceId, task.id);
    return rows.map((row) => ({ id: row.id, label: row.name, detail: row.email }));
  }
  if (kind === "emails") {
    const rows = await listTaskEmails(workspaceId, task.id);
    return rows.map((row) => ({ id: row.id, label: row.subject, detail: `${row.to_name} <${row.to_email}>` }));
  }
  if (kind === "image_selects") {
    const rows = await listTaskImageSelects(workspaceId, task.id);
    return rows.map((row) => ({ id: row.id, label: row.alt || row.text.slice(0, 80), detail: row.text }));
  }
  return [];
}

async function openApprovalForTask(workspaceId: string, taskId: string) {
  const found = await db.from("loop_approvals").select("*").eq("workspace_id", workspaceId).eq("previous_task_id", taskId).eq("status", "open").maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  return found.data as ApprovalRef | null;
}

async function assigneesForApproval(workspaceId: string, approval: { loop_id: string; step_position: number }) {
  const rows = await cached(`steps:${workspaceId}:${approval.loop_id}`, async () => {
    const steps = await db.from("loop_steps").select("*").eq("workspace_id", workspaceId).eq("loop_id", approval.loop_id).order("position");
    if (steps.error) throw new HubError(steps.error.message, 500);
    return (steps.data ?? []) as { id: string; loop_id: string; position: number; kind: string; agent_id: string | null }[];
  });
  const gate = rows.find((step) => step.position === approval.step_position);
  const earlier = rows.find((step) => step.position === approval.step_position - 1);
  return assigneesForStep({ workspaceId, step: gate, previous: earlier });
}

async function ballotsFor(approvalId: string): Promise<BallotRow[]> {
  const listed = await db.from("loop_vote_ballots").select("user_id, ranking, tie_choice, tie_round").eq("approval_id", approvalId);
  if (listed.error) throw new HubError(listed.error.message, 500);
  return (listed.data ?? []) as BallotRow[];
}

async function resultFor(approvalId: string): Promise<ResultRow | null> {
  const found = await db.from("loop_vote_results").select("phase, winner_id, scores, tied_ids, tie_round").eq("approval_id", approvalId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  return (found.data as ResultRow | null) ?? null;
}

function labelFor(items: VoteItem[], id: string | null): string | null {
  if (!id) return null;
  return items.find((item) => item.id === id)?.label ?? id;
}

function scoredLabels(items: VoteItem[], scores: { id: string; score: number }[]) {
  return scores.map((row) => ({ id: row.id, label: labelFor(items, row.id) ?? row.id, score: row.score }));
}

function idleVoteView(pick: ListPick, items: VoteItem[]): VoteView {
  return { pick, phase: "idle", voted: 0, total: 0, waiting: false, items, my_ranking: null, my_tie_choice: null, scores: null, tied_ids: [], winner_id: null, winner_label: null, label: "" };
}

export function assembleVoteView(input: {
  userId: string;
  pick: ListPick;
  items: VoteItem[];
  assignees: string[];
  ballots: BallotRow[];
  result: ResultRow | null;
  hideState?: boolean;
}): VoteView {
  if (input.pick !== "vote") return idleVoteView(input.pick, input.items);
  if (input.hideState) return idleVoteView("vote", input.items);
  const itemIds = input.items.map((item) => item.id);
  const mine = input.ballots.find((row) => row.user_id === input.userId);
  const phase = input.result?.phase ?? "rank";
  const completeRankings = input.assignees.length > 0 && input.assignees.every((id) => input.ballots.some((row) => row.user_id === id && rankingIsComplete(asIds(row.ranking), itemIds)));
  const voted = phase === "tie"
    ? input.assignees.filter((id) => input.ballots.some((row) => row.user_id === id && row.tie_round === (input.result?.tie_round ?? 0) && row.tie_choice && asIds(input.result?.tied_ids).includes(row.tie_choice))).length
    : input.assignees.filter((id) => input.ballots.some((row) => row.user_id === id && rankingIsComplete(asIds(row.ranking), itemIds))).length;
  const showScores = phase === "tie" || phase === "decided" || completeRankings;
  const scores = showScores ? scoredLabels(input.items, asScores(input.result?.scores)) : null;
  const tiedIds = phase === "tie" ? asIds(input.result?.tied_ids) : [];
  const winnerId = phase === "decided" ? input.result?.winner_id ?? null : null;
  const total = input.assignees.length;
  const waiting = phase !== "decided" && voted < total;
  const label = phase === "decided"
    ? `${labelFor(input.items, winnerId) ?? "One item"} was selected`
    : phase === "tie"
      ? `${voted} of ${total} chose among the tied items`
      : `${voted} of ${total} voted`;
  return {
    pick: "vote",
    phase,
    voted,
    total,
    waiting,
    items: input.items,
    my_ranking: mine ? asIds(mine.ranking) : null,
    my_tie_choice: mine && mine.tie_round === (input.result?.tie_round ?? 0) ? mine.tie_choice : null,
    scores,
    tied_ids: tiedIds,
    winner_id: winnerId,
    winner_label: labelFor(input.items, winnerId),
    label,
  };
}

async function saveResult(input: {
  workspaceId: string;
  approvalId: string;
  taskId: string;
  phase: "rank" | "tie" | "decided";
  winnerId: string | null;
  scores: { id: string; score: number }[];
  tiedIds: string[];
  tieRound: number;
}) {
  const saved = await db.from("loop_vote_results").upsert({
    approval_id: input.approvalId,
    workspace_id: input.workspaceId,
    task_id: input.taskId,
    phase: input.phase,
    winner_id: input.winnerId,
    scores: input.scores,
    tied_ids: input.tiedIds,
    tie_round: input.tieRound,
    updated_at: new Date().toISOString(),
  }, { onConflict: "approval_id" });
  if (saved.error) throw new HubError(saved.error.message, 500);
  if (input.phase === "decided") {
    remember(`vote-decided:${input.workspaceId}:${input.taskId}`, {
      phase: input.phase,
      winner_id: input.winnerId,
      scores: input.scores,
      tied_ids: input.tiedIds,
      tie_round: input.tieRound,
    });
  }
}

export async function applyVoteWinner(workspaceId: string, task: Task, winnerId: string): Promise<void> {
  const kind = asKind(task.expected_output);
  const now = new Date().toISOString();
  if (kind === "checklist") {
    const items = await voteItemsForTask(workspaceId, task);
    const ids = items.map((item) => item.id);
    if (ids.length) {
      const cleared = await db.from("loop_checklist_items").update({ selected: false }).eq("workspace_id", workspaceId).eq("task_id", task.id).in("id", ids);
      if (cleared.error) throw new HubError(cleared.error.message, 500);
    }
    const saved = await db.from("loop_checklist_items").update({ selected: true }).eq("workspace_id", workspaceId).eq("id", winnerId);
    if (saved.error) throw new HubError(saved.error.message, 500);
    forget(`checklist:${workspaceId}:${task.id}`);
    return;
  }
  if (kind === "contacts") {
    const rows = await listTaskContacts(workspaceId, task.id);
    const ids = rows.map((row) => row.id);
    if (ids.length) {
      const cleared = await db.from("loop_contacts").update({ decision: "rejected", decision_note: null, decided_at: now }).eq("workspace_id", workspaceId).eq("task_id", task.id).in("id", ids);
      if (cleared.error) throw new HubError(cleared.error.message, 500);
    }
    const saved = await db.from("loop_contacts").update({ decision: "accepted", decision_note: null, decided_at: now }).eq("workspace_id", workspaceId).eq("id", winnerId);
    if (saved.error) throw new HubError(saved.error.message, 500);
    return;
  }
  if (kind === "emails") {
    const listed = await db.from("loop_emails").select("id").eq("workspace_id", workspaceId).eq("task_id", task.id);
    if (listed.error) throw new HubError(listed.error.message, 500);
    const ids = ((listed.data ?? []) as { id: string }[]).map((row) => row.id);
    if (ids.length) {
      const cleared = await db.from("loop_emails").update({ decision: "rejected", decision_note: null, decided_at: now }).eq("workspace_id", workspaceId).eq("task_id", task.id).in("id", ids);
      if (cleared.error) throw new HubError(cleared.error.message, 500);
    }
    const saved = await db.from("loop_emails").update({ decision: "accepted", decision_note: null, decided_at: now }).eq("workspace_id", workspaceId).eq("id", winnerId);
    if (saved.error) throw new HubError(saved.error.message, 500);
    return;
  }
  if (kind === "image_selects") {
    const rows = await listTaskImageSelects(workspaceId, task.id);
    const ids = rows.map((row) => row.id);
    if (ids.length) {
      const cleared = await db.from("loop_image_selects").update({ selected: false }).eq("workspace_id", workspaceId).eq("task_id", task.id).in("id", ids);
      if (cleared.error) throw new HubError(cleared.error.message, 500);
    }
    const saved = await db.from("loop_image_selects").update({ status: "approved", selected: true }).eq("workspace_id", workspaceId).eq("id", winnerId);
    if (saved.error) throw new HubError(saved.error.message, 500);
  }
}

export async function voteHandoffForTask(workspaceId: string, taskId: string, knownTask?: Task): Promise<VoteHandoff | null> {
  const cachedResult = remembered<ResultRow>(`vote-decided:${workspaceId}:${taskId}`);
  const found = cachedResult
    ? { data: await cachedResult, error: null }
    : await db.from("loop_vote_results").select("phase, winner_id, scores, tied_ids").eq("workspace_id", workspaceId).eq("task_id", taskId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const result = found.data as ResultRow | null;
  if (!result || result.phase !== "decided") return null;
  const task = knownTask ?? await loadTask(workspaceId, taskId);
  const items = await voteItemsForTask(workspaceId, task);
  const scores = scoredLabels(items, asScores(result.scores));
  return {
    winner_id: result.winner_id,
    winner_label: labelFor(items, result.winner_id),
    scores,
    tied: false,
  };
}

export async function readVoteView(userId: string, workspaceId: string, taskId: string): Promise<VoteView> {
  await requireMembership(userId, workspaceId);
  await assertCanSeeTask(userId, workspaceId, taskId);
  const task = await listSourceTask(workspaceId, taskId);
  if (task.id !== taskId) await assertCanSeeTask(userId, workspaceId, task.id);
  const pick = pickForTask(task);
  const items = await voteItemsForTask(workspaceId, task);
  if (pick !== "vote") return idleVoteView(pick, items);
  const approval = await openApprovalForTask(workspaceId, task.id);
  const result = approval ? await resultFor(approval.id) : await decidedResultForTask(workspaceId, task.id);
  const assignees = approval ? await assigneesForApproval(workspaceId, approval) : [];
  const hideState = Boolean(approval && assignees.length && !assignees.includes(userId));
  const ballots = approval && !hideState ? await ballotsFor(approval.id) : [];
  return assembleVoteView({ userId, pick, items, assignees, ballots, result: hideState ? null : result, hideState });
}

/** Hydrate vote views for many open approvals in a handful of queries. Hidden approvals get no vote state. */
export async function voteViewsForApprovals(input: {
  userId: string;
  workspaceId: string;
  approvals: { id: string; previous_task_id: string | null; loop_id: string; step_position: number; assignees: string[] }[];
  tasks: Map<string, { id: string; expected_output?: string | null; output_spec?: unknown }>;
  itemsByTask: Map<string, VoteItem[]>;
}): Promise<Map<string, VoteView | null>> {
  const views = new Map<string, VoteView | null>();
  const voteApprovals = input.approvals.filter((approval) => {
    const task = approval.previous_task_id ? input.tasks.get(approval.previous_task_id) : undefined;
    return Boolean(task && pickForTask(task) === "vote");
  });
  if (!voteApprovals.length) return views;
  const approvalIds = voteApprovals.map((approval) => approval.id);
  const results = await db.from("loop_vote_results").select("approval_id, phase, winner_id, scores, tied_ids, tie_round").eq("workspace_id", input.workspaceId).in("approval_id", approvalIds);
  if (results.error) throw new HubError(results.error.message, 500);
  const visibleIds = voteApprovals.filter((approval) => !approval.assignees.length || approval.assignees.includes(input.userId)).map((approval) => approval.id);
  const ballots = visibleIds.length
    ? await db.from("loop_vote_ballots").select("approval_id, user_id, ranking, tie_choice, tie_round").eq("workspace_id", input.workspaceId).in("approval_id", visibleIds)
    : { data: [], error: null };
  if (ballots.error) throw new HubError(ballots.error.message, 500);
  const resultByApproval = new Map(((results.data ?? []) as (ResultRow & { approval_id: string })[]).map((row) => [row.approval_id, row]));
  const ballotsByApproval = new Map<string, BallotRow[]>();
  for (const row of (ballots.data ?? []) as (BallotRow & { approval_id: string })[]) {
    ballotsByApproval.set(row.approval_id, [...(ballotsByApproval.get(row.approval_id) ?? []), row]);
  }
  for (const approval of voteApprovals) {
    const taskId = approval.previous_task_id ?? "";
    const items = input.itemsByTask.get(taskId) ?? [];
    const hideState = Boolean(approval.assignees.length && !approval.assignees.includes(input.userId));
    views.set(approval.id, assembleVoteView({
      userId: input.userId,
      pick: "vote",
      items: hideState ? [] : items,
      assignees: approval.assignees,
      ballots: hideState ? [] : ballotsByApproval.get(approval.id) ?? [],
      result: hideState ? null : resultByApproval.get(approval.id) ?? null,
      hideState,
    }));
  }
  return views;
}

async function decidedResultForTask(workspaceId: string, taskId: string): Promise<ResultRow | null> {
  const cachedResult = remembered<ResultRow>(`vote-decided:${workspaceId}:${taskId}`);
  if (cachedResult) return cachedResult;
  const found = await db.from("loop_vote_results").select("phase, winner_id, scores, tied_ids, tie_round").eq("workspace_id", workspaceId).eq("task_id", taskId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  return (found.data as ResultRow | null) ?? null;
}

async function upsertBallot(input: { workspaceId: string; approvalId: string; taskId: string; userId: string; ranking: string[]; tieChoice: string | null; tieRound: number }) {
  const saved = await db.from("loop_vote_ballots").upsert({
    workspace_id: input.workspaceId,
    approval_id: input.approvalId,
    task_id: input.taskId,
    user_id: input.userId,
    ranking: input.ranking,
    tie_choice: input.tieChoice,
    tie_round: input.tieRound,
    updated_at: new Date().toISOString(),
  }, { onConflict: "approval_id,user_id" });
  if (saved.error) throw new HubError(saved.error.message, 500);
}

export async function submitVote(input: {
  userId: string;
  workspaceId: string;
  approvalId: string;
  ranking?: string[];
  tieChoice?: string;
}): Promise<VoteView & { status: "pending" | "tied" | "ready" }> {
  await requireMembership(input.userId, input.workspaceId);
  const found = await cached(`approval:${input.workspaceId}:${input.approvalId}`, async () => db.from("loop_approvals").select("*").eq("id", input.approvalId).eq("workspace_id", input.workspaceId).maybeSingle());
  if (found.error) throw new HubError(found.error.message, 500);
  const approval = found.data as ApprovalRef | null;
  if (!approval || approval.status !== "open" || !approval.previous_task_id) throw new HubError("Not found", 404);
  await assertCanSeeTask(input.userId, input.workspaceId, approval.previous_task_id);
  const task = await loadTask(input.workspaceId, approval.previous_task_id);
  if (pickForTask(task) !== "vote") throw new HubError("This step is not a vote.", 409);
  const items = await voteItemsForTask(input.workspaceId, task);
  const itemIds = items.map((item) => item.id);
  if (!itemIds.length) throw new HubError("This vote has no items yet.", 409);
  const assignees = await assigneesForApproval(input.workspaceId, approval);
  if (assignees.length) await assertCanSign(input.userId, assignees);
  const current = await resultFor(approval.id);
  const phase = current?.phase ?? "rank";
  const viewOf = (result: ResultRow | null, ballots: BallotRow[], status: "pending" | "tied" | "ready") => ({
    ...assembleVoteView({ userId: input.userId, pick: "vote", items, assignees, ballots, result }),
    status,
  });

  if (phase === "decided") {
    return viewOf(current, await ballotsFor(approval.id), "ready");
  }

  if (phase === "tie") {
    const tied = asIds(current?.tied_ids);
    const choice = input.tieChoice?.trim() ?? "";
    if (!tied.includes(choice)) throw new HubError("Choose one of the tied items.", 400);
    const existing = (await ballotsFor(approval.id)).find((row) => row.user_id === input.userId);
    await upsertBallot({
      workspaceId: input.workspaceId,
      approvalId: approval.id,
      taskId: task.id,
      userId: input.userId,
      ranking: existing ? asIds(existing.ranking) : [],
      tieChoice: choice,
      tieRound: current?.tie_round ?? 1,
    });
  } else {
    const ranking = input.ranking ?? [];
    if (!rankingIsComplete(ranking, itemIds)) throw new HubError("Rank every item, with each item once.", 400);
    await upsertBallot({
      workspaceId: input.workspaceId,
      approvalId: approval.id,
      taskId: task.id,
      userId: input.userId,
      ranking,
      tieChoice: null,
      tieRound: 0,
    });
  }

  await recordSignoff({ workspaceId: input.workspaceId, approvalId: approval.id, userId: input.userId, decision: "approved" });
  const ballots = await ballotsFor(approval.id);

  if (phase !== "tie") {
    const ready = assignees.every((id) => ballots.some((row) => row.user_id === id && rankingIsComplete(asIds(row.ranking), itemIds)));
    if (!ready) return viewOf(current, ballots, "pending");
    const tally = tallyRankings(ballots.filter((row) => assignees.includes(row.user_id)).map((row) => asIds(row.ranking)), itemIds);
    if (tally.winnerId) {
      await applyVoteWinner(input.workspaceId, task, tally.winnerId);
      const decided = { phase: "decided" as const, winner_id: tally.winnerId, scores: tally.scores, tied_ids: [], tie_round: 0 };
      await saveResult({ workspaceId: input.workspaceId, approvalId: approval.id, taskId: task.id, phase: "decided", winnerId: tally.winnerId, scores: tally.scores, tiedIds: [], tieRound: 0 });
      return viewOf(decided, ballots, "ready");
    }
    const tied = { phase: "tie" as const, winner_id: null, scores: tally.scores, tied_ids: tally.tiedIds, tie_round: 1 };
    await saveResult({ workspaceId: input.workspaceId, approvalId: approval.id, taskId: task.id, phase: "tie", winnerId: null, scores: tally.scores, tiedIds: tally.tiedIds, tieRound: 1 });
    const cleared = await db.from("loop_vote_ballots").update({ tie_choice: null, tie_round: 0 }).eq("approval_id", approval.id);
    if (cleared.error) throw new HubError(cleared.error.message, 500);
    return viewOf(tied, ballots.map((row) => ({ ...row, tie_choice: null, tie_round: 0 })), "tied");
  }

  const tieRound = current?.tie_round ?? 1;
  const tied = asIds(current?.tied_ids);
  const chosen = assignees.every((id) => ballots.some((row) => row.user_id === id && row.tie_round === tieRound && row.tie_choice && tied.includes(row.tie_choice)));
  if (!chosen) return viewOf(current, ballots, "pending");
  const tally = tallyTieChoices(ballots.filter((row) => assignees.includes(row.user_id)).map((row) => row.tie_choice ?? ""), tied);
  if (tally.winnerId) {
    await applyVoteWinner(input.workspaceId, task, tally.winnerId);
    const scores = asScores(current?.scores).length ? asScores(current?.scores) : tally.scores;
    const decided = { phase: "decided" as const, winner_id: tally.winnerId, scores, tied_ids: [], tie_round: tieRound };
    await saveResult({
      workspaceId: input.workspaceId,
      approvalId: approval.id,
      taskId: task.id,
      phase: "decided",
      winnerId: tally.winnerId,
      scores,
      tiedIds: [],
      tieRound,
    });
    return viewOf(decided, ballots, "ready");
  }
  const nextTie = { phase: "tie" as const, winner_id: null, scores: current?.scores ?? [], tied_ids: tally.tiedIds, tie_round: tieRound + 1 };
  await saveResult({
    workspaceId: input.workspaceId,
    approvalId: approval.id,
    taskId: task.id,
    phase: "tie",
    winnerId: null,
    scores: asScores(current?.scores),
    tiedIds: tally.tiedIds,
    tieRound: tieRound + 1,
  });
  return viewOf(nextTie, ballots, "tied");
}

/** Close the review when a vote is already decided, including after a partial failure. */
export async function finishVoteSubmission(input: {
  userId: string;
  workspaceId: string;
  approvalId: string;
  ranking?: string[];
  tieChoice?: string;
}): Promise<VoteView & { status: "pending" | "tied" | "ready" }> {
  return submitVote(input);
}

export async function assertVoteDecided(workspaceId: string, task: Task): Promise<void> {
  if (pickForTask(task) !== "vote") return;
  const result = await decidedResultForTask(workspaceId, task.id);
  if (!result || result.phase !== "decided" || !result.winner_id) {
    throw new HubError("Every assigned reviewer has to vote, and a tie has to be settled, before this step can move.", 409);
  }
}

export async function assertSingleSelection(workspaceId: string, task: Task): Promise<void> {
  if (pickForTask(task) !== "single") return;
  const kind = asKind(task.expected_output);
  if (kind === "checklist") {
    const items = await voteItemsForTask(workspaceId, task);
    const listed = await db.from("loop_checklist_items").select("id, selected, round").eq("workspace_id", workspaceId).eq("task_id", task.id);
    if (listed.error) throw new HubError(listed.error.message, 500);
    const rows = (listed.data ?? []) as { id: string; selected?: boolean | null; round: number }[];
    const round = rows.reduce((max, row) => Math.max(max, row.round), 0);
    const chosen = rows.filter((row) => row.round === round && row.selected === true);
    if (chosen.length !== 1) throw new HubError("This step allows one pick.", 409);
    if (!items.some((item) => item.id === chosen[0]?.id)) throw new HubError("This step allows one pick.", 409);
    return;
  }
  if (kind === "contacts") {
    const rows = await listTaskContacts(workspaceId, task.id);
    if (rows.filter((row) => row.decision === "accepted").length !== 1) throw new HubError("This step allows one contact.", 409);
    return;
  }
  if (kind === "emails") {
    const rows = await listTaskEmails(workspaceId, task.id);
    if (rows.filter((row) => row.status === "approved" || row.status === "sent").length !== 1) throw new HubError("This step allows one email draft.", 409);
    return;
  }
  if (kind === "image_selects") {
    const rows = await listTaskImageSelects(workspaceId, task.id);
    if (rows.filter((row) => row.selected).length !== 1) throw new HubError("This step allows one image.", 409);
  }
}
