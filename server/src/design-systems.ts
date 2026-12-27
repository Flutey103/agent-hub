import {
  LOGO_INLINE_BYTES,
  LOGO_URL_SECONDS,
  logoFormat,
  parseLogoUsage,
  prepareLogoBytes,
  taskNeedsLogos,
  type LogoCatalogueItem,
  type LogoUsage,
} from "../../shared/design-logos.js";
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
import { assertLoopFileInput, readLoopObject, removeLoopObject, signLoopObject, storeLoopObject } from "./loop-files.js";
import { approvalForTaskAssignment, loadOwnedAgent } from "./agent-ownership.js";
import { requireWorkspaceAdmin } from "./tenant.js";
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
  status?: string | null;
  build_task_id?: string | null;
}

interface AssetRow {
  id: string;
  design_system_id: string;
  name: string;
  kind: string;
  storage_path: string;
  content_type: string;
  size_bytes?: number | null;
  description?: string | null;
  use_instructions?: string | null;
  usage?: unknown;
  is_primary?: boolean | null;
  sort_order?: number | null;
  width?: number | null;
  height?: number | null;
}

const ASSET_COLUMNS = "id, design_system_id, name, kind, storage_path, content_type, size_bytes, description, use_instructions, usage, is_primary, sort_order, width, height";

export interface DesignLogo extends LogoCatalogueItem {
  url: string;
}

async function versionsFor(workspaceId: string): Promise<VersionRow[]> {
  const listed = await db.from("design_system_versions").select("id, design_system_id, version, schema_version, payload, source, agent_id, created_at, status, build_task_id").eq("workspace_id", workspaceId).order("version", { ascending: false });
  if (listed.error) throw new HubError(listed.error.message, 500);
  return (listed.data ?? []) as VersionRow[];
}

async function assetsFor(workspaceId: string): Promise<(AssetRow & { url: string })[]> {
  const listed = await db.from("design_assets").select(ASSET_COLUMNS).eq("workspace_id", workspaceId).order("sort_order", { ascending: true });
  if (listed.error) throw new HubError(listed.error.message, 500);
  const rows = (listed.data ?? []) as AssetRow[];
  const signed = [];
  for (const row of rows) {
    signed.push({ ...row, url: await signLoopObject(row.storage_path) });
  }
  return signed;
}

function presentLogos(rows: DesignLogo[]): DesignLogo[] {
  const ordered = [...rows].sort((left, right) => left.sort_order - right.sort_order || left.name.localeCompare(right.name));
  if (ordered.some((logo) => logo.is_primary)) return ordered;
  return ordered.map((logo, index) => (index === 0 ? { ...logo, is_primary: true } : logo));
}

function toLogo(row: AssetRow & { url: string }): DesignLogo {
  let usage: LogoUsage = {};
  try {
    usage = parseLogoUsage(row.usage ?? {});
  } catch {
    usage = {};
  }
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? "",
    use_instructions: row.use_instructions ?? "",
    usage,
    format: logoFormat(row.content_type),
    content_type: row.content_type,
    width: row.width ?? null,
    height: row.height ?? null,
    size_bytes: row.size_bytes ?? 0,
    is_primary: Boolean(row.is_primary),
    sort_order: row.sort_order ?? 0,
    url: row.url,
  };
}

