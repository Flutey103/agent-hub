import { z } from "zod";
import {
  CAPABILITY_PAYLOAD_MAX_BYTES,
  CAPABILITY_PLATFORMS,
  CAPABILITY_SCHEMA_VERSION,
  CONNECTION_STATUSES,
  SKILL_SOURCES,
  SELF_TASKS,
  briefForSelfTask,
  type CapabilityReport,
  type SelfTaskId,
} from "../../shared/capability-report.js";
import { assertAgentOwner } from "./agent-ownership.js";
import { recordAgentCompletion } from "./completion.js";
import { db, HubError } from "./db.js";
import { emitWorkReady } from "./work-ready.js";
import type { Agent, Task } from "./types.js";

const short = z.string().trim().min(1).max(200);
const note = z.string().trim().max(500);

const reportSchema = z.object({
  schema_version: z.literal(CAPABILITY_SCHEMA_VERSION),
  agent: z.object({
    name: short,
    platform: z.enum(CAPABILITY_PLATFORMS),
    model: z.string().trim().max(120).optional(),
  }),
  connections: z.array(z.object({
    name: short,
    provider: short,
    status: z.enum(CONNECTION_STATUSES),
    scopes: z.array(short).max(40).optional(),
    tools_count: z.number().int().min(0).max(10000).optional(),
    notes: note.optional(),
  })).max(100),
  skills: z.array(z.object({
    name: short,
    description: z.string().trim().min(1).max(500),
    source: z.enum(SKILL_SOURCES),
  })).max(200),
  tools: z.array(z.object({
    name: short,
    namespace: short,
    description: z.string().trim().max(500).optional(),
  })).max(400).optional(),
  limits: note.optional(),
  notes: note.optional(),
  reported_at: z.string().datetime(),
});

export function parseCapabilityReport(raw: unknown): CapabilityReport {
  const encoded = JSON.stringify(raw ?? null);
  if (encoded.length > CAPABILITY_PAYLOAD_MAX_BYTES) throw new HubError("Capability report must be 256KB or smaller", 400);
  const parsed = reportSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues.slice(0, 8).map((issue) => `${issue.path.join(".") || "payload"}: ${issue.message}`).join("; ");
    throw new HubError(`Capability report is not valid. ${details}`, 400);
  }
  return parsed.data;
}

export function selfTaskTemplates() {
  return SELF_TASKS;
}

async function openSystemTask(workspaceId: string, agentId: string, kind: SelfTaskId): Promise<Task | null> {
  const existing = await db
    .from("tasks")
    .select("*")
    .eq("workspace_id", workspaceId)
    .eq("assignee_agent_id", agentId)
    .eq("system_kind", kind)
    .in("status", ["queued", "claimed"]);
  if (existing.error) throw new HubError(existing.error.message, 500);
  return ((existing.data ?? []) as Task[])[0] ?? null;
}

export async function issueSelfTask(input: { userId: string; workspaceId: string; agentId: string; template: SelfTaskId }) {
  const owned = await assertAgentOwner(input.userId, input.workspaceId, input.agentId);
  const template = SELF_TASKS.find((item) => item.id === input.template);
  if (!template) throw new HubError("Unknown self-task", 400);
  const agent = await db.from("agents").select("id, name, is_active").eq("id", owned.id).eq("workspace_id", input.workspaceId).maybeSingle();
  if (agent.error) throw new HubError(agent.error.message, 500);
  const row = agent.data as { id: string; name: string; is_active: boolean } | null;
  if (!row) throw new HubError("Not found", 404);
  if (!row.is_active) throw new HubError("That assistant is inactive", 400);
  const pending = await openSystemTask(input.workspaceId, input.agentId, template.id);
  if (pending) return { task: pending, created: false };
  const inserted = await db
    .from("tasks")
    .insert({
      workspace_id: input.workspaceId,
      title: template.title,
      brief: briefForSelfTask(template.id, row.name),
      status: "queued",
      priority: 2,
      assignee_agent_id: input.agentId,
      is_human: false,
      system_kind: template.id,
      input_artifact_ids: [],
      output_artifact_ids: [],
    })
    .select("*")
    .single();
  if (inserted.error && /duplicate|unique/i.test(inserted.error.message)) {
    const again = await openSystemTask(input.workspaceId, input.agentId, template.id);
    if (again) return { task: again, created: false };
  }
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not create the task", 500);
  emitWorkReady({ workspaceId: input.workspaceId, agentId: input.agentId, reason: "self_task", taskId: (inserted.data as Task).id });
  return { task: inserted.data as Task, created: true };
}

export async function storeCapabilityReport(agent: Agent, taskId: string, raw: unknown) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const loaded = await db.from("tasks").select("*").eq("id", taskId).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (loaded.error) throw new HubError(loaded.error.message, 500);
  const task = loaded.data as Task | null;
  if (!task || task.system_kind !== "system_capability_sync") throw new HubError("That task is not a capability sync", 404);
  if (task.claimed_by !== agent.id || task.status !== "claimed") throw new HubError("Claim the sync task before reporting", 409);
  const report = parseCapabilityReport(raw);
  const saved = await db
    .from("agent_capability_snapshots")
    .insert({
      workspace_id: agent.workspace_id,
      agent_id: agent.id,
      task_id: task.id,
      schema_version: report.schema_version,
      payload: report,
    })
    .select("id, created_at, schema_version")
    .single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not store the catalogue", 500);
  const now = new Date().toISOString();
  await db
    .from("tasks")
    .update({ status: "done", completed_at: now, claimed_by: null, lease_expires_at: null, result_summary: `${report.connections.length} apps, ${report.skills.length} skills` })
    .eq("id", task.id)
    .eq("workspace_id", agent.workspace_id);
  await recordAgentCompletion({ workspaceId: agent.workspace_id, agentId: agent.id, taskId: task.id, detail: { source: "report_capabilities" } });
  return { ok: true, snapshot_id: (saved.data as { id: string }).id, status: "done" as const };
}
