import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { toast } from "sonner"
import { designSrcdoc } from "../../../shared/design-build"
import { MarkdownView } from "@/components/markdown-view"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { Button } from "@/components/ui/button"
import { Field, Input } from "@/components/ui/input"
import { Select } from "@/components/ui/menu"
import { serverPost, serverSend } from "@/lib/api"
import { useAgents } from "@/lib/queries"
import { supabase } from "@/lib/supabase"
import { usePreviewLock } from "@/lib/task-actions"
import { useCanAdmin, usePaths, useWorkspace } from "@/lib/workspace"

const COVERAGE = [
  ["tokens", "Tokens"],
  ["components", "Components"],
  ["screens", "Screens"],
  ["guides", "Guides"],
] as const

const CHIPS = ["Colours", "Type", "Spacing", "Radius and Shadow", "Motion", "Assets", "Components", "Screens", "Guides"] as const

/** Keeps a label inside its card. Overrides the shared button's nowrap. */
const optionButtonClass = "h-auto min-h-11 min-w-0 max-w-full shrink whitespace-normal px-3 text-center"

interface BuildItem {
  id: string
  kind: string
  name: string
  item_group: string
  data: Record<string, unknown>
  sort: number
}

interface BuildFile {
  id: string
  kind: string
  name: string
  mime: string
  url: string
}

interface BuildVersion {
  id: string
  design_system_id: string
  version: number
  status: string
  build_task_id?: string | null
  source_repo?: string | null
}

export function DesignBuildButton({ systemId, systemName, className }: { systemId: string | null; systemName: string | null; className?: string }) {
  const canAdmin = useCanAdmin()
  const { workspaceId, demo } = useWorkspace()
  const paths = usePaths()
  const navigate = useNavigate()
  const locked = usePreviewLock()
  const agents = useAgents()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [agentId, setAgentId] = useState("")
  const [repo, setRepo] = useState("")
  const [branch, setBranch] = useState("")
  const [folder, setFolder] = useState("")
  const [coverage, setCoverage] = useState<string[]>(["tokens", "components", "screens", "guides"])
  const [target, setTarget] = useState(systemId ? "existing" : "new")
  const [name, setName] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const connected = (agents.data ?? []).filter((agent) => agent.is_active)
  const chosen = agentId || connected[0]?.id || ""
  if (!canAdmin) return null

  async function submit() {
    if (locked("Building from a repo") || demo) return
    setBusy(true)
    setError(null)
    try {
      await serverPost(`/workspaces/${workspaceId}/design-systems/build`, {
        agent_id: chosen,
        repo_url: repo,
        branch,
        folder,
        coverage,
        system_id: target === "existing" ? systemId : null,
        name: target === "new" ? name : null,
      })
      toast("The build is in Queued on that assistant's board")
      setOpen(false)
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["tasks"] }),
        qc.invalidateQueries({ queryKey: ["system-tasks"] }),
      ])
      navigate(`${paths.board}?assignee=${encodeURIComponent(chosen)}&column=queued`)
    } catch (buildError) {
      setError(buildError instanceof Error ? buildError.message : "Could not start the build")
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button variant="outline" className={[optionButtonClass, className].filter(Boolean).join(" ")} onClick={() => setOpen(true)}>Build from repo</Button>
      <ResponsiveDialog open={open} onOpenChange={setOpen} title="Build from repo" description="The assistant saves a draft. It becomes the default only after you approve it.">
        <div className="grid max-h-[70vh] gap-3 overflow-y-auto pr-1">
          <Field label="Assistant">
            {connected.length ? (
              <Select
                value={chosen}
                onValueChange={setAgentId}
                options={connected.map((agent) => ({ value: agent.id, label: agent.name, avatar: { name: agent.name, url: agent.avatar_url, seed: agent.id } }))}
              />
            ) : (
              <p className="text-sm text-muted-foreground">Connect an assistant first.</p>
            )}
          </Field>
          <Field label="GitHub repo" hint="https://github.com/owner/repo">
            <Input value={repo} onChange={(event) => setRepo(event.target.value)} placeholder="https://github.com/owner/repo" inputMode="url" />
          </Field>
          <Field label="Branch" hint="Optional">
            <Input value={branch} onChange={(event) => setBranch(event.target.value)} />
          </Field>
          <Field label="Folder" hint="Optional path inside the repo">
            <Input value={folder} onChange={(event) => setFolder(event.target.value)} />
          </Field>
          <fieldset className="grid gap-2">
            <legend className="text-sm font-medium">Coverage</legend>
            {COVERAGE.map(([value, label]) => (
              <label key={value} className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={coverage.includes(value)}
                  onChange={(event) => setCoverage((current) => event.target.checked ? [...current, value] : current.filter((item) => item !== value))}
                />
                {label}
              </label>
            ))}
          </fieldset>
          <fieldset className="grid gap-2">
            <legend className="text-sm font-medium">Target</legend>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="radio" name="design-target" checked={target === "new"} onChange={() => setTarget("new")} />
              A new design system
            </label>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="radio" name="design-target" checked={target === "existing"} disabled={!systemId} onChange={() => setTarget("existing")} />
              A new draft of {systemName ?? "the current system"}
            </label>
          </fieldset>
          {target === "new" ? (
            <Field label="Name">
              <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} />
            </Field>
          ) : null}
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <Button className={`${optionButtonClass} w-full`} disabled={busy || !chosen || !repo.trim() || !coverage.length} onClick={() => void submit()}>
            {busy ? "Starting…" : "Create the build task"}
          </Button>
        </div>
      </ResponsiveDialog>
    </>
  )
}

