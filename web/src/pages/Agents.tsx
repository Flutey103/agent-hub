import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useMemo, useState, type FormEvent } from "react"
import { Link } from "react-router-dom"
import { AgentAvatar } from "@/components/agent-avatar"
import { AgentCapabilities } from "@/components/agent-capabilities"
import { ConnectorCards } from "@/components/connector-cards"
import { DeleteIconButton } from "@/components/delete-icon-button"
import { AvatarUpload } from "@/components/avatar-upload"
import { toast } from "sonner"
import { productName } from "../../../shared/brand"
import { CONNECTOR_CARDS, connectorFor } from "../../../shared/connectors"
import { CAPABILITY_PRESETS } from "@/lib/capabilities"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { Button } from "@/components/ui/button"
import { Field, Input } from "@/components/ui/input"
import { Select } from "@/components/ui/menu"
import { ErrorText, LoadingBlock, PageHeader } from "@/components/ui-bits"
import { serverPost, serverSend } from "@/lib/api"
import type { SelfTaskId } from "../../../shared/capability-report"
import { useActivity, useAgentCheckIns, useAgents, useCapabilitySnapshots, useLoopSteps, useLoops, useServiceEvents, useSystemTasks, useToolCalls } from "@/lib/queries"
import { SERVER_URL, supabase } from "@/lib/supabase"
import { usePreviewLock } from "@/lib/task-actions"
import { loadMismatch } from "../../../shared/analytics"
import { cadenceHours, serviceSuggestion, serviceWindow } from "../../../shared/service-flag"
import { checkInLabel, checkInSummary, hasCheckInSchedule, lastSeenLabel } from "@/lib/check-in"
import { usualCheckIn } from "../../../shared/usual-check-in"
import { demoPendingAssistants } from "@/lib/demo-data"
import { timeAgo, type Agent, type ToolCall } from "@/lib/types"
import { usePageTitle } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

function mcpEndpoint() {
  if (SERVER_URL) return `${SERVER_URL.replace(/\/$/, "")}/mcp`
  if (typeof window !== "undefined") return `${window.location.origin}/mcp`
  return "/mcp"
}

function spark(calls: ToolCall[], agentId: string) {
  const days = Array.from({ length: 30 }, (_, index) => {
    const date = new Date()
    date.setHours(0, 0, 0, 0)
    date.setDate(date.getDate() - (29 - index))
    return { key: date.toISOString().slice(0, 10), count: 0 }
  })
  for (const call of calls) {
    if (call.agent_id !== agentId) continue
    const bucket = days.find((day) => day.key === call.created_at.slice(0, 10))
    if (bucket) bucket.count += 1
  }
  const max = Math.max(1, ...days.map((day) => day.count))
  return days.map((day) => ({ ...day, height: day.count === 0 ? 8 : Math.round((day.count / max) * 100) }))
}

