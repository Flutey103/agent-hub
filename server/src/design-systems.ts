import {
  designShareBrief,
  mergeDesignTokens,
  parseDesignTokens,
  systemSlug,
  tokenDiff,
  type DesignTokens,
} from "../../shared/design-tokens.js";
import { recordAgentCompletion } from "./completion.js";
import { db, HubError } from "./db.js";
import { assertLoopFileInput, signLoopObject, storeLoopObject } from "./loop-files.js";
import { requireMembership } from "./tenant.js";
import type { Agent, Task } from "./types.js";

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

function readTokens(raw: unknown): DesignTokens {
  try {
    return parseDesignTokens(raw);
  } catch (error) {
    throw new HubError(error instanceof Error ? error.message : "Design system is not valid", 400);
  }
}

interface SystemRow {
  id: string;
  workspace_id: string;
  name: string;
  slug: string;
  is_default: boolean;
  updated_at: string;
}

interface VersionRow {
  id: string;
  design_system_id: string;
  version: number;
  schema_version: number;
  payload: DesignTokens;
  source: "manual" | "agent";
  agent_id: string | null;
  created_at: string;
}

interface AssetRow {
  id: string;
  design_system_id: string;
  name: string;
  kind: string;
  storage_path: string;
  content_type: string;
}

async function versionsFor(workspaceId: string): Promise<VersionRow[]> {
  const listed = await db.from("design_system_versions").select("id, design_system_id, version, schema_version, payload, source, agent_id, created_at").eq("workspace_id", workspaceId).order("version", { ascending: false });
  if (listed.error) throw new HubError(listed.error.message, 500);
  return (listed.data ?? []) as VersionRow[];
}

async function assetsFor(workspaceId: string): Promise<(AssetRow & { url: string })[]> {
  const listed = await db.from("design_assets").select("id, design_system_id, name, kind, storage_path, content_type").eq("workspace_id", workspaceId).order("created_at", { ascending: false });
  if (listed.error) throw new HubError(listed.error.message, 500);
  const rows = (listed.data ?? []) as AssetRow[];
  const signed = [];
  for (const row of rows) {
    signed.push({ ...row, url: await signLoopObject(row.storage_path) });
  }
  return signed;
}

export async function listDesignSystems(workspaceId: string) {
  const systems = await db.from("design_systems").select("id, workspace_id, name, slug, is_default, updated_at").eq("workspace_id", workspaceId).order("name");
  if (systems.error) throw new HubError(systems.error.message, 500);
  const versions = await versionsFor(workspaceId);
  const assets = await assetsFor(workspaceId);
  return ((systems.data ?? []) as SystemRow[]).map((system) => {
    const history = versions.filter((row) => row.design_system_id === system.id);
    const latest = history[0] ?? null;
    const previous = history[1] ?? null;
    const diff = latest ? tokenDiff(previous?.payload ?? null, latest.payload) : { added: [], removed: [] };
    return {
      ...system,
      latest: latest ? { id: latest.id, version: latest.version, schema_version: latest.schema_version, payload: latest.payload, source: latest.source, agent_id: latest.agent_id, created_at: latest.created_at } : null,
      previous: previous ? { version: previous.version, payload: previous.payload } : null,
      diff,
      assets: assets.filter((asset) => asset.design_system_id === system.id).map(({ storage_path: _path, ...asset }) => asset),
    };
  });
}

async function ensureSystem(workspaceId: string, name: string, id?: string | null): Promise<SystemRow> {
  if (id) {
    const found = await db.from("design_systems").select("id, workspace_id, name, slug, is_default, updated_at").eq("id", id).eq("workspace_id", workspaceId).maybeSingle();
    if (found.error) throw new HubError(found.error.message, 500);
    if (!found.data) throw new HubError("Design system not found", 404);
    return found.data as SystemRow;
  }
  const slug = systemSlug(name);
  const existing = await db.from("design_systems").select("id, workspace_id, name, slug, is_default, updated_at").eq("workspace_id", workspaceId).eq("slug", slug).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  if (existing.data) return existing.data as SystemRow;
  const any = await db.from("design_systems").select("id").eq("workspace_id", workspaceId).limit(1);
  const isDefault = (any.data ?? []).length === 0;
  const inserted = await db.from("design_systems").insert({ workspace_id: workspaceId, name: name.trim(), slug, is_default: isDefault }).select("id, workspace_id, name, slug, is_default, updated_at").single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not create the design system", 500);
  return inserted.data as SystemRow;
}

