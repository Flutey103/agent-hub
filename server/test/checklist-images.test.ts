import assert from "node:assert/strict";
import { test } from "node:test";
import { picksFromBrief } from "../../shared/loop-output.js";
import { CHECKLIST_IMAGE_MAX_BYTES, assertChecklistImageBytes, putChecklistItemImage, removeChecklistItemImage } from "../src/checklist-images.js";
import { HubError, setDbForTests } from "../src/db.js";
import * as hub from "../src/hub.js";
import { setLoopStorageForTests } from "../src/loop-files.js";
import { approveLoopApproval, putLoopChecklist, saveLoopSteps } from "../src/loops.js";
import { runTool } from "../src/tools.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";
const LOOP = "99999999-9999-4999-8999-999999999999";
const TASK = "88888888-8888-4888-8888-888888888888";
const RUN = "77777777-7777-4777-8777-777777777777";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const PNG_B64 = PNG.toString("base64");

function agent(id: string): Agent {
  return { id, workspace_id: WS, created_by: USER, is_active: true } as Agent;
}

test("checklist images accept PNG, JPEG, WebP, and GIF signatures, and reject SVG, the wrong type, and files over 5 MB", () => {
  const png = assertChecklistImageBytes("image/png", PNG);
  assert.equal(png.width, 1);
  assert.equal(png.height, 1);
  assert.doesNotThrow(() => assertChecklistImageBytes("image/jpeg", Uint8Array.from([0xff, 0xd8, 0xff, 0x00])));
  assert.doesNotThrow(() => assertChecklistImageBytes("image/gif", Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00])));
  const webp = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  assert.doesNotThrow(() => assertChecklistImageBytes("image/webp", webp));
  assert.throws(() => assertChecklistImageBytes("image/svg+xml", new TextEncoder().encode("<svg></svg>")), /SVG/);
  assert.throws(() => assertChecklistImageBytes("image/png", new TextEncoder().encode("<svg></svg>")), /not a PNG/);
  assert.throws(() => assertChecklistImageBytes("image/jpeg", PNG), /not a JPEG/);
  const huge = new Uint8Array(CHECKLIST_IMAGE_MAX_BYTES + 1);
  huge.set(PNG.subarray(0, 8));
  assert.throws(() => assertChecklistImageBytes("image/png", huge), /5 MB/);
});

