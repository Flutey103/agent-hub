import { recordListMyTasksVisit } from "./check-in-visits.js";
import { db } from "./db.js";
import type { Agent } from "./types.js";

/**
 * One write path for the clocks the profile, cards, overdue logic, and Analytics read.
 * A meaningful tool updates last activity (`last_seen_at`).
 * list_my_tasks is a check-in: the visit row and `last_check_in_at` share one timestamp.
 * Protocol traffic never calls this.
 */
export async function noteToolCall(agent: Agent, tool: string): Promise<void> {
  if (!agent.workspace_id) return;
  const now = new Date();
  const seen = await db.from("agents").update({ last_seen_at: now.toISOString() }).eq("id", agent.id).eq("workspace_id", agent.workspace_id);
  if (seen.error) {
    console.error(JSON.stringify({ message: "activity update failed", agentId: agent.id, error: seen.error.message }));
  }
  if (tool !== "list_my_tasks") return;
  const checkedInAt = await recordListMyTasksVisit(agent, now);
  if (!checkedInAt) return;
  const marked = await db.from("agents").update({ last_check_in_at: checkedInAt }).eq("id", agent.id).eq("workspace_id", agent.workspace_id);
  if (marked.error) {
    console.error(JSON.stringify({ message: "check-in update failed", agentId: agent.id, error: marked.error.message }));
  }
}
