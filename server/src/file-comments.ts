/**
 * Comments pinned to a loop file or a board-task file.
 * Anchors are fractions of an image, a line range, or a PDF page.
 */
import { db, HubError } from "./db.js";
import { canSeeLoopFile, ownerIdForAgent } from "./task-audience.js";
import type { Agent } from "./types.js";

export type FileCommentViewer = { userId: string } | { agent: Agent };

export type FileAnchor =
  | { type: "file" }
  | { type: "point"; x: number; y: number }
  | { type: "region"; x: number; y: number; width: number; height: number }
  | { type: "lines"; start: number; end: number }
  | { type: "page"; page: number; x?: number; y?: number; width?: number; height?: number }
  | { type: "reply" };

export interface FileCommentRow {
  id: string;
  workspace_id: string;
  loop_file_id: string | null;
  board_file_id: string | null;
  parent_id: string | null;
  body: string;
  anchor: FileAnchor;
  created_by_user: string | null;
  created_by_agent: string | null;
  resolved_at: string | null;
  created_at: string;
}

function unit(value: unknown, label: string): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 1) throw new HubError(`${label} must be between 0 and 1`, 400);
  return n;
}

export function parseAnchor(raw: unknown, contentType: string): FileAnchor {
  const anchor = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : { type: "file" };
  const type = String(anchor.type ?? "file");
  if (type === "reply") return { type: "reply" };
  if (type === "file") return { type: "file" };
  const image = contentType.startsWith("image/");
  const text = contentType.startsWith("text/") || contentType === "application/json";
  const pdf = contentType === "application/pdf";
  if (type === "point" || type === "region") {
    if (!image && !pdf) throw new HubError("A point or region only fits an image or a PDF page", 400);
    const x = unit(anchor.x, "x");
    const y = unit(anchor.y, "y");
    if (type === "point") return { type: "point", x, y };
    const width = unit(anchor.width, "width");
    const height = unit(anchor.height, "height");
    return { type: "region", x, y, width, height };
  }
  if (type === "lines") {
    if (!text) throw new HubError("A line range only fits a text document", 400);
    const start = Math.floor(Number(anchor.start));
    const end = Math.floor(Number(anchor.end));
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < start) throw new HubError("Line range must start at line 1", 400);
    return { type: "lines", start, end };
  }
  if (type === "page") {
    if (!pdf) throw new HubError("A page anchor only fits a PDF", 400);
    const page = Math.floor(Number(anchor.page));
    if (!Number.isFinite(page) || page < 1) throw new HubError("PDF page must be 1 or more", 400);
    const located: FileAnchor = { type: "page", page };
    if (anchor.x !== undefined) {
      located.x = unit(anchor.x, "x");
      located.y = unit(anchor.y, "y");
      if (anchor.width !== undefined) {
        located.width = unit(anchor.width, "width");
        located.height = unit(anchor.height, "height");
      }
    }
    return located;
  }
  throw new HubError("Unknown comment anchor", 400);
}

async function viewerUserId(viewer: FileCommentViewer): Promise<string> {
  if ("userId" in viewer) return viewer.userId;
  return ownerIdForAgent(viewer.agent);
}

async function fileInWorkspace(workspaceId: string, fileId: string, viewer: FileCommentViewer): Promise<{ kind: "loop" | "board"; contentType: string }> {
  const userId = await viewerUserId(viewer);
  const loop = await db.from("loop_files").select("id, content_type, task_id, loop_id, created_by_agent").eq("id", fileId).eq("workspace_id", workspaceId).maybeSingle();
  if (loop.error) throw new HubError(loop.error.message, 500);
  if (loop.data) {
    const file = loop.data as { content_type: string; task_id?: string | null; loop_id?: string | null; created_by_agent?: string | null };
    if (!(await canSeeLoopFile(userId, workspaceId, file))) throw new HubError("Not found", 404);
    return { kind: "loop", contentType: file.content_type };
  }
  const board = await db.from("board_files").select("id, content_type, board_task_id").eq("id", fileId).eq("workspace_id", workspaceId).maybeSingle();
  if (board.error) throw new HubError(board.error.message, 500);
  if (board.data) {
    const file = board.data as { content_type: string; board_task_id?: string | null };
    const task = await db.from("board_tasks").select("owner_user_id").eq("id", file.board_task_id).eq("workspace_id", workspaceId).maybeSingle();
    if (task.error) throw new HubError(task.error.message, 500);
    const owner = task.data as { owner_user_id?: string } | null;
    if (!owner || owner.owner_user_id !== userId) throw new HubError("Not found", 404);
    return { kind: "board", contentType: file.content_type };
  }
  throw new HubError("Not found", 404);
}