async function nextVersion(systemId: string, workspaceId: string): Promise<number> {
  const listed = await db.from("design_system_versions").select("version").eq("design_system_id", systemId).eq("workspace_id", workspaceId).order("version", { ascending: false }).limit(1);
  if (listed.error) throw new HubError(listed.error.message, 500);
  const current = ((listed.data ?? []) as { version: number }[])[0]?.version ?? 0;
  return current + 1;
}

async function writeVersion(input: { workspaceId: string; system: SystemRow; tokens: DesignTokens; source: "manual" | "agent"; agentId?: string | null; taskId?: string | null }) {
  const version = await nextVersion(input.system.id, input.workspaceId);
  const saved = await db.from("design_system_versions").insert({
    workspace_id: input.workspaceId,
    design_system_id: input.system.id,
    version,
    schema_version: input.tokens.schema_version,
    payload: input.tokens,
    source: input.source,
    agent_id: input.agentId ?? null,
    task_id: input.taskId ?? null,
  }).select("id, version").single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not store the design system", 500);
  await db.from("design_systems").update({ updated_at: new Date().toISOString(), name: input.system.name }).eq("id", input.system.id).eq("workspace_id", input.workspaceId);
  return saved.data as { id: string; version: number };
}

export async function saveDesignSystem(input: { userId: string; workspaceId: string; id?: string | null; name: string; payload: unknown; merge?: boolean }) {
  await requireMembership(input.userId, input.workspaceId);
  const name = input.name.trim();
  if (!name) throw new HubError("Name the design system", 400);
  const system = await ensureSystem(input.workspaceId, name, input.id);
  const incoming = readTokens(input.payload);
  const history = (await versionsFor(input.workspaceId)).filter((row) => row.design_system_id === system.id);
  const tokens = input.merge && history[0] ? mergeDesignTokens(history[0].payload, incoming, true) : incoming;
  const saved = await writeVersion({ workspaceId: input.workspaceId, system: { ...system, name }, tokens, source: "manual" });
  return { id: system.id, version: saved.version };
}

export async function issueDesignShare(input: { userId: string; workspaceId: string; agentId: string }) {
  await requireMembership(input.userId, input.workspaceId);
  const agent = await db.from("agents").select("id, name, is_active").eq("id", input.agentId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (agent.error) throw new HubError(agent.error.message, 500);
  const row = agent.data as { id: string; name: string; is_active: boolean } | null;
  if (!row) throw new HubError("Not found", 404);
  if (!row.is_active) throw new HubError("That assistant is inactive", 400);
  const pending = await db.from("tasks").select("*").eq("workspace_id", input.workspaceId).eq("assignee_agent_id", input.agentId).eq("system_kind", "design_system_share").in("status", ["queued", "claimed"]);
  if (pending.error) throw new HubError(pending.error.message, 500);
  const existing = ((pending.data ?? []) as Task[])[0];
  if (existing) return { task: existing, created: false };
  const inserted = await db.from("tasks").insert({
    workspace_id: input.workspaceId,
    title: "Share the design system",
    brief: designShareBrief(row.name),
    status: "queued",
    priority: 2,
    assignee_agent_id: input.agentId,
    is_human: false,
    system_kind: "design_system_share",
    input_artifact_ids: [],
    output_artifact_ids: [],
  }).select("*").single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not create the task", 500);
  return { task: inserted.data as Task, created: true };
}

export async function listDesignSystemsForAgent(agent: Agent) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const systems = await listDesignSystems(agent.workspace_id);
  return { systems: systems.map((system) => ({ id: system.id, name: system.name, slug: system.slug, is_default: system.is_default, version: system.latest?.version ?? 0 })) };
}

