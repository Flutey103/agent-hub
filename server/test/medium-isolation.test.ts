import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { app } from "../src/app.js";
import { createDesignBuild } from "../src/design-build.js";
import { issueDesignShare } from "../src/design-systems.js";
import { HubError, setDbForTests } from "../src/db.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_WS = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ADMIN = "11111111-1111-4111-8111-111111111111";
const OWNER = "22222222-2222-4222-8222-222222222222";
const STRANGER = "33333333-3333-4333-8333-333333333333";
const ADMIN_AGENT = "44444444-4444-4444-8444-444444444444";
const OWNER_AGENT = "55555555-5555-4555-8555-555555555555";
const TASK = "66666666-6666-4666-8666-666666666666";
const root = resolve(import.meta.dirname, "../..");

function seed(memory: MemoryDb) {
  memory.rows("workspace_members").push(
    { workspace_id: WS, user_id: ADMIN, role: "admin" },
    { workspace_id: WS, user_id: OWNER, role: "member" },
    { workspace_id: OTHER_WS, user_id: STRANGER, role: "owner" },
  );
  memory.rows("agents").push(
    { id: ADMIN_AGENT, workspace_id: WS, name: "Admin bot", is_active: true, owner_user_id: ADMIN, created_by: ADMIN },
    { id: OWNER_AGENT, workspace_id: WS, name: "Owner bot", is_active: true, owner_user_id: OWNER, created_by: OWNER },
  );
}

test("M-3 parks a design share or build until the other assistant owner approves", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("design_systems").push({ id: "sys-1", workspace_id: WS, name: "Northwind", slug: "northwind", is_default: true });

    const ownShare = await issueDesignShare({ userId: ADMIN, workspaceId: WS, agentId: ADMIN_AGENT });
    assert.equal(ownShare.created, true);
    assert.equal(ownShare.task.assignee_agent_id, ADMIN_AGENT);
    assert.equal(ownShare.task.use_approval_status ?? null, null);

    const crossShare = await issueDesignShare({ userId: ADMIN, workspaceId: WS, agentId: OWNER_AGENT });
    assert.equal(crossShare.created, true);
    assert.equal(crossShare.task.assignee_agent_id, null);
    assert.equal(crossShare.task.pending_agent_id, OWNER_AGENT);
    assert.equal(crossShare.task.use_approval_status, "pending");
    assert.equal(memory.rows("agent_use_approvals").some((row) => row.agent_id === OWNER_AGENT && row.status === "pending" && row.owner_user_id === OWNER), true);

    const again = await issueDesignShare({ userId: ADMIN, workspaceId: WS, agentId: OWNER_AGENT });
    assert.equal(again.created, false);
    assert.equal(again.task.id, crossShare.task.id);

    await assert.rejects(
      () => issueDesignShare({ userId: OWNER, workspaceId: WS, agentId: OWNER_AGENT }),
      (error: unknown) => error instanceof HubError && error.status === 403,
    );

    const ownBuild = await createDesignBuild({
      userId: ADMIN,
      workspaceId: WS,
      agentId: ADMIN_AGENT,
      repoUrl: "https://github.com/acme/kit",
      coverage: ["tokens"],
      systemId: "sys-1",
    });
    assert.equal(ownBuild.task.assignee_agent_id, ADMIN_AGENT);

    const crossBuild = await createDesignBuild({
      userId: ADMIN,
      workspaceId: WS,
      agentId: OWNER_AGENT,
      repoUrl: "https://github.com/acme/kit",
      coverage: ["tokens"],
      name: "Second",
    });
    assert.equal(crossBuild.task.assignee_agent_id, null);
    assert.equal(crossBuild.task.pending_agent_id, OWNER_AGENT);
    assert.equal(crossBuild.task.use_approval_status, "pending");
  } finally {
    setDbForTests(null);
  }
});

test("L-1 checks workspace membership before the service-role task lookup", async () => {
  const source = readFileSync(resolve(root, "server/src/app.ts"), "utf8");
  const start = source.indexOf('api.post("/workspaces/:workspaceId/tasks/:taskId/changes"');
  const end = source.indexOf('api.get("/workspaces/:workspaceId/agent-directory"');
  const handler = source.slice(start, end);
  const membership = handler.indexOf("await requireMembership(user.id, c.req.param(\"workspaceId\"))");
  const lookup = handler.indexOf('db.from("tasks").select("loop_run_id, stage_index")');
  const auth = handler.indexOf("await authenticateUser(c.req.raw)");
  assert.ok(auth >= 0 && membership > auth);
  assert.ok(lookup > membership);

  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seed(memory);
    memory.rows("tasks").push({
      id: TASK,
      workspace_id: WS,
      title: "Needs a note",
      brief: "Private brief",
      status: "awaiting_human",
      is_human: true,
      created_by: ADMIN,
    });
    memory.setUser({ id: STRANGER, email: "cam@example.com" });
    const hidden = await app.request(`http://localhost/api/workspaces/${WS}/tasks/${TASK}/changes`, {
      method: "POST",
      headers: { authorization: "Bearer session", "content-type": "application/json" },
      body: JSON.stringify({ note: "Please change this." }),
    });
    assert.equal(hidden.status, 404);
    assert.equal(memory.rows("tasks")[0].brief, "Private brief");

    memory.setUser({ id: ADMIN, email: "ada@example.com" });
    const ok = await app.request(`http://localhost/api/workspaces/${WS}/tasks/${TASK}/changes`, {
      method: "POST",
      headers: { authorization: "Bearer session", "content-type": "application/json" },
      body: JSON.stringify({ note: "Please change this." }),
    });
    assert.equal(ok.status, 200);
  } finally {
    setDbForTests(null);
  }
});
