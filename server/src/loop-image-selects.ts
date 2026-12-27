import { createHash } from "node:crypto";
import { cleanInboxSummary } from "../../shared/inbox-summary.js";
import { IMAGE_CHUNK_MAX_INDEX } from "../../shared/response-types.js";
import { IMAGE_SELECT_MAX_BYTES, assertImageSelectBytes, type ChecklistImageType } from "./checklist-images.js";
import { listPickFromSpec } from "../../shared/list-select.js";
import { asKind, normalizeSpec } from "../../shared/loop-output.js";
import { db, HubError } from "./db.js";
import { createLoopUploadUrl, readLoopObject, removeLoopObject, signLoopObject, storeLoopObject } from "./loop-files.js";
import { assertCanDecideOutput } from "./step-reviewers.js";
import { requireMembership } from "./tenant.js";
import type { Agent, Task } from "./types.js";

export interface ImageSelectInput {
  text: string;
  alt?: string;
  content_base64?: string;
  media_type?: string;
  source_url?: string;
  file_id?: string;
}

export interface ImageUploadSlot {
  id: string;
  upload_id: string;
  text: string;
  content_type: string;
  upload_url?: string;
  upload_token?: string;
  method?: "PUT";
}

/** Recommended raw size is 48–96 KB. A call may carry up to 384 KB, still under the 5 MB tool request. */
export const IMAGE_CHUNK_MAX_BYTES = 384 * 1024;
export const IMAGE_CHUNK_TARGET_BYTES = 64 * 1024;

