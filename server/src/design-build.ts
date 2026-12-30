import { sanitizeSvg } from "../../shared/design-logos.js";
import {
  DESIGN_BUILD_LIMITS,
  assertBuildReady,
  cleanRepoPath,
  designBuildBrief,
  designError,
  parseDesignTokenInput,
  parseGithubRepo,
  rejectActiveHtml,
  type ParsedToken,
} from "../../shared/design-build.js";
import { parseDesignTokens, type DesignTokens } from "../../shared/design-tokens.js";
import { approvalForTaskAssignment, loadOwnedAgent } from "./agent-ownership.js";
import { db, HubError } from "./db.js";
import { signBucketObject, storeBucketObject } from "./loop-files.js";
import { requireWorkspaceAdmin } from "./tenant.js";
import { emitWorkReady } from "./work-ready.js";
import type { Agent, Task } from "./types.js";

export const DESIGN_FILE_BUCKET = "design-files";

interface VersionRow {
  id: string;
  workspace_id: string;
  design_system_id: string;
  version: number;
  status: string;
  schema_version: number;
  build_task_id: string | null;
}

interface ItemRow {
  id: string;
  version_id: string;
  kind: string;
  name: string;
  item_group: string;
  data: Record<string, unknown>;
  sort: number;
}

function fail(error: unknown): never {
  if (error instanceof HubError) throw error;
  const status = typeof (error as { status?: number }).status === "number" ? (error as { status: number }).status : 400;
  throw new HubError(error instanceof Error ? error.message : "Design build failed", status);
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes.slice());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function decodeBase64(value: string, max: number, label: string): Uint8Array {
  if (value.length > Math.ceil((max * 4) / 3) + 8) throw new HubError(`${label} is too large.`, 400);
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(Buffer.from(value, "base64"));
  } catch {
    throw new HubError("File contents must be base64.", 400);
  }
  if (bytes.byteLength < 1 || bytes.byteLength > max) throw new HubError(`${label} is too large.`, 400);
  return bytes;
}

async function heldDraft(agent: Agent, taskId: string): Promise<{ task: Task; version: VersionRow }> {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const loaded = await db.from("tasks").select("*").eq("id", taskId).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (loaded.error) throw new HubError(loaded.error.message, 500);
  const task = loaded.data as Task | null;
  if (!task || task.system_kind !== "design_system_build") throw new HubError("That task is not a design system build.", 404);
  if (task.claimed_by !== agent.id || task.status !== "claimed") throw new HubError("Claim the build task before writing the draft.", 409);
  const version = await db.from("design_system_versions").select("*").eq("build_task_id", task.id).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (version.error) throw new HubError(version.error.message, 500);
  const row = version.data as VersionRow | null;
  if (!row || (row.status !== "draft" && row.status !== "in_review")) throw new HubError("This build has no open draft.", 409);
  if (row.status === "in_review") throw new HubError("This draft is already in review.", 409);
  return { task, version: row };
}

async function itemsFor(versionId: string, workspaceId: string): Promise<ItemRow[]> {
  const listed = await db.from("design_system_items").select("*").eq("version_id", versionId).eq("workspace_id", workspaceId).order("sort");
  if (listed.error) throw new HubError(listed.error.message, 500);
  return (listed.data ?? []) as ItemRow[];
}

async function filesFor(versionId: string, workspaceId: string) {
  const listed = await db.from("design_files").select("*").eq("version_id", versionId).eq("workspace_id", workspaceId);
  if (listed.error) throw new HubError(listed.error.message, 500);
  return (listed.data ?? []) as { id: string; size: number; sha256: string; path: string; mime: string; kind: string; name: string }[];
}

