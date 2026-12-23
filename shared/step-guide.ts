import { completionLabel, completionMode } from "./loop-result.js"

/** Headings Jordan asked for, in order. */
export const STEP_STAGE_HEADINGS = {
  title: "Give the step a title",
  instructions: "Tell the agent what you want them to do",
  agent: "Who gets the task?",
  format: "How would you like the response formatted?",
  document: "Where should we save the document?",
  action: "Actions when completed",
  review: "Who's reviewing?",
  extras: "Want to include any knowledge or a design system?",
} as const

export type StepStage = keyof typeof STEP_STAGE_HEADINGS

const ORDER: StepStage[] = ["title", "instructions", "agent", "format", "document", "action", "review", "extras"]

export function formatForcesApproval(output: string | null | undefined): boolean {
  return output === "emails" || output === "contacts" || output === "checklist" || output === "image_selects"
}

/** Brief, PDF, Word, and CSV leave a file or written result that can be saved. Checklist, contacts, and email drafts do not. */
export function formatCreatesDocument(output: string | null | undefined): boolean {
  return output === "brief" || output === "pdf" || output === "docx" || output === "csv"
}

export function forcedActionReason(output: string | null | undefined): string {
  if (output === "contacts") return "Contacts always need review before anything happens with them."
  if (output === "emails") return "Email drafts always need review before anything happens with them."
  if (output === "checklist") return "A checklist always needs review before anything happens with them."
  if (output === "image_selects") return "Image selects always need review before anything happens with them."
  return "This response always needs review before anything happens with it."
}

export function actionIsApproval(step: { expected_output?: string | null; completion_mode?: unknown }): boolean {
  return formatForcesApproval(step.expected_output) || completionMode(step.completion_mode) === "approval"
}

export function stagesForStep(step: { kind?: string | null; expected_output?: string | null; completion_mode?: unknown }): StepStage[] {
  if (step.kind === "approval") return ["title", "instructions", "action"]
  return ORDER.filter((stage) => {
    if (stage === "review") return actionIsApproval(step)
    if (stage === "document") return formatCreatesDocument(step.expected_output)
    return true
  })
}

export function stageCanContinue(stage: StepStage, step: {
  title?: string
  instructions?: string
  agent_id?: string | null
  kind?: string | null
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
  destination?: string | null
  folderName?: string | null
}): string {
  if (stage === "title") return input.title?.trim() || "No title yet"
  if (stage === "instructions") {
    const text = input.instructions?.replace(/\s+/g, " ").trim()
    if (!text) return "No instructions yet"
    return text.length > 72 ? `${text.slice(0, 71)}…` : text
  }
  if (stage === "agent") return input.agentName?.trim() || "No assistant yet"
  if (stage === "format") return input.formatLabel || "Brief"
  if (stage === "action") return input.forced ? "Needs reviewing" : completionLabel(input.completionMode)
  if (stage === "document") {
    if (input.destination === "personal") return "Personal"
    if (input.destination === "folder") return input.folderName?.trim() || "A shared folder"
    return "Don't save a document"
  }
  if (stage === "review") return input.reviewerNames?.length ? input.reviewerNames.join(", ") : "Loop owner"
  return "Optional"
}

export type StageDone = Partial<Record<StepStage, true>>

type StageStep = {
  kind?: string | null
  title?: string
  instructions?: string
  agent_id?: string | null
  expected_output?: string | null
  completion_mode?: unknown
  stage_done?: unknown
  use_approval_status?: string | null
}

/** Keep only stages the user marked that still have the details that stage needs. An omitted value marks every valid stage, which is how older saves stay complete. */
export function stageDoneForSave(step: StageStep, raw: unknown): StageDone {
  const applicable = stagesForStep(step)
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  const done: StageDone = {}
  for (const stage of applicable) {
    const marked = source ? source[stage] === true : stageCanContinue(stage, step)
    if (marked && stageCanContinue(stage, step)) done[stage] = true
  }
  return done
}

export function activationBlockers(steps: StageStep[]): string[] {
  if (!steps.length) return ["Add a step before turning this loop on."]
  const lines: string[] = []
  steps.forEach((step, index) => {
    const title = step.title?.trim() || `Step ${index + 1}`
    const missing = stagesForStep(step).filter((stage) => stageDoneForSave(step, step.stage_done ?? {})[stage] !== true)
    if (missing.length) lines.push(`${title} still needs: ${missing.map((stage) => STEP_STAGE_HEADINGS[stage]).join(", ")}.`)
    if (step.use_approval_status === "pending") lines.push(`${title} is waiting on the assistant owner's sign-off.`)
    if (step.use_approval_status === "declined" || step.use_approval_status === "revoked") lines.push(`${title} was not signed off by the assistant's owner.`)
  })
  return lines
}
