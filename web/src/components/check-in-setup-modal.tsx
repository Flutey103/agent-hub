import { useState } from "react"
import { toast } from "sonner"
import { connectorFor } from "../../../shared/connectors"
import { CHECK_IN_EVERY, CHECK_IN_GUIDES, checkInGuide, checkInSamplePrompt, guideForConnector, hasCheckedIn, type CheckInGuideId } from "../../../shared/check-in-guide"
import { Button } from "@/components/ui/button"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { cn } from "@/lib/utils"
import type { Agent } from "@/lib/types"

export function CheckInSetupModal({ agent, open, onOpenChange }: { agent: Agent; open: boolean; onOpenChange: (open: boolean) => void }) {
  const checked = hasCheckedIn(agent)
  const [guideId, setGuideId] = useState<CheckInGuideId>(() => guideForConnector(connectorFor(agent)))
  const [copied, setCopied] = useState(false)
  const guide = checkInGuide(guideId)
  const prompt = checkInSamplePrompt(agent.name)

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(prompt)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error("Could not copy the prompt")
    }
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange} title={`Check-in prompt for ${agent.name}`} description={`Create this routine in ${agent.name}'s own app, ${CHECK_IN_EVERY}. Agent Hub does not set the schedule.`}>
      <div className="space-y-3">
        <p className={cn("rounded-md border px-3 py-2 text-sm", checked ? "border-emerald-300 bg-emerald-50 text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-100" : "text-muted-foreground")}>
          {checked ? "Checked in. The first visit is recorded, so the setup step is done." : `Not checked in yet. A visit is recorded the first time ${agent.name} calls list_my_tasks.`}
        </p>
        <div className="flex flex-wrap gap-2">
          {CHECK_IN_GUIDES.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={guideId === item.id}
              className={cn("min-h-11 shrink-0 rounded-md border px-3 text-sm", guideId === item.id && "border-foreground bg-accent")}
              onClick={() => setGuideId(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <ol className="list-decimal space-y-2 pl-5 text-sm">
          {guide.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <div className="rounded-lg border p-3">
          <div className="mb-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <h3 className="text-sm font-medium">Sample prompt</h3>
            <Button type="button" variant="outline" className="w-full sm:w-auto" onClick={() => void copyPrompt()}>
              {copied ? "Copied" : "Copy prompt"}
            </Button>
          </div>
          <pre className="overflow-auto whitespace-pre-wrap text-sm">{prompt}</pre>
        </div>
      </div>
    </ResponsiveDialog>
  )
}
