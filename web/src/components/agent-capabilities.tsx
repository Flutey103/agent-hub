import { useState } from "react"
import type { CapabilityReport } from "../../../shared/capability-report"
import { SELF_TASKS, type SelfTaskId } from "../../../shared/capability-report"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { checkInSummary } from "@/lib/check-in"
import type { Agent } from "@/lib/types"
import { cn } from "@/lib/utils"

export interface CapabilitySnapshot {
  id: string
  agent_id: string
  payload: CapabilityReport
  created_at: string
}

export interface PendingSelfTask {
  id: string
  assignee_agent_id: string
  system_kind: SelfTaskId
  status: string
  title: string
}

const STATUS_LABEL: Record<string, string> = {
  connected: "Connected",
  needs_auth: "Needs sign-in",
  error: "Error",
  disabled: "Off",
}

export function AgentCapabilities({
  agent,
  snapshots,
  pending,
  busy,
  onIssue,
}: {
  agent: Agent
  snapshots: CapabilitySnapshot[]
  pending: PendingSelfTask[]
  busy: string | null
  onIssue: (template: SelfTaskId) => void
}) {
  const mine = snapshots.filter((item) => item.agent_id === agent.id).slice().sort((left, right) => right.created_at.localeCompare(left.created_at))
  const latest = mine[0]
  const previous = mine[1]
  const [query, setQuery] = useState("")
  const [toolsOpen, setToolsOpen] = useState(false)
  const report = latest?.payload
  const skills = (report?.skills ?? []).filter((skill) => `${skill.name} ${skill.description}`.toLowerCase().includes(query.trim().toLowerCase()))
  const addedConnections = names(report?.connections).filter((name) => !names(previous?.payload.connections).includes(name))
  const removedConnections = names(previous?.payload.connections).filter((name) => !names(report?.connections).includes(name))
  const addedSkills = names(report?.skills).filter((name) => !names(previous?.payload.skills).includes(name))
  const removedSkills = names(previous?.payload.skills).filter((name) => !names(report?.skills).includes(name))
  const syncPending = pending.find((task) => task.assignee_agent_id === agent.id && task.system_kind === "system_capability_sync")
  const healthPending = pending.find((task) => task.assignee_agent_id === agent.id && task.system_kind === "system_health_check")
  const pickup = checkInSummary(agent)

  return (
    <section className="space-y-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-medium">Capabilities</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {latest ? `Last synced ${timeSince(latest.created_at)}.` : "This assistant has not reported its apps or skills yet."}
          </p>
        </div>
        {latest ? <span className="text-xs text-muted-foreground">{report?.connections.length ?? 0} apps, {report?.skills.length ?? 0} skills</span> : null}
      </div>
      {!latest ? (
        <p className="text-sm text-muted-foreground">Sync capabilities asks {agent.name} for a JSON list of connected apps and skills on its next check-in. You can do that again whenever the list changes.</p>
      ) : (
        <>
          {(addedConnections.length || removedConnections.length || addedSkills.length || removedSkills.length) ? (
            <p className="text-xs text-muted-foreground">
              Since the previous sync: {addedConnections.length + addedSkills.length} added, {removedConnections.length + removedSkills.length} removed.
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {(report?.connections ?? []).map((connection) => (
              <span key={connection.name} className={cn("inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm", connection.status === "needs_auth" && "border-amber-400 bg-amber-50 dark:bg-amber-950/40")}>
                {connection.name}
                <span className={cn("rounded-full px-2 py-0.5 text-xs", connection.status === "needs_auth" ? "bg-amber-200 text-amber-950" : "bg-muted")}>{STATUS_LABEL[connection.status]}</span>
              </span>
            ))}
          </div>
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search skills" />
          <ul className="max-h-48 space-y-2 overflow-auto">
            {skills.map((skill) => (
              <li key={skill.name} className="text-sm">
                <span className="font-medium">{skill.name}</span>
                <span className="text-muted-foreground"> · {skill.source}</span>
                <p className="text-xs text-muted-foreground">{skill.description}</p>
              </li>
            ))}
            {skills.length === 0 ? <li className="text-sm text-muted-foreground">No skills match.</li> : null}
          </ul>
          {(report?.tools ?? []).length ? (
            <div>
              <button type="button" className="min-h-11 text-sm underline-offset-4 hover:underline" onClick={() => setToolsOpen((value) => !value)}>
                {toolsOpen ? "Hide tools" : `Tools (${report?.tools?.length ?? 0})`}
              </button>
              {toolsOpen ? (
                <div className="mt-2 space-y-2">
                  {groupTools(report?.tools ?? []).map((group) => (
                    <div key={group.namespace}>
                      <p className="text-xs font-medium text-muted-foreground">{group.namespace}</p>
                      <p className="text-sm">{group.names.join(", ")}</p>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      )}
      <div>
        <h3 className="text-sm font-medium">Self-tasks</h3>
        <p className="mt-1 text-xs text-muted-foreground">These wait for {agent.name}'s next check-in{pickup.next ? `, expected ${pickup.next}` : ""}.</p>
      </div>
      <div className="grid gap-2">
        {SELF_TASKS.map((template) => {
          const waiting = template.id === "system_capability_sync" ? syncPending : healthPending
          return (
            <div key={template.id} className="flex flex-col gap-2 rounded-md border p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="text-sm font-medium">{template.title}</p>
                <p className="text-xs text-muted-foreground">{waiting ? `Waiting for ${agent.name} to check in` : template.summary}</p>
              </div>
              <Button className="w-full sm:w-auto" variant="outline" disabled={Boolean(waiting) || busy === template.id} onClick={() => onIssue(template.id)}>
                {waiting ? "Waiting" : template.id === "system_capability_sync" && latest ? "Sync again" : "Send"}
              </Button>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function names(items: { name: string }[] | undefined): string[] {
  return (items ?? []).map((item) => item.name)
}

function groupTools(tools: { name: string; namespace: string }[]) {
  const groups = new Map<string, string[]>()
  for (const tool of tools) {
    const list = groups.get(tool.namespace) ?? []
    list.push(tool.name)
    groups.set(tool.namespace, list)
  }
  return [...groups.entries()].map(([namespace, toolNames]) => ({ namespace, names: toolNames }))
}

function timeSince(iso: string): string {
  const hours = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 3600000))
  if (hours < 1) return "just now"
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}
