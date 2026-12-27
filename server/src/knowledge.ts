import {
  estimateTokens,
  heuristicSummary,
  resolveKnowledge,
  snippetAround,
  type KnowledgeEntityType,
  type ResolvedKnowledge,
  type RetrievalMode,
} from "../../shared/knowledge.js";
import { db, HubError } from "./db.js";
import { extractMarkdown } from "./ingest.js";
import { readLoopObject, storeLoopObject } from "./loop-files.js";
import { requireMembership, requireWorkspaceAdmin } from "./tenant.js";
import type { Agent } from "./types.js";

const ENTITIES = new Set(["workspace", "board", "loop", "loop_step", "task"]);

interface DocumentRow {
  id: string;
  workspace_id: string;
  title: string;
  description: string;
  kind?: "document" | "general";
  sort_order?: number;
  section_key?: string | null;
  current_version_id: string | null;
  auto_accept: boolean;
  created_by_user: string | null;
  created_by_agent: string | null;
  folder_id?: string | null;
  source_task_id?: string | null;
  created_at: string;
  updated_at: string;
}

interface VersionRow {
  id: string;
  workspace_id: string;
  document_id: string;
  version: number;
  status: "current" | "pending" | "rejected" | "superseded";
  original_file_path: string | null;
  mime: string;
  markdown: string;
  summary: string;
  token_count: number;
  source: "upload" | "manual" | "agent" | "promoted";
  created_by_user: string | null;
  created_by_agent: string | null;
  created_at: string;
}

interface AssociationRow {
  id: string;
  workspace_id: string;
  document_id: string;
  entity_type: KnowledgeEntityType;
  entity_id: string;
  retrieval_mode: RetrievalMode;
  pinned_version_id: string | null;
}

async function logKnowledge(workspaceId: string, agentId: string | null, event: string, detail: Record<string, unknown>) {
  const saved = await db.from("activity").insert({ workspace_id: workspaceId, agent_id: agentId, task_id: null, event, detail });
  if (saved.error) throw new HubError(saved.error.message, 500);
}

async function documentsIn(workspaceId: string): Promise<DocumentRow[]> {
  const result = await db.from("knowledge_documents").select("*").eq("workspace_id", workspaceId).order("updated_at", { ascending: false });
  if (result.error) throw new HubError(result.error.message, 500);
  return (result.data ?? []) as DocumentRow[];
}

async function versionsIn(workspaceId: string): Promise<VersionRow[]> {
  const result = await db.from("knowledge_versions").select("*").eq("workspace_id", workspaceId).order("version", { ascending: false });
  if (result.error) throw new HubError(result.error.message, 500);
  return (result.data ?? []) as VersionRow[];
}

async function associationsIn(workspaceId: string): Promise<AssociationRow[]> {
  const result = await db.from("knowledge_associations").select("*").eq("workspace_id", workspaceId);
  if (result.error) throw new HubError(result.error.message, 500);
  return (result.data ?? []) as AssociationRow[];
}

function present(document: DocumentRow, version: VersionRow | null) {
  return {
    id: document.id,
    title: document.title,
    description: document.description,
    kind: document.kind ?? "document",
    sort_order: document.sort_order ?? 0,
    section_key: document.section_key ?? null,
    folder_id: document.folder_id ?? null,
    markdown: document.kind === "general" ? (version?.markdown ?? "") : undefined,
    auto_accept: document.auto_accept,
    created_by_user: document.created_by_user,
    created_by_agent: document.created_by_agent,
    updated_at: document.updated_at,
    version: version
      ? {
          id: version.id,
          version: version.version,
          summary: version.summary,
          token_count: version.token_count,
          mime: version.mime,
          source: version.source,
          status: version.status,
          filename: version.original_file_path ? version.original_file_path.split("/").pop() || null : null,
        }
      : null,
  };
}

function viewerOf(agent: { owner_user_id?: string | null; created_by?: string | null } | null | undefined): string | null {
  return agent?.owner_user_id || agent?.created_by || null;
}

