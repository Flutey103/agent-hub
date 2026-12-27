/**
 * Images attached to a checklist item. Bytes stay in the private loop-files bucket.
 * At most 4 images per item and 40 per run, 5 MB each. PNG, JPEG, WebP, and GIF only.
 */
import { createHash } from "node:crypto";
import { db, HubError } from "./db.js";
import { readLoopObject, removeLoopObject, signLoopObjects, storeLoopObject } from "./loop-files.js";
import { asKind } from "../../shared/loop-output.js";
import type { Agent, Task } from "./types.js";

export const CHECKLIST_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** Full-quality image selects. The checklist cap stays smaller. */
export const IMAGE_SELECT_MAX_BYTES = 15 * 1024 * 1024;
export const CHECKLIST_IMAGES_PER_ITEM = 4;
export const CHECKLIST_IMAGES_PER_RUN = 40;
export const CHECKLIST_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

export type ChecklistImageType = (typeof CHECKLIST_IMAGE_TYPES)[number];

export interface ChecklistImageInput {
  content_base64?: string;
  media_type?: string;
  file_id?: string;
  alt?: string;
}

export interface PreparedChecklistImage {
  bytes: Uint8Array | null;
  storagePath: string | null;
  loopFileId: string | null;
  contentType: ChecklistImageType;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  sha256: string;
  alt: string;
}

export interface SignedChecklistImage {
  id: string;
  url: string;
  alt: string;
  content_type: string;
  width: number | null;
  height: number | null;
}

interface ImageRow {
  id: string;
  workspace_id: string;
  loop_run_id: string;
  task_id: string;
  item_id: string;
  round: number;
  storage_path: string;
  content_type: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  alt_text: string;
  sort: number;
  sha256: string;
  loop_file_id: string | null;
  created_by_agent: string | null;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function u16(bytes: Uint8Array, offset: number, little: boolean): number {
  if (offset + 1 >= bytes.length) return 0;
  return little ? bytes[offset] + (bytes[offset + 1] << 8) : (bytes[offset] << 8) + bytes[offset + 1];
}

function u32(bytes: Uint8Array, offset: number): number {
  if (offset + 3 >= bytes.length) return 0;
  return (bytes[offset] << 24) + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3];
}

export function imageDimensions(contentType: string, bytes: Uint8Array): { width: number | null; height: number | null } {
  if (contentType === "image/png" && bytes.length >= 24) {
    return { width: u32(bytes, 16) || null, height: u32(bytes, 20) || null };
  }
  if (contentType === "image/gif" && bytes.length >= 10) {
    return { width: u16(bytes, 6, true) || null, height: u16(bytes, 8, true) || null };
  }
  if (contentType === "image/webp" && bytes.length >= 30 && bytes[12] === 0x56 && bytes[13] === 0x50 && bytes[14] === 0x38 && bytes[15] === 0x58) {
    const width = 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16);
    const height = 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16);
    return { width, height };
  }
  if (contentType === "image/jpeg") {
    let offset = 2;
    while (offset + 8 < bytes.length) {
      if (bytes[offset] !== 0xff) break;
      const marker = bytes[offset + 1];
      const size = u16(bytes, offset + 2, false);
      if (marker >= 0xc0 && marker <= 0xc3) {
        return { width: u16(bytes, offset + 7, false) || null, height: u16(bytes, offset + 5, false) || null };
      }
      if (size < 2) break;
      offset += 2 + size;
    }
  }
  return { width: null, height: null };
}