async function assertRoom(version: VersionRow, kind: string, adding = 1) {
  const items = await itemsFor(version.id, version.workspace_id);
  const files = await filesFor(version.id, version.workspace_id);
  if (kind === "tokens" && items.filter((item) => item.kind === "tokens").length + adding > DESIGN_BUILD_LIMITS.tokens) {
    throw new HubError(`A version can hold ${DESIGN_BUILD_LIMITS.tokens} tokens.`, 400);
  }
  if (kind === "component" && items.filter((item) => item.kind === "component").length + adding > DESIGN_BUILD_LIMITS.components) {
    throw new HubError(`A version can hold ${DESIGN_BUILD_LIMITS.components} components.`, 400);
  }
  if (kind === "screen" && items.filter((item) => item.kind === "screen").length + adding > DESIGN_BUILD_LIMITS.screens) {
    throw new HubError(`A version can hold ${DESIGN_BUILD_LIMITS.screens} screens.`, 400);
  }
  if (files.length + (kind === "file" ? adding : 0) > DESIGN_BUILD_LIMITS.files) {
    throw new HubError(`A version can hold ${DESIGN_BUILD_LIMITS.files} files.`, 400);
  }
  return { items, files };
}

async function upsertItem(version: VersionRow, kind: string, name: string, group: string, data: Record<string, unknown>) {
  const existing = await db.from("design_system_items").select("id, sort").eq("version_id", version.id).eq("workspace_id", version.workspace_id).eq("kind", kind).eq("name", name).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  if (existing.data) {
    const saved = await db.from("design_system_items").update({ item_group: group, data, name }).eq("id", (existing.data as { id: string }).id).eq("workspace_id", version.workspace_id).select("id").single();
    if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not update the item", 500);
    return saved.data as { id: string };
  }
  await assertRoom(version, kind);
  const count = await db.from("design_system_items").select("id").eq("version_id", version.id).eq("workspace_id", version.workspace_id);
  const sort = ((count.data ?? []) as { id: string }[]).length;
  const saved = await db.from("design_system_items").insert({
    workspace_id: version.workspace_id,
    version_id: version.id,
    kind,
    name: name.slice(0, 120),
    item_group: group.slice(0, 80),
    data,
    sort,
  }).select("id").single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not store the item", 500);
  return saved.data as { id: string };
}

