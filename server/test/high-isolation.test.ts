import assert from "node:assert/strict";
import { test } from "node:test";
import { HubError, setDbForTests } from "../src/db.js";
import { addFileComment, listFileComments } from "../src/file-comments.js";
import { claimTask, createTask, getArtifact, searchKnowledge } from "../src/hub.js";
import { approveLoopApproval, renameLoop, saveLoopSteps, saveTaskChecklistPicks, setLoopDesignSystem, setLoopPaused } from "../src/loops.js";
import { setLoopStorageForTests } from "../src/loop-files.js";
import { readTaskOutput } from "../src/task-output.js";
import { cancelHumanTask, dismissHumanTask, setTaskArchived } from "../src/task-requests.js";
import { getWorkspaceFile } from "../src/workspace-files.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const JORDAN = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
const JORDAN_AGENT = "33333333-3333-4333-8333-333333333333";
const SAM_AGENT = "44444444-4444-4444-8444-444444444444";
const TASK = "55555555-5555-4555-8555-555555555555";
const LOOP = "66666666-6666-4666-8666-666666666666";
const RUN = "77777777-7777-4777-8777-777777777777";
const FILE = "88888888-8888-4888-8888-888888888888";
const BOARD = "99999999-9999-4999-8999-999999999999";
const BOARD_FILE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01";
const ARTIFACT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function agent(id: string, owner: string, slug: string): Agent {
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
    workspace_id: WS,
    created_by: owner,
    owner_user_id: owner,
    oauth_client_id: null,
    avatar_url: null,
    avatar_source: null,
    client_uri: null,
    logo_uri: null,
    website_url: null,
    connection_key: null,
  };
}

function seed(memory: MemoryDb) {
  memory.rows("workspace_members").push(
    { workspace_id: WS, user_id: JORDAN, role: "owner" },
    { workspace_id: WS, user_id: SAM, role: "member" },
  );
  memory.rows("agents").push(
    { ...agent(JORDAN_AGENT, JORDAN, "jordan-bot"), is_active: true },
    { ...agent(SAM_AGENT, SAM, "sam-bot"), is_active: true },
  );
  memory.rows("loops").push({
    id: LOOP,
    workspace_id: WS,
    slug: "weekly",
    name: "Weekly",
    is_active: true,
    archived_at: null,
    created_by: JORDAN,
    schedule_kind: "manual",
  });
  memory.rows("loop_steps").push({
    id: "step-1",
    workspace_id: WS,
    loop_id: LOOP,
    position: 0,
    kind: "agent",
    title: "Write",
    instructions: "Do it",
    agent_id: JORDAN_AGENT,
  });
  memory.rows("loop_runs").push({ id: RUN, workspace_id: WS, loop_id: LOOP, status: "running" });
  memory.rows("tasks").push({
    id: TASK,
    workspace_id: WS,
    title: "Jordan private",
    brief: "Keep this private.",
    result_summary: "Secret output",
    status: "queued",
    is_human: false,
    assignee_agent_id: JORDAN_AGENT,
    created_by: JORDAN,
    owner_scope_user_id: JORDAN,
    loop_run_id: RUN,
    stage_index: 0,
    priority: 3,
    input_artifact_ids: [],
    output_artifact_ids: [],
    created_at: new Date().toISOString(),
  });
}

test("H-1: another member's assistant cannot claim an owner-scoped task", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("tasks")[0].assignee_agent_id = null;
    memory.rows("tasks")[0].loop_run_id = null;
    await assert.rejects(
      () => claimTask(agent(SAM_AGENT, SAM, "sam-bot"), { task_id: TASK }),
      (error: unknown) => error instanceof HubError && error.status === 409,
    );
    assert.equal(memory.rows("tasks")[0]?.status, "queued");
    const claimed = await claimTask(agent(JORDAN_AGENT, JORDAN, "jordan-bot"), { task_id: TASK });
    assert.equal(claimed.task.id, TASK);
  } finally {
    setDbForTests(null);
  }
});

