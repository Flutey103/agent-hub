import { useState } from "react"
import { toast } from "sonner"
import { CollapsibleText } from "@/components/collapsible-text"
import { Button } from "@/components/ui/button"
import { serverPost, serverSend } from "@/lib/api"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { usePreviewLock } from "@/lib/task-actions"
import { useWorkspace } from "@/lib/workspace"

interface ChecklistRow {
  id: string
  agent_item_id?: string
  title: string
  body: string
  selected: boolean | null
}

const demoItems: ChecklistRow[] = [
  { id: "item-clinic", title: "Publish the clinic note", body: "Short post for the newsletter. Lead with the Friday clinic hours, name the source note, and keep the public price at $29. Do not mention the early-access offer. The newsletter goes out Monday morning, so the copy should stand alone if a reader never opens the research pack. Include the booking link and the one-line reminder that Thursday office hours are unchanged.", selected: true },
  { id: "item-pricing", title: "Hold the pricing change", body: "Wait for the review.", selected: false },
  { id: "item-vendor", title: "Skip the vendor recap", body: "Nothing new this week.", selected: null },
]

export function TaskChecklist({ taskId, pick = "multi" }: { taskId: string; pick?: "multi" | "single" | "vote" }) {
  const { workspaceId, demo } = useWorkspace()
  const locked = usePreviewLock()
  const qc = useQueryClient()
  const query = useQuery({
    queryKey: ["task-checklist", workspaceId, taskId, demo],
    queryFn: async () => {
      if (demo) return taskId === "task-checklist" || taskId === "task-review-checklist" ? demoItems : []
      const body = await serverSend<{ items: ChecklistRow[] }>("GET", `/workspaces/${workspaceId}/tasks/${taskId}/checklist`)
      return body.items
    },
  })
  const [local, setLocal] = useState<ChecklistRow[] | null>(null)
  const items = local ?? query.data ?? []
  const picked = items.filter((item) => item.selected)

  async function toggle(id: string, selected: boolean) {
    const next = items.map((item) => {
      if (pick === "single") return { ...item, selected: item.id === id ? selected : false }
      return item.id === id ? { ...item, selected } : item
    })
    setLocal(next)
    if (locked("Saving a pick") || demo) return
    try {
      const saved = await serverPost<{ items: ChecklistRow[] }>(`/workspaces/${workspaceId}/tasks/${taskId}/checklist`, { items: next.map((item) => ({ id: item.id, selected: Boolean(item.selected) })) })
      setLocal(saved.items)
      await qc.invalidateQueries({ queryKey: ["task-checklist", workspaceId, taskId] })
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  async function copyPicked() {
    const text = picked.map((item) => `- ${item.title}${item.body ? `: ${item.body}` : ""}`).join("\n")
    try {
      await navigator.clipboard.writeText(text || "No items selected")
      toast(picked.length === 1 ? "Copied 1 item" : `Copied ${picked.length} items`)
    } catch {
      toast.error("Could not copy the items")
    }
  }

  if (query.isLoading) return null
  return (
    <section className="rounded-lg border p-4" data-testid="task-checklist">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Checklist</h2>
        <Button type="button" variant="outline" disabled={picked.length === 0} onClick={() => void copyPicked()}>Copy selected</Button>
      </div>
      {items.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">The assistant has not sent a checklist yet.</p> : (
        <ul className="mt-3 space-y-2">
          {items.map((item) => (
            <li key={item.id} className="rounded-md border p-2">
              <label className="flex min-h-11 items-start gap-2 text-sm">
                <input type={pick === "single" ? "radio" : "checkbox"} name={pick === "single" ? `checklist-${taskId}` : undefined} className="mt-1 size-4" checked={Boolean(item.selected)} onChange={(event) => void toggle(item.id, event.target.checked)} />
                <span className="font-medium">{item.title}</span>
              </label>
              {item.body ? <CollapsibleText text={item.body} className="mt-1 pl-6 text-sm text-muted-foreground" /> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