/** Type and signature only. The caller decides the size cap. */
export function sniffImage(mediaType: string, bytes: Uint8Array): { contentType: ChecklistImageType; width: number | null; height: number | null } {
  if (mediaType === "image/svg+xml" || mediaType.includes("svg")) throw new HubError("SVG images are not accepted.", 400);
  if (!CHECKLIST_IMAGE_TYPES.includes(mediaType as ChecklistImageType)) throw new HubError("Use a PNG, JPEG, WebP, or GIF.", 400);
  const png = bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  const jpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const gif = bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61;
  const webp = bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  const sniffed = png ? "image/png" : jpeg ? "image/jpeg" : gif ? "image/gif" : webp ? "image/webp" : null;
  if (sniffed !== mediaType) {
    if (mediaType === "image/png") throw new HubError("That file is not a PNG.", 400);
    if (mediaType === "image/jpeg") throw new HubError("That file is not a JPEG.", 400);
    if (mediaType === "image/webp") throw new HubError("That file is not a WebP.", 400);
    throw new HubError("That file is not a GIF.", 400);
  }
  return { contentType: mediaType, ...imageDimensions(mediaType, bytes) };
}

export function assertChecklistImageBytes(mediaType: string, bytes: Uint8Array): { contentType: ChecklistImageType; width: number | null; height: number | null } {
  if (bytes.byteLength < 1 || bytes.byteLength > CHECKLIST_IMAGE_MAX_BYTES) throw new HubError("Images must be 5 MB or smaller.", 400);
  return sniffImage(mediaType, bytes);
}

export function assertImageSelectBytes(mediaType: string, bytes: Uint8Array): { contentType: ChecklistImageType; width: number | null; height: number | null } {
  if (bytes.byteLength < 1 || bytes.byteLength > IMAGE_SELECT_MAX_BYTES) throw new HubError("Images must be 15 MB or smaller.", 400);
  return sniffImage(mediaType, bytes);
}

export function decodeChecklistImage(mediaType: string, base64: string): { bytes: Uint8Array; contentType: ChecklistImageType; width: number | null; height: number | null; sha256: string } {
  if (!base64.trim()) throw new HubError("Image contents must be base64.", 400);
  if (base64.length > Math.ceil((CHECKLIST_IMAGE_MAX_BYTES * 4) / 3) + 8) throw new HubError("Images must be 5 MB or smaller.", 400);
  const bytes = Uint8Array.from(Buffer.from(base64, "base64"));
  const checked = assertChecklistImageBytes(mediaType, bytes);
  return { bytes, ...checked, sha256: sha256(bytes) };
}

function cleanAlt(alt: string | undefined): string {
  return (alt ?? "").trim().slice(0, 300);
}

export async function heldChecklistTask(agent: Agent, taskId: string): Promise<Task> {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const found = await db.from("tasks").select("*").eq("id", taskId).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const task = found.data as Task | null;
  if (!task || task.claimed_by !== agent.id || task.status !== "claimed" || asKind(task.expected_output) !== "checklist" || !task.loop_run_id) {
    throw new HubError("You can change checklist images only on the checklist step you hold", 403);
  }
  return task;
}

async function currentRound(task: Task): Promise<number> {
  const loaded = await db.from("loop_checklist_items").select("round").eq("task_id", task.id).eq("workspace_id", task.workspace_id);
  if (loaded.error) throw new HubError(loaded.error.message, 500);
  return ((loaded.data ?? []) as { round: number }[]).reduce((max, item) => Math.max(max, item.round), 0);
}