export async function getDesignSystemForAgent(agent: Agent, input: { id?: string; slug?: string }) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const systems = await listDesignSystems(agent.workspace_id);
  const system = input.id
    ? systems.find((item) => item.id === input.id)
    : input.slug
      ? systems.find((item) => item.slug === input.slug)
      : systems.find((item) => item.is_default) ?? systems[0];
  if (!system) throw new HubError("Design system not found", 404);
  return { id: system.id, name: system.name, slug: system.slug, is_default: system.is_default, version: system.latest?.version ?? 0, payload: system.latest?.payload ?? null, diff: system.diff };
}

export async function upsertDesignSystem(agent: Agent, input: { taskId?: string | null; id?: string | null; name?: string | null; payload: unknown; merge?: boolean }) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const workspaceId = agent.workspace_id;
  let task: Task | null = null;
  if (input.taskId) {
    const loaded = await db.from("tasks").select("*").eq("id", input.taskId).eq("workspace_id", workspaceId).maybeSingle();
    if (loaded.error) throw new HubError(loaded.error.message, 500);
    task = loaded.data as Task | null;
    if (!task || task.system_kind !== "design_system_share") throw new HubError("That task is not a design system share", 404);
    if (task.claimed_by !== agent.id || task.status !== "claimed") throw new HubError("Claim the share task before sending the design system", 409);
  }
  const name = (input.name ?? "").trim() || "Shared design system";
  const system = await ensureSystem(workspaceId, name, input.id);
  const history = (await versionsFor(workspaceId)).filter((row) => row.design_system_id === system.id);
  const incoming = readTokens(input.payload);
  const tokens = input.merge && history[0] ? mergeDesignTokens(history[0].payload, incoming, true) : incoming;
  const saved = await writeVersion({ workspaceId, system, tokens, source: "agent", agentId: agent.id, taskId: task?.id ?? null });
  if (task) {
    await db.from("tasks").update({ status: "done", completed_at: new Date().toISOString(), claimed_by: null, lease_expires_at: null, result_summary: `${system.name} v${saved.version}` }).eq("id", task.id).eq("workspace_id", workspaceId);
    await recordAgentCompletion({ workspaceId, agentId: agent.id, taskId: task.id, detail: { source: "upsert_design_system" } });
  }
  return { ok: true, design_system_id: system.id, version: saved.version, status: task ? "done" as const : "saved" as const };
}

export async function uploadDesignAsset(agent: Agent, input: { designSystemId: string; name: string; kind: string; filename: string; contentBase64: string; mediaType: string }) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  if (!IMAGE_TYPES.has(input.mediaType)) throw new HubError("Use a PNG, JPEG, or WebP", 400);
  if (!["logo", "icon", "image"].includes(input.kind)) throw new HubError("Kind must be logo, icon, or image", 400);
  const system = await db.from("design_systems").select("id").eq("id", input.designSystemId).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (system.error) throw new HubError(system.error.message, 500);
  if (!system.data) throw new HubError("Design system not found", 404);
  const file = assertLoopFileInput(input.filename, input.mediaType, input.contentBase64);
  const id = crypto.randomUUID();
  const path = `${agent.workspace_id}/design/${input.designSystemId}/${id}/${file.name}`;
  await storeLoopObject(path, file.bytes, input.mediaType);
  const saved = await db.from("design_assets").insert({
    id,
    workspace_id: agent.workspace_id,
    design_system_id: input.designSystemId,
    name: input.name.trim().slice(0, 80) || file.name,
    kind: input.kind,
    storage_path: path,
    content_type: input.mediaType,
    size_bytes: file.bytes.byteLength,
    created_by_agent: agent.id,
  }).select("id, name, kind, content_type").single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not store the asset", 500);
  return { ...(saved.data as { id: string; name: string; kind: string }), url: await signLoopObject(path) };
}
