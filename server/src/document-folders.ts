import { db, HubError } from "./db.js";
import { createKnowledge, knowledgeWriteError } from "./knowledge.js";
import { requireMembership } from "./tenant.js";

export interface FolderRow {
  id: string;
  workspace_id: string;
  parent_id: string | null;
  name: string;
  owner_user_id: string | null;
  kind: "shared" | "personal" | "design";
  created_at?: string;
}

function cleanName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 80) throw new HubError("Folder name must be 1-80 characters", 400);
  return trimmed;
}

export function folderVisible(folder: { kind?: string | null; owner_user_id?: string | null }, userId: string): boolean {
  if (folder.kind === "design") return false;
  if (folder.kind === "personal") return folder.owner_user_id === userId;
  return true;
}

/** Shared folders and a person's own Personal folder can hold documents. Design systems cannot. */
export function isDocumentDestination(folder: { kind?: string | null }): boolean {
  return folder.kind === "shared" || folder.kind === "personal";
}

async function foldersIn(workspaceId: string): Promise<FolderRow[]> {
  const listed = await db.from("knowledge_folders").select("id, workspace_id, parent_id, name, owner_user_id, kind, created_at").eq("workspace_id", workspaceId).order("name");
  if (listed.error) throw new HubError(listed.error.message, 500);
  return (listed.data ?? []) as FolderRow[];
}

export async function listFoldersFor(userId: string, workspaceId: string): Promise<FolderRow[]> {
  await requireMembership(userId, workspaceId);
  return (await foldersIn(workspaceId)).filter((folder) => folder.kind !== "design" && folderVisible(folder, userId));
}

export async function ensurePersonalFolder(workspaceId: string, userId: string): Promise<string> {
  const existing = await db.from("knowledge_folders").select("id").eq("workspace_id", workspaceId).eq("owner_user_id", userId).eq("kind", "personal").is("parent_id", null).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  const found = existing.data as { id: string } | null;
  if (found?.id) return found.id;
  const inserted = await db.from("knowledge_folders").insert({
    workspace_id: workspaceId,
    name: "Personal",
    owner_user_id: userId,
    kind: "personal",
    parent_id: null,
  }).select("id").single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not create the Personal folder", 500);
  return (inserted.data as { id: string }).id;
}