export async function prepareChecklistImages(task: Task, images: ChecklistImageInput[]): Promise<PreparedChecklistImage[]> {
  if (images.length > CHECKLIST_IMAGES_PER_ITEM) throw new HubError(`An item can have at most ${CHECKLIST_IMAGES_PER_ITEM} images.`, 400);
  const prepared: PreparedChecklistImage[] = [];
  for (const image of images) {
    const hasBytes = Boolean(image.content_base64);
    const hasFile = Boolean(image.file_id);
    if (hasBytes === hasFile) throw new HubError("Pass image bytes or a file id, not both.", 400);
    if (image.file_id) {
      const found = await db.from("loop_files").select("id, content_type, size_bytes, storage_path, loop_run_id, task_id, workspace_id").eq("id", image.file_id).eq("workspace_id", task.workspace_id).maybeSingle();
      if (found.error) throw new HubError(found.error.message, 500);
      const file = found.data as { id: string; content_type: string; size_bytes: number; storage_path: string; loop_run_id: string; task_id: string } | null;
      if (!file || file.loop_run_id !== task.loop_run_id || file.task_id !== task.id) throw new HubError("That file is not on this step.", 400);
      if (file.size_bytes > CHECKLIST_IMAGE_MAX_BYTES) throw new HubError("Images must be 5 MB or smaller.", 400);
      const bytes = await readLoopObject(file.storage_path);
      if (!bytes) throw new HubError("That file is not an image.", 400);
      const checked = assertChecklistImageBytes(file.content_type, bytes);
      prepared.push({
        bytes: null,
        storagePath: file.storage_path,
        loopFileId: file.id,
        contentType: checked.contentType,
        sizeBytes: file.size_bytes,
        width: checked.width,
        height: checked.height,
        sha256: sha256(bytes),
        alt: cleanAlt(image.alt),
      });
      continue;
    }
    const decoded = decodeChecklistImage(String(image.media_type ?? ""), String(image.content_base64 ?? ""));
    prepared.push({
      bytes: decoded.bytes,
      storagePath: null,
      loopFileId: null,
      contentType: decoded.contentType,
      sizeBytes: decoded.bytes.byteLength,
      width: decoded.width,
      height: decoded.height,
      sha256: decoded.sha256,
      alt: cleanAlt(image.alt),
    });
  }
  return prepared;
}

async function imageRows(filters: { workspaceId: string; taskId?: string; round?: number; itemId?: string; runId?: string }): Promise<ImageRow[]> {
  let query = db.from("loop_checklist_item_images").select("*").eq("workspace_id", filters.workspaceId);
  if (filters.taskId) query = query.eq("task_id", filters.taskId);
  if (filters.round != null) query = query.eq("round", filters.round);
  if (filters.itemId) query = query.eq("item_id", filters.itemId);
  if (filters.runId) query = query.eq("loop_run_id", filters.runId);
  const loaded = await query;
  if (loaded.error) throw new HubError(loaded.error.message, 500);
  return (loaded.data ?? []) as ImageRow[];
}

export async function assertChecklistImageRoom(workspaceId: string, runId: string, taskId: string, round: number, adding: number): Promise<void> {
  const rows = await imageRows({ workspaceId, runId });
  const freeing = rows.filter((row) => row.task_id === taskId && row.round === round).length;
  if (rows.length - freeing + adding > CHECKLIST_IMAGES_PER_RUN) throw new HubError(`A run can have at most ${CHECKLIST_IMAGES_PER_RUN} checklist images.`, 400);
}

export async function discardChecklistImages(workspaceId: string, taskId: string, round: number): Promise<void> {
  const rows = await imageRows({ workspaceId, taskId, round });
  for (const row of rows) {
    if (!row.loop_file_id) await removeLoopObject(row.storage_path);
  }
  if (!rows.length) return;
  const removed = await db.from("loop_checklist_item_images").delete().eq("workspace_id", workspaceId).eq("task_id", taskId).eq("round", round);
  if (removed.error) throw new HubError(removed.error.message, 500);
}

async function assertRunRoom(runId: string, workspaceId: string, adding: number, freeing: number): Promise<void> {
  const rows = await imageRows({ workspaceId, runId });
  if (rows.length - freeing + adding > CHECKLIST_IMAGES_PER_RUN) throw new HubError(`A run can have at most ${CHECKLIST_IMAGES_PER_RUN} checklist images.`, 400);
}

