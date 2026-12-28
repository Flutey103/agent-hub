import assert from "node:assert/strict";
import { test } from "node:test";
import { formatCompletionSelection, formatPrevious, selectedOptionsOnly } from "../../shared/loop-output.js";
import { renderInboxMarkdown } from "../../shared/inbox-summary.js";
import { setDbForTests } from "../src/db.js";
import { listInbox } from "../src/inbox-mail.js";
import { setLoopStorageForTests } from "../src/loop-files.js";
import { deliverFinishedRun } from "../src/loops.js";
import { readTaskOutput } from "../src/task-output.js";
import type { Loop, LoopRun } from "../src/types.js";
import { MemoryDb } from "./memory-db.js";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";
const CLAUDE = "33333333-3333-4333-8333-333333333333";
const RUN = "77777777-7777-4777-8777-777777777777";
const LIST = "88888888-8888-4888-8888-888888888888";

function loop(): Loop {
  return {
    id: "loop-1",
    workspace_id: WS,
    slug: "launch",
    name: "Launch posts",
    description: null,
    cron: null,
    next_run_at: null,
    is_active: true,
    stages: [],
  };
}

function run(): LoopRun {
  return { id: RUN, workspace_id: WS, loop_id: "loop-1", status: "done", current_stage: 0, started_at: "2026-12-28T10:00:00.000Z", completed_at: "2026-12-28T11:00:00.000Z" };
}

function seedBase(memory: MemoryDb, expected: string, pick: "single" | "multi" | "vote" = "multi") {
  memory.rows("workspace_members").push({ workspace_id: WS, user_id: USER, role: "owner" });
  memory.rows("agents").push({ id: CLAUDE, workspace_id: WS, name: "Claude" });
  memory.rows("loops").push({ id: "loop-1", workspace_id: WS, name: "Launch posts", slug: "launch" });
  memory.rows("loop_runs").push({ id: RUN, workspace_id: WS, loop_id: "loop-1", status: "done", current_stage: 0 });
  memory.rows("loop_steps").push({
    id: "step-0",
    workspace_id: WS,
    loop_id: "loop-1",
    position: 0,
    kind: "agent",
    title: "Posts",
    instructions: "Send posts.",
    agent_id: CLAUDE,
    expected_output: expected,
    output_spec: { pick },
    completion_mode: expected === "brief" ? "read" : "approval",
  });
}

function deliveryNote(memory: MemoryDb) {
  return memory.rows("tasks").find((row) => row.system_kind === "loop_delivery");
}

function completionCopy(note: Record<string, unknown> | undefined) {
  const text = String(note?.result_summary ?? "");
  const html = renderInboxMarkdown(text);
  return { text, html, brief: String(note?.brief ?? "") };
}

test("completion selection copy keeps the winner and drops losing vote scores", () => {
  const previous = {
    kind: "checklist" as const,
    text: "Three posts.",
    files: [],
    items: [{ title: "Monday", body: "One", note: null }],
    contacts: [],
    emails: [],
    vote: {
      winner_id: "item-a",
      winner_label: "Monday",
      scores: [
        { id: "item-a", label: "Monday", score: 4 },
        { id: "item-b", label: "Tuesday", score: 1 },
        { id: "item-c", label: "Wednesday", score: 1 },
      ],
      tied: false,
    },
  };
  const handoff = formatPrevious(previous);
  assert.match(handoff, /Tuesday: 1/);
  const completion = formatCompletionSelection(previous);
  assert.match(completion, /Monday/);
  assert.match(completion, /Vote result: Monday was selected/);
  assert.doesNotMatch(completion, /Tuesday/);
  assert.doesNotMatch(completion, /Wednesday/);
  const stored = "Vote result: Monday was selected.\n- Monday: 4\n- Tuesday: 1\n- Wednesday: 1";
  assert.equal(selectedOptionsOnly(stored), "Vote result: Monday was selected.\n- Monday: 4");
});

