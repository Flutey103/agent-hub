import { completionLabel, completionMode } from "./loop-result.js"

/** Headings Jordan asked for, in order. */
export const STEP_STAGE_HEADINGS = {
  title: "Give the step a title",
  instructions: "Tell the agent what you want them to do",
  agent: "Who gets the task?",
  format: "How would you like the response formatted?",
  action: "Actions when completed",
  review: "Who's reviewing?",
  extras: "Want to include any knowledge or a design system?",
} as const

export type StepStage = keyof typeof STEP_STAGE_HEADINGS

const ORDER: StepStage[] = ["title", "instructions", "agent", "format", "action", "review", "extras"]

export function formatForcesApproval(output: string | null | undefined): boolean {
  return output === "emails" || output === "contacts" || output === "checklist"
}

export function actionIsApproval(step: { expected_output?: string | null; completion_mode?: unknown }): boolean {
  return formatForcesApproval(step.expected_output) || completionMode(step.completion_mode) === "approval"
}

export function stagesForStep(step: { kind?: string | null; expected_output?: string | null; completion_mode?: unknown }): StepStage[] {
  if (step.kind === "approval") return ["title", "instructions", "action"]
  return ORDER.filter((stage) => stage !== "review" || actionIsApproval(step))
}

export function stageCanContinue(stage: StepStage, step: {
  title?: string
  instructions?: string
  agent_id?: string
  kind?: string
  expected_output?: string | null
}): boolean {
  if (stage === "title") return Boolean(step.title?.trim())
  if (stage === "instructions") return Boolean(step.instructions?.trim())
  if (stage === "agent" && step.kind !== "approval") return Boolean(step.agent_id)
  if (stage === "format") return Boolean(step.expected_output)
  return true
}

export function stageSummary(stage: StepStage, input: {
  title?: string
  instructions?: string
  agentName?: string | null
  formatLabel?: string
  completionMode?: unknown
  forced?: boolean
  reviewerNames?: string[]
}): string {
  if (stage === "title") return input.title?.trim() || "No title yet"
  if (stage === "instructions") {
    const text = input.instructions?.replace(/\s+/g, " ").trim()
    if (!text) return "No instructions yet"
    return text.length > 72 ? `${text.slice(0, 71)}…` : text
  }
  if (stage === "agent") return input.agentName?.trim() || "No assistant yet"
  if (stage === "format") return input.formatLabel || "Brief"
  if (stage === "action") return input.forced ? "Needs approval" : completionLabel(input.completionMode)
  if (stage === "review") return input.reviewerNames?.length ? input.reviewerNames.join(", ") : "Loop owner"
  return "Optional"
}
