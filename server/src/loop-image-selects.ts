import { cleanInboxSummary } from "../../shared/inbox-summary.js";
import { decodeChecklistImage } from "./checklist-images.js";
import { db, HubError } from "./db.js";
import { signLoopObject, storeLoopObject } from "./loop-files.js";
import { assertCanDecideOutput } from "./step-reviewers.js";
import { requireMembership } from "./tenant.js";
import type { Agent, Task } from "./types.js";

export interface ImageSelectInput {
  text: string;
  alt?: string;
  content_base64?: string;
  media_type?: string;
  file_id?: string;
}

export interface ImageSelectView {
  id: string;
  text: string;
  url: string;
  alt: string;
  comment: string | null;
  status: "pending" | "approved" | "rework";
  position: number;
}

interface StoredItem {
  id: string;
  workspace_id: string;
  loop_id: string | null;
  loop_run_id: string | null;
  task_id: string;
  round: number;
  position: number;
  text: string;
  image_path: string;
  content_type: string;
  alt_text: string;
  reviewer_comment: string | null;
  status: "pending" | "approved" | "rework";
}

function asItem(row: Record<string, unknown>): StoredItem {
  const status = row.status === "approved" || row.status === "rework" ? row.status : "pending";
  return {
    id: String(row.id),
    workspace_id: String(row.workspace_id),
    loop_id: row.loop_id ? String(row.loop_id) : null,
    loop_run_id: row.loop_run_id ? String(row.loop_run_id) : null,
    task_id: String(row.task_id),
    round: Number(row.round ?? 1),
    position: Number(row.position ?? 0),
    text: String(row.text ?? ""),
    image_path: String(row.image_path ?? ""),
    content_type: String(row.content_type ?? ""),
    alt_text: String(row.alt_text ?? ""),
    reviewer_comment: typeof row.reviewer_comment === "string" && row.reviewer_comment.trim() ? row.reviewer_comment : null,
    status,
  };
}

async function present(row: StoredItem): Promise<ImageSelectView> {
  return {
    id: row.id,
    text: row.text,
    url: await signLoopObject(row.image_path),
    alt: row.alt_text,
    comment: row.reviewer_comment,
    status: row.status,
    position: row.position,
  };
}

async function heldTask(agent: Agent, taskId: string): Promise<Task> {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const found = await db.from("tasks").select("*").eq("id", taskId).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const task = found.data as Task | null;
  if (!task || task.claimed_by !== agent.id || task.status !== "claimed") {
    throw new HubError("You can send image selects only on the task you hold", 403);
  }
  return task;
}

async function rowsForTask(workspaceId: string, taskId: string): Promise<StoredItem[]> {
  const listed = await db.from("loop_image_selects").select("*").eq("workspace_id", workspaceId).eq("task_id", taskId).order("position");
  if (listed.error) throw new HubError(listed.error.message, 500);
  return ((listed.data ?? []) as Record<string, unknown>[]).map(asItem);
}

function latestRound(rows: StoredItem[]): StoredItem[] {
  const round = rows.reduce((max, row) => Math.max(max, row.round), 0);
  return rows.filter((row) => row.round === round).sort((left, right) => left.position - right.position);
}

export async function listTaskImageSelects(workspaceId: string, taskId: string): Promise<ImageSelectView[]> {
  const rows = latestRound(await rowsForTask(workspaceId, taskId));
  const shown = [];
  for (const row of rows) shown.push(await present(row));
  return shown;
}

export async function approvedImageSelectsForRun(workspaceId: string, runId: string): Promise<ImageSelectView[]> {
  const listed = await db.from("loop_image_selects").select("*").eq("workspace_id", workspaceId).eq("loop_run_id", runId).eq("status", "approved").order("position");
  if (listed.error) throw new HubError(listed.error.message, 500);
  const shown = [];
  for (const row of ((listed.data ?? []) as Record<string, unknown>[]).map(asItem)) shown.push(await present(row));
  return shown;
}

