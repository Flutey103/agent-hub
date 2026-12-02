import assert from "node:assert/strict";
import { test } from "node:test";
import { HubError, setDbForTests } from "../src/db.js";
import { archiveLoop, startDueLoops } from "../src/loops.js";
import { setTaskArchived } from "../src/task-requests.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OWNER = "11111111-1111-4111-8111-111111111111";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const LOOP = "99999999-9999-4999-8999-999999999999";
const TASK = "88888888-8888-4888-8888-888888888888";

test("deleting a loop keeps its history and only a finished task can be archived", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.rows("workspace_members").push(
      { workspace_id: WS, user_id: OWNER, role: "owner" },
      { workspace_id: WS, user_id: MEMBER, role: "member" },
    );
    memory.rows("loops").push({
      id: LOOP,
      workspace_id: WS,
      slug: "weekly",
      name: "Weekly",
      is_active: true,
      schedule_kind: "manual",
      next_run_at: new Date(Date.now() - 60_000).toISOString(),
      archived_at: null,
    });
    memory.rows("loop_runs").push({ id: "run-1", loop_id: LOOP, workspace_id: WS, status: "done" });
    memory.rows("loop_files").push({ id: "file-1", loop_id: LOOP, workspace_id: WS, name: "note.md" });
    memory.rows("tasks").push({
      id: TASK,
      workspace_id: WS,
      title: "Finished",
      brief: "Done",
      status: "done",
      is_human: false,
      loop_run_id: "run-1",
    });

    await assert.rejects(
      () => archiveLoop({ userId: MEMBER, workspaceId: WS, loopId: LOOP }),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );
    const archived = await archiveLoop({ userId: OWNER, workspaceId: WS, loopId: LOOP });
    assert.ok(archived.archived_at);
    const loop = memory.rows("loops").find((row) => row.id === LOOP);
    assert.equal(loop?.is_active, false);
    assert.equal(loop?.next_run_at, null);
    assert.equal(memory.rows("loop_runs").length, 1);
    assert.equal(memory.rows("loop_files").length, 1);
    await startDueLoops(WS);
    assert.equal(memory.rows("loop_runs").length, 1);

    const saved = await setTaskArchived({ userId: OWNER, workspaceId: WS, taskId: TASK, archived: true });
    assert.ok(saved.archived_at);
    memory.rows("tasks").push({ id: "open-task", workspace_id: WS, title: "Open", brief: "Still open", status: "queued", is_human: false });
    await assert.rejects(
      () => setTaskArchived({ userId: OWNER, workspaceId: WS, taskId: "open-task", archived: true }),
      (error: unknown) => error instanceof HubError && error.status === 409,
    );
    const restored = await setTaskArchived({ userId: OWNER, workspaceId: WS, taskId: TASK, archived: false });
    assert.equal(restored.archived_at, null);
  } finally {
    setDbForTests(null);
  }
});