/** PostgREST `bytea` hex: one backslash, then x, then lowercase hex. Postgres stores the decoded bytes. */
export function encodeBytea(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return `\\x${hex}`;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export interface ImageSelectView {
  id: string;
  text: string;
  url: string;
  alt: string;
  comment: string | null;
  status: "pending" | "approved" | "rework";
  selected: boolean;
  position: number;
}

interface StoredItem {
  id: string;
  workspace_id: string;
  loop_id: string | null;
  loop_run_id: string | null;
  task_id: string;
  round: number;
  position: number;
  text: string;
  image_path: string;
  content_type: string;
  alt_text: string;
  reviewer_comment: string | null;
  status: "pending" | "approved" | "rework";
  selected: boolean;
  image_ready: boolean;
}

function asItem(row: Record<string, unknown>): StoredItem {
  const status = row.status === "approved" || row.status === "rework" ? row.status : "pending";
  return {
    id: String(row.id),
    workspace_id: String(row.workspace_id),
    loop_id: row.loop_id ? String(row.loop_id) : null,
    loop_run_id: row.loop_run_id ? String(row.loop_run_id) : null,
    task_id: String(row.task_id),
    round: Number(row.round ?? 1),
    position: Number(row.position ?? 0),
    text: String(row.text ?? ""),
    image_path: String(row.image_path ?? ""),
    content_type: String(row.content_type ?? ""),
    alt_text: String(row.alt_text ?? ""),
    reviewer_comment: typeof row.reviewer_comment === "string" && row.reviewer_comment.trim() ? row.reviewer_comment : null,
    status,
    selected: row.selected === true,
    image_ready: row.image_ready !== false,
  };
}

async function present(row: StoredItem): Promise<ImageSelectView> {
  return {
    id: row.id,
    text: row.text,
    url: await signLoopObject(row.image_path),
    alt: row.alt_text,
    comment: row.reviewer_comment,
    status: row.status,
    selected: row.selected,
    position: row.position,
  };
}

async function heldTask(agent: Agent, taskId: string): Promise<Task> {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const found = await db.from("tasks").select("*").eq("id", taskId).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  const task = found.data as Task | null;
  if (!task || task.claimed_by !== agent.id || task.status !== "claimed") {
    throw new HubError("You can send image selects only on the task you hold", 403);
  }
  return task;
}

async function rowsForTask(workspaceId: string, taskId: string): Promise<StoredItem[]> {
  const listed = await db.from("loop_image_selects").select("*").eq("workspace_id", workspaceId).eq("task_id", taskId).order("position");
  if (listed.error) throw new HubError(listed.error.message, 500);
  return ((listed.data ?? []) as Record<string, unknown>[]).map(asItem);
}

function latestRound(rows: StoredItem[]): StoredItem[] {
  const round = rows.reduce((max, row) => Math.max(max, row.round), 0);
  return rows.filter((row) => row.round === round).sort((left, right) => left.position - right.position);
}

function readyRows(rows: StoredItem[]): StoredItem[] {
  return latestRound(rows).filter((row) => row.image_ready);
}

export async function listTaskImageSelects(workspaceId: string, taskId: string): Promise<ImageSelectView[]> {
  const rows = readyRows(await rowsForTask(workspaceId, taskId));
  const shown = [];
  for (const row of rows) shown.push(await present(row));
  return shown;
}

export async function listImageSelectsForTasks(workspaceId: string, taskIds: string[]): Promise<Map<string, ImageSelectView[]>> {
  const grouped = new Map<string, ImageSelectView[]>();
  if (!taskIds.length) return grouped;
  const listed = await db.from("loop_image_selects").select("*").eq("workspace_id", workspaceId).in("task_id", taskIds).order("position");
  if (listed.error) throw new HubError(listed.error.message, 500);
  const byTask = new Map<string, StoredItem[]>();
  for (const row of ((listed.data ?? []) as Record<string, unknown>[]).map(asItem)) {
    byTask.set(row.task_id, [...(byTask.get(row.task_id) ?? []), row]);
  }
  for (const taskId of taskIds) {
    const shown = [];
    for (const row of readyRows(byTask.get(taskId) ?? [])) shown.push(await present(row));
    grouped.set(taskId, shown);
  }
  return grouped;
}

export async function imageSelectsForRun(workspaceId: string, runId: string): Promise<{ approved: ImageSelectView[]; feedback: ImageSelectView[] }> {
  const listed = await db.from("loop_image_selects").select("*").eq("workspace_id", workspaceId).eq("loop_run_id", runId).order("position");
  if (listed.error) throw new HubError(listed.error.message, 500);
  const approved: ImageSelectView[] = [];
  const feedback: ImageSelectView[] = [];
  for (const row of ((listed.data ?? []) as Record<string, unknown>[]).map(asItem)) {
    if (!row.image_ready) continue;
    if (row.status === "approved") approved.push(await present(row));
    if (row.status === "rework" && row.reviewer_comment) feedback.push(await present(row));
  }
  return { approved, feedback };
}

export async function approvedImageSelectsForRun(workspaceId: string, runId: string): Promise<ImageSelectView[]> {
  const listed = await db.from("loop_image_selects").select("*").eq("workspace_id", workspaceId).eq("loop_run_id", runId).eq("status", "approved").order("position");
  if (listed.error) throw new HubError(listed.error.message, 500);
  const shown = [];
  for (const row of ((listed.data ?? []) as Record<string, unknown>[]).map(asItem)) {
    if (!row.image_ready) continue;
    shown.push(await present(row));
  }
  return shown;
}

export async function imageSelectFeedbackForRun(workspaceId: string, runId: string): Promise<ImageSelectView[]> {
  const listed = await db.from("loop_image_selects").select("*").eq("workspace_id", workspaceId).eq("loop_run_id", runId).eq("status", "rework").order("position");
  if (listed.error) throw new HubError(listed.error.message, 500);
  const shown = [];
  for (const row of ((listed.data ?? []) as Record<string, unknown>[]).map(asItem)) {
    if (!row.image_ready || !row.reviewer_comment) continue;
    shown.push(await present(row));
  }
  return shown;
}

function readInboxSummary(value: unknown): string | null {
  try {
    return cleanInboxSummary(value);
  } catch (error) {
    throw new HubError(error instanceof Error ? error.message : "The inbox summary is not valid", 400);
  }
}

let imageFetch: typeof fetch = globalThis.fetch.bind(globalThis);

/** Tests pass a fake fetch so a public image URL never leaves the process. */
export function setImageFetchForTests(next: typeof fetch | null): void {
  imageFetch = next ?? globalThis.fetch.bind(globalThis);
}

function blockedImageHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host === "metadata.google.internal") return true;
  if (host === "::1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) return true;
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function publicImageUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new HubError("The image URL must be https.", 400);
  }
  if (url.protocol !== "https:" || url.username || url.password) throw new HubError("The image URL must be https.", 400);
  if (blockedImageHost(url.hostname)) throw new HubError("That image URL is not public.", 400);
  return url;
}

