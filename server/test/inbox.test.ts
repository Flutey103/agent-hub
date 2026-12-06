import assert from "node:assert/strict";
import { test } from "node:test";
import { filterInbox, inboxCounts, inboxSnippet, nextInboxId, sortInbox, type InboxEntry } from "../../shared/inbox.js";
import { setDbForTests } from "../src/db.js";
import { markInboxRead } from "../src/inbox-reads.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";

function entry(partial: Partial<InboxEntry> & Pick<InboxEntry, "id">): InboxEntry {
  return {
    kind: "message",
    title: partial.id,
    sender: "Claude",
    preview: "",
    at: "2026-12-06T00:00:00.000Z",
    pending: false,
    read: true,
    status: null,
    ...partial,
  };
}

test("inbox list keeps pending approvals first and filters by tab", () => {
  assert.equal(inboxSnippet("Line one\n\nLine two that is quite long ".repeat(4)).endsWith("…"), true);
  assert.equal(inboxSnippet("Short note"), "Short note");
  const items = sortInbox([
    entry({ id: "m1", at: "2026-12-06T03:00:00.000Z", read: false }),
    entry({ id: "a1", kind: "approval", pending: true, at: "2026-12-06T01:00:00.000Z", read: false }),
    entry({ id: "a2", kind: "approval", pending: false, status: "Approved", at: "2026-12-06T04:00:00.000Z" }),
    entry({ id: "a0", kind: "approval", pending: true, at: "2026-12-06T02:00:00.000Z" }),
  ]);
  assert.deepEqual(items.map((item) => item.id), ["a0", "a1", "a2", "m1"]);
  assert.deepEqual(filterInbox(items, "approvals").map((item) => item.id), ["a0", "a1"]);
  assert.deepEqual(filterInbox(items, "messages").map((item) => item.id), ["m1"]);
  assert.equal(inboxCounts(items).unread, 2);
  assert.equal(nextInboxId(items, "a1"), "a2");
  assert.equal(nextInboxId(items, "m1"), "a2");
});

test("marking an inbox item read is stored for that member only", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
    const saved = await markInboxRead(USER, WS, "approval:appr-1");
    assert.equal(saved.item_key, "approval:appr-1");
    const again = await markInboxRead(USER, WS, "approval:appr-1");
    assert.equal(again.read_at, saved.read_at);
    assert.equal(memory.rows("inbox_reads").length, 1);
    await assert.rejects(() => markInboxRead(USER, WS, "bad key"), /not valid/);
  } finally {
    setDbForTests(null);
  }
});
