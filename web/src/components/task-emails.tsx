import { useState } from "react"
import { toast } from "sonner"
import { EmailDraftReview, type EmailEdit, type ReviewEmail } from "@/components/email-draft-review"
import { serverPost } from "@/lib/api"
import { useTaskEmails } from "@/lib/queries"
import { usePreviewLock } from "@/lib/task-actions"
import { useWorkspace } from "@/lib/workspace"

export function TaskEmails({ taskId, pick = "multi" }: { taskId: string; pick?: "multi" | "single" | "vote" }) {
  const { workspaceId } = useWorkspace()
  const locked = usePreviewLock()
  const query = useTaskEmails(taskId)
  const [local, setLocal] = useState<ReviewEmail[] | null>(null)
  const [busy, setBusy] = useState(false)
  const emails = local ?? ((query.data?.emails ?? []) as ReviewEmail[])
  const canDecide = query.data?.canDecide !== false

  async function decide(id: string, decision: "accepted" | "rejected", edit?: EmailEdit) {
    setLocal(emails.map((item) => (item.id === id ? { ...item, ...edit, decision, status: decision === "accepted" ? "approved" : "rejected" } : item)))
    if (locked("Saving an email draft")) return
    try {
      const saved = await serverPost<{ emails: ReviewEmail[] }>(`/workspaces/${workspaceId}/tasks/${taskId}/emails`, { decisions: [{ id, decision, ...edit }] })
      setLocal(saved.emails)
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  async function finish() {
    if (locked("Finishing the review")) return
    setBusy(true)
    try {
      const saved = await serverPost<{ emails: ReviewEmail[] }>(`/workspaces/${workspaceId}/tasks/${taskId}/emails`, { decisions: [], continue: true })
      setLocal(saved.emails)
      toast("Review saved")
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (query.isLoading) return null
  if (!emails.length) {
    return (
      <section className="rounded-lg border p-4">
        <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Email drafts</h2>
        <p className="mt-2 text-sm text-muted-foreground">The assistant has not suggested any emails yet.</p>
      </section>
    )
  }

  return (
    <section className="rounded-lg border p-4">
      <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Email drafts</h2>
      <div className="mt-3">
        <EmailDraftReview emails={emails} busy={busy} pick={pick} reviewing={canDecide} onDecide={canDecide ? (id, decision, edit) => void decide(id, decision, edit) : undefined} onContinue={canDecide ? () => void finish() : undefined} />
      </div>
    </section>
  )
}