export async function storePreparedImages(input: {
  workspaceId: string;
  runId: string;
  taskId: string;
  itemId: string;
  round: number;
  agentId: string;
  images: PreparedChecklistImage[];
  sortFrom?: number;
}): Promise<number> {
  let sort = input.sortFrom ?? 0;
  for (const image of input.images) {
    const id = crypto.randomUUID();
    const storagePath = image.storagePath ?? `${input.workspaceId}/${input.runId}/checklist/${input.itemId}/${id}`;
    if (image.bytes) await storeLoopObject(storagePath, image.bytes, image.contentType);
    const inserted = await db.from("loop_checklist_item_images").insert({
      id,
      workspace_id: input.workspaceId,
      loop_run_id: input.runId,
      task_id: input.taskId,
      item_id: input.itemId,
      round: input.round,
      storage_path: storagePath,
      content_type: image.contentType,
      size_bytes: image.sizeBytes,
      width: image.width,
      height: image.height,
      alt_text: image.alt,
      sort,
      sha256: image.sha256,
      loop_file_id: image.loopFileId,
      created_by_agent: input.agentId,
    });
    if (inserted.error) throw new HubError(inserted.error.message, 500);
    sort += 1;
  }
  return input.images.length;
}

async function itemOnCurrentRound(task: Task, itemId: string): Promise<{ id: string; round: number; agent_item_id: string }> {
  const round = await currentRound(task);
  if (!round) throw new HubError("Send the checklist before attaching an image.", 409);
  const loaded = await db.from("loop_checklist_items").select("id, round, agent_item_id").eq("task_id", task.id).eq("workspace_id", task.workspace_id);
  if (loaded.error) throw new HubError(loaded.error.message, 500);
  const items = (loaded.data ?? []) as { id: string; round: number; agent_item_id: string }[];
  const match = items.find((item) => item.id === itemId || item.agent_item_id === itemId);
  if (!match) throw new HubError("That checklist item is not on this step.", 404);
  if (match.round !== round) throw new HubError("That item is from an earlier round.", 409);
  return match;
}

export async function putChecklistItemImage(agent: Agent, input: { task_id: string; item_id: string; content_base64: string; media_type: string; alt?: string; mode?: "append" | "replace" }) {
  const task = await heldChecklistTask(agent, input.task_id);
  const item = await itemOnCurrentRound(task, input.item_id);
  const prepared = await prepareChecklistImages(task, [{ content_base64: input.content_base64, media_type: input.media_type, alt: input.alt }]);
  const existing = await imageRows({ workspaceId: task.workspace_id, itemId: item.id });
  const mode = input.mode === "replace" ? "replace" : "append";
  if (mode === "append" && existing.length >= CHECKLIST_IMAGES_PER_ITEM) throw new HubError(`An item can have at most ${CHECKLIST_IMAGES_PER_ITEM} images.`, 400);
  await assertRunRoom(task.loop_run_id!, task.workspace_id, 1, mode === "replace" ? existing.length : 0);
  const used = new Set(existing.map((row) => row.sort));
  const freeSort = [0, 1, 2, 3].find((sort) => !used.has(sort)) ?? 0;
  if (mode === "replace") {
    for (const row of existing) {
      if (!row.loop_file_id) await removeLoopObject(row.storage_path);
    }
    const removed = await db.from("loop_checklist_item_images").delete().eq("workspace_id", task.workspace_id).eq("item_id", item.id);
    if (removed.error) throw new HubError(removed.error.message, 500);
  }
  await storePreparedImages({
    workspaceId: task.workspace_id,
    runId: task.loop_run_id!,
    taskId: task.id,
    itemId: item.id,
    round: item.round,
    agentId: agent.id,
    images: prepared,
    sortFrom: mode === "replace" ? 0 : freeSort,
  });
  return { item_id: item.id, count: mode === "replace" ? 1 : existing.length + 1 };
}

