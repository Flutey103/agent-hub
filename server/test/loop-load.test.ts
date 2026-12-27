import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { app } from "../src/app.js";
import { setDbForTests } from "../src/db.js";
import { inboxUnreadCount, listInbox } from "../src/inbox-mail.js";
import { setLoopStorageForTests } from "../src/loop-files.js";
import { listLoopDetail } from "../src/loops.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const STRANGER = "22222222-2222-4222-8222-222222222222";
const AGENT = "33333333-3333-4333-8333-333333333333";
const LOOP = "66666666-6666-4666-8666-666666666666";

function seedLoop(memory: MemoryDb, runCount: number, filesPerRun = 0) {
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
  memory.rows("agents").push({ id: AGENT, workspace_id: WS, name: "Claude", slug: "claude", is_active: true, created_by: USER, owner_user_id: USER, capabilities: [] });
  memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Sales Report", slug: "sales", is_active: true, archived_at: null, schedule_kind: "manual" });
  memory.rows("loop_steps").push({ id: "step-0", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Draft", instructions: "Write it.", agent_id: AGENT });
  for (let index = 0; index < runCount; index += 1) {
    const runId = `run-${String(index).padStart(2, "0")}`;
    memory.rows("loop_runs").push({
      id: runId,
      workspace_id: WS,
      loop_id: LOOP,
      status: "done",
      current_stage: 0,
      started_at: `2026-12-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
    });
    for (let file = 0; file < filesPerRun; file += 1) {
      memory.rows("loop_files").push({
        id: `${runId}-file-${file}`,
        workspace_id: WS,
        loop_id: LOOP,
        loop_run_id: runId,
        name: `report-${file}.pdf`,
        content_type: "application/pdf",
        size_bytes: 12,
        storage_path: `${WS}/${runId}/report-${file}.pdf`,
        created_at: `2026-12-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
      });
    }
  }
}

test("loop detail batches file signing and stays under the Worker subrequest budget", async () => {
  const memory = new MemoryDb();
  let signCalls = 0;
  let batchCalls = 0;
  setDbForTests(memory.client() as never);
  setLoopStorageForTests({
    put: async () => {},
    sign: async (path) => {
      signCalls += 1;
      return `https://files.example/${path}`;
    },
    signMany: async (paths) => {
      batchCalls += 1;
      return paths.map((path) => (path.includes("missing") ? null : `https://files.example/${path}`));
    },
  });
  try {
    seedLoop(memory, 1, 40);
    memory.rows("loop_files").push({
      id: "missing-file",
      workspace_id: WS,
      loop_id: LOOP,
      loop_run_id: "run-00",
      name: "gone.pdf",
      content_type: "application/pdf",
      size_bytes: 12,
      storage_path: `${WS}/run-00/missing.pdf`,
      created_at: "2026-12-01T00:00:00.000Z",
    });
    memory.resetQueries();
    const detail = await listLoopDetail({ userId: USER, workspaceId: WS, loopId: LOOP });
    assert.equal(detail.files.length, 41);
    assert.equal(detail.files.filter((file) => file.url).length, 40);
    assert.equal(detail.files.find((file) => file.id === "missing-file")?.url, "");
    assert.equal(batchCalls, 1);
    assert.equal(signCalls, 0);
    assert.ok(memory.queryCount + batchCalls < 50, `loop detail used ${memory.queryCount} queries and ${batchCalls} storage batches`);
    const source = readFileSync(new URL("../src/loops.ts", import.meta.url), "utf8");
    assert.match(source, /signLoopObjects/);
    assert.equal(source.includes("url: await signLoopObject"), false);
  } finally {
    setLoopStorageForTests(null);
    setDbForTests(null);
  }
});

test("loop detail loads the newest runs first and can page older history", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  setLoopStorageForTests({ put: async () => {}, sign: async (path) => `https://files.example/${path}` });
  try {
    seedLoop(memory, 12, 1);
    const first = await listLoopDetail({ userId: USER, workspaceId: WS, loopId: LOOP });
    assert.equal(first.runs.length, 10);
    assert.equal(first.runs_has_more, true);
    assert.equal(first.runs[0]?.id, "run-11");
    assert.equal(first.files.every((file) => first.runs.some((run) => run.id === file.loop_run_id)), true);
    const more = await listLoopDetail({ userId: USER, workspaceId: WS, loopId: LOOP, runsLimit: 20 });
    assert.equal(more.runs.length, 12);
    assert.equal(more.runs_has_more, false);
    const opened = await listLoopDetail({ userId: USER, workspaceId: WS, loopId: LOOP, includeRunId: "run-00" });
    assert.equal(opened.runs.some((run) => run.id === "run-00"), true);
    await assert.rejects(() => listLoopDetail({ userId: STRANGER, workspaceId: WS, loopId: LOOP }), /Not found/);
  } finally {
    setLoopStorageForTests(null);
    setDbForTests(null);
  }
});

