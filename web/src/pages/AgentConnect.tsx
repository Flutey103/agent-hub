import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useMemo, useState } from "react"
import { Link, useParams } from "react-router-dom"
import { toast } from "sonner"
import { productName } from "../../../shared/brand"
import { connectorFor } from "../../../shared/connectors"
import {
  chatgptPrefillUrl,
  chatgptSchedulePrompt,
  chatgptWatchPrompt,
  claudePrefillUrl,
  claudeSchedulePrompt,
  grokBotRoutinePrompt,
  grokWebhookPrompt,
  type WakeStatus,
} from "../../../shared/wake-guide"
import { Button } from "@/components/ui/button"
import { Field, Input } from "@/components/ui/input"
import { ErrorText, LoadingBlock, PageHeader } from "@/components/ui-bits"
import { serverPost, serverSend } from "@/lib/api"
import { useAgents } from "@/lib/queries"
import { SERVER_URL } from "@/lib/supabase"
import { usePreviewLock } from "@/lib/task-actions"
import { usePageTitle } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

const KINDS = ["chatgpt", "grok-bot", "claude", "grok"] as const
type ConnectKind = (typeof KINDS)[number]

function mcpEndpoint() {
  if (SERVER_URL) return `${SERVER_URL.replace(/\/$/, "")}/mcp`
  if (typeof window !== "undefined") return `${window.location.origin}/mcp`
  return "/mcp"
}

function isKind(value: string | undefined): value is ConnectKind {
  return Boolean(value && (KINDS as readonly string[]).includes(value))
}

export default function AgentConnectPage() {
  const { kind } = useParams()
  const paths = usePaths()
  const { workspaceId, demo } = useWorkspace()
  const agents = useAgents()
  const locked = usePreviewLock()
  const qc = useQueryClient()
  const endpoint = mcpEndpoint()
  const [copied, setCopied] = useState<string | null>(null)
  const [url, setUrl] = useState("")
  const [secret, setSecret] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  usePageTitle(`Connect — ${productName}`)

  const match = useMemo(() => {
    if (!isKind(kind)) return null
    return (agents.data ?? []).find((agent) => connectorFor(agent) === kind && agent.is_active) ?? null
  }, [agents.data, kind])

  const status = useQuery({
    queryKey: ["wake", workspaceId, match?.id, demo],
    enabled: Boolean(match) && !demo,
    refetchInterval: 4000,
    queryFn: () => serverSend<WakeStatus>("GET", `/workspaces/${workspaceId}/agents/${match!.id}/wake`),
  })

  if (!isKind(kind)) return <p className="text-sm text-muted-foreground">That connection flow is not available.</p>
  if (agents.isLoading) return <LoadingBlock />
  if (agents.error) return <ErrorText message={agents.error.message} />

  const live: WakeStatus = demo
    ? {
        mode: kind === "chatgpt" ? "mcp_events" : kind === "claude" ? "schedule" : null,
        connected: Boolean(match),
        listening: false,
        webhook_configured: false,
        last_delivery_at: null,
        last_delivery_status: null,
        last_error: null,
        subscription_expires_at: null,
      }
    : status.data ?? {
        mode: null,
        connected: Boolean(match),
        listening: false,
        webhook_configured: false,
        last_delivery_at: null,
        last_delivery_status: null,
        last_error: null,
        subscription_expires_at: null,
      }

  async function copy(label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(label)
      window.setTimeout(() => setCopied(null), 1500)
    } catch {
      toast.error("Could not copy")
    }
  }

  async function saveWebhook(kindName: "bearer" | "standard") {
    if (!match) return
    if (locked("Saving a webhook")) return
    setBusy(true)
    setError(null)
    try {
      await serverPost(`/workspaces/${workspaceId}/agents/${match.id}/wake/webhook`, { url, secret, kind: kindName })
      setSecret("")
      await qc.invalidateQueries({ queryKey: ["wake"] })
      toast("Webhook saved")
    } catch (saveError) {
      setError((saveError as Error).message)
    }
    setBusy(false)
  }

  async function testWebhook() {
    if (!match) return
    if (locked("Sending a test")) return
    setBusy(true)
    setError(null)
    try {
      const result = await serverPost<{ ok: boolean; status: number }>(`/workspaces/${workspaceId}/agents/${match.id}/wake/test`)
      toast(result.ok ? "The routine accepted the test" : "The routine did not accept the test")
      await qc.invalidateQueries({ queryKey: ["wake"] })
    } catch (testError) {
      setError((testError as Error).message)
    }
    setBusy(false)
  }

  const agentName = match?.name ?? (kind === "chatgpt" ? "ChatGPT" : kind === "grok-bot" ? "Grok Bot" : kind === "claude" ? "Claude" : "Grok")

  return (
    <div className="space-y-4 pb-16">
      <Link to={paths.agents} className="inline-flex min-h-11 items-center text-sm text-muted-foreground">
        Agents
      </Link>
      {kind === "chatgpt" ? (
        <ChatGptFlow
          endpoint={endpoint}
          agentName={agentName}
          connected={live.connected}
          listening={live.listening}
          copied={copied}
          onCopy={copy}
        />
      ) : null}
      {kind === "grok-bot" ? (
        <GrokBotFlow
          endpoint={endpoint}
          agentName={agentName}
          connected={live.connected}
          webhookConfigured={live.webhook_configured}
          url={url}
          secret={secret}
          busy={busy}
          error={error}
          copied={copied}
          demo={demo}
          onUrl={setUrl}
          onSecret={setSecret}
          onCopy={copy}
          onSave={() => void saveWebhook("bearer")}
          onTest={() => void testWebhook()}
        />
      ) : null}
      {kind === "claude" ? <ClaudeFlow endpoint={endpoint} agentName={agentName} copied={copied} onCopy={copy} /> : null}
      {kind === "grok" ? (
        <GrokFlow
          endpoint={endpoint}
          agentName={agentName}
          connected={live.connected}
          webhookConfigured={live.webhook_configured}
          url={url}
          secret={secret}
          busy={busy}
          error={error}
          copied={copied}
          demo={demo}
          onUrl={setUrl}
          onSecret={setSecret}
          onCopy={copy}
          onSave={() => void saveWebhook("standard")}
          onTest={() => void testWebhook()}
        />
      ) : null}
    </div>
  )
}

