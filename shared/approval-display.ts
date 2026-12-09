/** How an agent-use approval is shown to the owner and to the person who asked. */

export type ApprovalPerson = {
  id: string
  name: string
  email: string | null
  avatar_url: string | null
}

export type ApprovalView = {
  id: string
  kind: "task" | "loop_step"
  status: "pending" | "approved" | "declined" | "revoked"
  title: string
  instructions: string
  mine: boolean
  requested_at: string
  decided_at: string | null
  decline_reason: string | null
  reapproval: boolean
  workspace_name: string | null
  show_workspace: boolean
  requester: ApprovalPerson
  owner: ApprovalPerson
  decider: ApprovalPerson | null
  agent: { id: string; name: string; avatar_url: string | null; icon_key: string | null; avatar_source?: string | null }
  agent_name: string
  task: { id: string; title: string; brief: string } | null
  loop: { id: string; name: string; step_number: number | null; step_title: string | null; instructions: string } | null
  requester_user_id: string | null
  owner_user_id: string
}

export function approvalAskLine(approval: Pick<ApprovalView, "mine" | "kind" | "requester" | "owner" | "agent" | "loop">): string {
  const agent = approval.agent.name
  const where = approval.kind === "loop_step" && approval.loop ? loopStepWhere(approval.loop) : ""
  if (approval.mine) return `${approval.requester.name} is requesting to use your agent ${agent}${where}`
  return `Waiting for ${approval.owner.name} to approve use of their agent ${agent}${where}`
}

function loopStepWhere(loop: NonNullable<ApprovalView["loop"]>): string {
  const step = [loop.step_number, loop.step_title].filter((part) => part !== null && part !== undefined && String(part) !== "").join(" ")
  return step ? ` in loop step ${step} of ${loop.name}` : ` in ${loop.name}`
}

export function textSnippet(value: string | null | undefined, max = 160): string {
  const clean = (value ?? "").replace(/\s+/g, " ").trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, max - 1).trimEnd()}…`
}

export function formatAskedAt(iso: string, now = new Date(), timeZone?: string): { absolute: string; relative: string } {
  const date = new Date(iso)
  const parts = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).formatToParts(date)
  const read = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? ""
  const absolute = `${read("day")} ${read("month")} ${read("year")}, ${read("hour").padStart(2, "0")}:${read("minute").padStart(2, "0")}`
  return { absolute, relative: relativeAsked(date, now) }
}

function relativeAsked(from: Date, now: Date): string {
  const seconds = Math.round((now.getTime() - from.getTime()) / 1000)
  const ahead = seconds < 0
  const abs = Math.abs(seconds)
  if (abs < 45) return "just now"
  let body: string
  if (abs < 3600) body = `${Math.max(1, Math.round(abs / 60))} min`
  else if (abs < 86400) {
    const hours = Math.round(abs / 3600)
    body = `${hours} hour${hours === 1 ? "" : "s"}`
  } else {
    const days = Math.round(abs / 86400)
    body = `${days} day${days === 1 ? "" : "s"}`
  }
  return ahead ? `in ${body}` : `${body} ago`
}
