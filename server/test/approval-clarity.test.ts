import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { formatAskedAt } from "../../shared/approval-display.js";
import { decideUseApproval, listUseApprovals } from "../src/agent-ownership.js";
import { HubError, setDbForTests } from "../src/db.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const JORDAN = "11111111-1111-4111-8111-111111111111";
const SAM = "22222222-2222-4222-8222-222222222222";
const AGENT = "33333333-3333-4333-8333-333333333333";
const TASK = "55555555-5555-4555-8555-555555555555";
const LOOP = "66666666-6666-4666-8666-666666666666";
const STEP = "77777777-7777-4777-8777-777777777777";
const APPROVAL = "88888888-8888-4888-8888-888888888888";

test("request times use the viewer's zone and a relative hint", () => {
  const when = formatAskedAt("2026-12-09T16:32:00.000Z", new Date("2026-12-09T16:37:00.000Z"), "UTC");
  assert.equal(when.absolute, "9 Dec 2026, 16:32");
  assert.equal(when.relative, "5 min ago");
});

test("an approval lists who asked, when, the kind, the agent, and the work", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.setDirectoryUser({ id: SAM, email: "sam@example.com", user_metadata: { full_name: "Sam Rivera", avatar_url: "https://example.com/sam.png" } });
    memory.setDirectoryUser({ id: JORDAN, email: "jordan@example.com", user_metadata: { full_name: "Jordan Lee" } });
    memory.rows("workspaces").push({ id: WS, name: "Northwind Studio" }, { id: OTHER, name: "Field Notes" });
    memory.rows("workspace_members").push(
      { workspace_id: WS, user_id: JORDAN, role: "owner" },
      { workspace_id: OTHER, user_id: JORDAN, role: "owner" },
      { workspace_id: WS, user_id: SAM, role: "member" },
    );
    memory.rows("agents").push({ id: AGENT, workspace_id: WS, name: "Claude", avatar_url: "/agent-icons/claude.svg", icon_key: "claude", owner_user_id: JORDAN });
    memory.rows("tasks").push({ id: TASK, workspace_id: WS, title: "Send the weekly note", brief: "Write three short bullets from last week's research." });
    memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Weekly briefing" });
    memory.rows("loop_steps").push({ id: STEP, workspace_id: WS, loop_id: LOOP, position: 1, title: "Draft", instructions: "Write the briefing in the Northwind voice.", use_approval_id: APPROVAL });
    memory.rows("agent_use_approvals").push({
      id: APPROVAL,
      workspace_id: WS,
      agent_id: AGENT,
      owner_user_id: JORDAN,
      requester_user_id: SAM,
      kind: "loop_step",
      task_id: null,
      board_task_id: null,
      loop_id: LOOP,
      loop_step_id: STEP,
      title: "Draft",
      instructions: "Write the briefing in the Northwind voice.",
      status: "pending",
      created_at: "2026-12-09T16:32:00.000Z",
      reapproval: true,
      decided_at: null,
      decided_by: null,
      decline_reason: null,
    });
    memory.rows("tasks").push({
      id: "task-pending",
      workspace_id: WS,
      title: "Blocked",
      brief: "Do not claim this.",
      status: "queued",
      is_human: false,
      assignee_agent_id: AGENT,
      pending_agent_id: AGENT,
      use_approval_status: "pending",
    });

    const listed = await listUseApprovals(JORDAN, WS);
    const row = listed.approvals[0];
    assert.equal(row?.requester.name, "Sam Rivera");
    assert.equal(row?.requester.email, "sam@example.com");
    assert.equal(row?.requester.avatar_url, "https://example.com/sam.png");
    assert.equal(row?.requested_at, "2026-12-09T16:32:00.000Z");
    assert.equal(row?.kind, "loop_step");
    assert.equal(row?.agent.name, "Claude");
    assert.equal(row?.agent.icon_key, "claude");
    assert.equal(row?.loop?.name, "Weekly briefing");
    assert.equal(row?.loop?.step_number, 2);
    assert.equal(row?.loop?.step_title, "Draft");
    assert.match(row?.loop?.instructions ?? "", /Northwind voice/);
    assert.equal(row?.reapproval, true);
    assert.equal(row?.show_workspace, true);
    assert.equal(row?.workspace_name, "Northwind Studio");
    assert.equal(row?.status, "pending");

    const claimed = await memory.rpc("claim_task", { p_task_id: "task-pending", p_agent_id: AGENT });
    assert.equal(claimed.data, null);
    const visible = await memory.rpc("tasks_for_agent", { p_agent_id: AGENT });
    assert.equal((visible.data as { id: string }[]).some((row) => row.id === "task-pending"), false);
  } finally {
    setDbForTests(null);
  }
});

