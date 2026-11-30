import { useState } from "react"
import { CONNECTOR_CARDS, groupConnectors, type ConnectorId } from "../../../shared/connectors"
import { AgentAvatar } from "@/components/agent-avatar"
import { Button } from "@/components/ui/button"
import { timeAgo, type Agent } from "@/lib/types"
import { useCapabilitySnapshots } from "@/lib/queries"

export function ConnectorCards({ agents, onOpen }: { agents: Agent[]; onOpen: (agent: Agent) => void }) {
  const snapshots = useCapabilitySnapshots()
  const annotated = agents.map((agent) => {
    const latest = (snapshots.data ?? []).find((item) => item.agent_id === agent.id)
    return { ...agent, platform: latest?.payload.agent.platform ?? null }
  })
  const groups = groupConnectors(annotated)
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        {CONNECTOR_CARDS.map((card) => (
          <ClientCard key={card.id} id={card.id} name={card.name} steps={card.steps} agents={groups[card.id]} onOpen={onOpen} />
        ))}
      </div>
      {groups.other.length > 0 ? (
        <section className="space-y-2">
          <h3 className="font-medium">Other connected agents</h3>
          <p className="text-xs text-muted-foreground">Custom or unknown clients. Claude, ChatGPT, Grok, and Grok Bot stay on the cards above.</p>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {groups.other.map((agent) => (
              <CompactAgent key={agent.id} agent={agent} onOpen={onOpen} />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  )
}

function ClientCard({
  id,
  name,
  steps,
  agents,
  onOpen,
}: {
  id: ConnectorId
  name: string
  steps: string[]
  agents: Agent[]
  onOpen: (agent: Agent) => void
}) {
  const linked = agents.length > 0
  return (
    <article className="flex flex-col rounded-lg border p-3">
      <div className="flex items-center gap-2">
        <ConnectorMark id={id} />
        <h3 className="font-medium">{name}</h3>
        {agents.length > 1 ? <span className="ml-auto shrink-0 text-xs text-muted-foreground">{agents.length}</span> : null}
      </div>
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
  return (
    <div className={plain ? "" : "rounded-md border p-3"}>
      <div className="flex items-center gap-2">
        <AgentAvatar name={agent.name} avatarUrl={agent.avatar_url} seed={agent.id} size="md" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{agent.name}</p>
          <p className="text-xs text-muted-foreground">
            {agent.is_active ? "Connected" : "Deactivated"}
            {" · "}
            {agent.last_seen_at ? `Seen ${timeAgo(agent.last_seen_at)}` : "Not seen yet"}
          </p>
        </div>
      </div>
      <Button type="button" variant="outline" className="mt-2 w-full" onClick={() => onOpen(agent)}>
        Agent profile
      </Button>
    </div>
  )
}

function ConnectorMark({ id }: { id: ConnectorId }) {
  const [fallback, setFallback] = useState(false)
  if (id === "grok-bot" && fallback) return <img src="/icons/grok.svg" alt="" className="size-8 shrink-0 rounded-md" />
  const src = id === "grok-bot" ? "/icons/grok-bot.svg" : id === "grok" ? "/icons/grok.svg" : null
  if (src) return <img src={src} alt="" className="size-8 shrink-0 rounded-md" onError={() => setFallback(true)} />
  const letter = id === "claude" ? "C" : "AI"
  const tone = id === "claude" ? "bg-[#d97757] text-white" : "bg-[#10a37f] text-white"
  return <span className={`inline-flex size-8 shrink-0 items-center justify-center rounded-md text-xs font-semibold ${tone}`}>{letter}</span>
}