export default function AgentsPage() {
  usePageTitle(`Agents — ${productName}`)
  const { workspaceId, workspace, demo, userId } = useWorkspace()
  const paths = usePaths()
  const qc = useQueryClient()
  const locked = usePreviewLock()
  const agents = useAgents()
  const pendingAccess = useQuery({
    queryKey: ["agent-access", workspaceId, demo],
    queryFn: async () => {
      if (demo) return demoPendingAssistants
      const { data, error: accessError } = await supabase
        .from("agent_workspace_access")
        .select("id, agent_identities(name)")
        .eq("workspace_id", workspaceId)
        .eq("status", "pending")
      if (accessError) throw new Error(accessError.message)
      return ((data ?? []) as { id: string; agent_identities: { name: string } | { name: string }[] | null }[]).map((row) => {
        const identity = Array.isArray(row.agent_identities) ? row.agent_identities[0] : row.agent_identities
        return { id: row.id, name: identity?.name ?? "Assistant" }
      })
    },
  })
  const catalogues = useCapabilitySnapshots()
  const systemTasks = useSystemTasks()
  const calls = useToolCalls()
  const checkIns = useAgentCheckIns()
  const activity = useActivity(80)
  const endpoint = mcpEndpoint()
  const [copied, setCopied] = useState(false)
  const [name, setName] = useState("")
  const [provider, setProvider] = useState("other")
  const [mode, setMode] = useState("connected")
  const [preset, setPreset] = useState("all")
  const [extra, setExtra] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [issued, setIssued] = useState<{ name: string; apiKey: string } | null>(null)
  const [profile, setProfile] = useState<Agent | null>(null)
  const [revoke, setRevoke] = useState<Agent | null>(null)
  const [removeAgent, setRemoveAgent] = useState<Agent | null>(null)
  const canAdmin = workspace.role === "owner" || workspace.role === "admin"
  const canBackfill = canAdmin

  async function approveAccess(accessId: string) {
    if (locked("Approving")) return
    setError(null)
    try {
      await serverSend("POST", `/workspaces/${workspaceId}/agent-access/${accessId}/approve`)
      await qc.invalidateQueries({ queryKey: ["agent-access"] })
      await qc.invalidateQueries({ queryKey: ["agents"] })
      toast("Approved. This assistant can use this workspace.")
    } catch (approveError) {
      setError((approveError as Error).message)
    }
  }

  async function disconnect(agent: Agent) {
    if (locked("Disconnecting from the product")) return
    setError(null)
    try {
      await serverSend("POST", `/workspaces/${workspaceId}/agents/${agent.id}/disconnect`)
      setProfile(null)
      await qc.invalidateQueries({ queryKey: ["agents"] })
      await qc.invalidateQueries({ queryKey: ["agent-access"] })
      toast("Disconnected from the product")
    } catch (disconnectError) {
      setError((disconnectError as Error).message)
    }
  }

  async function copy(text: string) {
    await navigator.clipboard.writeText(text)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  async function createKey(event: FormEvent) {
    event.preventDefault()
    if (locked("Creating a key")) return
    setBusy(true)
    setError(null)
    try {
      const created = await serverSend<{ agent: { name: string }; api_key: string }>("POST", `/workspaces/${workspaceId}/api-keys`, {
        name,
        provider,
        mode,
        preset,
        capabilities: extra.split(",").map((item) => item.trim()).filter(Boolean),
      })
      setIssued({ name: created.agent.name, apiKey: created.api_key })
      setName("")
      await qc.invalidateQueries({ queryKey: ["agents"] })
    } catch (createError) {
      setError((createError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function confirmRevoke() {
    if (!revoke) return
    if (locked("Revoking a key")) return
    setError(null)
    try {
      await serverSend("DELETE", `/workspaces/${workspaceId}/api-keys/${revoke.id}`)
      await qc.invalidateQueries({ queryKey: ["agents"] })
      setRevoke(null)
      setProfile(null)
      toast("Key revoked")
    } catch (revokeError) {
      setError((revokeError as Error).message)
    }
  }

  async function setActive(agent: Agent, isActive: boolean) {
    if (locked(isActive ? "Reactivating" : "Deactivating")) return
    try {
      await serverSend("POST", `/workspaces/${workspaceId}/agents/${agent.id}/settings`, { is_active: isActive })
    } catch (updateError) {
      setError((updateError as Error).message)
      return
    }
    await qc.invalidateQueries({ queryKey: ["agents"] })
  }

  async function confirmDeleteAgent() {
    if (!removeAgent) return
    if (locked("Deleting an assistant")) return
    const target = removeAgent
    const snapshot = qc.getQueryData<Agent[]>(["agents", workspaceId, demo])
    qc.setQueryData<Agent[]>(["agents", workspaceId, demo], (current) => current?.filter((item) => item.id !== target.id))
    setProfile(null)
    setRemoveAgent(null)
    try {
      await serverSend("DELETE", `/workspaces/${workspaceId}/agents/${target.id}`)
      toast("Assistant deleted")
    } catch (deleteError) {
      qc.setQueryData(["agents", workspaceId, demo], snapshot)
      setError((deleteError as Error).message)
    }
  }

  async function askForAvatar(agent: Agent) {
    if (locked("Asking for an avatar")) return
    setError(null)
    try {
      const created = await serverSend<{ already_open: boolean }>("POST", `/workspaces/${workspaceId}/agents/${agent.id}/avatar-task`)
      toast(created.already_open ? "That task is already waiting" : "Task created. They'll see it on their next check-in.")
    } catch (askError) {
      setError((askError as Error).message)
    }
  }

  async function refreshIcons() {
    if (locked("Refreshing icons")) return
    setError(null)
    try {
      const result = await serverSend<{ updated: number; failed: number; remaining: number }>("POST", `/workspaces/${workspaceId}/avatars/backfill`)
      await qc.invalidateQueries({ queryKey: ["agents"] })
      const failed = result.failed ? ` ${result.failed} could not be fetched.` : ""
      const remaining = result.remaining ? ` ${result.remaining} still to do — run it again.` : ""
      toast(`Updated ${result.updated} ${result.updated === 1 ? "icon" : "icons"}.${failed}${remaining}`)
    } catch (refreshError) {
      setError((refreshError as Error).message)
    }
  }

  if (agents.isLoading) return <LoadingBlock />
  if (agents.error) return <ErrorText message={agents.error.message} />
  const rows = agents.data ?? []
  const liveProfile = rows.find((agent) => agent.id === profile?.id) ?? profile

  return (
    <div className="space-y-4">
      <PageHeader
        title="Agents"
        description="Connect a chat assistant with the MCP URL, or issue a revocable API key."
        actions={
          canBackfill ? (
            <Button variant="outline" onClick={() => void refreshIcons()}>
              Refresh missing icons
            </Button>
          ) : null
        }
      />
      {(pendingAccess.data ?? []).length > 0 ? (
        <section className="space-y-3 rounded-lg border p-4">
          <h2 className="font-medium">Waiting for approval</h2>
          <p className="text-sm text-muted-foreground">
            Connected to the product, not approved in this workspace. Other members cannot see them until an owner or admin approves.
          </p>
          <ul className="space-y-2">
            {(pendingAccess.data ?? []).map((item) => (
              <li key={item.id} className="flex flex-col gap-3 rounded-md border p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="font-medium">{item.name}</p>
                  <p className="text-sm text-muted-foreground">Connected to the product · Not approved in this workspace</p>
                </div>
                {canAdmin ? (
                  <Button className="w-full sm:w-auto" onClick={() => void approveAccess(item.id)}>
                    Approve
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {pendingAccess.error ? <ErrorText message={pendingAccess.error.message} /> : null}

      <section className="space-y-3 rounded-lg border p-4">
        <h2 className="font-medium">MCP URL</h2>
        <p className="text-sm text-muted-foreground">Paste this into the client. You'll approve the assistant and choose the workspace.</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <code className="min-w-0 flex-1 overflow-wrap-anywhere rounded-md bg-muted px-3 py-3 text-sm">{endpoint}</code>
          <Button className="w-full sm:w-auto" onClick={() => void copy(endpoint)}>
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
        <ConnectorCards agents={rows} onOpen={setProfile} />
      </section>

      <section className="space-y-3 rounded-lg border p-4">
        <h2 className="font-medium">API keys</h2>
        <p className="text-sm text-muted-foreground">A key is shown once and stored only as a hash. Revoking it stops that key immediately. The key belongs to the product connection, not one workspace.</p>
        {canAdmin ? (
        <form className="grid gap-2 sm:grid-cols-2" onSubmit={createKey}>
          <Field label="Name">
            <Input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} />
          </Field>
          <Field label="Provider">
            <Select value={provider} onValueChange={setProvider} options={[{ value: "anthropic", label: "Anthropic" }, { value: "openai", label: "OpenAI" }, { value: "xai", label: "xAI" }, { value: "other", label: "Other" }]} />
          </Field>
          <Field label="Mode">
            <Select value={mode} onValueChange={setMode} options={[{ value: "connected", label: "Connected" }, { value: "headless", label: "Headless" }]} />
          </Field>
          <Field label="Capabilities">
            <Select value={preset} onValueChange={setPreset} options={CAPABILITY_PRESETS.map((item) => ({ value: item.id, label: item.label }))} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Extra capabilities" hint="Optional, comma separated">
              <Input value={extra} onChange={(event) => setExtra(event.target.value)} />
            </Field>
          </div>
          <Button type="submit" className="sm:col-span-2 sm:w-fit" disabled={busy}>
            {busy ? "Creating…" : "Create API key"}
          </Button>
        </form>
        ) : (
          <p className="text-sm text-muted-foreground">Only an owner or admin can add an assistant to this workspace.</p>
        )}
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {issued ? (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950/40">
            <p className="font-medium">Key for {issued.name}</p>
            <p className="mt-1 text-muted-foreground">Copy it now. It will not be shown again.</p>
            <code className="mt-2 block overflow-wrap-anywhere rounded bg-background px-2 py-2">{issued.apiKey}</code>
            <Button className="mt-2" variant="outline" onClick={() => void navigator.clipboard.writeText(issued.apiKey)}>
              Copy key
            </Button>
          </div>
        ) : null}
      </section>

      <ResponsiveDialog open={Boolean(liveProfile)} onOpenChange={(open) => !open && setProfile(null)} title={liveProfile?.name ?? "Assistant"} description="Status, capabilities and recent actions.">
        {liveProfile ? (
          <AgentProfile
            key={liveProfile.id}
            agent={liveProfile}
            snapshots={catalogues.data ?? []}
            pending={systemTasks.data ?? []}
            calls={calls.data ?? []}
            activity={activity.data ?? []}
            checkIns={(checkIns.data ?? []).filter((row) => row.agent_id === liveProfile.id).map((row) => row.checked_in_at)}
            onRevoke={() => setRevoke(liveProfile)}
            onToggle={() => void setActive(liveProfile, !liveProfile.is_active)}
            onDisconnect={liveProfile.identity_id && (canAdmin || liveProfile.created_by === userId) ? () => void disconnect(liveProfile) : undefined}
            onAsk={() => void askForAvatar(liveProfile)}
            canDelete={!liveProfile.is_active && canAdmin}
            onDelete={() => setRemoveAgent(liveProfile)}
          />
        ) : null}
      </ResponsiveDialog>
      <ResponsiveDialog
        open={Boolean(removeAgent)}
        onOpenChange={(open) => !open && setRemoveAgent(null)}
        title="Delete this assistant?"
        description="Tasks it is holding return to the queue. History stays, without its name. Its API key and sign-in stop working."
      >
        <Button variant="destructive" className="w-full" onClick={() => void confirmDeleteAgent()}>
          Delete assistant
        </Button>
      </ResponsiveDialog>
      <ResponsiveDialog open={Boolean(revoke)} onOpenChange={(open) => !open && setRevoke(null)} title="Revoke API key?" description="The assistant will have to be given a new key.">
        <Button variant="destructive" className="w-full" onClick={() => void confirmRevoke()}>
          Revoke key
        </Button>
      </ResponsiveDialog>
    </div>
  )
}

function AgentProfile({
  agent,
  snapshots,
  pending,
  calls,
  activity,
  checkIns,
  onRevoke,
  onToggle,
  onAsk,
  canDelete,
  onDelete,
  onDisconnect,
}: {
  agent: Agent
  snapshots: { id: string; agent_id: string; payload: import("../../../shared/capability-report").CapabilityReport; created_at: string }[]
  pending: { id: string; assignee_agent_id: string; system_kind: SelfTaskId; status: string; title: string }[]
  calls: ToolCall[]
  activity: { id: number; agent_id: string | null; event: string; created_at: string }[]
  checkIns: string[]
  onRevoke: () => void
  onToggle: () => void
  onAsk: () => void
  canDelete: boolean
  onDelete: () => void
  onDisconnect?: () => void
}) {
  const { workspaceId } = useWorkspace()
  const paths = usePaths()
  const locked = usePreviewLock()
  const qc = useQueryClient()
  const service = useServiceEvents()
  const loopList = useLoops()
  const stepList = useLoopSteps()
  const [website, setWebsite] = useState(agent.website_url ?? "")
  const [imageUrl, setImageUrl] = useState(agent.oauth_client_id ? "" : (agent.logo_uri ?? ""))
  const [rename, setRename] = useState(agent.name)
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const bars = useMemo(() => spark(calls, agent.id), [calls, agent.id])
  const recent = activity.filter((row) => row.agent_id === agent.id).slice(0, 6)
  const pickup = checkInSummary(agent)
  const usual = usualCheckIn(checkIns, agent.last_check_in_at)
  const expected = hasCheckInSchedule(agent) ? `Expected: ${checkInLabel(agent)}${pickup.next ? `. Next check-in ${pickup.next}.` : "."}` : null
  const client = connectorFor({ ...agent, platform: snapshots.find((item) => item.agent_id === agent.id)?.payload.agent.platform })
  const setup = CONNECTOR_CARDS.find((card) => card.id === client)
  const flagged = serviceWindow(service.data ?? [], agent.id).flagged
  const miss = (service.data ?? []).find((event) => event.agent_id === agent.id && (event.kind === "skipped" || event.kind === "late"))
  const loop = (loopList.data ?? []).find((item) => item.id === miss?.loop_id)
  const suggestion = flagged
    ? serviceSuggestion({
        agentName: agent.name,
        agentHours: cadenceHours(agent.check_in_kind),
        loopName: loop?.name ?? null,
        loopHours: cadenceHours(loop?.schedule_kind, loop?.schedule_interval),
        overdue: pickup.overdue,
      }).body
    : null
  const advice = loadMismatch({
    agent,
    loops: loopList.data ?? [],
    steps: (stepList.data ?? []).map((step) => ({ loop_id: step.loop_id, position: step.position, kind: step.kind, agent_id: step.agent_id })),
  })

  async function saveName(event: FormEvent) {
    event.preventDefault()
    if (locked("Renaming")) return
    const next = rename.trim()
    if (!next || next === agent.name) return
    setBusy(true)
    setFormError(null)
    try {
      await serverSend("POST", `/workspaces/${workspaceId}/agents/${agent.id}/settings`, { name: next })
    } catch (updateError) {
      setBusy(false)
      setFormError((updateError as Error).message)
      return
    }
    setBusy(false)
    await qc.invalidateQueries({ queryKey: ["agents"] })
    toast("Name saved")
  }

  async function saveIcon(refresh: boolean) {
    if (locked(refresh ? "Refreshing the icon" : "Saving the icon")) return
    setBusy(true)
    setFormError(null)
    try {
      const body = refresh
        ? { refresh: true }
        : {
            website_url: website.trim(),
            ...(agent.oauth_client_id ? {} : { image_url: imageUrl.trim() }),
          }
      const saved = await serverSend<{ avatar_source?: string | null }>("POST", `/workspaces/${workspaceId}/agents/${agent.id}/avatar`, body)
      await qc.invalidateQueries({ queryKey: ["agents"] })
      toast(refresh ? "Icon refreshed" : saved.avatar_source === "upload" ? "Website saved. The uploaded image is unchanged." : "Icon saved")
    } catch (saveError) {
      setFormError((saveError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-start gap-3">
        <AgentAvatar name={agent.name} avatarUrl={agent.avatar_url} seed={agent.id} size="lg" />
        <div className="min-w-0 flex-1 text-sm text-muted-foreground">
          <p>{usual.label}</p>
          <p>{lastSeenLabel(agent.last_seen_at)}</p>
          {expected ? <p>{expected}</p> : null}
          <div className="mt-2 flex flex-wrap gap-1">
            <span className="rounded-full border px-2 py-0.5 text-xs">{agent.is_active ? "Connected" : "Deactivated"}</span>
            {agent.mode === "headless" ? <span className="rounded-full border px-2 py-0.5 text-xs">Headless</span> : null}
            {pickup.overdue ? <span className="rounded-full bg-amber-200 px-2 py-0.5 text-xs font-medium text-amber-950">Overdue</span> : null}
            {agent.oauth_client_id ? <span className="rounded-full border px-2 py-0.5 text-xs">OAuth</span> : null}
            {agent.has_api_key ? <span className="rounded-full border px-2 py-0.5 text-xs">API key</span> : null}
          </div>
        </div>
        {canDelete ? <DeleteIconButton label="Delete agent" onClick={onDelete} /> : null}
      </div>
      <form className="flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={(event) => void saveName(event)}>
        <div className="min-w-0 flex-1">
          <Field label="Name">
            <Input value={rename} onChange={(event) => setRename(event.target.value)} maxLength={80} required />
          </Field>
        </div>
        <Button type="submit" variant="outline" className="w-full sm:w-auto" disabled={busy || rename.trim() === agent.name}>
          Rename
        </Button>
      </form>
      {flagged ? (
        <p className="text-sm text-amber-800 dark:text-amber-200">
          <span className="mr-2 rounded-full bg-amber-200 px-2 py-0.5 text-xs font-medium text-amber-950">Missing loop runs</span>
          {suggestion}
        </p>
      ) : null}
      {advice ? (
        <p className="text-sm text-amber-800 dark:text-amber-200">
          <span className="mr-2 rounded-full bg-amber-200 px-2 py-0.5 text-xs font-medium text-amber-950">{advice.headline}</span>
          {advice.body}
        </p>
      ) : null}
      <div className="grid gap-2 sm:grid-cols-2">
        <Button variant="outline" asChild>
          <Link to={paths.checkIns(agent.id)}>Set up check-ins</Link>
        </Button>
        <Button variant="outline" asChild>
          <Link to={paths.agentAnalytics(agent.id)}>Analytics</Link>
        </Button>
      </div>
      <section className="space-y-2">
        <h3 className="text-sm font-medium">{setup ? `Reconnect ${setup.name}` : "Setup"}</h3>
        <ol className="list-decimal space-y-1 pl-4 text-sm text-muted-foreground">
          {(setup?.steps ?? ["Paste the MCP URL from this page into the client.", "Approve the assistant when the hub asks.", "It will show here after the first tool call."]).map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </section>
      <AgentCapabilities
        agent={agent}
        snapshots={snapshots}
        pending={pending}
        busy={busy ? "pending" : null}
        onIssue={(template) => {
          if (locked("Sending a self-task")) return
          setBusy(true)
          void serverPost(`/workspaces/${workspaceId}/agents/${agent.id}/self-tasks`, { template })
            .then(() => {
              toast("Waiting for the next check-in")
              return qc.invalidateQueries({ queryKey: ["system-tasks"] })
            })
            .catch((issueError: Error) => toast.error(issueError.message))
            .finally(() => setBusy(false))
        }}
      />
      <AvatarUpload agent={agent} />
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault()
          void saveIcon(false)
        }}
      >
        <Field label="Website" hint="We fetch this site's icon on the server. The browser never loads it from the other site.">
          <Input value={website} onChange={(event) => setWebsite(event.target.value)} placeholder="https://example.com" inputMode="url" maxLength={500} />
        </Field>
        {agent.oauth_client_id ? null : (
          <Field label="Icon URL" hint="Optional. An https image, if you already have one.">
            <Input value={imageUrl} onChange={(event) => setImageUrl(event.target.value)} placeholder="https://example.com/icon.png" inputMode="url" maxLength={2000} />
          </Field>
        )}
        {formError ? <p className="text-sm text-destructive">{formError}</p> : null}
        <div className="grid gap-2 sm:grid-cols-2">
          <Button type="submit" variant="outline" disabled={busy}>
            {busy ? "Saving…" : "Save icon"}
          </Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => void saveIcon(true)}>
            Refresh icon
          </Button>
        </div>
      </form>
      <div className="flex h-12 items-end gap-px" aria-hidden>
        {bars.map((bar) => (
          <span key={bar.key} className="min-w-0 flex-1 rounded-sm bg-foreground/70" style={{ height: `${bar.height}%` }} />
        ))}
      </div>
      <p className="text-xs text-muted-foreground">Tool calls, last 30 days</p>
      <div className="flex flex-wrap gap-1">
        {agent.capabilities.map((capability) => (
          <span key={capability} className="rounded-full border px-2 py-0.5 text-xs">
            {capability}
          </span>
        ))}
      </div>
      {agent.system_prompt ? <p className="text-sm text-muted-foreground">{agent.system_prompt}</p> : null}
      <ul className="space-y-1 text-sm">
        {recent.map((row) => (
          <li key={row.id} className="flex justify-between gap-2">
            <span>{row.event.replace(/_/g, " ")}</span>
            <span className="text-xs text-muted-foreground">{timeAgo(row.created_at)}</span>
          </li>
        ))}
        {recent.length === 0 ? <li className="text-muted-foreground">No actions recorded yet.</li> : null}
      </ul>
      <Button className="w-full" variant="outline" onClick={onAsk}>
        Ask agent to make its avatar
      </Button>
      <div className="grid gap-2 sm:grid-cols-2">
        <Button variant="outline" onClick={onToggle}>
          {agent.is_active ? "Deactivate in this workspace" : "Reactivate in this workspace"}
        </Button>
        {agent.has_api_key ? (
          <Button variant="destructive" onClick={onRevoke}>
            Revoke key
          </Button>
        ) : null}
      </div>
      {onDisconnect ? (
        <Button variant="destructive" className="w-full" onClick={onDisconnect}>
          Disconnect from product
        </Button>
      ) : null}
    </div>
  )
}