export async function listDesignSystems(workspaceId: string) {
  const systems = await db.from("design_systems").select("id, workspace_id, name, slug, is_default, updated_at").eq("workspace_id", workspaceId).order("name");
  if (systems.error) throw new HubError(systems.error.message, 500);
  const versions = await versionsFor(workspaceId);
  const assets = await assetsFor(workspaceId);
  const taskIds = versions.map((row) => row.build_task_id).filter((id): id is string => Boolean(id));
  const taskRows = taskIds.length ? await db.from("tasks").select("id, status").in("id", taskIds) : { data: [], error: null };
  if (taskRows.error) throw new HubError(taskRows.error.message, 500);
  const taskStatus = new Map(((taskRows.data ?? []) as { id: string; status: string }[]).map((row) => [row.id, row.status]));
  return ((systems.data ?? []) as SystemRow[]).map((system) => {
    const history = versions.filter((row) => row.design_system_id === system.id && (!row.status || row.status === "published"));
    const latest = history[0] ?? null;
    const previous = history[1] ?? null;
    const diff = latest ? tokenDiff(previous?.payload ?? null, latest.payload) : { added: [], removed: [] };
    const open = versions.filter((row) => row.design_system_id === system.id && row.status && row.status !== "published" && row.status !== "discarded");
    const building = open.some((row) => row.build_task_id && ["queued", "claimed"].includes(taskStatus.get(row.build_task_id) ?? ""));
    const reviewStatus = building ? "building" : open.some((row) => row.status === "in_review") ? "awaiting" : open.some((row) => row.status === "draft") ? "draft" : null;
    const openVersion = open[0] ?? null;
    return {
      ...system,
      latest: latest ? { id: latest.id, version: latest.version, schema_version: latest.schema_version, payload: latest.payload, source: latest.source, agent_id: latest.agent_id, created_at: latest.created_at } : null,
      previous: previous ? { version: previous.version, payload: previous.payload } : null,
      diff,
      review_status: reviewStatus,
      open_version: openVersion ? { id: openVersion.id, status: openVersion.status ?? "draft", build_task_id: openVersion.build_task_id ?? null } : null,
      logos: presentLogos(assets.filter((asset) => asset.design_system_id === system.id && asset.kind === "logo").map(toLogo)),
      assets: assets.filter((asset) => asset.design_system_id === system.id && asset.kind !== "logo").map(({ storage_path: _path, ...asset }) => asset),
    };
  });
}

export async function setDefaultDesignSystem(input: { userId: string; workspaceId: string; id: string }) {
  await requireWorkspaceAdmin(input.userId, input.workspaceId);
  const found = await db.from("design_systems").select("id").eq("id", input.id).eq("workspace_id", input.workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  if (!found.data) throw new HubError("Design system not found", 404);
  const cleared = await db.from("design_systems").update({ is_default: false }).eq("workspace_id", input.workspaceId).eq("is_default", true);
  if (cleared.error) throw new HubError(cleared.error.message, 500);
  const saved = await db.from("design_systems").update({ is_default: true, updated_at: new Date().toISOString() }).eq("id", input.id).eq("workspace_id", input.workspaceId);
  if (saved.error) throw new HubError(saved.error.message, 500);
  return { ok: true };
}

export async function deleteDesignSystem(input: { userId: string; workspaceId: string; id: string }) {
  await requireWorkspaceAdmin(input.userId, input.workspaceId);
  const existing = await db.from("design_systems").select("id").eq("id", input.id).eq("workspace_id", input.workspaceId).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  if (!existing.data) throw new HubError("Design system not found", 404);
  const assets = await db.from("design_assets").select("storage_path").eq("design_system_id", input.id).eq("workspace_id", input.workspaceId);
  if (assets.error) throw new HubError(assets.error.message, 500);
  const removed = await db.from("design_systems").delete().eq("id", input.id).eq("workspace_id", input.workspaceId);
  if (removed.error) throw new HubError(removed.error.message, 500);
  for (const asset of (assets.data ?? []) as { storage_path?: string }[]) {
    if (asset.storage_path) await removeLoopObject(asset.storage_path);
  }
  return { ok: true };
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
    status: "published",
  }).select("id, version").single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not store the design system", 500);
  await db.from("design_systems").update({ updated_at: new Date().toISOString(), name: input.system.name }).eq("id", input.system.id).eq("workspace_id", input.workspaceId);
  return saved.data as { id: string; version: number };
}

export async function saveDesignSystem(input: { userId: string; workspaceId: string; id?: string | null; name: string; payload: unknown; merge?: boolean }) {
  await requireWorkspaceAdmin(input.userId, input.workspaceId);
  const name = input.name.trim();
  if (!name) throw new HubError("Name the design system", 400);
  const system = await ensureSystem(input.workspaceId, name, input.id);
  const incoming = readTokens(input.payload);
  const history = (await versionsFor(input.workspaceId)).filter((row) => row.design_system_id === system.id && (!row.status || row.status === "published"));
  const tokens = input.merge && history[0] ? mergeDesignTokens(history[0].payload, incoming, true) : incoming;
  const saved = await writeVersion({ workspaceId: input.workspaceId, system: { ...system, name }, tokens, source: "manual" });
  return { id: system.id, version: saved.version };
}