function CopyRow({ label, value, copied, onCopy }: { label: string; value: string; copied: string | null; onCopy: (label: string, text: string) => Promise<void> }) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      <code className="min-w-0 flex-1 overflow-wrap-anywhere rounded-md bg-muted px-3 py-3 text-sm">{value}</code>
      <Button className="w-full sm:w-auto" variant="outline" onClick={() => void onCopy(label, value)}>
        {copied === label ? "Copied" : "Copy"}
      </Button>
    </div>
  )
}

function PromptBlock({ title, prompt, copied, onCopy, href, hrefLabel }: { title: string; prompt: string; copied: string | null; onCopy: (label: string, text: string) => Promise<void>; href?: string; hrefLabel?: string }) {
  return (
    <div className="rounded-lg border p-3">
      <div className="mb-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h3 className="text-sm font-medium">{title}</h3>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="button" variant="outline" className="w-full sm:w-auto" onClick={() => void onCopy(title, prompt)}>
            {copied === title ? "Copied" : "Copy prompt"}
          </Button>
          {href ? (
            <Button asChild className="w-full sm:w-auto">
              <a href={href} target="_blank" rel="noreferrer">
                {hrefLabel ?? "Open with prompt"}
              </a>
            </Button>
          ) : null}
        </div>
      </div>
      <pre className="overflow-auto whitespace-pre-wrap text-sm">{prompt}</pre>
    </div>
  )
}

function StatusLine({ connected, listening, webhook }: { connected: boolean; listening?: boolean; webhook?: boolean }) {
  const label = listening ? "Listening for tasks" : webhook ? "Webhook saved" : connected ? "Connected" : "Not connected yet"
  const tone = listening || webhook ? "border-emerald-300 bg-emerald-50 text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-100" : "text-muted-foreground"
  return <p className={`rounded-md border px-3 py-2 text-sm ${tone}`}>{label}</p>
}

