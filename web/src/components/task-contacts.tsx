import { useState } from "react"
import { toast } from "sonner"
import { contactsCsv } from "../../../shared/task-return"
import { ContactReview, type ReviewContact } from "@/components/contact-review"
import { Button } from "@/components/ui/button"
import { serverPost } from "@/lib/api"
import { useTaskContacts } from "@/lib/queries"
import { usePreviewLock } from "@/lib/task-actions"
import { useWorkspace } from "@/lib/workspace"

export function TaskContacts({ taskId, pick = "multi" }: { taskId: string; pick?: "multi" | "single" | "vote" }) {
  const { workspaceId } = useWorkspace()
  const locked = usePreviewLock()
  const query = useTaskContacts(taskId)
  const [local, setLocal] = useState<ReviewContact[] | null>(null)
  const [busy, setBusy] = useState(false)
  const contacts = local ?? query.data?.contacts ?? []
  const canDecide = query.data?.canDecide !== false
  const accepted = contacts.filter((contact) => contact.decision === "accepted")

  async function decide(id: string, decision: "accepted" | "rejected", note?: string) {
    setLocal(contacts.map((contact) => (contact.id === id ? { ...contact, decision, decision_note: decision === "rejected" ? note ?? null : null } : contact)))
    if (locked("Saving a contact")) return
    try {
      await serverPost(`/workspaces/${workspaceId}/tasks/${taskId}/contacts`, { decisions: [{ id, decision, note }] })
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  async function finish() {
    if (locked("Finishing the review")) return
    setBusy(true)
    try {
      const saved = await serverPost<{ contacts: ReviewContact[] }>(`/workspaces/${workspaceId}/tasks/${taskId}/contacts`, { decisions: [], continue: true })
      setLocal(saved.contacts)
      toast("Review saved")
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function copyAccepted() {
    const text = contactsCsv(accepted)
    try {
      await navigator.clipboard.writeText(text)
      toast(accepted.length === 1 ? "Copied 1 contact" : `Copied ${accepted.length} contacts`)
    } catch {
      toast.error("Could not copy the contacts")
    }
  }

  function downloadAccepted() {
    const blob = new Blob([contactsCsv(accepted)], { type: "text/csv;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = "accepted-contacts.csv"
    link.click()
    URL.revokeObjectURL(url)
  }

  if (query.isLoading) return null
  if (!contacts.length) {
    return (
      <section className="rounded-lg border p-4">
        <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Contacts</h2>
        <p className="mt-2 text-sm text-muted-foreground">The assistant has not returned any contacts yet. Each person needs a name and email. There is no postal address.</p>
      </section>
    )
  }

  return (
    <section className="rounded-lg border p-4" data-testid="task-contacts">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Contacts</h2>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="button" variant="outline" disabled={accepted.length === 0} onClick={() => void copyAccepted()}>Copy accepted</Button>
          <Button type="button" variant="outline" disabled={accepted.length === 0} onClick={downloadAccepted}>Export CSV</Button>
        </div>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">{canDecide ? "Accept or reject each person. Copy or export keeps only the accepted contacts." : "Only an assigned reviewer can approve or reject these."}</p>
      <div className="mt-3">
        <ContactReview contacts={contacts} busy={busy} pick={pick} mode={canDecide ? "review" : "handoff"} onDecide={canDecide ? (id, decision, note) => void decide(id, decision, note) : undefined} onContinue={canDecide ? () => void finish() : undefined} />
      </div>
    </section>
  )
}
