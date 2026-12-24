import { useQuery } from "@tanstack/react-query"
import { picksFromBrief, type PickedItem } from "../../../shared/loop-output"
import { ChecklistThumbs } from "@/components/checklist-images"
import { CollapsibleText } from "@/components/collapsible-text"
import { serverSend } from "@/lib/api"
import type { Task } from "@/lib/types"
import { useWorkspace } from "@/lib/workspace"

export function PickedItems({ task }: { task: Task }) {
  const { workspaceId, demo } = useWorkspace()
  const fromBrief = picksFromBrief(task.brief)
  const live = useQuery({
    queryKey: ["checklist-images", workspaceId, task.id],
    enabled: !demo && Boolean(task.loop_run_id),
    queryFn: () => serverSend<{ picked: PickedItem[] }>("GET", `/workspaces/${workspaceId}/tasks/${task.id}/checklist-images`),
  })
  const items = live.data?.picked?.length ? live.data.picked : fromBrief
  if (!items.length) return null
  return (
    <section className="rounded-lg border p-4" aria-label="Picked items">
      <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Picked items</h2>
      <p className="mt-1 text-sm text-muted-foreground">These are the input for this step.</p>
      <ul className="mt-3 space-y-3">
        {items.map((item, index) => (
          <li key={`${item.title}-${index}`} className="rounded-md bg-muted/50 p-3">
            <div className="text-sm font-medium">{item.title}</div>
            {item.body ? <CollapsibleText text={item.body} className="mt-1 text-sm" /> : null}
            {item.note ? <CollapsibleText text={`Note: ${item.note}`} className="mt-1 text-xs text-muted-foreground" /> : null}
            <ChecklistThumbs images={item.images ?? []} label={item.title} />
          </li>
        ))}
      </ul>
    </section>
  )
}

export function ChecklistResult({ task }: { task: Task }) {
  const { workspaceId, demo } = useWorkspace()
  const live = useQuery({
    queryKey: ["checklist-images", workspaceId, task.id],
    enabled: !demo && task.expected_output === "checklist",
    queryFn: () => serverSend<{ items: PickedItem[] }>("GET", `/workspaces/${workspaceId}/tasks/${task.id}/checklist-images`),
  })
  const items = (live.data?.items ?? []).filter((item) => item.images?.length || item.title)
  if (task.expected_output !== "checklist" || !items.length) return null
  return (
    <section className="rounded-lg border p-4" aria-label="Checklist">
      <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Checklist</h2>
      <ul className="mt-3 space-y-3">
        {items.map((item) => (
          <li key={item.title} className="rounded-md border p-3">
            <div className="text-sm font-medium">{item.title}</div>
            {item.body ? <CollapsibleText text={item.body} className="mt-1 text-sm" /> : null}
            <ChecklistThumbs images={item.images ?? []} label={item.title} />
          </li>
        ))}
      </ul>
    </section>
  )
}
