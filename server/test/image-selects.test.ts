import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { needsHumanReview } from "../../shared/step-reviewers.js";
import { formatForcesApproval } from "../../shared/step-guide.js";
import { HubError, setDbForTests } from "../src/db.js";
import { putLoopImageSelects, saveImageSelectComments } from "../src/loop-image-selects.js";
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
