import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { displayNameError, nameFromEmail } from "../../shared/display-name.js";
import { setDbForTests } from "../src/db.js";
import { listAgentDirectory } from "../src/agent-ownership.js";
import { MemoryDb } from "./memory-db.js";

test("a display name is trimmed and limited to 80 characters", () => {
  assert.equal(displayNameError("  "), "Enter your name.");
  assert.equal(displayNameError("a".repeat(81)), "Name must be 80 characters or fewer.");
  assert.equal(displayNameError("  Jordan Lee  "), null);
  assert.equal(nameFromEmail("sam.rivera@example.com"), "Sam Rivera");
});

test("a profile name is used before the email name", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    const sam = "22222222-2222-4222-8222-222222222222";
    const ws = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    memory.setDirectoryUser({ id: sam, email: "sam.rivera@example.com", user_metadata: {} });
    memory.rows("workspace_members").push({ workspace_id: ws, user_id: sam, role: "member" });
    memory.rows("agents").push({ id: "agent-1", workspace_id: ws, name: "Claude", owner_user_id: sam, created_by: sam, is_active: true, capabilities: [] });
    memory.rows("profiles").push({ user_id: sam, display_name: "Sam Rivera" });
    const listed = await listAgentDirectory(sam, ws);
    assert.equal(listed.agents[0]?.owner_name, "Sam Rivera");
  } finally {
    setDbForTests(null);
  }
});

test("profiles are removed with the user and only the owner can edit their row", () => {
  const sql = readFileSync(fileURLToPath(new URL("../../supabase/migrations/20261209260000_display_names.sql", import.meta.url)), "utf8");
  assert.match(sql, /references auth\.users \(id\) on delete cascade/);
  assert.match(sql, /user_id = \(select auth\.uid\(\)\)/);
  assert.match(sql, /profiles_select/);
});
