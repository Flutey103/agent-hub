import assert from "node:assert/strict";
import { test } from "node:test";
import { INBOX_NARROWINGS, inboxLens, inboxNarrowing, inboxNarrowingLabel, withInboxLens, withInboxNarrowing } from "../../shared/inbox-filters.js";
import { applyMailQuery, type MailItem } from "../../shared/inbox-mail.js";

function mail(partial: Partial<MailItem> & Pick<MailItem, "item_key">): MailItem {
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
    created_at: "2026-12-01T00:00:00.000Z",
    read_at: "2026-12-02T00:00:00.000Z",
    starred_at: null,
    deleted_at: null,
    ...partial,
  };
}

const items = [
  mail({ item_key: "waiting", needs_action: true, read_at: null, item_type: "approval", agent_id: "agent-1" }),
  mail({ item_key: "starred", starred_at: "2026-12-03T00:00:00.000Z", agent_id: "agent-1" }),
  mail({ item_key: "contacts", item_type: "contacts", needs_action: true, read_at: null }),
  mail({ item_key: "note", item_type: "message" }),
  mail({ item_key: "gone", deleted_at: "2026-12-04T00:00:00.000Z", read_at: null }),
];

test("the inbox chrome is a lens plus one narrowing", () => {
  assert.deepEqual(INBOX_NARROWINGS.map((item) => item.label), ["Unread", "Starred", "From agents", "Trash"]);
  assert.equal(INBOX_NARROWINGS.some((item) => item.id === "approvals"), false);
  const base = { q: "price", needsAction: true, page: 3, loopId: "old", from: "2026-01-01", sort: "oldest" as const };
  const unread = withInboxNarrowing(base, "unread");
  assert.equal(inboxLens(unread), "needs_action");
  assert.equal(inboxNarrowing(unread), "unread");
  assert.equal(unread.q, "price");
  assert.equal(unread.loopId, null);
  assert.equal(unread.from, null);
  assert.equal(unread.sort, "newest");
  assert.equal(inboxNarrowingLabel(inboxNarrowing(unread)), "Unread");
  assert.equal(inboxNarrowing(withInboxNarrowing(unread, "unread")), null);
  assert.equal(inboxLens(withInboxLens(unread, "all")), "all");
  assert.equal(inboxNarrowing(withInboxLens(unread, "all")), "unread");
});

test("narrowings keep needs-action mail and leave the rest out", () => {
  const needs = applyMailQuery(items, withInboxLens({}, "needs_action"));
  assert.deepEqual(needs.items.map((item) => item.item_key), ["waiting", "contacts"]);
  const unreadWaiting = applyMailQuery(items, withInboxNarrowing(withInboxLens({}, "needs_action"), "unread"));
  assert.deepEqual(unreadWaiting.items.map((item) => item.item_key), ["waiting", "contacts"]);
  assert.deepEqual(applyMailQuery(items, withInboxNarrowing({}, "starred")).items.map((item) => item.item_key), ["starred"]);
  assert.deepEqual(applyMailQuery(items, withInboxNarrowing({}, "approvals")).items.map((item) => item.item_key), ["waiting", "contacts"]);
  assert.deepEqual(applyMailQuery(items, withInboxNarrowing({}, "agents")).items.map((item) => item.item_key), ["waiting", "starred"]);
  assert.deepEqual(applyMailQuery(items, withInboxNarrowing({}, "trash")).items.map((item) => item.item_key), ["gone"]);
});
