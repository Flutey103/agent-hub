import assert from "node:assert/strict";
import { test } from "node:test";
import { bordaPoints, listPick, rankingIsComplete, tallyRankings, tallyTieChoices } from "../../shared/list-select.js";
import { normalizeSpec } from "../../shared/loop-output.js";
import { readFileSync } from "node:fs";
import { HubError, setDbForTests } from "../src/db.js";
import { approveImageSelects } from "../src/loop-image-selects.js";
import { approveLoopApproval, saveTaskChecklistPicks } from "../src/loops.js";
import { submitVote } from "../src/list-vote.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

test("vote tables stay select-only for members and hide other ballots until the vote is decided", () => {
  const created = readFileSync(new URL("../../supabase/migrations/20261224193000_list_vote_ballots.sql", import.meta.url), "utf8");
  const scoped = readFileSync(new URL("../../supabase/migrations/20261227180000_list_vote_isolation.sql", import.meta.url), "utf8");
  assert.match(created, /enable row level security/);
  assert.match(created, /revoke all on public\.loop_vote_ballots from public, anon, authenticated/);
  assert.match(created, /revoke all on public\.loop_vote_results from public, anon, authenticated/);
  assert.match(created, /grant select on public\.loop_vote_ballots to authenticated/);
  assert.match(created, /grant select on public\.loop_vote_results to authenticated/);
  assert.doesNotMatch(created, /grant (insert|update|delete|truncate).*to authenticated/);
  assert.doesNotMatch(scoped, /member_all/);
  assert.match(scoped, /private\.can_see_vote/);
  assert.match(scoped, /user_id = \(select auth\.uid\(\)\)/);
  assert.match(scoped, /phase = 'decided'/);
  assert.match(scoped, /phase in \('tie', 'decided'\)/);
  assert.doesNotMatch(scoped, /grant (insert|update|delete|truncate).*to authenticated/);
});

test("missing pick stays multiple, and list formats keep single or vote", () => {
  assert.equal(listPick(undefined), "multi");
  assert.equal(normalizeSpec("checklist", {}).pick, "multi");
  assert.equal(normalizeSpec("image_selects", { pick: "single" }).pick, "single");
  assert.equal(normalizeSpec("contacts", { pick: "vote" }).pick, "vote");
  assert.equal(normalizeSpec("emails", { pick: "nope" }).pick, "multi");
});

test("borda count gives first place N-1 and last place 0", () => {
  assert.equal(bordaPoints(0, 3), 2);
  assert.equal(bordaPoints(1, 3), 1);
  assert.equal(bordaPoints(2, 3), 0);
  const tally = tallyRankings(
    [
      ["a", "b", "c"],
      ["a", "c", "b"],
    ],
    ["a", "b", "c"],
  );
  assert.deepEqual(tally.scores, [
    { id: "a", score: 4 },
    { id: "b", score: 1 },
    { id: "c", score: 1 },
  ]);
  assert.equal(tally.winnerId, "a");
  assert.equal(rankingIsComplete(["a", "b"], ["a", "b", "c"]), false);
});

test("a tied top score is not broken by item order", () => {
  const tally = tallyRankings(
    [
      ["a", "b"],
      ["b", "a"],
    ],
    ["a", "b"],
  );
  assert.equal(tally.winnerId, null);
  assert.deepEqual(tally.tiedIds, ["a", "b"]);
  const settled = tallyTieChoices(["a", "a"], ["a", "b"]);
  assert.equal(settled.winnerId, "a");
  const stillTied = tallyTieChoices(["a", "b"], ["a", "b"]);
  assert.equal(stillTied.winnerId, null);
});

