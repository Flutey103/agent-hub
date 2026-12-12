import assert from "node:assert/strict"
import { test } from "node:test"
import { EMPTY_FILTERS, activeFilterKeys, columnForBoard, columnForHub, doneByLabel, filtersFromSearch, hiddenByFilters, hubKind, hubWorkCards, matchesFilters, searchParamsForFilters, statusChoices, type WorkCard } from "../../shared/board-columns.js"
import { isReadOnlyLoopNote } from "../../shared/loop-result.js"

test("board and hub work land in columns from their real state", () => {
  assert.equal(columnForBoard({ status: "inbox" }).column, "todo")
  assert.equal(columnForBoard({ status: "assigned", assignee_user_id: "user" }).assignee, "me")
  assert.equal(columnForBoard({ status: "assigned", assignee_agent_id: "claude" }).column, "queued")
  assert.equal(columnForBoard({ status: "in_progress", assignee_agent_id: "grok" }).column, "progress")
  assert.equal(columnForBoard({ status: "in_review", assignee_agent_id: "claude" }).column, "review")
  assert.equal(columnForBoard({ status: "done" }).column, "done")
  assert.equal(columnForBoard({ status: "dismissed" }).column, "dismissed")

  assert.equal(columnForHub({ status: "awaiting_human", is_human: true }).column, "todo")
  assert.equal(columnForHub({ status: "awaiting_human", is_human: true, system_kind: "loop_delivery", review_mode: "read" }).column, "done")
  assert.equal(hubWorkCards({ hub: [{ id: "note", title: "Sales Report: Draft", status: "awaiting_human", is_human: true, system_kind: "loop_delivery", review_mode: "read", updated_at: "2026-12-03T12:00:00.000Z" }], loops: [], runs: [], steps: [] }).length, 0)
  const readNote = { status: "awaiting_human", system_kind: "loop_delivery", review_mode: "read" }
  assert.equal(readNote.status === "awaiting_human" && !isReadOnlyLoopNote(readNote), false)
  assert.equal({ status: "awaiting_human" }.status === "awaiting_human" && !isReadOnlyLoopNote({}), true)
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
    outputLabel: "Brief",
    systemKind: null,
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
  assert.equal(matchesFilters(card, { ...EMPTY_FILTERS, kind: "task" }), true)
})

test("a loop step stays on the assignee board from queue through done", () => {
  const context = {
    loops: [{ id: "loop-1", name: "Social Posts" }],
    runs: [{ id: "run-1", loop_id: "loop-1" }],
    steps: [
      { loop_id: "loop-1", position: 0, title: "What's going on" },
      { loop_id: "loop-1", position: 1, title: "Review" },
    ],
  }
  const step = {
    id: "step-task",
    title: "Social Posts: What's going on",
    brief: "Draft ten posts.",
    assignee_agent_id: "claude",
    is_human: false,
    loop_run_id: "run-1",
    stage_index: 0,
    expected_output: "checklist",
    priority: 3,
    updated_at: "2026-12-02T22:38:00.000Z",
  }
  const queued = hubWorkCards({ hub: [{ ...step, status: "queued" }], ...context })
  assert.equal(queued.length, 1)
  assert.equal(queued[0]?.column, "queued")
  assert.equal(queued[0]?.assignee, "claude")
  assert.equal(queued[0]?.sourceLabel, "Social Posts · What's going on")
  assert.equal(queued[0]?.outputLabel, "Checklist")
  assert.equal(matchesFilters(queued[0]!, EMPTY_FILTERS), true)
  assert.equal(matchesFilters(queued[0]!, { ...EMPTY_FILTERS, kind: "task", assignee: "claude" }), true)

  const claimed = hubWorkCards({ hub: [{ ...step, status: "claimed", claimed_by: "claude" }], ...context })
  assert.equal(claimed[0]?.column, "progress")
  const done = hubWorkCards({ hub: [{ ...step, status: "done", completed_by_agent_id: "claude" }], ...context })
  assert.equal(done[0]?.column, "done")
  const cancelled = hubWorkCards({ hub: [{ ...step, status: "cancelled" }], ...context })
  assert.equal(cancelled[0]?.column, "dismissed")
  const archived = hubWorkCards({ hub: [{ ...step, status: "done", archived_at: "2026-12-03T00:00:00.000Z" }], ...context })
  assert.equal(matchesFilters(archived[0]!, EMPTY_FILTERS), false)
  assert.equal(matchesFilters(archived[0]!, { ...EMPTY_FILTERS, view: "archived" }), true)

  const withApproval = hubWorkCards({
    hub: [{ ...step, status: "done" }],
    approvals: [{ id: "appr-1", summary: "Pick the posts", status: "open", loop_id: "loop-1", loop_name: "Social Posts", loop_run_id: "run-1", step_position: 1 }],
    ...context,
  })
  assert.equal(withApproval.filter((card) => card.kind === "approval").length, 1)
  assert.equal(withApproval.filter((card) => card.id === "step-task").length, 1)
  const repeated = hubWorkCards({
    hub: [{ ...step, status: "awaiting_human", is_human: true, stage_index: 1 }],
    approvals: [{ id: "appr-1", summary: "Pick the posts", status: "open", loop_id: "loop-1", loop_name: "Social Posts", loop_run_id: "run-1", step_position: 1 }],
    ...context,
  })
  assert.equal(repeated.filter((card) => card.loopRunId === "run-1" && card.stepPosition === 1).length, 1)
})