export async function issueDesignShare(input: { userId: string; workspaceId: string; agentId: string }) {
  await requireWorkspaceAdmin(input.userId, input.workspaceId);
  const row = await loadOwnedAgent(input.workspaceId, input.agentId);
  if (!row.is_active) throw new HubError("That assistant is inactive", 400);
  const pending = await db.from("tasks").select("*").eq("workspace_id", input.workspaceId).eq("system_kind", "design_system_share").in("status", ["queued", "claimed"]);
  if (pending.error) throw new HubError(pending.error.message, 500);
  const existing = ((pending.data ?? []) as Task[]).find((task) => task.assignee_agent_id === input.agentId || task.pending_agent_id === input.agentId);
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
  const task = inserted.data as Task;
  const gate = await approvalForTaskAssignment({
    userId: input.userId,
    workspaceId: input.workspaceId,
    taskId: task.id,
    agent: row,
    title: task.title,
    instructions: task.brief,
  });
  if (!gate.needed) return { task, created: true };
  const parked = await db.from("tasks").update({
    assignee_agent_id: null,
    pending_agent_id: row.id,
    use_approval_status: "pending",
    use_approval_id: gate.approval?.id ?? null,
    updated_at: new Date().toISOString(),
  }).eq("id", task.id).eq("workspace_id", input.workspaceId).select("*").single();
  if (parked.error || !parked.data) throw new HubError(parked.error?.message ?? "Could not ask the owner", 500);
  return { task: parked.data as Task, created: true };
}

export async function listDesignSystemsForAgent(agent: Agent) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const systems = await listDesignSystems(agent.workspace_id);
  return {
    systems: systems.map((system) => ({
      id: system.id,
      name: system.name,
      slug: system.slug,
      is_default: system.is_default,
      version: system.latest?.version ?? 0,
      logos: system.logos.map(logoForAgent),
    })),
  };
}

function logoForAgent(logo: DesignLogo) {
  return {
    id: logo.id,
    name: logo.name,
    description: logo.description,
    use_instructions: logo.use_instructions,
    usage: logo.usage,
    format: logo.format,
    content_type: logo.content_type,
    width: logo.width,
    height: logo.height,
    size_bytes: logo.size_bytes,
    is_primary: logo.is_primary,
    url: logo.url,
    fetch: "Call get_design_logo with this id when the URL expires.",
  };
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
  return {
    id: system.id,
    name: system.name,
    slug: system.slug,
    is_default: system.is_default,
    version: system.latest?.version ?? 0,
    payload: system.latest?.payload ?? null,
    diff: system.diff,
    logos: system.logos.map(logoForAgent),
  };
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
  const history = (await versionsFor(workspaceId)).filter((row) => row.design_system_id === system.id && (!row.status || row.status === "published"));
  const incoming = readTokens(input.payload);
  const tokens = input.merge && history[0] ? mergeDesignTokens(history[0].payload, incoming, true) : incoming;
  const saved = await writeVersion({ workspaceId, system, tokens, source: "agent", agentId: agent.id, taskId: task?.id ?? null });
  if (task) {
    await db.from("tasks").update({ status: "done", completed_at: new Date().toISOString(), claimed_by: null, lease_expires_at: null, result_summary: `${system.name} v${saved.version}` }).eq("id", task.id).eq("workspace_id", workspaceId);
    await recordAgentCompletion({ workspaceId, agentId: agent.id, taskId: task.id, detail: { source: "upsert_design_system" } });
  }
  return { ok: true, design_system_id: system.id, version: saved.version, status: task ? "done" as const : "saved" as const };
}