test("list single-select completion email includes only the chosen option", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seedBase(memory, "checklist", "single");
    memory.rows("tasks").push({
      id: LIST,
      workspace_id: WS,
      title: "Posts",
      status: "done",
      is_human: false,
      loop_run_id: RUN,
      stage_index: 0,
      expected_output: "checklist",
      output_spec: { pick: "single" },
      result_summary: "Three posts.",
      assignee_agent_id: CLAUDE,
    });
    memory.rows("loop_checklist_items").push(
      { id: "item-a", workspace_id: WS, loop_run_id: RUN, task_id: LIST, title: "Monday", body: "One", round: 1, selected: true },
      { id: "item-b", workspace_id: WS, loop_run_id: RUN, task_id: LIST, title: "Tuesday", body: "Two", round: 1, selected: false },
      { id: "item-c", workspace_id: WS, loop_run_id: RUN, task_id: LIST, title: "Wednesday", body: "Three", round: 1, selected: false },
    );
    await deliverFinishedRun(loop(), run(), LIST, "done");
    const copy = completionCopy(deliveryNote(memory));
    assert.match(copy.text, /Monday/);
    assert.doesNotMatch(copy.text, /Tuesday/);
    assert.doesNotMatch(copy.text, /Wednesday/);
    assert.match(copy.html, /Monday/);
    assert.doesNotMatch(copy.html, /Tuesday/);
    assert.doesNotMatch(copy.brief, /Tuesday/);
    const output = await readTaskOutput(USER, WS, String(deliveryNote(memory)?.id));
    assert.equal(output.checklist.length, 1);
    assert.equal(output.checklist[0]?.title, "Monday");
    const inbox = await listInbox(USER, WS, {});
    const item = inbox.items.find((row) => row.item_key === `delivery:${deliveryNote(memory)?.id}`);
    assert.match(item?.body ?? "", /Monday/);
    assert.doesNotMatch(item?.body ?? "", /Tuesday/);
  } finally {
    setDbForTests(null);
  }
});

test("list multi-select completion email includes only the chosen subset", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seedBase(memory, "checklist", "multi");
    memory.rows("tasks").push({
      id: LIST,
      workspace_id: WS,
      title: "Posts",
      status: "done",
      is_human: false,
      loop_run_id: RUN,
      stage_index: 0,
      expected_output: "checklist",
      output_spec: { pick: "multi" },
      result_summary: "Three posts.",
      assignee_agent_id: CLAUDE,
    });
    memory.rows("loop_checklist_items").push(
      { id: "item-a", workspace_id: WS, loop_run_id: RUN, task_id: LIST, title: "Monday", body: "One", round: 1, selected: true },
      { id: "item-b", workspace_id: WS, loop_run_id: RUN, task_id: LIST, title: "Tuesday", body: "Two", round: 1, selected: true },
      { id: "item-c", workspace_id: WS, loop_run_id: RUN, task_id: LIST, title: "Wednesday", body: "Three", round: 1, selected: false },
    );
    await deliverFinishedRun(loop(), run(), LIST, "done");
    const copy = completionCopy(deliveryNote(memory));
    assert.match(copy.text, /Monday/);
    assert.match(copy.text, /Tuesday/);
    assert.doesNotMatch(copy.text, /Wednesday/);
    assert.match(copy.html, /Monday/);
    assert.match(copy.html, /Tuesday/);
    assert.doesNotMatch(copy.html, /Wednesday/);
    const output = await readTaskOutput(USER, WS, String(deliveryNote(memory)?.id));
    assert.deepEqual(output.checklist.map((item) => item.title).sort(), ["Monday", "Tuesday"]);
  } finally {
    setDbForTests(null);
  }
});

test("list ranked-vote completion email includes only the winning option", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seedBase(memory, "checklist", "vote");
    memory.rows("tasks").push({
      id: LIST,
      workspace_id: WS,
      title: "Posts",
      status: "done",
      is_human: false,
      loop_run_id: RUN,
      stage_index: 0,
      expected_output: "checklist",
      output_spec: { pick: "vote" },
      result_summary: "Three posts.",
      assignee_agent_id: CLAUDE,
    });
    memory.rows("loop_checklist_items").push(
      { id: "item-a", workspace_id: WS, loop_run_id: RUN, task_id: LIST, title: "Monday", body: "One", round: 1, selected: true },
      { id: "item-b", workspace_id: WS, loop_run_id: RUN, task_id: LIST, title: "Tuesday", body: "Two", round: 1, selected: false },
      { id: "item-c", workspace_id: WS, loop_run_id: RUN, task_id: LIST, title: "Wednesday", body: "Three", round: 1, selected: false },
    );
    memory.rows("loop_vote_results").push({
      workspace_id: WS,
      task_id: LIST,
      phase: "decided",
      winner_id: "item-a",
      scores: [
        { id: "item-a", score: 4 },
        { id: "item-b", score: 1 },
        { id: "item-c", score: 1 },
      ],
      tied_ids: [],
    });
    await deliverFinishedRun(loop(), run(), LIST, "done");
    const copy = completionCopy(deliveryNote(memory));
    assert.match(copy.text, /Monday/);
    assert.match(copy.text, /Vote result: Monday was selected/);
    assert.doesNotMatch(copy.text, /Tuesday/);
    assert.doesNotMatch(copy.text, /Wednesday/);
    assert.doesNotMatch(copy.text, /Tuesday: 1/);
    assert.match(copy.html, /Monday/);
    assert.doesNotMatch(copy.html, /Tuesday/);
    const output = await readTaskOutput(USER, WS, String(deliveryNote(memory)?.id));
    assert.equal(output.checklist.length, 1);
    assert.doesNotMatch(output.output, /Tuesday/);
    const inbox = await listInbox(USER, WS, {});
    const item = inbox.items.find((row) => row.item_key === `delivery:${deliveryNote(memory)?.id}`);
    assert.match(item?.body ?? "", /Monday/);
    assert.doesNotMatch(item?.body ?? "", /Tuesday/);
  } finally {
    setDbForTests(null);
  }
});

