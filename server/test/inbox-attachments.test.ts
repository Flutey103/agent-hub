import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setDbForTests } from "../src/db.js";
import { setLoopStorageForTests } from "../src/loop-files.js";
import { readTaskOutput } from "../src/task-output.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const RUN = "77777777-7777-4777-8777-777777777777";
const AGENT_TASK = "88888888-8888-4888-8888-888888888888";
const OLD_TASK = "99999999-9999-4999-8999-999999999999";
const DELIVERY = "12121212-1212-4121-8121-121212121212";
const CHECK_TASK = "34343434-3434-4343-8343-343434343434";

test("a finished review delivery includes image selects, checklist images, and documents from the run", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  setLoopStorageForTests({ put: async () => {}, sign: async (path) => `https://files.example/${path}` });
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
    memory.rows("loops").push({ id: "loop-1", workspace_id: WS, name: "Launch posts", slug: "launch-posts" });
    memory.rows("loop_runs").push({ id: RUN, workspace_id: WS, loop_id: "loop-1", status: "done" });
    memory.rows("tasks").push(
      { id: OLD_TASK, workspace_id: WS, title: "Launch posts: first pass", status: "done", expected_output: "image_selects", is_human: false, result_summary: "First set.", loop_run_id: RUN, completed_at: "2026-12-23T10:00:00.000Z", created_at: "2026-12-23T09:00:00.000Z" },
      { id: AGENT_TASK, workspace_id: WS, title: "Launch posts: rework", status: "done", expected_output: "image_selects", is_human: false, result_summary: "Reworked set.", loop_run_id: RUN, completed_at: "2026-12-23T12:00:00.000Z", created_at: "2026-12-23T11:00:00.000Z" },
      { id: CHECK_TASK, workspace_id: WS, title: "Launch posts: checklist", status: "done", expected_output: "checklist", is_human: false, result_summary: "Picked notes.", loop_run_id: RUN, completed_at: "2026-12-23T12:30:00.000Z", created_at: "2026-12-23T12:10:00.000Z" },
      { id: DELIVERY, workspace_id: WS, title: "Launch posts: finished", status: "done", result_summary: "Two posts were included.", brief: "Finished.", loop_run_id: RUN, stage_index: 1, system_kind: "loop_delivery", completed_at: "2026-12-23T12:40:00.000Z", created_at: "2026-12-23T12:40:00.000Z" },
    );
    memory.rows("loop_image_selects").push(
      { id: "img-old", workspace_id: WS, loop_run_id: RUN, task_id: OLD_TASK, text: "Old hero", alt_text: "Old hero", image_path: "ws/old.png", image_ready: true, status: "rework", selected: false, round: 1, position: 0 },
      { id: "img-keep", workspace_id: WS, loop_run_id: RUN, task_id: AGENT_TASK, text: "Clinic note", alt_text: "Clinic note", image_path: "ws/keep.png", image_ready: true, status: "approved", selected: true, round: 1, position: 0 },
      { id: "img-skip", workspace_id: WS, loop_run_id: RUN, task_id: AGENT_TASK, text: "Hold pricing", alt_text: "Hold pricing", image_path: "ws/skip.png", image_ready: true, status: "approved", selected: false, round: 1, position: 1 },
    );
    memory.rows("loop_checklist_items").push(
      { id: "item-keep", workspace_id: WS, loop_run_id: RUN, task_id: CHECK_TASK, title: "Publish the clinic note", body: "Short post.", selected: true, round: 1, created_at: "2026-12-23T12:10:00.000Z" },
      { id: "item-skip", workspace_id: WS, loop_run_id: RUN, task_id: CHECK_TASK, title: "Skip the vendor recap", body: "Nothing new.", selected: false, round: 1, created_at: "2026-12-23T12:11:00.000Z" },
    );
    memory.rows("loop_checklist_item_images").push(
      { id: "cimg-1", workspace_id: WS, loop_run_id: RUN, task_id: CHECK_TASK, item_id: "item-keep", storage_path: "ws/clinic.png", content_type: "image/png", size_bytes: 1200, alt_text: "Clinic visual", sort: 0 },
    );
    memory.rows("loop_files").push(
      { id: "file-pdf", workspace_id: WS, loop_run_id: RUN, task_id: CHECK_TASK, name: "launch-brief.pdf", content_type: "application/pdf", size_bytes: 4800, step_position: 1, storage_path: "ws/launch-brief.pdf" },
    );

    const output = await readTaskOutput(USER, WS, DELIVERY);
    assert.equal(output.files.length, 1);
    assert.equal(output.files[0]?.name, "launch-brief.pdf");
    assert.match(output.files[0]?.url ?? "", /launch-brief\.pdf/);
    assert.equal(output.image_selects.length, 1);
    assert.equal(output.image_selects.some((item) => item.id === "img-old" || item.id === "img-skip"), false);
    assert.equal(output.image_selects.find((item) => item.id === "img-keep")?.selected, true);
    assert.match(output.image_selects[0]?.url ?? "", /keep\.png/);
    assert.equal(output.checklist.length, 1);
    assert.equal(output.checklist.find((item) => item.id === "item-keep")?.selected, true);
    assert.equal(output.checklist.some((item) => item.id === "item-skip"), false);
    assert.equal(output.checklist.find((item) => item.id === "item-keep")?.images[0]?.alt, "Clinic visual");
    assert.match(output.checklist.find((item) => item.id === "item-keep")?.images[0]?.url ?? "", /clinic\.png/);

    const inbox = readFileSync(new URL("../../web/src/pages/Inbox.tsx", import.meta.url), "utf8");
    const attachments = readFileSync(new URL("../../web/src/components/inbox-attachments.tsx", import.meta.url), "utf8");
    const files = readFileSync(new URL("../../web/src/components/output-files.tsx", import.meta.url), "utf8");
    assert.match(inbox, /InboxAttachments/);
    assert.match(inbox, /image_selects/);
    assert.match(inbox, /CollapsibleBlock/);
    assert.match(attachments, /Included/);
    assert.doesNotMatch(attachments, /Not included/);
    assert.match(attachments, /ChecklistThumbs/);
    assert.match(attachments, /CollapsibleText/);
    assert.match(files, /Download/);
    assert.match(files, /content_type\.startsWith\("image\/"\)/);
  } finally {
    setLoopStorageForTests(null);
    setDbForTests(null);
  }
});