export function DesignBuildPreview() {
  const { workspaceId, demo } = useWorkspace()
  const [params] = useSearchParams()
  const versionId = params.get("version")
  const buildId = params.get("build")
  const query = useQuery({
    queryKey: ["design-version", workspaceId, versionId, buildId, demo],
    enabled: Boolean(versionId || buildId) && !(demo && versionId === "sample"),
    queryFn: async () => {
      let id = versionId
      if (!id && buildId) {
        const found = await supabase.from("design_system_versions").select("id").eq("workspace_id", workspaceId).eq("build_task_id", buildId).maybeSingle()
        if (found.error) throw new Error(found.error.message)
        id = (found.data as { id?: string } | null)?.id ?? null
      }
      if (!id) throw new Error("Draft not found")
      return serverSend<{ version: BuildVersion; items: BuildItem[]; files: BuildFile[] }>("GET", `/workspaces/${workspaceId}/design-systems/versions/${id}`)
    },
  })
  if (demo && versionId === "sample") return <DesignVersionView version={sampleVersion} items={sampleItems} files={[]} />
  if (!versionId && !buildId) return null
  if (query.isLoading) return <p className="text-sm text-muted-foreground">Loading the draft…</p>
  if (query.error || !query.data) return <p className="text-sm text-destructive">{query.error instanceof Error ? query.error.message : "Draft not found"}</p>
  return <DesignVersionView version={query.data.version} items={query.data.items} files={query.data.files} />
}

