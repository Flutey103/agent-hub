import { useMemo, useState } from "react"
import { CollapsibleText } from "@/components/collapsible-text"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { cn } from "@/lib/utils"

export interface ReviewContact {
  id: string
  name: string
  email: string
  company?: string | null
  role?: string | null
  url?: string | null
  about?: string | null
  fit_reason?: string | null
  sources?: string[]
  decision?: "accepted" | "rejected" | null
  decision_note?: string | null
  outcome?: "done" | "failed" | null
  outcome_note?: string | null
}

type Filter = "all" | "pending" | "accepted" | "rejected"

export function ContactReview({
  contacts,
  onDecide,
  onContinue,
  busy = false,
  mode = "review",
  pick = "multi",
}: {
  contacts: ReviewContact[]
  onDecide?: (id: string, decision: "accepted" | "rejected", note?: string) => void
  onContinue?: () => void
  busy?: boolean
  mode?: "review" | "handoff" | "submitted"
  pick?: "multi" | "single" | "vote"
}) {
  const [filter, setFilter] = useState<Filter>("all")
  const [query, setQuery] = useState("")
  const [confirm, setConfirm] = useState(false)
  const [reasonFor, setReasonFor] = useState<string | null>(null)
  const [reason, setReason] = useState("")
  const counts = {
    accepted: contacts.filter((contact) => contact.decision === "accepted").length,
    rejected: contacts.filter((contact) => contact.decision === "rejected").length,
    pending: contacts.filter((contact) => !contact.decision).length,
  }
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return contacts.filter((contact) => {
      if (filter === "pending" && contact.decision) return false
      if (filter === "accepted" && contact.decision !== "accepted") return false
      if (filter === "rejected" && contact.decision !== "rejected") return false
      if (!needle) return true
      return [contact.name, contact.email, contact.company, contact.role, contact.about, contact.fit_reason].some((value) => value?.toLowerCase().includes(needle))
    })
  }, [contacts, filter, query])
  const reviewing = mode === "review"

  function reject(id: string) {
    setReasonFor(id)
    setReason("")
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 text-xs">
        <Count label="Accepted" value={counts.accepted} />
        <Count label="Rejected" value={counts.rejected} />
        <Count label="Pending" value={counts.pending} />
      </div>
      <div className="flex flex-col gap-2">
        <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter by name, email, or company" aria-label="Filter contacts" />
        <div className="flex gap-1 overflow-x-auto" role="tablist" aria-label="Contact status">
          {(["all", "pending", "accepted", "rejected"] as const).map((item) => (
            <button key={item} type="button" role="tab" aria-selected={filter === item} className={cn("min-h-11 shrink-0 rounded-full border px-3 text-sm capitalize", filter === item && "border-foreground bg-accent")} onClick={() => setFilter(item)}>
              {item}
            </button>
          ))}
        </div>
      </div>
      {reviewing && pick !== "single" ? (
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="button" variant="outline" className="w-full sm:w-auto" disabled={busy} onClick={() => contacts.filter((contact) => contact.decision !== "accepted").forEach((contact) => onDecide?.(contact.id, "accepted"))}>Accept all</Button>
          <Button type="button" variant="outline" className="w-full sm:w-auto" disabled={busy} onClick={() => contacts.filter((contact) => contact.decision !== "rejected").forEach((contact) => onDecide?.(contact.id, "rejected"))}>Reject all</Button>
        </div>
      ) : null}
      {reviewing && pick === "single" ? <p className="text-sm text-muted-foreground">Accept exactly one contact. The others are rejected.</p> : null}
      <ul className="space-y-3">
        {visible.map((contact) => (
          <li key={contact.id} className="space-y-2 rounded-lg border p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">{contact.name}</p>
              <p className="break-all text-sm text-muted-foreground">{contact.email}</p>
              {contact.company || contact.role ? <p className="mt-1 text-xs text-muted-foreground">{[contact.role, contact.company].filter(Boolean).join(" · ")}</p> : null}
              {contact.fit_reason ? <CollapsibleText text={contact.fit_reason} className="mt-2 text-sm" /> : null}
              {contact.about ? <CollapsibleText text={contact.about} className="mt-1 text-sm text-muted-foreground" /> : null}
              {contact.url ? <a className="mt-1 inline-flex min-h-11 items-center text-sm underline" href={contact.url}>{contact.url.replace(/^https?:\/\//, "")}</a> : null}
              {contact.sources?.length ? <p className="text-xs text-muted-foreground">{contact.sources.length} source{contact.sources.length === 1 ? "" : "s"}</p> : null}
              {contact.decision_note ? <p className="text-xs text-muted-foreground">Rejected: {contact.decision_note}</p> : null}
              {contact.outcome ? <p className="text-xs font-medium">{contact.outcome === "done" ? "Done" : "Failed"}{contact.outcome_note ? ` · ${contact.outcome_note}` : ""}</p> : null}
            </div>
            {reviewing ? (
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button type="button" className="w-full sm:w-auto" variant={contact.decision === "accepted" ? "default" : "outline"} disabled={busy} onClick={() => onDecide?.(contact.id, "accepted")}>{pick === "single" ? "Pick this contact" : "Accept"}</Button>
                <Button type="button" className="w-full sm:w-auto" variant={contact.decision === "rejected" ? "default" : "outline"} disabled={busy} onClick={() => reject(contact.id)}>Reject</Button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {visible.length === 0 ? <p className="text-sm text-muted-foreground">No contacts match this filter.</p> : null}
      {reviewing ? (
        <Button type="button" className="w-full sm:w-auto" disabled={busy || contacts.length === 0} onClick={() => (counts.pending ? setConfirm(true) : onContinue?.())}>
          {counts.pending ? "Continue" : "Finish review"}
        </Button>
      ) : null}
      <ResponsiveDialog open={confirm} onOpenChange={setConfirm} title="Reject the undecided contacts?" description="Contacts you have not accepted or rejected will be rejected. Only accepted contacts go to the next step.">
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="button" className="w-full" onClick={() => { setConfirm(false); onContinue?.() }}>Continue</Button>
          <Button type="button" variant="outline" className="w-full" onClick={() => setConfirm(false)}>Keep reviewing</Button>
        </div>
      </ResponsiveDialog>
      <ResponsiveDialog open={Boolean(reasonFor)} onOpenChange={(open) => !open && setReasonFor(null)} title="Reject this contact" description="A reason is optional.">
        <Input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Optional reason" aria-label="Rejection reason" maxLength={2000} />
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <Button type="button" className="w-full" onClick={() => { if (reasonFor) onDecide?.(reasonFor, "rejected", reason.trim() || undefined); setReasonFor(null) }}>Reject</Button>
          <Button type="button" variant="outline" className="w-full" onClick={() => setReasonFor(null)}>Cancel</Button>
        </div>
      </ResponsiveDialog>
    </div>
  )
}

function Count({ label, value }: { label: string; value: number }) {
  return <span className="rounded-full border px-2 py-1">{label} {value}</span>
}
