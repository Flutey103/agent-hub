import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setDbForTests, HubError } from "../src/db.js";
import { createFolder, deleteFolder, fileLoopStepDocument, isDocumentDestination, listFoldersFor, moveDocument } from "../src/document-folders.js";
import { createKnowledge, knowledgeWriteError } from "../src/knowledge.js";
import { advanceLoop, saveLoopSteps, setLoopDesignSystem } from "../src/loops.js";
import type { Task } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const JORDAN = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
const AGENT = "33333333-3333-4333-8333-333333333333";
const LOOP = "66666666-6666-4666-8666-666666666666";
const RUN = "77777777-7777-4777-8777-777777777777";
const TASK = "88888888-8888-4888-8888-888888888888";

function seed(memory: MemoryDb) {
  memory.rows("workspace_members").push(
    { workspace_id: WS, user_id: JORDAN, role: "owner", created_at: "2026-01-01T00:00:00.000Z" },
    { workspace_id: WS, user_id: SAM, role: "member", created_at: "2026-01-02T00:00:00.000Z" },
  );
  memory.rows("agents").push({ id: AGENT, workspace_id: WS, name: "Claude", is_active: true, owner_user_id: JORDAN, created_by: JORDAN });
  memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Sales Report", slug: "sales", is_active: true, archived_at: null });
  memory.rows("loop_runs").push({ id: RUN, workspace_id: WS, loop_id: LOOP, status: "running", current_stage: 0 });
  memory.rows("knowledge_folders").push({ id: "personal-jordan", workspace_id: WS, parent_id: null, name: "Personal", owner_user_id: JORDAN, kind: "personal" });
  memory.rows("knowledge_folders").push({ id: "personal-sam", workspace_id: WS, parent_id: null, name: "Personal", owner_user_id: SAM, kind: "personal" });
}

test("the folder migration keeps personal rows private and leaves existing documents unfiled", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/20261214103148_document_folders.sql", import.meta.url), "utf8");
  assert.match(sql, /force row level security/);
  assert.match(sql, /kind = 'shared' or owner_user_id = \(select auth\.uid\(\)\)/);
  assert.match(sql, /folder_id is null or \(select private\.knowledge_folder_visible\(folder_id\)\)/);
  assert.match(sql, /Existing documents stay unfiled/);
  assert.doesNotMatch(sql, /create or replace function private\.create_profile_for_user/i);
  assert.doesNotMatch(sql, /create or replace function private\.reassign_agents_on_user_delete/i);
  assert.match(sql, /reassign_personal_folders_on_user_delete/);
});

test("design systems are not a document destination", () => {
  assert.equal(isDocumentDestination({ kind: "design" }), false);
  assert.equal(isDocumentDestination({ kind: "shared" }), true);
  assert.equal(isDocumentDestination({ kind: "personal" }), true);
  const sql = readFileSync(new URL("../../supabase/migrations/20261214120124_design_system_area.sql", import.meta.url), "utf8");
  assert.match(sql, /reject_document_in_design_folder/);
  assert.match(sql, /kind in \('shared', 'personal', 'design'\)/);
  assert.doesNotMatch(sql, /delete from public\.knowledge_documents/i);
  assert.match(sql, /set folder_id = null/);
});

test("a document cannot move into Design systems, and a loop can attach one", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("knowledge_folders").push({ id: "design-area", workspace_id: WS, parent_id: null, name: "Design systems", owner_user_id: null, kind: "design" });
    memory.rows("knowledge_documents").push({ id: "doc-1", workspace_id: WS, title: "Notes", kind: "document", folder_id: null });
    memory.rows("design_systems").push({ id: "system-1", workspace_id: WS, name: "Inovus Medical Design System", slug: "inovus", is_default: true });
    await assert.rejects(() => moveDocument({ userId: JORDAN, workspaceId: WS, documentId: "doc-1", folderId: "design-area" }), (error: unknown) => error instanceof HubError && error.status === 400 && /Design systems are not a place for documents/.test(error.message));
    assert.equal(memory.rows("knowledge_documents")[0]?.folder_id, null);
    await assert.rejects(
      () => createKnowledge({ workspaceId: WS, title: "Tokens", markdown: "Colours.", source: "manual", userId: JORDAN, folderId: "design-area" }),
      (error: unknown) => error instanceof HubError && error.status === 400 && /Design systems are not a place for documents/.test(error.message),
    );
    assert.equal(memory.rows("knowledge_documents").some((row) => row.title === "Tokens"), false);
    const trigger = knowledgeWriteError("Design systems are not a place for documents", "Could not create the document");
    assert.equal(trigger.status, 400);
    assert.match(trigger.message, /Design systems are not a place for documents/);
    const listed = await listFoldersFor(JORDAN, WS);
    assert.equal(listed.some((folder) => folder.kind === "design"), false);
    const attached = await setLoopDesignSystem({ userId: JORDAN, workspaceId: WS, loopId: LOOP, designSystemId: "system-1" });
    assert.equal(attached.design_system_id, "system-1");
    const cleared = await setLoopDesignSystem({ userId: JORDAN, workspaceId: WS, loopId: LOOP, designSystemId: null });
    assert.equal(cleared.design_system_id, null);
  } finally {
    setDbForTests(null);
  }
});

