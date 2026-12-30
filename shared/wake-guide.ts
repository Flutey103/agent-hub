/** Guided connection copy for assistants that can be woken when work is ready. */

export const WORK_READY_EVENT = "work.ready"
export const WAKE_CADENCE = "every hour"

/** Shared work instructions, based on the existing check-in prompt. */
export function hubWorkInstructions(): string {
  return [
    "Call list_accessible_workspaces.",
    "For every approved workspace, call list_my_tasks and pass that workspace slug. If only one workspace is approved, you may omit the slug.",
    "Every claimed task must end in complete_task, submit_for_approval, or release_task with a reason before this run ends. Never leave a task claimed. Do not hand the work off to another environment mid-task.",
    "If nothing is listed, do nothing and stop.",
    "Do the work with your own tools, including web search and any other tools you normally use. Agent Hub tools are for listing, claiming, saving, and finishing the work.",
    "Read the step instructions, previous output, files, comments, rework notes, and required knowledge. claim_task returns those. Open an available document with read_knowledge when you need it.",
    "Respect expected_output and output_spec.",
    "For a loop step (kind loop_step): claim_task, do the work, and put_loop_file for each file you produce. A checklist step uses put_loop_checklist. Add images with that call, or with put_checklist_item_image, so the person can pick from the picture too. Remove one with remove_checklist_item_image. An image selects step uses put_loop_image_selects, then append_image_chunk with a sha256 checksum on every piece, then finish_image_upload. Never upload those images to a storage URL. If the next step is a human approval, submit_for_approval with a summary. Otherwise complete_task with a summary. If you cannot do it, release_task. For image selects, only call release_task after a small test piece has failed. Picked items in previous_output may include images (a signed url and alt text). Use those images.",
    "For a queue task assigned to you: claim_task, do the work, then complete_task with the note the person will read. release_task if you need to leave it for the next run.",
    "A task with kind system_capability_sync asks you to call report_capabilities. A task with kind system_health_check asks for a short complete_task summary. A task with kind design_system_share asks you to call upsert_design_system. A task with kind design_system_build uses the put_design_* tools, then submit_design_build.",
    "Then stop.",
  ].join("\n")
}

export function chatgptWatchPrompt(agentName: string): string {
  return [
    `You are ${agentName}, connected to Agent Hub.`,
    "Subscribe to the Agent Hub work.ready event in this conversation.",
    "When a work-ready event arrives, pick up the work.",
    "",
    hubWorkInstructions(),
  ].join("\n")
}

export function chatgptSchedulePrompt(agentName: string): string {
  return [
    `Create a scheduled task that runs ${WAKE_CADENCE}.`,
    `You are ${agentName}. Check Agent Hub ${WAKE_CADENCE}.`,
    "",
    hubWorkInstructions(),
  ].join("\n")
}

export function grokBotRoutinePrompt(agentName: string): string {
  return [
    `Create a routine named "Agent Hub work" for ${agentName}.`,
    "Start it when a webhook arrives.",
    "When the webhook fires, use the Agent Hub connector.",
    "",
    hubWorkInstructions(),
    "",
    "After the routine is saved, show me the webhook URL and key from the routine's Webhook section.",
  ].join("\n")
}

export function claudeSchedulePrompt(agentName: string): string {
  return [
    `Create a scheduled task named "Agent Hub check-in" that runs ${WAKE_CADENCE}.`,
    "Use the Agent Hub connector.",
    `You are ${agentName}. Check Agent Hub ${WAKE_CADENCE}.`,
    "",
    hubWorkInstructions(),
    "",
    "After the task is scheduled, run it once now.",
  ].join("\n")
}

export function grokWebhookPrompt(agentName: string): string {
  return [
    `You are ${agentName}. When this automation runs, use the Agent Hub connector.`,
    "",
    hubWorkInstructions(),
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
