import { db, HubError } from "./db.js";
import { taskReworkAllowed } from "./step-reviewers.js";
import { requireMembership } from "./tenant.js";

export interface TaskOutputView {
  task_id: string;
  title: string;
  loop_name: string | null;
  output: string;
  at: string;
  can_request_rework: boolean;
}

/** One read of a step's full output. Does not sync the inbox. */
export async function readTaskOutput(userId: string, workspaceId: string, taskId: string): Promise<TaskOutputView> {
  await requireMembership(userId, workspaceId);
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
  return {
    task_id: task.id,
    title: task.title?.trim() || "Step",
    loop_name: loopName,
    output,
    at: task.completed_at || task.updated_at || task.created_at || new Date(0).toISOString(),
    can_request_rework: await taskReworkAllowed(userId, workspaceId, task),
  };
}
