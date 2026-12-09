import { iconAssetUrl, shownAvatarUrl } from "../../../shared/agent-icons"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { cn } from "@/lib/utils"
import type { Agent } from "@/lib/types"

const SIZES = {
  sm: "size-5 text-[9px]",
  md: "size-7 text-xs",
  lg: "size-10 text-sm",
}

export function personName(email: string | null, fallback = "Me"): string {
  const local = email?.split("@")[0]?.replace(/[._-]+/g, " ").trim()
  if (!local) return fallback
  return local.replace(/\b\w/g, (letter) => letter.toUpperCase())
}

export function AgentAvatar({
  name,
  avatarUrl,
  avatarSource,
  iconKey,
  provider,
  clientUri,
  oauthClientId,
  connectionKey,
  websiteUrl,
  size = "sm",
  className,
  agent,
}: {
  name?: string
  avatarUrl?: string | null
  avatarSource?: string | null
  iconKey?: string | null
  provider?: string | null
  clientUri?: string | null
  oauthClientId?: string | null
  connectionKey?: string | null
  websiteUrl?: string | null
  seed?: string
  size?: keyof typeof SIZES
  className?: string
  agent?: Pick<Agent, "name" | "avatar_url"> & Partial<Agent>
}) {
  const label = agent?.name ?? name ?? ""
  const src = shownAvatarUrl({
    name: label,
    avatar_url: agent?.avatar_url ?? avatarUrl,
    avatar_source: agent?.avatar_source ?? avatarSource,
    icon_key: agent?.icon_key ?? iconKey,
    provider: agent?.provider ?? provider,
    clientUri: agent?.client_uri ?? clientUri,
    clientId: agent?.oauth_client_id ?? oauthClientId,
    connectionKey: agent?.connection_key ?? connectionKey,
    websiteUrl: agent?.website_url ?? websiteUrl,
  })
  return (
    <Avatar className={cn(SIZES[size], "bg-muted", className)}>
      <AvatarImage src={src} alt="" className={src.includes("/agent-icons/") ? "object-contain" : undefined} />
      <AvatarFallback className="bg-muted" delayMs={600}>
        <img src={iconAssetUrl("/agent-icons/generic.svg")} alt="" className="size-full object-contain" />
      </AvatarFallback>
    </Avatar>
  )
}

export function AgentIdentity({
  agent,
  size = "sm",
  className,
}: {
  agent: Pick<Agent, "id" | "name" | "avatar_url">
  size?: keyof typeof SIZES
  className?: string
}) {
  return (
    <span className={cn("inline-flex min-w-0 max-w-full items-center gap-1.5", className)}>
      <AgentAvatar agent={agent} seed={agent.id} size={size} />
      <span className="truncate">{agent.name}</span>
    </span>
  )
}

export function findAgent(agents: Agent[] | undefined, id: string | null | undefined): Agent | undefined {
  if (!id) return undefined
  return agents?.find((agent) => agent.id === id)
}

export function taskActor(task: { claimed_by: string | null; assignee_agent_id: string | null }, agents: Agent[] | undefined): Agent | undefined {
  return findAgent(agents, task.claimed_by) ?? findAgent(agents, task.assignee_agent_id)
}

export function approvalAgent(
  task: { claimed_by: string | null; assignee_agent_id: string | null; parent_task_id: string | null },
  tasks: { id: string; claimed_by: string | null; assignee_agent_id: string | null }[],
  agents: Agent[] | undefined,
): Agent | undefined {
  const direct = taskActor(task, agents)
  if (direct) return direct
  const parent = task.parent_task_id ? tasks.find((item) => item.id === task.parent_task_id) : undefined
  return parent ? taskActor(parent, agents) : undefined
}
