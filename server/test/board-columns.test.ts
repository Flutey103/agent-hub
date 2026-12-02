import assert from "node:assert/strict"
import { test } from "node:test"
import { columnForBoard, columnForHub, doneByLabel, hubKind, matchesFilters, statusChoices, type WorkCard } from "../../shared/board-columns.js"

test("board and hub work land in columns from their real state", () => {
  assert.equal(columnForBoard({ status: "inbox" }).column, "todo")
  assert.equal(columnForBoard({ status: "assigned", assignee_user_id: "user" }).assignee, "me")
  assert.equal(columnForBoard({ status: "assigned", assignee_agent_id: "claude" }).column, "queued")
  assert.equal(columnForBoard({ status: "in_progress", assignee_agent_id: "grok" }).column, "progress")
  assert.equal(columnForBoard({ status: "in_review", assignee_agent_id: "claude" }).column, "review")
  assert.equal(columnForBoard({ status: "done" }).column, "done")
  assert.equal(columnForBoard({ status: "dismissed" }).column, "dismissed")

  assert.equal(columnForHub({ status: "awaiting_human", is_human: true }).column, "todo")
  assert.equal(columnForHub({ status: "queued", assignee_agent_id: "claude" }).column, "queued")
  assert.equal(columnForHub({ status: "queued" }).assignee, "unassigned")
  assert.equal(columnForHub({ status: "claimed", claimed_by: "grok" }).column, "progress")
  assert.equal(columnForHub({ status: "in_review" }).column, "review")
  assert.equal(columnForHub({ status: "done" }).column, "done")
  assert.equal(columnForHub({ status: "failed" }).column, "done")
  assert.equal(columnForHub({ status: "cancelled" }).column, "dismissed")

  assert.equal(hubKind({ system_kind: "system_capability_sync" }), "system")
  assert.equal(hubKind({ loop_run_id: "run-1" }), "loop")
  assert.equal(hubKind({}), "task")
})

test("filters combine and a loop card is not treated as movable", () => {
  const card: WorkCard = {
    id: "1",
    kind: "loop",
    title: "Digest",
    detail: "",
    column: "progress",
    assignee: "claude",
    priority: 2,
    dueAt: null,
    loopId: "loop-1",
    sourceLabel: "Morning digest",
    statusLabel: "In progress",
    updatedAt: "2026-11-30T00:00:00.000Z",
    movable: false,
    rawStatus: "claimed",
    loopRunId: "run-1",
    stepPosition: 0,
    completedByAgentId: null,
    abandonedCount: 0,
    abandonedAt: null,
    abandonedBy: null,
    archived: false,
  }
  assert.equal(card.movable, false)
  assert.equal(matchesFilters(card, { assignee: "claude", kind: "loop", loop: "loop-1", status: "progress", priority: "2", due: "none", q: "digest", view: "active" }), true)
  assert.equal(matchesFilters(card, { assignee: "any", kind: "board", loop: "any", status: "any", priority: "any", due: "any", q: "", view: "active" }), false)
  const locked = statusChoices({ kind: "system", column: "queued", rawStatus: "queued" })
  assert.equal(locked[0]?.disabled, true)
  const board = statusChoices({ kind: "board", column: "queued", rawStatus: "assigned" })
  assert.equal(board[0]?.id, "complete")
  assert.equal(board.find((choice) => choice.id === "todo")?.disabled, false)
  assert.equal(board.find((choice) => choice.id === "progress")?.disabled, true)
  const approval = statusChoices({ kind: "approval", column: "review", rawStatus: "open" })
  assert.equal(approval[0]?.id, "approve")
  assert.equal(approval.find((choice) => choice.id === "rework")?.needsNote, true)
  assert.equal(doneByLabel({ rawStatus: "done", completedBy: "agent", agentName: "Claude" }), "Claude")
  assert.equal(doneByLabel({ rawStatus: "done", completedBy: "human", agentName: null }), "you")
  assert.equal(doneByLabel({ rawStatus: "failed", completedBy: "agent", agentName: "Claude" }), null)
})
