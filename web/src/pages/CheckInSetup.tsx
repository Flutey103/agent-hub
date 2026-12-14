import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { Link, useParams } from "react-router-dom"
import { productName } from "../../../shared/brand"
import { CHECK_IN_TIMEZONE, checkInPrompt, type CheckInKind } from "../../../shared/check-in"
import { Button } from "@/components/ui/button"
import { Field, Input } from "@/components/ui/input"
import { ErrorText, LoadingBlock, PageHeader } from "@/components/ui-bits"
import { useAgents } from "@/lib/queries"
import { lastActivityLabel, lastCheckInLabel } from "@/lib/check-in"
import { cn, usePageTitle } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

const ZONES = ["Europe/London", "Europe/Paris", "UTC", "America/New_York", "America/Los_Angeles", "Asia/Tokyo", "Australia/Sydney"]
const TABS = [
  { id: "grok", label: "Grok" },
  { id: "chats", label: "Claude / ChatGPT" },
  { id: "cursor", label: "Cursor" },
  { id: "cron", label: "Cron / GitHub" },
  { id: "other", label: "Other" },
] as const

type TabId = (typeof TABS)[number]["id"]

export default function CheckInSetupPage() {
  const { id } = useParams()
  const paths = usePaths()
  const { demo } = useWorkspace()
  const qc = useQueryClient()
  const agents = useAgents()
  const agent = (agents.data ?? []).find((item) => item.id === id)
  usePageTitle(`Check-ins — ${productName}`)
  const [kind, setKind] = useState<CheckInKind>(agent?.check_in_kind ?? "daily")
  const [time, setTime] = useState(agent?.check_in_time ?? "09:00")
  const [timezone, setTimezone] = useState(agent?.check_in_timezone || CHECK_IN_TIMEZONE)
  const [cron, setCron] = useState(agent?.check_in_cron ?? "0 9 * * 1-5")
  const [tab, setTab] = useState<TabId>("grok")
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!agent?.check_in_kind) return
    setKind(agent.check_in_kind)
    setTime(agent.check_in_time ?? "09:00")
    setTimezone(agent.check_in_timezone || CHECK_IN_TIMEZONE)
    if (agent.check_in_cron) setCron(agent.check_in_cron)
  }, [agent?.check_in_kind, agent?.check_in_time, agent?.check_in_timezone, agent?.check_in_cron])

  useEffect(() => {
    if (demo || !agent || agent.last_check_in_at) return
    const timer = window.setInterval(() => void qc.invalidateQueries({ queryKey: ["agents"] }), 4000)
    return () => window.clearInterval(timer)
  }, [agent, demo, qc])

  if (agents.isLoading) return <LoadingBlock />
  if (agents.error) return <ErrorText message={agents.error.message} />
  if (!agent) return <p className="text-sm text-muted-foreground">Assistant not found.</p>
  const current = agent

  const cadence = kind === "hourly" ? "hourly" : kind === "daily" ? `daily at ${time} ${timezone}` : kind === "weekdays" ? `on weekdays at ${time} ${timezone}` : `on the cron ${cron} (${timezone})`
  const prompt = checkInPrompt(cadence)
  const complete = Boolean(current.last_check_in_at)

  async function copyPrompt() {
    await navigator.clipboard.writeText(prompt)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div>
      <Link to={paths.agents} className="mb-3 inline-flex min-h-11 items-center text-sm text-muted-foreground">
        Agents
      </Link>
      <PageHeader
        title={`Check-in prompt for ${current.name}`}
        description={demo ? "Sample prompt. The routine lives in the assistant's own app." : `The schedule lives in ${current.name}'s own app. Agent Hub does not set it and does not require one. The choices below only draft the prompt you paste there.`}
      />
      <div className="space-y-4">
        <section className="space-y-3 rounded-lg border p-3">
          <Field label="Cadence for the prompt">
            <select className="h-11 w-full rounded-md border bg-background px-3 text-sm" value={kind} onChange={(event) => setKind(event.target.value as CheckInKind)}>
              <option value="hourly">Hourly</option>
              <option value="daily">Daily at a time</option>
              <option value="weekdays">Weekdays at a time</option>
              <option value="custom">Custom cron</option>
            </select>
          </Field>
          {kind === "daily" || kind === "weekdays" ? (
            <Field label="Time">
              <Input type="time" value={time} onChange={(event) => setTime(event.target.value)} />
            </Field>
          ) : null}
          {kind === "custom" ? (
            <Field label="Cron" hint="Five fields: minute hour day month weekday.">
              <Input value={cron} onChange={(event) => setCron(event.target.value)} spellCheck={false} />
            </Field>
          ) : null}
          <Field label="Timezone">
            <select className="h-11 w-full rounded-md border bg-background px-3 text-sm" value={timezone} onChange={(event) => setTimezone(event.target.value)}>
              {(ZONES.includes(timezone) ? ZONES : [timezone, ...ZONES]).map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </select>
          </Field>
          <p className="text-sm text-muted-foreground">{lastCheckInLabel(current.last_check_in_at)}. {lastActivityLabel(current.last_seen_at)}. This page does not store a schedule.</p>
        </section>

        <section className="space-y-3">
          <h2 className="text-sm font-medium">Where the check-in runs</h2>
          <div className="flex flex-wrap gap-2">
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={tab === item.id}
                className={cn("min-h-11 shrink-0 rounded-md border px-3 text-sm", tab === item.id && "border-foreground bg-accent")}
                onClick={() => setTab(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <ol className="list-decimal space-y-2 pl-5 text-sm">
            {stepsFor(tab).map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <div className="rounded-lg border p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium">Check-in prompt</h3>
              <Button variant="outline" onClick={() => void copyPrompt()}>
                {copied ? "Copied" : "Copy prompt"}
              </Button>
            </div>
            <pre className="overflow-auto whitespace-pre-wrap text-sm">{prompt}</pre>
          </div>
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950/40">
            <p className="font-medium">Send a test check-in</p>
            <p className="mt-1">Paste the prompt into {current.name} once now, as well as into the routine in their app. This page notices the call to list_my_tasks.</p>
            <p className="mt-2 text-xs text-muted-foreground">{complete ? `Check-in received. ${lastCheckInLabel(current.last_check_in_at)}.` : demo ? "Sample assistant. A live workspace turns this line green when the first check-in arrives." : "Waiting for the first check-in. Checking every few seconds."}</p>
            <p className="mt-2 text-xs text-muted-foreground">After the first check-in, open this assistant's profile and send Sync capabilities. That asks for a JSON list of apps and skills so the hub can show what it can do.</p>
          </div>
        </section>
      </div>
    </div>
  )
}

function stepsFor(tab: TabId): string[] {
  if (tab === "grok") {
    return ["Open Grok and create a Bot routine at the cadence in the prompt.", "Paste the prompt as the routine's instruction.", "Send the prompt once in the chat as the test check-in."]
  }
  if (tab === "chats") {
    return ["In Claude or ChatGPT, create a scheduled task at the cadence in the prompt.", "Paste the prompt as the task.", "Send the prompt once in the chat as the test check-in."]
  }
  if (tab === "cursor") {
    return ["In Cursor, add this hub as an MCP server for a cloud agent.", "Create an automation at the cadence in the prompt and use the prompt as its instruction.", "Run the automation once now as the test check-in."]
  }
  if (tab === "cron") {
    return ["Schedule cron or a GitHub Actions workflow at the cadence in the prompt.", "Have the job call this hub's MCP tools as that assistant, using the prompt.", "Trigger the job once now as the test check-in."]
  }
  return ["Put the prompt on whatever scheduler that app already uses, at the cadence in the prompt.", "The assistant must be able to call this hub's MCP tools.", "Send the prompt once now as the test check-in."]
}
