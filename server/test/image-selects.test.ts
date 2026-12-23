import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { needsHumanReview } from "../../shared/step-reviewers.js";
import { formatForcesApproval } from "../../shared/step-guide.js";
import { HubError, setDbForTests } from "../src/db.js";
import { IMAGE_SELECT_MAX_BYTES, assertImageSelectBytes } from "../src/checklist-images.js";
import { imageSelectCoveredByApproval } from "../src/inbox-mail.js";
import { approveImageSelects, approvedImageSelectsForRun, assertImageSelectsApproved, confirmImageSelectUploads, putLoopImageSelects, saveImageSelectComments, setImageFetchForTests } from "../src/loop-image-selects.js";
import { setLoopStorageForTests } from "../src/loop-files.js";
import { saveLoopSteps } from "../src/loops.js";
import { tools } from "../src/tools.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const AGENT = "33333333-3333-4333-8333-333333333333";
const LOOP = "99999999-9999-4999-8999-999999999999";
const TASK = "88888888-8888-4888-8888-888888888888";
const RUN = "77777777-7777-4777-8777-777777777777";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const agent = { id: AGENT, workspace_id: WS, created_by: USER } as Agent;

test("image selects force approval and a comment can be sent back", async () => {
  assert.equal(formatForcesApproval("image_selects"), true);
  assert.equal(needsHumanReview({ kind: "agent", expected_output: "image_selects", completion_mode: "read" }), true);
  assert.equal(tools.some((tool) => tool.name === "put_loop_image_selects"), true);
  assert.equal(tools.some((tool) => tool.name === "put_task_image_selects"), true);
  const guide = readFileSync(new URL("../../web/src/components/step-guide.tsx", import.meta.url), "utf8");
  const reasons = readFileSync(new URL("../../shared/step-guide.ts", import.meta.url), "utf8");
  assert.match(reasons, /Image selects always need review before anything happens with them/);
  assert.match(guide, /forcedActionReason/);
  assert.match(guide, /aria-disabled/);
  const sql = readFileSync(new URL("../../supabase/migrations/20261214201207_image_selects.sql", import.meta.url), "utf8");
  assert.match(sql, /loop_steps_image_selects_need_approval/);
  assert.match(sql, /loop_image_selects_member_select/);
  assert.doesNotMatch(sql, /update public.loops/i);

  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  setLoopStorageForTests({ put: async () => {}, sign: async (path) => `https://files.example/${path}` });
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" }, { workspace_id: WS, user_id: OTHER, role: "member" });
  memory.rows("agents").push({ id: AGENT, workspace_id: WS, is_active: true, created_by: USER, owner_user_id: USER });
  memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Posts", slug: "posts", is_active: true, archived_at: null });
  memory.rows("loop_runs").push({ id: RUN, workspace_id: WS, loop_id: LOOP, status: "running", current_stage: 0 });
  memory.rows("loop_steps").push({ id: "step-1", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Posts", agent_id: AGENT, expected_output: "image_selects", completion_mode: "approval" });
  memory.rows("tasks").push({ id: TASK, workspace_id: WS, loop_run_id: RUN, stage_index: 0, status: "claimed", claimed_by: AGENT, expected_output: "image_selects", assignee_agent_id: AGENT });

  await assert.rejects(
    () => saveLoopSteps({ userId: USER, workspaceId: WS, loopId: LOOP, steps: [{ kind: "agent", title: "Posts", agent_id: AGENT, expected_output: "image_selects", completion_mode: "read" }] }),
    (error: unknown) => error instanceof HubError && /approve/.test((error as Error).message),
  );

  const saved = await putLoopImageSelects(agent, {
    task_id: TASK,
    inbox_summary: "Three post ideas.",
    items: [{ text: "Monday launch", content_base64: PNG, media_type: "image/png", alt: "Launch" }],
  });
  assert.equal(saved.stored, 1);
  assert.equal(saved.items[0]?.text, "Monday launch");
  assert.match(saved.items[0]?.url ?? "", /files\.example/);
  const task = memory.rows("tasks").find((row) => row.id === TASK);
  task!.status = "done";
  await assert.rejects(
    () => saveImageSelectComments({ userId: OTHER, workspaceId: WS, taskId: TASK, comments: [{ id: saved.items[0]!.id, comment: "Crop tighter." }] }),
    (error: unknown) => error instanceof HubError && error.status === 403,
  );
  const rework = await saveImageSelectComments({ userId: USER, workspaceId: WS, taskId: TASK, comments: [{ id: saved.items[0]!.id, comment: "Crop tighter." }] });
  assert.match(rework.note, /Crop tighter/);
  assert.equal(rework.stepPosition, 0);
  assert.equal(memory.rows("loop_image_selects")[0]?.status, "rework");
  await assert.rejects(
    () => saveImageSelectComments({ userId: USER, workspaceId: WS, taskId: TASK, comments: [] }),
    (error: unknown) => error instanceof HubError && /at least one item/.test((error as Error).message),
  );
});

test("full images upload by signed URL, and only the checked ones progress", async () => {
  const loopTool = tools.find((tool) => tool.name === "put_loop_image_selects");
  const confirmTool = tools.find((tool) => tool.name === "confirm_image_select_uploads");
  assert.match(loopTool?.description ?? "", /upload_id/);
  assert.match(loopTool?.description ?? "", /15 MB/);
  assert.match(loopTool?.description ?? "", /does not resize/);
  assert.match(loopTool?.description ?? "", /sha256 checksum on every piece/);
  assert.match(loopTool?.description ?? "", /400 to 1,000 bytes/);
  assert.doesNotMatch(loopTool?.description ?? "", /48 to 96 KB pieces/);
  assert.match(confirmTool?.description ?? "", /not resized/);
  assert.throws(() => assertImageSelectBytes("image/png", new Uint8Array(IMAGE_SELECT_MAX_BYTES + 1)), /15 MB/);
  const picks = readFileSync(new URL("../../supabase/migrations/20261214214146_image_select_picks.sql", import.meta.url), "utf8");
  assert.match(picks, /add column if not exists selected/);
  assert.match(picks, /add column if not exists image_ready/);
  assert.equal(imageSelectCoveredByApproval({ id: TASK, expected_output: "image_selects" }, [{ previous_task_id: TASK }]), true);
  assert.equal(imageSelectCoveredByApproval({ id: TASK, expected_output: "brief" }, [{ previous_task_id: TASK }]), false);

  const files = new Map<string, Uint8Array>();
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  setLoopStorageForTests({
    put: async (path, bytes) => { files.set(path, bytes); },
    sign: async (path) => `https://files.example/${path}`,
    get: async (path) => files.get(path) ?? null,
    remove: async (path) => { files.delete(path); },
  });
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" }, { workspace_id: WS, user_id: OTHER, role: "member" });
  memory.rows("agents").push({ id: AGENT, workspace_id: WS, is_active: true, created_by: USER, owner_user_id: USER });
  memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Posts", slug: "posts", is_active: true, archived_at: null });
  memory.rows("loop_runs").push({ id: RUN, workspace_id: WS, loop_id: LOOP, status: "running", current_stage: 0 });
  memory.rows("loop_steps").push({ id: "step-1", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Posts", agent_id: AGENT, expected_output: "image_selects", completion_mode: "approval" });
  memory.rows("tasks").push({ id: TASK, workspace_id: WS, loop_run_id: RUN, stage_index: 0, status: "claimed", claimed_by: AGENT, expected_output: "image_selects", assignee_agent_id: AGENT });

  const opened = await putLoopImageSelects(agent, {
    task_id: TASK,
    include_signed_upload_url: true,
    items: [
      { text: "Keep", media_type: "image/png" },
      { text: "Drop", media_type: "image/png" },
    ],
  });
  assert.equal(opened.stored, 0);
  assert.equal(opened.uploads.length, 2);
  assert.equal(opened.uploads[0]?.method, "PUT");
  assert.match(opened.uploads[0]?.upload_token ?? "", /test-upload-token/);
  const original = Uint8Array.from(Buffer.from(PNG, "base64"));
  for (const slot of opened.uploads) {
    const path = (slot.upload_url ?? "").replace("https://upload.example/", "");
    files.set(path, original);
  }
  const confirmed = await confirmImageSelectUploads(agent, { task_id: TASK, item_ids: opened.uploads.map((slot) => slot.id) });
  assert.equal(confirmed.confirmed, 2);
  const stored = files.get((opened.uploads[0]?.upload_url ?? "").replace("https://upload.example/", ""));
  assert.equal(stored?.byteLength, original.byteLength);
  assert.equal(stored?.[0], original[0]);

  await assert.rejects(
    () => approveImageSelects({ userId: OTHER, workspaceId: WS, taskId: TASK, selectedIds: [opened.uploads[0]!.id] }),
    (error: unknown) => error instanceof HubError && error.status === 403,
  );
  await assert.rejects(
    () => approveImageSelects({ userId: USER, workspaceId: WS, taskId: TASK, selectedIds: [] }),
    (error: unknown) => error instanceof HubError && /at least one image/.test((error as Error).message),
  );
  const approved = await approveImageSelects({ userId: USER, workspaceId: WS, taskId: TASK, selectedIds: [opened.uploads[0]!.id] });
  assert.equal(approved.find((item) => item.text === "Keep")?.status, "approved");
  assert.equal(approved.find((item) => item.text === "Drop")?.selected, false);
  assert.equal(approved.find((item) => item.text === "Drop")?.status, "pending");
  await assertImageSelectsApproved(WS, TASK);
  const progressed = await approvedImageSelectsForRun(WS, RUN);
  assert.deepEqual(progressed.map((item) => item.text), ["Keep"]);

  const sent = await saveImageSelectComments({ userId: USER, workspaceId: WS, taskId: TASK, comments: [{ id: opened.uploads[1]!.id, comment: "Try again." }] });
  assert.match(sent.note, /Drop/);
  assert.match(sent.note, /Try again/);
  assert.equal(sent.note.includes("Keep"), false);

  setImageFetchForTests(async () => new Response(original, { status: 200, headers: { "content-type": "image/png" } }));
  const fetched = await putLoopImageSelects(agent, {
    task_id: TASK,
    items: [{ text: "Remote", source_url: "https://cdn.example/full.png" }],
  });
  assert.equal(fetched.stored, 1);
  assert.equal(fetched.uploads.length, 0);
  await assert.rejects(
    () => putLoopImageSelects(agent, { task_id: TASK, items: [{ text: "Local", source_url: "http://127.0.0.1/secret.png" }] }),
    (error: unknown) => error instanceof HubError && /not public|https/.test((error as Error).message),
  );
  setImageFetchForTests(null);
});