test("a design-system build stays visible when the board is filtered to tasks", () => {
  const context = { loops: [], runs: [], steps: [] }
  const build = hubWorkCards({
    hub: [{
      id: "build-1",
      title: "Build a design system from the repo",
      brief: "Draft.",
      status: "queued",
      assignee_agent_id: "claude",
      is_human: false,
      system_kind: "design_system_build",
      priority: 2,
      updated_at: "2026-12-03T12:00:00.000Z",
    }],
    ...context,
  })
  assert.equal(build[0]?.column, "queued")
  assert.equal(build[0]?.assignee, "claude")
  assert.equal(build[0]?.sourceLabel, "Build design system")
  assert.equal(build[0]?.movable, false)
  assert.equal(statusChoices({ kind: build[0]!.kind, column: "queued", rawStatus: "queued" })[0]?.disabled, true)
  assert.equal(matchesFilters(build[0]!, EMPTY_FILTERS), true)
  assert.equal(matchesFilters(build[0]!, { ...EMPTY_FILTERS, kind: "task", assignee: "claude" }), true)

  const share = hubWorkCards({
    hub: [{ id: "share-1", title: "Share the design system", brief: "Tokens.", status: "queued", assignee_agent_id: "claude", system_kind: "design_system_share", updated_at: "2026-12-03T12:00:00.000Z" }],
    ...context,
  })
  assert.equal(matchesFilters(share[0]!, { ...EMPTY_FILTERS, kind: "task" }), true)

  const sync = hubWorkCards({
    hub: [{ id: "sync-1", title: "Sync capabilities", brief: "Catalogue.", status: "queued", assignee_agent_id: "claude", system_kind: "system_capability_sync", updated_at: "2026-12-03T12:00:00.000Z" }],
    ...context,
  })
  assert.equal(matchesFilters(sync[0]!, { ...EMPTY_FILTERS, kind: "task" }), false)
  assert.equal(matchesFilters(sync[0]!, EMPTY_FILTERS), true)
})

test("default board filters show every current task and a clear resets the link", () => {
  assert.equal(EMPTY_FILTERS.kind, "any")
  assert.deepEqual(activeFilterKeys(EMPTY_FILTERS), [])
  const cards = hubWorkCards({
    hub: [
      { id: "task-1", title: "Write the update", brief: "Friday note.", status: "queued", assignee_agent_id: "claude", updated_at: "2026-12-03T12:00:00.000Z" },
      { id: "loop-1", title: "Draft the posts", brief: "Ten posts.", status: "queued", assignee_agent_id: "claude", loop_run_id: "run-1", stage_index: 0, updated_at: "2026-12-03T12:01:00.000Z" },
      { id: "build-1", title: "Build a design system from the repo", brief: "Draft.", status: "queued", assignee_agent_id: "claude", system_kind: "design_system_build", updated_at: "2026-12-03T12:02:00.000Z" },
      { id: "sync-1", title: "Sync capabilities", brief: "Catalogue.", status: "queued", assignee_agent_id: "grok", system_kind: "system_capability_sync", updated_at: "2026-12-03T12:03:00.000Z" },
      { id: "old-1", title: "Last week's update", brief: "Filed.", status: "done", assignee_agent_id: "claude", archived_at: "2026-12-03T00:00:00.000Z", updated_at: "2026-12-02T12:00:00.000Z" },
    ],
    loops: [{ id: "loop", name: "Social Posts" }],
    runs: [{ id: "run-1", loop_id: "loop" }],
    steps: [{ loop_id: "loop", position: 0, title: "Draft" }],
  })
  const visible = cards.filter((card) => matchesFilters(card, EMPTY_FILTERS)).map((card) => card.id)
  assert.deepEqual(visible.sort(), ["build-1", "loop-1", "sync-1", "task-1"])
  assert.equal(hiddenByFilters(cards, EMPTY_FILTERS), 0)

  const narrowed = { ...EMPTY_FILTERS, kind: "task", assignee: "claude" }
  assert.deepEqual(activeFilterKeys(narrowed).sort(), ["assignee", "kind"])
  assert.equal(matchesFilters(cards.find((card) => card.id === "build-1")!, narrowed), true)
  assert.equal(matchesFilters(cards.find((card) => card.id === "sync-1")!, narrowed), false)
  assert.equal(hiddenByFilters(cards, narrowed), 1)

  const params = searchParamsForFilters(narrowed)
  assert.equal(params.get("kind"), "task")
  assert.equal(params.get("assignee"), "claude")
  assert.equal(filtersFromSearch(params).kind, "task")
  assert.equal(searchParamsForFilters(EMPTY_FILTERS).toString(), "")
  assert.deepEqual(activeFilterKeys(filtersFromSearch(searchParamsForFilters(EMPTY_FILTERS))), [])
})
