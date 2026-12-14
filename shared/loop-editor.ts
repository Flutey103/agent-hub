import { completionMode } from "./loop-result.js"

/** What the editor posts for one step. A draft only needs a title; unfinished stages stay unmarked. */
export function stepForSave(step: {
  kind: "agent" | "approval"
  title: string
  instructions?: string
  agent_id?: string | null
  expected_output?: string
  output_spec?: unknown
  completion_mode?: unknown
  document_destination?: string | null
  document_folder_id?: string | null
  reviewer_ids?: string[]
  stage_done?: Record<string, unknown> | null
}) {
  return {
    kind: step.kind,
    title: step.title.trim(),
    instructions: (step.instructions ?? "").trim(),
    agent_id: step.kind === "agent" && step.agent_id ? step.agent_id : null,
    stage_done: step.stage_done ?? {},
    expected_output: step.kind === "agent" ? step.expected_output ?? "brief" : "brief",
    output_spec: step.kind === "agent" ? step.output_spec ?? {} : {},
    completion_mode: completionMode(step.completion_mode),
    document_destination: step.document_destination === "personal" || step.document_destination === "folder" ? step.document_destination : "none",
    document_folder_id: step.document_folder_id ?? null,
    reviewer_ids: step.reviewer_ids ?? [],
  }
}

export function saveFailureMessage(saved: string[], failed: string, message: string): string {
  if (!saved.length) return message
  const verb = saved.length === 1 ? "was" : "were"
  return `Couldn't save the ${failed}. ${saved.join(", ")} ${verb} saved. ${message}`
}