export async function createDesignBuild(input: {
  userId: string;
  workspaceId: string;
  agentId: string;
  repoUrl: string;
  branch?: string | null;
  folder?: string | null;
  coverage: string[];
  systemId?: string | null;
  name?: string | null;
}) {
  try {
  await requireWorkspaceAdmin(input.userId, input.workspaceId);
  const repo = parseGithubRepo(input.repoUrl);
  const branch = cleanRepoPath(input.branch, "Branch");
  const folder = cleanRepoPath(input.folder, "Folder");
  const coverage = [...new Set(input.coverage.map((item) => item.trim()).filter((item) => ["tokens", "components", "screens", "guides"].includes(item)))];
  if (!coverage.length) throw new HubError("Choose at least one kind of coverage.", 400);
  const assistant = await loadOwnedAgent(input.workspaceId, input.agentId);
  if (!assistant.is_active) throw new HubError("That assistant is inactive", 400);

  let systemId = input.systemId ?? null;
  let target = "";
  if (systemId) {
    const found = await db.from("design_systems").select("id, name").eq("id", systemId).eq("workspace_id", input.workspaceId).maybeSingle();
    if (found.error) throw new HubError(found.error.message, 500);
    if (!found.data) throw new HubError("Design system not found", 404);
    target = `A new draft of ${(found.data as { name: string }).name}`;
  } else {
    const name = (input.name ?? "").trim();
    if (name.length < 1 || name.length > 80) throw new HubError("Name the design system", 400);
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "design";
    const inserted = await db.from("design_systems").insert({ workspace_id: input.workspaceId, name, slug: `${slug}-${crypto.randomUUID().slice(0, 8)}`, is_default: false }).select("id, name").single();
    if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not create the design system", 500);
    systemId = (inserted.data as { id: string }).id;
    target = `A new design system named ${(inserted.data as { name: string }).name}`;
  }

  const task = await db.from("tasks").insert({
    workspace_id: input.workspaceId,
    title: "Build a design system from the repo",
    brief: designBuildBrief({ agentName: assistant.name, repoUrl: repo.url, branch, folder, coverage, target }),
    status: "queued",
    priority: 2,
    assignee_agent_id: assistant.id,
    is_human: false,
    system_kind: "design_system_build",
    requires_review: true,
    input_artifact_ids: [],
    output_artifact_ids: [],
  }).select("*").single();
  if (task.error || !task.data) throw new HubError(task.error?.message ?? "Could not create the task", 500);
  let savedTask = task.data as Task;
  const gate = await approvalForTaskAssignment({
    userId: input.userId,
    workspaceId: input.workspaceId,
    taskId: savedTask.id,
    agent: assistant,
    title: savedTask.title,
    instructions: savedTask.brief,
  });
  if (gate.needed) {
    const parked = await db.from("tasks").update({
      assignee_agent_id: null,
      pending_agent_id: assistant.id,
      use_approval_status: "pending",
      use_approval_id: gate.approval?.id ?? null,
      updated_at: new Date().toISOString(),
    }).eq("id", savedTask.id).eq("workspace_id", input.workspaceId).select("*").single();
    if (parked.error || !parked.data) throw new HubError(parked.error?.message ?? "Could not ask the owner", 500);
    savedTask = parked.data as Task;
  } else {
    emitWorkReady({ workspaceId: input.workspaceId, agentId: assistant.id, reason: "assigned", taskId: savedTask.id });
  }
  const versionNumber = await nextVersion(systemId, input.workspaceId);
  const version = await db.from("design_system_versions").insert({
    workspace_id: input.workspaceId,
    design_system_id: systemId,
    version: versionNumber,
    schema_version: 2,
    payload: { schema_version: 1, colors: { brand: [], neutral: [], semantic: [] }, typography: { families: [], scale: [] }, spacing: [], radius: [], shadows: [], breakpoints: [], motion: [], components: [] },
    source: "agent",
    agent_id: assistant.id,
    task_id: savedTask.id,
    status: "draft",
    source_repo: repo.url,
    source_branch: branch,
    source_commit: null,
    build_task_id: savedTask.id,
  }).select("id, version").single();
  if (version.error || !version.data) throw new HubError(version.error?.message ?? "Could not open the draft", 500);
  await copyPublishedItems(input.workspaceId, systemId, (version.data as { id: string }).id);
  return { task: savedTask, design_system_id: systemId, version_id: (version.data as { id: string }).id, version: (version.data as { version: number }).version };
  } catch (error) {
    fail(error);
  }
}

async function nextVersion(systemId: string, workspaceId: string): Promise<number> {
  const listed = await db.from("design_system_versions").select("version").eq("design_system_id", systemId).eq("workspace_id", workspaceId).order("version", { ascending: false }).limit(1);
  if (listed.error) throw new HubError(listed.error.message, 500);
  return (((listed.data ?? []) as { version: number }[])[0]?.version ?? 0) + 1;
}

async function copyPublishedItems(workspaceId: string, systemId: string, draftId: string) {
  const published = await db.from("design_system_versions").select("id, payload").eq("workspace_id", workspaceId).eq("design_system_id", systemId).eq("status", "published").order("version", { ascending: false }).limit(1);
  if (published.error) throw new HubError(published.error.message, 500);
  const source = ((published.data ?? []) as { id: string; payload?: unknown }[])[0];
  if (!source || source.id === draftId) return;
  const sourceId = source.id;
  const items = await itemsFor(sourceId, workspaceId);
  if (items.length) {
    const copied = await db.from("design_system_items").insert(items.map((item) => ({
      workspace_id: workspaceId,
      version_id: draftId,
      kind: item.kind,
      name: item.name,
      item_group: item.item_group,
      data: item.data,
      sort: item.sort,
    }))).select("id");
    if (copied.error) throw new HubError(copied.error.message, 500);
  }
  const files = await filesFor(sourceId, workspaceId);
  if (files.length) {
    const copied = await db.from("design_files").insert(files.map((file) => ({
      workspace_id: workspaceId,
      version_id: draftId,
      kind: file.kind,
      name: file.name,
      path: file.path,
      mime: file.mime,
      size: file.size,
      sha256: file.sha256,
    }))).select("id");
    if (copied.error) throw new HubError(copied.error.message, 500);
  }
  if (!items.length && source.payload) await seedPayloadItems(workspaceId, draftId, source.payload);
}

