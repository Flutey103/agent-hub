import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setDbForTests } from "../src/db.js";
import { HubError } from "../src/db.js";
import { setLoopStorageForTests } from "../src/loop-files.js";
import { approveLoopApproval, createNamedLoop, requestRework, respondToLoopApproval, saveLoopSchedule, saveLoopSteps, setLoopPaused, startDueLoops, startLoop } from "../src/loops.js";
import * as hub from "../src/hub.js";
import { runTool } from "../src/tools.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER = "11111111-1111-4111-8111-111111111111";
const STRANGER = "22222222-2222-4222-8222-222222222222";
const CLAUDE = "33333333-3333-4333-8333-333333333333";
const GROK = "44444444-4444-4444-8444-444444444444";

function person(id: string, slug: string): Agent {
  return {
    id,
    slug,
    name: slug,
    provider: "other",
    model: null,
    mode: "connected",
    capabilities: ["editing"],
    system_prompt: null,
    is_active: true,
    workspace_id: WS,
    created_by: USER,
    oauth_client_id: null,
    avatar_url: null,
    avatar_source: null,
    client_uri: null,
    logo_uri: null,
    website_url: null,
    connection_key: null,
  };
}

test("a loop step is claimed in order, approved in the inbox, and can be sent back", async () => {
  const memory = new MemoryDb();
  const stored = new Map<string, Uint8Array>();
  setDbForTests(memory.client() as never);
  setLoopStorageForTests({
    async put(path, bytes) {
      stored.set(path, bytes);
    },
    async sign(path) {
      return `https://example.test/${path}`;
    },
  });
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" }, { workspace_id: OTHER, user_id: STRANGER, role: "owner" });
  memory.rows("agents").push({ ...person(CLAUDE, "claude"), is_active: true }, { ...person(GROK, "grok"), is_active: true });

  const created = await createNamedLoop({ userId: USER, workspaceId: WS, name: "Weekly briefing" });
  assert.equal(memory.rows("loops").find((row) => row.id === created.id)?.is_active, false);
  const createdRow = memory.rows("loops").find((row) => row.id === created.id);
  assert.ok(createdRow);
  createdRow.is_active = true;
  await assert.rejects(() => createNamedLoop({ userId: STRANGER, workspaceId: WS, name: "Nope" }), (error: unknown) => error instanceof HubError && error.status === 404);
  memory.rows("loop_steps").push({ id: "existing-review", workspace_id: WS, loop_id: created.id, position: 1, kind: "approval", title: "Approve", instructions: "Read it." });
  const saved = await saveLoopSteps({
    userId: USER,
    workspaceId: WS,
    loopId: created.id,
    steps: [
      { kind: "agent", title: "Research", instructions: "Collect the week.", agent_id: CLAUDE },
      { kind: "approval", title: "Approve", instructions: "Read it.", completion_mode: "approval" },
      { kind: "agent", title: "Publish", instructions: "Post it.", agent_id: GROK },
    ],
  });
  assert.deepEqual(
    saved.steps.map((step) => step.position),
    [0, 1, 2],
  );

  const started = await startLoop(created.id, { userId: USER });
  assert.ok(started.first_task_id);
  const listed = await hub.listMyTasks(person(CLAUDE, "claude"));
  const step = listed.find((task) => task.id === started.first_task_id);
  assert.equal(step?.kind, "loop_step");
  assert.equal(step?.status, "queued");
  const claim = await hub.claimTask(person(CLAUDE, "claude"), { task_id: started.first_task_id! });
  assert.equal(claim.task.kind, "loop_step");
  assert.equal((claim.task as { next_is_approval?: boolean }).next_is_approval, true);

  const attached = (await runTool(person(CLAUDE, "claude"), "put_loop_file", {
    task_id: started.first_task_id,
    filename: "brief.md",
    content_base64: Buffer.from("sample brief").toString("base64"),
    media_type: "text/markdown",
  })) as { name: string };
  assert.equal(attached.name, "brief.md");
  assert.equal(stored.size, 1);
  await assert.rejects(
    () =>
      runTool(person(CLAUDE, "claude"), "put_loop_file", {
        task_id: started.first_task_id,
        filename: "huge.bin",
        content_base64: "A".repeat(12_000_000),
        media_type: "text/plain",
      }),
    /8 MB/,
  );

  const finished = (await runTool(person(CLAUDE, "claude"), "submit_for_approval", {
    task_id: started.first_task_id,
    summary: "Three notes from the week.",
  })) as { status: string };
  assert.equal(finished.status, "done");
  const approval = memory.rows("loop_approvals").find((row) => row.status === "open");
  assert.ok(approval);
  assert.equal(approval?.summary, "Three notes from the week.");
  assert.equal(memory.rows("tasks").filter((row) => row.assignee_agent_id === GROK).length, 0);

  const sent = await respondToLoopApproval({ userId: USER, workspaceId: WS, approvalId: String(approval?.id), response: "Add the price." });
  if (!sent.task_id) throw new Error("expected a send-back task");
  assert.match(String(memory.rows("tasks").find((row) => row.id === sent.task_id)?.brief), /Add the price/);
  await assert.rejects(
    () => approveLoopApproval({ userId: STRANGER, workspaceId: WS, approvalId: String(approval?.id) }),
    (error: unknown) => error instanceof HubError && error.status === 404,
  );

  await hub.claimTask(person(CLAUDE, "claude"), { task_id: sent.task_id });
  await hub.completeTask(person(CLAUDE, "claude"), { task_id: sent.task_id, summary: "Price added." });
  const again = memory.rows("loop_approvals").filter((row) => row.status === "open");
  assert.equal(again.length, 1);
  const approved = await approveLoopApproval({ userId: USER, workspaceId: WS, approvalId: String(again[0]?.id) });
  assert.equal(approved.status, "approved");
  const publish = memory.rows("tasks").find((row) => row.assignee_agent_id === GROK && row.status === "queued");
  assert.ok(publish);
  assert.match(String(publish?.brief), /Price added/);

  const file = memory.rows("loop_files")[0];
  assert.ok(file);
  const comment = (await runTool(person(CLAUDE, "claude"), "add_file_comment", {
    file_id: file.id,
    body: "Sample note on the first line",
    anchor: { type: "lines", start: 1, end: 1 },
  })) as { id: string; open: boolean };
  assert.equal(comment.open, true);
  const reply = (await runTool(person(CLAUDE, "claude"), "reply_to_comment", { comment_id: comment.id, body: "I will fix that" })) as { parent_id: string };
  assert.equal(reply.parent_id, comment.id);
  await assert.rejects(
    () => runTool(person(CLAUDE, "claude"), "add_file_comment", { file_id: file.id, body: "Nope", anchor: { type: "point", x: 0.2, y: 0.2 } }),
    /line range|text document|point or region/,
  );

  const rework = await requestRework({ userId: USER, workspaceId: WS, loopRunId: String(started.run_id), stepPosition: 0, note: "Tighten the opening." });
  assert.equal(rework.agent_id, CLAUDE);
  assert.equal(rework.rework_count, 1);
  const parked = memory.rows("tasks").find((row) => row.id === publish?.id);
  assert.equal(parked?.status, "queued");
  assert.equal(parked?.last_release_reason, "needs_re_review");
  assert.equal(typeof parked?.scheduled_for, "string");
  if (!rework.task_id) throw new Error("expected a rework task");
  const reclaimed = await hub.claimTask(person(CLAUDE, "claude"), { task_id: rework.task_id });
  const context = reclaimed.task as { instructions?: string; rework_notes?: { note: string }[]; comments?: { open: boolean; body: string }[]; files?: { id: string }[] };
  assert.match(context.instructions ?? "", /Collect the week/);
  assert.equal(context.rework_notes?.[0]?.note, "Tighten the opening.");
  assert.equal(context.comments?.some((item) => item.open && item.body.includes("first line")), true);
  assert.equal(context.files?.some((item) => item.id === file.id), true);
  const listedAgain = await hub.listMyTasks(person(CLAUDE, "claude"), { include_claimed: true });
  const listedStep = listedAgain.find((task) => task.id === rework.task_id) as { rework_count?: number; open_comments?: number };
  assert.equal(listedStep.rework_count, 1);
  assert.equal(listedStep.open_comments, 1);
  assert.ok(memory.rows("agents").find((row) => row.id === CLAUDE)?.last_check_in_at);

  await assert.rejects(() => startLoop(created.id, { userId: USER }), (error: unknown) => error instanceof HubError && error.status === 409);

  const digest = await createNamedLoop({ userId: USER, workspaceId: WS, name: "Morning digest" });
  await saveLoopSteps({
    userId: USER,
    workspaceId: WS,
    loopId: digest.id,
    steps: [{ kind: "agent", title: "Digest", instructions: "Summarise overnight mail.", agent_id: CLAUDE }],
  });
  const hourly = await saveLoopSchedule({
    userId: USER,
    workspaceId: WS,
    loopId: digest.id,
    schedule: { kind: "hourly", interval: null, time: null, days: null, timezone: "Europe/London", cron: null },
  });
  assert.equal(hourly.cron, "0 * * * *");
  const digestRow = memory.rows("loops").find((row) => row.id === digest.id);
  assert.ok(digestRow);
  digestRow.is_active = true;
  digestRow.next_run_at = new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString();
  await startDueLoops(WS);
  assert.equal(memory.rows("loop_runs").filter((row) => row.loop_id === digest.id && row.status === "running").length, 1);
  const opened = (await hub.listMyTasks(person(CLAUDE, "claude"))).find((task) => task.title === "Morning digest: Digest");
  assert.equal(opened?.kind, "loop_step");
  digestRow.next_run_at = new Date(Date.now() - 60_000).toISOString();
  await startDueLoops(WS);
  assert.equal(memory.rows("loop_runs").filter((row) => row.loop_id === digest.id && row.status === "running").length, 1);

  digestRow.is_active = false;
  for (const run of memory.rows("loop_runs")) {
    if (run.loop_id === digest.id) run.status = "done";
  }
  digestRow.next_run_at = new Date(Date.now() - 60_000).toISOString();
  await startDueLoops(WS);
  assert.equal(memory.rows("loop_runs").filter((row) => row.loop_id === digest.id && row.status === "running").length, 0);

  const manual = await createNamedLoop({ userId: USER, workspaceId: WS, name: "Only when asked" });
  await saveLoopSteps({
    userId: USER,
    workspaceId: WS,
    loopId: manual.id,
    steps: [{ kind: "agent", title: "Wait", instructions: "Do not start yourself.", agent_id: CLAUDE }],
  });
  await saveLoopSchedule({
    userId: USER,
    workspaceId: WS,
    loopId: manual.id,
    schedule: { kind: "manual", interval: null, time: null, days: null, timezone: "Europe/London", cron: null },
  });
  const manualRow = memory.rows("loops").find((row) => row.id === manual.id);
  assert.ok(manualRow);
  manualRow.next_run_at = new Date(Date.now() - 60_000).toISOString();
  await startDueLoops(WS);
  assert.equal(memory.rows("loop_runs").filter((row) => row.loop_id === manual.id).length, 0);
  manualRow.is_active = true;
  await startDueLoops(WS);
  assert.equal(memory.rows("loop_runs").filter((row) => row.loop_id === manual.id && row.status === "running").length, 1);
  manualRow.is_active = false;
  await startDueLoops(WS);
  assert.equal(memory.rows("loop_runs").filter((row) => row.loop_id === manual.id && row.status === "running").length, 1);
  const waiting = memory.rows("tasks").find((row) => row.loop_run_id && String(row.title).startsWith("Only when asked") && row.status === "queued");
  assert.ok(waiting);
  await hub.claimTask(person(CLAUDE, "claude"), { task_id: String(waiting.id) });
  await assert.rejects(
    () => setLoopPaused({ userId: USER, workspaceId: WS, loopId: manual.id, paused: false }),
    (error: unknown) => error instanceof HubError && error.status === 409,
  );
  manualRow.is_active = true;
  await hub.completeTask(person(CLAUDE, "claude"), { task_id: String(waiting.id), summary: "Done once." });
  assert.equal(memory.rows("tasks").find((row) => row.id === waiting.id)?.completed_by_agent_id, CLAUDE);
  assert.equal(memory.rows("activity").find((row) => row.task_id === waiting.id && row.event === "completed")?.agent_id, CLAUDE);
  assert.equal(manualRow.is_active, false);
  assert.equal(memory.rows("loop_runs").filter((row) => row.loop_id === manual.id && row.status === "running").length, 0);

  const stacked = await createNamedLoop({ userId: USER, workspaceId: WS, name: "Stacked hourly" });
  await saveLoopSteps({
    userId: USER,
    workspaceId: WS,
    loopId: stacked.id,
    steps: [{ kind: "agent", title: "Sweep", instructions: "Sweep the inbox.", agent_id: CLAUDE }],
  });
  await saveLoopSchedule({
    userId: USER,
    workspaceId: WS,
    loopId: stacked.id,
    schedule: { kind: "hourly", interval: null, time: null, days: null, timezone: "Europe/London", cron: null, overlap: "stack", maxQueued: 2 },
  });
  const stackedRow = memory.rows("loops").find((row) => row.id === stacked.id);
  assert.ok(stackedRow);
  stackedRow.is_active = true;
  stackedRow.next_run_at = new Date(Date.now() - 60_000).toISOString();
  await startDueLoops(WS);
  stackedRow.next_run_at = new Date(Date.now() - 60_000).toISOString();
  await startDueLoops(WS);
  const stackedRuns = memory.rows("loop_runs").filter((row) => row.loop_id === stacked.id && row.status === "running");
  assert.equal(stackedRuns.length, 2);
  stackedRow.next_run_at = new Date(Date.now() - 60_000).toISOString();
  await startDueLoops(WS);
  assert.equal(memory.rows("loop_runs").filter((row) => row.loop_id === stacked.id && row.status === "running").length, 2);
  assert.ok(memory.rows("loop_service_events").some((row) => row.loop_id === stacked.id && row.kind === "skipped"));
  const stackedTasks = memory.rows("tasks")
    .filter((row) => stackedRuns.some((run) => run.id === row.loop_run_id) && row.status === "queued")
    .map((row) => ({ row, started: String(stackedRuns.find((run) => run.id === row.loop_run_id)?.started_at ?? "") }))
    .sort((left, right) => left.started.localeCompare(right.started));
  assert.ok(stackedTasks.length >= 2);
  await assert.rejects(
    () => hub.claimTask(person(CLAUDE, "claude"), { task_id: String(stackedTasks[1]?.row.id) }),
    (error: unknown) => error instanceof HubError && error.status === 409,
  );
  const oldestClaim = await hub.claimTask(person(CLAUDE, "claude"), { task_id: String(stackedTasks[0]?.row.id) });
  assert.equal(oldestClaim.task.id, stackedTasks[0]?.row.id);

  const live = memory.rows("loop_runs").find((row) => row.id === started.run_id);
  assert.ok(live);
  live.status = "cancelled";
  const hidden = await hub.listMyTasks(person(CLAUDE, "claude"));
  assert.equal(hidden.some((task) => task.id === rework.task_id), false);
  if (!rework.task_id) throw new Error("expected a rework task");
  await assert.rejects(
    () => hub.claimTask(person(CLAUDE, "claude"), { task_id: rework.task_id }),
    (error: unknown) => error instanceof HubError && error.status === 409,
  );
});

after(() => {
  setDbForTests(null);
  setLoopStorageForTests(null);
});