async function fetchPublicImage(value: string): Promise<{ bytes: Uint8Array; contentType: ChecklistImageType }> {
  const url = publicImageUrl(value);
  const response = await imageFetch(url.toString(), { redirect: "manual" });
  if (response.status >= 300 && response.status < 400) throw new HubError("The image URL must not redirect.", 400);
  if (!response.ok) throw new HubError("The image URL could not be downloaded.", 400);
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > IMAGE_SELECT_MAX_BYTES) throw new HubError("Images must be 15 MB or smaller.", 400);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const header = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const mediaType = header.startsWith("image/") ? header : guessImageType(bytes);
  if (!mediaType) throw new HubError("Use a PNG, JPEG, WebP, or GIF.", 400);
  const checked = assertImageSelectBytes(mediaType, bytes);
  return { bytes, contentType: checked.contentType };
}

function guessImageType(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";
  if (bytes.length >= 12 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return null;
}

async function deleteChunks(workspaceId: string, uploadId: string): Promise<void> {
  const removed = await db.from("image_upload_chunks").delete().eq("workspace_id", workspaceId).eq("upload_id", uploadId);
  if (removed.error) throw new HubError(removed.error.message, 500);
}

async function discardImageRows(workspaceId: string, rows: StoredItem[]): Promise<void> {
  for (const row of rows) {
    await deleteChunks(workspaceId, row.id);
    await removeLoopObject(row.image_path);
    const removed = await db.from("loop_image_selects").delete().eq("id", row.id).eq("workspace_id", workspaceId);
    if (removed.error) throw new HubError(removed.error.message, 500);
  }
}

function decodeChunk(base64: string): Uint8Array {
  if (!base64.trim()) throw new HubError("Chunk data must be base64.", 400);
  if (base64.length > Math.ceil((IMAGE_CHUNK_MAX_BYTES * 4) / 3) + 8) throw new HubError("Each chunk must be 384 KB or smaller.", 400);
  const bytes = Uint8Array.from(Buffer.from(base64, "base64"));
  if (bytes.byteLength < 1 || bytes.byteLength > IMAGE_CHUNK_MAX_BYTES) throw new HubError("Each chunk must be 384 KB or smaller.", 400);
  return bytes;
}

function decodeHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let index = 0; index < out.length; index += 1) out[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  return out;
}

/** Read a `bytea` value. PostgREST returns `\\x` plus hex. Uint8Array, ArrayBuffer, and number arrays are also accepted. */
export function chunkBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value) && value.every((item) => typeof item === "number")) return Uint8Array.from(value);
  if (typeof value === "string") {
    const trimmed = value.trim();
    const hex = trimmed.startsWith("\\x") || trimmed.startsWith("\\X") ? trimmed.slice(2) : null;
    if (hex !== null && hex.length % 2 === 0 && /^[0-9a-fA-F]*$/.test(hex)) return decodeHex(hex);
    return Uint8Array.from(Buffer.from(trimmed, "base64"));
  }
  if (value && typeof value === "object" && "data" in (value as { data?: unknown })) return chunkBytes((value as { data: unknown }).data);
  return new Uint8Array();
}

async function unreadyHeldUpload(agent: Agent, uploadId: string): Promise<StoredItem> {
  if (!agent.workspace_id) throw new HubError("Agent is not bound to a workspace", 403);
  const found = await db.from("loop_image_selects").select("*").eq("id", uploadId).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (found.error) throw new HubError(found.error.message, 500);
  if (!found.data) throw new HubError("That upload is not on a task you hold.", 404);
  const row = asItem(found.data as Record<string, unknown>);
  if (row.image_ready) throw new HubError("That image is already stored.", 409);
  await heldTask(agent, row.task_id);
  return row;
}

function decodeImageSelect(mediaType: string, base64: string): { bytes: Uint8Array; contentType: ChecklistImageType } {
  if (!base64.trim()) throw new HubError("Image contents must be base64.", 400);
  if (base64.length > Math.ceil((IMAGE_SELECT_MAX_BYTES * 4) / 3) + 8) throw new HubError("Images must be 15 MB or smaller. Upload the file instead of sending base64.", 400);
  const bytes = Uint8Array.from(Buffer.from(base64, "base64"));
  const checked = assertImageSelectBytes(mediaType, bytes);
  return { bytes, contentType: checked.contentType };
}

