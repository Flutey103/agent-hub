import assert from "node:assert/strict";
import { test } from "node:test";
import { app } from "../src/app.js";
import { setDbForTests } from "../src/db.js";
import { claimTask } from "../src/hub.js";
import { approveLoopApproval, listOpenApprovals } from "../src/loops.js";
import { withRequestCache } from "../src/request-cache.js";
import type { Agent } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OWNER = "11111111-1111-4111-8111-111111111111";
const REVIEWER = "22222222-2222-4222-8222-222222222222";
const MEMBER = "33333333-3333-4333-8333-333333333333";
const AGENT = "44444444-4444-4444-8444-444444444444";

function agent(): Agent {
  return {
    id: AGENT,
    slug: "claude",
    name: "Claude",
    provider: "anthropic",
    model: null,
    mode: "connected",
    capabilities: ["editing"],
    system_prompt: null,
    is_active: true,
    workspace_id: WS,
    created_by: OWNER,
    owner_user_id: OWNER,
    oauth_client_id: null,
    avatar_url: null,
    avatar_source: null,
    client_uri: null,
    logo_uri: null,
    website_url: null,
    connection_key: null,
  };
}

function seedWorkspace(memory: MemoryDb) {
  memory.rows("workspaces").push({ id: WS, name: "Hub", slug: "hub", archived_at: null });
  memory.rows("workspace_members").push(
    { workspace_id: WS, user_id: OWNER, role: "owner" },
    { workspace_id: WS, user_id: REVIEWER, role: "member" },
    { workspace_id: WS, user_id: MEMBER, role: "member" },
  );
  memory.rows("agents").push({ id: AGENT, workspace_id: WS, name: "Claude", slug: "claude", owner_user_id: OWNER, created_by: OWNER, is_active: true, capabilities: ["editing"] });
}

function seedVoteLoop(memory: MemoryDb, input: { loop: string; run: string; task: string; approval: string; review: string; items: [string, string, string] }) {
  memory.rows("loops").push({ id: input.loop, workspace_id: WS, name: input.loop, slug: input.loop, is_active: true, archived_at: null });
  memory.rows("loop_runs").push({ id: input.run, workspace_id: WS, loop_id: input.loop, status: "running", current_stage: 0, started_at: "2026-12-27T00:00:00.000Z" });
  memory.rows("loop_steps").push(
    { id: `${input.loop}-0`, workspace_id: WS, loop_id: input.loop, position: 0, kind: "agent", title: "Posts", instructions: "Send posts.", agent_id: AGENT, expected_output: "checklist", output_spec: { pick: "vote" }, completion_mode: "approval" },
    { id: `${input.loop}-1`, workspace_id: WS, loop_id: input.loop, position: 1, kind: "agent", title: "Publish", instructions: "Publish the pick.", agent_id: AGENT, expected_output: "brief", completion_mode: "read" },
  );
  memory.rows("loop_step_reviewers").push(
    { workspace_id: WS, loop_id: input.loop, loop_step_id: `${input.loop}-0`, user_id: OWNER },
    { workspace_id: WS, loop_id: input.loop, loop_step_id: `${input.loop}-0`, user_id: REVIEWER },
  );
  memory.rows("tasks").push({
    id: input.task,
    workspace_id: WS,
    title: "Posts",
    status: "done",
    is_human: false,
    loop_run_id: input.run,
    stage_index: 0,
    expected_output: "checklist",
    output_spec: { pick: "vote", min_items: 1, max_items: 5 },
    result_summary: "Three posts.",
    input_artifact_ids: [],
    output_artifact_ids: [],
  });
  memory.rows("tasks").push({
    id: input.review,
    workspace_id: WS,
    title: "Review",
    status: "awaiting_human",
    is_human: true,
    review_mode: "approval",
    parent_task_id: input.task,
    loop_run_id: input.run,
    stage_index: 0,
    expected_output: "checklist",
    output_spec: { pick: "vote" },
    input_artifact_ids: [],
    output_artifact_ids: [],
  });
  memory.rows("loop_checklist_items").push(
    { id: input.items[0], workspace_id: WS, task_id: input.task, agent_item_id: "a", title: "Monday", body: "One", round: 1, selected: null },
    { id: input.items[1], workspace_id: WS, task_id: input.task, agent_item_id: "b", title: "Tuesday", body: "Two", round: 1, selected: null },
    { id: input.items[2], workspace_id: WS, task_id: input.task, agent_item_id: "c", title: "Wednesday", body: "Three", round: 1, selected: null },
  );
  memory.rows("loop_approvals").push({
    id: input.approval,
    workspace_id: WS,
    loop_id: input.loop,
    loop_run_id: input.run,
    step_position: 0,
    previous_task_id: input.task,
    agent_id: AGENT,
    summary: "Pick a post.",
    status: "open",
    review_mode: "approval",
    created_at: "2026-12-27T00:00:00.000Z",
  });
}

