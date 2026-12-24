import { useState } from "react"
import { EMAIL_STATUS_LABEL, emailDraftStatus, type EmailAddress, type EmailDraftStatus } from "../../../shared/loop-output"
import { CollapsibleText } from "@/components/collapsible-text"
import { Button } from "@/components/ui/button"
import { Field, Input, Textarea } from "@/components/ui/input"
import { cn } from "@/lib/utils"

export interface ReviewEmail {
  id: string
  to_name: string
  to_email: string
  cc?: EmailAddress[]
  subject: string
  body: string
  in_reply_to?: string | null
  reason?: string | null
  decision?: "accepted" | "rejected" | null
  decision_note?: string | null
  send_status?: "sent" | "failed" | null
  provider?: "gmail" | "outlook" | null
  provider_message_id?: string | null
  send_note?: string | null
  status?: EmailDraftStatus
}

export interface EmailEdit {
  to_name?: string
  to_email?: string
  cc?: EmailAddress[]
  subject?: string
  body?: string
  in_reply_to?: string | null
  note?: string
}

function statusOf(draft: ReviewEmail): EmailDraftStatus {
  return draft.status ?? emailDraftStatus(draft)
}

function ccText(cc: EmailAddress[] | undefined): string {
  return (cc ?? []).map((item) => item.email).join(", ")
}

function parseCc(value: string): EmailAddress[] {
  return value.split(/[,;\n]/).map((item) => item.trim()).filter(Boolean).map((email) => ({ name: null, email }))
}