async function seedPayloadItems(workspaceId: string, draftId: string, payload: unknown) {
  let tokens: DesignTokens;
  try {
    tokens = parseDesignTokens(payload);
  } catch {
    return;
  }
  const rows: { name: string; value: string; group: string }[] = [];
  for (const color of [...tokens.colors.brand, ...tokens.colors.neutral, ...tokens.colors.semantic]) {
    rows.push({ name: `--color-${color.name}`, value: color.light, group: "colour" });
  }
  for (const font of tokens.typography.families) rows.push({ name: `--font-${font.name}`, value: font.family, group: "font" });
  for (const token of tokens.spacing) rows.push({ name: `--space-${token.name}`, value: token.value, group: "spacing" });
  for (const token of tokens.radius) rows.push({ name: `--radius-${token.name}`, value: token.value, group: "radius" });
  for (const token of tokens.shadows) rows.push({ name: `--shadow-${token.name}`, value: token.value, group: "shadow" });
  for (const token of tokens.motion) rows.push({ name: `--motion-${token.name}`, value: token.value, group: "motion" });
  if (!rows.length) return;
  const saved = await db.from("design_system_items").insert(rows.map((row, index) => ({
    workspace_id: workspaceId,
    version_id: draftId,
    kind: "tokens",
    name: row.name,
    item_group: row.group,
    data: { name: row.name, value: row.value, group: row.group },
    sort: index,
  }))).select("id");
  if (saved.error) throw new HubError(saved.error.message, 500);
}

export async function putDesignTokens(agent: Agent, input: { taskId: string; css?: string; tokens?: unknown }) {
  try {
    const { version } = await heldDraft(agent, input.taskId);
    const parsed = parseDesignTokenInput(input.css ?? input.tokens);
    const current = await itemsFor(version.id, version.workspace_id);
    const others = current.filter((item) => item.kind !== "tokens");
    if (parsed.length > DESIGN_BUILD_LIMITS.tokens) throw new HubError(`A version can hold ${DESIGN_BUILD_LIMITS.tokens} tokens.`, 400);
    await db.from("design_system_items").delete().eq("version_id", version.id).eq("workspace_id", version.workspace_id).eq("kind", "tokens");
    const rows = parsed.map((token, index) => ({
      workspace_id: version.workspace_id,
      version_id: version.id,
      kind: "tokens",
      name: token.name,
      item_group: token.group,
      data: { name: token.name, value: token.value, group: token.group },
      sort: index,
    }));
    const saved = await db.from("design_system_items").insert(rows).select("id");
    if (saved.error) throw new HubError(saved.error.message, 500);
    void others;
    const groups = countGroups(parsed);
    return { ok: true, count: parsed.length, groups };
  } catch (error) {
    fail(error);
  }
}

function countGroups(tokens: ParsedToken[]) {
  const groups: Record<string, number> = {};
  for (const token of tokens) groups[token.group] = (groups[token.group] ?? 0) + 1;
  return groups;
}

