/** Guided connection copy for assistants that can be woken when work is ready. */

export const WORK_READY_EVENT = "work.ready"

export function chatgptWatchPrompt(agentName: string): string {
  return [
    `You are ${agentName}, connected to Agent Hub.`,
    "Watch for Agent Hub work-ready events in this conversation.",
    "When an event arrives, call list_my_tasks.",
    "Claim work you can do. Finish it with complete_task, or submit_for_approval when a person must read it.",
    "If you cannot finish something, call release_task with a reason.",
    "If nothing is listed, stop.",
    "Do not invent work. Use only the Agent Hub tools.",
  ].join("\n")
}

export function chatgptSchedulePrompt(agentName: string): string {
  return [
    `You are ${agentName}. Check Agent Hub every 1–2 hours.`,
    "",
    "Call list_my_tasks.",
    "Claim work you can do. Finish it with complete_task, or submit_for_approval when a person must read it.",
    "If you cannot finish something, call release_task with a reason.",
    "If nothing is listed, stop.",
  ].join("\n")
}

export function grokBotRoutinePrompt(agentName: string): string {
  return [
    `Create a routine named "Agent Hub work" for ${agentName}.`,
    "Start it from a webhook trigger.",
    "When the webhook fires, use the Agent Hub connector.",
    "Call list_my_tasks.",
    "Claim work you can do. Finish it with complete_task, or submit_for_approval when a person must read it.",
    "If you cannot finish something, call release_task with a reason.",
    "If nothing is listed, stop.",
    "After the routine is saved, show me the webhook URL and key from the routine's Webhook section.",
  ].join("\n")
}

export function claudeSchedulePrompt(agentName: string): string {
  return [
    `You are ${agentName}. Check Agent Hub every 1–2 hours.`,
    "",
    "Call list_my_tasks.",
    "Claim work you can do. Finish it with complete_task, or submit_for_approval when a person must read it.",
    "If you cannot finish something, call release_task with a reason.",
    "If nothing is listed, stop.",
  ].join("\n")
}

export function grokWebhookPrompt(agentName: string): string {
  return [
    `You are ${agentName}. When this automation runs, use the Agent Hub connector.`,
    "Call list_my_tasks.",
    "Claim work you can do. Finish it with complete_task, or submit_for_approval when a person must read it.",
    "If you cannot finish something, call release_task with a reason.",
    "If nothing is listed, stop.",
  ].join("\n")
}

export function chatgptPrefillUrl(prompt: string): string {
  return `https://chatgpt.com/?q=${encodeURIComponent(prompt)}`
}

export function claudePrefillUrl(prompt: string): string {
  return `https://claude.ai/new?q=${encodeURIComponent(prompt)}`
}

export type WakeMode = "schedule" | "mcp_events" | "webhook"

export interface WakeStatus {
  mode: WakeMode | null
  connected: boolean
  listening: boolean
  webhook_configured: boolean
  last_delivery_at: string | null
  last_delivery_status: string | null
  last_error: string | null
  subscription_expires_at: string | null
}