function seedVote(memory: MemoryDb, pick: "single" | "vote" | "multi" = "vote") {
  memory.rows("workspace_members").push(
    { workspace_id: WS, user_id: A, role: "owner" },
    { workspace_id: WS, user_id: B, role: "member" },
  );
  memory.rows("agents").push({ id: "agent-1", workspace_id: WS, name: "Claude", owner_user_id: A, created_by: A, is_active: true });
  memory.rows("loops").push({ id: "loop-1", workspace_id: WS, name: "Launch", slug: "launch", is_active: true, archived_at: null });
  memory.rows("loop_runs").push({ id: "run-1", workspace_id: WS, loop_id: "loop-1", status: "running", current_stage: 1 });
  memory.rows("loop_steps").push(
    { id: "step-0", workspace_id: WS, loop_id: "loop-1", position: 0, kind: "agent", title: "Posts", instructions: "Send posts.", agent_id: "agent-1", expected_output: "checklist", output_spec: { pick }, completion_mode: "approval" },
    { id: "step-1", workspace_id: WS, loop_id: "loop-1", position: 1, kind: "agent", title: "Publish", instructions: "Publish the pick.", agent_id: "agent-1", expected_output: "brief", completion_mode: "read" },
  );
  memory.rows("loop_step_reviewers").push(
    { workspace_id: WS, loop_id: "loop-1", loop_step_id: "step-0", user_id: A },
    { workspace_id: WS, loop_id: "loop-1", loop_step_id: "step-0", user_id: B },
  );
  memory.rows("tasks").push({
    id: "task-list",
    workspace_id: WS,
    title: "Posts",
    status: "done",
    is_human: false,
    loop_run_id: "run-1",
    stage_index: 0,
    expected_output: "checklist",
    output_spec: { pick, min_items: 1, max_items: 5 },
    result_summary: "Three posts.",
  });
  memory.rows("loop_checklist_items").push(
    { id: "item-a", workspace_id: WS, task_id: "task-list", agent_item_id: "a", title: "Monday", body: "One", round: 1, selected: null },
    { id: "item-b", workspace_id: WS, task_id: "task-list", agent_item_id: "b", title: "Tuesday", body: "Two", round: 1, selected: null },
    { id: "item-c", workspace_id: WS, task_id: "task-list", agent_item_id: "c", title: "Wednesday", body: "Three", round: 1, selected: null },
  );
  memory.rows("loop_approvals").push({
    id: "appr-1",
    workspace_id: WS,
    loop_id: "loop-1",
    loop_run_id: "run-1",
    step_position: 0,
    previous_task_id: "task-list",
    agent_id: "agent-1",
    summary: "Pick a post.",
    status: "open",
    review_mode: "approval",
  });
}

test("single select rejects more than one checklist pick", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seedVote(memory, "single");
    await assert.rejects(
      () => approveLoopApproval({
        userId: A,
        workspaceId: WS,
        approvalId: "appr-1",
        picks: [{ id: "a", selected: true }, { id: "b", selected: true }, { id: "c", selected: false }],
      }),
      (error: unknown) => error instanceof HubError && /one pick/.test(error.message),
    );
    await assert.rejects(
      () => saveTaskChecklistPicks(WS, "task-list", [{ id: "item-a", selected: true }, { id: "item-b", selected: true }]),
      (error: unknown) => error instanceof HubError && /one pick/.test(error.message),
    );
    const saved = await saveTaskChecklistPicks(WS, "task-list", [{ id: "item-a", selected: true }]);
    assert.equal(saved.filter((item) => item.selected).length, 1);
  } finally {
    setDbForTests(null);
  }
});

