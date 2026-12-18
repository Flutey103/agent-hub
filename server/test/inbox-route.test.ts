import assert from "node:assert/strict";
import { test } from "node:test";
import { inboxBackAction, inboxMessageKey, inboxMessagePath, inboxOpenMode } from "../../shared/inbox-route.js";
import { setDbForTests } from "../src/db.js";
import { listInbox } from "../src/inbox-mail.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";

test("a message url is one path segment, and the phone back stack does not loop", () => {
  assert.equal(inboxMessagePath("/inbox", "delivery:task-1"), "/inbox/delivery%3Atask-1");
  assert.equal(inboxMessagePath("/preview/inbox", "task:step-1"), "/preview/inbox/task%3Astep-1");
  assert.equal(inboxMessageKey("delivery%3Atask-1"), "delivery:task-1");
  assert.equal(inboxMessageKey("delivery:task-1"), "delivery:task-1");
  assert.equal(inboxMessageKey("not a key"), null);
  assert.equal(inboxMessageKey(undefined), null);
  assert.equal(inboxOpenMode(false), "push");
  assert.equal(inboxOpenMode(true), "replace");
  assert.equal(inboxBackAction(true), "back");
  assert.equal(inboxBackAction(false), "replace");
});

test("opening one message uses the same list sync and no extra query", async () => {
  const memory = new MemoryDb();
  let calls = 0;
  const client = memory.client();
  const from = client.from.bind(client);
  client.from = (table: string) => {
    calls += 1;
    return from(table);
  };
  setDbForTests(client as never);
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
    memory.rows("tasks").push({
      id: "task-1",
      workspace_id: WS,
      title: "Weekly note",
      brief: "Three bullets.",
      status: "done",
      system_kind: "loop_delivery",
      review_mode: "read",
      created_at: "2026-12-01T00:00:00.000Z",
      updated_at: "2026-12-01T00:00:00.000Z",
    });
    await listInbox(USER, WS, {});
    calls = 0;
    const page = await listInbox(USER, WS, {});
    const listCalls = calls;
    assert.equal(page.items.some((item) => item.item_key === "delivery:task-1"), true);
    calls = 0;
    const one = await listInbox(USER, WS, { itemKey: "delivery:task-1" });
    assert.equal(one.items.length, 1);
    assert.equal(one.items[0]?.item_key, "delivery:task-1");
    assert.equal(calls, listCalls);
    calls = 0;
    const missing = await listInbox(USER, WS, { itemKey: "task:missing" });
    assert.equal(missing.items.length, 0);
    assert.equal(missing.total, 0);
    assert.equal(calls, listCalls);
  } finally {
    setDbForTests(null);
  }
});
