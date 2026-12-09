export type CompletionMode = "approval" | "read"

/** Missing and unknown values stay on the current approval behaviour. */
export function completionMode(value: unknown): CompletionMode {
  return value === "read" ? "read" : "approval"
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
