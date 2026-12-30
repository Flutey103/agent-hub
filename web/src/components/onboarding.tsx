import { useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link } from "react-router-dom"
import { toast } from "sonner"
import { firstCheckInDone } from "../../../shared/check-in-guide"
import { SETUP_GATES, setupChecklistOpen, visibleSetupSteps } from "../../../shared/setup-checklist"
import { WORKFLOW_TEMPLATES } from "@/config/workflows"
import { Button } from "@/components/ui/button"
import { useAgents, useCapabilitySnapshots, useTasks } from "@/lib/queries"
import { serverPost } from "@/lib/api"
import { refreshLoopLists } from "@/lib/loop-refresh"
import { usePreviewLock } from "@/lib/task-actions"
import { cn } from "@/lib/utils"
import { usePaths, useWorkspace } from "@/lib/workspace"

const DISMISS_KEY = "agent-hub.checklist.dismissed"

export function Onboarding() {
  const { workspace, workspaceId, demo, userId } = useWorkspace()
  const paths = usePaths()
  const agents = useAgents()
  const catalogues = useCapabilitySnapshots()
  const tasks = useTasks()
  const qc = useQueryClient()
  const locked = usePreviewLock()
  const [hidden, setHidden] = useState(() => localStorage.getItem(DISMISS_KEY) === "1")
  const [busy, setBusy] = useState(false)
  if (hidden) return null

  const named = !workspace.slug.startsWith("personal-") && !workspace.name.endsWith("'s workspace")
  const rows = agents.data ?? []
  const mine = rows.filter((agent) => (agent.owner_user_id ?? agent.created_by) === userId)
  const connected = rows.length >= 1
  const second = rows.length >= 2
  const hasTask = (tasks.data?.length ?? 0) >= 1
  const handedOff = (tasks.data ?? []).some((task) => task.status === "done" && Boolean(task.result_summary))
  const steps = visibleSetupSteps([
    { gate: SETUP_GATES.rename, done: named, title: "Name the workspace after a business", detail: "Each business gets its own desk.", action: "Rename", to: paths.settings },
    { gate: SETUP_GATES.connect, done: connected, title: "Connect your first assistant", detail: "Paste the MCP URL into Claude, ChatGPT, Grok, or Grok Bot.", action: "Connect", to: paths.agents },
    {
      gate: SETUP_GATES["check-in"],
      done: firstCheckInDone(mine),
      title: "Ask the assistant to pick up work",
      detail: "ChatGPT can listen for events. Grok Bot can use a webhook routine. Claude uses a scheduled check-in. Agent Hub records the visit.",
      action: "See how",
      to: paths.agents,
    },
    {
      gate: SETUP_GATES.capabilities,
      done: (catalogues.data ?? []).length > 0,
      title: "See what an assistant can do",
      detail: "After the first check-in, ask it to sync its apps and skills.",
      action: "Open agents",
      to: paths.agents,
    },
    { gate: SETUP_GATES["second-assistant"], done: second, title: "Connect a second assistant", detail: "A handoff needs two. Grok or ChatGPT uses the same URL.", action: "Add another", to: paths.agents },
    { gate: SETUP_GATES.task, done: hasTask, title: "Give them a shared task", detail: "Or load the draft-and-review loop. Aim for a handoff in the first 10 minutes.", action: "New task", to: paths.newTask },
    { gate: SETUP_GATES.handoff, done: handedOff, title: "Review the first handoff", detail: "When a draft is ready, review it on the Tasks board or send it back.", action: "Open board", to: paths.board },
  ], workspace.role, mine.length > 0)
  if (!setupChecklistOpen(steps)) return null
  const finished = steps.filter((step) => step.done).length

  async function loadStarter() {
    if (locked("Loading a loop")) return
    const template = WORKFLOW_TEMPLATES[0]
    setBusy(true)
    try {
      await serverPost(`/workspaces/${workspaceId}/loops`, { name: template.name })
    } catch (error) {
      setBusy(false)
      toast.error((error as Error).message)
      return
    }
    setBusy(false)
    await refreshLoopLists(qc)
    toast("Starter loop added")
  }

  return (
    <section className="mb-6 rounded-lg border p-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-sm font-medium">First handoff</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {finished} of {steps.length}. Connect two assistants and review one piece of work.
          </p>
        </div>
        <Button variant="ghost" className="self-start" onClick={() => { localStorage.setItem(DISMISS_KEY, "1"); setHidden(true) }}>
          Dismiss
        </Button>
      </div>
      <ol className="mt-3 space-y-2">
        {steps.map((step, index) => (
          <li key={step.title} className="flex flex-col gap-2 rounded-md bg-muted/60 px-3 py-3 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <div className={cn("text-sm", step.done && "text-muted-foreground line-through")}>
                {index + 1}. {step.title}
              </div>
              <p className="text-xs text-muted-foreground">{step.detail}</p>
            </div>
            {step.done ? null : (
              <Button variant="outline" className="w-full sm:w-auto" asChild>
                <Link to={step.to}>{step.action}</Link>
              </Button>
            )}
          </li>
        ))}
      </ol>
      {!demo && !hasTask ? (
        <Button className="mt-3 w-full sm:w-auto" disabled={busy} onClick={() => void loadStarter()}>
          {busy ? "Adding…" : "Load the starter loop"}
        </Button>
      ) : null}
    </section>
  )
}
