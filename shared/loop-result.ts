export type CompletionMode = "approval" | "read" | "progress"

export const COMPLETION_OPTIONS: { value: CompletionMode; label: string; description: string }[] = [
  { value: "approval", label: "Needs reviewing", description: "The loop waits until you review it, or you send it back." },
  { value: "read", label: "Just read", description: "Shown in your inbox to read. The loop does not wait. You can create a task from it." },
  { value: "progress", label: "Just complete and progress", description: "The output is saved. The loop moves on. Nobody is asked to do anything." },
]

/** A read-mode loop note is not work for a person. Existing rows may still be awaiting_human. */
export function isReadOnlyLoopNote(task: { system_kind?: string | null; review_mode?: string | null }): boolean {
  return task.system_kind === "loop_delivery" && task.review_mode === "read"
}

/** Needs reviewing pauses. Just read leaves an inbox message. Just complete and progress leaves nothing. */
export function completionMode(value: unknown): CompletionMode {
  if (value === "approval" || value === "progress" || value === "read") return value
  return "read"
}

export function completionLabel(value: unknown): string {
  const mode = completionMode(value)
  return COMPLETION_OPTIONS.find((option) => option.value === mode)?.label ?? "Just read"
}

export function completionDescription(value: unknown): string {
  const mode = completionMode(value)
  return COMPLETION_OPTIONS.find((option) => option.value === mode)?.description ?? ""
}

/** A finished progress step is saved and then the loop moves on, with no message for a person. */
export function isSilentProgress(value: unknown): boolean {
  return completionMode(value) === "progress"
}

/** Title and brief for a task created from a finished loop step. */
export function taskFromLoopOutput(input: { loopName: string; stepTitle?: string | null; output: string; runHref: string }): { title: string; brief: string } {
  const loopName = input.loopName.trim() || "Loop"
  const step = input.stepTitle?.trim()
  const title = (step ? `${loopName}: ${step}` : loopName).slice(0, 200)
  const body = input.output.trim() || "The step did not leave a written summary."
  const link = input.runHref.trim() || "the loop run"
  const brief = `${body}\n\nFrom the loop run: ${link}`.slice(0, 8000)
  return { title, brief }
}