export async function putDesignAsset(agent: Agent, input: { taskId: string; kind: string; name: string; filename: string; contentBase64: string; mediaType: string }) {
  try {
    const { version } = await heldDraft(agent, input.taskId);
    if (!["font", "logo", "icon", "image"].includes(input.kind)) throw new HubError("Kind must be font, logo, icon, or image.", 400);
    const { items: _items, files } = await assertRoom(version, "file");
    const max = input.kind === "font" ? DESIGN_BUILD_LIMITS.fontBytes : DESIGN_BUILD_LIMITS.imageBytes;
    const label = input.kind === "font" ? "Fonts must be 1 MB or smaller" : "Images and logos must be 2 MB or smaller";
    let bytes = decodeBase64(input.contentBase64, max, label);
    let mime = input.mediaType.trim().toLowerCase();
    if (input.kind === "font") {
      mime = fontMime(bytes);
    } else if (mime === "image/svg+xml" || mime === "image/svg") {
      const svg = sanitizeSvg(new TextDecoder().decode(bytes));
      bytes = new TextEncoder().encode(svg);
      mime = "image/svg+xml";
    } else {
      assertImageSignature(mime, bytes);
    }
    const used = files.reduce((sum, file) => sum + file.size, 0);
    if (used + bytes.byteLength > DESIGN_BUILD_LIMITS.bytes) throw new HubError("A version can hold 25 MB of files.", 400);
    const hash = await sha256(bytes);
    const existing = files.find((file) => file.sha256 === hash);
    if (existing) return { ok: true, id: existing.id, deduped: true, url: await signBucketObject(DESIGN_FILE_BUCKET, existing.path) };
    const id = crypto.randomUUID();
    const safe = input.filename.trim().replace(/\\/g, "/").split("/").pop()?.replace(/[^\w.\- ()]+/g, "") || "file";
    const path = `${version.workspace_id}/design/${version.id}/${id}/${safe}`;
    await storeBucketObject(DESIGN_FILE_BUCKET, path, bytes, mime);
    const saved = await db.from("design_files").insert({
      id,
      workspace_id: version.workspace_id,
      version_id: version.id,
      kind: input.kind,
      name: input.name.trim().slice(0, 120) || safe,
      path,
      mime,
      size: bytes.byteLength,
      sha256: hash,
    }).select("id").single();
    if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not store the file", 500);
    return { ok: true, id: (saved.data as { id: string }).id, deduped: false, url: await signBucketObject(DESIGN_FILE_BUCKET, path) };
  } catch (error) {
    fail(error);
  }
}

function fontMime(bytes: Uint8Array): string {
  const head = new TextDecoder().decode(bytes.slice(0, 4));
  if (head === "wOF2") return "font/woff2";
  if (head === "wOFF") return "font/woff";
  if ((bytes[0] === 0x00 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) || head === "OTTO") return "font/ttf";
  throw new HubError("Fonts must be woff2, woff, or ttf.", 400);
}

function assertImageSignature(mime: string, bytes: Uint8Array) {
  if (mime === "image/png" && (bytes[0] !== 0x89 || bytes[1] !== 0x50)) throw new HubError("That file is not a PNG.", 400);
  else if (mime === "image/jpeg" && (bytes[0] !== 0xff || bytes[1] !== 0xd8)) throw new HubError("That file is not a JPEG.", 400);
  else if (mime === "image/webp" && new TextDecoder().decode(bytes.slice(0, 4)) !== "RIFF") throw new HubError("That file is not a WebP.", 400);
  else if (!["image/png", "image/jpeg", "image/webp"].includes(mime)) throw new HubError("Use a PNG, JPEG, WebP, or SVG.", 400);
}

export async function putDesignCard(agent: Agent, input: { taskId: string; name: string; group: string; html: string; viewport?: { width?: number; height?: number } }) {
  try {
    const { version } = await heldDraft(agent, input.taskId);
    const html = rejectActiveHtml(input.html, "A card");
    const width = clampViewport(input.viewport?.width, 1280);
    const height = clampViewport(input.viewport?.height, 800);
    const saved = await upsertItem(version, "card", input.name.trim(), input.group.trim() || "guides", { html, viewport: { width, height } });
    return { ok: true, id: saved.id };
  } catch (error) {
    fail(error);
  }
}

function clampViewport(value: number | undefined, fallback: number): number {
  if (!value || !Number.isFinite(value)) return fallback;
  return Math.min(2400, Math.max(320, Math.trunc(value)));
}

