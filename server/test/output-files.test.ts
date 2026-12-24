import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { HubError, setDbForTests } from "../src/db.js";
import { setLoopStorageForTests } from "../src/loop-files.js";
import { readTaskOutput } from "../src/task-output.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const RUN = "77777777-7777-4777-8777-777777777777";
const OTHER_RUN = "66666666-6666-4666-8666-666666666666";
const TASK = "88888888-8888-4888-8888-888888888888";
const EARLIER = "99999999-9999-4999-8999-999999999999";

test("full output includes files from every step of the run", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  setLoopStorageForTests({ put: async () => {}, sign: async (path) => `https://files.example/${path}` });
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
    memory.rows("loops").push({ id: "loop-1", workspace_id: WS, name: "Weekly", slug: "weekly" });
    memory.rows("loop_runs").push({ id: RUN, workspace_id: WS, loop_id: "loop-1", status: "done" }, { id: OTHER_RUN, workspace_id: WS, loop_id: "loop-1", status: "done" });
    memory.rows("tasks").push(
      { id: EARLIER, workspace_id: WS, title: "Write the report", status: "done", result_summary: "Drafted.", loop_run_id: RUN, stage_index: 0 },
      { id: TASK, workspace_id: WS, title: "Weekly: finished", status: "done", result_summary: "The report is ready.", loop_run_id: RUN, stage_index: 1, system_kind: "loop_delivery" },
    );
    memory.rows("loop_files").push(
      { id: "file-pdf", workspace_id: WS, loop_run_id: RUN, task_id: EARLIER, name: "report.pdf", content_type: "application/pdf", size_bytes: 1200, step_position: 0, storage_path: "ws/report.pdf" },
      { id: "file-other", workspace_id: WS, loop_run_id: OTHER_RUN, task_id: "task-other", name: "other.pdf", content_type: "application/pdf", size_bytes: 10, step_position: 0, storage_path: "ws/other.pdf" },
    );
    const output = await readTaskOutput(USER, WS, TASK);
    assert.equal(output.files.length, 1);
    assert.equal(output.files[0]?.name, "report.pdf");
    assert.equal(output.files[0]?.content_type, "application/pdf");
    assert.match(output.files[0]?.url ?? "", /report\.pdf/);
    assert.equal(output.files.some((file) => file.name === "other.pdf"), false);
    await assert.rejects(() => readTaskOutput("33333333-3333-4333-8333-333333333333", WS, TASK), (error: unknown) => error instanceof HubError && error.status === 404);
    const page = readFileSync(new URL("../../web/src/pages/TaskOutput.tsx", import.meta.url), "utf8");
    const message = readFileSync(new URL("../../web/src/pages/Inbox.tsx", import.meta.url), "utf8");
    assert.match(page, /InboxAttachments/);
    assert.match(message, /InboxAttachments/);
    assert.match(message, /taskIdFromMail/);
  } finally {
    setLoopStorageForTests(null);
    setDbForTests(null);
  }
});