export function DesignVersionView({ version, items, files }: { version: BuildVersion; items: BuildItem[]; files: BuildFile[] }) {
  const canAdmin = useCanAdmin()
  const { workspaceId } = useWorkspace()
  const locked = usePreviewLock()
  const qc = useQueryClient()
  const [chip, setChip] = useState<(typeof CHIPS)[number]>("Colours")
  const [full, setFull] = useState<{ title: string; html: string; width: number; height: number } | null>(null)
  const [makeDefault, setMakeDefault] = useState(false)
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)
  const reviewing = version.status === "draft" || version.status === "in_review"
  const origins = files.map((file) => {
    try { return new URL(file.url).origin } catch { return "" }
  })
  const fontCss = files.filter((file) => file.kind === "font").map((file) => `@font-face{font-family:${JSON.stringify(file.name)};src:url(${JSON.stringify(file.url)});}`).join("\n")
  const tokenCss = `:root{${items.filter((item) => item.kind === "tokens").map((item) => `${item.name}:${String(item.data.value ?? "")};`).join("")}}`

  async function approve() {
    if (locked("Publishing") || !version.build_task_id) return
    setBusy(true)
    try {
      await serverPost(`/workspaces/${workspaceId}/design-systems/versions/${version.id}/publish`, { make_default: makeDefault })
      toast(makeDefault ? "Published as the default" : "Published")
      await qc.invalidateQueries({ queryKey: ["design-systems"] })
      await qc.invalidateQueries({ queryKey: ["design-version"] })
      await qc.invalidateQueries({ queryKey: ["tasks"] })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not publish")
    } finally {
      setBusy(false)
    }
  }

  async function changes() {
    if (locked("Requesting changes") || !version.build_task_id || !note.trim()) return
    setBusy(true)
    try {
      await serverPost(`/workspaces/${workspaceId}/tasks/${version.build_task_id}/changes`, { note })
      toast("Sent back")
      setNote("")
      await qc.invalidateQueries({ queryKey: ["tasks"] })
      await qc.invalidateQueries({ queryKey: ["design-version"] })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not send it back")
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="space-y-3 rounded-lg border p-3">
      {reviewing && canAdmin ? (
        <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-950">
          <p className="text-sm font-medium">Draft · version {version.version}. Agents still see the published system.</p>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={makeDefault} onChange={(event) => setMakeDefault(event.target.checked)} />
            Make this the default when you approve
          </label>
          <div className="grid gap-2 sm:grid-cols-2">
            <Button disabled={busy || !version.build_task_id} onClick={() => void approve()}>Approve</Button>
            <Input value={note} onChange={(event) => setNote(event.target.value)} placeholder="What should change?" />
          </div>
          <Button variant="outline" className="w-full" disabled={busy || !note.trim()} onClick={() => void changes()}>Request changes</Button>
        </div>
      ) : null}
      <div className="flex gap-2 overflow-x-auto pb-1">
        {CHIPS.map((item) => (
          <button key={item} type="button" className={`min-h-11 shrink-0 rounded-full border px-3 text-sm ${chip === item ? "border-foreground bg-accent" : ""}`} onClick={() => setChip(item)}>
            {item}
          </button>
        ))}
      </div>
      {chip === "Colours" ? <SwatchGrid items={items.filter((item) => item.kind === "tokens" && item.item_group === "colour")} /> : null}
      {chip === "Type" ? <TypeList items={items.filter((item) => item.kind === "tokens" && item.item_group === "font")} fontCss={fontCss} /> : null}
      {chip === "Spacing" ? <TokenBars items={items.filter((item) => item.kind === "tokens" && item.item_group === "spacing")} /> : null}
      {chip === "Radius and Shadow" ? <TokenBars items={items.filter((item) => item.kind === "tokens" && (item.item_group === "radius" || item.item_group === "shadow"))} /> : null}
      {chip === "Motion" ? <TokenBars items={items.filter((item) => item.kind === "tokens" && item.item_group === "motion")} /> : null}
      {chip === "Assets" ? <AssetList files={files} /> : null}
      {chip === "Components" ? <ComponentList items={items.filter((item) => item.kind === "component")} src={(html, width, height) => designSrcdoc({ html, tokenCss, fontCss, origins })} onOpen={setFull} /> : null}
      {chip === "Screens" ? <FrameList items={items.filter((item) => item.kind === "screen")} htmlKey="html" src={(html) => designSrcdoc({ html, tokenCss, fontCss, origins })} onOpen={setFull} /> : null}
      {chip === "Guides" ? (
        <div className="space-y-4">
          {items.filter((item) => item.kind === "guide" || item.kind === "card").map((item) => (
            <article key={item.id} className="space-y-2">
              <h3 className="text-sm font-medium">{item.name}</h3>
              {item.kind === "guide" ? <MarkdownView content={String(item.data.markdown ?? "")} /> : <StaticFrame title={item.name} html={designSrcdoc({ html: String(item.data.html ?? ""), tokenCss, fontCss, origins })} width={Number((item.data.viewport as { width?: number } | undefined)?.width ?? 1024)} height={Number((item.data.viewport as { height?: number } | undefined)?.height ?? 640)} onOpen={() => setFull({ title: item.name, html: designSrcdoc({ html: String(item.data.html ?? ""), tokenCss, fontCss, origins }), width: 1024, height: 640 })} />}
            </article>
          ))}
        </div>
      ) : null}
      <ResponsiveDialog open={Boolean(full)} onOpenChange={(open) => !open && setFull(null)} title={full?.title ?? "Preview"}>
        {full ? <StaticFrame title={full.title} html={full.html} width={full.width} height={full.height} tall /> : null}
      </ResponsiveDialog>
    </section>
  )
}

function SwatchGrid({ items }: { items: BuildItem[] }) {
  if (!items.length) return <p className="text-sm text-muted-foreground">No colour tokens in this version.</p>
  return (
    <div className="grid grid-cols-2 gap-2">
      {items.map((item) => (
        <div key={item.id} className="min-w-0 rounded-md border p-2">
          <div className="h-12 rounded" style={{ background: String(item.data.value ?? "#ccc") }} />
          <p className="mt-1 truncate text-xs font-medium">{item.name}</p>
          <p className="truncate text-xs text-muted-foreground">{String(item.data.value ?? "")}</p>
        </div>
      ))}
    </div>
  )
}

function TypeList({ items, fontCss }: { items: BuildItem[]; fontCss: string }) {
  if (!items.length) return <p className="text-sm text-muted-foreground">No type tokens in this version.</p>
  return (
    <div className="space-y-3">
      <style>{fontCss}</style>
      {items.map((item) => (
        <p key={item.id} className="text-lg" style={{ fontFamily: String(item.data.value ?? "sans-serif") }}>
          {item.name}
          <span className="mt-1 block text-xs text-muted-foreground">{String(item.data.value ?? "")}</span>
        </p>
      ))}
    </div>
  )
}