async function loadFolder(workspaceId: string, folderId: string): Promise<FolderRow | null> {
  const found = await db.from("knowledge_folders").select("id, workspace_id, parent_id, name, owner_user_id, kind").eq("id", folderId).eq("workspace_id", workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  return (found.data as FolderRow | null) ?? null;
}

function assertNoCycle(folders: FolderRow[], folderId: string, parentId: string | null) {
  let cursor = parentId;
  const seen = new Set<string>([folderId]);
  while (cursor) {
    if (seen.has(cursor)) throw new HubError("A folder cannot sit inside itself", 400);
    seen.add(cursor);
    cursor = folders.find((folder) => folder.id === cursor)?.parent_id ?? null;
  }
}

export async function createFolder(input: { userId: string; workspaceId: string; name: string; parentId?: string | null }): Promise<FolderRow> {
  await requireMembership(input.userId, input.workspaceId);
  const name = cleanName(input.name);
  let owner: string | null = null;
  let kind: "shared" | "personal" = "shared";
  const parentId = input.parentId ?? null;
  if (parentId) {
    const parent = await loadFolder(input.workspaceId, parentId);
    if (!parent || parent.kind === "design" || !folderVisible(parent, input.userId)) throw new HubError("Not found", 404);
    if (parent.kind === "personal") {
      owner = input.userId;
      kind = "personal";
    }
  }
  const inserted = await db.from("knowledge_folders").insert({
    workspace_id: input.workspaceId,
    parent_id: parentId,
    name,
    owner_user_id: owner,
    kind,
  }).select("id, workspace_id, parent_id, name, owner_user_id, kind").single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not create the folder", 500);
  return inserted.data as FolderRow;
}

export async function updateFolder(input: { userId: string; workspaceId: string; folderId: string; name?: string; parentId?: string | null }): Promise<FolderRow> {
  await requireMembership(input.userId, input.workspaceId);
  const folder = await loadFolder(input.workspaceId, input.folderId);
  if (!folder || folder.kind === "design" || !folderVisible(folder, input.userId)) throw new HubError("Not found", 404);
  if (folder.kind === "personal" && folder.owner_user_id !== input.userId) throw new HubError("Not found", 404);
  const patch: { name?: string; parent_id?: string | null; updated_at: string } = { updated_at: new Date().toISOString() };
  if (typeof input.name === "string") patch.name = cleanName(input.name);
  if (input.parentId !== undefined) {
    if (folder.kind === "personal" && !folder.parent_id) throw new HubError("Personal stays at the top", 400);
    const parentId = input.parentId;
    if (parentId) {
      const parent = await loadFolder(input.workspaceId, parentId);
      if (!parent || !folderVisible(parent, input.userId)) throw new HubError("Not found", 404);
      if (folder.kind === "personal" && parent.owner_user_id !== input.userId) throw new HubError("A personal folder stays inside Personal", 400);
      if (parent.kind === "design") throw new HubError("Folders cannot sit inside Design systems", 400);
      if (folder.kind === "shared" && parent.kind === "personal") throw new HubError("A shared folder cannot sit inside Personal", 400);
    }
    assertNoCycle(await foldersIn(input.workspaceId), folder.id, parentId);
    patch.parent_id = parentId;
  }
  const updated = await db.from("knowledge_folders").update(patch).eq("id", folder.id).eq("workspace_id", input.workspaceId).select("id, workspace_id, parent_id, name, owner_user_id, kind").single();
  if (updated.error || !updated.data) throw new HubError(updated.error?.message ?? "Could not update the folder", 500);
  return updated.data as FolderRow;
}

export async function deleteFolder(input: { userId: string; workspaceId: string; folderId: string; confirm?: boolean }): Promise<{ id: string; moved_documents: number; moved_folders: number }> {
  await requireMembership(input.userId, input.workspaceId);
  const folder = await loadFolder(input.workspaceId, input.folderId);
  if (!folder || folder.kind === "design" || !folderVisible(folder, input.userId)) throw new HubError("Not found", 404);
  if (folder.kind === "personal" && !folder.parent_id) throw new HubError("Personal stays. Move the documents out if you do not want them there.", 400);
  const folders = await foldersIn(input.workspaceId);
  const children = folders.filter((item) => item.parent_id === folder.id);
  const documents = await db.from("knowledge_documents").select("id").eq("workspace_id", input.workspaceId).eq("folder_id", folder.id);
  if (documents.error) throw new HubError(documents.error.message, 500);
  const docs = (documents.data ?? []) as { id: string }[];
  if ((children.length || docs.length) && !input.confirm) {
    throw new HubError(`This folder has ${docs.length} document${docs.length === 1 ? "" : "s"} and ${children.length} folder${children.length === 1 ? "" : "s"}. Move them up, then delete?`, 409);
  }
  const parentId = folder.parent_id;
  for (const child of children) {
    const moved = await db.from("knowledge_folders").update({ parent_id: parentId, updated_at: new Date().toISOString() }).eq("id", child.id).eq("workspace_id", input.workspaceId);
    if (moved.error) throw new HubError(moved.error.message, 500);
  }
  if (docs.length) {
    const moved = await db.from("knowledge_documents").update({ folder_id: parentId, updated_at: new Date().toISOString() }).eq("workspace_id", input.workspaceId).eq("folder_id", folder.id);
    if (moved.error) throw new HubError(moved.error.message, 500);
  }
  const removed = await db.from("knowledge_folders").delete().eq("id", folder.id).eq("workspace_id", input.workspaceId);
  if (removed.error) throw new HubError(removed.error.message, 500);
  return { id: folder.id, moved_documents: docs.length, moved_folders: children.length };
}

export async function moveDocument(input: { userId: string; workspaceId: string; documentId: string; folderId: string | null }): Promise<{ id: string; folder_id: string | null }> {
  await requireMembership(input.userId, input.workspaceId);
  const document = await db.from("knowledge_documents").select("id, folder_id, kind").eq("id", input.documentId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (document.error) throw new HubError(document.error.message, 500);
  const row = document.data as { id: string; folder_id?: string | null; kind?: string | null } | null;
  if (!row || row.kind === "general") throw new HubError("Not found", 404);
  if (row.folder_id) {
    const current = await loadFolder(input.workspaceId, row.folder_id);
    if (current && !folderVisible(current, input.userId)) throw new HubError("Not found", 404);
  }
  let folderId: string | null = null;
  if (input.folderId) {
    const target = await loadFolder(input.workspaceId, input.folderId);
    if (!target) throw new HubError("Not found", 404);
    if (target.kind === "design") throw new HubError("Design systems are not a place for documents", 400);
    if (!folderVisible(target, input.userId)) throw new HubError("Not found", 404);
    folderId = target.id;
  }
  const updated = await db.from("knowledge_documents").update({ folder_id: folderId, updated_at: new Date().toISOString() }).eq("id", row.id).eq("workspace_id", input.workspaceId);
  if (updated.error) throw knowledgeWriteError(updated.error.message, "Could not move the document");
  return { id: row.id, folder_id: folderId };
}

async function loopOwnerId(workspaceId: string, agentId: string | null): Promise<string | null> {
  if (agentId) {
    const agent = await db.from("agents").select("owner_user_id, created_by").eq("id", agentId).eq("workspace_id", workspaceId).maybeSingle();
    if (agent.error) throw new HubError(agent.error.message, 500);
    const owner = agent.data as { owner_user_id?: string | null; created_by?: string | null } | null;
    const id = owner?.owner_user_id || owner?.created_by || null;
    if (id) return id;
  }
  const member = await db.from("workspace_members").select("user_id").eq("workspace_id", workspaceId).eq("role", "owner").order("created_at").limit(1).maybeSingle();
  if (member.error) throw new HubError(member.error.message, 500);
  return (member.data as { user_id?: string } | null)?.user_id ?? null;
}

/** When a loop step with a destination finishes, save its written result as a knowledge document. */
export async function fileLoopStepDocument(
  loop: { id: string; workspace_id: string; name: string },
  step: { kind?: string | null; title?: string | null; agent_id?: string | null; document_destination?: string | null; document_folder_id?: string | null },
  task: { id: string; result_summary?: string | null },
): Promise<{ filed: boolean; folder_id: string | null; note: string | null }> {
  const destination = step.document_destination ?? "none";
  if (step.kind === "approval" || destination === "none") return { filed: false, folder_id: null, note: null };
  const summary = task.result_summary?.trim() ?? "";
  if (!summary) return { filed: false, folder_id: null, note: null };
  const existing = await db.from("knowledge_documents").select("id").eq("workspace_id", loop.workspace_id).eq("source_task_id", task.id).maybeSingle();
  if (existing.error) throw new HubError(existing.error.message, 500);
  if (existing.data) return { filed: false, folder_id: null, note: null };
  let folderId: string | null = null;
  let note: string | null = null;
  if (destination === "personal") {
    const owner = await loopOwnerId(loop.workspace_id, step.agent_id ?? null);
    folderId = owner ? await ensurePersonalFolder(loop.workspace_id, owner) : null;
    if (!folderId) note = "No loop owner was found, so this was saved at the top.";
  } else if (destination === "folder") {
    if (step.document_folder_id) {
      const folder = await loadFolder(loop.workspace_id, step.document_folder_id);
      if (folder && folder.kind === "shared") folderId = folder.id;
      if (folder && folder.kind === "design") note = "Design systems are not a place for documents, so this was saved at the top.";
    }
    if (!folderId && !note) note = "The chosen folder was removed, so this was saved at the top.";
  }
  const title = `${loop.name}: ${step.title?.trim() || "Step"}`.slice(0, 200);
  const owner = destination === "personal" ? await loopOwnerId(loop.workspace_id, step.agent_id ?? null) : null;
  await createKnowledge({
    workspaceId: loop.workspace_id,
    title,
    description: note ?? "",
    markdown: summary,
    summary: summary.slice(0, 500),
    source: "agent",
    agentId: step.agent_id ?? null,
    userId: owner,
    folderId,
    sourceTaskId: task.id,
    autoAccept: true,
  });
  return { filed: true, folder_id: folderId, note };
}

export async function folderForHeldStep(agentId: string, workspaceId: string): Promise<string | null> {
  const held = await db.from("tasks").select("id, loop_run_id, stage_index, assignee_agent_id").eq("workspace_id", workspaceId).eq("claimed_by", agentId).eq("status", "claimed");
  if (held.error) throw new HubError(held.error.message, 500);
  const tasks = ((held.data ?? []) as { loop_run_id?: string | null; stage_index?: number | null }[]).filter((task) => task.loop_run_id && task.stage_index != null);
  if (tasks.length !== 1) return null;
  const task = tasks[0];
  const run = await db.from("loop_runs").select("loop_id").eq("id", task.loop_run_id!).eq("workspace_id", workspaceId).maybeSingle();
  if (run.error) throw new HubError(run.error.message, 500);
  const loopId = (run.data as { loop_id?: string } | null)?.loop_id;
  if (!loopId) return null;
  const step = await db.from("loop_steps").select("kind, title, agent_id, document_destination, document_folder_id").eq("loop_id", loopId).eq("workspace_id", workspaceId).eq("position", task.stage_index!).maybeSingle();
  if (step.error) throw new HubError(step.error.message, 500);
  const row = step.data as { kind?: string; title?: string; agent_id?: string | null; document_destination?: string | null; document_folder_id?: string | null } | null;
  if (!row || (row.document_destination ?? "none") === "none") return null;
  const loop = await db.from("loops").select("id, name").eq("id", loopId).eq("workspace_id", workspaceId).maybeSingle();
  if (loop.error) throw new HubError(loop.error.message, 500);
  const loopRow = loop.data as { id: string; name: string } | null;
  if (!loopRow) return null;
  if (row.document_destination === "personal") {
    const owner = await loopOwnerId(workspaceId, row.agent_id ?? null);
    return owner ? ensurePersonalFolder(workspaceId, owner) : null;
  }
  if (row.document_destination === "folder" && row.document_folder_id) {
    const folder = await loadFolder(workspaceId, row.document_folder_id);
    if (folder && folder.kind === "shared") return folder.id;
  }
  return null;
}