function ChatGptFlow({
  endpoint,
  agentName,
  connected,
  listening,
  copied,
  onCopy,
}: {
  endpoint: string
  agentName: string
  connected: boolean
  listening: boolean
  copied: string | null
  onCopy: (label: string, text: string) => Promise<void>
}) {
  const prompt = chatgptWatchPrompt(agentName)
  const fallback = chatgptSchedulePrompt(agentName)
  return (
    <>
      <PageHeader title="Connect my ChatGPT agent" description="Connect ChatGPT, then ask it to start work when Agent Hub has a new task. This needs a ChatGPT chat that runs in the cloud." />
      <StatusLine connected={connected} listening={listening} />
      <ol className="list-decimal space-y-2 pl-5 text-sm">
        <li>On the ChatGPT website, open Plugins, select +, then Add custom MCP server.</li>
        <li>Paste the MCP URL, accept the warning, and create the plugin. Sign in if ChatGPT asks.</li>
        <li>Install the plugin, start a new chat, and type @ to choose it. On the web, that chat runs in the cloud. On desktop, Work Cloud needs to be on.</li>
        <li>Paste the watch prompt so ChatGPT starts when Agent Hub has new work.</li>
      </ol>
      <CopyRow label="mcp" value={endpoint} copied={copied} onCopy={onCopy} />
      <PromptBlock title="Watch prompt" prompt={prompt} copied={copied} onCopy={onCopy} href={chatgptPrefillUrl(prompt)} hrefLabel="Open ChatGPT with this prompt" />
      <section className="space-y-2 rounded-lg border p-3">
        <h2 className="text-sm font-medium">If events are not available</h2>
        <p className="text-sm text-muted-foreground">
          ChatGPT can only listen for new work in a chat that runs in the cloud, and your workspace may limit plugins or event-triggered tasks. If this chat cannot listen, ask ChatGPT to create a scheduled task that runs every hour instead.
        </p>
        <PromptBlock title="Scheduled fallback" prompt={fallback} copied={copied} onCopy={onCopy} href={chatgptPrefillUrl(fallback)} hrefLabel="Open ChatGPT with the fallback" />
      </section>
    </>
  )
}

function GrokBotFlow({
  endpoint,
  agentName,
  connected,
  webhookConfigured,
  url,
  secret,
  busy,
  error,
  copied,
  demo,
  onUrl,
  onSecret,
  onCopy,
  onSave,
  onTest,
}: {
  endpoint: string
  agentName: string
  connected: boolean
  webhookConfigured: boolean
  url: string
  secret: string
  busy: boolean
  error: string | null
  copied: string | null
  demo: boolean
  onUrl: (value: string) => void
  onSecret: (value: string) => void
  onCopy: (label: string, text: string) => Promise<void>
  onSave: () => void
  onTest: () => void
}) {
  const prompt = grokBotRoutinePrompt(agentName)
  return (
    <>
      <PageHeader title="Connect my Grok Bot agent" description="Connect Grok Bot, then let Agent Hub start it when there is new work." />
      <StatusLine connected={connected} webhook={webhookConfigured} />
      <ol className="list-decimal space-y-2 pl-5 text-sm">
        <li>In the Grok Bot desktop app, open Connect apps and choose Add a custom connector. You can also ask the Bot to add the MCP URL.</li>
        <li>Give it a name, choose Remote HTTPS, paste the MCP URL, and choose Add plugin. Sign in if Grok Bot asks.</li>
        <li>Paste the routine prompt so the Bot creates a routine that starts when Agent Hub sends a webhook.</li>
        <li>Open the routine, copy the webhook URL and key, and paste them below.</li>
        <li>Send a test. If the Bot accepts it, Agent Hub can wake it when work is ready.</li>
      </ol>
      <CopyRow label="mcp" value={endpoint} copied={copied} onCopy={onCopy} />
      <PromptBlock title="Routine prompt" prompt={prompt} copied={copied} onCopy={onCopy} />
      <section className="space-y-3 rounded-lg border p-3">
        <h2 className="text-sm font-medium">Routine webhook</h2>
        <Field label="Webhook URL">
          <Input value={url} onChange={(event) => onUrl(event.target.value)} placeholder="https://" autoComplete="off" />
        </Field>
        <Field label="Webhook key" hint="Stored encrypted. It is never shown again.">
          <Input type="password" value={secret} onChange={(event) => onSecret(event.target.value)} autoComplete="off" />
        </Field>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <div className="grid gap-2 sm:grid-cols-2">
          <Button className="w-full" disabled={busy || demo || !connected} onClick={onSave}>
            Save webhook
          </Button>
          <Button className="w-full" variant="outline" disabled={busy || demo || !webhookConfigured} onClick={onTest}>
            Send a test
          </Button>
        </div>
        {demo ? <p className="text-xs text-muted-foreground">Sample workspace. Saving a webhook needs a signed-in workspace.</p> : null}
        {!connected && !demo ? <p className="text-xs text-muted-foreground">Connect the assistant first. This page notices when it appears on Agents.</p> : null}
      </section>
    </>
  )
}