test("only the assistant holding the current round can attach images, and picks carry them forward", async () => {
  const memory = new MemoryDb();
  const stored = new Map<string, Uint8Array>();
  setDbForTests(memory.client() as never);
  setLoopStorageForTests({
    async put(path, bytes) {
      stored.set(path, bytes);
    },
    async sign(path) {
      return `https://files.example/${encodeURIComponent(path)}`;
    },
    async get(path) {
      return stored.get(path) ?? null;
    },
    async remove(path) {
      stored.delete(path);
    },
  });
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
    memory.rows("agents").push({ id: AGENT, workspace_id: WS, is_active: true, created_by: USER });
    memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Posts", slug: "posts" });
    memory.rows("loop_runs").push({ id: RUN, workspace_id: WS, loop_id: LOOP, status: "running", started_at: "2026-12-04T00:00:00.000Z" });
    memory.rows("tasks").push({
      id: TASK,
      workspace_id: WS,
      title: "Pick",
      brief: "Expected output: a checklist.",
      status: "claimed",
      claimed_by: AGENT,
      is_human: false,
      loop_run_id: RUN,
      stage_index: 0,
      expected_output: "checklist",
      output_spec: { min_items: 1, max_items: 5, pick: "multi", allow_edits: true },
    });
    memory.rows("loop_steps").push({ id: "existing-review", workspace_id: WS, loop_id: LOOP, position: 9, kind: "approval", title: "Review" });
    await saveLoopSteps({
      userId: USER,
      workspaceId: WS,
      loopId: LOOP,
      steps: [
        { kind: "agent", title: "Pick", agent_id: AGENT, expected_output: "checklist", output_spec: { min_items: 1, max_items: 5, pick: "multi", allow_edits: true } },
        { kind: "approval", title: "Review" },
        { kind: "agent", title: "Write", agent_id: AGENT, expected_output: "brief" },
      ],
    });
    await assert.rejects(
      () => putLoopChecklist(agent(AGENT), {
        task_id: TASK,
        items: [{ id: "a", title: "Monday", images: Array.from({ length: 5 }, () => ({ content_base64: PNG_B64, media_type: "image/png", alt: "Too many" })) }],
      }),
      (error: unknown) => error instanceof HubError && /4 images/.test(error.message),
    );
    const file = (await runTool(agent(AGENT), "put_loop_file", {
      task_id: TASK,
      filename: "option.png",
      content_base64: PNG_B64,
      media_type: "image/png",
    })) as { id: string };
    const saved = await putLoopChecklist(agent(AGENT), {
      task_id: TASK,
      items: [
        { id: "a", title: "Monday launch", body: "Date first", images: [{ content_base64: PNG_B64, media_type: "image/png", alt: "Monday visual" }] },
        { id: "b", title: "Skip it", body: "No", images: [{ file_id: file.id, alt: "Uploaded option" }] },
      ],
    });
    assert.equal(saved.images, 2);
    assert.equal(memory.rows("loop_checklist_item_images").length, 2);
    const monday = memory.rows("loop_checklist_items").find((row) => row.agent_item_id === "a");
    assert.equal(memory.rows("loop_checklist_item_images").find((row) => row.item_id === monday?.id)?.width, 1);

    await assert.rejects(
      () => putChecklistItemImage(agent(OTHER), { task_id: TASK, item_id: "a", content_base64: PNG_B64, media_type: "image/png", alt: "No" }),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );
    memory.rows("loop_checklist_items").push({
      id: "earlier-item",
      workspace_id: WS,
      loop_run_id: RUN,
      task_id: TASK,
      round: 0,
      agent_item_id: "old",
      title: "Old",
      body: "",
    });
    memory.rows("loop_checklist_items").find((row) => row.id === "earlier-item")!.round = 1;
    const current = memory.rows("loop_checklist_items").find((row) => row.agent_item_id === "a");
    if (current) current.round = 2;
    memory.rows("loop_checklist_item_images").forEach((row) => {
      if (row.item_id === current?.id) row.round = 2;
    });
    await assert.rejects(
      () => putChecklistItemImage(agent(AGENT), { task_id: TASK, item_id: "old", content_base64: PNG_B64, media_type: "image/png" }),
      (error: unknown) => error instanceof HubError && /earlier round/.test(error.message),
    );
    if (current) current.round = 1;
    memory.rows("loop_checklist_items").splice(memory.rows("loop_checklist_items").findIndex((row) => row.id === "earlier-item"), 1);
    memory.rows("loop_checklist_item_images").forEach((row) => {
      if (row.item_id === current?.id) row.round = 1;
    });

    const added = await putChecklistItemImage(agent(AGENT), { task_id: TASK, item_id: "a", content_base64: PNG_B64, media_type: "image/png", alt: "Second frame" });
    assert.equal(added.count, 2);
    const imageId = String(memory.rows("loop_checklist_item_images").find((row) => row.alt_text === "Second frame")?.id);
    const removed = await removeChecklistItemImage(agent(AGENT), { task_id: TASK, image_id: imageId });
    assert.equal(removed.removed, imageId);
    assert.equal(memory.rows("loop_checklist_item_images").some((row) => row.id === imageId), false);

    memory.rows("loop_approvals").push({
      id: "appr-1",
      workspace_id: WS,
      loop_id: LOOP,
      loop_run_id: RUN,
      step_position: 1,
      previous_task_id: TASK,
      status: "open",
      summary: "Pick the posts.",
    });
    const task = memory.rows("tasks").find((row) => row.id === TASK);
    if (task) task.result_summary = "Pick the posts.";
    await approveLoopApproval({
      userId: USER,
      workspaceId: WS,
      approvalId: "appr-1",
      picks: [{ id: "a", selected: true, note: "Lead with the date" }, { id: "b", selected: false }],
    });
    const next = memory.rows("tasks").find((row) => row.id !== TASK && row.loop_run_id === RUN && row.status === "queued");
    const brief = String(next?.brief ?? "");
    assert.match(brief, /Monday visual/);
    assert.match(brief, /Image: https:\/\/files\.example\//);
    assert.doesNotMatch(brief, /Uploaded option/);
    assert.equal(picksFromBrief(brief)[0]?.images?.[0]?.alt, "Monday visual");
    const listed = await hub.listMyTasks(agent(AGENT));
    const preview = listed.find((row) => row.id === next?.id) as { previous_output?: { items?: { title: string; images?: { url: string; alt: string }[] }[] } } | undefined;
    assert.equal(preview?.previous_output?.items?.[0]?.images?.[0]?.alt, "Monday visual");
    assert.match(String(preview?.previous_output?.items?.[0]?.images?.[0]?.url), /^https:\/\/files\.example\//);
    const claim = await hub.claimTask(agent(AGENT), { task_id: String(next?.id) });
    const payload = claim.task as unknown as { previous_output: { items: { images: { url: string; alt: string }[] }[] } };
    assert.equal(payload.previous_output.items[0]?.images[0]?.alt, "Monday visual");
    assert.match(claim.instructions, /signed url/);
  } finally {
    setLoopStorageForTests(null);
    setDbForTests(null);
  }
});
