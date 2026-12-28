/** How often a visible page refetches the queries it already has open. Realtime covers the faster updates. */
export const LIVE_REFRESH_MS = 60_000;
/** Cached query data stays fresh long enough to skip a refetch storm on remount or focus. */
export const LIVE_STALE_MS = 30_000;
/** Collapse a burst of Realtime events into one invalidation. */
export const REALTIME_INVALIDATE_MS = 400;
