/** How another member's assistant is named in a picker. */

export function agentPickerLabel(input: {
  name: string
  ownerUserId?: string | null
  ownerName?: string | null
  viewerId?: string | null
}): string {
  if (!input.ownerUserId || !input.viewerId || input.ownerUserId === input.viewerId) return input.name
  const owner = input.ownerName?.trim() || "Member"
  return `${owner}'s ${input.name}`
}

export function sortAgentsForPicker<T extends { name: string; owner_user_id?: string | null; created_by?: string | null }>(agents: T[], viewerId: string | null | undefined): T[] {
  const ownerOf = (agent: T) => agent.owner_user_id ?? agent.created_by ?? null
  return [...agents].sort((left, right) => {
    const leftOwn = viewerId && ownerOf(left) === viewerId ? 0 : 1
    const rightOwn = viewerId && ownerOf(right) === viewerId ? 0 : 1
    if (leftOwn !== rightOwn) return leftOwn - rightOwn
    return left.name.localeCompare(right.name)
  })
}
