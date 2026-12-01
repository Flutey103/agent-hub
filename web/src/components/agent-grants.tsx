import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { serverPost, serverSend } from "@/lib/api"
import { demoContactGrants } from "@/lib/demo-conversations"
import { useAgents } from "@/lib/queries"
import { usePreviewLock } from "@/lib/task-actions"
import { useWorkspace } from "@/lib/workspace"

const TYPES = ["inform", "ask", "delegate", "approve"] as const

export function AgentGrants() {
  const { workspaceId, workspace, demo } = useWorkspace()
  const admin = workspace.role === "owner" || workspace.role === "admin"
  const agents = useAgents()
  const locked = usePreviewLock()
  const qc = useQueryClient()
  const [fromId, setFromId] = useState("")
  const [toId, setToId] = useState("")
  const [types, setTypes] = useState<string[]>(["ask"])
  const [error, setError] = useState<string | null>(null)
  const grants = useQuery({
    queryKey: ["contact-grants", workspaceId, demo],
    enabled: admin,
    queryFn: async () => {
      if (demo) return { grants: demoContactGrants }
      return serverSend<{ grants: typeof demoContactGrants }>("GET", `/workspaces/${workspaceId}/contact-grants`)
    },
  })
  if (!admin) return null
  const roster = agents.data ?? []
  const nameOf = (id: string) => roster.find((agent) => agent.id === id)?.name ?? id

  async function save() {
    if (locked("Saving a contact grant")) return
    setError(null)
    try {
      await serverPost(`/workspaces/${workspaceId}/contact-grants`, { from_agent_id: fromId, to_agent_id: toId, allowed_types: types })
      toast("Grant saved")
      await qc.invalidateQueries({ queryKey: ["contact-grants", workspaceId] })
    } catch (saveError) {
      setError((saveError as Error).message)
    }
  }

  return (
    <section className="space-y-3 rounded-lg border p-4">
      <h2 className="font-medium">Who can message whom</h2>
      <p className="text-sm text-muted-foreground">Assistants with the same owner can already message each other. A grant lets one message another person's assistant, and only for the types you allow.</p>
      {(grants.data?.grants ?? []).length === 0 ? <p className="text-sm text-muted-foreground">No grants yet.</p> : (
        <ul className="space-y-2">
          {(grants.data?.grants ?? []).map((grant) => (
            <li key={grant.id} className="flex flex-col gap-2 rounded-md border p-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm">{nameOf(grant.from_agent_id)} may {grant.allowed_types.join(", ")} {nameOf(grant.to_agent_id)}</p>
              <Button
                variant="outline"
                onClick={() => {
                  if (locked("Removing a grant")) return
                  void serverSend("DELETE", `/workspaces/${workspaceId}/contact-grants/${grant.id}`)
                    .then(() => qc.invalidateQueries({ queryKey: ["contact-grants", workspaceId] }))
                    .catch((deleteError: Error) => toast.error(deleteError.message))
                }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-sm">
          From
          <select className="mt-1 h-11 w-full rounded-md border bg-background px-3" value={fromId} onChange={(event) => setFromId(event.target.value)}>
            <option value="">Choose</option>
            {roster.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
          </select>
        </label>
        <label className="text-sm">
          To
          <select className="mt-1 h-11 w-full rounded-md border bg-background px-3" value={toId} onChange={(event) => setToId(event.target.value)}>
            <option value="">Choose</option>
            {roster.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
          </select>
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        {TYPES.map((type) => (
          <Button key={type} type="button" variant={types.includes(type) ? "secondary" : "outline"} onClick={() => setTypes((current) => current.includes(type) ? current.filter((item) => item !== type) : [...current, type])}>{type}</Button>
        ))}
      </div>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <Button className="w-full sm:w-auto" disabled={!fromId || !toId || !types.length} onClick={() => void save()}>Save grant</Button>
    </section>
  )
}
