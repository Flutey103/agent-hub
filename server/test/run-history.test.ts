import assert from "node:assert/strict"
import { test } from "node:test"
import { countCompletedSteps, formatRunDuration, runBadge, runTrigger, stepState } from "../../shared/run-history.js"

test("a run badge follows the run status and how many steps finished", () => {
  assert.equal(runBadge({ status: "running", completedSteps: 1, totalSteps: 3 }), "running")
  assert.equal(runBadge({ status: "done", completedSteps: 3, totalSteps: 3 }), "completed")
  assert.equal(runBadge({ status: "done", completedSteps: 1, totalSteps: 3 }), "partial")
  assert.equal(runBadge({ status: "failed", completedSteps: 0, totalSteps: 3 }), "failed")
  assert.equal(runBadge({ status: "cancelled", completedSteps: 0, totalSteps: 3 }), "skipped")
  assert.equal(runBadge({ status: "cancelled", completedSteps: 1, totalSteps: 3 }), "partial")
  assert.equal(runTrigger("manual"), "manual")
  assert.equal(runTrigger("weekly"), "schedule")
  assert.equal(formatRunDuration("2026-11-30T10:00:00.000Z", "2026-11-30T10:12:00.000Z"), "12m")
})

test("step states mark done, the active step, a failure, and what has not started", () => {
  assert.equal(stepState({ index: 0, currentStage: 1, runStatus: "running", taskStatus: "done" }), "done")
  assert.equal(stepState({ index: 1, currentStage: 1, runStatus: "running", taskStatus: "claimed" }), "active")
  assert.equal(stepState({ index: 2, currentStage: 1, runStatus: "running" }), "upcoming")
  assert.equal(stepState({ index: 1, currentStage: 1, runStatus: "running", taskStatus: "failed" }), "failed")
  assert.equal(stepState({ index: 1, currentStage: 1, runStatus: "running", approvalStatus: "open" }), "active")
  assert.equal(stepState({ index: 2, currentStage: 1, runStatus: "failed" }), "skipped")
  assert.equal(stepState({ index: 0, currentStage: 1, runStatus: "cancelled", taskStatus: "cancelled" }), "skipped")
  assert.equal(countCompletedSteps(["done", "active", "upcoming"]), 1)
})
