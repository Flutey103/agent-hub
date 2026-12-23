import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { missingOutputMessage, withCurrentImageSelectBrief } from "../../shared/loop-output.js";
import { IMAGE_CHUNK_MAX_COUNT, IMAGE_CHUNK_MAX_INDEX, IMAGE_SELECT_UPLOAD_GUIDANCE, responseType } from "../../shared/response-types.js";
import { setDbForTests } from "../src/db.js";
import { claimTask, listMyTasks } from "../src/hub.js";
import { jsonSchemaFor, tools } from "../src/tools.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "33333333-3333-4333-8333-333333333333";
const LOOP = "99999999-9999-4999-8999-999999999999";
const TASK = "88888888-8888-4888-8888-888888888888";
const STANDALONE = "77777777-7777-4777-8777-777777777777";
const RUN = "66666666-6666-4666-8666-666666666666";

const GUIDANCE = [
  /append_image_chunk/,
  /sha256 checksum on every piece/,
  /48 to 96 KB/,
  /400 to 1,000 bytes/,
  /more pieces than the limit allows at the chosen piece size, use larger pieces/,
  /checksum mismatch, halve the size/,
  /few hundred bytes as a test/,
  /Never upload directly to a storage URL/,
  /don't ask for signed upload URLs/,
  /Earlier notes saying uploads or pieces fail are out of date/,
  /call complete_task/,
  /Only call release_task after a small test piece has failed/,
];

test("image select instructions tell agents how to send pieces from a script or by hand", () => {
  for (const pattern of GUIDANCE) assert.match(IMAGE_SELECT_UPLOAD_GUIDANCE, pattern);
  assert.match(responseType("image_selects").loopExpectation, /put_loop_image_selects/);
  assert.match(responseType("image_selects").loopExpectation, /384 KB/);
  assert.match(responseType("image_selects").loopExpectation, /15 MB/);
  assert.match(responseType("image_selects").taskExpectation, /put_task_image_selects/);
  assert.equal(responseType("image_selects").loopExpectation.includes(IMAGE_SELECT_UPLOAD_GUIDANCE), true);
  assert.equal(responseType("image_selects").taskExpectation.includes(IMAGE_SELECT_UPLOAD_GUIDANCE), true);
  assert.doesNotMatch(responseType("image_selects").loopExpectation, /Emit the base64 from code/);
  assert.match(missingOutputMessage("image_selects"), /put_loop_image_selects/);
  assert.match(missingOutputMessage("image_selects"), /small test piece has failed/);
  assert.doesNotMatch(missingOutputMessage("image_selects"), /or call release_task with a reason/);

  for (const name of ["put_loop_image_selects", "put_task_image_selects", "begin_image_upload", "append_image_chunk"]) {
    const description = tools.find((tool) => tool.name === name)?.description ?? "";
    assert.equal(description.includes(IMAGE_SELECT_UPLOAD_GUIDANCE), true, name);
    assert.match(description, /384 KB/);
  }
});

test("claiming an image selects step or task includes the upload guidance and does not steer toward put_loop_file", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
    memory.rows("agents").push({ id: AGENT, workspace_id: WS, is_active: true, created_by: USER, owner_user_id: USER, capabilities: [] });
    memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Posts", slug: "posts", is_active: true, archived_at: null });
    memory.rows("loop_runs").push({ id: RUN, workspace_id: WS, loop_id: LOOP, status: "running", current_stage: 0 });
    memory.rows("loop_steps").push({ id: "step-1", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Posts", agent_id: AGENT, expected_output: "image_selects", completion_mode: "approval" });
    memory.rows("tasks").push({
      id: TASK,
      workspace_id: WS,
      loop_run_id: RUN,
      stage_index: 0,
      status: "queued",
      expected_output: "image_selects",
      assignee_agent_id: AGENT,
      brief: "Send the launch images.",
      title: "Posts: Image selects",
      input_artifact_ids: [],
      output_artifact_ids: [],
    });
    memory.rows("tasks").push({
      id: STANDALONE,
      workspace_id: WS,
      status: "queued",
      expected_output: "image_selects",
      assignee_agent_id: AGENT,
      brief: "Send three product photos.",
      title: "Product photos",
      input_artifact_ids: [],
      output_artifact_ids: [],
    });
    const agent = { id: AGENT, workspace_id: WS, created_by: USER } as Agent;
    const loopClaim = await claimTask(agent, { task_id: TASK }) as { instructions: string };
    assert.match(loopClaim.instructions, /put_loop_image_selects/);
    assert.equal(loopClaim.instructions.includes(IMAGE_SELECT_UPLOAD_GUIDANCE), true);
    assert.doesNotMatch(loopClaim.instructions, /put_loop_file/);
    const taskClaim = await claimTask(agent, { task_id: STANDALONE }) as { instructions: string };
    assert.match(taskClaim.instructions, /put_task_image_selects/);
    assert.equal(taskClaim.instructions.includes(IMAGE_SELECT_UPLOAD_GUIDANCE), true);
    assert.doesNotMatch(taskClaim.instructions, /Call release_task with a reason if you cannot do it/);
  } finally {
    setDbForTests(null);
  }
});

