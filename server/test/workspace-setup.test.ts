import assert from "node:assert/strict";
import { test } from "node:test";
import { signUpSubtitle } from "../../web/src/lib/auth-copy.js";
import { workspaceSetupPhase } from "../../shared/workspace-setup.js";
import { app } from "../src/app.js";
import { setDbForTests } from "../src/db.js";
import { MemoryDb } from "./memory-db.js";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

test("a signed-in person with no workspace is set up, and a failure is not the old invite-only claim", () => {
  const settingUp = workspaceSetupPhase({ loadError: null, loaded: true, workspaceCount: 0, heal: "idle" });
  assert.equal(settingUp.phase, "setting-up");
  assert.equal(settingUp.body, "Setting up your workspace…");
  assert.equal(settingUp.body.includes("one workspace"), false);
  assert.equal(settingUp.body.includes("Nothing matches"), false);

  const failed = workspaceSetupPhase({ loadError: null, loaded: true, workspaceCount: 0, heal: "failed" });
  assert.equal(failed.phase, "blocked");
  assert.equal(failed.title, "Couldn't set up your workspace");
  assert.match(failed.body, /Refresh the page/);
  assert.equal(failed.body.includes("one workspace"), false);
  assert.equal(failed.body.includes("Nothing matches"), false);

  const invited = workspaceSetupPhase({ loadError: null, loaded: true, workspaceCount: 0, heal: "invite" });
  assert.equal(invited.phase, "blocked");
  assert.equal(invited.title, "Invite only");
  assert.match(invited.body, /invite waiting/);

  const ready = workspaceSetupPhase({ loadError: null, loaded: true, workspaceCount: 2, heal: "idle" });
  assert.equal(ready.phase, "ready");

  const loading = workspaceSetupPhase({ loadError: null, loaded: false, workspaceCount: 0, heal: "idle" });
  assert.equal(loading.phase, "loading");

  assert.match(signUpSubtitle, /your own workspace/);
  assert.equal(signUpSubtitle.includes("Early access may be closed"), false);
});

test("self-heal provisions only the caller, once, and skips a pending invite", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    const anon = await app.request("http://localhost/api/account/workspace", { method: "POST" });
    assert.equal(anon.status, 401);
    assert.equal(memory.rows("workspaces").length, 0);

    memory.setUser({ id: USER, email: "ada@example.com" });
    memory.rows("workspace_invites").push({
      email: "Ada@example.com",
      status: "pending",
      expires_at: "2099-01-01T00:00:00.000Z",
    });
    const skipped = await app.request("http://localhost/api/account/workspace", {
      method: "POST",
      headers: { authorization: "Bearer session", "content-type": "application/json" },
      body: JSON.stringify({ userId: OTHER }),
    });
    assert.equal(skipped.status, 200);
    const skippedBody = await skipped.json() as { workspaceId: string | null; skipped: string | null };
    assert.equal(skippedBody.skipped, "invite");
    assert.equal(skippedBody.workspaceId, null);
    assert.equal(memory.rows("workspaces").length, 0);
    assert.equal(memory.rows("workspace_members").some((row) => row.user_id === OTHER), false);

    memory.rows("workspace_invites").splice(0, memory.rows("workspace_invites").length);
    const first = await app.request("http://localhost/api/account/workspace", {
      method: "POST",
      headers: { authorization: "Bearer session", "content-type": "application/json" },
      body: JSON.stringify({ userId: OTHER }),
    });
    assert.equal(first.status, 200);
    const created = await first.json() as { workspaceId: string; skipped: string | null };
    assert.equal(created.skipped, null);
    assert.ok(created.workspaceId);
    const second = await app.request("http://localhost/api/account/workspace", {
      method: "POST",
      headers: { authorization: "Bearer session" },
    });
    const again = await second.json() as { workspaceId: string };
    assert.equal(again.workspaceId, created.workspaceId);
    assert.equal(memory.rows("workspaces").length, 1);
    assert.equal(memory.rows("workspace_members").filter((row) => row.user_id === USER).length, 1);
    assert.equal(memory.rows("workspace_members").some((row) => row.user_id === OTHER), false);

    const old = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    memory.rows("workspaces").push({ id: old, name: "Old", slug: "personal-old", created_by: OTHER, archived_at: "2026-01-01T00:00:00.000Z" });
    memory.rows("workspace_members").push({ workspace_id: old, user_id: OTHER, role: "owner" });
    memory.setUser({ id: OTHER, email: "bea@example.com" });
    const healed = await app.request("http://localhost/api/account/workspace", {
      method: "POST",
      headers: { authorization: "Bearer session" },
    });
    const fresh = await healed.json() as { workspaceId: string };
    assert.notEqual(fresh.workspaceId, old);
    const archived = memory.rows("workspaces").find((row) => row.id === old);
    assert.equal(archived?.archived_at, "2026-01-01T00:00:00.000Z");
    assert.equal(memory.rows("workspace_members").filter((row) => row.user_id === OTHER).length, 2);
  } finally {
    setDbForTests(null);
  }
});