async function storeItems(agent: Agent, task: Task, items: ImageSelectInput[], loopId: string | null, inboxSummary: string | null, includeSignedUploadUrl: boolean) {
  if (!items.length) throw new HubError("An empty image select list is rejected.", 400);
  if (items.length > 12) throw new HubError("An image select list can have at most 12 items.", 400);
  const existing = await rowsForTask(agent.workspace_id!, task.id);
  const pending = existing.filter((row) => row.status === "pending");
  if (pending.length) await discardImageRows(agent.workspace_id!, pending);
  const kept = existing.filter((row) => row.status !== "pending");
  const nextRound = kept.length ? kept.reduce((max, row) => Math.max(max, row.round), 0) + 1 : 1;
  const stored: ImageSelectView[] = [];
  const uploads: ImageUploadSlot[] = [];
  for (let position = 0; position < items.length; position += 1) {
    const item = items[position];
    const text = item.text?.trim() ?? "";
    if (!text || text.length > 4000) throw new HubError(`Item ${position + 1} needs text of 1-4000 characters.`, 400);
    const sources = [Boolean(item.content_base64), Boolean(item.source_url?.trim())].filter(Boolean).length;
    if (sources > 1) throw new HubError(`Item ${position + 1} needs one image: an upload, a public URL, or a small base64 image.`, 400);
    const id = crypto.randomUUID();
    const path = `${agent.workspace_id}/image-selects/${task.id}/${id}`;
    let contentType = item.media_type || "image/jpeg";
    let ready = false;
    if (item.source_url?.trim()) {
      const fetched = await fetchPublicImage(item.source_url);
      contentType = fetched.contentType;
      await storeLoopObject(path, fetched.bytes, fetched.contentType);
      ready = true;
    } else if (item.content_base64) {
      if (!item.media_type) throw new HubError(`Item ${position + 1} needs a media type.`, 400);
      const image = decodeImageSelect(item.media_type, item.content_base64);
      contentType = image.contentType;
      await storeLoopObject(path, image.bytes, image.contentType);
      ready = true;
    } else {
      if (!item.media_type) throw new HubError(`Item ${position + 1} needs a media type so the chunked upload can start.`, 400);
      if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(item.media_type)) throw new HubError("Use a PNG, JPEG, WebP, or GIF.", 400);
      contentType = item.media_type;
    }
    const inserted = await db.from("loop_image_selects").insert({
      id,
      workspace_id: agent.workspace_id,
      loop_id: loopId,
      loop_run_id: task.loop_run_id,
      task_id: task.id,
      round: nextRound,
      position,
      text,
      image_path: path,
      content_type: contentType,
      alt_text: (item.alt ?? "").trim().slice(0, 300),
      status: "pending",
      selected: false,
      image_ready: ready,
    }).select("*").single();
    if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not save the image selects", 500);
    const row = asItem(inserted.data as Record<string, unknown>);
    if (ready) {
      stored.push(await present(row));
    } else {
      const slot: ImageUploadSlot = { id, upload_id: id, text, content_type: contentType };
      if (includeSignedUploadUrl) {
        const upload = await createLoopUploadUrl(path);
        slot.upload_url = upload.uploadUrl;
        slot.upload_token = upload.token;
        slot.method = "PUT";
      }
      uploads.push(slot);
    }
  }
  if (inboxSummary) {
    const noted = await db.from("tasks").update({ inbox_summary: inboxSummary }).eq("id", task.id).eq("workspace_id", agent.workspace_id);
    if (noted.error) throw new HubError(noted.error.message, 500);
  }
  return { task_id: task.id, stored: stored.length, items: stored, uploads, inbox_summary: inboxSummary };
}

export async function putLoopImageSelects(agent: Agent, input: { task_id: string; items: ImageSelectInput[]; inbox_summary?: string | null; include_signed_upload_url?: boolean }) {
  const task = await heldTask(agent, input.task_id);
  if (!task.loop_run_id) throw new HubError("This task is not a loop step. Send the items with put_task_image_selects.", 400);
  if (task.expected_output !== "image_selects") throw new HubError("You can send image selects only for the image selects step you hold", 403);
  const run = await db.from("loop_runs").select("loop_id").eq("id", task.loop_run_id).eq("workspace_id", agent.workspace_id).maybeSingle();
  if (run.error) throw new HubError(run.error.message, 500);
  const loopId = (run.data as { loop_id?: string } | null)?.loop_id ?? null;
  return storeItems(agent, task, input.items, loopId, readInboxSummary(input.inbox_summary), input.include_signed_upload_url === true);
}

