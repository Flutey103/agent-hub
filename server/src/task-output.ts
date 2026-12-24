import { isListKind } from "../../shared/list-select.js";
import { asKind, formatPrevious } from "../../shared/loop-output.js";
import { db, HubError } from "./db.js";
import { voteHandoffForTask } from "./list-vote.js";
import { signLoopObject } from "./loop-files.js";
import { listTaskContacts } from "./loop-contacts.js";
import { listTaskEmails } from "./loop-emails.js";
import { listTaskImageSelects } from "./loop-image-selects.js";
import { taskReworkAllowed } from "./step-reviewers.js";
import { requireMembership } from "./tenant.js";
import type { Task } from "./types.js";

export interface OutputFile {
  id: string;
  name: string;
  content_type: string;
  size_bytes: number;
  step_position: number | null;
  url: string;
}

export interface TaskOutputView {
  task_id: string;
  title: string;
  loop_name: string | null;
  output: string;
  at: string;
  can_request_rework: boolean;
  files: OutputFile[];
}

/** One read of a step's full output. Does not sync the inbox. */
export async function readTaskOutput(userId: string, workspaceId: string, taskId: string): Promise<TaskOutputView> {
  await requireMembership(userId, workspaceId);
  const found = await db.from("tasks").select("*").eq("id", taskId).eq("workspace_id", workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const task = found.data as (Task & { title?: string; result_summary?: string | null; brief?: string | null; status?: string; updated_at?: string | null; created_at?: string | null; completed_at?: string | null; loop_run_id?: string | null; stage_index?: number | null; created_by?: string | null; assignee_agent_id?: string | null; completed_by_agent_id?: string | null }) | null;
  const selection = task ? await selectionText(task) : "";
  const output = [String(task?.result_summary || task?.brief || "").trim(), selection].filter(Boolean).join("\n\n");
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
  return {
    task_id: task.id,
    title: task.title?.trim() || "Step",
    loop_name: loopName,
    output,
    at: task.completed_at || task.updated_at || task.created_at || new Date(0).toISOString(),
    can_request_rework: await taskReworkAllowed(userId, workspaceId, task),
    files: await filesForOutput(workspaceId, task.id, task.loop_run_id ?? null),
  };
}

async function selectionText(task: Task): Promise<string> {
  const source = isListKind(asKind(task.expected_output))
    ? task
    : task.parent_task_id
      ? ((await db.from("tasks").select("*").eq("id", task.parent_task_id).eq("workspace_id", task.workspace_id).maybeSingle()).data as Task | null)
      : null;
  const listTask = source && isListKind(asKind(source.expected_output)) ? source : await latestListOnRun(task);
  if (!listTask) return "";
  const kind = asKind(listTask.expected_output);
  const vote = await voteHandoffForTask(listTask.workspace_id, listTask.id);
  if (kind === "checklist") {
    const items = await db.from("loop_checklist_items").select("title, body, edited_title, edited_body, note, selected, round").eq("task_id", listTask.id).eq("workspace_id", listTask.workspace_id);
    const rows = ((items.data ?? []) as { title: string; body: string; edited_title?: string | null; edited_body?: string | null; note?: string | null; selected?: boolean | null; round: number }[]);
    const round = rows.reduce((max, row) => Math.max(max, row.round), 0);
    const picked = rows.filter((row) => row.round === round && row.selected === true).map((row) => ({ title: row.edited_title?.trim() || row.title, body: row.edited_body?.trim() || row.body, note: row.note ?? null }));
    return formatPrevious({ kind, text: listTask.result_summary, files: [], items: picked, contacts: [], emails: [], vote });
  }
  if (kind === "contacts") {
    const rows = await listTaskContacts(listTask.workspace_id, listTask.id);
    return formatPrevious({
      kind,
      text: listTask.result_summary,
      files: [],
      items: [],
      contacts: rows.filter((row) => row.decision === "accepted").map((row) => ({ id: row.id, name: row.name, email: row.email, company: row.company, role: row.role, url: row.url, about: row.about, fit_reason: row.fit_reason, sources: row.sources, outcome: row.outcome, outcome_note: row.outcome_note })),
      emails: [],
      vote,
    });
  }
  if (kind === "emails") {
    const emails = await listTaskEmails(listTask.workspace_id, listTask.id);
    return formatPrevious({ kind, text: listTask.result_summary, files: [], items: [], contacts: [], emails: emails.filter((row) => row.status === "approved" || row.status === "sent" || row.status === "failed"), vote });
  }
  if (kind === "image_selects") {
    const imageSelects = await listTaskImageSelects(listTask.workspace_id, listTask.id);
    return formatPrevious({ kind, text: listTask.result_summary, files: [], items: [], contacts: [], emails: [], vote, image_selects: imageSelects.filter((row) => row.status === "approved" || row.selected).map((row) => ({ ...row, selected: true })) });
  }
  return "";
}

async function latestListOnRun(task: Task): Promise<Task | null> {
  if (!task.loop_run_id) return null;
  const listed = await db.from("tasks").select("*").eq("workspace_id", task.workspace_id).eq("loop_run_id", task.loop_run_id);
  if (listed.error) throw new HubError(listed.error.message, 500);
  return ((listed.data ?? []) as Task[])
    .filter((row) => !row.is_human && isListKind(asKind(row.expected_output)))
    .sort((left, right) => (right.stage_index ?? 0) - (left.stage_index ?? 0))[0] ?? null;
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