export async function imageSelectFeedbackForRun(workspaceId: string, runId: string): Promise<ImageSelectView[]> {
  const listed = await db.from("loop_image_selects").select("*").eq("workspace_id", workspaceId).eq("loop_run_id", runId).eq("status", "rework").order("position");
  if (listed.error) throw new HubError(listed.error.message, 500);
  const shown = [];
  for (const row of ((listed.data ?? []) as Record<string, unknown>[]).map(asItem)) {
    if (!row.reviewer_comment) continue;
    shown.push(await present(row));
  }
  return shown;
}

function readInboxSummary(value: unknown): string | null {
  try {
    return cleanInboxSummary(value);
  } catch (error) {
    throw new HubError(error instanceof Error ? error.message : "The inbox summary is not valid", 400);
  }
}

async function storeItems(agent: Agent, task: Task, items: ImageSelectInput[], loopId: string | null, inboxSummary: string | null) {
  if (!items.length) throw new HubError("An empty image select list is rejected.", 400);
  if (items.length > 12) throw new HubError("An image select list can have at most 12 items.", 400);
  const existing = await rowsForTask(agent.workspace_id!, task.id);
  if (existing.some((row) => row.status === "pending")) {
    const removed = await db.from("loop_image_selects").delete().eq("workspace_id", agent.workspace_id).eq("task_id", task.id).eq("status", "pending");
    if (removed.error) throw new HubError(removed.error.message, 500);
  }
  const kept = existing.filter((row) => row.status !== "pending");
  const nextRound = kept.length ? kept.reduce((max, row) => Math.max(max, row.round), 0) + 1 : 1
  const stored: ImageSelectView[] = [];
  for (let position = 0; position < items.length; position += 1) {
    const item = items[position];
    const text = item.text?.trim() ?? "";
    if (!text || text.length > 4000) throw new HubError(`Item ${position + 1} needs text of 1-4000 characters.`, 400);
    if (!item.content_base64 || !item.media_type) throw new HubError(`Item ${position + 1} needs an image.`, 400);
    const image = decodeChecklistImage(item.media_type, item.content_base64);
    const id = crypto.randomUUID();
    const path = `${agent.workspace_id}/image-selects/${task.id}/${id}`;
    await storeLoopObject(path, image.bytes, image.contentType);
    const inserted = await db.from("loop_image_selects").insert({
      id,
      workspace_id: agent.workspace_id,
      loop_id: loopId,
      loop_run_id: task.loop_run_id,
      task_id: task.id,
      round: nextRound,
      position,
      text,
      image_path: path,
      content_type: image.contentType,
      alt_text: (item.alt ?? "").trim().slice(0, 300),
      status: "pending",
    }).select("*").single();
    if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not save the image selects", 500);
    stored.push(await present(asItem(inserted.data as Record<string, unknown>)));
  }
  if (inboxSummary) {
    const noted = await db.from("tasks").update({ inbox_summary: inboxSummary }).eq("id", task.id).eq("workspace_id", agent.workspace_id);
    if (noted.error) throw new HubError(noted.error.message, 500);
  }
  return { task_id: task.id, stored: stored.length, items: stored, inbox_summary: inboxSummary };
}

export async function putLoopImageSelects(agent: Agent, input: { task_id: string; items: ImageSelectInput[]; inbox_summary?: string | null }) {
  const task = await heldTask(agent, input.task_id);
  if (!task.loop_run_id) throw new HubError("This task is not a loop step. Send the items with put_task_image_selects.", 400);
  if (task.expected_output !== "image_selects") throw new HubError("You can send image selects only for the image selects step you hold", 403);
  const run = await db.from("loop_runs").select("loop_id").eq("id", task.loop_run_id).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (run.error) throw new HubError(run.error.message, 500);
  const loopId = (run.data as { loop_id?: string } | null)?.loop_id ?? null;
  return storeItems(agent, task, input.items, loopId, readInboxSummary(input.inbox_summary));
}