export async function putTaskImageSelects(agent: Agent, input: { task_id: string; items: ImageSelectInput[]; inbox_summary?: string | null; include_signed_upload_url?: boolean }) {
  const task = await heldTask(agent, input.task_id);
  if (task.loop_run_id) throw new HubError("This is a loop step. Send the items with put_loop_image_selects.", 400);
  if (task.expected_output !== "image_selects") throw new HubError("You can send image selects only for the image selects task you hold", 403);
  return storeItems(agent, task, input.items, null, readInboxSummary(input.inbox_summary), input.include_signed_upload_url === true);
}

export async function beginImageUpload(agent: Agent, input: { task_id: string; text: string; media_type: string; alt?: string; include_signed_upload_url?: boolean; total_bytes?: number; sha256?: string }) {
  const task = await heldTask(agent, input.task_id);
  if (task.expected_output !== "image_selects") throw new HubError("You can send image selects only for the image selects step you hold", 403);
  if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(input.media_type)) throw new HubError("Use a PNG, JPEG, WebP, or GIF.", 400);
  const text = input.text.trim();
  if (!text || text.length > 4000) throw new HubError("Each item needs text of 1-4000 characters.", 400);
  const existing = await rowsForTask(agent.workspace_id!, task.id);
  const pending = existing.filter((row) => row.status === "pending");
  if (pending.length >= 12) throw new HubError("An image select list can have at most 12 items.", 400);
  const kept = existing.filter((row) => row.status !== "pending");
  const round = pending.length ? pending.reduce((max, row) => Math.max(max, row.round), 1) : (kept.length ? kept.reduce((max, row) => Math.max(max, row.round), 0) + 1 : 1);
  const position = pending.length ? pending.reduce((max, row) => Math.max(max, row.position), -1) + 1 : 0;
  let loopId: string | null = null;
  if (task.loop_run_id) {
    const run = await db.from("loop_runs").select("loop_id").eq("id", task.loop_run_id).eq("workspace_id", agent.workspace_id).maybeSingle();
    if (run.error) throw new HubError(run.error.message, 500);
    loopId = (run.data as { loop_id?: string } | null)?.loop_id ?? null;
  }
  const id = crypto.randomUUID();
  const path = `${agent.workspace_id}/image-selects/${task.id}/${id}`;
  const inserted = await db.from("loop_image_selects").insert({
    id,
    workspace_id: agent.workspace_id,
    loop_id: loopId,
    loop_run_id: task.loop_run_id,
    task_id: task.id,
    round,
    position,
    text,
    image_path: path,
    content_type: input.media_type,
    alt_text: (input.alt ?? "").trim().slice(0, 300),
    status: "pending",
    selected: false,
    image_ready: false,
  }).select("*").single();
  if (inserted.error || !inserted.data) throw new HubError(inserted.error?.message ?? "Could not start the upload", 500);
  const result: { upload_id: string; text: string; content_type: string; upload_url?: string; upload_token?: string; method?: "PUT"; expected_total_bytes?: number; expected_sha256?: string } = {
    upload_id: id,
    text,
    content_type: input.media_type,
  };
  if (input.include_signed_upload_url === true) {
    const upload = await createLoopUploadUrl(path);
    result.upload_url = upload.uploadUrl;
    result.upload_token = upload.token;
    result.method = "PUT";
  }
  if (input.total_bytes != null) result.expected_total_bytes = input.total_bytes;
  if (input.sha256) result.expected_sha256 = input.sha256.trim().toLowerCase();
  return result;
}