test("folders can be nested, and another member cannot see Personal", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    const sales = await createFolder({ userId: JORDAN, workspaceId: WS, name: "Sales reports", parentId: null });
    const quarter = await createFolder({ userId: JORDAN, workspaceId: WS, name: "Q1", parentId: sales.id });
    assert.equal(quarter.parent_id, sales.id);
    const jordan = await listFoldersFor(JORDAN, WS);
    const sam = await listFoldersFor(SAM, WS);
    assert.equal(jordan.some((folder) => folder.id === "personal-jordan"), true);
    assert.equal(jordan.some((folder) => folder.id === "personal-sam"), false);
    assert.equal(sam.some((folder) => folder.id === "personal-jordan"), false);
    assert.equal(sam.some((folder) => folder.id === sales.id), true);
  } finally {
    setDbForTests(null);
  }
});

test("deleting a folder asks before moving its documents up", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    const sales = await createFolder({ userId: JORDAN, workspaceId: WS, name: "Sales reports", parentId: null });
    memory.rows("knowledge_documents").push({ id: "doc-1", workspace_id: WS, title: "May", kind: "document", folder_id: sales.id });
    await assert.rejects(() => deleteFolder({ userId: JORDAN, workspaceId: WS, folderId: sales.id }), (error: unknown) => error instanceof HubError && error.status === 409);
    assert.equal(memory.rows("knowledge_documents")[0]?.folder_id, sales.id);
    const removed = await deleteFolder({ userId: JORDAN, workspaceId: WS, folderId: sales.id, confirm: true });
    assert.equal(removed.moved_documents, 1);
    assert.equal(memory.rows("knowledge_documents")[0]?.folder_id, null);
    assert.equal(memory.rows("knowledge_folders").some((row) => row.id === sales.id), false);
  } finally {
    setDbForTests(null);
  }
});

test("a document can move into a folder, and a loop step saves there only when asked", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    const sales = await createFolder({ userId: JORDAN, workspaceId: WS, name: "Sales reports", parentId: null });
    memory.rows("knowledge_documents").push({ id: "doc-1", workspace_id: WS, title: "Notes", kind: "document", folder_id: null });
    const moved = await moveDocument({ userId: JORDAN, workspaceId: WS, documentId: "doc-1", folderId: sales.id });
    assert.equal(moved.folder_id, sales.id);
    await assert.rejects(() => moveDocument({ userId: SAM, workspaceId: WS, documentId: "doc-1", folderId: "personal-jordan" }), (error: unknown) => error instanceof HubError && error.status === 404);

    memory.rows("loop_steps").push({ id: "step-0", workspace_id: WS, loop_id: LOOP, position: 0, kind: "agent", title: "Draft", instructions: "Write.", agent_id: AGENT, expected_output: "brief", completion_mode: "progress", document_destination: "none" });
    const task = { id: TASK, workspace_id: WS, title: "Sales Report: Draft", brief: "Write.", status: "done", priority: 3, assignee_agent_id: AGENT, is_human: false, loop_run_id: RUN, stage_index: 0, result_summary: "Revenue was up.", input_artifact_ids: [], output_artifact_ids: [] } as unknown as Task;
    memory.rows("tasks").push({ ...task });
    await advanceLoop(task);
    assert.equal(memory.rows("knowledge_documents").some((row) => row.source_task_id === TASK), false);

    memory.rows("loop_runs")[0]!.status = "running";
    memory.rows("loop_steps")[0]!.document_destination = "folder";
    memory.rows("loop_steps")[0]!.document_folder_id = sales.id;
    memory.rows("tasks")[0]!.id = "task-2";
    await advanceLoop({ ...task, id: "task-2" });
    const filed = memory.rows("knowledge_documents").find((row) => row.source_task_id === "task-2");
    assert.equal(filed?.folder_id, sales.id);
    assert.match(String(filed?.title), /Sales Report: Draft/);

    memory.rows("loop_steps")[0]!.document_folder_id = null;
    memory.rows("tasks").push({ ...task, id: "task-3" });
    const fallback = await fileLoopStepDocument(
      { id: LOOP, workspace_id: WS, name: "Sales Report" },
      { kind: "agent", title: "Draft", agent_id: AGENT, document_destination: "folder", document_folder_id: null },
      { id: "task-3", result_summary: "Still here." },
    );
    assert.equal(fallback.filed, true);
    assert.equal(fallback.folder_id, null);
    assert.match(fallback.note ?? "", /removed/);
  } finally {
    setDbForTests(null);
  }
});

test("saving a loop keeps no folder unless one is chosen", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    const sales = await createFolder({ userId: JORDAN, workspaceId: WS, name: "Sales reports", parentId: null });
    const saved = await saveLoopSteps({
      userId: JORDAN,
      workspaceId: WS,
      loopId: LOOP,
      steps: [
        { kind: "agent", title: "Draft", instructions: "Write.", agent_id: AGENT, expected_output: "brief", completion_mode: "read" },
        { kind: "agent", title: "File it", instructions: "Save.", agent_id: AGENT, expected_output: "brief", document_destination: "folder", document_folder_id: sales.id },
        { kind: "agent", title: "Mine", instructions: "Keep.", agent_id: AGENT, expected_output: "brief", document_destination: "personal" },
      ],
    });
    assert.equal(saved.steps[0]?.document_destination, "none");
    assert.equal(saved.steps[0]?.document_folder_id, null);
    assert.equal(saved.steps[1]?.document_destination, "folder");
    assert.equal(saved.steps[1]?.document_folder_id, sales.id);
    assert.equal(saved.steps[2]?.document_destination, "personal");
    assert.equal(saved.steps[2]?.document_folder_id, null);
  } finally {
    setDbForTests(null);
  }
});
