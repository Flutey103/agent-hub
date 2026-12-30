import { useState } from "react"
import { Link } from "react-router-dom"
import { CONNECTOR_CARDS, groupConnectors } from "../../../shared/connectors"
import { hasCheckedIn, ownsConnectedAgent } from "../../../shared/check-in-guide"
import { AgentAvatar } from "@/components/agent-avatar"
import { CheckInSetupModal } from "@/components/check-in-setup-modal"
import { Button } from "@/components/ui/button"
import { LAST_ACTIVITY_HINT, LAST_CHECK_IN_HINT, lastActivityLabel, lastCheckInLabel } from "@/lib/check-in"
import { Tooltip } from "@/components/ui/menu"
import type { Agent } from "@/lib/types"
import { useCapabilitySnapshots } from "@/lib/queries"
import { usePaths, useWorkspace } from "@/lib/workspace"

export function ConnectorCards({ agents, onOpen }: { agents: Agent[]; onOpen: (agent: Agent) => void }) {
  const snapshots = useCapabilitySnapshots()
  const paths = usePaths()
  const annotated = agents.map((agent) => {
    const latest = (snapshots.data ?? []).find((item) => item.agent_id === agent.id)
    return { ...agent, platform: latest?.payload.agent.platform ?? null }
  })
  const groups = groupConnectors(annotated)
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        {CONNECTOR_CARDS.map((card) => (
          <ClientCard key={card.id} id={card.id} name={card.name} action={card.action} steps={card.steps} agents={groups[card.id]} onOpen={onOpen} connectTo={paths.connectAgent(card.id)} />
        ))}
      </div>
      <section className="space-y-2 rounded-lg border p-3">
        <h3 className="font-medium">Other agents</h3>
        <p className="text-sm text-muted-foreground">Any other client can still be added the usual way: paste the MCP URL, approve the assistant, then set a check-in in that app.</p>
        {groups.other.length > 0 ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {groups.other.map((agent) => (
              <CompactAgent key={agent.id} agent={agent} onOpen={onOpen} />
            ))}
          </div>
        ) : null}
      </section>
    </div>
  )
}

function ClientCard({
  name,
  action,
  steps,
  agents,
  onOpen,
  connectTo,
}: {
  id: string
  name: string
  action: string
  steps: string[]
  agents: Agent[]
  onOpen: (agent: Agent) => void
  connectTo: string
}) {
  const linked = agents.length > 0
  return (
    <article className="flex flex-col rounded-lg border p-3">
      <div className="flex min-h-8 items-center gap-2">
        <h3 className="font-medium">{name}</h3>
        {agents.length > 1 ? <span className="ml-auto shrink-0 text-xs text-muted-foreground">{agents.length}</span> : null}
      </div>
      <Button asChild className="mt-3 w-full">
        <Link to={connectTo}>{action}</Link>
      </Button>
      {linked ? (
        <ul className="mt-3 space-y-3">
          {agents.map((agent) => (
            <li key={agent.id} className="border-t pt-3">
              <CompactAgent agent={agent} onOpen={onOpen} plain />
            </li>
          ))}
        </ul>
      ) : (
        <ol className="mt-3 list-decimal space-y-1 pl-4 text-sm text-muted-foreground">
          {steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      )}
    </article>
  )
}

function CompactAgent({ agent, onOpen, plain = false }: { agent: Agent; onOpen: (agent: Agent) => void; plain?: boolean }) {
  const { userId } = useWorkspace()
  const [open, setOpen] = useState(false)
  const offer = ownsConnectedAgent(agent, userId)
  const checked = hasCheckedIn(agent)
  return (
    <div className={plain ? "" : "rounded-md border p-3"}>
      <div className="flex items-center gap-2">
        <AgentAvatar agent={agent} seed={agent.id} size="md" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{agent.name}</p>
          <p className="text-xs text-muted-foreground">{agent.is_active ? "Connected" : "Deactivated"}</p>
          <p className="text-xs text-muted-foreground">
            <Tooltip label={LAST_CHECK_IN_HINT}>
              <span tabIndex={0} title={LAST_CHECK_IN_HINT} className="underline decoration-dotted underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{lastCheckInLabel(agent.last_check_in_at)}</span>
            </Tooltip>
          </p>
          <p className="text-xs text-muted-foreground">
            <Tooltip label={LAST_ACTIVITY_HINT}>
              <span tabIndex={0} title={LAST_ACTIVITY_HINT} className="underline decoration-dotted underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{lastActivityLabel(agent.last_seen_at)}</span>
            </Tooltip>
          </p>
        </div>
      </div>
      <Button type="button" variant="outline" className="mt-2 w-full" onClick={() => onOpen(agent)}>
        Agent profile
      </Button>
      {offer ? (
        <Button type="button" variant="outline" className="mt-2 w-full" onClick={() => setOpen(true)}>
          {checked ? "Checked in" : "Check-in prompt"}
        </Button>
      ) : null}
      {offer ? <CheckInSetupModal agent={agent} open={open} onOpenChange={setOpen} /> : null}
    </div>
  )
}
