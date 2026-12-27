import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { HubError, setDbForTests } from "../src/db.js";
import { createNamedLoop, renameLoop } from "../src/loops.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER = "11111111-1111-4111-8111-111111111111";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const STRANGER = "33333333-3333-4333-8333-333333333333";

test("the loop owner can rename a loop after it is created", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  memory.rows("workspace_members").push(
    { workspace_id: WS, user_id: USER, role: "owner" },
    { workspace_id: WS, user_id: MEMBER, role: "member" },
    { workspace_id: OTHER, user_id: STRANGER, role: "owner" },
  );
  const created = await createNamedLoop({ userId: USER, workspaceId: WS, name: "Weekly briefing" });
  const slug = memory.rows("loops").find((row) => row.id === created.id)?.slug;
  await assert.rejects(
    () => renameLoop({ userId: MEMBER, workspaceId: WS, loopId: created.id, name: "Stolen name" }),
    (error: unknown) => error instanceof HubError && error.status === 403,
  );
  const renamed = await renameLoop({ userId: USER, workspaceId: WS, loopId: created.id, name: "  Morning note  " });
  assert.equal(renamed.name, "Morning note");
  assert.equal(memory.rows("loops").find((row) => row.id === created.id)?.slug, slug);
  await assert.rejects(
    () => renameLoop({ userId: USER, workspaceId: WS, loopId: created.id, name: "   " }),
    (error: unknown) => error instanceof HubError && error.status === 400,
  );
  await assert.rejects(
    () => renameLoop({ userId: STRANGER, workspaceId: WS, loopId: created.id, name: "Stolen" }),
    (error: unknown) => error instanceof HubError && error.status === 404,
  );
  await assert.rejects(
    () => renameLoop({ userId: USER, workspaceId: OTHER, loopId: created.id, name: "Elsewhere" }),
    (error: unknown) => error instanceof HubError && error.status === 404,
  );
  memory.rows("loops").find((row) => row.id === created.id)!.archived_at = new Date().toISOString();
  await assert.rejects(
    () => renameLoop({ userId: USER, workspaceId: WS, loopId: created.id, name: "Gone" }),
    (error: unknown) => error instanceof HubError && error.status === 404,
  );
  const editor = readFileSync(new URL("../../web/src/pages/WorkflowEditor.tsx", import.meta.url), "utf8");
  assert.match(editor, /aria-label="Loop name"/);
  assert.match(editor, /name: name\.trim\(\)/);
  assert.match(editor, /loops\/\$\{id\}`, \{ name: trimmedName \}/);
  const route = readFileSync(new URL("../src/app.ts", import.meta.url), "utf8");
  assert.match(route, /\["POST", "PATCH"\].*loops\/:loopId/);
});
