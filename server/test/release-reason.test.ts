import assert from "node:assert/strict";
import { test } from "node:test";
import { hubWorkCards } from "../../shared/board-columns.js";
import { REWORK_MARKER, STALE_MARKER, SUPERSEDED_MARKER, queuedReleaseReason } from "../../shared/rework.js";

test("queued release reasons hide internal markers and empty values", () => {
  assert.equal(queuedReleaseReason({ status: "queued", last_release_reason: "Session blocked encoded file data." }), "Session blocked encoded file data.");
  assert.equal(queuedReleaseReason({ status: "assigned", last_release_reason: "Need the mailbox login." }), "Need the mailbox login.");
  assert.equal(queuedReleaseReason({ status: "queued", last_release_reason: REWORK_MARKER }), null);
  assert.equal(queuedReleaseReason({ status: "queued", last_release_reason: STALE_MARKER }), null);
  assert.equal(queuedReleaseReason({ status: "queued", last_release_reason: SUPERSEDED_MARKER }), null);
  assert.equal(queuedReleaseReason({ status: "queued", last_release_reason: "  " }), null);
  assert.equal(queuedReleaseReason({ status: "claimed", last_release_reason: "Need the mailbox login." }), null);
  assert.equal(queuedReleaseReason({ status: "done", last_release_reason: "Need the mailbox login." }), null);
});

test("queued loop and standalone cards carry the agent release reason", () => {
  const context = {
    loops: [{ id: "loop-1", name: "Launch images" }],
    runs: [{ id: "run-1", loop_id: "loop-1" }],
    steps: [{ loop_id: "loop-1", position: 0, title: "Image selects" }],
  };
  const loopCards = hubWorkCards({
    hub: [{
      id: "step-task",
      title: "Launch images: Image selects",
      brief: "Send the launch images.",
      status: "queued",
      assignee_agent_id: "claude",
      loop_run_id: "run-1",
      stage_index: 0,
      expected_output: "image_selects",
      last_release_reason: "This session blocked encoded file data in tool arguments.",
      updated_at: "2026-12-23T10:00:00.000Z",
    }],
    ...context,
  });
  assert.equal(loopCards[0]?.column, "queued");
  assert.equal(loopCards[0]?.kind, "loop");
  assert.equal(loopCards[0]?.releaseReason, "This session blocked encoded file data in tool arguments.");

  const reworkCards = hubWorkCards({
    hub: [{
      id: "rework-task",
      title: "Launch images: Image selects",
      status: "queued",
      assignee_agent_id: "claude",
      loop_run_id: "run-1",
      stage_index: 0,
      last_release_reason: REWORK_MARKER,
      updated_at: "2026-12-23T10:00:00.000Z",
    }],
    ...context,
  });
  assert.equal(reworkCards[0]?.releaseReason, null);

  const standalone = hubWorkCards({
    hub: [{
      id: "task-1",
      title: "Collect the vendor replies",
      status: "queued",
      assignee_agent_id: "claude",
      last_release_reason: "Need the vendor mailbox login before this can continue.",
      updated_at: "2026-12-23T10:00:00.000Z",
    }],
    loops: [],
    runs: [],
    steps: [],
  });
  assert.equal(standalone[0]?.kind, "task");
  assert.equal(standalone[0]?.releaseReason, "Need the vendor mailbox login before this can continue.");
});