test("H-2: artifacts, output, files, and search stay inside the task audience", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  setLoopStorageForTests({ put: async () => {}, sign: async (path) => `https://files.example/${path}` });
  try {
    seed(memory);
    memory.rows("artifacts").push(
      { id: ARTIFACT, workspace_id: WS, key: "jordan-secret", version: 1, title: "Secret", content: "salary band", kind: "markdown", task_id: TASK, created_by_agent: JORDAN_AGENT, created_at: new Date().toISOString() },
      { id: "shared-art", workspace_id: WS, key: "brand-voice", version: 1, title: "Voice", content: "shared voice", kind: "markdown", task_id: null, created_at: new Date().toISOString() },
    );
    memory.rows("facts").push(
      { id: "fact-private", workspace_id: WS, statement: "salary band is private", task_id: TASK, recorded_by: JORDAN_AGENT, created_at: new Date().toISOString() },
      { id: "fact-shared", workspace_id: WS, statement: "salary band is a phrase", task_id: null, created_at: new Date().toISOString() },
    );
    memory.rows("handoff_notes").push({ id: "note-1", workspace_id: WS, task_id: TASK, summary: "salary band handoff", created_at: new Date().toISOString() });
    memory.rows("loop_files").push({
      id: FILE,
      workspace_id: WS,
      loop_id: LOOP,
      loop_run_id: RUN,
      task_id: TASK,
      name: "secret.md",
      content_type: "text/markdown",
      size_bytes: 8,
      storage_path: "ws/secret.md",
      created_by_agent: JORDAN_AGENT,
    });

    const sam = agent(SAM_AGENT, SAM, "sam-bot");
    const jordan = agent(JORDAN_AGENT, JORDAN, "jordan-bot");
    await assert.rejects(() => getArtifact(sam, { id: ARTIFACT }), (error: unknown) => error instanceof HubError && error.status === 404);
    await assert.rejects(() => getArtifact(sam, { key: "jordan-secret" }), (error: unknown) => error instanceof HubError && error.status === 404);
    const own = await getArtifact(jordan, { key: "jordan-secret" });
    assert.equal(own.content, "salary band");
    const shared = await getArtifact(sam, { key: "brand-voice" });
    assert.equal(shared.content, "shared voice");

    const leaked = await searchKnowledge(sam, { query: "salary band" });
    assert.equal(leaked.artifacts.some((row) => row.key === "jordan-secret"), false);
    assert.equal(JSON.stringify(leaked).includes("salary band is private"), false);
    assert.equal(leaked.handoff_notes.length, 0);
    assert.equal(leaked.facts.some((row) => row.statement === "salary band is a phrase"), true);

    const owned = await searchKnowledge(jordan, { query: "salary band" });
    assert.equal(owned.artifacts.some((row) => row.key === "jordan-secret"), true);

    await assert.rejects(() => readTaskOutput(SAM, WS, TASK), (error: unknown) => error instanceof HubError && error.status === 404);
    const output = await readTaskOutput(JORDAN, WS, TASK);
    assert.equal(output.output, "Secret output");

    await assert.rejects(() => getWorkspaceFile(SAM, WS, FILE), (error: unknown) => error instanceof HubError && error.status === 404);
    const file = await getWorkspaceFile(JORDAN, WS, FILE);
    assert.equal(file.name, "secret.md");
  } finally {
    setLoopStorageForTests(null);
    setDbForTests(null);
  }
});

test("H-3: a member cannot mutate another person's loop or task", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    await assert.rejects(
      () => renameLoop({ userId: SAM, workspaceId: WS, loopId: LOOP, name: "Stolen" }),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );
    await assert.rejects(
      () => saveLoopSteps({ userId: SAM, workspaceId: WS, loopId: LOOP, steps: [{ kind: "agent", title: "Hijack", instructions: "No", agent_id: SAM_AGENT }] }),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );
    await assert.rejects(
      () => setLoopPaused({ userId: SAM, workspaceId: WS, loopId: LOOP, paused: true }),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );
    await assert.rejects(
      () => setLoopDesignSystem({ userId: SAM, workspaceId: WS, loopId: LOOP, designSystemId: null }),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );
    assert.equal(memory.rows("loops")[0]?.name, "Weekly");

    await assert.rejects(() => cancelHumanTask(SAM, WS, TASK), (error: unknown) => error instanceof HubError && error.status === 403);
    await assert.rejects(
      () => dismissHumanTask({ userId: SAM, workspaceId: WS, taskId: TASK }),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );
    memory.rows("tasks")[0].status = "done";
    await assert.rejects(
      () => setTaskArchived({ userId: SAM, workspaceId: WS, taskId: TASK, archived: true }),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );
    await cancelHumanTask(JORDAN, WS, TASK);
    assert.equal(memory.rows("tasks")[0]?.status, "cancelled");
  } finally {
    setDbForTests(null);
  }
});