async function vote(path: string, body: Record<string, unknown>) {
  return app.request(`http://localhost/api${path}`, {
    method: "POST",
    headers: { authorization: "Bearer session", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("task vote and approval vote both save the first ballot", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seedWorkspace(memory);
    seedVoteLoop(memory, { loop: "loop-a", run: "run-a", task: "task-a", approval: "appr-a", review: "review-a", items: ["a1", "a2", "a3"] });
    memory.setUser({ id: REVIEWER, email: "reviewer@example.com" });
    const viaTask = await vote(`/workspaces/${WS}/tasks/review-a/vote`, { ranking: ["a1", "a2", "a3"] });
    assert.equal(viaTask.status, 200);
    const first = await viaTask.json() as { status?: string; scores?: unknown };
    assert.equal(first.status, "pending");
    assert.equal(first.scores, null);
    assert.equal(memory.rows("loop_vote_ballots").length, 1);

    seedVoteLoop(memory, { loop: "loop-b", run: "run-b", task: "task-b", approval: "appr-b", review: "review-b", items: ["b1", "b2", "b3"] });
    const viaApproval = await vote(`/workspaces/${WS}/loop-approvals/appr-b/vote`, { ranking: ["b1", "b2", "b3"] });
    assert.equal(viaApproval.status, 200);
    const second = await viaApproval.json() as { status?: string };
    assert.equal(second.status, "pending");
  } finally {
    setDbForTests(null);
  }
});

test("the final ballot closes the review and opens the next step on both vote routes", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seedWorkspace(memory);
    seedVoteLoop(memory, { loop: "loop-a", run: "run-a", task: "task-a", approval: "appr-a", review: "review-a", items: ["a1", "a2", "a3"] });
    memory.setUser({ id: OWNER, email: "owner@example.com" });
    assert.equal((await vote(`/workspaces/${WS}/loop-approvals/appr-a/vote`, { ranking: ["a1", "a2", "a3"] })).status, 200);
    memory.resetQueries();
    memory.setUser({ id: REVIEWER, email: "reviewer@example.com" });
    const decided = await vote(`/workspaces/${WS}/tasks/review-a/vote`, { ranking: ["a1", "a3", "a2"] });
    assert.equal(decided.status, 200);
    const body = await decided.json() as { status?: string; winner_id?: string };
    assert.equal(body.winner_id, "a1");
    assert.equal(memory.rows("loop_approvals")[0]?.status, "approved");
    assert.equal(memory.rows("tasks").find((row) => row.id === "review-a")?.status, "done");
    assert.equal(memory.rows("tasks").some((row) => row.stage_index === 1 && row.loop_run_id === "run-a"), true);
    assert.ok(memory.queryCount < 50, `final task vote used ${memory.queryCount} queries`);
    assert.ok(memory.queryCount <= 45, `final task vote used ${memory.queryCount} queries`);

    seedVoteLoop(memory, { loop: "loop-b", run: "run-b", task: "task-b", approval: "appr-b", review: "review-b", items: ["b1", "b2", "b3"] });
    memory.setUser({ id: OWNER, email: "owner@example.com" });
    assert.equal((await vote(`/workspaces/${WS}/tasks/review-b/vote`, { ranking: ["b1", "b2", "b3"] })).status, 200);
    memory.resetQueries();
    memory.setUser({ id: REVIEWER, email: "reviewer@example.com" });
    const viaApproval = await vote(`/workspaces/${WS}/loop-approvals/appr-b/vote`, { ranking: ["b1", "b3", "b2"] });
    assert.equal(viaApproval.status, 200);
    assert.equal(memory.rows("loop_approvals").find((row) => row.id === "appr-b")?.status, "approved");
    assert.ok(memory.queryCount < 50, `final approval vote used ${memory.queryCount} queries`);
  } finally {
    setDbForTests(null);
  }
});

