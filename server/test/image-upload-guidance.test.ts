import assert from "node:assert/strict";
import { test } from "node:test";
import { missingOutputMessage } from "../../shared/loop-output.js";
import { IMAGE_SELECT_UPLOAD_GUIDANCE, responseType } from "../../shared/response-types.js";
import { setDbForTests } from "../src/db.js";
import { claimTask } from "../src/hub.js";
import { tools } from "../src/tools.js";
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