test("a stored image selects brief is refreshed to the current expectation when claimed", async () => {
  const stale = "Expected output: image selects. Send them with put_loop_image_selects. The reply is an upload_id. Send the bytes with append_image_chunk in about 48 to 96 KB pieces, up to 384 KB, then finish_image_upload. Emit the base64 from code. Do not PUT to any host.";
  const refreshed = withCurrentImageSelectBrief(`Send the launch images.\n\n${stale}\n\nPrevious output: none.`, "image_selects", true);
  assert.equal(refreshed.includes(responseType("image_selects").loopExpectation), true);
  assert.doesNotMatch(refreshed, /48 to 96 KB pieces/);
  assert.doesNotMatch(refreshed, /Emit the base64 from code/);
  assert.match(refreshed, /Send the launch images/);
  assert.match(refreshed, /Previous output: none/);
  assert.equal(withCurrentImageSelectBrief("Write a brief.", "brief", true), "Write a brief.");

  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
    memory.rows("agents").push({ id: AGENT, workspace_id: WS, is_active: true, created_by: USER, owner_user_id: USER, capabilities: [] });
    memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Social Posts", slug: "social-posts", is_active: true, archived_at: null });
    memory.rows("loop_runs").push({ id: RUN, workspace_id: WS, loop_id: LOOP, status: "running", current_stage: 0, started_at: "2026-12-23T08:00:00.000Z" });
    memory.rows("loop_steps").push({ id: "step-1", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Image selects", agent_id: AGENT, expected_output: "image_selects", completion_mode: "approval" });
    memory.rows("tasks").push({
      id: TASK,
      workspace_id: WS,
      loop_run_id: RUN,
      stage_index: 0,
      status: "queued",
      expected_output: "image_selects",
      assignee_agent_id: AGENT,
      brief: `Send the launch images.\n\n${stale}`,
      title: "Social Posts: Image selects",
      input_artifact_ids: [],
      output_artifact_ids: [],
    });
    const agent = { id: AGENT, workspace_id: WS, created_by: USER } as Agent;
    const listed = await listMyTasks(agent) as { id: string; brief_preview: string; instructions: string }[];
    const preview = listed.find((item) => item.id === TASK);
    assert.equal(preview?.brief_preview.includes("48 to 96 KB pieces"), false);
    assert.equal(preview?.instructions.includes("48 to 96 KB pieces"), false);
    assert.equal((preview?.brief_preview ?? "").includes("Expected output: image selects."), true);
    const claimed = await claimTask(agent, { task_id: TASK }) as { task: { brief: string }; instructions: string };
    assert.equal(claimed.task.brief.includes(responseType("image_selects").loopExpectation), true);
    assert.doesNotMatch(claimed.task.brief, /48 to 96 KB pieces/);
    assert.doesNotMatch(claimed.task.brief, /Emit the base64 from code/);
    assert.equal(claimed.instructions.includes(IMAGE_SELECT_UPLOAD_GUIDANCE), true);
    assert.equal(memory.rows("tasks").find((row) => row.id === TASK)?.brief, `Send the launch images.\n\n${stale}`);
  } finally {
    setDbForTests(null);
  }
});

test("image pieces may use the raised index limit", () => {
  assert.equal(IMAGE_CHUNK_MAX_COUNT, 65536);
  assert.equal(IMAGE_CHUNK_MAX_INDEX, 65535);
  assert.equal(Math.ceil((15 * 1024 * 1024) / 240), IMAGE_CHUNK_MAX_COUNT);
  const schema = jsonSchemaFor(tools.find((tool) => tool.name === "append_image_chunk")!) as { properties?: { index?: { maximum?: number } } };
  assert.equal(schema.properties?.index?.maximum, IMAGE_CHUNK_MAX_INDEX);
  const sql = readFileSync(new URL("../../supabase/migrations/20261223121000_image_chunk_limit.sql", import.meta.url), "utf8");
  assert.match(sql, /chunk_index < 65536/);
  assert.doesNotMatch(sql, /chunk_index < 80/);
});