export async function putDesignComponent(agent: Agent, input: { taskId: string; name: string; group: string; props?: unknown; usage: string; preview: string; source?: string; paths?: string[] }) {
  try {
    const { version } = await heldDraft(agent, input.taskId);
    const name = input.name.trim();
    if (name.length < 1 || name.length > 80) throw new HubError("Name the component.", 400);
    const usage = input.usage.trim();
    if (!usage) throw new HubError(`${name} needs a usage note.`, 400);
    const preview = rejectActiveHtml(input.preview, name);
    const source = (input.source ?? "").slice(0, 100_000);
    const paths = (input.paths ?? []).map((item) => String(item).slice(0, 200)).slice(0, 20);
    const saved = await upsertItem(version, "component", name, input.group.trim() || "components", { name, props: input.props ?? [], usage, preview, source, paths });
    return { ok: true, id: saved.id };
  } catch (error) {
    fail(error);
  }
}

export async function putDesignScreen(agent: Agent, input: { taskId: string; name: string; html: string; uiKit: string }) {
  try {
    const { version } = await heldDraft(agent, input.taskId);
    const html = rejectActiveHtml(input.html, "A screen");
    const saved = await upsertItem(version, "screen", input.name.trim(), input.uiKit.trim() || "ui_kit", { html, ui_kit: input.uiKit.trim() || "ui_kit" });
    return { ok: true, id: saved.id };
  } catch (error) {
    fail(error);
  }
}

export async function putDesignGuide(agent: Agent, input: { taskId: string; name: string; markdown: string }) {
  try {
    const { version } = await heldDraft(agent, input.taskId);
    const markdown = input.markdown.trim();
    if (!markdown) throw new HubError("A guide needs markdown.", 400);
    if (markdown.length > 100_000) throw new HubError("A guide must be 100,000 characters or fewer.", 400);
    const saved = await upsertItem(version, "guide", input.name.trim(), "guides", { markdown });
    return { ok: true, id: saved.id };
  } catch (error) {
    fail(error);
  }
}

export async function submitDesignBuild(agent: Agent, taskId: string) {
  try {
    const { task, version } = await heldDraft(agent, taskId);
    const items = await itemsFor(version.id, version.workspace_id);
    assertBuildReady(items.map((item) => ({ kind: item.kind, item_group: item.item_group, data: item.data })));
    const now = new Date().toISOString();
    await db.from("design_system_versions").update({ status: "in_review" }).eq("id", version.id).eq("workspace_id", version.workspace_id);
    await db.from("tasks").update({
      status: "in_review",
      claimed_by: null,
      lease_expires_at: null,
      result_summary: "Draft ready for review.",
      completed_by_agent_id: agent.id,
      updated_at: now,
    }).eq("id", task.id).eq("workspace_id", version.workspace_id);
    return { ok: true, status: "in_review" as const, version_id: version.id, design_system_id: version.design_system_id };
  } catch (error) {
    fail(error);
  }
}

