import assert from "node:assert/strict";
import { test } from "node:test";
import { IMAGE_SELECT_MAX_BYTES } from "../src/checklist-images.js";
import { HubError, setDbForTests } from "../src/db.js";
import { releaseTask } from "../src/hub.js";
import { IMAGE_CHUNK_MAX_INDEX } from "../../shared/response-types.js";
import { appendImageChunk, beginImageUpload, chunkBytes, encodeBytea, finishImageUpload, putLoopImageSelects, sha256Hex, sweepUnreadyImageUploads } from "../src/loop-image-selects.js";
import { setLoopStorageForTests } from "../src/loop-files.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "33333333-3333-4333-8333-333333333333";
const LOOP = "99999999-9999-4999-8999-999999999999";
const TASK = "88888888-8888-4888-8888-888888888888";
const RUN = "77777777-7777-4777-8777-777777777777";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const agent = { id: AGENT, workspace_id: WS, created_by: USER } as Agent;

function setup() {
  const files = new Map<string, Uint8Array>();
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  setLoopStorageForTests({
    put: async (path, bytes) => { files.set(path, bytes); },
    sign: async (path) => `https://files.example/${path}`,
    get: async (path) => files.get(path) ?? null,
    remove: async (path) => { files.delete(path); },
  });
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
  memory.rows("agents").push({ id: AGENT, workspace_id: WS, is_active: true, created_by: USER, owner_user_id: USER });
  memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Posts", slug: "posts", is_active: true, archived_at: null });
  memory.rows("loop_runs").push({ id: RUN, workspace_id: WS, loop_id: LOOP, status: "running", current_stage: 0 });
  memory.rows("loop_steps").push({ id: "step-1", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Posts", agent_id: AGENT, expected_output: "image_selects", completion_mode: "approval" });
  memory.rows("tasks").push({ id: TASK, workspace_id: WS, loop_run_id: RUN, stage_index: 0, status: "claimed", claimed_by: AGENT, expected_output: "image_selects", assignee_agent_id: AGENT });
  return { files, memory };
}

test("chunked upload stores the original bytes and rejects gaps, bad types, and oversized totals", async () => {
  const { files, memory } = setup();
  const original = Uint8Array.from(Buffer.from(PNG, "base64"));
  const mid = Math.ceil(original.byteLength / 2);
  const head = Buffer.from(original.slice(0, mid)).toString("base64");
  const tail = Buffer.from(original.slice(mid)).toString("base64");
  const opened = await putLoopImageSelects(agent, {
    task_id: TASK,
    items: [{ text: "Full photo", media_type: "image/png", alt: "Launch" }],
  });
  const uploadId = opened.uploads[0]?.upload_id ?? "";
  assert.equal(uploadId, opened.uploads[0]?.id);
  assert.equal(memory.rows("loop_image_selects")[0]?.image_ready, false);

  const replaced = await appendImageChunk(agent, { upload_id: uploadId, index: 0, data_base64: head });
  assert.equal(replaced.replaced, false);
  const again = await appendImageChunk(agent, { upload_id: uploadId, index: 0, data_base64: head });
  assert.equal(again.replaced, true);
  await appendImageChunk(agent, { upload_id: uploadId, index: 2, data_base64: tail });
  await assert.rejects(
    () => finishImageUpload(agent, { upload_id: uploadId }),
    (error: unknown) => error instanceof HubError && /Missing chunk indexes: 1/.test((error as Error).message),
  );
  const gap = memory.rows("image_upload_chunks").findIndex((row) => row.chunk_index === 2);
  memory.rows("image_upload_chunks").splice(gap, 1);
  await appendImageChunk(agent, { upload_id: uploadId, index: 1, data_base64: tail });
  const finished = await finishImageUpload(agent, { upload_id: uploadId });
  assert.equal(finished.image_ready, true);
  const storedPath = String(memory.rows("loop_image_selects")[0]?.image_path);
  const stored = files.get(storedPath);
  assert.ok(stored);
  assert.equal(Buffer.from(stored).equals(Buffer.from(original)), true);
  assert.equal(memory.rows("image_upload_chunks").length, 0);

  const begun = await beginImageUpload(agent, { task_id: TASK, text: "Second", media_type: "image/png" });
  await appendImageChunk(agent, { upload_id: begun.upload_id, index: 0, data_base64: Buffer.from("not-an-image").toString("base64") });
  await assert.rejects(
    () => finishImageUpload(agent, { upload_id: begun.upload_id }),
    (error: unknown) => error instanceof HubError && /not a PNG/.test((error as Error).message),
  );
  assert.equal(memory.rows("loop_image_selects").find((row) => row.id === begun.upload_id)?.image_ready, false);

  memory.rows("image_upload_chunks").push({
    workspace_id: WS,
    upload_id: begun.upload_id,
    task_id: TASK,
    chunk_index: 3,
    byte_length: IMAGE_SELECT_MAX_BYTES,
    data: new Uint8Array([1]),
  });
  await assert.rejects(
    () => appendImageChunk(agent, { upload_id: begun.upload_id, index: 4, data_base64: Buffer.from("ab").toString("base64") }),
    (error: unknown) => error instanceof HubError && /15 MB/.test((error as Error).message),
  );
});

test("releasing a task deletes unfinished image uploads and their chunks", async () => {
  const { memory } = setup();
  const opened = await putLoopImageSelects(agent, {
    task_id: TASK,
    items: [{ text: "Unfinished", media_type: "image/jpeg" }],
  });
  await appendImageChunk(agent, { upload_id: opened.uploads[0]!.upload_id, index: 0, data_base64: Buffer.from("abc").toString("base64") });
  assert.equal(memory.rows("image_upload_chunks").length, 1);
  await releaseTask(agent, { task_id: TASK, reason: "Could not finish the upload" });
  assert.equal(memory.rows("loop_image_selects").length, 0);
  assert.equal(memory.rows("image_upload_chunks").length, 0);
  assert.equal(memory.rows("tasks").find((row) => row.id === TASK)?.status, "queued");
});

test("a lease that is no longer claimed drops unfinished uploads, and a live claim keeps them", async () => {
  const { memory } = setup();
  const opened = await putLoopImageSelects(agent, {
    task_id: TASK,
    items: [{ text: "Waiting", media_type: "image/webp" }],
  });
  await appendImageChunk(agent, { upload_id: opened.uploads[0]!.upload_id, index: 0, data_base64: Buffer.from("abc").toString("base64") });
  assert.equal(await sweepUnreadyImageUploads(), 0);
  assert.equal(memory.rows("loop_image_selects").length, 1);
  memory.rows("tasks")[0]!.status = "queued";
  memory.rows("tasks")[0]!.claimed_by = null;
  assert.equal(await sweepUnreadyImageUploads(), 1);
  assert.equal(memory.rows("loop_image_selects").length, 0);
  assert.equal(memory.rows("image_upload_chunks").length, 0);
});

function wire(bytes: Uint8Array): string {
  return `\\x${Buffer.from(bytes).toString("hex")}`;
}

test("bytea hex from PostgREST round-trips for PNG, JPEG, WebP, and GIF, and hashes are checked", async () => {
  const png = Uint8Array.from(Buffer.from(PNG, "base64"));
  const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
  const gif = Uint8Array.from(Buffer.from("GIF89a"));
  const webp = Uint8Array.of(0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50);
  assert.deepEqual(chunkBytes(wire(png)), png);
  assert.deepEqual(chunkBytes(encodeBytea(jpeg)), jpeg);
  assert.deepEqual(chunkBytes(png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength)), png);
  assert.deepEqual(chunkBytes(Array.from(gif)), gif);

  const { files, memory } = setup();
  const plain = await putLoopImageSelects(agent, { task_id: TASK, items: [{ text: "Plain", media_type: "image/png" }] });
  assert.equal(plain.uploads[0]?.upload_url, undefined);
  assert.equal(plain.uploads[0]?.upload_token, undefined);
  assert.equal(plain.uploads[0]?.method, undefined);
  const opted = await putLoopImageSelects(agent, { task_id: TASK, include_signed_upload_url: true, items: [{ text: "Opt in", media_type: "image/png" }] });
  assert.equal(opted.uploads[0]?.method, "PUT");
  assert.match(opted.uploads[0]?.upload_url ?? "", /^https:\/\/upload\.example\//);
  assert.equal(opted.uploads[0]?.upload_token, "test-upload-token");

  const hash = sha256Hex(png);
  const sent = await appendImageChunk(agent, { upload_id: opted.uploads[0]!.upload_id, index: 0, data_base64: Buffer.from(png).toString("base64"), sha256: hash });
  assert.equal(sent.bytes_received, png.byteLength);
  assert.equal(sent.chunk_sha256, hash);
  assert.equal(sent.total_bytes_so_far, png.byteLength);
  assert.deepEqual(sent.chunks_stored, [{ index: 0, bytes: png.byteLength }]);
  assert.equal(memory.rows("image_upload_chunks")[0]?.data, wire(png));
  await assert.rejects(
    () => appendImageChunk(agent, { upload_id: opted.uploads[0]!.upload_id, index: 0, data_base64: Buffer.from(png).toString("base64"), sha256: "a".repeat(64) }),
    (error: unknown) => error instanceof HubError && /Expected sha256 a{64}/.test((error as Error).message) && /Received \d+ bytes, sha256/.test((error as Error).message),
  );
  memory.rows("image_upload_chunks")[0]!.data = wire(png);
  await assert.rejects(
    () => finishImageUpload(agent, { upload_id: opted.uploads[0]!.upload_id, total_bytes: png.byteLength + 1 }),
    (error: unknown) => error instanceof HubError && /Expected \d+ bytes/.test((error as Error).message) && /Received/.test((error as Error).message),
  );
  await assert.rejects(
    () => finishImageUpload(agent, { upload_id: opted.uploads[0]!.upload_id, sha256: "b".repeat(64) }),
    (error: unknown) => error instanceof HubError && /sha256 b{64}/.test((error as Error).message) && /Received/.test((error as Error).message),
  );
  const finished = await finishImageUpload(agent, { upload_id: opted.uploads[0]!.upload_id, total_bytes: png.byteLength, sha256: hash });
  assert.equal(finished.image_ready, true);
  assert.equal(Buffer.from(files.get(String(memory.rows("loop_image_selects").find((row) => row.id === opted.uploads[0]!.upload_id)?.image_path)) ?? []).equals(Buffer.from(png)), true);

  const formats: { type: string; bytes: Uint8Array }[] = [
    { type: "image/jpeg", bytes: jpeg },
    { type: "image/gif", bytes: gif },
    { type: "image/webp", bytes: webp },
  ];
  for (const format of formats) {
    const begun = await beginImageUpload(agent, { task_id: TASK, text: format.type, media_type: format.type });
    assert.equal(begun.upload_url, undefined);
    memory.rows("image_upload_chunks").push({
      workspace_id: WS,
      upload_id: begun.upload_id,
      task_id: TASK,
      chunk_index: 0,
      byte_length: format.bytes.byteLength,
      data: wire(format.bytes),
    });
    const done = await finishImageUpload(agent, { upload_id: begun.upload_id, total_bytes: format.bytes.byteLength, sha256: sha256Hex(format.bytes) });
    assert.equal(done.image_ready, true);
    const path = String(memory.rows("loop_image_selects").find((row) => row.id === begun.upload_id)?.image_path);
    assert.equal(Buffer.from(files.get(path) ?? []).equals(Buffer.from(format.bytes)), true);
  }
});

test("a piece index above the old 80-piece cap is accepted, and the new cap is enforced", async () => {
  setup();
  const opened = await putLoopImageSelects(agent, {
    task_id: TASK,
    items: [{ text: "Full photo", media_type: "image/png" }],
  });
  const uploadId = opened.uploads[0]?.upload_id ?? "";
  const piece = Buffer.from("abcd").toString("base64");
  const stored = await appendImageChunk(agent, { upload_id: uploadId, index: 80, data_base64: piece, sha256: sha256Hex(Buffer.from("abcd")) });
  assert.equal(stored.index, 80);
  await assert.rejects(
    () => appendImageChunk(agent, { upload_id: uploadId, index: IMAGE_CHUNK_MAX_INDEX + 1, data_base64: piece }),
    (error: unknown) => error instanceof HubError && new RegExp(`0 to ${IMAGE_CHUNK_MAX_INDEX}`).test((error as Error).message),
  );
});
