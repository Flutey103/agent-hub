import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { applyMailQuery, inboxListPlaceholder, trashExpired, type MailItem } from "../../shared/inbox-mail.js";
import { setDbForTests } from "../src/db.js";
import { deleteInboxItems, emptyInboxTrash, inboxUnreadCount, listInbox, restoreInboxItems, setInboxRead } from "../src/inbox-mail.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

function mail(partial: Partial<MailItem> & Pick<MailItem, "item_key" | "created_at">): MailItem {
  return {
    item_type: "message",
    subject: partial.item_key,
    snippet: "",
    body: "",
    sender_name: "Claude",
    agent_id: null,
    loop_id: null,
    loop_name: null,
    needs_action: false,
    outcome: null,
    read_at: null,
    starred_at: null,
    deleted_at: null,
    ...partial,
  };
}

test("a failed inbox load is an error, not an empty filter", () => {
  assert.equal(inboxListPlaceholder(null, false), "Nothing matches.");
  assert.equal(inboxListPlaceholder("Could not load the inbox", false), "Could not load the inbox");
  assert.notEqual(inboxListPlaceholder("Could not load the inbox", false), "Nothing matches.");
});

test("mail sorts newest first and filters unread, type, and search", () => {
  const items = [
    mail({ item_key: "a", created_at: "2026-12-01T00:00:00.000Z", item_type: "approval", needs_action: true, subject: "Weekly", body: "Please approve" }),
    mail({ item_key: "b", created_at: "2026-12-03T00:00:00.000Z", item_type: "loop_result", read_at: "2026-12-04T00:00:00.000Z", subject: "Digest", body: "Overnight mail" }),
    mail({ item_key: "c", created_at: "2026-12-02T00:00:00.000Z", deleted_at: "2026-12-05T00:00:00.000Z" }),
  ];
  const newest = applyMailQuery(items, { sort: "newest" });
  assert.deepEqual(newest.items.map((item) => item.item_key), ["b", "a"]);
  assert.equal(newest.unread, 1);
  const oldest = applyMailQuery(items, { sort: "oldest" });
  assert.deepEqual(oldest.items.map((item) => item.item_key), ["a", "b"]);
  assert.deepEqual(applyMailQuery(items, { unread: true }).items.map((item) => item.item_key), ["a"]);
  assert.deepEqual(applyMailQuery(items, { type: "loop_result" }).items.map((item) => item.item_key), ["b"]);
  assert.deepEqual(applyMailQuery(items, { q: "approve" }).items.map((item) => item.item_key), ["a"]);
  assert.deepEqual(applyMailQuery(items, { folder: "trash" }).items.map((item) => item.item_key), ["c"]);
  assert.equal(applyMailQuery(items, { page: 1, pageSize: 1 }).pages, 2);
  assert.equal(trashExpired("2026-01-01T00:00:00.000Z", new Date("2026-03-01T00:00:00.000Z")), true);
  assert.equal(trashExpired("2026-12-01T00:00:00.000Z", new Date("2026-12-10T00:00:00.000Z")), false);
});

