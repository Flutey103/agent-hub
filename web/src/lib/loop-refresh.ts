/** Queries that paint a loop on the list, the board, Home's neighbours, and the loop page. */
export const LOOP_LIST_QUERY_KEYS = ["loops", "loop-steps", "loop_runs", "loop-detail"] as const

/** Mark every loop list stale and refetch the ones currently on screen. */
export async function refreshLoopLists(client: { invalidateQueries: (filters: { queryKey: readonly string[] }) => Promise<unknown> }) {
  await Promise.all(LOOP_LIST_QUERY_KEYS.map((key) => client.invalidateQueries({ queryKey: [key] })))
}
