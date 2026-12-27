/**
 * One file the signed-in person can open. The signed URL is minted here, on
 * each request, because the ones stored with a loop detail expire.
 */
import { db, HubError } from "./db.js";
import { SIGNED_URL_SECONDS, TEXT_PREVIEW_LIMIT, signLoopObject } from "./loop-files.js";
import { requireMembership } from "./tenant.js";
import { canSeeLoopFile } from "./task-audience.js";

interface StoredFile {
  id: string;
  name: string;
  content_type: string;
  size_bytes: number;
  storage_path: string;
  text_preview: string | null;
  created_by_agent: string | null;
  created_at: string | null;
  loop_id?: string | null;
  loop_run_id?: string | null;
  step_position?: number | null;
  board_task_id?: string | null;
}

export interface WorkspaceFile {
  id: string;
  name: string;
  content_type: string;
  size_bytes: number;
  text_preview: string | null;
  preview_truncated: boolean;
  created_at: string | null;
  created_by_agent: { id: string; name: string; slug: string } | null;
  url: string;
  expires_at: string;
  kind: "loop" | "board";
  loop_id: string | null;
  loop_name: string | null;
  loop_run_id: string | null;
  step_position: number | null;
  board_task_id: string | null;
  board_task_title: string | null;
}

async function agentOf(id: string | null, workspaceId: string): Promise<WorkspaceFile["created_by_agent"]> {
  if (!id) return null;
  const result = await db.from("agents").select("id, name, slug").eq("id", id).eq("workspace_id", workspaceId).maybeSingle();
  if (result.error) throw new HubError(result.error.message, 500);
  const agent = result.data as { id: string; name: string; slug: string } | null;
  return agent ? { id: agent.id, name: agent.name, slug: agent.slug } : null;
}

async function present(file: StoredFile, workspaceId: string, kind: "loop" | "board", extra: { loopName: string | null; boardTitle: string | null }): Promise<WorkspaceFile> {
  const preview = file.text_preview ?? null;
  return {
    id: file.id,
    name: file.name,
    content_type: file.content_type,
    size_bytes: file.size_bytes,
    text_preview: preview,
    preview_truncated: preview != null && preview.length >= TEXT_PREVIEW_LIMIT,
    created_at: file.created_at ?? null,
    created_by_agent: await agentOf(file.created_by_agent, workspaceId),
    url: await signLoopObject(file.storage_path),
    expires_at: new Date(Date.now() + SIGNED_URL_SECONDS * 1000).toISOString(),
    kind,
    loop_id: file.loop_id ?? null,
    loop_name: extra.loopName,
    loop_run_id: file.loop_run_id ?? null,
    step_position: file.step_position ?? null,
    board_task_id: file.board_task_id ?? null,
    board_task_title: extra.boardTitle,
  };
}

export async function getWorkspaceFile(userId: string, workspaceId: string, fileId: string): Promise<WorkspaceFile> {
  await requireMembership(userId, workspaceId);
  const loop = await db.from("loop_files").select("*").eq("id", fileId).eq("workspace_id", workspaceId).maybeSingle();
  if (loop.error) throw new HubError(loop.error.message, 500);
  if (loop.data) {
    const file = loop.data as StoredFile & { task_id?: string | null };
    if (!(await canSeeLoopFile(userId, workspaceId, file))) throw new HubError("Not found", 404);
    const named = file.loop_id
      ? await db.from("loops").select("name").eq("id", file.loop_id).eq("workspace_id", workspaceId).maybeSingle()
      : { data: null, error: null };
    if (named.error) throw new HubError(named.error.message, 500);
    return present(file, workspaceId, "loop", { loopName: (named.data as { name?: string } | null)?.name ?? null, boardTitle: null });
  }
  const board = await db.from("board_files").select("*").eq("id", fileId).eq("workspace_id", workspaceId).maybeSingle();
  if (board.error) throw new HubError(board.error.message, 500);
  if (!board.data) throw new HubError("Not found", 404);
  const file = board.data as StoredFile;
  const task = await db.from("board_tasks").select("owner_user_id, title").eq("id", file.board_task_id).eq("workspace_id", workspaceId).maybeSingle();
  if (task.error) throw new HubError(task.error.message, 500);
  const owner = task.data as { owner_user_id?: string; title?: string } | null;
  if (!owner || owner.owner_user_id !== userId) throw new HubError("Not found", 404);
  return present(file, workspaceId, "board", { loopName: null, boardTitle: owner.title ?? null });
}

/** Files on one personal task, for the person who owns it. */
export async function listBoardTaskFiles(userId: string, workspaceId: string, taskId: string) {
  await requireMembership(userId, workspaceId);
  const task = await db.from("board_tasks").select("owner_user_id").eq("id", taskId).eq("workspace_id", workspaceId).maybeSingle();
  if (task.error) throw new HubError(task.error.message, 500);
  const owner = task.data as { owner_user_id?: string } | null;
  if (!owner || owner.owner_user_id !== userId) throw new HubError("Not found", 404);
  const files = await db.from("board_files").select("id, name, content_type, size_bytes, created_at").eq("workspace_id", workspaceId).eq("board_task_id", taskId).order("created_at");
  if (files.error) throw new HubError(files.error.message, 500);
  return (files.data ?? []) as { id: string; name: string; content_type: string; size_bytes: number; created_at: string }[];
}
