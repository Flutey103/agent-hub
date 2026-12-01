import { usualCheckIn, VISIT_DEBOUNCE_MS } from "../../shared/usual-check-in.js";
import { db } from "./db.js";
import type { Agent } from "./types.js";

/** A list_my_tasks call is one visit, unless this assistant already visited in the last 15 minutes. */
export async function recordListMyTasksVisit(agent: Agent): Promise<void> {
  if (!agent.workspace_id) return;
  try {
    const now = new Date();
    const latest = await db
      .from("agent_check_ins")
      .select("checked_in_at")
      .eq("workspace_id", agent.workspace_id)
      .eq("agent_id", agent.id)
      .order("checked_in_at", { ascending: false })
      .limit(1);
    const previous = ((latest.data ?? []) as { checked_in_at?: string }[])[0]?.checked_in_at;
    if (previous && now.getTime() - new Date(previous).getTime() <= VISIT_DEBOUNCE_MS) return;
    const checkedInAt = now.toISOString();
    const inserted = await db.from("agent_check_ins").insert({
      workspace_id: agent.workspace_id,
      agent_id: agent.id,
      checked_in_at: checkedInAt,
    });
    if (inserted.error) {
      console.error(JSON.stringify({ message: "check-in visit failed", agentId: agent.id, error: inserted.error.message }));
      return;
    }
    await cacheUsualInterval(agent.workspace_id, agent.id, now);
  } catch (error) {
    console.error(JSON.stringify({ message: "check-in visit failed", agentId: agent.id, error: error instanceof Error ? error.message : String(error) }));
  }
}

async function cacheUsualInterval(workspaceId: string, agentId: string, now: Date) {
  const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const listed = await db
    .from("agent_check_ins")
    .select("checked_in_at")
    .eq("workspace_id", workspaceId)
    .eq("agent_id", agentId)
    .gte("checked_in_at", since)
    .order("checked_in_at", { ascending: true });
  if (listed.error) return;
  const times = ((listed.data ?? []) as { checked_in_at: string }[]).map((row) => row.checked_in_at);
  const usual = usualCheckIn(times, null, now);
  await db.from("agents").update({
    usual_check_in_interval_seconds: usual.seconds,
    usual_check_in_sample_count: usual.sampleCount,
    usual_check_in_computed_at: now.toISOString(),
  }).eq("id", agentId).eq("workspace_id", workspaceId);
}