test("a deciding tie-break closes the review on both vote routes", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seedWorkspace(memory);
    seedVoteLoop(memory, { loop: "loop-a", run: "run-a", task: "task-a", approval: "appr-a", review: "review-a", items: ["a1", "a2", "a3"] });
    memory.setUser({ id: OWNER, email: "owner@example.com" });
    assert.equal((await vote(`/workspaces/${WS}/tasks/review-a/vote`, { ranking: ["a1", "a2", "a3"] })).status, 200);
    memory.setUser({ id: REVIEWER, email: "reviewer@example.com" });
    const tied = await vote(`/workspaces/${WS}/loop-approvals/appr-a/vote`, { ranking: ["a2", "a1", "a3"] });
    assert.equal(tied.status, 200);
    assert.equal(((await tied.json()) as { status?: string }).status, "tied");
    memory.setUser({ id: OWNER, email: "owner@example.com" });
    assert.equal((await vote(`/workspaces/${WS}/tasks/review-a/vote`, { tie_choice: "a1" })).status, 200);
    memory.resetQueries();
    memory.setUser({ id: REVIEWER, email: "reviewer@example.com" });
    const settled = await vote(`/workspaces/${WS}/loop-approvals/appr-a/vote`, { tie_choice: "a1" });
    assert.equal(settled.status, 200);
    assert.equal(memory.rows("loop_approvals")[0]?.status, "approved");
    assert.equal(memory.rows("loop_vote_results")[0]?.phase, "decided");
    assert.ok(memory.queryCount < 50, `tie-break used ${memory.queryCount} queries`);
  } finally {
    setDbForTests(null);
  }
});

test("a decided vote that failed to close can still finish", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seedWorkspace(memory);
    seedVoteLoop(memory, { loop: "loop-a", run: "run-a", task: "task-a", approval: "appr-a", review: "review-a", items: ["a1", "a2", "a3"] });
    memory.rows("loop_vote_ballots").push(
      { id: "bal-1", workspace_id: WS, approval_id: "appr-a", task_id: "task-a", user_id: OWNER, ranking: ["a1", "a2", "a3"], tie_choice: null, tie_round: 0 },
      { id: "bal-2", workspace_id: WS, approval_id: "appr-a", task_id: "task-a", user_id: REVIEWER, ranking: ["a1", "a3", "a2"], tie_choice: null, tie_round: 0 },
    );
    memory.rows("loop_vote_results").push({
      approval_id: "appr-a",
      workspace_id: WS,
      task_id: "task-a",
      phase: "decided",
      winner_id: "a1",
      scores: [{ id: "a1", score: 4 }, { id: "a2", score: 1 }, { id: "a3", score: 1 }],
      tied_ids: [],
      tie_round: 0,
    });
    memory.rows("loop_checklist_items").forEach((row) => {
      row.selected = row.id === "a1";
    });
    memory.setUser({ id: REVIEWER, email: "reviewer@example.com" });
    const finished = await vote(`/workspaces/${WS}/loop-approvals/appr-a/vote`, {});
    assert.equal(finished.status, 200);
    assert.equal(memory.rows("loop_approvals")[0]?.status, "approved");
    assert.equal(memory.rows("tasks").some((row) => row.stage_index === 1), true);
  } finally {
    setDbForTests(null);
  }
});

test("GET loop-approvals stays up with two open votes and hides vote state from other members", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seedWorkspace(memory);
    seedVoteLoop(memory, { loop: "loop-a", run: "run-a", task: "task-a", approval: "appr-a", review: "review-a", items: ["a1", "a2", "a3"] });
    seedVoteLoop(memory, { loop: "loop-b", run: "run-b", task: "task-b", approval: "appr-b", review: "review-b", items: ["b1", "b2", "b3"] });
    memory.rows("loop_vote_ballots").push({
      id: "bal-1",
      workspace_id: WS,
      approval_id: "appr-a",
      task_id: "task-a",
      user_id: OWNER,
      ranking: ["a1", "a2", "a3"],
      tie_choice: null,
      tie_round: 0,
    });

    memory.setUser({ id: OWNER, email: "owner@example.com" });
    memory.resetQueries();
    const owner = await app.request(`http://localhost/api/workspaces/${WS}/loop-approvals`, { headers: { authorization: "Bearer session" } });
    assert.equal(owner.status, 200);
    const ownerBody = await owner.json() as { approvals: { id: string; vote?: { my_ranking?: string[] | null; scores?: unknown; phase?: string } | null }[] };
    assert.equal(ownerBody.approvals.length, 2);
    assert.deepEqual(ownerBody.approvals.find((row) => row.id === "appr-a")?.vote?.my_ranking, ["a1", "a2", "a3"]);
    assert.equal(ownerBody.approvals.find((row) => row.id === "appr-a")?.vote?.scores, null);
    assert.ok(memory.queryCount < 50, `owner list used ${memory.queryCount} queries`);
    assert.ok(memory.queryCount <= 30, `owner list used ${memory.queryCount} queries`);

    memory.setUser({ id: REVIEWER, email: "reviewer@example.com" });
    const reviewer = await app.request(`http://localhost/api/workspaces/${WS}/loop-approvals`, { headers: { authorization: "Bearer session" } });
    assert.equal(reviewer.status, 200);
    const reviewerBody = await reviewer.json() as { approvals: { vote?: { my_ranking?: string[] | null; scores?: unknown } | null }[] };
    assert.equal(reviewerBody.approvals.length, 2);
    assert.equal(reviewerBody.approvals.every((row) => row.vote?.my_ranking == null), true);
    assert.equal(reviewerBody.approvals.every((row) => row.vote?.scores == null), true);

    memory.setUser({ id: MEMBER, email: "member@example.com" });
    memory.resetQueries();
    const member = await app.request(`http://localhost/api/workspaces/${WS}/loop-approvals`, { headers: { authorization: "Bearer session" } });
    assert.equal(member.status, 200);
    const memberBody = await member.json() as { approvals: { id: string; vote?: { scores?: unknown; my_ranking?: unknown; items?: unknown[] } | null }[] };
    assert.equal(memberBody.approvals.length, 0);
    assert.equal(JSON.stringify(memberBody).includes("a1"), false);
    assert.ok(memory.queryCount < 50, `member list used ${memory.queryCount} queries`);
  } finally {
    setDbForTests(null);
  }
});