test("image select completion email includes only the selected image", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  setLoopStorageForTests({ put: async () => {}, sign: async (path) => `https://files.example/${path}` });
  try {
    seedBase(memory, "image_selects", "multi");
    memory.rows("tasks").push({
      id: LIST,
      workspace_id: WS,
      title: "Posts",
      status: "done",
      is_human: false,
      loop_run_id: RUN,
      stage_index: 0,
      expected_output: "image_selects",
      output_spec: { pick: "multi" },
      result_summary: "Two launch images.",
      assignee_agent_id: CLAUDE,
    });
    memory.rows("loop_image_selects").push(
      { id: "img-keep", workspace_id: WS, loop_run_id: RUN, task_id: LIST, text: "Clinic note", alt_text: "Clinic note", image_path: "ws/keep.png", image_ready: true, status: "approved", selected: true, round: 1, position: 0 },
      { id: "img-skip", workspace_id: WS, loop_run_id: RUN, task_id: LIST, text: "Hold pricing", alt_text: "Hold pricing", image_path: "ws/skip.png", image_ready: true, status: "pending", selected: false, round: 1, position: 1 },
    );
    await deliverFinishedRun(loop(), run(), LIST, "done");
    const copy = completionCopy(deliveryNote(memory));
    assert.match(copy.text, /Clinic note/);
    assert.doesNotMatch(copy.text, /Hold pricing/);
    assert.match(copy.html, /Clinic note/);
    assert.doesNotMatch(copy.html, /Hold pricing/);
    const output = await readTaskOutput(USER, WS, String(deliveryNote(memory)?.id));
    assert.equal(output.image_selects.length, 1);
    assert.equal(output.image_selects[0]?.id, "img-keep");
    assert.equal(output.image_selects.some((item) => item.id === "img-skip"), false);
    const inbox = await listInbox(USER, WS, {});
    const item = inbox.items.find((row) => row.item_key === `delivery:${deliveryNote(memory)?.id}`);
    assert.match(item?.body ?? "", /Clinic note/);
    assert.doesNotMatch(item?.body ?? "", /Hold pricing/);
  } finally {
    setLoopStorageForTests(null);
    setDbForTests(null);
  }
});

test("non-selection step completion email keeps the written summary", async () => {
  const memory = new MemoryDb();
  setDbForTests(memory.client() as never);
  try {
    seedBase(memory, "brief");
    memory.rows("tasks").push({
      id: LIST,
      workspace_id: WS,
      title: "Draft",
      status: "done",
      is_human: false,
      loop_run_id: RUN,
      stage_index: 0,
      expected_output: "brief",
      result_summary: "Overnight mail is quiet. One vendor asked for the price list.",
      assignee_agent_id: CLAUDE,
    });
    await deliverFinishedRun(loop(), run(), LIST, "done");
    const copy = completionCopy(deliveryNote(memory));
    assert.equal(copy.text, "Overnight mail is quiet. One vendor asked for the price list.");
    assert.match(copy.brief, /Overnight mail is quiet/);
    assert.doesNotMatch(copy.text, /Previous output/);
    const output = await readTaskOutput(USER, WS, String(deliveryNote(memory)?.id));
    assert.match(output.output, /Overnight mail is quiet/);
    assert.equal(output.checklist.length, 0);
    assert.equal(output.image_selects.length, 0);
  } finally {
    setDbForTests(null);
  }
});
