import { db } from "./db.js";
import type { Agent } from "./types.js";

/** Remember that this assistant called in. A bookkeeping failure does not fail the tool. */
export async function recordCheckIn(agent: Agent): Promise<void> {
  if (!agent.workspace_id) return;
  const now = new Date().toISOString();
  const result = await db
    .from("agents")
    .update({ last_check_in_at: now, last_seen_at: now })
    .eq("id", agent.id)
    .eq("workspace_id", agent.workspace_id);
  if (result.error) {
    console.error(JSON.stringify({ message: "check-in update failed", agentId: agent.id, error: result.error.message }));
  }
}
