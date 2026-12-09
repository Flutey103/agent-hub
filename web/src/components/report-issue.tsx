import { Flag } from "lucide-react"
import { useState, type FormEvent } from "react"
import { useLocation } from "react-router-dom"
import { toast } from "sonner"
import { appVersion } from "../../../shared/brand"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { Button } from "@/components/ui/button"
import { Field, Input, Textarea } from "@/components/ui/input"
import { Select } from "@/components/ui/menu"
import { serverSend } from "@/lib/api"
import { useQueryClient } from "@tanstack/react-query"
import { usePreviewLock } from "@/lib/task-actions"
import { useWorkspace } from "@/lib/workspace"

const TYPES = [
  { value: "bug", label: "Bug" },
  { value: "feature", label: "Feature request" },
  { value: "question", label: "Question" },
  { value: "other", label: "Other" },
]
const SEVERITIES = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "blocker", label: "Blocker" },
]

export function ReportIssue() {
  const { pathname } = useLocation()
  const { workspace } = useWorkspace()
  const locked = usePreviewLock()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState("")
  const [description, setDescription] = useState("")
  const [type, setType] = useState("bug")
  const [severity, setSeverity] = useState("medium")
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function reset() {
    setTitle("")
    setDescription("")
    setType("bug")
    setSeverity("medium")
    setFile(null)
    setError(null)
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!title.trim() || !description.trim()) {
      setError("Add a title and a description.")
      return
    }
    if (file && file.size > 5 * 1024 * 1024) {
      setError("Screenshot must be 5 MB or smaller.")
      return
    }
    if (locked("Reporting an issue")) {
      setOpen(false)
      reset()
      return
    }
    setBusy(true)
    setError(null)
    try {
      const image_base64 = file ? await fileToBase64(file) : undefined
      await serverSend("POST", "/issues", {
        workspace_id: workspace.id,
        title: title.trim(),
        description: description.trim(),
        type,
        severity,
        page_url: window.location.href,
        context: {
          route: pathname,
          user_agent: navigator.userAgent,
          viewport: { width: window.innerWidth, height: window.innerHeight },
          app_version: appVersion,
        },
        image_base64,
      })
      await qc.invalidateQueries({ queryKey: ["issues"] })
      toast("Report sent")
      setOpen(false)
      reset()
    } catch (submitError) {
      setError((submitError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button
        type="button"
        className="fixed right-3 z-30 inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full border bg-background px-3 text-sm font-medium shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:right-6 md:bottom-6 bottom-[calc(4.75rem+env(safe-area-inset-bottom))]"
        aria-label="Report an issue"
        title="Report an issue"
        onClick={() => setOpen(true)}
      >
        <Flag className="size-4" />
        <span className="sr-only md:not-sr-only">Report an issue</span>
      </button>
      <ResponsiveDialog open={open} onOpenChange={setOpen} title="Report an issue" description="Tell us what happened. A daily note collects new reports.">
        <form className="space-y-3" onSubmit={(event) => void submit(event)}>
          <Field label="Title">
            <Input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} required />
          </Field>
          <Field label="Description">
            <Textarea value={description} onChange={(event) => setDescription(event.target.value)} maxLength={8000} required />
          </Field>
          <Field label="Type">
            <Select value={type} onValueChange={setType} options={TYPES} />
          </Field>
          <Field label="Severity">
            <Select value={severity} onValueChange={setSeverity} options={SEVERITIES} />
          </Field>
          <Field label="Screenshot" hint="Optional. PNG, JPEG, WebP, or GIF, up to 5 MB.">
            <Input
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            />
          </Field>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? "Sending…" : "Send report"}
          </Button>
        </form>
      </ResponsiveDialog>
    </>
  )
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const value = String(reader.result ?? "")
      resolve(value.includes(",") ? value.slice(value.indexOf(",") + 1) : value)
    }
    reader.onerror = () => reject(new Error("Could not read the screenshot"))
    reader.readAsDataURL(file)
  })
}
