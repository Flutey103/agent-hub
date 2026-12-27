import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { CollapsibleText } from "@/components/collapsible-text"
import { Button } from "@/components/ui/button"
import { serverPost, serverSend } from "@/lib/api"
import { usePreviewLock } from "@/lib/task-actions"
import { useWorkspace } from "@/lib/workspace"

export interface VoteItem {
  id: string
  label: string
  detail: string
}

export interface VoteView {
  pick: "multi" | "single" | "vote"
  phase: "rank" | "tie" | "decided" | "idle"
  voted: number
  total: number
  waiting: boolean
  items: VoteItem[]
  my_ranking: string[] | null
  my_tie_choice: string | null
  scores: { id: string; label: string; score: number }[] | null
  tied_ids: string[]
  winner_id: string | null
  winner_label: string | null
  label: string
  status?: string
}

function move(ids: string[], index: number, delta: number): string[] {
  const next = index + delta
  if (next < 0 || next >= ids.length) return ids
  const copy = [...ids]
  const [row] = copy.splice(index, 1)
  if (!row) return ids
  copy.splice(next, 0, row)
  return copy
}

export function VoteResult({ scores, winnerLabel }: { scores: { id: string; label: string; score: number }[]; winnerLabel?: string | null }) {
  return (
    <div className="rounded-md border p-3">
      <p className="text-sm font-medium">{winnerLabel ? `${winnerLabel} was selected` : "Vote scores"}</p>
      <ul className="mt-2 space-y-1">
        {scores.map((row) => (
          <li key={row.id} className="flex min-h-11 items-center justify-between gap-3 text-sm">
            <span className="min-w-0 break-words">{row.label}</span>
            <span className="shrink-0 font-medium">{row.score}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function ListVoteReview({
  taskId,
  approvalId,
  demoView,
  onDone,
}: {
  taskId: string
  approvalId?: string | null
  demoView?: VoteView
  onDone?: (status: string) => void
}) {
  const { workspaceId, demo } = useWorkspace()
  const locked = usePreviewLock()
  const [view, setView] = useState<VoteView | null>(demoView ?? null)
  const [order, setOrder] = useState<string[]>(demoView?.my_ranking ?? demoView?.items.map((item) => item.id) ?? [])
  const [choice, setChoice] = useState<string | null>(demoView?.my_tie_choice ?? null)
  const [busy, setBusy] = useState(false)
  const finishing = useRef(false)

  useEffect(() => {
    if (demo) {
      if (demoView) {
        setView(demoView)
        setOrder(demoView.my_ranking ?? demoView.items.map((item) => item.id))
        setChoice(demoView.my_tie_choice)
      }
      return
    }
    void serverSend<VoteView>("GET", `/workspaces/${workspaceId}/tasks/${taskId}/vote`)
      .then((next) => {
        setView(next)
        setOrder(next.my_ranking ?? next.items.map((item) => item.id))
        setChoice(next.my_tie_choice)
      })
      .catch((error: Error) => toast.error(error.message))
  }, [demo, demoView, taskId, workspaceId])

  useEffect(() => {
    if (demo || view?.phase !== "decided" || finishing.current) return
    finishing.current = true
    const path = approvalId
      ? `/workspaces/${workspaceId}/loop-approvals/${approvalId}/vote`
      : `/workspaces/${workspaceId}/tasks/${taskId}/vote`
    void serverPost<VoteView & { status?: string }>(path, {})
      .then((saved) => {
        setView(saved)
        onDone?.("Approved")
      })
      .catch((error: Error) => {
        if (/already closed|not found/i.test(error.message)) {
          onDone?.("Approved")
          return
        }
        finishing.current = false
      })
  }, [approvalId, demo, onDone, taskId, view?.phase, workspaceId])

  const items = view?.items ?? []
  const byId = new Map(items.map((item) => [item.id, item]))
  const ranked = order.map((id) => byId.get(id)).filter((item): item is VoteItem => Boolean(item))
  const decided = view?.phase === "decided"
  const tying = view?.phase === "tie"
  const lockedRanking = Boolean(view?.my_ranking?.length) && !tying && view?.phase !== "decided"

  async function submit() {
    if (locked("Submitting a vote")) return
    setBusy(true)
    try {
      const path = approvalId
        ? `/workspaces/${workspaceId}/loop-approvals/${approvalId}/vote`
        : `/workspaces/${workspaceId}/tasks/${taskId}/vote`
      const saved = await serverPost<VoteView & { status?: string }>(path, tying ? { tie_choice: choice } : { ranking: order })
      setView(saved)
      if (saved.status === "pending" || saved.waiting) {
        toast(saved.label || "Recorded. Waiting on the other reviewers.")
        onDone?.("Voted")
        return
      }
      if (saved.phase === "tie" || saved.status === "tied") {
        toast("The top score is tied. Choose among the tied items.")
        return
      }
      toast(saved.winner_label ? `${saved.winner_label} was selected` : "Vote recorded")
      onDone?.("Approved")
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (!view) return <p className="text-sm text-muted-foreground">Loading the vote…</p>

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {tying
          ? "The top score is tied. Choose one of the tied items. The step stays open until every reviewer has chosen and one item leads."
          : "Rank every item from first choice to last. First place gets the most points. Scores appear after every assigned reviewer has voted."}
      </p>
      {view.total > 0 ? <p className="text-sm font-medium">{view.label}</p> : null}
      {view.scores ? <VoteResult scores={view.scores} winnerLabel={view.winner_label} /> : null}
      {decided ? null : tying ? (
        <ul className="space-y-2">
          {items.filter((item) => view.tied_ids.includes(item.id)).map((item) => (
            <li key={item.id} className="rounded-md border p-2">
              <label className="flex min-h-11 items-start gap-3 text-sm">
                <input type="radio" className="mt-1 size-5 shrink-0" name={`tie-${taskId}`} checked={choice === item.id} onChange={() => setChoice(item.id)} />
                <span className="min-w-0">
                  <span className="block font-medium">{item.label}</span>
                  {item.detail ? <CollapsibleText text={item.detail} className="mt-1 text-sm text-muted-foreground" /> : null}
                </span>
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <ol className="space-y-2">
          {ranked.map((item, index) => (
            <li key={item.id} className="rounded-md border p-2">
              <div className="flex items-start gap-2">
                <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium">{index + 1}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{item.label}</p>
                  {item.detail ? <CollapsibleText text={item.detail} className="mt-1 text-sm text-muted-foreground" /> : null}
                </div>
                <div className="flex shrink-0 flex-col gap-1">
                  <Button type="button" variant="outline" className="min-h-11 min-w-11 px-2" disabled={busy || lockedRanking || index === 0} onClick={() => setOrder((current) => move(current, index, -1))} aria-label={`Move ${item.label} up`}>Up</Button>
                  <Button type="button" variant="outline" className="min-h-11 min-w-11 px-2" disabled={busy || lockedRanking || index === ranked.length - 1} onClick={() => setOrder((current) => move(current, index, 1))} aria-label={`Move ${item.label} down`}>Down</Button>
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
      {decided || lockedRanking ? (
        <>
          {lockedRanking ? <p className="text-sm text-muted-foreground">Your ranking is saved. The step stays open until every assigned reviewer has voted.</p> : null}
          {decided ? (
            <Button type="button" className="w-full sm:w-auto" disabled={busy} onClick={() => void submit()}>
              Continue
            </Button>
          ) : null}
        </>
      ) : (
        <Button type="button" className="w-full sm:w-auto" disabled={busy || (tying ? !choice : order.length !== items.length)} onClick={() => void submit()}>
          {tying ? "Submit choice" : "Submit ranking"}
        </Button>
      )}
    </div>
  )
}
