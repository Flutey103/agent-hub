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
    headline: suggestion.headline,
    body: suggestion.body,
  });
  if (notice.error && !/duplicate|unique/i.test(notice.error.message)) {
    console.error(JSON.stringify({ message: "service notice failed", error: notice.error.message }));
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
