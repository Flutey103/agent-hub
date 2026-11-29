import { useState } from "react"
import { groupConnectors, type ConnectorId } from "../../../shared/connectors"
import { serviceWindow, type ServiceEvent } from "../../../shared/service-flag"
import { checkInSummary } from "@/lib/check-in"
import { useServiceEvents } from "@/lib/queries"
import { AgentAvatar } from "@/components/agent-avatar"
import { Button } from "@/components/ui/button"
import { timeAgo, type Agent } from "@/lib/types"

const CARDS: { id: ConnectorId; name: string; steps: string[] }[] = [
  {
    id: "claude",
    name: "Claude",
    steps: ["Open Settings, then Connectors.", "Add a custom connector.", "Paste the MCP URL.", "Sign in when asked and approve the assistant."],
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    steps: ["Open Settings, then Apps or Connectors.", "Create a new app.", "Paste the same MCP URL.", "Approve it on the consent screen."],
  },
  {
    id: "grok",
    name: "Grok",
    steps: ["On grok.com, add the MCP URL as a custom connector.", "Or call the REST tools with an API key as Authorization: Bearer ah_….", "Approve the connector if the browser asks."],
  },
]

export function ConnectorCards({ agents }: { agents: Agent[] }) {
  const groups = groupConnectors(agents)
  const events = useServiceEvents()
  return (
    <div className="space-y-3">
      <div className="grid gap-3 lg:grid-cols-3">
        {CARDS.map((card) => (
          <ConnectorCard key={card.id} name={card.name} steps={card.steps} agents={groups[card.id]} events={events.data ?? []} />
        ))}
      </div>
      {groups.other.length > 0 ? (
        <section className="rounded-lg border p-3">
          <h3 className="font-medium">Other connected agents</h3>
          <p className="mt-1 text-xs text-muted-foreground">These are in this workspace and are not Claude, ChatGPT, or Grok.</p>
          <AgentList agents={groups.other} events={events.data ?? []} />
        </section>
      ) : null}
    </div>
  )
}

function ConnectorCard({ name, steps, agents, events }: { name: string; steps: string[]; agents: Agent[]; events: ServiceEvent[] }) {
  const [open, setOpen] = useState(false)
  const linked = agents.length > 0
  return (
    <article className="rounded-lg border p-3">
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-medium">{name}</h3>
        {agents.length > 1 ? <span className="shrink-0 text-xs text-muted-foreground">{agents.length} assistants</span> : null}
      </div>
      {linked ? <AgentList agents={agents} events={events} /> : null}
      {linked ? (
        <Button type="button" variant="ghost" className="mt-2 min-h-11 w-full justify-start px-2" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          {open ? "Hide setup steps" : "Reconnect / setup steps"}
        </Button>
      ) : null}
      {!linked || open ? (
        <ol className="mt-2 list-decimal space-y-1 pl-4 text-sm text-muted-foreground">
          {steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      ) : null}
    </article>
  )
}

function AgentList({ agents, events = [] }: { agents: Agent[]; events?: ServiceEvent[] }) {
  return (
    <ul className="mt-2 space-y-2">
      {agents.map((agent) => (
        <li key={agent.id} className="flex items-center gap-2">
          <AgentAvatar name={agent.name} avatarUrl={agent.avatar_url} seed={agent.id} size="md" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="truncate text-sm font-medium">{agent.name}</span>
              {agent.is_active ? (
                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">Connected</span>
              ) : (
                <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">Deactivated</span>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {agent.last_seen_at ? `Seen ${timeAgo(agent.last_seen_at)}` : "Not seen yet"}
              {checkInSummary(agent).overdue ? " · Overdue" : ""}
              {serviceWindow(events, agent.id).flagged ? " · Missing loop runs" : ""}
            </p>
          </div>
        </li>
      ))}
    </ul>
  )
}