async function viewerForWriter(input: { userId?: string | null; agentId?: string | null; workspaceId: string }): Promise<string | null> {
  if (input.userId) return input.userId;
  if (!input.agentId) return null;
  const agent = await db.from("agents").select("owner_user_id, created_by").eq("id", input.agentId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (agent.error) throw new HubError(agent.error.message, 500);
  return viewerOf(agent.data as { owner_user_id?: string | null; created_by?: string | null } | null);
}

async function visibleDocument(workspaceId: string, documentId: string, viewerId?: string | null): Promise<DocumentRow> {
  const documents = await documentsIn(workspaceId);
  const folders = await folderOwners(workspaceId);
  const document = documents.find((item) => item.id === documentId);
  if (!document || !documentVisible(document, folders, viewerId)) throw new HubError("Not found", 404);
  return document;
}

function folderIsPersonal(document: DocumentRow, folders: Map<string, { kind: string; owner_user_id: string | null }>): boolean {
  if (!document.folder_id) return false;
  return folders.get(document.folder_id)?.kind === "personal";
}

/** Current Knowledge documents only. General sections and pending drafts are not attachable. */
export async function approvedKnowledge(workspaceId: string, ids: string[], viewerId?: string | null): Promise<{ id: string; title: string }[]> {
  const unique = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  if (!unique.length) return [];
  const documents = await documentsIn(workspaceId);
  const folders = await folderOwners(workspaceId);
  const allowed = new Map(
    documents
      .filter((document) => (document.kind ?? "document") === "document" && document.current_version_id && documentVisible(document, folders, viewerId))
      .map((document) => [document.id, document.title]),
  );
  if (unique.some((id) => !allowed.has(id))) throw new HubError("Attach documents from Knowledge only", 400);
  return unique.map((id) => ({ id, title: allowed.get(id) ?? "Document" }));
}

async function folderOwners(workspaceId: string): Promise<Map<string, { kind: string; owner_user_id: string | null }>> {
  const listed = await db.from("knowledge_folders").select("id, kind, owner_user_id").eq("workspace_id", workspaceId);
  if (listed.error) throw new HubError(listed.error.message, 500);
  return new Map(((listed.data ?? []) as { id: string; kind?: string; owner_user_id?: string | null }[]).map((folder) => [folder.id, { kind: folder.kind ?? "shared", owner_user_id: folder.owner_user_id ?? null }]));
}

function documentVisible(document: DocumentRow, folders: Map<string, { kind: string; owner_user_id: string | null }>, viewerId?: string | null): boolean {
  if (!document.folder_id) return true;
  const folder = folders.get(document.folder_id);
  if (!folder || folder.kind === "design" || folder.kind !== "personal") return true;
  return Boolean(viewerId) && folder.owner_user_id === viewerId;
}

export async function knowledgeLibrary(workspaceId: string, query = "", viewerId?: string | null) {
  const associations = await associationsIn(workspaceId);
  const documents = await listKnowledge(workspaceId, query, viewerId);
  const visibleIds = new Set(documents.map((document) => document.id));
  return { documents, folders: await listFolderRows(workspaceId, viewerId), associations: associations.filter((item) => visibleIds.has(item.document_id)) };
}

async function listFolderRows(workspaceId: string, viewerId?: string | null) {
  const listed = await db.from("knowledge_folders").select("id, parent_id, name, owner_user_id, kind").eq("workspace_id", workspaceId).order("name");
  if (listed.error) throw new HubError(listed.error.message, 500);
  return ((listed.data ?? []) as { id: string; parent_id?: string | null; name: string; owner_user_id?: string | null; kind?: string }[])
    .filter((folder) => folder.kind !== "design" && (folder.kind !== "personal" || folder.owner_user_id === viewerId))
    .map((folder) => ({ id: folder.id, parent_id: folder.parent_id ?? null, name: folder.name, owner_user_id: folder.owner_user_id ?? null, kind: folder.kind ?? "shared" }));
}

export async function listKnowledge(workspaceId: string, query = "", viewerId?: string | null) {
  const [documents, versions, folders] = await Promise.all([documentsIn(workspaceId), versionsIn(workspaceId), folderOwners(workspaceId)]);
  const needle = query.trim().toLowerCase();
  return documents
    .filter((document) => documentVisible(document, folders, viewerId))
    .map((document) => present(folders.get(document.folder_id ?? "")?.kind === "design" ? { ...document, folder_id: null } : document, versions.find((version) => version.id === document.current_version_id) ?? null))
    .filter((document) => !needle || `${document.title} ${document.description} ${document.version?.summary ?? ""}`.toLowerCase().includes(needle));
}

export async function readKnowledge(workspaceId: string, documentId: string, versionNumber?: number, viewerId?: string | null) {
  const documents = await documentsIn(workspaceId);
  const folders = await folderOwners(workspaceId);
  const document = documents.find((item) => item.id === documentId);
  if (!document || !documentVisible(document, folders, viewerId)) throw new HubError("Not found", 404);
  const versions = (await versionsIn(workspaceId)).filter((version) => version.document_id === documentId);
  const chosen = versionNumber ? versions.find((version) => version.version === versionNumber) : versions.find((version) => version.id === document.current_version_id);
  if (!chosen) throw new HubError("Not found", 404);
  const associations = (await associationsIn(workspaceId)).filter((item) => item.document_id === documentId);
  return { document, version: chosen, versions, associations };
}

export async function searchKnowledgeDocuments(workspaceId: string, query: string, limit = 10, viewerId?: string | null) {
  const needle = query.trim();
  if (!needle) return [];
  const [documents, versions, folders] = await Promise.all([documentsIn(workspaceId), versionsIn(workspaceId), folderOwners(workspaceId)]);
  const titles = new Map(documents.filter((document) => documentVisible(document, folders, viewerId)).map((document) => [document.id, document]));
  return versions
    .filter((version) => titles.has(version.document_id))
    .filter((version) => version.status === "current")
    .filter((version) => `${titles.get(version.document_id)?.title ?? ""} ${version.summary} ${version.markdown}`.toLowerCase().includes(needle.toLowerCase()))
    .slice(0, limit)
    .map((version) => ({
      id: version.document_id,
      title: titles.get(version.document_id)?.title ?? "Knowledge",
      kind: titles.get(version.document_id)?.kind ?? "document",
      version: version.version,
      summary: version.summary,
      snippet: snippetAround(`${version.summary}\n${version.markdown}`, needle),
    }));
}

async function nextVersion(workspaceId: string, documentId: string): Promise<number> {
  const versions = (await versionsIn(workspaceId)).filter((version) => version.document_id === documentId);
  return versions.reduce((max, version) => Math.max(max, version.version), 0) + 1;
}

async function insertVersion(input: {
  workspaceId: string;
  documentId: string;
  markdown: string;
  summary?: string;
  mime: string;
  source: VersionRow["source"];
  status: VersionRow["status"];
  path?: string | null;
  userId?: string | null;
  agentId?: string | null;
}): Promise<VersionRow> {
  const markdown = input.markdown.trim();
  if (!markdown) throw new HubError("Write something to save.", 400);
  const version = await nextVersion(input.workspaceId, input.documentId);
  const summary = (input.summary ?? "").trim() || heuristicSummary(markdown);
  const saved = await db
    .from("knowledge_versions")
    .insert({
      workspace_id: input.workspaceId,
      document_id: input.documentId,
      version,
      status: input.status,
      original_file_path: input.path ?? null,
      mime: input.mime,
      markdown,
      summary,
      token_count: estimateTokens(markdown),
      source: input.source,
      created_by_user: input.userId ?? null,
      created_by_agent: input.agentId ?? null,
    })
    .select("*")
    .single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not save the version", 500);
  return saved.data as VersionRow;
}

async function makeCurrent(workspaceId: string, documentId: string, version: VersionRow) {
  const previous = (await versionsIn(workspaceId)).filter((item) => item.document_id === documentId && item.status === "current" && item.id !== version.id);
  for (const item of previous) {
    const updated = await db.from("knowledge_versions").update({ status: "superseded" }).eq("id", item.id).eq("workspace_id", workspaceId);
    if (updated.error) throw new HubError(updated.error.message, 500);
  }
  const current = await db.from("knowledge_versions").update({ status: "current" }).eq("id", version.id).eq("workspace_id", workspaceId);
  if (current.error) throw new HubError(current.error.message, 500);
  const now = new Date().toISOString();
  const document = await db.from("knowledge_documents").update({ current_version_id: version.id, updated_at: now }).eq("id", documentId).eq("workspace_id", workspaceId);
  if (document.error) throw new HubError(document.error.message, 500);
}

/** A design-folder trigger must come back as a 400, not a database 500. */
export function knowledgeWriteError(message: string | undefined, fallback: string): HubError {
  if (message && /not a place for documents/i.test(message)) return new HubError("Design systems are not a place for documents", 400);
  return new HubError(message || fallback, 500);
}

export async function createKnowledge(input: {
  workspaceId: string;
  title: string;
  description?: string;
  markdown: string;
  summary?: string;
  mime?: string;
  source: VersionRow["source"];
  path?: string | null;
  userId?: string | null;
  agentId?: string | null;
  autoAccept?: boolean;
  kind?: "document" | "general";
  sectionKey?: string | null;
  sortOrder?: number;
  folderId?: string | null;
  sourceTaskId?: string | null;
}) {
  let ownPersonal = false;
  if (input.folderId) {
    const folder = await db.from("knowledge_folders").select("id, kind, owner_user_id").eq("id", input.folderId).eq("workspace_id", input.workspaceId).maybeSingle();
    if (folder.error) throw new HubError(folder.error.message, 500);
    const row = folder.data as { kind?: string; owner_user_id?: string | null } | null;
    if (!row) throw new HubError("Not found", 404);
    if (row.kind === "design") throw new HubError("Design systems are not a place for documents", 400);
    ownPersonal = row.kind === "personal" && row.owner_user_id === (input.userId ?? null);
    if (row.kind === "personal" && !ownPersonal) throw new HubError("Not found", 404);
  }
  if (input.userId && !input.agentId) {
    if (ownPersonal) await requireMembership(input.userId, input.workspaceId);
    else await requireWorkspaceAdmin(input.userId, input.workspaceId);
  }
  const title = input.title.trim();
  if (title.length < 1 || title.length > 200) throw new HubError("Title must be 1-200 characters.", 400);
  const now = new Date().toISOString();
  const inserted = await db
    .from("knowledge_documents")
    .insert({
      workspace_id: input.workspaceId,
      title,
      description: (input.description ?? "").slice(0, 2000),
      kind: input.kind ?? "document",
      sort_order: input.sortOrder ?? 0,
      section_key: input.sectionKey ?? null,
      auto_accept: input.autoAccept === true,
      created_by_user: input.userId ?? null,
      created_by_agent: input.agentId ?? null,
      folder_id: input.folderId ?? null,
      source_task_id: input.sourceTaskId ?? null,
      created_at: now,
      updated_at: now,
    })
    .select("*")
    .single();
  if (inserted.error || !inserted.data) throw knowledgeWriteError(inserted.error?.message, "Could not create the document");
  const document = inserted.data as DocumentRow;
  const version = await insertVersion({
    workspaceId: input.workspaceId,
    documentId: document.id,
    markdown: input.markdown,
    summary: input.summary,
    mime: input.mime ?? "text/markdown",
    source: input.source,
    status: "current",
    path: input.path,
    userId: input.userId,
    agentId: input.agentId,
  });
  await makeCurrent(input.workspaceId, document.id, version);
  await logKnowledge(input.workspaceId, input.agentId ?? null, "knowledge_created", { document_id: document.id, title, by: input.agentId ? "agent" : "user" });
  return { id: document.id, version: version.version };
}

export async function addKnowledgeVersion(input: {
  workspaceId: string;
  documentId: string;
  markdown: string;
  summary?: string;
  source: VersionRow["source"];
  userId?: string | null;
  agentId?: string | null;
}) {
  const viewerId = await viewerForWriter(input);
  const document = await visibleDocument(input.workspaceId, input.documentId, viewerId);
  const folders = await folderOwners(input.workspaceId);
  if (input.userId && !input.agentId) {
    if (folderIsPersonal(document, folders)) await requireMembership(input.userId, input.workspaceId);
    else await requireWorkspaceAdmin(input.userId, input.workspaceId);
  }
  const pending = input.agentId && !document.auto_accept;
  const version = await insertVersion({
    workspaceId: input.workspaceId,
    documentId: document.id,
    markdown: input.markdown,
    summary: input.summary,
    mime: "text/markdown",
    source: input.source,
    status: pending ? "pending" : "current",
    userId: input.userId,
    agentId: input.agentId,
  });
  if (!pending) await makeCurrent(input.workspaceId, document.id, version);
  await logKnowledge(input.workspaceId, input.agentId ?? null, pending ? "knowledge_version_proposed" : "knowledge_version_saved", {
    document_id: document.id,
    version_id: version.id,
    version: version.version,
  });
  return { id: version.id, version: version.version, status: pending ? "pending" : "current" };
}

export async function approveKnowledgeVersion(userId: string, workspaceId: string, versionId: string) {
  await requireWorkspaceAdmin(userId, workspaceId);
  const versions = await versionsIn(workspaceId);
  const version = versions.find((item) => item.id === versionId);
  if (!version || version.status !== "pending") throw new HubError("Not found", 404);
  await visibleDocument(workspaceId, version.document_id, userId);
  await makeCurrent(workspaceId, version.document_id, version);
  await logKnowledge(workspaceId, null, "knowledge_version_approved", { document_id: version.document_id, version_id: version.id, by: userId });
  return { id: version.id, status: "current" as const };
}

export async function rejectKnowledgeVersion(userId: string, workspaceId: string, versionId: string) {
  await requireWorkspaceAdmin(userId, workspaceId);
  const versions = await versionsIn(workspaceId);
  const version = versions.find((item) => item.id === versionId);
  if (!version || version.status !== "pending") throw new HubError("Not found", 404);
  await visibleDocument(workspaceId, version.document_id, userId);
  const updated = await db.from("knowledge_versions").update({ status: "rejected" }).eq("id", versionId).eq("workspace_id", workspaceId).eq("status", "pending").select("id").maybeSingle();
  if (updated.error) throw new HubError(updated.error.message, 500);
  if (!updated.data) throw new HubError("Not found", 404);
  await logKnowledge(workspaceId, null, "knowledge_version_rejected", { version_id: versionId, by: userId });
  return { id: versionId, status: "rejected" as const };
}

export async function listPendingKnowledge(workspaceId: string, viewerId?: string | null) {
  const [documents, versions, folders] = await Promise.all([documentsIn(workspaceId), versionsIn(workspaceId), folderOwners(workspaceId)]);
  const titles = new Map(documents.filter((document) => documentVisible(document, folders, viewerId)).map((document) => [document.id, document]));
  return versions
    .filter((version) => version.status === "pending" && titles.has(version.document_id))
    .map((version) => {
      const document = titles.get(version.document_id);
      const current = versions.find((item) => item.id === document?.current_version_id);
      return {
        id: version.id,
        document_id: version.document_id,
        title: document?.title ?? "Knowledge",
        version: version.version,
        summary: version.summary,
        markdown: version.markdown,
        previous: current?.markdown ?? "",
        created_by_agent: version.created_by_agent,
        created_at: version.created_at,
      };
    });
}

export async function saveAssociation(input: {
  workspaceId: string;
  documentId: string;
  entityType: string;
  entityId: string;
  retrievalMode: string;
  pinnedVersionId?: string | null;
  viewerId?: string | null;
}) {
  if (!ENTITIES.has(input.entityType)) throw new HubError("That place cannot hold knowledge.", 400);
  if (input.retrievalMode !== "always" && input.retrievalMode !== "on_demand") throw new HubError("Choose always or on demand.", 400);
  await visibleDocument(input.workspaceId, input.documentId, input.viewerId);
  if (input.pinnedVersionId) {
    const versions = await versionsIn(input.workspaceId);
    const pinned = versions.find((version) => version.id === input.pinnedVersionId);
    if (!pinned || pinned.document_id !== input.documentId) throw new HubError("That version is not part of this document.", 400);
  }
  const existing = (await associationsIn(input.workspaceId)).find(
    (item) => item.document_id === input.documentId && item.entity_type === input.entityType && item.entity_id === input.entityId,
  );
  const patch = {
    retrieval_mode: input.retrievalMode,
    pinned_version_id: input.pinnedVersionId ?? null,
  };
  if (existing) {
    const updated = await db.from("knowledge_associations").update(patch).eq("id", existing.id).eq("workspace_id", input.workspaceId).select("*").single();
    if (updated.error || !updated.data) throw new HubError(updated.error?.message ?? "Could not update the link", 500);
    return updated.data;
  }
  const inserted = await db
    .from("knowledge_associations")
    .insert({
      workspace_id: input.workspaceId,
      document_id: input.documentId,
      entity_type: input.entityType,
      entity_id: input.entityId,
      ...patch,
    })
    .select("*")
    .single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not attach the document", 500);
  await logKnowledge(input.workspaceId, null, "knowledge_associated", { document_id: input.documentId, entity_type: input.entityType, entity_id: input.entityId });
  return inserted.data;
}

export async function removeAssociation(workspaceId: string, associationId: string, viewerId?: string | null) {
  const found = await db.from("knowledge_associations").select("id, document_id").eq("id", associationId).eq("workspace_id", workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const row = found.data as { id: string; document_id: string } | null;
  if (!row) throw new HubError("Not found", 404);
  await visibleDocument(workspaceId, row.document_id, viewerId);
  const removed = await db.from("knowledge_associations").delete().eq("id", associationId).eq("workspace_id", workspaceId);
  if (removed.error) throw new HubError(removed.error.message, 500);
  return { id: associationId };
}

export async function uploadKnowledge(input: { userId: string; workspaceId: string; title: string; filename: string; mime: string; bytes: Uint8Array }) {
  await requireWorkspaceAdmin(input.userId, input.workspaceId);
  const markdown = await extractMarkdown(input.bytes, input.mime);
  const path = `${input.workspaceId}/knowledge/${crypto.randomUUID()}/${input.filename.replace(/[^\w.\- ()]+/g, "").slice(0, 120) || "file"}`;
  await storeLoopObject(path, input.bytes, input.mime);
  return createKnowledge({
    workspaceId: input.workspaceId,
    title: input.title || input.filename,
    markdown,
    mime: input.mime,
    source: "upload",
    path,
    userId: input.userId,
  });
}

export async function promoteFileToKnowledge(input: { userId: string; workspaceId: string; fileId: string; title?: string; documentId?: string | null }) {
  await requireWorkspaceAdmin(input.userId, input.workspaceId);
  const loop = await db.from("loop_files").select("*").eq("id", input.fileId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (loop.error) throw new HubError(loop.error.message, 500);
  const board = loop.data ? { data: null, error: null } : await db.from("board_files").select("*").eq("id", input.fileId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (board.error) throw new HubError(board.error.message, 500);
  const file = (loop.data ?? board.data) as { name: string; content_type: string; text_preview: string | null; storage_path: string } | null;
  if (!file) throw new HubError("Not found", 404);
  let markdown = file.text_preview?.trim() ?? "";
  if (!markdown) {
    const bytes = await readLoopObject(file.storage_path);
    if (!bytes) throw new HubError("The original file could not be read.", 404);
    markdown = await extractMarkdown(bytes, file.content_type);
  }
  if (input.documentId) {
    await visibleDocument(input.workspaceId, input.documentId, input.userId);
    return addKnowledgeVersion({ workspaceId: input.workspaceId, documentId: input.documentId, markdown, source: "promoted", userId: input.userId });
  }
  return createKnowledge({
    workspaceId: input.workspaceId,
    title: input.title?.trim() || file.name,
    markdown,
    mime: file.content_type,
    source: "promoted",
    path: file.storage_path,
    userId: input.userId,
  });
}

export async function knowledgeForClaim(input: {
  workspaceId: string;
  taskId: string;
  boardOwnerId?: string | null;
  loopRunId?: string | null;
  stageIndex?: number | null;
  viewerId?: string | null;
}): Promise<ResolvedKnowledge> {
  let loopId: string | null = null;
  let stepId: string | null = null;
  if (input.loopRunId) {
    const { loadLoopRun } = await import("./loops.js");
    const run = await loadLoopRun(input.workspaceId, input.loopRunId);
    loopId = run?.loop_id ?? null;
    if (loopId && input.stageIndex != null) {
      const { cached } = await import("./request-cache.js");
      const steps = await cached(`steps:${input.workspaceId}:${loopId}`, async () => {
        const listed = await db.from("loop_steps").select("*").eq("loop_id", loopId).eq("workspace_id", input.workspaceId).order("position");
        if (listed.error) throw new HubError(listed.error.message, 500);
        return (listed.data ?? []) as { id: string; position: number }[];
      });
      stepId = steps.find((step) => step.position === input.stageIndex)?.id ?? null;
    }
  }
  const [documents, versions, associations, folders] = await Promise.all([documentsIn(input.workspaceId), versionsIn(input.workspaceId), associationsIn(input.workspaceId), folderOwners(input.workspaceId)]);
  const visible = documents.filter((document) => documentVisible(document, folders, input.viewerId ?? input.boardOwnerId));
  const visibleIds = new Set(visible.map((document) => document.id));
  return resolveKnowledge({
    documents: visible.map((document) => ({ id: document.id, title: document.title, currentVersionId: document.current_version_id })),
    versions: versions.filter((version) => visibleIds.has(version.document_id)).map((version) => ({
      id: version.id,
      documentId: version.document_id,
      version: version.version,
      markdown: version.markdown,
      summary: version.summary,
      tokenCount: version.token_count,
      status: version.status,
    })),
    associations: associations.filter((item) => visibleIds.has(item.document_id)).map((item) => ({
      documentId: item.document_id,
      entityType: item.entity_type,
      entityId: item.entity_id,
      retrievalMode: item.retrieval_mode,
      pinnedVersionId: item.pinned_version_id,
    })),
    context: { workspaceId: input.workspaceId, boardId: input.boardOwnerId ?? null, loopId, stepId, taskId: input.taskId },
  });
}

export async function createKnowledgeForAgent(agent: Agent, input: { title: string; description?: string; markdown: string; summary?: string; folderId?: string | null }) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  return createKnowledge({
    workspaceId: agent.workspace_id,
    title: input.title,
    description: input.description,
    markdown: input.markdown,
    summary: input.summary,
    source: "agent",
    agentId: agent.id,
    userId: agent.owner_user_id || agent.created_by,
    folderId: input.folderId ?? null,
  });
}

export async function updateKnowledgeForAgent(agent: Agent, input: { documentId: string; markdown: string; summary?: string }) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  return addKnowledgeVersion({
    workspaceId: agent.workspace_id,
    documentId: input.documentId,
    markdown: input.markdown,
    summary: input.summary,
    source: "agent",
    agentId: agent.id,
    userId: viewerOf(agent),
  });
}

async function attachToWorkspace(workspaceId: string, documentId: string, viewerId?: string | null) {
  await saveAssociation({ workspaceId, documentId, entityType: "workspace", entityId: workspaceId, retrievalMode: "always", viewerId });
}

export async function createGeneralSection(input: { userId?: string | null; agentId?: string | null; workspaceId: string; title: string; markdown: string; sectionKey?: string | null; autoAccept?: boolean }) {
  if (input.userId && !input.agentId) await requireWorkspaceAdmin(input.userId, input.workspaceId);
  const documents = await documentsIn(input.workspaceId);
  const sortOrder = documents.filter((document) => (document.kind ?? "document") === "general").reduce((max, document) => Math.max(max, document.sort_order ?? 0), -1) + 1;
  const created = await createKnowledge({
    workspaceId: input.workspaceId,
    title: input.title,
    markdown: input.markdown,
    source: input.agentId ? "agent" : "manual",
    userId: input.userId,
    agentId: input.agentId,
    kind: "general",
    sectionKey: input.sectionKey,
    sortOrder,
    autoAccept: input.autoAccept === true,
  });
  await attachToWorkspace(input.workspaceId, created.id, input.userId ?? null);
  return created;
}

export async function updateGeneralSection(input: { userId: string; workspaceId: string; documentId: string; title: string; markdown: string }) {
  await requireWorkspaceAdmin(input.userId, input.workspaceId);
  const documents = await documentsIn(input.workspaceId);
  const document = documents.find((item) => item.id === input.documentId && (item.kind ?? "document") === "general");
  if (!document) throw new HubError("Not found", 404);
  const title = input.title.trim();
  if (title.length < 1 || title.length > 200) throw new HubError("Title must be 1-200 characters.", 400);
  const renamed = await db.from("knowledge_documents").update({ title, updated_at: new Date().toISOString() }).eq("id", document.id).eq("workspace_id", input.workspaceId);
  if (renamed.error) throw new HubError(renamed.error.message, 500);
  await visibleDocument(input.workspaceId, document.id, input.userId);
  return addKnowledgeVersion({ workspaceId: input.workspaceId, documentId: document.id, markdown: input.markdown, source: "manual", userId: input.userId });
}

export async function deleteGeneralSection(userId: string, workspaceId: string, documentId: string) {
  await requireWorkspaceAdmin(userId, workspaceId);
  const documents = await documentsIn(workspaceId);
  const document = documents.find((item) => item.id === documentId && (item.kind ?? "document") === "general");
  if (!document) throw new HubError("Not found", 404);
  await visibleDocument(workspaceId, document.id, userId);
  await db.from("knowledge_documents").update({ current_version_id: null }).eq("id", document.id).eq("workspace_id", workspaceId);
  await db.from("knowledge_associations").delete().eq("document_id", document.id).eq("workspace_id", workspaceId);
  await db.from("knowledge_versions").delete().eq("document_id", document.id).eq("workspace_id", workspaceId);
  const removed = await db.from("knowledge_documents").delete().eq("id", document.id).eq("workspace_id", workspaceId);
  if (removed.error) throw new HubError(removed.error.message, 500);
  return { id: document.id };
}

export async function reorderGeneralSections(userId: string, workspaceId: string, ids: string[]) {
  await requireWorkspaceAdmin(userId, workspaceId);
  const documents = await documentsIn(workspaceId);
  const allowed = new Set(documents.filter((document) => (document.kind ?? "document") === "general").map((document) => document.id));
  let index = 0;
  for (const id of ids) {
    if (!allowed.has(id)) continue;
    const updated = await db.from("knowledge_documents").update({ sort_order: index }).eq("id", id).eq("workspace_id", workspaceId);
    if (updated.error) throw new HubError(updated.error.message, 500);
    index += 1;
  }
  return { ok: true };
}

/** Copy facts into one General section. The facts table is left as it is. */
export async function importFactsToGeneral(userId: string, workspaceId: string) {
  await requireWorkspaceAdmin(userId, workspaceId);
  const documents = await documentsIn(workspaceId);
  const existing = documents.find((document) => document.section_key === "recorded-facts");
  if (existing) return { created: false, id: existing.id };
  const facts = await db.from("facts").select("statement, source_url").eq("workspace_id", workspaceId).order("created_at");
  if (facts.error) throw new HubError(facts.error.message, 500);
  const rows = (facts.data ?? []) as { statement: string; source_url: string | null }[];
  if (!rows.length) return { created: false, id: null };
  const markdown = rows.map((fact) => `- ${fact.statement}${fact.source_url ? ` (${fact.source_url})` : ""}`).join("\n");
  const created = await createGeneralSection({
    userId,
    workspaceId,
    title: "Recorded facts",
    markdown,
    sectionKey: "recorded-facts",
    autoAccept: true,
  });
  await logKnowledge(workspaceId, null, "facts_copied_to_general", { document_id: created.id, count: rows.length });
  return { created: true, id: created.id };
}

/** record_fact still stores a fact, and also adds the line to General so assistants see it. */
export async function appendRecordedFact(workspaceId: string, agentId: string, statement: string, sourceUrl?: string | null) {
  const line = `- ${statement.trim()}${sourceUrl ? ` (${sourceUrl})` : ""}`;
  const documents = await documentsIn(workspaceId);
  const existing = documents.find((document) => document.section_key === "recorded-facts");
  if (!existing) {
    return createGeneralSection({ agentId, workspaceId, title: "Recorded facts", markdown: line, sectionKey: "recorded-facts", autoAccept: true });
  }
  const versions = await versionsIn(workspaceId);
  const current = versions.find((version) => version.id === existing.current_version_id);
  await addKnowledgeVersion({
    workspaceId,
    documentId: existing.id,
    markdown: `${current?.markdown ?? ""}\n${line}`.trim(),
    source: "agent",
    agentId,
  });
  return { id: existing.id };
}