test("declining records who decided and the reason", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.setDirectoryUser({ id: JORDAN, email: "jordan@example.com", user_metadata: { full_name: "Jordan Lee" } });
    memory.setDirectoryUser({ id: SAM, email: "sam@example.com", user_metadata: { full_name: "Sam Rivera" } });
    memory.rows("workspaces").push({ id: WS, name: "Northwind Studio" });
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: JORDAN, role: "owner" }, { workspace_id: WS, user_id: SAM, role: "member" });
    memory.rows("agents").push({ id: AGENT, workspace_id: WS, name: "Claude", owner_user_id: JORDAN });
    memory.rows("tasks").push({ id: TASK, workspace_id: WS, title: "Send the weekly note", brief: "Three bullets.", status: "queued" });
    memory.rows("agent_use_approvals").push({
      id: APPROVAL,
      workspace_id: WS,
      agent_id: AGENT,
      owner_user_id: JORDAN,
      requester_user_id: SAM,
      kind: "task",
      task_id: TASK,
      board_task_id: null,
      loop_id: null,
      loop_step_id: null,
      title: "Send the weekly note",
      instructions: "Three bullets.",
      status: "pending",
      created_at: "2026-12-09T16:00:00.000Z",
      reapproval: false,
    });

    await decideUseApproval({ userId: JORDAN, workspaceId: WS, approvalId: APPROVAL, decision: "declined", reason: "  That assistant is booked this week.  " });
    const listed = await listUseApprovals(SAM, WS);
    const row = listed.approvals[0];
    assert.equal(row?.status, "declined");
    assert.equal(row?.decline_reason, "That assistant is booked this week.");
    assert.equal(row?.decider?.name, "Jordan Lee");
    assert.equal(row?.decider?.email, "jordan@example.com");
    assert.ok(row?.decided_at);
    assert.equal(row?.task?.title, "Send the weekly note");
    assert.equal(row?.task?.brief, "Three bullets.");
    assert.equal(row?.show_workspace, false);
    assert.equal(row?.mine, false);

    await assert.rejects(
      () => decideUseApproval({ userId: JORDAN, workspaceId: WS, approvalId: APPROVAL, decision: "approved" }),
      (error: unknown) => error instanceof HubError && error.status === 409,
    );
  } finally {
    setDbForTests(null);
  }
});

test("a missing requester is shown as a deleted user", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.setDirectoryUser({ id: JORDAN, email: "jordan@example.com", user_metadata: { full_name: "Jordan Lee" } });
    memory.rows("workspaces").push({ id: WS, name: "Northwind Studio" });
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: JORDAN, role: "owner" });
    memory.rows("agents").push({ id: AGENT, workspace_id: WS, name: "Claude", owner_user_id: JORDAN });
    memory.rows("loops").push({ id: LOOP, workspace_id: WS, name: "Weekly briefing" });
    memory.rows("loop_steps").push({ id: STEP, workspace_id: WS, loop_id: LOOP, position: 0, title: "Draft", instructions: "Write it.", use_approval_id: APPROVAL });
    memory.rows("agent_use_approvals").push({
      id: APPROVAL,
      workspace_id: WS,
      agent_id: AGENT,
      owner_user_id: JORDAN,
      requester_user_id: null,
      kind: "loop_step",
      loop_id: LOOP,
      loop_step_id: STEP,
      title: "Draft",
      instructions: "Write it.",
      status: "approved",
      created_at: "2026-12-09T16:32:00.000Z",
      reapproval: false,
    });
    const listed = await listUseApprovals(JORDAN, WS);
    assert.equal(listed.approvals[0]?.requester.name, "Deleted user");
    assert.equal(listed.approvals[0]?.requester.email, null);
    assert.equal(listed.approvals[0]?.status, "approved");
    assert.equal(listed.approvals[0]?.loop?.step_number, 1);
  } finally {
    setDbForTests(null);
  }
});

test("deleting an agent owner is reassigned or refused, never set null", () => {
  const sql = readFileSync(fileURLToPath(new URL("../../supabase/migrations/20261209220000_approval_clarity.sql", import.meta.url)), "utf8");
  assert.match(sql, /reassign_agents_on_user_delete/);
  assert.match(sql, /foreign key \(owner_user_id\) references auth\.users \(id\) on delete restrict/);
  assert.match(sql, /nobody else in the workspace to take them/);
  assert.doesNotMatch(sql, /owner_user_id\) references auth\.users \(id\) on delete set null/i);
  assert.match(sql, /decided_by/);
  assert.match(sql, /decline_reason/);
  assert.match(sql, /reapproval/);
  assert.match(sql, /status = 'pending'/);
  assert.match(sql, /requester_user_id\) references auth\.users \(id\) on delete set null/);
  assert.doesNotMatch(sql, /delete from public\.agent_use_approvals\s+where requester_user_id = old\.id;/);
});