export async function uploadDesignAsset(agent: Agent, input: { designSystemId: string; name: string; kind: string; filename: string; contentBase64: string; mediaType: string; description?: string | null; useInstructions?: string | null; usage?: unknown; isPrimary?: boolean }) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  if (input.kind === "logo") {
    return saveDesignLogo({
      workspaceId: agent.workspace_id,
      designSystemId: input.designSystemId,
      agentId: agent.id,
      name: input.name,
      description: input.description,
      useInstructions: input.useInstructions,
      usage: input.usage,
      filename: input.filename,
      contentBase64: input.contentBase64,
      mediaType: input.mediaType,
      isPrimary: input.isPrimary,
    });
  }
  if (!IMAGE_TYPES.has(input.mediaType)) throw new HubError("Use a PNG, JPEG, or WebP", 400);
  if (!["icon", "image"].includes(input.kind)) throw new HubError("Kind must be logo, icon, or image", 400);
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

function logoError(error: unknown): never {
  if (error instanceof HubError) throw error;
  const status = typeof (error as { status?: number }).status === "number" ? (error as { status: number }).status : 400;
  throw new HubError(error instanceof Error ? error.message : "Could not store the logo", status);
}

function logoText(value: unknown, max: number, label: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length > max) throw new HubError(`${label} must be ${max} characters or fewer.`, 400);
  return text;
}

async function requireSystem(workspaceId: string, designSystemId: string) {
  const system = await db.from("design_systems").select("id, name, slug, is_default").eq("id", designSystemId).eq("workspace_id", workspaceId).maybeSingle();
  if (system.error) throw new HubError(system.error.message, 500);
  if (!system.data) throw new HubError("Design system not found", 404);
  return system.data as { id: string; name: string; slug: string; is_default: boolean };
}

async function clearPrimary(workspaceId: string, designSystemId: string) {
  const cleared = await db.from("design_assets").update({ is_primary: false }).eq("workspace_id", workspaceId).eq("design_system_id", designSystemId).eq("kind", "logo");
  if (cleared.error) throw new HubError(cleared.error.message, 500);
}

async function logoRows(workspaceId: string, designSystemId: string): Promise<AssetRow[]> {
  const listed = await db.from("design_assets").select(ASSET_COLUMNS).eq("workspace_id", workspaceId).eq("design_system_id", designSystemId).eq("kind", "logo").order("sort_order", { ascending: true });
  if (listed.error) throw new HubError(listed.error.message, 500);
  return (listed.data ?? []) as AssetRow[];
}