function present(row: FileCommentRow) {
  return {
    id: row.id,
    file_id: row.loop_file_id ?? row.board_file_id,
    parent_id: row.parent_id,
    body: row.body,
    anchor: row.anchor,
    created_by_user: row.created_by_user,
    created_by_agent: row.created_by_agent,
    resolved_at: row.resolved_at,
    created_at: row.created_at,
    open: !row.parent_id && !row.resolved_at,
  };
}

export async function listFileComments(workspaceId: string, fileId: string, viewer: FileCommentViewer) {
  await fileInWorkspace(workspaceId, fileId, viewer);
  const result = await db
    .from("file_comments")
    .select("*")
    .eq("workspace_id", workspaceId)
    .or(`loop_file_id.eq.${fileId},board_file_id.eq.${fileId}`)
    .order("created_at");
  if (result.error) throw new HubError(result.error.message, 500);
  return ((result.data ?? []) as FileCommentRow[]).map(present);
}

export async function commentsForFiles(workspaceId: string, fileIds: string[]) {
  if (!fileIds.length) return [];
  const result = await db.from("file_comments").select("*").eq("workspace_id", workspaceId).in("loop_file_id", fileIds).order("created_at");
  if (result.error) throw new HubError(result.error.message, 500);
  return ((result.data ?? []) as FileCommentRow[]).map(present);
}

export async function addFileComment(input: {
  workspaceId: string;
  fileId: string;
  body: string;
  anchor?: unknown;
  userId?: string | null;
  agentId?: string | null;
  parentId?: string | null;
  viewer: FileCommentViewer;
}) {
  const file = await fileInWorkspace(input.workspaceId, input.fileId, input.viewer);
  const body = input.body.trim();
  if (body.length < 1 || body.length > 4000) throw new HubError("Comment must be 1-4000 characters", 400);
  let parent: FileCommentRow | null = null;
  if (input.parentId) {
    const found = await db.from("file_comments").select("*").eq("id", input.parentId).eq("workspace_id", input.workspaceId).maybeSingle();
    if (found.error) throw new HubError(found.error.message, 500);
    parent = (found.data as FileCommentRow | null) ?? null;
    if (!parent || (parent.loop_file_id ?? parent.board_file_id) !== input.fileId) throw new HubError("Not found", 404);
    if (parent.parent_id) throw new HubError("Reply to the original comment", 400);
  }
  const anchor = parent ? ({ type: "reply" } as const) : parseAnchor(input.anchor, file.contentType);
  const inserted = await db
    .from("file_comments")
    .insert({
      workspace_id: input.workspaceId,
      loop_file_id: file.kind === "loop" ? input.fileId : null,
      board_file_id: file.kind === "board" ? input.fileId : null,
      parent_id: parent?.id ?? null,
      body,
      anchor,
      created_by_user: input.userId ?? null,
      created_by_agent: input.agentId ?? null,
    })
    .select("*")
    .single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not save the comment", 500);
  return present(inserted.data as FileCommentRow);
}

export async function replyToComment(agent: Agent, commentId: string, body: string) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const found = await db.from("file_comments").select("*").eq("id", commentId).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const comment = found.data as FileCommentRow | null;
  if (!comment) throw new HubError("Not found", 404);
  const rootId = comment.parent_id ?? comment.id;
  return addFileComment({
    workspaceId: agent.workspace_id,
    fileId: (comment.loop_file_id ?? comment.board_file_id) as string,
    body,
    userId: null,
    agentId: agent.id,
    parentId: rootId,
    viewer: { agent },
  });
}

export async function setCommentResolved(workspaceId: string, commentId: string, resolved: boolean, viewer: FileCommentViewer, agentId?: string | null) {
  const found = await db.from("file_comments").select("*").eq("id", commentId).eq("workspace_id", workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const comment = found.data as FileCommentRow | null;
  if (!comment) throw new HubError("Not found", 404);
  await fileInWorkspace(workspaceId, (comment.loop_file_id ?? comment.board_file_id) as string, viewer);
  const rootId = comment.parent_id ?? comment.id;
  const updated = await db
    .from("file_comments")
    .update({ resolved_at: resolved ? new Date().toISOString() : null })
    .eq("id", rootId)
    .eq("workspace_id", workspaceId)
    .select("*")
    .single();
  if (updated.error || !updated.data) throw new HubError(updated.error?.message ?? "Could not update the comment", 500);
  return present(updated.data as FileCommentRow);
}

export async function agentAddFileComment(agent: Agent, fileId: string, body: string, anchor?: unknown) {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  return addFileComment({ workspaceId: agent.workspace_id, fileId, body, anchor, agentId: agent.id, viewer: { agent } });
}
