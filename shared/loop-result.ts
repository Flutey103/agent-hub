export type CompletionMode = "approval" | "read"

/** A read-mode loop note is not work for a person. Existing rows may still be awaiting_human. */
export function isReadOnlyLoopNote(task: { system_kind?: string | null; review_mode?: string | null }): boolean {
  return task.system_kind === "loop_delivery" && task.review_mode === "read"
}

/** Only an explicit "Needs approval" pauses. Everything else is just read. */
export function completionMode(value: unknown): CompletionMode {
  return value === "approval" ? "approval" : "read"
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