async function loadLogo(workspaceId: string, logoId: string): Promise<AssetRow> {
  const found = await db.from("design_assets").select(ASSET_COLUMNS).eq("id", logoId).eq("workspace_id", workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const row = found.data as AssetRow | null;
  if (!row || row.kind !== "logo") throw new HubError("Logo not found", 404);
  return row;
}

export async function saveDesignLogo(input: {
  userId?: string | null;
  agentId?: string | null;
  workspaceId: string;
  designSystemId: string;
  name: string;
  description?: string | null;
  useInstructions?: string | null;
  usage?: unknown;
  filename: string;
  contentBase64: string;
  mediaType: string;
  isPrimary?: boolean;
}) {
  if (input.userId) await requireWorkspaceAdmin(input.userId, input.workspaceId);
  await requireSystem(input.workspaceId, input.designSystemId);
  const name = logoText(input.name, 80, "The name");
  if (!name) throw new HubError("Name the logo.", 400);
  const description = logoText(input.description, 280, "The description");
  const useInstructions = logoText(input.useInstructions, 2000, "Use instructions");
  let usage: LogoUsage;
  try {
    usage = parseLogoUsage(input.usage ?? {});
  } catch (error) {
    logoError(error);
  }
  let file: ReturnType<typeof prepareLogoBytes>;
  try {
    file = prepareLogoBytes(input.filename, input.mediaType, input.contentBase64);
  } catch (error) {
    logoError(error);
  }
  const existing = await logoRows(input.workspaceId, input.designSystemId);
  const makePrimary = input.isPrimary === true || !existing.some((row) => row.is_primary);
  if (makePrimary) await clearPrimary(input.workspaceId, input.designSystemId);
  const id = crypto.randomUUID();
  const path = `${input.workspaceId}/design/${input.designSystemId}/${id}/${file.name}`;
  await storeLoopObject(path, file.bytes, file.contentType);
  const sortOrder = existing.reduce((max, row) => Math.max(max, row.sort_order ?? 0), -1) + 1;
  const saved = await db.from("design_assets").insert({
    id,
    workspace_id: input.workspaceId,
    design_system_id: input.designSystemId,
    name,
    kind: "logo",
    description,
    use_instructions: useInstructions,
    usage,
    is_primary: makePrimary,
    sort_order: sortOrder,
    width: file.width,
    height: file.height,
    storage_path: path,
    content_type: file.contentType,
    size_bytes: file.bytes.byteLength,
    created_by_agent: input.agentId ?? null,
  }).select("id, name, kind").single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not store the logo", 500);
  return {
    ...(saved.data as { id: string; name: string; kind: string }),
    description,
    use_instructions: useInstructions,
    usage,
    format: logoFormat(file.contentType),
    content_type: file.contentType,
    width: file.width,
    height: file.height,
    is_primary: makePrimary,
    url: await signLoopObject(path),
  };
}

export async function updateDesignLogo(input: {
  userId?: string | null;
  workspaceId: string;
  logoId: string;
  name?: string | null;
  description?: string | null;
  useInstructions?: string | null;
  usage?: unknown;
  isPrimary?: boolean;
  filename?: string | null;
  contentBase64?: string | null;
  mediaType?: string | null;
}) {
  if (input.userId) await requireWorkspaceAdmin(input.userId, input.workspaceId);
  const current = await loadLogo(input.workspaceId, input.logoId);
  const patch: Record<string, unknown> = {};
  if (input.name != null) {
    const name = logoText(input.name, 80, "The name");
    if (!name) throw new HubError("Name the logo.", 400);
    patch.name = name;
  }
  if (input.description != null) patch.description = logoText(input.description, 280, "The description");
  if (input.useInstructions != null) patch.use_instructions = logoText(input.useInstructions, 2000, "Use instructions");
  if (input.usage != null) {
    try {
      patch.usage = parseLogoUsage(input.usage);
    } catch (error) {
      logoError(error);
    }
  }
  if (input.filename && input.contentBase64 && input.mediaType) {
    let file: ReturnType<typeof prepareLogoBytes>;
    try {
      file = prepareLogoBytes(input.filename, input.mediaType, input.contentBase64);
    } catch (error) {
      logoError(error);
    }
    const path = `${input.workspaceId}/design/${current.design_system_id}/${crypto.randomUUID()}/${file.name}`;
    await storeLoopObject(path, file.bytes, file.contentType);
    patch.storage_path = path;
    patch.content_type = file.contentType;
    patch.size_bytes = file.bytes.byteLength;
    patch.width = file.width;
    patch.height = file.height;
    await removeLoopObject(current.storage_path);
  }
  if (input.isPrimary === true) {
    await clearPrimary(input.workspaceId, current.design_system_id);
    patch.is_primary = true;
  }
  if (Object.keys(patch).length) {
    const saved = await db.from("design_assets").update(patch).eq("id", current.id).eq("workspace_id", input.workspaceId);
    if (saved.error) throw new HubError(saved.error.message, 500);
  }
  const fresh = await loadLogo(input.workspaceId, current.id);
  return { ...toLogo({ ...fresh, url: await signLoopObject(fresh.storage_path) }) };
}

export async function reorderDesignLogos(input: { userId: string; workspaceId: string; designSystemId: string; ids: string[] }) {
  await requireWorkspaceAdmin(input.userId, input.workspaceId);
  await requireSystem(input.workspaceId, input.designSystemId);
  const rows = await logoRows(input.workspaceId, input.designSystemId);
  const known = new Set(rows.map((row) => row.id));
  if (input.ids.length !== rows.length || new Set(input.ids).size !== input.ids.length || input.ids.some((id) => !known.has(id))) {
    throw new HubError("Include every logo when reordering.", 400);
  }
  for (let index = 0; index < input.ids.length; index += 1) {
    const saved = await db.from("design_assets").update({ sort_order: index }).eq("id", input.ids[index]).eq("workspace_id", input.workspaceId);
    if (saved.error) throw new HubError(saved.error.message, 500);
  }
  return { ok: true };
}

export async function deleteDesignLogo(input: { userId: string; workspaceId: string; logoId: string }) {
  await requireWorkspaceAdmin(input.userId, input.workspaceId);
  const current = await loadLogo(input.workspaceId, input.logoId);
  const removed = await db.from("design_assets").delete().eq("id", current.id).eq("workspace_id", input.workspaceId);
  if (removed.error) throw new HubError(removed.error.message, 500);
  await removeLoopObject(current.storage_path);
  if (current.is_primary) {
    const rest = (await logoRows(input.workspaceId, current.design_system_id)).sort((left, right) => (left.sort_order ?? 0) - (right.sort_order ?? 0));
    if (rest[0]) await db.from("design_assets").update({ is_primary: true }).eq("id", rest[0].id).eq("workspace_id", input.workspaceId);
  }
  return { ok: true };
}

export async function listDesignLogos(agent: Agent, designSystemId?: string | null) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const systems = await listDesignSystems(agent.workspace_id);
  const system = designSystemId
    ? systems.find((item) => item.id === designSystemId)
    : systems.find((item) => item.is_default) ?? systems[0];
  if (!system) throw new HubError(designSystemId ? "Design system not found" : "This workspace has no design system yet", designSystemId ? 404 : 404);
  return { design_system_id: system.id, name: system.name, logos: system.logos.map(logoForAgent) };
}