export function EmailDraftReview({
  emails,
  onDecide,
  onContinue,
  busy = false,
  reviewing = true,
  pick = "multi",
}: {
  emails: ReviewEmail[]
  onDecide?: (id: string, decision: "accepted" | "rejected", edit?: EmailEdit) => void
  onContinue?: () => void
  busy?: boolean
  reviewing?: boolean
  pick?: "multi" | "single" | "vote"
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const [draftEdit, setDraftEdit] = useState({ toName: "", toEmail: "", cc: "", subject: "", body: "", thread: "" })
  const counts = {
    approved: emails.filter((item) => statusOf(item) === "approved" || statusOf(item) === "sent").length,
    rejected: emails.filter((item) => statusOf(item) === "rejected").length,
    pending: emails.filter((item) => statusOf(item) === "pending").length,
  }

  function startEdit(item: ReviewEmail) {
    setEditing(item.id)
    setDraftEdit({
      toName: item.to_name,
      toEmail: item.to_email,
      cc: ccText(item.cc),
      subject: item.subject,
      body: item.body,
      thread: item.in_reply_to ?? "",
    })
  }

  function approveEdited(id: string) {
    onDecide?.(id, "accepted", {
      to_name: draftEdit.toName,
      to_email: draftEdit.toEmail,
      cc: parseCc(draftEdit.cc),
      subject: draftEdit.subject,
      body: draftEdit.body,
      in_reply_to: draftEdit.thread.trim() || null,
    })
    setEditing(null)
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{pick === "single" ? "Approve exactly one draft. The others are rejected. Nothing is sent until you approve it." : "Approve, reject, or edit each draft. Nothing is sent until you approve it. Sending happens later from the assistant's own Gmail or Outlook account."}</p>
      <div className="flex flex-wrap gap-2 text-xs">
        <span className="rounded-full border px-2 py-1">Approved {counts.approved}</span>
        <span className="rounded-full border px-2 py-1">Rejected {counts.rejected}</span>
        <span className="rounded-full border px-2 py-1">Pending {counts.pending}</span>
      </div>
      {reviewing && pick !== "single" ? (
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="button" variant="outline" className="w-full sm:w-auto" disabled={busy} onClick={() => emails.filter((item) => statusOf(item) === "pending").forEach((item) => onDecide?.(item.id, "accepted"))}>Approve all</Button>
          <Button type="button" variant="outline" className="w-full sm:w-auto" disabled={busy} onClick={() => emails.filter((item) => statusOf(item) === "pending").forEach((item) => onDecide?.(item.id, "rejected"))}>Reject all</Button>
        </div>
      ) : reviewing ? null : <p className="text-sm text-muted-foreground">Only an assigned reviewer can approve, reject, or edit these.</p>}
      <ul className="space-y-3">
        {emails.map((item) => {
          const status = statusOf(item)
          const open = editing === item.id
          return (
            <li key={item.id} className="space-y-2 rounded-lg border p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className={cn("rounded-full border px-2 py-1 text-xs", status === "approved" || status === "sent" ? "border-foreground" : "")}>{EMAIL_STATUS_LABEL[status]}</span>
                {item.provider ? <span className="text-xs text-muted-foreground">{item.provider === "gmail" ? "Gmail" : "Outlook"}{item.provider_message_id ? ` · ${item.provider_message_id}` : ""}</span> : null}
              </div>
              {open ? (
                <div className="grid gap-2">
                  <Field label="To name"><Input className="min-h-11" value={draftEdit.toName} onChange={(event) => setDraftEdit((current) => ({ ...current, toName: event.target.value }))} /></Field>
                  <Field label="To email"><Input className="min-h-11" value={draftEdit.toEmail} onChange={(event) => setDraftEdit((current) => ({ ...current, toEmail: event.target.value }))} /></Field>
                  <Field label="Cc" hint="Separate addresses with commas."><Input className="min-h-11" value={draftEdit.cc} onChange={(event) => setDraftEdit((current) => ({ ...current, cc: event.target.value }))} /></Field>
                  <Field label="Subject"><Input className="min-h-11" value={draftEdit.subject} onChange={(event) => setDraftEdit((current) => ({ ...current, subject: event.target.value }))} /></Field>
                  <Field label="Body"><Textarea className="min-h-32" value={draftEdit.body} onChange={(event) => setDraftEdit((current) => ({ ...current, body: event.target.value }))} /></Field>
                  <Field label="Thread reference"><Input className="min-h-11" value={draftEdit.thread} onChange={(event) => setDraftEdit((current) => ({ ...current, thread: event.target.value }))} /></Field>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Button type="button" className="w-full sm:w-auto" disabled={busy} onClick={() => approveEdited(item.id)}>Approve</Button>
                    <Button type="button" variant="outline" className="w-full sm:w-auto" onClick={() => setEditing(null)}>Cancel</Button>
                  </div>
                </div>
              ) : (
                <div className="min-w-0">
                  <p className="text-sm font-medium">{item.subject}</p>
                  <p className="break-all text-sm text-muted-foreground">To {item.to_name} &lt;{item.to_email}&gt;</p>
                  {item.cc?.length ? <p className="break-all text-xs text-muted-foreground">Cc {ccText(item.cc)}</p> : null}
                  {item.in_reply_to ? <p className="text-xs text-muted-foreground">Thread {item.in_reply_to}</p> : null}
                  {item.reason ? <CollapsibleText text={item.reason} className="mt-2 text-sm" /> : null}
                  <CollapsibleText text={item.body} className="mt-2 text-sm" />
                  {item.decision_note ? <p className="text-xs text-muted-foreground">Rejected: {item.decision_note}</p> : null}
                  {item.send_note ? <p className="text-xs text-muted-foreground">{item.send_note}</p> : null}
                </div>
              )}
              {reviewing && !open && status !== "sent" ? (
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Button type="button" className="w-full sm:w-auto" variant={status === "approved" ? "default" : "outline"} disabled={busy} onClick={() => onDecide?.(item.id, "accepted")}>{pick === "single" ? "Pick this draft" : "Approve"}</Button>
                  <Button type="button" className="w-full sm:w-auto" variant={status === "rejected" ? "default" : "outline"} disabled={busy} onClick={() => onDecide?.(item.id, "rejected")}>Reject</Button>
                  <Button type="button" className="w-full sm:w-auto" variant="outline" disabled={busy} onClick={() => startEdit(item)}>Edit</Button>
                </div>
              ) : null}
            </li>
          )
        })}
      </ul>
      {reviewing ? (
        <Button type="button" className="w-full sm:w-auto" disabled={busy || emails.length === 0} onClick={() => onContinue?.()}>
          {counts.pending ? "Continue" : "Finish review"}
        </Button>
      ) : null}
    </div>
  )
}
