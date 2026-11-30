import { db, HubError } from "./db.js";

/** An assistant finished a shared task. The activity row is what Analytics counts. */
export async function recordAgentCompletion(input: { workspaceId: string; agentId: string; taskId: string; detail?: Record<string, unknown> }): Promise<void> {
  const saved = await db.from("tasks").update({ completed_by_agent_id: input.agentId }).eq("id", input.taskId).eq("workspace_id", input.workspaceId);
  if (saved.error) throw new HubError(saved.error.message, 500);
  const activity = await db.from("activity").insert({
    workspace_id: input.workspaceId,
    agent_id: input.agentId,
    task_id: input.taskId,
    event: "completed",
    detail: input.detail ?? {},
  });
  if (activity.error) throw new HubError(activity.error.message, 500);
}
