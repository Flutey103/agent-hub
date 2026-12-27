import { isListKind, listPickFromSpec, rankingIsComplete, tallyRankings, tallyTieChoices, type ListPick } from "../../shared/list-select.js";
import { asKind, normalizeSpec, type VoteHandoff } from "../../shared/loop-output.js";
import { db, HubError } from "./db.js";
import { listTaskContacts } from "./loop-contacts.js";
import { listTaskEmails } from "./loop-emails.js";
import { listTaskImageSelects } from "./loop-image-selects.js";
import { assertCanSign, assigneesForStep, recordSignoff } from "./step-reviewers.js";
import { assertCanSeeTask } from "./task-audience.js";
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
  const found = await db.from("tasks").select("*").eq("id", taskId).eq("workspace_id", workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const task = found.data as Task | null;
  if (!task) throw new HubError("Not found", 404);
  return task;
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

export async function voteItemsForTask(workspaceId: string, task: Task): Promise<VoteItem[]> {
  const kind = asKind(task.expected_output);
  if (kind === "checklist") {
    const listed = await db.from("loop_checklist_items").select("id, title, body, round").eq("workspace_id", workspaceId).eq("task_id", task.id);
    if (listed.error) throw new HubError(listed.error.message, 500);
    const rows = (listed.data ?? []) as { id: string; title: string; body: string; round: number }[];
    const round = rows.reduce((max, row) => Math.max(max, row.round), 0);
    return rows.filter((row) => row.round === round).map((row) => ({ id: row.id, label: row.title, detail: row.body }));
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
  return found.data as { id: string; loop_id: string; loop_run_id: string; step_position: number; previous_task_id: string | null } | null;
}

async function assigneesForApproval(workspaceId: string, approval: { loop_id: string; step_position: number }) {
  const steps = await db.from("loop_steps").select("id, loop_id, position, kind, agent_id").eq("workspace_id", workspaceId).eq("loop_id", approval.loop_id);
  if (steps.error) throw new HubError(steps.error.message, 500);
  const rows = (steps.data ?? []) as { id: string; loop_id: string; position: number; kind: string; agent_id: string | null }[];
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
}

export async function applyVoteWinner(workspaceId: string, task: Task, winnerId: string): Promise<void> {
  const kind = asKind(task.expected_output);
  const now = new Date().toISOString();
  if (kind === "checklist") {
    const items = await voteItemsForTask(workspaceId, task);
    for (const item of items) {
      const saved = await db.from("loop_checklist_items").update({ selected: item.id === winnerId }).eq("id", item.id).eq("workspace_id", workspaceId);
      if (saved.error) throw new HubError(saved.error.message, 500);
    }
    return;
  }
  if (kind === "contacts") {
    const rows = await listTaskContacts(workspaceId, task.id);
    for (const row of rows) {
      const saved = await db.from("loop_contacts").update({
        decision: row.id === winnerId ? "accepted" : "rejected",
        decision_note: null,
        decided_at: now,
      }).eq("id", row.id).eq("workspace_id", workspaceId);
      if (saved.error) throw new HubError(saved.error.message, 500);
    }
    return;
  }
  if (kind === "emails") {
    const listed = await db.from("loop_emails").select("id").eq("workspace_id", workspaceId).eq("task_id", task.id);
    if (listed.error) throw new HubError(listed.error.message, 500);
    for (const row of (listed.data ?? []) as { id: string }[]) {
      const saved = await db.from("loop_emails").update({
        decision: row.id === winnerId ? "accepted" : "rejected",
        decision_note: null,
        decided_at: now,
      }).eq("id", row.id).eq("workspace_id", workspaceId);
      if (saved.error) throw new HubError(saved.error.message, 500);
    }
    return;
  }
  if (kind === "image_selects") {
    const rows = await listTaskImageSelects(workspaceId, task.id);
    for (const row of rows) {
      const picked = row.id === winnerId;
      const saved = await db.from("loop_image_selects").update(picked ? { status: "approved", selected: true } : { selected: false }).eq("id", row.id).eq("workspace_id", workspaceId);
      if (saved.error) throw new HubError(saved.error.message, 500);
    }
  }
}

export async function voteHandoffForTask(workspaceId: string, taskId: string): Promise<VoteHandoff | null> {
  const found = await db.from("loop_vote_results").select("phase, winner_id, scores, tied_ids").eq("workspace_id", workspaceId).eq("task_id", taskId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const result = found.data as ResultRow | null;
  if (!result || result.phase !== "decided") return null;
  const task = await loadTask(workspaceId, taskId);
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
  if (pick !== "vote") {
    return { pick, phase: "idle", voted: 0, total: 0, waiting: false, items, my_ranking: null, my_tie_choice: null, scores: null, tied_ids: [], winner_id: null, winner_label: null, label: "" };
  }
  const approval = await openApprovalForTask(workspaceId, task.id);
  const result = approval ? await resultFor(approval.id) : await decidedResultForTask(workspaceId, task.id);
  const assignees = approval ? await assigneesForApproval(workspaceId, approval) : [];
  const ballots = approval ? await ballotsFor(approval.id) : [];
  const mine = ballots.find((row) => row.user_id === userId);
  const phase = result?.phase ?? "rank";
  const completeRankings = assignees.length > 0 && assignees.every((id) => ballots.some((row) => row.user_id === id && rankingIsComplete(asIds(row.ranking), items.map((item) => item.id))));
  const voted = phase === "tie"
    ? assignees.filter((id) => ballots.some((row) => row.user_id === id && row.tie_round === (result?.tie_round ?? 0) && row.tie_choice && asIds(result?.tied_ids).includes(row.tie_choice))).length
    : assignees.filter((id) => ballots.some((row) => row.user_id === id && rankingIsComplete(asIds(row.ranking), items.map((item) => item.id)))).length;
  const showScores = phase === "tie" || phase === "decided" || completeRankings;
  const scores = showScores ? scoredLabels(items, asScores(result?.scores)) : null;
  const tiedIds = phase === "tie" ? asIds(result?.tied_ids) : [];
  const winnerId = phase === "decided" ? result?.winner_id ?? null : null;
  const total = assignees.length;
  const waiting = phase !== "decided" && voted < total;
  const label = phase === "decided"
    ? `${labelFor(items, winnerId) ?? "One item"} was selected`
    : phase === "tie"
      ? `${voted} of ${total} chose among the tied items`
      : `${voted} of ${total} voted`;
  return {
    pick,
    phase,
    voted,
    total,
    waiting,
    items,
    my_ranking: mine ? asIds(mine.ranking) : null,
    my_tie_choice: mine && mine.tie_round === (result?.tie_round ?? 0) ? mine.tie_choice : null,
    scores,
    tied_ids: tiedIds,
    winner_id: winnerId,
    winner_label: labelFor(items, winnerId),
    label,
  };
}

async function decidedResultForTask(workspaceId: string, taskId: string): Promise<ResultRow | null> {
  const found = await db.from("loop_vote_results").select("phase, winner_id, scores, tied_ids, tie_round").eq("workspace_id", workspaceId).eq("task_id", taskId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  return (found.data as ResultRow | null) ?? null;
}

async function upsertBallot(input: { workspaceId: string; approvalId: string; taskId: string; userId: string; ranking: string[]; tieChoice: string | null; tieRound: number }) {
  const existing = await db.from("loop_vote_ballots").select("id").eq("approval_id", input.approvalId).eq("user_id", input.userId).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  const row = {
    workspace_id: input.workspaceId,
    approval_id: input.approvalId,
    task_id: input.taskId,
    user_id: input.userId,
    ranking: input.ranking,
    tie_choice: input.tieChoice,
    tie_round: input.tieRound,
    updated_at: new Date().toISOString(),
  };
  if (existing.data) {
    const saved = await db.from("loop_vote_ballots").update(row).eq("approval_id", input.approvalId).eq("user_id", input.userId);
    if (saved.error) throw new HubError(saved.error.message, 500);
    return;
  }
  const inserted = await db.from("loop_vote_ballots").insert({ ...row, created_at: new Date().toISOString() });
  if (inserted.error) throw new HubError(inserted.error.message, 500);
}

export async function submitVote(input: {
  userId: string;
  workspaceId: string;
  approvalId: string;
  ranking?: string[];
  tieChoice?: string;
}): Promise<VoteView & { status: "pending" | "tied" | "ready" }> {
  await requireMembership(input.userId, input.workspaceId);
  const found = await db.from("loop_approvals").select("*").eq("id", input.approvalId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const approval = found.data as { id: string; status: string; loop_id: string; step_position: number; previous_task_id: string | null } | null;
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
  if (phase === "decided") throw new HubError("This vote is already decided.", 409);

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
  const viewBase = async (status: "pending" | "tied" | "ready") => ({ ...(await readVoteView(input.userId, input.workspaceId, task.id)), status });

  if (phase !== "tie") {
    const ready = assignees.every((id) => ballots.some((row) => row.user_id === id && rankingIsComplete(asIds(row.ranking), itemIds)));
    if (!ready) return viewBase("pending");
    const tally = tallyRankings(ballots.filter((row) => assignees.includes(row.user_id)).map((row) => asIds(row.ranking)), itemIds);
    if (tally.winnerId) {
      await applyVoteWinner(input.workspaceId, task, tally.winnerId);
      await saveResult({ workspaceId: input.workspaceId, approvalId: approval.id, taskId: task.id, phase: "decided", winnerId: tally.winnerId, scores: tally.scores, tiedIds: [], tieRound: 0 });
      return viewBase("ready");
    }
    await saveResult({ workspaceId: input.workspaceId, approvalId: approval.id, taskId: task.id, phase: "tie", winnerId: null, scores: tally.scores, tiedIds: tally.tiedIds, tieRound: 1 });
    for (const ballot of ballots) {
      await db.from("loop_vote_ballots").update({ tie_choice: null, tie_round: 0 }).eq("approval_id", approval.id).eq("user_id", ballot.user_id);
    }
    return viewBase("tied");
  }

  const tieRound = current?.tie_round ?? 1;
  const tied = asIds(current?.tied_ids);
  const chosen = assignees.every((id) => ballots.some((row) => row.user_id === id && row.tie_round === tieRound && row.tie_choice && tied.includes(row.tie_choice)));
  if (!chosen) return viewBase("pending");
  const tally = tallyTieChoices(ballots.filter((row) => assignees.includes(row.user_id)).map((row) => row.tie_choice ?? ""), tied);
  if (tally.winnerId) {
    await applyVoteWinner(input.workspaceId, task, tally.winnerId);
    await saveResult({
      workspaceId: input.workspaceId,
      approvalId: approval.id,
      taskId: task.id,
      phase: "decided",
      winnerId: tally.winnerId,
      scores: asScores(current?.scores).length ? asScores(current?.scores) : tally.scores,
      tiedIds: [],
      tieRound,
    });
    return viewBase("ready");
  }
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
  return viewBase("tied");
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