test("inbox keeps an actioned item, and deleting it does not decide the approval", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" }, { workspace_id: WS, user_id: OTHER, role: "member" });
    memory.rows("agents").push(
      { id: "agent-1", workspace_id: WS, name: "Claude", owner_user_id: USER },
      { id: "agent-2", workspace_id: WS, name: "Sam", owner_user_id: OTHER },
    );
    memory.rows("loops").push({ id: "loop-1", workspace_id: WS, name: "Weekly" }, { id: "loop-2", workspace_id: WS, name: "Sam's weekly" });
    memory.rows("loop_steps").push({ id: "step-2", workspace_id: WS, loop_id: "loop-2", agent_id: "agent-2" });
    memory.rows("loop_runs").push({ id: "run-1", workspace_id: WS, loop_id: "loop-1" });
    memory.rows("tasks").push({
      id: "task-1",
      workspace_id: WS,
      title: "Weekly: finished",
      brief: "The note.",
      result_summary: "Three notes.",
      status: "awaiting_human",
      system_kind: "loop_delivery",
      review_mode: "read",
      assignee_agent_id: "agent-1",
      loop_run_id: "run-1",
      updated_at: "2026-12-09T12:00:00.000Z",
      created_at: "2026-12-09T12:00:00.000Z",
    });
    memory.rows("loop_approvals").push(
      {
        id: "appr-1",
        workspace_id: WS,
        loop_id: "loop-1",
        status: "open",
        summary: "Please approve the brief.",
        created_at: "2026-12-08T12:00:00.000Z",
        agent_id: "agent-1",
      },
      {
        id: "appr-2",
        workspace_id: WS,
        loop_id: "loop-2",
        status: "open",
        summary: "Sam needs this.",
        created_at: "2026-12-08T13:00:00.000Z",
        agent_id: "agent-2",
      },
    );
    memory.rows("agent_use_approvals").push({
      id: "use-1",
      workspace_id: WS,
      agent_id: "agent-1",
      owner_user_id: USER,
      requester_user_id: OTHER,
      status: "pending",
      title: "Use Claude",
      created_at: "2026-12-07T12:00:00.000Z",
    });
    const first = await listInbox(USER, WS, { sort: "newest" });
    assert.equal(first.items.some((item) => item.item_key === "delivery:task-1" && item.item_type === "loop_result" && item.needs_action === false), true);
    assert.equal(first.items.some((item) => item.item_key === "approval:appr-1" && item.needs_action), true);
    assert.equal(first.items.some((item) => item.item_key === "approval:appr-2"), false);
    assert.equal(first.unread >= 2, true);
    const needs = await listInbox(USER, WS, { needsAction: true });
    assert.equal(needs.total, first.actionable);
    assert.equal(await inboxUnreadCount(USER, WS), first.actionable);
    memory.rows("loop_approvals")[0]!.status = "approved";
    const again = await listInbox(USER, WS, {});
    const kept = again.items.find((item) => item.item_key === "approval:appr-1");
    assert.equal(kept?.outcome, "approved");
    assert.equal(kept?.needs_action, false);
    await deleteInboxItems(USER, WS, ["approval:appr-1"]);
    assert.equal(memory.rows("loop_approvals")[0]?.status, "approved");
    const inbox = await listInbox(USER, WS, {});
    assert.equal(inbox.items.some((item) => item.item_key === "approval:appr-1"), false);
    const trash = await listInbox(USER, WS, { folder: "trash" });
    assert.equal(trash.items.some((item) => item.item_key === "approval:appr-1"), true);
    await restoreInboxItems(USER, WS, ["approval:appr-1"]);
    await setInboxRead(USER, WS, "delivery:task-1", true);
    await setInboxRead(USER, WS, "delivery:task-1", false);
    const unread = await listInbox(USER, WS, { unread: true });
    assert.equal(unread.items.some((item) => item.item_key === "delivery:task-1"), true);
    await deleteInboxItems(USER, WS, ["delivery:task-1"]);
    const emptied = await emptyInboxTrash(USER, WS);
    assert.equal(emptied.removed >= 1, true);
    const afterEmpty = await listInbox(USER, WS, {});
    assert.equal(afterEmpty.items.some((item) => item.item_key === "delivery:task-1"), false);
    assert.equal((await listInbox(USER, WS, { folder: "trash" })).items.some((item) => item.item_key === "delivery:task-1"), false);
    const tombstone = memory.rows("inbox_reads").find((row) => row.user_id === USER && row.item_key === "delivery:task-1");
    assert.equal(Boolean(tombstone?.deleted_at), true);
    const other = await listInbox(OTHER, WS, {});
    assert.equal(other.items.some((item) => item.item_key === "delivery:task-1" || item.item_key === "approval:appr-1"), false);
    assert.equal(other.items.some((item) => item.item_key === "approval:appr-2" && item.needs_action), true);
    assert.equal(await inboxUnreadCount(OTHER, WS), other.actionable);
    assert.equal(other.actionable, 1);
  } finally {
    setDbForTests(null);
  }
});

test("inbox mail rows stay with the member and cascade with the user", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/20261209300000_inbox_mail.sql", import.meta.url), "utf8");
  assert.match(sql, /inbox_reads_user_created_idx/);
  assert.match(sql, /user_id, workspace_id, created_at desc/);
  assert.match(sql, /inbox_reads_delete/);
  assert.doesNotMatch(sql, /add column[\s\S]*references auth\.users/i);
});
