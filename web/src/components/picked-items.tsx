import { useQuery } from "@tanstack/react-query"
import { picksFromBrief, type PickedItem } from "../../../shared/loop-output"
import { supabase } from "@/lib/supabase"
import type { Task } from "@/lib/types"
import { useWorkspace } from "@/lib/workspace"

export function PickedItems({ task }: { task: Task }) {
  const { workspaceId, demo } = useWorkspace()
  const fromBrief = picksFromBrief(task.brief)
  const live = useQuery({
    queryKey: ["picked-items", workspaceId, task.id, task.loop_run_id],
    enabled: !demo && Boolean(task.loop_run_id),
    queryFn: async (): Promise<PickedItem[]> => {
      const { data, error } = await supabase
        .from("loop_checklist_items")
        .select("task_id, title, body, edited_title, edited_body, note, created_at")
        .eq("workspace_id", workspaceId)
        .eq("loop_run_id", task.loop_run_id!)
        .eq("selected", true)
        .order("created_at")
      if (error) throw error
      return ((data ?? []) as { task_id: string; title: string; body: string; edited_title: string | null; edited_body: string | null; note: string | null }[])
        .filter((item) => item.task_id !== task.id)
        .map((item) => ({
          title: item.edited_title?.trim() || item.title,
          body: item.edited_body?.trim() || item.body,
          note: item.note,
        }))
    },
  })
  const items = live.data?.length ? live.data : fromBrief
  if (!items.length) return null
  return (
    <section className="rounded-lg border p-4" aria-label="Picked items">
      <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Picked items</h2>
      <p className="mt-1 text-sm text-muted-foreground">These are the input for this step.</p>
      <ul className="mt-3 space-y-3">
        {items.map((item, index) => (
          <li key={`${item.title}-${index}`} className="rounded-md bg-muted/50 p-3">
            <div className="text-sm font-medium">{item.title}</div>
            {item.body ? <p className="mt-1 text-sm whitespace-pre-wrap">{item.body}</p> : null}
            {item.note ? <p className="mt-1 text-xs text-muted-foreground">Note: {item.note}</p> : null}
          </li>
        ))}
      </ul>
    </section>
  )
}
