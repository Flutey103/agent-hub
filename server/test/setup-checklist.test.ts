import assert from "node:assert/strict";
import { test } from "node:test";
import { SETUP_GATES, canSeeSetupStep, setupChecklistOpen, visibleSetupSteps, type SetupGate } from "../../shared/setup-checklist.js";

const steps: { id: string; gate: SetupGate; done: boolean }[] = [
  { id: "rename", gate: "admin", done: false },
  { id: "invite", gate: "admin", done: false },
  { id: "connect", gate: "member", done: false },
  { id: "check-in", gate: "agent-owner", done: false },
  { id: "capabilities", gate: "member", done: true },
  { id: "task", gate: "member", done: false },
  { id: "display-name", gate: "member", done: false },
];

test("an owner sees the rename step and a member does not", () => {
  const owner = visibleSetupSteps(steps, "owner", false).map((step) => step.id);
  const admin = visibleSetupSteps(steps, "admin", false).map((step) => step.id);
  const member = visibleSetupSteps(steps, "member", false).map((step) => step.id);
  assert.deepEqual(owner, ["rename", "invite", "connect", "capabilities", "task", "display-name"]);
  assert.deepEqual(admin, owner);
  assert.deepEqual(member, ["connect", "capabilities", "task", "display-name"]);
  assert.equal(member.includes("rename"), false);
  assert.equal(member.includes("invite"), false);
  assert.equal(canSeeSetupStep(SETUP_GATES["display-name"], "member", false), true);
  assert.equal("billing" in SETUP_GATES, false);
});

test("a member who connected an assistant can schedule its check-in", () => {
  const without = visibleSetupSteps(steps, "member", false).map((step) => step.id);
  const withAgent = visibleSetupSteps(steps, "member", true).map((step) => step.id);
  assert.equal(without.includes("check-in"), false);
  assert.equal(withAgent.includes("check-in"), true);
  assert.equal(visibleSetupSteps(steps, "admin", false).some((step) => step.id === "check-in"), false);
});

test("the checklist hides when every remaining step is done or out of reach", () => {
  const member = visibleSetupSteps(steps, "member", false);
  assert.equal(setupChecklistOpen(member), true);
  assert.equal(setupChecklistOpen(member.map((step) => ({ ...step, done: true }))), false);
  assert.equal(setupChecklistOpen([]), false);
});
