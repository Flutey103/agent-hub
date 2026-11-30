import { useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { toast } from "sonner"
import { LOGO_MAX_BYTES, LOGO_NAME_SUGGESTIONS, LOGO_PLACEHOLDERS, type LogoUsage } from "../../../shared/design-logos"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { Button } from "@/components/ui/button"
import { Field, Input, Textarea } from "@/components/ui/input"
import { Select } from "@/components/ui/menu"
import { serverPost, serverSend } from "@/lib/api"
import { usePreviewLock } from "@/lib/task-actions"
import { useWorkspace } from "@/lib/workspace"

export interface DesignLogoRecord {
  id: string
  name: string
  description: string
  use_instructions: string
  usage: LogoUsage
  format: string
  content_type: string
  width: number | null
  height: number | null
  size_bytes: number
  is_primary: boolean
  url: string
}

const BACKGROUNDS = [
  { value: "either", label: "Either background" },
  { value: "light", label: "Light background" },
  { value: "dark", label: "Dark background" },
]
const TREATMENTS = [
  { value: "either", label: "Colour or mono" },
  { value: "colour", label: "Colour" },
  { value: "mono", label: "Mono" },
]

export function DesignLogos({ systemId, logos }: { systemId: string; logos: DesignLogoRecord[] }) {
  const { workspaceId } = useWorkspace()
  const locked = usePreviewLock()
  const qc = useQueryClient()
  const [open, setOpen] = useState(logos.length === 0)
  const [name, setName] = useState("Primary")
  const [description, setDescription] = useState("")
  const [instructions, setInstructions] = useState("")
  const [usage, setUsage] = useState<LogoUsage>({})
  const [primary, setPrimary] = useState(logos.length === 0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState<DesignLogoRecord | null>(null)

  async function refresh() {
    await qc.invalidateQueries({ queryKey: ["design-systems"] })
  }

  async function add(file: File | null) {
    if (locked("Adding a logo")) return
    if (!file) {
      setError("Choose an SVG, PNG, WebP, or JPG.")
      return
    }
    const mediaType = logoMime(file)
    if (!mediaType) {
      setError("Use an SVG, PNG, WebP, or JPG.")
      return
    }
    if (file.size > LOGO_MAX_BYTES) {
      setError("Logos must be 2 MB or smaller.")
      return
    }
    if (!name.trim()) {
      setError("Name the logo.")
      return
    }
    setBusy(true)
    setError(null)
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      await serverPost(`/workspaces/${workspaceId}/design-systems/${systemId}/logos`, {
        name: name.trim(),
        description,
        use_instructions: instructions,
        usage,
        is_primary: primary,
        filename: file.name,
        media_type: mediaType,
        content_base64: toBase64(bytes),
      })
      toast("Logo added")
      setDescription("")
      setInstructions("")
      setUsage({})
      setOpen(false)
      await refresh()
    } catch (addError) {
      setError((addError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function saveDetails(logo: DesignLogoRecord, next: { name: string; description: string; use_instructions: string; usage: LogoUsage }) {
    if (locked("Saving the logo")) return
    await serverPost(`/workspaces/${workspaceId}/design-systems/${systemId}/logos/${logo.id}`, next)
    toast("Logo updated")
    await refresh()
  }

  async function replace(logo: DesignLogoRecord, file: File) {
    if (locked("Replacing the logo")) return
    const mediaType = logoMime(file)
    if (!mediaType) throw new Error("Use an SVG, PNG, WebP, or JPG.")
    if (file.size > LOGO_MAX_BYTES) throw new Error("Logos must be 2 MB or smaller.")
    const bytes = new Uint8Array(await file.arrayBuffer())
    await serverPost(`/workspaces/${workspaceId}/design-systems/${systemId}/logos/${logo.id}`, {
      filename: file.name,
      media_type: mediaType,
      content_base64: toBase64(bytes),
    })
    toast("Logo replaced")
    await refresh()
  }

  async function makePrimary(logo: DesignLogoRecord) {
    if (locked("Choosing the primary logo")) return
    await serverPost(`/workspaces/${workspaceId}/design-systems/${systemId}/logos/${logo.id}`, { is_primary: true })
    await refresh()
  }

  async function move(logo: DesignLogoRecord, direction: -1 | 1) {
    if (locked("Reordering logos")) return
    const index = logos.findIndex((item) => item.id === logo.id)
    const next = index + direction
    if (next < 0 || next >= logos.length) return
    const ids = logos.map((item) => item.id)
    const [moved] = ids.splice(index, 1)
    ids.splice(next, 0, moved)
    await serverPost(`/workspaces/${workspaceId}/design-systems/${systemId}/logos/reorder`, { ids })
    await refresh()
  }

  async function remove(logo: DesignLogoRecord) {
    if (locked("Deleting the logo")) return
    setBusy(true)
    try {
      await serverSend("DELETE", `/workspaces/${workspaceId}/design-systems/${systemId}/logos/${logo.id}`)
      setRemoving(null)
      toast("Logo deleted")
      await refresh()
    } catch (deleteError) {
      toast.error((deleteError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-sm font-medium">Logos</h3>
          <p className="text-xs text-muted-foreground">Upload a variant for each place the mark is used. One of them is the default.</p>
        </div>
        <Button className="w-full sm:w-auto" variant={open ? "default" : "outline"} onClick={() => { setError(null); setOpen((value) => !value) }}>{open ? "Close" : "Add a logo"}</Button>
      </div>
      {open ? (
        <form
          className="space-y-3 rounded-lg border p-3"
          onSubmit={(event) => {
            event.preventDefault()
            const input = event.currentTarget.elements.namedItem("logo-file")
            const file = input instanceof HTMLInputElement ? input.files?.[0] ?? null : null
            void add(file)
          }}
        >
          <Field label="File">
            <input name="logo-file" type="file" accept=".svg,.png,.webp,.jpg,.jpeg,image/svg+xml,image/png,image/webp,image/jpeg" className="block w-full text-sm file:mr-3 file:h-11 file:rounded-md file:border file:bg-background file:px-3" />
          </Field>
          <Field label="Name">
            <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} placeholder={LOGO_PLACEHOLDERS.name} required />
          </Field>
          <div className="flex flex-wrap gap-2">
            {LOGO_NAME_SUGGESTIONS.map((suggestion) => (
              <Button key={suggestion} type="button" variant="outline" onClick={() => setName(suggestion)}>{suggestion}</Button>
            ))}
          </div>
          <Field label="Description">
            <Input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={280} placeholder={LOGO_PLACEHOLDERS.description} />
          </Field>
          <Field label="Use instructions">
            <Textarea value={instructions} onChange={(event) => setInstructions(event.target.value)} maxLength={2000} placeholder={LOGO_PLACEHOLDERS.use_instructions} />
          </Field>
          <UsageFields usage={usage} onChange={setUsage} />
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={primary} onChange={(event) => setPrimary(event.target.checked)} />
            Use this as the default logo
          </label>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <Button type="submit" className="w-full sm:w-auto" disabled={busy}>{busy ? "Uploading…" : "Upload logo"}</Button>
        </form>
      ) : null}
      {logos.length === 0 ? <p className="text-sm text-muted-foreground">No logos yet. Add the primary mark, then variants such as an icon or a version for dark backgrounds.</p> : null}
      <div className="space-y-3">
        {logos.map((logo, index) => (
          <LogoCard
            key={logo.id}
            logo={logo}
            first={index === 0}
            last={index === logos.length - 1}
            onSave={(next) => saveDetails(logo, next)}
            onReplace={(file) => replace(logo, file)}
            onPrimary={() => makePrimary(logo)}
            onMove={(direction) => move(logo, direction)}
            onDelete={() => setRemoving(logo)}
          />
        ))}
      </div>
      <ResponsiveDialog open={Boolean(removing)} onOpenChange={(value) => !value && setRemoving(null)} title="Delete this logo?" description="Assistants will no longer see this variant. The other logos stay.">
        <Button className="w-full" variant="destructive" disabled={busy} onClick={() => removing && void remove(removing)}>Delete logo</Button>
      </ResponsiveDialog>
    </section>
  )
}

function LogoCard({
  logo,
  first,
  last,
  onSave,
  onReplace,
  onPrimary,
  onMove,
  onDelete,
}: {
  logo: DesignLogoRecord
  first: boolean
  last: boolean
  onSave: (next: { name: string; description: string; use_instructions: string; usage: LogoUsage }) => Promise<void>
  onReplace: (file: File) => Promise<void>
  onPrimary: () => Promise<void>
  onMove: (direction: -1 | 1) => Promise<void>
  onDelete: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(logo.name)
  const [description, setDescription] = useState(logo.description)
  const [instructions, setInstructions] = useState(logo.use_instructions)
  const [usage, setUsage] = useState<LogoUsage>(logo.usage ?? {})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const size = logo.width && logo.height ? `${logo.width}×${logo.height}` : null

  return (
    <article className="rounded-lg border p-3">
      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="grid grid-cols-2 gap-2 sm:w-56">
          <Preview src={logo.url} label="Light background" surface="#fafaf9" />
          <Preview src={logo.url} label="Dark background" surface="#1c1917" />
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="font-medium">{logo.name}</h4>
            {logo.is_primary ? <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary">Default</span> : null}
            <span className="text-xs text-muted-foreground">{[logo.format, size].filter(Boolean).join(" · ")}</span>
          </div>
          {logo.description ? <p className="text-sm">{logo.description}</p> : null}
          {logo.use_instructions ? <p className="text-sm text-muted-foreground">{logo.use_instructions}</p> : null}
          <UsageList usage={logo.usage} />
          {editing ? (
            <div className="space-y-2 rounded-md bg-muted/40 p-3">
              <Field label="Name">
                <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} />
              </Field>
              <Field label="Description">
                <Input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={280} placeholder={LOGO_PLACEHOLDERS.description} />
              </Field>
              <Field label="Use instructions">
                <Textarea value={instructions} onChange={(event) => setInstructions(event.target.value)} maxLength={2000} placeholder={LOGO_PLACEHOLDERS.use_instructions} />
              </Field>
              <UsageFields usage={usage} onChange={setUsage} />
              {error ? <p className="text-sm text-destructive">{error}</p> : null}
              <Button
                className="w-full sm:w-auto"
                disabled={busy}
                onClick={() => {
                  setBusy(true)
                  setError(null)
                  void onSave({ name, description, use_instructions: instructions, usage })
                    .then(() => setEditing(false))
                    .catch((saveError: Error) => setError(saveError.message))
                    .finally(() => setBusy(false))
                }}
              >
                {busy ? "Saving…" : "Save instructions"}
              </Button>
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            <Button variant="outline" disabled={first || busy} onClick={() => void onMove(-1)}>Up</Button>
            <Button variant="outline" disabled={last || busy} onClick={() => void onMove(1)}>Down</Button>
            <Button variant="outline" onClick={() => setEditing((value) => !value)}>{editing ? "Close" : "Edit"}</Button>
            <label className="inline-flex h-11 cursor-pointer items-center justify-center rounded-md border px-3 text-sm">
              Replace
              <input
                type="file"
                accept=".svg,.png,.webp,.jpg,.jpeg,image/svg+xml,image/png,image/webp,image/jpeg"
                className="sr-only"
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ""
                  if (!file) return
                  setBusy(true)
                  setError(null)
                  void onReplace(file).catch((replaceError: Error) => setError(replaceError.message)).finally(() => setBusy(false))
                }}
              />
            </label>
            {logo.is_primary ? null : <Button variant="outline" disabled={busy} onClick={() => void onPrimary()}>Make default</Button>}
            <Button variant="outline" onClick={onDelete}>Delete</Button>
          </div>
          {error && !editing ? <p className="text-sm text-destructive">{error}</p> : null}
        </div>
      </div>
    </article>
  )
}

function Preview({ src, label, surface }: { src: string; label: string; surface: string }) {
  return (
    <figure>
      <div className="flex h-24 items-center justify-center rounded-md border p-2" style={{ background: surface }}>
        <img src={src} alt="" className="max-h-16 max-w-full object-contain" />
      </div>
      <figcaption className="mt-1 text-center text-[11px] text-muted-foreground">{label}</figcaption>
    </figure>
  )
}

function UsageFields({ usage, onChange }: { usage: LogoUsage; onChange: (usage: LogoUsage) => void }) {
  function set(key: keyof LogoUsage, value: string) {
    onChange({ ...usage, [key]: value })
  }
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <Field label="When to use">
        <Input value={usage.when_to_use ?? ""} onChange={(event) => set("when_to_use", event.target.value)} placeholder={LOGO_PLACEHOLDERS.when_to_use} />
      </Field>
      <Field label="Minimum size">
        <Input value={usage.min_size ?? ""} onChange={(event) => set("min_size", event.target.value)} placeholder={LOGO_PLACEHOLDERS.min_size} />
      </Field>
      <Field label="Clear space">
        <Input value={usage.clear_space ?? ""} onChange={(event) => set("clear_space", event.target.value)} placeholder={LOGO_PLACEHOLDERS.clear_space} />
      </Field>
      <Field label="Preferred background">
        <Select value={usage.background ?? "either"} onValueChange={(value) => set("background", value)} options={BACKGROUNDS} />
      </Field>
      <Field label="Allowed uses">
        <Input value={usage.allowed ?? ""} onChange={(event) => set("allowed", event.target.value)} placeholder={LOGO_PLACEHOLDERS.allowed} />
      </Field>
      <Field label="Forbidden uses">
        <Input value={usage.forbidden ?? ""} onChange={(event) => set("forbidden", event.target.value)} placeholder={LOGO_PLACEHOLDERS.forbidden} />
      </Field>
      <Field label="Colour or mono">
        <Select value={usage.treatment ?? "either"} onValueChange={(value) => set("treatment", value)} options={TREATMENTS} />
      </Field>
    </div>
  )
}

function UsageList({ usage }: { usage: LogoUsage | undefined }) {
  if (!usage) return null
  const rows = [
    ["When to use", usage.when_to_use],
    ["Minimum size", usage.min_size],
    ["Clear space", usage.clear_space],
    ["Allowed", usage.allowed],
    ["Do not", usage.forbidden],
    ["Background", usage.background],
    ["Treatment", usage.treatment],
  ].filter((row): row is [string, string] => Boolean(row[1]))
  if (!rows.length) return null
  return (
    <dl className="grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt className="font-medium text-foreground">{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function logoMime(file: File): string | null {
  const name = file.name.toLowerCase()
  if (file.type === "image/svg+xml" || name.endsWith(".svg")) return "image/svg+xml"
  if (file.type === "image/png" || name.endsWith(".png")) return "image/png"
  if (file.type === "image/webp" || name.endsWith(".webp")) return "image/webp"
  if (file.type === "image/jpeg" || name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg"
  return null
}

function toBase64(bytes: Uint8Array): string {
  let binary = ""
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  return btoa(binary)
}
