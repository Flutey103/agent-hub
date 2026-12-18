import assert from "node:assert/strict";
import { test } from "node:test";
import { inboxSnippet } from "../../shared/inbox.js";
import { displayInboxBody, inboxOutputHref, inboxWordCount, renderInboxMarkdown, stripInboxMarkdown, summarizeInboxOutput } from "../../shared/inbox-summary.js";
import { setDbForTests } from "../src/db.js";
import { listInbox } from "../src/inbox-mail.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";

const DUMP = `### Draft the note

The first sentence is the lead.

## Pricing
Keep the public price.

## Hours
Thursday at 10.

## Background
${Array.from({ length: 40 }, () => "This section keeps going with more detail that nobody should read in the inbox.").join(" ")}`;

test("full output links to the step, and an empty step has no link", () => {
  assert.equal(inboxOutputHref({ taskId: "step-1" }), "/tasks/step-1/output");
  assert.equal(inboxOutputHref({ taskId: "  " }), null);
  assert.equal(inboxOutputHref({}), null);
  assert.equal(String(inboxOutputHref({ taskId: "step-1" })).includes("/loops/"), false);
});

test("a summary uses the TL;DR, strips headings, and stays under 80 words", () => {
  const withTldr = summarizeInboxOutput(`# Weekly

### TL;DR
The vendor asked for the price list. Shipping stays Friday.

## Background
### This heading should not appear
${"Enormous paragraph. ".repeat(30)}`);
  assert.equal(withTldr.headline, "The vendor asked for the price list.");
  assert.equal(withTldr.bullets.includes("Shipping stays Friday."), true);
  assert.equal(withTldr.markdown.includes("###"), false);
  assert.equal(withTldr.markdown.includes("This heading should not appear"), false);
  assert.ok(inboxWordCount(withTldr.markdown) <= 80);

  const outlined = summarizeInboxOutput(DUMP);
  assert.equal(outlined.headline, "Draft the note");
  assert.equal(outlined.headline.includes("#"), false);
  assert.equal(outlined.bullets.some((bullet) => bullet.includes("#")), false);
  assert.equal(outlined.markdown.includes("###"), false);
  assert.equal(outlined.bullets.includes("Pricing"), true);
  assert.ok(inboxWordCount(outlined.markdown) <= 80);

  const long = Array.from({ length: 100 }, (_, index) => `word${index}`).join(" ");
  const capped = summarizeInboxOutput(long);
  assert.ok(inboxWordCount(capped.headline.replace(/…$/, "")) <= 80);
  assert.equal(capped.bullets.length, 0);
  assert.ok(inboxWordCount(capped.markdown) <= 80);
});

test("previews drop markdown and the renderer does not emit HTML tags from the source", () => {
  assert.equal(stripInboxMarkdown("### Title\n\n- **Bold** item"), "Title Bold item");
  assert.equal(inboxSnippet("### Title\n\n- **Bold** item", 72).includes("###"), false);
  assert.equal(inboxSnippet("### Title\n\n- **Bold** item", 72).includes("**"), false);
  const html = renderInboxMarkdown("### Title\n\n**Bold**\n\n<script>alert(1)</script>\n\n[ok](https://example.com)\n\n[bad](javascript:alert(1))\n\n[run](/loops/weekly?run=1)");
  assert.match(html, /<h3>Title<\/h3>/);
  assert.match(html, /<strong>Bold<\/strong>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.equal(/<script/i.test(html), false);
  assert.match(html, /href="https:\/\/example.com"/);
  assert.equal(html.includes("javascript:"), false);
  assert.match(html, /href="\/loops\/weekly\?run=1"/);
  const shown = displayInboxBody(DUMP);
  assert.equal(shown.includes("###"), false);
  assert.ok(inboxWordCount(shown) <= 80);
});

test("a loop step and its output note become one short message", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
    memory.rows("loops").push({ id: "loop-1", workspace_id: WS, name: "Weekly" });
    memory.rows("loop_runs").push({ id: "run-1", workspace_id: WS, loop_id: "loop-1" });
    memory.rows("tasks").push(
      {
        id: "step-1",
        workspace_id: WS,
        title: "Draft the note",
        brief: "Write the note.",
        result_summary: DUMP,
        status: "done",
        system_kind: null,
        loop_run_id: "run-1",
        stage_index: 0,
        updated_at: "2026-12-09T12:00:00.000Z",
        created_at: "2026-12-09T12:00:00.000Z",
      },
      {
        id: "note-1",
        workspace_id: WS,
        title: "Weekly: Draft",
        brief: DUMP,
        result_summary: DUMP,
        status: "awaiting_human",
        system_kind: "loop_delivery",
        review_mode: "read",
        loop_run_id: "run-1",
        stage_index: 0,
        updated_at: "2026-12-09T12:05:00.000Z",
        created_at: "2026-12-09T12:05:00.000Z",
      },
    );
    const listed = await listInbox(USER, WS, {});
    const keys = listed.items.map((item) => item.item_key);
    assert.equal(keys.includes("task:step-1"), false);
    assert.equal(keys.includes("delivery:note-1"), true);
    assert.equal(keys.filter((key) => key === "task:step-1" || key === "delivery:note-1").length, 1);
    const item = listed.items.find((row) => row.item_key === "delivery:note-1");
    assert.equal(item?.body.includes("###"), false);
    assert.match(item?.body ?? "", /View full output/);
    assert.match(item?.body ?? "", /\/tasks\/note-1\/output/);
    assert.equal(item?.body.includes("/loops/"), false);
    assert.equal(item?.snippet.includes("###"), false);
    assert.ok(inboxWordCount(item?.body ?? "") <= 90);
  } finally {
    setDbForTests(null);
  }
});
