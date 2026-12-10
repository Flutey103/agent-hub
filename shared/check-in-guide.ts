/** Setup copy for the first check-in. The checklist completes from last_check_in_at, which list_my_tasks sets. */

export const CHECK_IN_EVERY = "every 1–2 hours"

export const CHECK_IN_GUIDES = [
  {
    id: "claude",
    label: "Claude",
    steps: [
      "On claude.ai, open a chat that can use this connector.",
      `Create a scheduled task for ${CHECK_IN_EVERY}.`,
      "Paste the prompt as the task, then run it once now.",
    ],
  },
  {
    id: "chatgpt",
    label: "ChatGPT",
    steps: [
      `In ChatGPT, create a scheduled task for ${CHECK_IN_EVERY}.`,
      "Paste the prompt as the task.",
      "Run it once now so this hub records the first check-in.",
    ],
  },
  {
    id: "cursor",
    label: "Cursor",
    steps: [
      "In Cursor, add an Automation that can call this hub.",
      `Set it to run ${CHECK_IN_EVERY}.`,
      "Use the prompt as the instruction, and run it once now.",
    ],
  },
  {
    id: "grok-bot",
    label: "Grok Bot",
    steps: [
      `In Grok Bot, add a routine for ${CHECK_IN_EVERY} if the app offers one.`,
      "Paste the prompt as the routine instruction.",
      "Send the prompt once in the chat so the first check-in is recorded.",
    ],
  },
  {
    id: "other",
    label: "Other",
    steps: [
      `Use that app's own schedule, ${CHECK_IN_EVERY}.`,
      "The assistant must be able to call this hub.",
      "Paste the prompt, and run it once now.",
    ],
  },
] as const

export type CheckInGuideId = (typeof CHECK_IN_GUIDES)[number]["id"]

export function checkInGuide(id: CheckInGuideId) {
  const found = CHECK_IN_GUIDES.find((guide) => guide.id === id)
  if (!found) throw new Error(`Unknown check-in guide ${id}`)
  return found
}

/** Map a connector card onto a guide. Grok on the web stays on Other; Grok Bot has its own steps. */
export function guideForConnector(connectorId: string | null | undefined): CheckInGuideId {
  if (connectorId === "claude" || connectorId === "chatgpt" || connectorId === "grok-bot") return connectorId
  return "other"
}

export function checkInSamplePrompt(agentName: string): string {
  return [
    `You are ${agentName}. Check Agent Hub ${CHECK_IN_EVERY}.`,
    "",
    "Call list_my_tasks.",
    "Claim work you can do. Finish it with complete_task, or submit_for_approval when a person must read it.",
    "If you cannot finish something, call release_task with a reason.",
    "If nothing is listed, stop.",
  ].join("\n")
}

export function ownsConnectedAgent(
  agent: { owner_user_id?: string | null; created_by?: string | null; is_active?: boolean; oauth_client_id?: string | null; has_api_key?: boolean; last_seen_at?: string | null; last_check_in_at?: string | null },
  userId: string | null | undefined,
): boolean {
  if (!userId) return false
  const owner = agent.owner_user_id ?? agent.created_by
  if (!owner || owner !== userId) return false
  if (agent.is_active === false) return false
  return Boolean(agent.oauth_client_id || agent.has_api_key || agent.last_seen_at || agent.last_check_in_at)
}

export function hasCheckedIn(agent: { last_check_in_at?: string | null }): boolean {
  return Boolean(agent.last_check_in_at)
}

/** The setup checklist step is done when any assistant has called in once. */
export function firstCheckInDone(agents: { last_check_in_at?: string | null }[]): boolean {
  return agents.some((agent) => hasCheckedIn(agent))
}