export async function publishDesignBuild(input: { userId: string; workspaceId: string; taskId: string; makeDefault?: boolean; summary?: string }) {
  await requireWorkspaceAdmin(input.userId, input.workspaceId);
  const task = await db.from("tasks").select("*").eq("id", input.taskId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (task.error) throw new HubError(task.error.message, 500);
  const row = task.data as Task | null;
  if (!row || row.system_kind !== "design_system_build") throw new HubError("That task is not a design system build.", 404);
  if (row.status !== "in_review" && row.status !== "awaiting_human") throw new HubError("This draft is not waiting for review.", 409);
  const version = await db.from("design_system_versions").select("*").eq("build_task_id", row.id).eq("workspace_id", input.workspaceId).maybeSingle();
  if (version.error) throw new HubError(version.error.message, 500);
  const draft = version.data as VersionRow | null;
  if (!draft) throw new HubError("This build has no draft.", 404);
  const items = await itemsFor(draft.id, input.workspaceId);
  const payload = tokensFromItems(items);
  await db.from("design_system_versions").update({ status: "published", payload }).eq("id", draft.id).eq("workspace_id", input.workspaceId);
  if (input.makeDefault) {
    await db.from("design_systems").update({ is_default: false }).eq("workspace_id", input.workspaceId).eq("is_default", true);
    await db.from("design_systems").update({ is_default: true, updated_at: new Date().toISOString() }).eq("id", draft.design_system_id).eq("workspace_id", input.workspaceId);
  }
  const now = new Date().toISOString();
  await db.from("tasks").update({ status: "done", completed_at: now, claimed_by: null, lease_expires_at: null, result_summary: input.summary?.trim() || "Published" }).eq("id", row.id).eq("workspace_id", input.workspaceId);
  return { ok: true, design_system_id: draft.design_system_id, version_id: draft.id, status: "published" as const };
}

export async function reopenDesignDraft(workspaceId: string, taskId: string) {
  const version = await db.from("design_system_versions").select("id, status").eq("build_task_id", taskId).eq("workspace_id", workspaceId).maybeSingle();
  if (version.error || !version.data) return;
  if ((version.data as { status: string }).status === "in_review" || (version.data as { status: string }).status === "draft") {
    await db.from("design_system_versions").update({ status: "draft" }).eq("id", (version.data as { id: string }).id).eq("workspace_id", workspaceId);
  }
}

export async function readDesignVersion(workspaceId: string, versionId: string) {
  const version = await db.from("design_system_versions").select("*").eq("id", versionId).eq("workspace_id", workspaceId).maybeSingle();
  if (version.error) throw new HubError(version.error.message, 500);
  if (!version.data) throw new HubError("Not found", 404);
  const row = version.data as VersionRow & { source_repo?: string | null; source_branch?: string | null };
  const items = await itemsFor(versionId, workspaceId);
  const files = await filesFor(versionId, workspaceId);
  const signed = [];
  for (const file of files) signed.push({ ...file, url: await signBucketObject(DESIGN_FILE_BUCKET, file.path) });
  return { version: row, items, files: signed };
}

function tokensFromItems(items: ItemRow[]): DesignTokens {
  const tokens = items.filter((item) => item.kind === "tokens");
  const colour = (group: string) => tokens.filter((item) => item.item_group === group).map((item) => {
    const value = String(item.data.value ?? "");
    const hex = /^#[0-9a-fA-F]{6}$/.test(value) ? value : "#111111";
    const name = String(item.data.name ?? item.name).replace(/^--/, "").trim().slice(0, 80) || "colour";
    return { name, light: hex };
  });
  const named = (group: string) => tokens.filter((item) => item.item_group === group).map((item) => ({
    name: String(item.data.name ?? item.name).replace(/^--/, "").trim().slice(0, 80) || "token",
    value: String(item.data.value ?? "0").slice(0, 200) || "0",
  }));
  const components = items.filter((item) => item.kind === "component").slice(0, 40).map((item) => ({
    name: item.name.slice(0, 80),
    description: String(item.data.usage ?? item.name).slice(0, 500),
    usage: String(item.data.usage ?? "").slice(0, 1000),
  }));
  try {
    return parseDesignTokens({
      schema_version: 1,
      colors: { brand: colour("colour").slice(0, 40), neutral: [], semantic: [] },
      typography: {
        families: named("font").slice(0, 12).map((token) => ({ name: token.name, family: token.value })),
        scale: [],
      },
      spacing: named("spacing").slice(0, 24),
      radius: named("radius").slice(0, 12),
      shadows: named("shadow").slice(0, 12),
      breakpoints: [],
      motion: named("motion").slice(0, 12),
      components,
    });
  } catch {
    return parseDesignTokens({
      schema_version: 1,
      colors: { brand: [{ name: "ink", light: "#111111" }], neutral: [], semantic: [] },
      typography: { families: [{ name: "sans", family: "sans-serif" }], scale: [] },
      spacing: [],
      radius: [],
      shadows: [],
      breakpoints: [],
      motion: [],
      components: [],
    });
  }
}

export function designErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : designError("Design build failed").message;
}