test("claim_task after a vote stays under the Worker subrequest budget", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seedWorkspace(memory);
    seedVoteLoop(memory, { loop: "loop-a", run: "run-a", task: "task-a", approval: "appr-a", review: "review-a", items: ["a1", "a2", "a3"] });
    memory.rows("loop_approvals")[0]!.status = "approved";
    memory.rows("tasks").find((row) => row.id === "review-a")!.status = "done";
    memory.rows("loop_checklist_items").forEach((row) => {
      row.selected = row.id === "a1";
    });
    memory.rows("loop_vote_results").push({
      approval_id: "appr-a",
      workspace_id: WS,
      task_id: "task-a",
      phase: "decided",
      winner_id: "a1",
      scores: [{ id: "a1", score: 4 }],
      tied_ids: [],
      tie_round: 0,
    });
    memory.rows("tasks").push({
      id: "task-next",
      workspace_id: WS,
      title: "Publish",
      brief: "Publish Monday.",
      status: "queued",
      is_human: false,
      loop_run_id: "run-a",
      stage_index: 1,
      assignee_agent_id: AGENT,
      expected_output: "brief",
      output_spec: {},
      input_artifact_ids: [],
      output_artifact_ids: [],
    });
    memory.rows("loop_runs")[0]!.current_stage = 1;
    memory.resetQueries();
    const claimed = await withRequestCache(() => claimTask(agent(), { task_id: "task-next" }));
    assert.equal(claimed.task.id, "task-next");
    assert.equal(memory.rows("tasks").find((row) => row.id === "task-next")?.status, "claimed");
    assert.ok(memory.queryCount < 50, `claim_task used ${memory.queryCount} queries`);
    assert.ok(memory.queryCount <= 25, `claim_task used ${memory.queryCount} queries`);
  } finally {
    setDbForTests(null);
  }
});

test("vote finalization itself stays inside the query budget", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seedWorkspace(memory);
    seedVoteLoop(memory, { loop: "loop-a", run: "run-a", task: "task-a", approval: "appr-a", review: "review-a", items: ["a1", "a2", "a3"] });
    memory.setUser({ id: OWNER, email: "owner@example.com" });
    await vote(`/workspaces/${WS}/loop-approvals/appr-a/vote`, { ranking: ["a1", "a2", "a3"] });
    memory.resetQueries();
    await withRequestCache(async () => {
      const { submitVote } = await import("../src/list-vote.js");
      const saved = await submitVote({ userId: REVIEWER, workspaceId: WS, approvalId: "appr-a", ranking: ["a1", "a3", "a2"] });
      assert.equal(saved.status, "ready");
      await approveLoopApproval({ userId: REVIEWER, workspaceId: WS, approvalId: "appr-a" });
    });
    assert.ok(memory.queryCount < 50, `finalization used ${memory.queryCount} queries`);
    assert.ok(memory.queryCount <= 45, `finalization used ${memory.queryCount} queries`);
    const listed = await withRequestCache(() => listOpenApprovals(WS, OWNER));
    assert.equal(listed.length, 0);
  } finally {
    setDbForTests(null);
  }
});