function TokenBars({ items }: { items: BuildItem[] }) {
  if (!items.length) return <p className="text-sm text-muted-foreground">Nothing in this section.</p>
  return (
    <ul className="space-y-2">
      {items.map((item) => (
        <li key={item.id} className="flex min-w-0 items-center gap-2 text-xs">
          <span className="w-24 shrink-0 truncate">{item.name}</span>
          <span className="min-w-0 truncate text-muted-foreground">{String(item.data.value ?? "")}</span>
        </li>
      ))}
    </ul>
  )
}

function AssetList({ files }: { files: BuildFile[] }) {
  const shown = files.filter((file) => file.kind === "font" || file.kind === "logo" || file.kind === "image" || file.kind === "icon")
  if (!shown.length) return <p className="text-sm text-muted-foreground">No files in this version.</p>
  return (
    <ul className="space-y-2">
      {shown.map((file) => (
        <li key={file.id} className="flex min-w-0 items-center justify-between gap-2 text-sm">
          <span className="min-w-0 truncate">{file.name}</span>
          <span className="shrink-0 text-xs text-muted-foreground">{file.kind}</span>
        </li>
      ))}
    </ul>
  )
}

function ComponentList({ items, src, onOpen }: { items: BuildItem[]; src: (html: string, width: number, height: number) => string; onOpen: (frame: { title: string; html: string; width: number; height: number }) => void }) {
  if (!items.length) return <p className="text-sm text-muted-foreground">No components in this version.</p>
  return (
    <div className="space-y-4">
      {items.map((item) => {
        const html = src(String(item.data.preview ?? ""), 800, 480)
        return (
          <article key={item.id} className="space-y-2">
            <h3 className="text-sm font-medium">{item.name}</h3>
            <StaticFrame title={item.name} html={html} width={800} height={480} onOpen={() => onOpen({ title: item.name, html, width: 800, height: 480 })} />
            <p className="text-sm text-muted-foreground">{String(item.data.usage ?? "")}</p>
            <details className="text-sm">
              <summary className="min-h-11 cursor-pointer">Props and source</summary>
              <pre className="mt-2 overflow-x-auto text-xs">{JSON.stringify(item.data.props ?? [], null, 2)}</pre>
              {item.data.source ? <pre className="mt-2 overflow-x-auto text-xs">{String(item.data.source)}</pre> : null}
            </details>
          </article>
        )
      })}
    </div>
  )
}

function FrameList({ items, htmlKey, src, onOpen }: { items: BuildItem[]; htmlKey: string; src: (html: string) => string; onOpen: (frame: { title: string; html: string; width: number; height: number }) => void }) {
  if (!items.length) return <p className="text-sm text-muted-foreground">Nothing in this section.</p>
  return (
    <div className="space-y-3">
      {items.map((item) => {
        const html = src(String(item.data[htmlKey] ?? ""))
        return <StaticFrame key={item.id} title={item.name} html={html} width={1024} height={640} onOpen={() => onOpen({ title: item.name, html, width: 1024, height: 640 })} />
      })}
    </div>
  )
}

function StaticFrame({ title, html, width, height, onOpen, tall }: { title: string; html: string; width: number; height: number; onOpen?: () => void; tall?: boolean }) {
  const scale = tall ? 1 : undefined
  return (
    <button type="button" className="block w-full overflow-hidden rounded-md border bg-white text-left" onClick={onOpen} style={{ height: tall ? Math.min(height, 640) : 180 }}>
      <iframe title={title} sandbox="" srcDoc={html} className="pointer-events-none origin-top-left" style={{ width, height, transform: scale ? undefined : `scale(${Math.min(1, 340 / width)})` }} />
    </button>
  )
}

const sampleVersion: BuildVersion = { id: "sample", design_system_id: "sample", version: 2, status: "in_review", build_task_id: null, source_repo: "https://github.com/example/design" }
const sampleItems: BuildItem[] = [
  { id: "c1", kind: "tokens", name: "--color-brand", item_group: "colour", data: { value: "#112233" }, sort: 0 },
  { id: "c2", kind: "tokens", name: "--color-paper", item_group: "colour", data: { value: "#f4f1ea" }, sort: 1 },
  { id: "t1", kind: "tokens", name: "--font-sans", item_group: "font", data: { value: "Georgia, serif" }, sort: 2 },
  { id: "s1", kind: "tokens", name: "--space-3", item_group: "spacing", data: { value: "12px" }, sort: 3 },
  { id: "comp", kind: "component", name: "Button", item_group: "components", data: { usage: "One primary action.", preview: "<button style=\"background:var(--color-brand);color:var(--color-paper);padding:12px\">Continue</button>", props: [{ name: "label", type: "string" }] }, sort: 4 },
  { id: "guide", kind: "guide", name: "Voice", item_group: "guides", data: { markdown: "Short sentences." }, sort: 5 },
]
