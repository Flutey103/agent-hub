import { db, HubError } from "./db.js";
import { signedImagesByItem } from "./checklist-images.js";
import { listTaskImageSelects, type ImageSelectView } from "./loop-image-selects.js";
import { signLoopObject } from "./loop-files.js";
import { taskReworkAllowed } from "./step-reviewers.js";
import { requireMembership } from "./tenant.js";
import { assertCanSeeTask } from "./task-audience.js";

export interface OutputFile {
  id: string;
  name: string;
  content_type: string;
  size_bytes: number;
  step_position: number | null;
  url: string;
}

export interface OutputChecklistItem {
  id: string;
  title: string;
  body: string;
  note: string | null;
  selected: boolean | null;
  images: { url: string; alt: string }[];
}

export interface TaskOutputView {
  task_id: string;
  title: string;
  loop_name: string | null;
  output: string;
  at: string;
  can_request_rework: boolean;
  files: OutputFile[];
  image_selects: ImageSelectView[];
  checklist: OutputChecklistItem[];
}

/** One read of a step's full output. Does not sync the inbox. */
export async function readTaskOutput(userId: string, workspaceId: string, taskId: string): Promise<TaskOutputView> {
  await requireMembership(userId, workspaceId);
  await assertCanSeeTask(userId, workspaceId, taskId);
  const found = await db.from("tasks").select("id, title, result_summary, brief, status, updated_at, created_at, completed_at, loop_run_id, stage_index, created_by, assignee_agent_id, completed_by_agent_id").eq("id", taskId).eq("workspace_id", workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const task = found.data as { id: string; title?: string; result_summary?: string | null; brief?: string | null; status?: string; updated_at?: string | null; created_at?: string | null; completed_at?: string | null; loop_run_id?: string | null; stage_index?: number | null; created_by?: string | null; assignee_agent_id?: string | null; completed_by_agent_id?: string | null } | null;
  const output = String(task?.result_summary || task?.brief || "").trim();
  if (!task || !output) throw new HubError("Not found", 404);
  let loopName: string | null = null;
  if (task.loop_run_id) {
    const run = await db.from("loop_runs").select("loop_id").eq("id", task.loop_run_id).eq("workspace_id", workspaceId).maybeSingle();
    if (run.error) throw new HubError(run.error.message, 500);
    const loopId = (run.data as { loop_id?: string | null } | null)?.loop_id;
    if (loopId) {
      const loop = await db.from("loops").select("name").eq("id", loopId).eq("workspace_id", workspaceId).maybeSingle();
      if (loop.error) throw new HubError(loop.error.message, 500);
      loopName = (loop.data as { name?: string | null } | null)?.name?.trim() || null;
    }
  }
  const runId = task.loop_run_id ?? null;
  return {
    task_id: task.id,
    title: task.title?.trim() || "Step",
    loop_name: loopName,
    output,
    at: task.completed_at || task.updated_at || task.created_at || new Date(0).toISOString(),
    can_request_rework: await taskReworkAllowed(userId, workspaceId, task),
    files: await filesForOutput(workspaceId, task.id, runId),
    image_selects: await imageSelectsForOutput(workspaceId, task.id, runId),
    checklist: await checklistForOutput(workspaceId, task.id, runId),
  };
}

/** Files from this task, or from every step of its loop run. Signed for a member. */
async function filesForOutput(workspaceId: string, taskId: string, runId: string | null): Promise<OutputFile[]> {
  const listed = runId
    ? await db.from("loop_files").select("id, name, content_type, size_bytes, step_position, storage_path").eq("workspace_id", workspaceId).eq("loop_run_id", runId)
    : await db.from("loop_files").select("id, name, content_type, size_bytes, step_position, storage_path").eq("workspace_id", workspaceId).eq("task_id", taskId);
  if (listed.error) throw new HubError(listed.error.message, 500);
  const rows = ((listed.data ?? []) as { id: string; name: string; content_type: string; size_bytes?: number | null; step_position?: number | null; storage_path: string }[])
    .sort((left, right) => (left.step_position ?? 0) - (right.step_position ?? 0) || left.name.localeCompare(right.name));
  const files: OutputFile[] = [];
  for (const row of rows) {
    files.push({
      id: row.id,
      name: row.name,
      content_type: row.content_type,
      size_bytes: row.size_bytes ?? 0,
      step_position: row.step_position ?? null,
      url: await signLoopObject(row.storage_path),
    });
  }
  return files;
}

/**
 * Image selects live on the agent step, not on the inbox delivery row.
 * A finished run shows the latest reviewed set, including which images were picked.
 */
async function imageSelectsForOutput(workspaceId: string, taskId: string, runId: string | null): Promise<ImageSelectView[]> {
  const own = await listTaskImageSelects(workspaceId, taskId);
  if (own.length) return own;
  if (!runId) return [];
  const listed = await db.from("tasks").select("id, expected_output, is_human, completed_at, updated_at, created_at").eq("workspace_id", workspaceId).eq("loop_run_id", runId);
  if (listed.error) throw new HubError(listed.error.message, 500);
  const steps = ((listed.data ?? []) as { id: string; expected_output?: string | null; is_human?: boolean | null; completed_at?: string | null; updated_at?: string | null; created_at?: string | null }[])
    .filter((row) => row.expected_output === "image_selects" && row.is_human !== true)
    .sort((left, right) => stamp(right) - stamp(left));
  for (const step of steps) {
    const items = await listTaskImageSelects(workspaceId, step.id);
    if (items.length) return items;
  }
  return [];
}

/** Checklist picks and item images also live on the agent step. */
async function checklistForOutput(workspaceId: string, taskId: string, runId: string | null): Promise<OutputChecklistItem[]> {
  const own = await checklistRows(workspaceId, taskId);
  if (own.length) return presentChecklist(workspaceId, own);
  if (!runId) return [];
  const listed = await db.from("loop_checklist_items").select("id, task_id, title, body, edited_title, edited_body, note, selected, round, created_at").eq("workspace_id", workspaceId).eq("loop_run_id", runId);
  if (listed.error) throw new HubError(listed.error.message, 500);
  const rows = latestChecklistRound((listed.data ?? []) as ChecklistRow[]);
  return presentChecklist(workspaceId, rows);
}

interface ChecklistRow {
  id: string;
  task_id?: string;
  title: string;
  body: string;
  edited_title?: string | null;
  edited_body?: string | null;
  note?: string | null;
  selected?: boolean | null;
  round?: number | null;
  created_at?: string | null;
}

async function checklistRows(workspaceId: string, taskId: string): Promise<ChecklistRow[]> {
  const listed = await db.from("loop_checklist_items").select("id, task_id, title, body, edited_title, edited_body, note, selected, round, created_at").eq("workspace_id", workspaceId).eq("task_id", taskId);
  if (listed.error) throw new HubError(listed.error.message, 500);
  return latestChecklistRound((listed.data ?? []) as ChecklistRow[]);
}

function latestChecklistRound(rows: ChecklistRow[]): ChecklistRow[] {
  const byTask = new Map<string, ChecklistRow[]>();
  for (const row of rows) {
    const key = row.task_id || "";
    const list = byTask.get(key) ?? [];
    list.push(row);
    byTask.set(key, list);
  }
  const latest: ChecklistRow[] = [];
  for (const group of byTask.values()) {
    const round = group.reduce((max, row) => Math.max(max, row.round ?? 0), 0);
    latest.push(...group.filter((row) => (row.round ?? 0) === round));
  }
  return latest.sort((left, right) => String(left.created_at ?? "").localeCompare(String(right.created_at ?? "")) || left.title.localeCompare(right.title));
}

async function presentChecklist(workspaceId: string, rows: ChecklistRow[]): Promise<OutputChecklistItem[]> {
  const signed = await signedImagesByItem(workspaceId, rows.map((row) => row.id));
  return rows.map((row) => ({
    id: row.id,
    title: row.edited_title?.trim() || row.title,
    body: row.edited_body?.trim() || row.body,
    note: row.note ?? null,
    selected: row.selected ?? null,
    images: (signed.get(row.id) ?? []).map((image) => ({ url: image.url, alt: image.alt })),
  }));
}

function stamp(row: { completed_at?: string | null; updated_at?: string | null; created_at?: string | null }): number {
  return Date.parse(row.completed_at || row.updated_at || row.created_at || "") || 0;
}