export async function appendImageChunk(agent: Agent, input: { upload_id: string; index: number; data_base64: string; sha256?: string }) {
  const row = await unreadyHeldUpload(agent, input.upload_id);
  if (!Number.isInteger(input.index) || input.index < 0 || input.index > IMAGE_CHUNK_MAX_INDEX) throw new HubError(`Chunk index must be 0 to ${IMAGE_CHUNK_MAX_INDEX}.`, 400);
  const bytes = decodeChunk(input.data_base64);
  const receivedHash = sha256Hex(bytes);
  if (input.sha256) {
    const expected = input.sha256.trim().toLowerCase();
    if (expected !== receivedHash) {
      throw new HubError(`Chunk ${input.index} does not match. Expected sha256 ${expected}. Received ${bytes.byteLength} bytes, sha256 ${receivedHash}.`, 400);
    }
  }
  const listed = await db.from("image_upload_chunks").select("chunk_index, byte_length").eq("workspace_id", agent.workspace_id).eq("upload_id", row.id);
  if (listed.error) throw new HubError(listed.error.message, 500);
  const existing = (listed.data ?? []) as { chunk_index: number; byte_length: number }[];
  const others = existing.filter((chunk) => chunk.chunk_index !== input.index).reduce((sum, chunk) => sum + Number(chunk.byte_length || 0), 0);
  if (others + bytes.byteLength > IMAGE_SELECT_MAX_BYTES) throw new HubError("Images must be 15 MB or smaller.", 400);
  const prior = existing.some((chunk) => chunk.chunk_index === input.index);
  const encoded = encodeBytea(bytes);
  const saved = prior
    ? await db.from("image_upload_chunks").update({ data: encoded, byte_length: bytes.byteLength }).eq("workspace_id", agent.workspace_id).eq("upload_id", row.id).eq("chunk_index", input.index)
    : await db.from("image_upload_chunks").insert({
      workspace_id: agent.workspace_id,
      upload_id: row.id,
      task_id: row.task_id,
      chunk_index: input.index,
      byte_length: bytes.byteLength,
      data: encoded,
    });
  if (saved.error) throw new HubError(saved.error.message, 500);
  const chunksStored = existing
    .filter((chunk) => chunk.chunk_index !== input.index)
    .concat([{ chunk_index: input.index, byte_length: bytes.byteLength }])
    .sort((left, right) => left.chunk_index - right.chunk_index)
    .map((chunk) => ({ index: chunk.chunk_index, bytes: Number(chunk.byte_length) }));
  return {
    upload_id: row.id,
    index: input.index,
    bytes: bytes.byteLength,
    bytes_received: bytes.byteLength,
    chunk_sha256: receivedHash,
    chunks_stored: chunksStored,
    total_bytes_so_far: others + bytes.byteLength,
    replaced: prior,
  };
}