test("empty file lists skip storage signing", async () => {
  const memory = new MemoryDb();
  let batchCalls = 0;
  setDbForTests(memory.client() as never);
  setLoopStorageForTests({
    put: async () => {},
    sign: async (path) => `https://files.example/${path}`,
    signMany: async (paths) => {
      batchCalls += 1;
      return paths.map((path) => `https://files.example/${path}`);
    },
  });
  try {
    seedLoop(memory, 2, 0);
    const detail = await listLoopDetail({ userId: USER, workspaceId: WS, loopId: LOOP });
    assert.equal(detail.files.length, 0);
    assert.equal(batchCalls, 0);
  } finally {
    setLoopStorageForTests(null);
    setDbForTests(null);
  }
});

test("inbox summary stays lightweight, skips writes, and still counts a new note", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
    memory.rows("tasks").push({
      id: "note-1",
      workspace_id: WS,
      title: "Sales Report",
      brief: "Long brief that the badge does not need.",
      result_summary: "Long summary that the badge does not need.",
      status: "done",
      system_kind: "loop_delivery",
      review_mode: "read",
      created_at: "2026-12-01T00:00:00.000Z",
      updated_at: "2026-12-01T00:00:00.000Z",
    });
    memory.resetQueries();
    const unread = await inboxUnreadCount(USER, WS);
    assert.equal(unread, 1);
    assert.equal(memory.rows("inbox_reads").length, 0);
    assert.ok(memory.queryCount < 15, `summary used ${memory.queryCount} queries`);
    const source = readFileSync(new URL("../src/inbox-mail.ts", import.meta.url), "utf8");
    const unreadStart = source.indexOf("export async function inboxUnreadCount");
    const unreadFn = source.slice(unreadStart, source.indexOf("async function loadOwn"));
    assert.match(source, /UNREAD_TASK_COLUMNS = "id, status, system_kind/);
    assert.equal(unreadFn.includes("brief"), false);
    assert.equal(unreadFn.includes("result_summary"), false);
    assert.equal(unreadFn.includes("syncInbox"), false);
    await listInbox(USER, WS, {});
    assert.equal(await inboxUnreadCount(USER, WS), 1);
    await assert.rejects(() => inboxUnreadCount(STRANGER, WS), /Not found/);
  } finally {
    setDbForTests(null);
  }
});

test("read-only GETs skip workspace healing, and bootstrap still provisions", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.setUser({ id: USER, email: "ada@example.com" });
    const missing = await app.request(`http://localhost/api/workspaces/${WS}/loops/${LOOP}`, {
      headers: { authorization: "Bearer session" },
    });
    assert.equal(missing.status, 404);
    assert.equal(memory.rows("workspaces").length, 0);
    const healed = await app.request("http://localhost/api/account/workspace", {
      method: "POST",
      headers: { authorization: "Bearer session" },
    });
    assert.equal(healed.status, 200);
    assert.equal(memory.rows("workspaces").length, 1);
    const source = readFileSync(new URL("../src/auth.ts", import.meta.url), "utf8");
    assert.match(source, /request\.method !== "GET"/);
  } finally {
    setDbForTests(null);
  }
});
