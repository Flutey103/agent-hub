import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState, type DragEvent } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { serverSend, serverSendFile } from "@/lib/api"
import { prepareAvatarFile } from "@/lib/avatar-file"
import { usePreviewLock } from "@/lib/task-actions"
import type { Agent } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useWorkspace } from "@/lib/workspace"

export function AvatarUpload({ agent }: { agent: Agent }) {
  const { workspaceId } = useWorkspace()
  const locked = usePreviewLock()
  const qc = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const [drag, setDrag] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  const [file, setFile] = useState<Blob | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview)
    }
  }, [preview])

  function clearPreview() {
    setFile(null)
    setPreview((current) => {
      if (current) URL.revokeObjectURL(current)
      return null
    })
    if (input.current) input.current.value = ""
  }

  async function pick(next: File | undefined) {
    if (!next) return
    setError(null)
    try {
      const prepared = await prepareAvatarFile(next)
      const url = URL.createObjectURL(prepared)
      setFile(prepared)
      setPreview((current) => {
        if (current) URL.revokeObjectURL(current)
        return url
      })
    } catch (pickError) {
      clearPreview()
      setError((pickError as Error).message)
    }
  }

  function onDrop(event: DragEvent) {
    event.preventDefault()
    setDrag(false)
    void pick(event.dataTransfer.files[0])
  }

  async function upload() {
    if (!file) return
    if (locked("Uploading an image")) return
    setBusy(true)
    setError(null)
    try {
      await serverSendFile(`/workspaces/${workspaceId}/agents/${agent.id}/avatar/upload`, file)
      await qc.invalidateQueries({ queryKey: ["agents"] })
      clearPreview()
      toast("Image uploaded")
    } catch (uploadError) {
      setError((uploadError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (locked("Removing the image")) return
    setBusy(true)
    setError(null)
    try {
      await serverSend("POST", `/workspaces/${workspaceId}/agents/${agent.id}/avatar/remove`)
      await qc.invalidateQueries({ queryKey: ["agents"] })
      toast("Default icon restored")
    } catch (removeError) {
      setError((removeError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2">
      {preview ? (
        <div className="flex items-center gap-3">
          <img src={preview} alt="" className="size-16 shrink-0 rounded-full object-cover" />
          <div className="grid min-w-0 flex-1 gap-2">
            <Button disabled={busy} onClick={() => void upload()}>
              {busy ? "Uploading…" : "Use this image"}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={clearPreview}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <label
          className={cn(
            "flex min-h-24 cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed px-3 py-4 text-center",
            drag ? "border-foreground bg-accent" : "border-input",
          )}
          onDragOver={(event) => {
            event.preventDefault()
            setDrag(true)
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={onDrop}
        >
          <input
            ref={input}
            className="sr-only"
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif"
            onChange={(event) => void pick(event.target.files?.[0])}
          />
          <span className="text-sm font-medium">Upload image</span>
          <span className="mt-1 text-xs text-muted-foreground">PNG, JPEG, WebP, or GIF. Tap to choose a photo, or drop a file. It is cropped to a square.</span>
        </label>
      )}
      {agent.avatar_source === "upload" ? (
        <Button variant="outline" className="w-full" disabled={busy} onClick={() => void remove()}>
          Reset to default icon
        </Button>
      ) : null}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  )
}