test("a vote waits for every reviewer, then selects the highest Borda score", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seedVote(memory, "vote");
    const first = await submitVote({ userId: A, workspaceId: WS, approvalId: "appr-1", ranking: ["item-a", "item-b", "item-c"] });
    assert.equal(first.status, "pending");
    assert.equal(first.scores, null);
    assert.equal(memory.rows("loop_approvals")[0]?.status, "open");
    assert.equal(memory.rows("tasks").some((row) => row.stage_index === 1), false);
    await assert.rejects(
      () => approveLoopApproval({ userId: B, workspaceId: WS, approvalId: "appr-1" }),
      (error: unknown) => error instanceof HubError && error.status === 409,
    );
    const second = await submitVote({ userId: B, workspaceId: WS, approvalId: "appr-1", ranking: ["item-a", "item-c", "item-b"] });
    assert.equal(second.status, "ready");
    assert.equal(second.winner_id, "item-a");
    assert.equal(second.scores?.find((row) => row.id === "item-a")?.score, 4);
    const closed = await approveLoopApproval({ userId: B, workspaceId: WS, approvalId: "appr-1" });
    assert.equal(closed.status, "approved");
    assert.equal(memory.rows("loop_checklist_items").find((row) => row.id === "item-a")?.selected, true);
    assert.equal(memory.rows("loop_checklist_items").find((row) => row.id === "item-b")?.selected, false);
    const next = memory.rows("tasks").find((row) => row.stage_index === 1);
    assert.match(String(next?.brief ?? ""), /Monday/);
    assert.match(String(next?.brief ?? ""), /Vote result: Monday was selected/);
    assert.match(String(next?.brief ?? ""), /Monday: 4/);
  } finally {
    setDbForTests(null);
  }
});

test("a tied vote stays open until reviewers choose among the tied items", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seedVote(memory, "vote");
    await submitVote({ userId: A, workspaceId: WS, approvalId: "appr-1", ranking: ["item-a", "item-b", "item-c"] });
    const tied = await submitVote({ userId: B, workspaceId: WS, approvalId: "appr-1", ranking: ["item-b", "item-a", "item-c"] });
    assert.equal(tied.status, "tied");
    assert.equal(tied.phase, "tie");
    assert.deepEqual(tied.tied_ids.sort(), ["item-a", "item-b"]);
    assert.equal(memory.rows("loop_approvals")[0]?.status, "open");
    await assert.rejects(
      () => approveLoopApproval({ userId: A, workspaceId: WS, approvalId: "appr-1" }),
      (error: unknown) => error instanceof HubError && error.status === 409,
    );
    const choice = await submitVote({ userId: A, workspaceId: WS, approvalId: "appr-1", tieChoice: "item-a" });
    assert.equal(choice.status, "pending");
    const settled = await submitVote({ userId: B, workspaceId: WS, approvalId: "appr-1", tieChoice: "item-a" });
    assert.equal(settled.status, "ready");
    assert.equal(settled.winner_id, "item-a");
  } finally {
    setDbForTests(null);
  }
});

test("single select image approval keeps exactly one image", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    memory.rows("workspace_members").push({ workspace_id: WS, user_id: A, role: "owner" });
    memory.rows("tasks").push({
      id: "task-images",
      workspace_id: WS,
      expected_output: "image_selects",
      output_spec: { pick: "single" },
      loop_run_id: "run-1",
      stage_index: 0,
    });
    memory.rows("loop_steps").push({ id: "step-0", workspace_id: WS, loop_id: "loop-1", position: 0, kind: "agent", agent_id: "agent-1" });
    memory.rows("loop_image_selects").push(
      { id: "img-1", workspace_id: WS, task_id: "task-images", round: 1, position: 0, text: "One", image_path: "a", content_type: "image/png", alt_text: "One", status: "pending", selected: false, image_ready: true },
      { id: "img-2", workspace_id: WS, task_id: "task-images", round: 1, position: 1, text: "Two", image_path: "b", content_type: "image/png", alt_text: "Two", status: "pending", selected: false, image_ready: true },
    );
    await assert.rejects(
      () => approveImageSelects({ userId: A, workspaceId: WS, taskId: "task-images", selectedIds: ["img-1", "img-2"] }),
      (error: unknown) => error instanceof HubError && /one image/.test(error.message),
    );
  } finally {
    setDbForTests(null);
  }
});
