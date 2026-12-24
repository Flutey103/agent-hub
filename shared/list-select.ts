/** How a person chooses among items on a list step. */

export const LIST_KINDS = ["checklist", "contacts", "emails", "image_selects"] as const
export type ListKind = (typeof LIST_KINDS)[number]

export type ListPick = "multi" | "single" | "vote"

export const LIST_PICK_OPTIONS: { value: ListPick; label: string; hint: string }[] = [
  { value: "multi", label: "Multiple select", hint: "The reviewer can include any number of items." },
  { value: "single", label: "Single select", hint: "The reviewer must pick exactly one item." },
  { value: "vote", label: "Vote", hint: "Every reviewer ranks the items. The highest score is selected after everyone has voted." },
]

export function isListKind(value: unknown): value is ListKind {
  return LIST_KINDS.includes(value as ListKind)
}

/** Missing or unknown values stay Multiple, so existing steps keep today's behaviour. */
export function listPick(value: unknown): ListPick {
  if (value === "single" || value === "vote") return value
  return "multi"
}

export function listPickFromSpec(spec: { pick?: unknown } | null | undefined): ListPick {
  return listPick(spec?.pick)
}

export interface VoteScore {
  id: string
  score: number
}

export interface VoteTally {
  scores: VoteScore[]
  winnerId: string | null
  tiedIds: string[]
}

/** First place gets N-1 points, last place gets 0. */
export function bordaPoints(rankIndex: number, itemCount: number): number {
  return Math.max(0, itemCount - 1 - rankIndex)
}

export function rankingIsComplete(ranking: string[], itemIds: string[]): boolean {
  if (ranking.length !== itemIds.length) return false
  const seen = new Set<string>()
  const allowed = new Set(itemIds)
  for (const id of ranking) {
    if (!allowed.has(id) || seen.has(id)) return false
    seen.add(id)
  }
  return seen.size === itemIds.length
}

export function scoreRankings(rankings: string[][], itemIds: string[]): VoteScore[] {
  const totals = new Map(itemIds.map((id) => [id, 0]))
  for (const ranking of rankings) {
    if (!rankingIsComplete(ranking, itemIds)) continue
    ranking.forEach((id, index) => {
      totals.set(id, (totals.get(id) ?? 0) + bordaPoints(index, itemIds.length))
    })
  }
  return itemIds.map((id) => ({ id, score: totals.get(id) ?? 0 }))
}

export function tallyScores(scores: VoteScore[]): VoteTally {
  const top = scores.reduce((max, row) => Math.max(max, row.score), 0)
  const leaders = scores.filter((row) => row.score === top).map((row) => row.id)
  if (leaders.length === 1) return { scores, winnerId: leaders[0] ?? null, tiedIds: [] }
  return { scores, winnerId: null, tiedIds: leaders }
}

export function tallyRankings(rankings: string[][], itemIds: string[]): VoteTally {
  return tallyScores(scoreRankings(rankings, itemIds))
}

/** After a ranking tie, each reviewer names one tied item. Most choices wins. A further tie stays open. */
export function tallyTieChoices(choices: string[], tiedIds: string[]): VoteTally {
  const allowed = new Set(tiedIds)
  const totals = new Map(tiedIds.map((id) => [id, 0]))
  for (const id of choices) {
    if (!allowed.has(id)) continue
    totals.set(id, (totals.get(id) ?? 0) + 1)
  }
  return tallyScores(tiedIds.map((id) => ({ id, score: totals.get(id) ?? 0 })))
}

export function voteScoreLines(scores: { label: string; score: number }[], winnerLabel?: string | null): string {
  const lines = scores.map((row) => `- ${row.label}: ${row.score}`)
  const head = winnerLabel ? `Vote result: ${winnerLabel} was selected.` : "Vote scores:"
  return `${head}\n${lines.join("\n")}`
}
