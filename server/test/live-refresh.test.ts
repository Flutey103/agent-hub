import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { LIVE_REFRESH_MS, LIVE_STALE_MS } from "../../shared/live-refresh.js";

test("open pages refresh on an interval and when the tab is shown again", () => {
  assert.ok(LIVE_REFRESH_MS >= 45_000 && LIVE_REFRESH_MS <= 90_000);
  const main = readFileSync(new URL("../../web/src/main.tsx", import.meta.url), "utf8");
  assert.match(main, /refetchInterval: LIVE_REFRESH_MS/);
  assert.match(main, /refetchIntervalInBackground: false/);
  assert.match(main, /refetchOnWindowFocus: true/);
  assert.match(main, /staleTime: LIVE_STALE_MS/);
  const queries = readFileSync(new URL("../../web/src/lib/queries.ts", import.meta.url), "utf8");
  assert.match(queries, /REALTIME_INVALIDATE_MS/);
  assert.equal(queries.includes('refetchOnMount: "always"'), false);
  const editor = readFileSync(new URL("../../web/src/pages/WorkflowEditor.tsx", import.meta.url), "utf8");
  assert.match(editor, /placeholderData/);
  assert.match(editor, /Load more runs|runs_has_more/);
  assert.equal(editor.includes("isFetchedAfterMount"), false);
  const pages = ["Home.tsx", "Board.tsx", "Inbox.tsx", "Workflows.tsx", "WorkflowEditor.tsx", "Knowledge.tsx", "Agents.tsx", "Analytics.tsx", "TaskDetail.tsx"];
  for (const page of pages) {
    const source = readFileSync(new URL(`../../web/src/pages/${page}`, import.meta.url), "utf8");
    assert.equal(source.includes("isFetching"), false, `${page} should not flash a spinner on a background refetch`);
  }
});