export async function finishImageUpload(agent: Agent, input: { upload_id: string; total_bytes?: number; sha256?: string }) {
  const row = await unreadyHeldUpload(agent, input.upload_id);
  const listed = await db.from("image_upload_chunks").select("*").eq("workspace_id", agent.workspace_id).eq("upload_id", row.id);
  if (listed.error) throw new HubError(listed.error.message, 500);
  const chunks = ((listed.data ?? []) as { chunk_index: number; data: unknown; byte_length?: number }[]).slice().sort((left, right) => left.chunk_index - right.chunk_index);
  if (!chunks.length) throw new HubError("This upload has no chunks.", 400);
  const have = new Set(chunks.map((chunk) => chunk.chunk_index));
  const highest = chunks[chunks.length - 1]?.chunk_index ?? 0;
  const missing: number[] = [];
  for (let index = 0; index <= highest; index += 1) if (!have.has(index)) missing.push(index);
  if (missing.length) throw new HubError(`Missing chunk indexes: ${missing.join(", ")}.`, 400);
  const parts = chunks.map((chunk) => chunkBytes(chunk.data));
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  if (total > IMAGE_SELECT_MAX_BYTES) throw new HubError("Images must be 15 MB or smaller.", 400);
  if (input.total_bytes != null && input.total_bytes !== total) {
    throw new HubError(`Image size does not match. Expected ${input.total_bytes} bytes. Received ${total} bytes.`, 400);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  const receivedHash = sha256Hex(bytes);
  if (input.sha256) {
    const expected = input.sha256.trim().toLowerCase();
    if (expected !== receivedHash) {
      throw new HubError(`Image hash does not match. Expected ${input.total_bytes ?? "unspecified"} bytes, sha256 ${expected}. Received ${total} bytes, sha256 ${receivedHash}.`, 400);
    }
  }
  const checked = assertImageSelectBytes(row.content_type, bytes);
  await storeLoopObject(row.image_path, bytes, checked.contentType);
  const saved = await db.from("loop_image_selects").update({ image_ready: true, content_type: checked.contentType }).eq("id", row.id).eq("workspace_id", agent.workspace_id).select("*").single();
  if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not store the image", 500);
  await deleteChunks(agent.workspace_id!, row.id);
  return { upload_id: row.id, image_ready: true, bytes: total, bytes_received: total, sha256: receivedHash, item: await present(asItem(saved.data as Record<string, unknown>)) };
}

/** Drop unfinished images when the assistant releases the task or the lease ends. */
export async function discardUnreadyImageSelects(workspaceId: string, taskId: string): Promise<number> {
  const unready = (await rowsForTask(workspaceId, taskId)).filter((row) => !row.image_ready);
  await discardImageRows(workspaceId, unready);
  return unready.length;
}

/** Unfinished uploads whose task is no longer claimed, including after a lease expiry. */
export async function sweepUnreadyImageUploads(): Promise<number> {
  const listed = await db.from("loop_image_selects").select("id, workspace_id, task_id, image_ready").eq("image_ready", false);
  if (listed.error) throw new HubError(listed.error.message, 500);
  const rows = (listed.data ?? []) as { id: string; workspace_id: string; task_id: string }[];
  if (!rows.length) return 0;
  const taskIds = [...new Set(rows.map((row) => row.task_id))];
  const tasks = await db.from("tasks").select("id, status").in("id", taskIds);
  if (tasks.error) throw new HubError(tasks.error.message, 500);
  const claimed = new Set(((tasks.data ?? []) as { id: string; status?: string }[]).filter((task) => task.status === "claimed").map((task) => task.id));
  const staleTasks = [...new Map(rows.filter((row) => !claimed.has(row.task_id)).map((row) => [`${row.workspace_id}:${row.task_id}`, row])).values()];
  let removed = 0;
  for (const row of staleTasks) removed += await discardUnreadyImageSelects(row.workspace_id, row.task_id);
  return removed;
}

export async function confirmImageSelectUploads(agent: Agent, input: { task_id: string; item_ids: string[] }) {
  const task = await heldTask(agent, input.task_id);
  if (task.expected_output !== "image_selects") throw new HubError("You can confirm image selects only for the image selects step you hold", 403);
  if (!input.item_ids.length) throw new HubError("Name the images you uploaded.", 400);
  const rows = latestRound(await rowsForTask(agent.workspace_id!, task.id));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const confirmed: ImageSelectView[] = [];
  for (const itemId of input.item_ids) {
    const row = byId.get(itemId);
    if (!row) throw new HubError("That image is not on this step.", 404);
    if (row.image_ready) {
      confirmed.push(await present(row));
      continue;
    }
    const bytes = await readLoopObject(row.image_path);
    if (!bytes) throw new HubError("Send the image with append_image_chunk and finish_image_upload, or PUT it to the signed URL and confirm it.", 409);
    let checked: { contentType: ChecklistImageType };
    try {
      checked = assertImageSelectBytes(row.content_type, bytes);
    } catch (error) {
      await removeLoopObject(row.image_path);
      throw error;
    }
    const saved = await db.from("loop_image_selects").update({ image_ready: true, content_type: checked.contentType }).eq("id", row.id).eq("workspace_id", agent.workspace_id).select("*").single();
    if (saved.error || !saved.data) throw new HubError(saved.error?.message ?? "Could not confirm the image", 500);
    confirmed.push(await present(asItem(saved.data as Record<string, unknown>)));
  }
  return { task_id: task.id, confirmed: confirmed.length, items: confirmed };
}

export async function saveImageSelectComments(input: {
  userId: string;
  workspaceId: string;
  taskId: string;
  comments: { id: string; comment: string }[];
}): Promise<{ note: string; loopRunId: string; stepPosition: number; items: ImageSelectView[] }> {
  await requireMembership(input.userId, input.workspaceId);
  await assertCanDecideOutput(input.userId, input.workspaceId, input.taskId);
  const task = await db.from("tasks").select("id, loop_run_id, stage_index, workspace_id").eq("id", input.taskId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (task.error) throw new HubError(task.error.message, 500);
  const row = task.data as { id: string; loop_run_id: string | null; stage_index: number | null } | null;
  if (!row?.loop_run_id || row.stage_index == null) throw new HubError("This step is not part of a loop run", 409);
  const current = readyRows(await rowsForTask(input.workspaceId, input.taskId));
  if (!current.length) throw new HubError("This step has no image selects yet", 404);
  const byId = new Map(current.map((item) => [item.id, item]));
  const noted: { text: string; comment: string }[] = [];
  for (const comment of input.comments) {
    const item = byId.get(comment.id);
    const text = comment.comment?.trim() ?? "";
    if (!item || !text) continue;
    if (text.length > 2000) throw new HubError("Keep a comment to 2000 characters", 400);
    const saved = await db.from("loop_image_selects").update({ reviewer_comment: text, status: "rework" }).eq("id", item.id).eq("workspace_id", input.workspaceId);
    if (saved.error) throw new HubError(saved.error.message, 500);
    item.reviewer_comment = text;
    item.status = "rework";
    noted.push({ text: item.text, comment: text });
  }
  if (!noted.length) throw new HubError("Add a comment on at least one item before sending it back.", 400);
  const note = ["Rework the image selects.", ...noted.map((item, index) => `${index + 1}. ${item.text}\nComment: ${item.comment}`)].join("\n\n").slice(0, 8000);
  const items = [];
  for (const item of current) items.push(await present(item));
  return { note, loopRunId: row.loop_run_id, stepPosition: row.stage_index, items };
}

export async function approveImageSelects(input: { userId: string; workspaceId: string; taskId: string; selectedIds: string[] }): Promise<ImageSelectView[]> {
  await requireMembership(input.userId, input.workspaceId);
  await assertCanDecideOutput(input.userId, input.workspaceId, input.taskId);
  const current = readyRows(await rowsForTask(input.workspaceId, input.taskId));
  if (!current.length) throw new HubError("This step has no image selects yet", 404);
  const task = await db.from("tasks").select("expected_output, output_spec").eq("id", input.taskId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (task.error) throw new HubError(task.error.message, 500);
  const pick = listPickFromSpec(normalizeSpec(asKind((task.data as { expected_output?: string | null } | null)?.expected_output), (task.data as { output_spec?: unknown } | null)?.output_spec));
  if (pick === "vote") throw new HubError("This step is a vote. Rank the images instead of checking them.", 409);
  const chosen = new Set(input.selectedIds);
  if (![...chosen].some((id) => current.some((item) => item.id === id))) throw new HubError("Select at least one image to progress.", 400);
  if (pick === "single" && [...chosen].filter((id) => current.some((item) => item.id === id)).length !== 1) throw new HubError("This step allows one image.", 400);
  for (const item of current) {
    const picked = chosen.has(item.id);
    const saved = await db.from("loop_image_selects").update(picked ? { status: "approved", selected: true } : { selected: false }).eq("id", item.id).eq("workspace_id", input.workspaceId);
    if (saved.error) throw new HubError(saved.error.message, 500);
    if (picked) item.status = "approved";
    item.selected = picked;
  }
  const items = [];
  for (const item of current) items.push(await present(item));
  return items;
}

export async function assertImageSelectsApproved(workspaceId: string, taskId: string): Promise<void> {
  const current = readyRows(await rowsForTask(workspaceId, taskId));
  if (!current.length) throw new HubError("This step needs image selects. Send them with put_loop_image_selects. Send each image in pieces with append_image_chunk, and include the sha256 checksum on every piece. Only call release_task after a small test piece has failed.", 409);
  if (!current.some((item) => item.status === "approved" && item.selected)) throw new HubError("Select at least one image to progress.", 409);
  const task = await db.from("tasks").select("expected_output, output_spec").eq("id", taskId).eq("workspace_id", workspaceId).maybeSingle();
  if (task.error) throw new HubError(task.error.message, 500);
  const pick = listPickFromSpec(normalizeSpec(asKind((task.data as { expected_output?: string | null } | null)?.expected_output), (task.data as { output_spec?: unknown } | null)?.output_spec));
  if (pick === "single" && current.filter((item) => item.selected).length !== 1) throw new HubError("This step allows one image.", 409);
}