function ClaudeFlow({ endpoint, agentName, copied, onCopy }: { endpoint: string; agentName: string; copied: string | null; onCopy: (label: string, text: string) => Promise<void> }) {
  const prompt = claudeSchedulePrompt(agentName)
  return (
    <>
      <PageHeader title="Connect Claude" description="Connect Claude, then ask it to check Agent Hub every hour. Claude does not get a wake-up when work arrives." />
      <ol className="list-decimal space-y-2 pl-5 text-sm">
        <li>On claude.ai, open the connectors page. On Pro or Max, click + Add, then Add custom connector. On Team or Enterprise, an owner adds it in Organization settings, then Connectors.</li>
        <li>Paste the MCP URL, continue, and sign in when asked.</li>
        <li>In a chat, enable the connector from + and Connectors.</li>
        <li>Paste the prompt and ask Claude to create a scheduled task that runs every hour. You can also open Scheduled in the sidebar, or claude.ai/scheduled-task, and create the task there.</li>
        <li>Run the task once now.</li>
      </ol>
      <CopyRow label="mcp" value={endpoint} copied={copied} onCopy={onCopy} />
      <PromptBlock title="Scheduled check-in prompt" prompt={prompt} copied={copied} onCopy={onCopy} href={claudePrefillUrl(prompt)} hrefLabel="Open Claude with this prompt" />
    </>
  )
}

function GrokFlow({
  endpoint,
  agentName,
  connected,
  webhookConfigured,
  url,
  secret,
  busy,
  error,
  copied,
  demo,
  onUrl,
  onSecret,
  onCopy,
  onSave,
  onTest,
}: {
  endpoint: string
  agentName: string
  connected: boolean
  webhookConfigured: boolean
  url: string
  secret: string
  busy: boolean
  error: string | null
  copied: string | null
  demo: boolean
  onUrl: (value: string) => void
  onSecret: (value: string) => void
  onCopy: (label: string, text: string) => Promise<void>
  onSave: () => void
  onTest: () => void
}) {
  const prompt = grokWebhookPrompt(agentName)
  return (
    <>
      <PageHeader title="Connect Grok" description="Add the MCP URL as a custom connector on grok.com. A webhook is optional if you want Agent Hub to start the automation." />
      <StatusLine connected={connected} webhook={webhookConfigured} />
      <ol className="list-decimal space-y-2 pl-5 text-sm">
        <li>On grok.com, add the MCP URL as a custom connector.</li>
        <li>Approve the connector if the browser asks.</li>
        <li>Optional: create an automation with a Webhook trigger, then paste the endpoint and signing secret below.</li>
      </ol>
      <CopyRow label="mcp" value={endpoint} copied={copied} onCopy={onCopy} />
      <PromptBlock title="Automation prompt" prompt={prompt} copied={copied} onCopy={onCopy} />
      <section className="space-y-3 rounded-lg border p-3">
        <h2 className="text-sm font-medium">Optional webhook</h2>
        <Field label="Webhook URL">
          <Input value={url} onChange={(event) => onUrl(event.target.value)} placeholder="https://" autoComplete="off" />
        </Field>
        <Field label="Signing secret" hint="Shown once by Grok. Stored encrypted.">
          <Input type="password" value={secret} onChange={(event) => onSecret(event.target.value)} autoComplete="off" />
        </Field>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <div className="grid gap-2 sm:grid-cols-2">
          <Button className="w-full" disabled={busy || demo || !connected} onClick={onSave}>
            Save webhook
          </Button>
          <Button className="w-full" variant="outline" disabled={busy || demo || !webhookConfigured} onClick={onTest}>
            Send a test
          </Button>
        </div>
      </section>
    </>
  )
}