export async function getDesignLogo(agent: Agent, logoId: string) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const row = await loadLogo(agent.workspace_id, logoId);
  const bytes = await readLoopObject(row.storage_path);
  const inline = bytes && bytes.byteLength <= LOGO_INLINE_BYTES ? Buffer.from(bytes).toString("base64") : null;
  return {
    ...toLogo({ ...row, url: await signLoopObject(row.storage_path) }),
    content_base64: inline,
    expires_in_seconds: LOGO_URL_SECONDS,
    fetch: inline ? "content_base64 is the file. The URL expires; call get_design_logo again for a fresh link." : "This logo is larger than 256 KB. Download it from the URL, and call get_design_logo again when the link expires.",
  };
}

export async function logosForClaim(workspaceId: string, hint: { title?: string | null; brief?: string | null; systemKind?: string | null }, designSystemId?: string | null) {
  const systems = await db.from("design_systems").select("id, name, slug, is_default").eq("workspace_id", workspaceId).order("name");
  if (systems.error) throw new HubError(systems.error.message, 500);
  const rows = (systems.data ?? []) as { id: string; name: string; slug: string; is_default: boolean }[];
  const attached = designSystemId ? rows.find((item) => item.id === designSystemId) ?? null : null;
  const system = attached ?? rows.find((item) => item.is_default) ?? rows[0] ?? null;
  if (!system) {
    return { system: null, logos: [] as ReturnType<typeof logoForAgent>[], primary_url: null as string | null, note: "This workspace has no design system yet." };
  }
  const listed = await db.from("design_assets").select(ASSET_COLUMNS).eq("workspace_id", workspaceId).eq("design_system_id", system.id).eq("kind", "logo").order("sort_order", { ascending: true });
  if (listed.error) throw new HubError(listed.error.message, 500);
  const signed = [];
  for (const row of ((listed.data ?? []) as AssetRow[]).slice(0, 12)) {
    signed.push({ ...row, url: await signLoopObject(row.storage_path) });
  }
  const logos = presentLogos(signed.map(toLogo)).map(logoForAgent);
  const primary = logos.find((logo) => logo.is_primary) ?? logos[0] ?? null;
  const related = taskNeedsLogos(hint);
  return {
    system: { id: system.id, name: system.name, slug: system.slug },
    logos,
    primary_url: related ? primary?.url ?? null : null,
    note: logos.length
      ? `${attached ? `This loop uses ${system.name}.` : "These are the default design system's logos."} Follow each variant's use instructions, and use the primary logo unless the task names another. Signed URLs expire after 15 minutes. Call get_design_logo for a fresh file.`
      : `${attached ? `This loop uses ${system.name}.` : "The default design system has no logos yet."} A person can upload them, or you can call upload_design_logo.`,
  };
}
