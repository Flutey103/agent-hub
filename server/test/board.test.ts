import assert from "node:assert/strict";
import { after, test } from "node:test";
import { app } from "../src/app.js";
import { expireBoardLeases } from "../src/board.js";
import { setDbForTests } from "../src/db.js";
import { setLoopStorageForTests } from "../src/loop-files.js";
import { HubError } from "../src/db.js";
import * as hub from "../src/hub.js";
import { runTool, toolByName } from "../src/tools.js";
import type { Agent } from "../src/types.js";
import { completionEventsFromActivity, handedToAiTrend, summarizeBoardWeeks } from "../../shared/board-metrics.js";
import { MemoryDb } from "./memory-db.js";

const WS_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WS_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const AGENT_A = "33333333-3333-4333-8333-333333333333";
const AGENT_B = "44444444-4444-4444-8444-444444444444";
const QUEUE = "55555555-5555-4555-8555-555555555555";

function agent(id: string, workspaceId: string, createdBy: string | null, slug = "scanner"): Agent {
  return {
    id,
    slug,
    name: slug,
    provider: "other",
    model: null,
    mode: "connected",
    capabilities: ["editing"],
    system_prompt: null,
    is_active: true,
    workspace_id: workspaceId,
    created_by: createdBy,
    oauth_client_id: null,
    avatar_url: null,
    avatar_source: null,
    client_uri: null,
    logo_uri: null,
    website_url: null,
    connection_key: null,
  };
}

test("board weeks count created, handed to AI, and who finished the work", () => {
  const now = new Date(2026, 10, 29, 15, 0, 0);
  const monday = new Date(2026, 10, 23, 9, 0, 0);
  const lastMonday = new Date(2026, 10, 16, 9, 0, 0);
  const nextMonday = new Date(2026, 10, 30, 9, 0, 0);
  const summary = summarizeBoardWeeks(
    [
      { event: "created", created_at: monday.toISOString() },
      { event: "created", created_at: monday.toISOString() },
      { event: "assigned", created_at: new Date(2026, 10, 24, 9).toISOString() },
      { event: "agent_completed", created_at: new Date(2026, 10, 25, 9).toISOString() },
      { event: "human_completed", created_at: new Date(2026, 10, 26, 9).toISOString() },
      { event: "assigned", created_at: lastMonday.toISOString() },
      { event: "created", created_at: nextMonday.toISOString() },
    ],
    now,
  );
  assert.deepEqual(summary.thisWeek, { created: 2, assigned: 1, agentCompleted: 1, humanCompleted: 1 });
  assert.deepEqual(summary.lastWeek, { created: 0, assigned: 1, agentCompleted: 0, humanCompleted: 0 });
  assert.equal(handedToAiTrend(3, 1), "+2 tasks vs last week");
  assert.equal(handedToAiTrend(1, 1), "Same as last week");
  assert.equal(handedToAiTrend(0, 1), "−1 task vs last week");
  const withHub = summarizeBoardWeeks(
    [
      { event: "agent_completed", created_at: new Date(2026, 10, 25, 9).toISOString() },
      ...completionEventsFromActivity([
        { event: "completed", agent_id: "claude", created_at: new Date(2026, 10, 25, 10).toISOString() },
        { event: "completed", agent_id: null, created_at: new Date(2026, 10, 25, 11).toISOString() },
        { event: "claimed", agent_id: "claude", created_at: new Date(2026, 10, 25, 8).toISOString() },
      ]),
    ],
    now,
  );
  assert.equal(withHub.thisWeek.agentCompleted, 2);
  assert.equal(withHub.thisWeek.humanCompleted, 1);
});