export async function putTaskImageSelects(agent: Agent, input: { task_id: string; items: ImageSelectInput[]; inbox_summary?: string | null }) {
  const task = await heldTask(agent, input.task_id);
  if (task.loop_run_id) throw new HubError("This is a loop step. Send the items with put_loop_image_selects.", 400);
  if (task.expected_output !== "image_selects") throw new HubError("You can send image selects only for the image selects task you hold", 403);
  return storeItems(agent, task, input.items, null, readInboxSummary(input.inbox_summary));
}

export async function saveImageSelectComments(input: {
  userId: string;
  workspaceId: string;
  taskId: string;
  comments: { id: string; comment: string }[];
}): Promise<{ note: string; loopRunId: string; stepPosition: number; items: ImageSelectView[] }> {
  await requireMembership(input.userId, input.workspaceId);
  await assertCanDecideOutput(input.userId, input.workspaceId, input.taskId);
  const task = await db.from("tasks").select("id, loop_run_id, stage_index, workspace_id").eq("id", input.taskId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (task.error) throw new HubError(task.error.message, 500);
  const row = task.data as { id: string; loop_run_id: string | null; stage_index: number | null } | null;
  if (!row?.loop_run_id || row.stage_index == null) throw new HubError("This step is not part of a loop run", 409);
  const current = latestRound(await rowsForTask(input.workspaceId, input.taskId));
  if (!current.length) throw new HubError("This step has no image selects yet", 404);
  const byId = new Map(current.map((item) => [item.id, item]));
  const noted: { text: string; comment: string }[] = [];
  for (const comment of input.comments) {
    const item = byId.get(comment.id);
    const text = comment.comment?.trim() ?? "";
    if (!item || !text) continue;
    if (text.length > 2000) throw new HubError("Keep a comment to 2000 characters", 400);
    const saved = await db.from("loop_image_selects").update({ reviewer_comment: text, status: "rework" }).eq("id", item.id).eq("workspace_id", input.workspaceId);
    if (saved.error) throw new HubError(saved.error.message, 500);
    item.reviewer_comment = text;
    item.status = "rework";
    noted.push({ text: item.text, comment: text });
  }
  if (!noted.length) throw new HubError("Add a comment on at least one item before sending it back.", 400);
  const note = ["Rework the image selects.", ...noted.map((item, index) => `${index + 1}. ${item.text}\nComment: ${item.comment}`)].join("\n\n").slice(0, 8000);
  const items = [];
  for (const item of current) items.push(await present(item));
  return { note, loopRunId: row.loop_run_id, stepPosition: row.stage_index, items };
}

export async function approveImageSelects(input: { userId: string; workspaceId: string; taskId: string }): Promise<ImageSelectView[]> {
  await requireMembership(input.userId, input.workspaceId);
  await assertCanDecideOutput(input.userId, input.workspaceId, input.taskId);
  const current = latestRound(await rowsForTask(input.workspaceId, input.taskId));
  if (!current.length) throw new HubError("This step has no image selects yet", 404);
  for (const item of current) {
    const saved = await db.from("loop_image_selects").update({ status: "approved" }).eq("id", item.id).eq("workspace_id", input.workspaceId);
    if (saved.error) throw new HubError(saved.error.message, 500);
    item.status = "approved";
  }
  const items = [];
  for (const item of current) items.push(await present(item));
  return items;
}

export async function assertImageSelectsApproved(workspaceId: string, taskId: string): Promise<void> {
  const current = latestRound(await rowsForTask(workspaceId, taskId));
  if (!current.length) throw new HubError("This step needs image selects. Send them with put_loop_image_selects, or call release_task with a reason.", 409);
  if (current.some((item) => item.status !== "approved")) throw new HubError("Approve the image selects, or send comments back as a rework ticket.", 409);
}