export async function removeChecklistItemImage(agent: Agent, input: { task_id: string; image_id: string }) {
  const task = await heldChecklistTask(agent, input.task_id);
  const round = await currentRound(task);
  const loaded = await db.from("loop_checklist_item_images").select("*").eq("id", input.image_id).eq("workspace_id", task.workspace_id).maybeSingle();
  if (loaded.error) throw new HubError(loaded.error.message, 500);
  const image = loaded.data as ImageRow | null;
  if (!image || image.task_id !== task.id) throw new HubError("That image is not on this step.", 404);
  if (image.round !== round) throw new HubError("That item is from an earlier round.", 409);
  if (!image.loop_file_id) await removeLoopObject(image.storage_path);
  const removed = await db.from("loop_checklist_item_images").delete().eq("id", image.id).eq("workspace_id", task.workspace_id);
  if (removed.error) throw new HubError(removed.error.message, 500);
  return { removed: image.id };
}

export async function signedImagesByItem(workspaceId: string, itemIds: string[]): Promise<Map<string, SignedChecklistImage[]>> {
  const grouped = new Map<string, SignedChecklistImage[]>();
  if (!itemIds.length) return grouped;
  const loaded = await db.from("loop_checklist_item_images").select("*").eq("workspace_id", workspaceId).in("item_id", itemIds);
  if (loaded.error) throw new HubError(loaded.error.message, 500);
  const rows = ((loaded.data ?? []) as ImageRow[]).sort((left, right) => left.sort - right.sort);
  const urls = await signLoopObjects(rows.map((row) => row.storage_path));
  for (const row of rows) {
    const url = urls.get(row.storage_path);
    if (!url) continue;
    const list = grouped.get(row.item_id) ?? [];
    list.push({
      id: row.id,
      url,
      alt: row.alt_text,
      content_type: row.content_type,
      width: row.width,
      height: row.height,
    });
    grouped.set(row.item_id, list);
  }
  return grouped;
}

export async function checklistImagesView(workspaceId: string, taskId: string) {
  const found = await db.from("tasks").select("id, workspace_id, loop_run_id").eq("id", taskId).eq("workspace_id", workspaceId).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const task = found.data as { id: string; workspace_id: string; loop_run_id: string | null } | null;
  if (!task) throw new HubError("Not found", 404);
  const own = await db.from("loop_checklist_items").select("id, title, body, edited_title, edited_body, note, selected, round, created_at").eq("task_id", task.id).eq("workspace_id", workspaceId);
  if (own.error) throw new HubError(own.error.message, 500);
  const ownRows = (own.data ?? []) as { id: string; title: string; body: string; edited_title?: string | null; edited_body?: string | null; note?: string | null; selected?: boolean | null; round: number }[];
  const ownRound = ownRows.reduce((max, item) => Math.max(max, item.round), 0);
  const current = ownRows.filter((item) => item.round === ownRound);
  let pickedRows: { id: string; title: string; body: string; edited_title?: string | null; edited_body?: string | null; note?: string | null; task_id: string }[] = [];
  if (task.loop_run_id) {
    const picked = await db.from("loop_checklist_items").select("id, task_id, title, body, edited_title, edited_body, note, selected, created_at").eq("workspace_id", workspaceId).eq("loop_run_id", task.loop_run_id).eq("selected", true);
    if (picked.error) throw new HubError(picked.error.message, 500);
    pickedRows = ((picked.data ?? []) as { id: string; task_id: string; title: string; body: string; edited_title?: string | null; edited_body?: string | null; note?: string | null }[]).filter((item) => item.task_id !== task.id);
  }
  const signed = await signedImagesByItem(workspaceId, [...current, ...pickedRows].map((item) => item.id));
  const present = (item: { id: string; title: string; body: string; edited_title?: string | null; edited_body?: string | null; note?: string | null; selected?: boolean | null }) => ({
    id: item.id,
    title: item.edited_title?.trim() || item.title,
    body: item.edited_body?.trim() || item.body,
    note: item.note ?? null,
    selected: item.selected ?? null,
    images: (signed.get(item.id) ?? []).map((image) => ({ url: image.url, alt: image.alt, width: image.width, height: image.height })),
  });
  return { items: current.map(present), picked: pickedRows.map(present) };
}
