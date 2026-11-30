import { loadMismatch, type LoadLoop, type LoadStep } from "../../shared/analytics.js";
import { cadenceHours, isLatePickup, serviceSuggestion, serviceWindow, type ServiceKind } from "../../shared/service-flag.js";
import { db } from "./db.js";
import type { Agent } from "./types.js";

export async function recordServiceEvent(input: {
  workspaceId: string;
  loopId: string;
  loopRunId?: string | null;
  taskId?: string | null;
  agentId?: string | null;
  kind: ServiceKind;
  slotAt?: string | null;
}): Promise<void> {
  const inserted = await db.from("loop_service_events").insert({
    workspace_id: input.workspaceId,
    loop_id: input.loopId,
    loop_run_id: input.loopRunId ?? null,
    task_id: input.taskId ?? null,
    agent_id: input.agentId ?? null,
    kind: input.kind,
    slot_at: input.slotAt ?? null,
  });
  if (inserted.error) {
    console.error(JSON.stringify({ message: "service event failed", error: inserted.error.message }));
    return;
  }
  if (input.agentId && (input.kind === "skipped" || input.kind === "late")) await maybeFlagAgent(input.workspaceId, input.agentId);
}

async function maybeFlagAgent(workspaceId: string, agentId: string): Promise<void> {
  const events = await db.from("loop_service_events").select("id, agent_id, loop_id, kind, slot_at, created_at").eq("workspace_id", workspaceId).eq("agent_id", agentId);
  if (events.error || !events.data) return;
  const window = serviceWindow(events.data as Parameters<typeof serviceWindow>[0], agentId);
  if (!window.flagged) return;
  const agent = await db.from("agents").select("id, name, check_in_kind, check_in_time").eq("id", agentId).eq("workspace_id", workspaceId).maybeSingle();
  if (agent.error || !agent.data) return;
  const row = agent.data as { id: string; name: string; check_in_kind: string | null };
  const loops = await db.from("loops").select("id, name, schedule_kind, schedule_interval").eq("workspace_id", workspaceId).eq("is_active", true);
  const related = ((events.data ?? []) as { loop_id: string }[]).map((event) => event.loop_id);
  const match = ((loops.data ?? []) as { id: string; name: string; schedule_kind: string | null; schedule_interval: number | null }[]).find((loop) => related.includes(loop.id));
  const suggestion = serviceSuggestion({
    agentName: row.name,
    agentHours: cadenceHours(row.check_in_kind),
    loopName: match?.name ?? null,
    loopHours: cadenceHours(match?.schedule_kind, match?.schedule_interval),
    overdue: false,
  });
  const notice = await db.from("agent_service_notices").insert({
    workspace_id: workspaceId,
    agent_id: agentId,
    kind: "missing_runs",
    headline: suggestion.headline,
    body: suggestion.body,
  });
  if (notice.error && !/duplicate|unique/i.test(notice.error.message)) {
    console.error(JSON.stringify({ message: "service notice failed", error: notice.error.message }));
  }
}

/** One inbox note the first time an assistant's check-ins cannot keep up with its loops. */
export async function noteLoadMismatch(workspaceId: string): Promise<void> {
  const [agents, loops, steps, runs, notices] = await Promise.all([
    db.from("agents").select("id, name, provider, check_in_kind, connection_key, client_uri, website_url, oauth_client_id").eq("workspace_id", workspaceId).eq("is_active", true),
    db.from("loops").select("id, name, is_active, schedule_kind, schedule_interval, overlap_policy, max_queued").eq("workspace_id", workspaceId).eq("is_active", true),
    db.from("loop_steps").select("loop_id, position, kind, agent_id").eq("workspace_id", workspaceId),
    db.from("tasks").select("id, assignee_agent_id, status").eq("workspace_id", workspaceId).in("status", ["queued", "claimed"]),
    db.from("agent_service_notices").select("agent_id").eq("workspace_id", workspaceId).eq("kind", "load"),
  ]);
  if (agents.error || loops.error || steps.error) return;
  const told = new Set(((notices.data ?? []) as { agent_id: string }[]).map((row) => row.agent_id));
  const queue = new Map<string, number>();
  for (const task of (runs.data ?? []) as { assignee_agent_id: string | null }[]) {
    if (!task.assignee_agent_id) continue;
    queue.set(task.assignee_agent_id, (queue.get(task.assignee_agent_id) ?? 0) + 1);
  }
  for (const agent of (agents.data ?? []) as { id: string; name: string; provider?: string | null; check_in_kind?: string | null; connection_key?: string | null; client_uri?: string | null; website_url?: string | null; oauth_client_id?: string | null }[]) {
    if (told.has(agent.id)) continue;
    const advice = loadMismatch({
      agent: { ...agent, id: agent.id },
      loops: (loops.data ?? []) as LoadLoop[],
      steps: (steps.data ?? []) as LoadStep[],
      queueDepth: queue.get(agent.id) ?? 0,
    });
    if (!advice) continue;
    const notice = await db.from("agent_service_notices").insert({
      workspace_id: workspaceId,
      agent_id: agent.id,
      kind: "load",
      headline: advice.headline,
      body: advice.body,
    });
    if (notice.error && !/duplicate|unique/i.test(notice.error.message)) {
      console.error(JSON.stringify({ message: "load notice failed", error: notice.error.message }));
    }
  }
}

export async function noteLoopPickup(agent: Agent, task: { id: string; loop_run_id: string | null; created_at?: string | null; workspace_id?: string }): Promise<void> {
  if (!task.loop_run_id || !agent.workspace_id) return;
  const now = new Date();
  const runResult = await db.from("loop_runs").select("id, loop_id, slot_at, available_at, picked_up_at, started_at").eq("id", task.loop_run_id).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (runResult.error || !runResult.data) return;
  const run = runResult.data as { id: string; loop_id: string; slot_at: string | null; available_at: string | null; picked_up_at: string | null; started_at: string | null };
  if (!run.picked_up_at) {
    await db.from("loop_runs").update({ picked_up_at: now.toISOString() }).eq("id", run.id).eq("workspace_id", agent.workspace_id);
  }
  const loopResult = await db.from("loops").select("schedule_kind, schedule_interval").eq("id", run.loop_id).eq("workspace_id", agent.workspace_id).maybeSingle();
  const agentResult = await db.from("agents").select("check_in_kind").eq("id", agent.id).eq("workspace_id", agent.workspace_id).maybeSingle();
  const loop = loopResult.data as { schedule_kind: string | null; schedule_interval: number | null } | null;
  const cadence = agentResult.data as { check_in_kind: string | null } | null;
  const availableAt = run.available_at ?? task.created_at ?? run.started_at ?? now.toISOString();
  const late = isLatePickup({
    availableAt,
    pickedUpAt: now.toISOString(),
    slotAt: run.slot_at,
    loopHours: cadenceHours(loop?.schedule_kind, loop?.schedule_interval),
    agentHours: cadenceHours(cadence?.check_in_kind),
  });
  await recordServiceEvent({
    workspaceId: agent.workspace_id,
    loopId: run.loop_id,
    loopRunId: run.id,
    taskId: task.id,
    agentId: agent.id,
    kind: late ? "late" : "picked_up",
    slotAt: run.slot_at,
  });
}
