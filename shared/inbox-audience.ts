/** Who an inbox row is for, before a step has named reviewers. */

export interface InboxAudience {
  userId: string
  role: string
  /** Assistant id to the user who owns it. */
  owners: ReadonlyMap<string, string | null>
  /** Loop id to the owners of the assistants on its steps. */
  loopOwners: ReadonlyMap<string, ReadonlySet<string>>
}

export function agentOwnerId(agent: { owner_user_id?: string | null; created_by?: string | null } | null | undefined): string | null {
  if (!agent) return null
  return agent.owner_user_id || agent.created_by || null
}

export function ownsAgent(audience: InboxAudience, agentId: string | null | undefined): boolean {
  if (!agentId) return false
  return audience.owners.get(agentId) === audience.userId
}

/** A loop with no assistant belongs to the workspace owner or admin. Otherwise it belongs to those assistants' owners. */
export function ownsLoop(audience: InboxAudience, loopId: string | null | undefined): boolean {
  if (!loopId) return false
  const owners = audience.loopOwners.get(loopId)
  if (!owners || owners.size === 0) return audience.role === "owner" || audience.role === "admin"
  return owners.has(audience.userId)
}

/** A loop approval is mine when I own the assistant that did the work. With no assistant, I own the loop. */
export function seesLoopApproval(audience: InboxAudience, approval: { agent_id?: string | null; loop_id?: string | null }): boolean {
  if (approval.agent_id) return ownsAgent(audience, String(approval.agent_id))
  return ownsLoop(audience, approval.loop_id ?? null)
}

export function seesTask(
  audience: InboxAudience,
  task: {
    assignee_agent_id?: string | null
    completed_by_agent_id?: string | null
    created_by?: string | null
    owner_scope_user_id?: string | null
    loop_id?: string | null
  },
): boolean {
  const agentId = task.completed_by_agent_id || task.assignee_agent_id || null
  if (agentId) return ownsAgent(audience, agentId)
  if (task.owner_scope_user_id) return task.owner_scope_user_id === audience.userId
  if (task.created_by) return task.created_by === audience.userId
  if (task.loop_id) return ownsLoop(audience, task.loop_id)
  return audience.role === "owner" || audience.role === "admin"
}

/** Pending knowledge is for an owner or admin, who is who can accept it. Anyone else only sees a version they wrote. */
export function seesKnowledge(
  audience: InboxAudience,
  version: { status?: string | null; created_by_user?: string | null },
): boolean {
  if (version.status === "pending" && (audience.role === "owner" || audience.role === "admin")) return true
  return version.created_by_user === audience.userId
}

export function knowledgeNeedsAction(audience: InboxAudience, status: string | null | undefined): boolean {
  return status === "pending" && (audience.role === "owner" || audience.role === "admin")
}