test("H-4: checklist writes wait for the reviewer, and private file comments stay private", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("tasks")[0].expected_output = "checklist";
    memory.rows("tasks")[0].status = "done";
    memory.rows("loop_approvals").push({
      id: "appr-1",
      workspace_id: WS,
      loop_id: LOOP,
      loop_run_id: RUN,
      step_position: 0,
      status: "open",
      previous_task_id: TASK,
    });
    memory.rows("loop_checklist_items").push({
      id: "item-1",
      workspace_id: WS,
      task_id: TASK,
      agent_item_id: "a",
      title: "Keep",
      body: "Private pick",
      selected: null,
      round: 1,
    });
    await assert.rejects(
      () => approveLoopApproval({ userId: SAM, workspaceId: WS, approvalId: "appr-1", picks: [{ id: "a", selected: true }] }),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );
    assert.equal(memory.rows("loop_checklist_items")[0]?.selected, null);

    await assert.rejects(
      () => saveTaskChecklistPicks(WS, TASK, [{ id: "item-1", selected: true }], SAM),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );
    assert.equal(memory.rows("loop_checklist_items")[0]?.selected, null);

    memory.rows("board_tasks").push({ id: BOARD, workspace_id: WS, owner_user_id: JORDAN, title: "Jordan board" });
    memory.rows("board_files").push({
      id: BOARD_FILE,
      workspace_id: WS,
      board_task_id: BOARD,
      name: "private.txt",
      content_type: "text/plain",
    });
    memory.rows("loop_files").push({
      id: FILE,
      workspace_id: WS,
      loop_id: LOOP,
      task_id: TASK,
      name: "run.md",
      content_type: "text/markdown",
    });
    await assert.rejects(
      () => listFileComments(WS, BOARD_FILE, { userId: SAM }),
      (error: unknown) => error instanceof HubError && error.status === 404,
    );
    await assert.rejects(
      () => addFileComment({ workspaceId: WS, fileId: BOARD_FILE, body: "peek", userId: SAM, viewer: { userId: SAM } }),
      (error: unknown) => error instanceof HubError && error.status === 404,
    );
    await assert.rejects(
      () => listFileComments(WS, FILE, { userId: SAM }),
      (error: unknown) => error instanceof HubError && error.status === 404,
    );
    const listed = await listFileComments(WS, BOARD_FILE, { userId: JORDAN });
    assert.equal(listed.length, 0);
    const comment = await addFileComment({ workspaceId: WS, fileId: FILE, body: "Looks good", userId: JORDAN, viewer: { userId: JORDAN } });
    assert.equal(comment.body, "Looks good");
  } finally {
    setDbForTests(null);
  }
});

test("H-5: create_task uses owner_user_id and fails closed when an owner is missing", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    const jordan = agent(JORDAN_AGENT, JORDAN, "jordan-bot");
    const pending = await createTask(jordan, { title: "Ask Sam", brief: "Please review.", agent_slug: "sam-bot" });
    assert.equal((pending as { pending_approval?: boolean }).pending_approval, true);
    assert.equal(memory.rows("tasks").some((row) => row.title === "Ask Sam" && row.assignee_agent_id === SAM_AGENT), false);

    memory.rows("agents").find((row) => row.id === SAM_AGENT)!.owner_user_id = null;
    memory.rows("agents").find((row) => row.id === SAM_AGENT)!.created_by = null;
    await assert.rejects(
      () => createTask(jordan, { title: "No owner", brief: "Should fail.", agent_slug: "sam-bot" }),
      (error: unknown) => error instanceof HubError && error.status === 409,
    );

    const orphan = { ...jordan, owner_user_id: null, created_by: null };
    memory.rows("agents").find((row) => row.id === SAM_AGENT)!.owner_user_id = SAM;
    memory.rows("agents").find((row) => row.id === SAM_AGENT)!.created_by = SAM;
    await assert.rejects(
      () => createTask(orphan, { title: "Orphan", brief: "Should fail.", agent_slug: "sam-bot" }),
      (error: unknown) => error instanceof HubError && error.status === 409,
    );
  } finally {
    setDbForTests(null);
  }
});
