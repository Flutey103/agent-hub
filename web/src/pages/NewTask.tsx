import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useState, type FormEvent } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { agentPickerLabel, sortAgentsForPicker } from "../../../shared/agent-label"
import { productName } from "../../../shared/brand"
import { RESPONSE_TYPES, isResponseType, type ResponseTypeId } from "../../../shared/response-types"
import { Button } from "@/components/ui/button"
import { Field, Input, Textarea } from "@/components/ui/input"
import { Select } from "@/components/ui/menu"
import { PageHeader } from "@/components/ui-bits"
import { personName } from "@/components/agent-avatar"
import { DocumentPicker } from "@/components/document-picker"
import { useAgentDirectory } from "@/lib/queries"
import { serverSend } from "@/lib/api"
import { usePreviewLock } from "@/lib/task-actions"
import { usePageTitle } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

export default function NewTaskPage() {
  usePageTitle(`New task — ${productName}`)
  const navigate = useNavigate()
  const paths = usePaths()
  const qc = useQueryClient()
  const { workspaceId, email, userId, displayName, avatarUrl } = useWorkspace()
  const locked = usePreviewLock()
  const { data: directory = [] } = useAgentDirectory()
  const [params] = useSearchParams()
  const [title, setTitle] = useState(() => params.get("title") ?? "")
  const [brief, setBrief] = useState(() => params.get("brief") ?? "")
  const [acceptance, setAcceptance] = useState("")
  const [route, setRoute] = useState("any")
  const [priority, setPriority] = useState("3")
  const [requiresReview, setRequiresReview] = useState(false)
  const [returnFormat, setReturnFormat] = useState<ResponseTypeId>(() => (isResponseType(params.get("return")) ? params.get("return") as ResponseTypeId : "brief"))
  const [documents, setDocuments] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const preset = params.get("assignee")
  const sourceRun = params.get("source_run")
  useEffect(() => {
    if (preset === "me") setRoute("human")
    else if (preset && directory.some((agent) => agent.id === preset)) setRoute(`agent:${preset}`)
  }, [preset, directory])

  const me = displayName || personName(email)
  const ordered = sortAgentsForPicker(directory, userId)
  const routeOptions = [
    { value: "any", label: "Any assistant" },
    { value: "human", label: "Me", avatar: { name: me, url: avatarUrl, seed: userId ?? email ?? "me" } },
    ...ordered.map((agent) => {
      const own = (agent.owner_user_id ?? agent.created_by) === userId
      return {
        value: `agent:${agent.id}`,
        label: agentPickerLabel({ name: agent.name, ownerUserId: agent.owner_user_id ?? agent.created_by, ownerName: agent.owner_name, viewerId: userId }),
        group: own ? "Your assistants" : "Other members",
        avatar: { name: agent.name, url: agent.avatar_url, seed: agent.id },
      }
    }),
  ]

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (locked("Creating a task")) return
    setBusy(true)
    setError(null)
    try {
      const created = await serverSend<{ id?: string; pending_approval?: boolean }>("POST", `/workspaces/${workspaceId}/tasks`, {
        title,
        brief,
        acceptance_criteria: acceptance || null,
        priority: Number(priority),
        agent_id: route.startsWith("agent:") ? route.slice(6) : null,
        for_human: route === "human",
        requires_review: requiresReview,
        return_format: returnFormat,
        document_ids: documents,
        source_loop_run_id: sourceRun,
      })
      await qc.invalidateQueries({ queryKey: ["tasks"] })
      await qc.invalidateQueries({ queryKey: ["task-requests"] })
      if (created.pending_approval) {
        navigate(paths.inbox)
        return
      }
      navigate(paths.task(created.id ?? ""))
    } catch (createError) {
      setError((createError as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="mx-auto max-w-2xl space-y-3">
      <PageHeader title="New task" description={sourceRun ? "Filled from a loop result. Pick who does it, and the return format. You can edit the text." : "Write it so an assistant that has never seen this business can do the work."} />
      <Field label="Title">
        <Input value={title} onChange={(event) => setTitle(event.target.value)} required />
      </Field>
      <Field label="Brief">
        <Textarea value={brief} onChange={(event) => setBrief(event.target.value)} required />
      </Field>
      <Field label="Acceptance" hint="Optional. How you or a reviewer will know it is done.">
        <Textarea value={acceptance} onChange={(event) => setAcceptance(event.target.value)} />
      </Field>
      <Field label="Return format" hint={RESPONSE_TYPES.find((type) => type.id === returnFormat)?.blurb}>
        <Select
          value={returnFormat}
          onValueChange={(value) => setReturnFormat(isResponseType(value) ? value : "brief")}
          options={RESPONSE_TYPES.map((type) => ({ value: type.id, label: type.label }))}
        />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Route to">
          <Select value={route} onValueChange={setRoute} options={routeOptions} />
        </Field>
        <Field label="Priority">
          <Select
            value={priority}
            onValueChange={setPriority}
            options={[
              { value: "1", label: "P1 · Urgent" },
              { value: "2", label: "P2 · High" },
              { value: "3", label: "P3 · Normal" },
              { value: "4", label: "P4 · Low" },
              { value: "5", label: "P5 · Lowest" },
            ]}
          />
        </Field>
      </div>
      <label className="flex min-h-11 items-start gap-3 rounded-md border px-3 py-3 text-sm">
        <input type="checkbox" className="mt-0.5 size-4" checked={requiresReview} onChange={(event) => setRequiresReview(event.target.checked)} />
        <span>
          <span className="font-medium">Needs reviewing</span>
          <span className="mt-1 block text-muted-foreground">The result waits on the Tasks board. It is done only after you review it. You can send it back with a note.</span>
        </span>
      </label>
      <DocumentPicker selected={documents} onChange={setDocuments} />
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <Button type="submit" className="w-full sm:w-auto" disabled={busy}>
        {busy ? "Creating…" : "Create task"}
      </Button>
    </form>
  )
}
