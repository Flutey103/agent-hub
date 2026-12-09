export type WorkspaceRole = "owner" | "admin" | "member"

/**
 * Who may see a setup prompt. These match the server checks:
 * admin is requireWorkspaceAdmin (owner or admin),
 * agent-owner is assertAgentOwner,
 * member is requireMembership.
 * There is no billing step in the product.
 */
export const SETUP_GATES = {
  rename: "admin",
  invite: "admin",
  connect: "member",
  "check-in": "agent-owner",
  capabilities: "member",
  "second-assistant": "member",
  task: "member",
  handoff: "member",
  "starter-loop": "member",
  "display-name": "member",
} as const

export type SetupGate = (typeof SETUP_GATES)[keyof typeof SETUP_GATES]

export function canSeeSetupStep(gate: SetupGate, role: WorkspaceRole, ownsAgent: boolean): boolean {
  if (gate === "admin") return role === "owner" || role === "admin"
  if (gate === "agent-owner") return ownsAgent
  return true
}

export function visibleSetupSteps<T extends { gate: SetupGate }>(steps: T[], role: WorkspaceRole, ownsAgent: boolean): T[] {
  return steps.filter((step) => canSeeSetupStep(step.gate, role, ownsAgent))
}

/** The checklist stays up only while this person still has a step they can do. */
export function setupChecklistOpen(steps: { done: boolean }[]): boolean {
  return steps.some((step) => !step.done)
}
