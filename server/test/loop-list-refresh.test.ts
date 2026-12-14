import assert from "node:assert/strict";
import { test } from "node:test";
import { LOOP_LIST_QUERY_KEYS, refreshLoopLists } from "../../web/src/lib/loop-refresh.js";
import { app } from "../src/app.js";

test("saving a loop refreshes the list, the steps, the runs, and the loop page", async () => {
  const seen: string[][] = [];
  await refreshLoopLists({
    invalidateQueries: async (filters) => {
      seen.push([...filters.queryKey]);
    },
  });
  assert.deepEqual(seen, LOOP_LIST_QUERY_KEYS.map((key) => [key]));
  for (const key of ["loops", "loop-steps", "loop_runs", "loop-detail"]) {
    assert.equal(seen.some((item) => item[0] === key), true);
  }
});

test("list API responses are not stored by the browser or the worker", async () => {
  const health = await app.request("http://localhost/api/health");
  assert.equal(health.headers.get("cache-control"), "private, no-store");
  const missing = await app.request("http://localhost/api/workspaces/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/loops/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
  assert.equal(missing.headers.get("cache-control"), "private, no-store");
});