test("scanning agents file one person's board and assigned agents finish it", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  const mine = agent(AGENT_A, WS_A, USER_A, "mail");
  const other = agent(AGENT_B, WS_A, USER_B, "other");
  const foreign = agent("77777777-7777-4777-8777-777777777777", WS_B, USER_B, "foreign");
  memory.rows("agents").push({ ...mine }, { ...other, is_active: true }, { ...foreign });
  memory.rows("workspace_members").push(
    { workspace_id: WS_A, user_id: USER_A, role: "owner" },
    { workspace_id: WS_A, user_id: USER_B, role: "member" },
    { workspace_id: WS_B, user_id: USER_B, role: "owner" },
  );
  memory.rows("tasks").push({
    id: QUEUE,
    workspace_id: WS_A,
    title: "Shared",
    brief: "queue work",
    status: "queued",
    claimed_by: null,
    is_human: false,
    assignee_capability: "editing",
    assignee_agent_id: null,
    input_artifact_ids: [],
    output_artifact_ids: [],
    priority: 1,
  });

  const tool = toolByName.get("add_board_task");
  assert.ok(tool);
  assert.match(tool.description, /Awaiting assignment/);
  assert.match(toolByName.get("list_my_tasks")?.description ?? "", /same claim and complete tools/);

  const added = (await runTool(mine, "add_board_task", {
    title: "Pay the gas bill",
    details: "Account 42 is due Friday",
    source: "email",
    source_ref: "https://mail.example/gas",
    due_at: "2026-12-04T15:00:00.000Z",
  })) as { id: string; created: boolean; status: string; dedupe_key: string };
  assert.equal(added.created, true);
  assert.equal(added.status, "queued");
  assert.equal(added.dedupe_key, "email:https://mail.example/gas");
  const again = (await runTool(mine, "add_board_task", {
    title: "Pay the gas bill again",
    source: "email",
    source_ref: "https://mail.example/gas",
  })) as { id: string; created: boolean; title: string };
  assert.equal(again.created, false);
  assert.equal(again.id, added.id);
  assert.equal(again.title, "Pay the gas bill");
  assert.equal(memory.rows("board_tasks").length, 0);
  assert.equal(memory.rows("tasks").find((row) => row.id === added.id)?.created_by, USER_A);
  assert.equal(memory.rows("activity").filter((row) => row.task_id === added.id && row.event === "created").length, 1);

  const forBea = (await runTool(other, "add_board_task", { title: "Bea's own task", source: "slack", source_ref: "m1" })) as { id: string };
  assert.equal(memory.rows("tasks").find((row) => row.id === forBea.id)?.created_by, USER_B);
  const departed = agent("66666666-6666-4666-8666-666666666666", WS_A, "99999999-9999-4999-8999-999999999999", "departed");
  await assert.rejects(
    () => runTool(departed, "add_board_task", { title: "For Ada", source: "slack", source_ref: "m2" }),
    (error: unknown) => error instanceof HubError && error.status === 403,
  );
  const orphan = agent("88888888-8888-4888-8888-888888888888", WS_A, null, "orphan");
  await assert.rejects(() => runTool(orphan, "add_board_task", { title: "Nobody", source: "other" }), (error: unknown) => error instanceof HubError && error.status === 403);
  const intruder = (await runTool(foreign, "add_board_task", { title: "Bea's bill", source: "teams", dedupe_key: "teams:1" })) as { id: string };
  assert.equal(memory.rows("tasks").find((row) => row.id === intruder.id)?.workspace_id, WS_B);
  assert.equal(memory.rows("tasks").find((row) => row.id === intruder.id)?.created_by, USER_B);

  const hidden = await hub.listMyTasks(mine);
  assert.deepEqual(hidden.map((task) => task.id), [QUEUE]);
  assert.equal(hidden[0]?.kind, "queue");

  memory.setUser({ id: USER_A, email: "ada@example.com" });
  const created = await app.request(`http://localhost/api/workspaces/${WS_A}/board`, {
    method: "POST",
    headers: { authorization: "Bearer session", "content-type": "application/json" },
    body: JSON.stringify({ title: "Send Stacey the questionnaire", details: "Cyber sec form", due_at: "2026-12-02" }),
  });
  assert.equal(created.status, 200);
  const createdBody = (await created.json()) as { task: { id: string; status: string; due_at: string } };
  assert.equal(createdBody.task.status, "queued");
  assert.equal(createdBody.task.due_at, "2026-12-02T00:00:00.000Z");

  const missing = await app.request(`http://localhost/api/workspaces/${WS_B}/board`, {
    method: "POST",
    headers: { authorization: "Bearer session", "content-type": "application/json" },
    body: JSON.stringify({ title: "Not my workspace" }),
  });
  assert.equal(missing.status, 404);

  const unsigned = await app.request(`http://localhost/api/workspaces/${WS_A}/board`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "No session" }),
  });
  assert.equal(unsigned.status, 401);

  const wrongAgent = await app.request(`http://localhost/api/workspaces/${WS_A}/board/${createdBody.task.id}/assign`, {
    method: "POST",
    headers: { authorization: "Bearer session", "content-type": "application/json" },
    body: JSON.stringify({ agent_id: AGENT_B }),
  });
  assert.equal(wrongAgent.status, 200);
  const waiting = (await wrongAgent.json()) as { task: { use_approval_status?: string; assignee_agent_id?: string | null } };
  assert.equal(waiting.task.use_approval_status, "pending");
  assert.equal(waiting.task.assignee_agent_id, null);

  const assigned = await app.request(`http://localhost/api/workspaces/${WS_A}/board/${createdBody.task.id}/assign`, {
    method: "POST",
    headers: { authorization: "Bearer session", "content-type": "application/json" },
    body: JSON.stringify({ agent_id: AGENT_A }),
  });
  assert.equal(assigned.status, 200);
  const assignedAgain = await app.request(`http://localhost/api/workspaces/${WS_A}/board/${createdBody.task.id}/assign`, {
    method: "POST",
    headers: { authorization: "Bearer session", "content-type": "application/json" },
    body: JSON.stringify({ agent_id: AGENT_A }),
  });
  assert.equal(assignedAgain.status, 200);
  assert.equal(memory.rows("activity").filter((row) => row.event === "assigned" && row.task_id === createdBody.task.id).length, 1);

  const listed = await hub.listMyTasks(mine);
  assert.deepEqual(
    listed.map((task) => task.id),
    [QUEUE, createdBody.task.id],
  );
  const boardItem = listed.find((task) => task.id === createdBody.task.id);
  assert.equal(boardItem?.kind, "queue");
  assert.equal(boardItem?.status, "queued");
  assert.equal(await hub.listMyTasks(other).then((tasks) => tasks.some((task) => task.id === createdBody.task.id)), false);
  assert.equal(memory.rows("activity").some((row) => row.task_id === createdBody.task.id && row.event === "created"), true);

  const claim = await hub.claimTask(mine, { task_id: createdBody.task.id, lease_minutes: 15 });
  assert.equal(claim.task.kind, "queue");
  assert.match(claim.instructions, /complete_task/);
  const held = await hub.listMyTasks(mine, { include_claimed: false });
  assert.equal(held.some((task) => task.id === createdBody.task.id), false);
  const open = await hub.listMyTasks(mine);
  assert.equal(open.find((task) => task.id === createdBody.task.id)?.status, "claimed");

  const queueClaim = await hub.claimTask(mine, { task_id: QUEUE });
  assert.equal(queueClaim.task.kind, "queue");
  assert.equal(memory.rows("tasks").find((row) => row.id === QUEUE)?.status, "claimed");

  const done = (await runTool(mine, "complete_task", { task_id: createdBody.task.id, summary: "Sent the questionnaire to Stacey." })) as {
    status: string;
  };
  assert.equal(done.status, "done");
  assert.equal(memory.rows("tasks").find((row) => row.id === createdBody.task.id)?.result_summary, "Sent the questionnaire to Stacey.");
  assert.equal(memory.rows("tasks").find((row) => row.id === createdBody.task.id)?.status, "done");
  assert.equal(memory.rows("handoff_notes").some((row) => row.task_id === createdBody.task.id), true);
  assert.equal(memory.rows("tool_calls").some((row) => row.task_id === createdBody.task.id), true);

  const second = (await runTool(mine, "add_board_task", { title: "Book the dentist", source: "slack", dedupe_key: "slack:dentist" })) as { id: string };
  await app.request(`http://localhost/api/workspaces/${WS_A}/board/${second.id}/assign`, {
    method: "POST",
    headers: { authorization: "Bearer session", "content-type": "application/json" },
    body: JSON.stringify({ agent_id: AGENT_A }),
  });
  await hub.claimTask(mine, { task_id: second.id });
  const released = await hub.releaseTask(mine, { task_id: second.id, reason: "Need the next run" });
  assert.equal(released.status, "queued");
  assert.equal(memory.rows("tasks").find((row) => row.id === second.id)?.assignee_agent_id, AGENT_A);
  assert.equal(memory.rows("tasks").find((row) => row.id === second.id)?.last_release_reason, "Need the next run");
  await hub.claimTask(mine, { task_id: second.id });
  const failed = (await runTool(mine, "complete_task", { task_id: second.id, summary: "The office was closed.", outcome: "failed" })) as { status: string };
  assert.equal(failed.status, "awaiting_human");
  assert.equal(memory.rows("tasks").find((row) => row.id === second.id)?.assignee_agent_id, AGENT_A);

  const human = await app.request(`http://localhost/api/workspaces/${WS_A}/board/${added.id}/complete`, {
    method: "POST",
    headers: { authorization: "Bearer session", "content-type": "application/json" },
    body: JSON.stringify({ result_note: "Paid it myself" }),
  });
  assert.equal(human.status, 200);
  assert.equal(memory.rows("tasks").find((row) => row.id === added.id)?.status, "done");
  assert.equal(memory.rows("tasks").find((row) => row.id === added.id)?.result_summary, "Paid it myself");
  assert.equal(memory.rows("tasks").find((row) => row.id === added.id)?.completed_by_agent_id ?? null, null);

  const third = (await runTool(mine, "add_board_task", { title: "Ignore the newsletter", source: "other", dedupe_key: "other:news" })) as { id: string };
  const dismissed = await app.request(`http://localhost/api/workspaces/${WS_A}/board/${third.id}/dismiss`, {
    method: "POST",
    headers: { authorization: "Bearer session", "content-type": "application/json" },
  });
  assert.equal(dismissed.status, 200);
  assert.equal(memory.rows("tasks").find((row) => row.id === third.id)?.status, "cancelled");
  const removed = await app.request(`http://localhost/api/workspaces/${WS_A}/board/${third.id}`, { method: "DELETE", headers: { authorization: "Bearer session" } });
  assert.equal(removed.status, 200);
  assert.equal(memory.rows("tasks").some((row) => row.id === third.id), false);

  const taken = await app.request(`http://localhost/api/workspaces/${WS_A}/board`, {
    method: "POST",
    headers: { authorization: "Bearer session", "content-type": "application/json" },
    body: JSON.stringify({ title: "Take this myself" }),
  });
  assert.equal(taken.status, 200);
  const takenBody = (await taken.json()) as { task: { id: string } };
  const assignedEvents = memory.rows("activity").filter((row) => row.event === "assigned").length;
  const both = await app.request(`http://localhost/api/workspaces/${WS_A}/board/${takenBody.task.id}/assign`, {
    method: "POST",
    headers: { authorization: "Bearer session", "content-type": "application/json" },
    body: JSON.stringify({ self: true, agent_id: AGENT_A }),
  });
  assert.equal(both.status, 400);
  const toMe = await app.request(`http://localhost/api/workspaces/${WS_A}/board/${takenBody.task.id}/assign`, {
    method: "POST",
    headers: { authorization: "Bearer session", "content-type": "application/json" },
    body: JSON.stringify({ self: true }),
  });
  assert.equal(toMe.status, 200);
  const mineTask = (await toMe.json()) as { task: { status: string; is_human: boolean; assignee_agent_id: string | null } };
  assert.equal(mineTask.task.status, "awaiting_human");
  assert.equal(mineTask.task.is_human, true);
  assert.equal(mineTask.task.assignee_agent_id, null);
  assert.equal(memory.rows("activity").filter((row) => row.event === "assigned").length, assignedEvents);
  assert.equal((await hub.listMyTasks(mine)).some((task) => task.id === takenBody.task.id), false);
  const doneByMe = await app.request(`http://localhost/api/workspaces/${WS_A}/board/${takenBody.task.id}/complete`, {
    method: "POST",
    headers: { authorization: "Bearer session", "content-type": "application/json" },
    body: JSON.stringify({ result_note: "I did it" }),
  });
  assert.equal(doneByMe.status, 200);
  assert.equal(memory.rows("tasks").find((row) => row.id === takenBody.task.id)?.status, "done");
  assert.equal(memory.rows("tasks").find((row) => row.id === takenBody.task.id)?.result_summary, "I did it");
  const handedOn = await app.request(`http://localhost/api/workspaces/${WS_A}/board`, {
    method: "POST",
    headers: { authorization: "Bearer session", "content-type": "application/json" },
    body: JSON.stringify({ title: "Then hand it over" }),
  });
  const handedBody = (await handedOn.json()) as { task: { id: string } };
  await app.request(`http://localhost/api/workspaces/${WS_A}/board/${handedBody.task.id}/assign`, {
    method: "POST",
    headers: { authorization: "Bearer session", "content-type": "application/json" },
    body: JSON.stringify({ self: true }),
  });
  const toAgent = await app.request(`http://localhost/api/workspaces/${WS_A}/board/${handedBody.task.id}/assign`, {
    method: "POST",
    headers: { authorization: "Bearer session", "content-type": "application/json" },
    body: JSON.stringify({ agent_id: AGENT_A }),
  });
  assert.equal(toAgent.status, 200);
  const agentTask = memory.rows("tasks").find((row) => row.id === handedBody.task.id);
  assert.equal(agentTask?.assignee_agent_id, AGENT_A);
  assert.equal(agentTask?.is_human, false);
  assert.equal(agentTask?.status, "queued");
  const cleared = await app.request(`http://localhost/api/workspaces/${WS_A}/board/${handedBody.task.id}/unassign`, {
    method: "POST",
    headers: { authorization: "Bearer session" },
  });
  assert.equal(cleared.status, 200);
  assert.equal(memory.rows("tasks").find((row) => row.id === handedBody.task.id)?.status, "queued");
  assert.equal(memory.rows("tasks").find((row) => row.id === handedBody.task.id)?.assignee_agent_id, null);
  assert.equal(memory.rows("tasks").find((row) => row.id === handedBody.task.id)?.is_human, false);

  memory.rows("board_tasks").push({
    id: "99999999-9999-4999-8999-999999999999",
    workspace_id: WS_A,
    owner_user_id: USER_A,
    title: "Stuck",
    details: "",
    status: "in_progress",
    assignee_agent_id: AGENT_A,
    claimed_by: AGENT_A,
    lease_expires_at: new Date(Date.now() - 60_000).toISOString(),
    claim_count: 1,
    source: "email",
  });
  assert.equal(await expireBoardLeases(), 1);
  assert.equal(memory.rows("board_tasks").find((row) => row.title === "Stuck")?.status, "assigned");
  const stuck = memory.rows("board_tasks").find((row) => row.title === "Stuck");
  if (stuck) {
    stuck.status = "in_progress";
    stuck.claimed_by = AGENT_A;
    stuck.lease_expires_at = new Date(Date.now() - 60_000).toISOString();
    stuck.claim_count = 2;
  }
  assert.equal(await expireBoardLeases(), 1);
  const returned = memory.rows("board_tasks").find((row) => row.title === "Stuck");
  assert.equal(returned?.status, "assigned");
  assert.equal(returned?.assignee_agent_id, AGENT_A);
  assert.equal(returned?.abandoned_count, 2);

  setLoopStorageForTests({
    async put() {},
    async sign(path) {
      return `https://files.example/${encodeURIComponent(path)}`;
    },
  });
  const loopId = "13131313-1313-4313-8313-131313131313";
  const loopFileId = "12121212-1212-4212-8212-121212121212";
  const foreignFileId = "16161616-1616-4616-8616-161616161616";
  memory.rows("loops").push({ id: loopId, workspace_id: WS_A, name: "Weekly" });
  memory.rows("loop_files").push({
    id: loopFileId,
    workspace_id: WS_A,
    loop_id: loopId,
    loop_run_id: "14141414-1414-4414-8414-141414141414",
    step_position: 0,
    name: "brief.md",
    content_type: "text/markdown",
    size_bytes: 12,
    storage_path: `${WS_A}/run/${loopFileId}/brief.md`,
    text_preview: "# Hello",
    created_by_agent: AGENT_A,
    created_at: "2026-11-29T12:00:00.000Z",
  });
  memory.rows("loop_files").push({
    id: foreignFileId,
    workspace_id: WS_B,
    loop_id: loopId,
    loop_run_id: "14141414-1414-4414-8414-141414141414",
    step_position: 0,
    name: "secret.md",
    content_type: "text/markdown",
    size_bytes: 6,
    storage_path: `${WS_B}/run/${foreignFileId}/secret.md`,
    text_preview: "secret",
    created_by_agent: null,
    created_at: "2026-11-29T12:00:00.000Z",
  });
  const owned = memory.rows("board_tasks").find((row) => row.workspace_id === WS_A && row.owner_user_id === USER_A);
  assert.ok(owned);
  const boardFileId = "15151515-1515-4515-8515-151515151515";
  memory.rows("board_files").push({
    id: boardFileId,
    workspace_id: WS_A,
    board_task_id: owned.id,
    name: "note.txt",
    content_type: "text/plain",
    size_bytes: 4,
    storage_path: `${WS_A}/board/${owned.id}/${boardFileId}/note.txt`,
    text_preview: "note",
    created_by_agent: AGENT_A,
    created_at: "2026-11-29T12:00:00.000Z",
  });

  memory.setUser({ id: USER_A, email: "ada@example.com" });
  const opened = await app.request(`http://localhost/api/workspaces/${WS_A}/files/${loopFileId}`, { headers: { authorization: "Bearer session" } });
  assert.equal(opened.status, 200);
  const openedBody = (await opened.json()) as { file: { name: string; text_preview: string; url: string; expires_at: string; loop_name: string; step_position: number; created_by_agent: { name: string } } };
  assert.equal(openedBody.file.name, "brief.md");
  assert.equal(openedBody.file.text_preview, "# Hello");
  assert.equal(openedBody.file.loop_name, "Weekly");
  assert.equal(openedBody.file.step_position, 0);
  assert.equal(openedBody.file.created_by_agent.name, "mail");
  assert.match(openedBody.file.url, /brief\.md/);
  assert.ok(openedBody.file.expires_at);
  const ownBoard = await app.request(`http://localhost/api/workspaces/${WS_A}/files/${boardFileId}`, { headers: { authorization: "Bearer session" } });
  assert.equal(ownBoard.status, 200);
  const fileList = await app.request(`http://localhost/api/workspaces/${WS_A}/board-tasks/${owned.id}/files`, { headers: { authorization: "Bearer session" } });
  assert.equal(fileList.status, 200);
  const fileListBody = (await fileList.json()) as { files: { id: string }[] };
  assert.equal(fileListBody.files.some((file) => file.id === boardFileId), true);

  memory.setUser({ id: USER_B, email: "bea@example.com" });
  const hiddenBoard = await app.request(`http://localhost/api/workspaces/${WS_A}/files/${boardFileId}`, { headers: { authorization: "Bearer session" } });
  assert.equal(hiddenBoard.status, 404);
  const hiddenList = await app.request(`http://localhost/api/workspaces/${WS_A}/board-tasks/${owned.id}/files`, { headers: { authorization: "Bearer session" } });
  assert.equal(hiddenList.status, 404);

  memory.setUser({ id: USER_A, email: "ada@example.com" });
  const otherWorkspace = await app.request(`http://localhost/api/workspaces/${WS_B}/files/${foreignFileId}`, { headers: { authorization: "Bearer session" } });
  assert.equal(otherWorkspace.status, 404);
  const missingFile = await app.request(`http://localhost/api/workspaces/${WS_A}/files/17171717-1717-4717-8717-171717171717`, { headers: { authorization: "Bearer session" } });
  assert.equal(missingFile.status, 404);
  const unsignedFile = await app.request(`http://localhost/api/workspaces/${WS_A}/files/${loopFileId}`);
  assert.equal(unsignedFile.status, 401);
  setLoopStorageForTests(null);
});

after(() => setDbForTests(null));
