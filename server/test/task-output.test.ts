import assert from "node:assert/strict";
import { test } from "node:test";
import { app } from "../src/app.js";
import { setDbForTests } from "../src/db.js";
import { listInbox } from "../src/inbox-mail.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_WS = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

test("only a member can read a step's full output", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.rows("workspace_members").push(
      { workspace_id: WS, user_id: USER, role: "owner" },
      { workspace_id: OTHER_WS, user_id: OTHER, role: "owner" },
    );
    memory.rows("loops").push({ id: "loop-1", workspace_id: WS, name: "Weekly" });
    memory.rows("loop_runs").push({ id: "run-1", workspace_id: WS, loop_id: "loop-1" });
    memory.rows("tasks").push({
      id: "step-1",
      workspace_id: WS,
      title: "Draft the note",
      brief: "Write the note.",
      result_summary: "### The full note\n\nThe vendor asked for the price list.",
      status: "done",
      loop_run_id: "run-1",
      completed_at: "2026-12-09T12:00:00.000Z",
      updated_at: "2026-12-09T12:00:00.000Z",
      created_at: "2026-12-09T11:00:00.000Z",
    });
    memory.rows("tasks").push({
      id: "blank-1",
      workspace_id: WS,
      title: "Empty",
      brief: " ",
      result_summary: "",
      status: "done",
      updated_at: "2026-12-09T12:00:00.000Z",
      created_at: "2026-12-09T12:00:00.000Z",
    });

    memory.setUser({ id: USER, email: "ada@example.com" });
    const ok = await app.request(`http://localhost/api/workspaces/${WS}/tasks/step-1/output`, { headers: { authorization: "Bearer session" } });
    assert.equal(ok.status, 200);
    const body = await ok.json() as { title: string; loop_name: string; output: string; at: string };
    assert.equal(body.title, "Draft the note");
    assert.equal(body.loop_name, "Weekly");
    assert.match(body.output, /The full note/);
    assert.equal(body.at, "2026-12-09T12:00:00.000Z");

    const listed = await listInbox(USER, WS, {});
    const message = listed.items.find((item) => item.item_key === "task:step-1");
    assert.match(message?.body ?? "", /\/tasks\/step-1\/output/);
    assert.equal((message?.body ?? "").includes("/loops/"), false);
    const blank = listed.items.find((item) => item.item_key === "task:blank-1");
    assert.equal((blank?.body ?? "").includes("View full output"), false);

    memory.setUser({ id: OTHER, email: "bea@example.com" });
    const hidden = await app.request(`http://localhost/api/workspaces/${WS}/tasks/step-1/output`, { headers: { authorization: "Bearer session" } });
    assert.equal(hidden.status, 404);
    const hiddenBody = await hidden.json() as { error?: string; output?: string };
    assert.equal(hiddenBody.output, undefined);
    assert.equal(JSON.stringify(hiddenBody).includes("The full note"), false);

    memory.setUser(null);
    const anon = await app.request(`http://localhost/api/workspaces/${WS}/tasks/step-1/output`);
    assert.equal(anon.status, 401);
  } finally {
    setDbForTests(null);
  }
});
