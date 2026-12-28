import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setDbForTests } from "../src/db.js";
import { inboxUnreadCount, listInbox, setInboxRead } from "../src/inbox-mail.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";

function counter(memory: MemoryDb) {
  let calls = 0;
  const client = memory.client();
  const from = client.from.bind(client);
  client.from = (table: string) => {
    calls += 1;
    return from(table);
  };
  return { client, count: () => calls, reset: () => { calls = 0; } };
}

function seed(memory: MemoryDb, count: number) {
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
  for (let index = 0; index < count; index += 1) {
    memory.rows("tasks").push({
      id: `task-${index}`,
      workspace_id: WS,
      title: `Note ${index}`,
      brief: "A finished note.",
      status: "done",
      system_kind: "loop_delivery",
      review_mode: "read",
      created_at: "2026-12-01T00:00:00.000Z",
      updated_at: "2026-12-01T00:00:00.000Z",
    });
  }
}

async function budget(count: number) {
  const memory = new MemoryDb();
  const db = counter(memory);
  setDbForTests(db.client as never);
  try {
    seed(memory, count);
    db.reset();
    const listed = await listInbox(USER, WS, {});
    const listCalls = db.count();
    assert.equal(listed.total, count);
    assert.equal(listed.actionable, 0);
    db.reset();
    const unread = await inboxUnreadCount(USER, WS);
    const summaryCalls = db.count();
    assert.equal(unread, listed.unread);
    assert.equal(listed.actionable, 0);
    return { listCalls, summaryCalls };
  } finally {
    setDbForTests(null);
  }
}

test("listing and the unread count stay on a fixed query budget at 30 and at 300", async () => {
  const small = await budget(30);
  const large = await budget(300);
  assert.ok(small.listCalls < 25, `list used ${small.listCalls}`);
  assert.ok(small.summaryCalls < 25, `summary used ${small.summaryCalls}`);
  assert.equal(small.listCalls, large.listCalls);
  assert.equal(small.summaryCalls, large.summaryCalls);
});

test("a blank row with no source is dropped, and a matching row keeps read state", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory, 1);
    memory.rows("inbox_reads").push(
      { user_id: USER, workspace_id: WS, item_key: "approval:legacy", subject: "", item_type: "message", read_at: "2026-01-01T00:00:00.000Z" },
      { user_id: USER, workspace_id: WS, item_key: "delivery:task-0", subject: "", item_type: "message", read_at: "2026-02-01T00:00:00.000Z", starred_at: "2026-02-02T00:00:00.000Z" },
    );
    const listed = await listInbox(USER, WS, {});
    assert.equal(listed.items.some((item) => item.item_key === "approval:legacy"), false);
    const kept = memory.rows("inbox_reads").find((row) => row.item_key === "delivery:task-0");
    assert.equal(kept?.subject, "Note 0");
    assert.equal(kept?.item_type, "loop_result");
    assert.equal(kept?.read_at, "2026-02-01T00:00:00.000Z");
    assert.equal(kept?.starred_at, "2026-02-02T00:00:00.000Z");
  } finally {
    setDbForTests(null);
  }
});

test("listing and the summary can run together on an empty inbox", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
    const [listed, unread] = await Promise.all([listInbox(USER, WS, {}), inboxUnreadCount(USER, WS)]);
    assert.equal(listed.total, 0);
    assert.equal(unread, 0);
    for (let index = 0; index < 4; index += 1) {
      memory.rows("tasks").push({ id: `task-${index}`, workspace_id: WS, title: `Note ${index}`, brief: "A finished note.", status: "done", system_kind: "loop_delivery", review_mode: "read", created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-01T00:00:00.000Z" });
    }
    await Promise.all([listInbox(USER, WS, {}), listInbox(USER, WS, {})]);
    const keys = memory.rows("inbox_reads").map((row) => row.item_key);
    assert.equal(new Set(keys).size, keys.length);
    assert.equal(keys.length, 4);
    memory.rows("tasks").push({ id: "task-new", workspace_id: WS, title: "Just arrived", brief: "A new note.", status: "done", system_kind: "loop_delivery", review_mode: "read", created_at: "2026-12-02T00:00:00.000Z", updated_at: "2026-12-02T00:00:00.000Z" });
    const beforeOpen = await inboxUnreadCount(USER, WS);
    assert.equal(beforeOpen, 5);
    await setInboxRead(USER, WS, "delivery:task-new", true);
    assert.equal(await inboxUnreadCount(USER, WS), 4);
    const shell = readFileSync(new URL("../../web/src/components/app-shell.tsx", import.meta.url), "utf8");
    assert.match(shell, /\$\{count\} unread/);
    assert.match(shell, /refetchOnWindowFocus: true/);
    assert.equal(shell.includes("useTasks"), false);
    assert.match(shell, /document\.title = needsYou > 0/);
  } finally {
    setDbForTests(null);
  }
});
