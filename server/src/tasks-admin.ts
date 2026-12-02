/**
 * Dashboard task deletion. There is no MCP delete_task tool: a connected agent
 * can already release or fail work, and letting it erase tasks would drop human
 * notes and history without an owner in the loop.
 */
import { db, HubError } from "./db.js";
import { requireMembership } from "./tenant.js";

export async function deleteWorkspaceTask(input: { userId: string; workspaceId: string; taskId: string }): Promise<{ id: string }> {
  const role = await membershipRole(input.userId, input.workspaceId);
  const existing = await db.from("tasks").select("id, created_by").eq("id", input.taskId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  let task = existing.data as { id: string; created_by: string | null } | null;
  if (!task) {
    const legacy = await db.from("tasks").select("id, created_by").eq("legacy_board_task_id", input.taskId).eq("workspace_id", input.workspaceId).maybeSingle();
    if (legacy.error) throw new HubError(legacy.error.message, 500);
    task = (legacy.data as { id: string; created_by: string | null } | null) ?? null;
  }
  if (!task) throw new HubError("Not found. Old board tasks are copied into tasks by the unify migration.", 404);
  const creator = task.created_by !== null && task.created_by === input.userId;
  if (role !== "owner" && role !== "admin" && !creator) throw new HubError("Only an owner, admin, or the person who created the task can delete it", 403);
  await clearTaskDependents(input.workspaceId, task.id);
  const removed = await db.from("tasks").delete().eq("id", task.id).eq("workspace_id", input.workspaceId);
  if (removed.error) throw new HubError(removed.error.message, 500);
  return { id: task.id };
}

async function membershipRole(userId: string, workspaceId: string): Promise<string> {
  await requireMembership(userId, workspaceId);
  const { data, error } = await db.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
  if (error) throw new HubError(error.message, 500);
  return (data as { role?: string } | null)?.role ?? "";
}

/**
 * Follow-up tasks stay, with the parent link cleared. Documents and facts stay,
 * unlinked from this task. Tool-call rows stay as an audit trail, unlinked.
 * Handoff notes and activity rows that belong only to this task are removed.
 */
async function clearTaskDependents(workspaceId: string, taskId: string): Promise<void> {
  const updates: { table: string; column: string; value: null }[] = [
    { table: "tasks", column: "parent_task_id", value: null },
    { table: "artifacts", column: "task_id", value: null },
    { table: "facts", column: "task_id", value: null },
    { table: "tool_calls", column: "task_id", value: null },
  ];
  for (const { table, column, value } of updates) {
    const updated = await db.from(table).update({ [column]: value }).eq(column, taskId).eq("workspace_id", workspaceId);
    if (updated.error) throw new HubError(updated.error.message, 500);
  }
  for (const table of ["handoff_notes", "activity"]) {
    const removed = await db.from(table).delete().eq("task_id", taskId).eq("workspace_id", workspaceId);
    if (removed.error) throw new HubError(removed.error.message, 500);
  }
}
