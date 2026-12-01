import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { LIVE_REFRESH_MS } from "../../shared/live-refresh.js";

test("open pages refresh on an interval and when the tab is shown again", () => {
  assert.ok(LIVE_REFRESH_MS >= 15_000 && LIVE_REFRESH_MS <= 30_000);
  const main = readFileSync(new URL("../../web/src/main.tsx", import.meta.url), "utf8");
  assert.match(main, /refetchInterval: LIVE_REFRESH_MS/);
  assert.match(main, /refetchIntervalInBackground: false/);
  assert.match(main, /refetchOnWindowFocus: "always"/);
  const pages = ["Home.tsx", "Board.tsx", "Inbox.tsx", "Workflows.tsx", "WorkflowEditor.tsx", "Knowledge.tsx", "Agents.tsx", "Analytics.tsx", "TaskDetail.tsx"];
  for (const page of pages) {
    const source = readFileSync(new URL(`../../web/src/pages/${page}`, import.meta.url), "utf8");
    assert.equal(source.includes("isFetching"), false, `${page} should not flash a spinner on a background refetch`);
  }
});
