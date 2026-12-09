import assert from "node:assert/strict";
import { after, test } from "node:test";
import { app } from "../src/app.js";
import { setDbForTests } from "../src/db.js";
import { ISSUE_HOUR_LIMIT } from "../src/issues.js";
import { setLoopStorageForTests } from "../src/loop-files.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER = "11111111-1111-4111-8111-111111111111";
const STRANGER = "22222222-2222-4222-8222-222222222222";
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function report(extra: Record<string, unknown> = {}) {
  return {
    workspace_id: WS,
    title: "The board is blank",
    description: "To do shows nothing after I clear filters.",
    type: "bug",
    severity: "high",
    page_url: "https://hub.example/home",
    context: { route: "/home", user_agent: "test", viewport: { width: 1280, height: 800 }, app_version: "0.1.0" },
    ...extra,
  };
}

test("a report needs a session, a real type, and stays under ten an hour", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  const stored: string[] = [];
  setLoopStorageForTests({
    put: async (path) => {
      stored.push(path);
    },
    sign: async (path) => path,
  });
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });

  const unsigned = await app.request("http://localhost/api/issues", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(report()),
  });
  assert.equal(unsigned.status, 401);

  memory.setUser({ id: USER, email: "ada@example.com" });
  const headers = { authorization: "Bearer session", "content-type": "application/json" };
  const missing = await app.request("http://localhost/api/issues", { method: "POST", headers, body: JSON.stringify(report({ title: "  " })) });
  assert.equal(missing.status, 400);
  const badType = await app.request("http://localhost/api/issues", { method: "POST", headers, body: JSON.stringify(report({ type: "rant" })) });
  assert.equal(badType.status, 400);
  const outsider = await app.request("http://localhost/api/issues", { method: "POST", headers, body: JSON.stringify(report({ workspace_id: OTHER })) });
  assert.equal(outsider.status, 404);

  const saved = await app.request("http://localhost/api/issues", {
    method: "POST",
    headers,
    body: JSON.stringify(report({ image_base64: Buffer.from(PNG).toString("base64") })),
  });
  assert.equal(saved.status, 201);
  const body = await saved.json() as { id: string };
  const row = memory.rows("issue_reports").find((item) => item.id === body.id);
  assert.equal(row?.reporter_user_id, USER);
  assert.equal(row?.workspace_id, WS);
  assert.equal(row?.status, "new");
  assert.equal(row?.type, "bug");
  assert.equal((row?.context as { user_id?: string }).user_id, USER);
  assert.match(String(row?.screenshot_path), /^issues\/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa\/.+\.png$/);
  assert.equal(stored.length, 1);

  const svg = await app.request("http://localhost/api/issues", {
    method: "POST",
    headers,
    body: JSON.stringify(report({ image_base64: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>").toString("base64") })),
  });
  assert.equal(svg.status, 400);

  for (let index = memory.rows("issue_reports").length; index < ISSUE_HOUR_LIMIT; index += 1) {
    const next = await app.request("http://localhost/api/issues", { method: "POST", headers, body: JSON.stringify(report({ title: `Report ${index}` })) });
    assert.equal(next.status, 201);
  }
  const limited = await app.request("http://localhost/api/issues", { method: "POST", headers, body: JSON.stringify(report({ title: "One more" })) });
  assert.equal(limited.status, 429);

  memory.rows("issue_reports").push({
    id: "99999999-9999-4999-8999-999999999999",
    created_at: new Date().toISOString(),
    reporter_user_id: STRANGER,
    workspace_id: WS,
    title: "Not yours",
    description: "Hidden",
    type: "question",
    severity: "low",
    page_url: "/",
    context: {},
    screenshot_path: null,
    status: "new",
  });
  const mine = await app.request(`http://localhost/api/issues?workspace=${WS}`, { headers: { authorization: "Bearer session" } });
  assert.equal(mine.status, 200);
  const listed = await mine.json() as { reports: { title: string }[] };
  assert.equal(listed.reports.some((item) => item.title === "Not yours"), false);
  assert.equal(listed.reports.length, ISSUE_HOUR_LIMIT);
});

after(() => {
  setDbForTests(null);
  setLoopStorageForTests(null);
});
