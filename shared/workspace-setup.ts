export type WorkspaceHealState = "idle" | "running" | "invite" | "failed"

export interface WorkspaceSetupPhase {
  phase: "loading" | "setting-up" | "ready" | "blocked"
  title: string
  body: string
}

const FAILURE_TITLE = "Couldn't set up your workspace"
const FAILURE_BODY = "We couldn't set up your workspace. Refresh the page to try again."
const INVITE_TITLE = "Invite only"
const INVITE_BODY = "You have an invite waiting. Open the link in that email to join the workspace."

/** What to show before a signed-in person has an active workspace. */
export function workspaceSetupPhase(input: {
  loadError: string | null
  loaded: boolean
  workspaceCount: number
  heal: WorkspaceHealState
}): WorkspaceSetupPhase {
  if (input.loadError && input.heal !== "invite") {
    return { phase: "blocked", title: FAILURE_TITLE, body: input.loadError }
  }
  if (!input.loaded) return { phase: "loading", title: "", body: "Loading workspace…" }
  if (input.workspaceCount > 0) return { phase: "ready", title: "", body: "" }
  if (input.heal === "invite") return { phase: "blocked", title: INVITE_TITLE, body: INVITE_BODY }
  if (input.heal === "failed") return { phase: "blocked", title: FAILURE_TITLE, body: FAILURE_BODY }
  return { phase: "setting-up", title: "", body: "Setting up your workspace…" }
}
