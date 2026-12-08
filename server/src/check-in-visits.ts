import { estimatedNextCheckIn, usualCheckIn, VISIT_DEBOUNCE_MS, type NextCheckInEstimate } from "../../shared/usual-check-in.js";
import { db, HubError } from "./db.js";
import type { Agent } from "./types.js";

/**
 * A list_my_tasks call is one visit, unless this assistant already visited in the last 15 minutes.
 * Returns the timestamp stored for Analytics, including the previous visit when this call is inside the debounce.
 */
export async function recordListMyTasksVisit(agent: Agent, now = new Date()): Promise<string | null> {
  if (!agent.workspace_id) return null;
  try {
    const latest = await db
      .from("agent_check_ins")
      .select("checked_in_at")
      .eq("workspace_id", agent.workspace_id)
      .eq("agent_id", agent.id)
      .order("checked_in_at", { ascending: false })
      .limit(1);
    const previous = ((latest.data ?? []) as { checked_in_at?: string }[])[0]?.checked_in_at;
    if (previous && now.getTime() - new Date(previous).getTime() <= VISIT_DEBOUNCE_MS) return previous;
    const checkedInAt = now.toISOString();
    const inserted = await db.from("agent_check_ins").insert({
      workspace_id: agent.workspace_id,
      agent_id: agent.id,
      checked_in_at: checkedInAt,
    });
    if (inserted.error) {
      console.error(JSON.stringify({ message: "check-in visit failed", agentId: agent.id, error: inserted.error.message }));
      return null;
    }
    await cacheUsualInterval(agent.workspace_id, agent.id, now).catch((error: unknown) => {
      console.error(JSON.stringify({ message: "check-in visit failed", agentId: agent.id, error: error instanceof Error ? error.message : String(error) }));
    });
    return checkedInAt;
  } catch (error) {
    console.error(JSON.stringify({ message: "check-in visit failed", agentId: agent.id, error: error instanceof Error ? error.message : String(error) }));
    return null;
  }
}

export async function listCheckInEstimates(workspaceId: string, now = new Date()): Promise<{ id: string; estimate: NextCheckInEstimate }[]> {
  const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const [agents, visits] = await Promise.all([
    db.from("agents").select("id, is_active, last_check_in_at, check_in_timezone").eq("workspace_id", workspaceId),
    db.from("agent_check_ins").select("agent_id, checked_in_at").eq("workspace_id", workspaceId).gte("checked_in_at", since).order("checked_in_at", { ascending: true }),
  ]);
  if (agents.error) throw new HubError(agents.error.message, 500);
  if (visits.error) throw new HubError(visits.error.message, 500);
  const byAgent = new Map<string, string[]>();
  for (const row of (visits.data ?? []) as { agent_id: string; checked_in_at: string }[]) {
    const list = byAgent.get(row.agent_id) ?? [];
    list.push(row.checked_in_at);
    byAgent.set(row.agent_id, list);
  }
  return ((agents.data ?? []) as { id: string; is_active: boolean; last_check_in_at: string | null; check_in_timezone: string | null }[])
    .filter((agent) => agent.is_active)
    .map((agent) => ({
      id: agent.id,
      estimate: estimatedNextCheckIn({
        times: byAgent.get(agent.id) ?? [],
        lastCheckInAt: agent.last_check_in_at,
        timeZone: agent.check_in_timezone,
        now,
      }),
    }));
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
