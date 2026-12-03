import { useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { toast } from "sonner"
import { contrastLabel, parseDesignTokens, starterTokens, tokensFromCss, tokensToCss, tokensToTailwind, type ColorToken, type DesignTokens } from "../../../shared/design-tokens"
import { DesignBuildButton, DesignBuildPreview } from "@/components/design-build-panel"
import { DesignLogos } from "@/components/design-logos"
import { MarkdownView } from "@/components/markdown-view"
import { Button } from "@/components/ui/button"
import { Field, Input, Textarea } from "@/components/ui/input"
import { Select } from "@/components/ui/menu"
import { EmptyState } from "@/components/ui-bits"
import { serverPost } from "@/lib/api"
import { useAgents, useDesignSystems } from "@/lib/queries"
import { usePreviewLock } from "@/lib/task-actions"
import { useCanAdmin, useWorkspace } from "@/lib/workspace"

type SystemRecord = NonNullable<ReturnType<typeof useDesignSystems>["data"]>[number]

export function DesignSystemPanel() {
  const canAdmin = useCanAdmin()
  const systems = useDesignSystems()
  const [picked, setPicked] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<DesignTokens | null>(null)
  const [draftName, setDraftName] = useState("Starter")
  const current = (systems.data ?? []).find((system) => system.id === picked) ?? (systems.data ?? []).find((system) => system.is_default) ?? systems.data?.[0] ?? null

  if (systems.isLoading) return <p className="text-sm text-muted-foreground">Loading the design system…</p>
  if (systems.error) return <p className="text-sm text-destructive">{systems.error.message}</p>
  if (!current && !draft) {
    return (
      <DesignEmpty
        onStarter={() => {
          setDraft(starterTokens())
          setDraftName("Starter")
          setEditing(true)
        }}
        onImport={(tokens, name) => {
          setDraft(tokens)
          setDraftName(name)
          setEditing(true)
        }}
      />
    )
  }

  const tokens = draft ?? current?.latest?.payload
  if (!tokens) return <DesignEmpty onStarter={() => { setDraft(starterTokens()); setEditing(true) }} onImport={(next, name) => { setDraft(next); setDraftName(name); setEditing(true) }} />

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          {(systems.data ?? []).length > 1 ? (
            <Select value={current?.id ?? ""} onValueChange={setPicked} options={(systems.data ?? []).map((system) => ({ value: system.id, label: system.name }))} />
          ) : (
            <h2 className="font-medium">{draft ? draftName : current?.name}</h2>
          )}
          <p className="mt-1 text-xs text-muted-foreground">
            {current?.latest ? `Version ${current.latest.version} · ${current.latest.source === "agent" ? "From an assistant" : "Edited here"}` : "Not saved yet"}
            {current?.is_default ? " · Default" : ""}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          {canAdmin ? <Button variant={editing ? "default" : "outline"} onClick={() => setEditing((value) => !value)}>{editing ? "View" : "Edit"}</Button> : <p className="text-sm text-muted-foreground">Only an admin can change the design system.</p>}
          <Button variant="outline" onClick={() => download(`${(current?.slug ?? "design")}.json`, JSON.stringify(tokens, null, 2), "application/json")}>JSON</Button>
          <Button variant="outline" onClick={() => download(`${(current?.slug ?? "design")}.css`, tokensToCss(tokens), "text/css")}>CSS</Button>
          <Button variant="outline" onClick={() => download(`${(current?.slug ?? "design")}.cjs`, tokensToTailwind(tokens), "text/javascript")}>Tailwind</Button>
          <DesignBuildButton systemId={current?.id ?? null} systemName={current?.name ?? null} />
        </div>
      </div>
      <DesignBuildPreview />
      {current && (current.diff.added.length || current.diff.removed.length) ? (
        <p className="text-xs text-muted-foreground">Since version {current.previous?.version}: {current.diff.added.length} added, {current.diff.removed.length} removed.</p>
      ) : null}
      {editing ? (
        <TokenEditor
          name={draft ? draftName : current?.name ?? "Design system"}
          tokens={tokens}
          systemId={draft ? null : current?.id ?? null}
          onChange={(next, name) => {
            setDraft(next)
            setDraftName(name)
          }}
          onSaved={() => {
            setDraft(null)
            setEditing(false)
          }}
        />
      ) : (
        <TokenGuide tokens={tokens} assets={current?.assets ?? []} />
      )}
      {current?.id ? <DesignLogos systemId={current.id} logos={current.logos ?? []} /> : <p className="text-sm text-muted-foreground">Save the design system before adding logos.</p>}
    </div>
  )
}

function DesignEmpty({ onStarter, onImport }: { onStarter: () => void; onImport: (tokens: DesignTokens, name: string) => void }) {
  const { workspaceId } = useWorkspace()
  const locked = usePreviewLock()
  const agents = useAgents()
  const qc = useQueryClient()
  const [raw, setRaw] = useState("")
  const [agentId, setAgentId] = useState("")
  const [error, setError] = useState<string | null>(null)
  const connected = (agents.data ?? []).filter((agent) => agent.is_active)
  const chosen = agentId || connected[0]?.id || ""

  function importRaw() {
    try {
      const trimmed = raw.trim()
      const parsed = trimmed.startsWith("{") ? parseDesignTokens(JSON.parse(trimmed)) : tokensFromCss(trimmed)
      onImport(parsed, "Imported")
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : "That text is not a design system")
    }
  }

  return (
    <div className="space-y-4">
      <DesignBuildPreview />
      <EmptyState title="No design system yet" body="Start from a small template, paste tokens, or ask a connected assistant to share the one it already uses." />
      <div className="grid gap-3 md:grid-cols-2">
        <section className="space-y-3 rounded-lg border p-4">
          <h2 className="text-sm font-medium">Create one here</h2>
          <Button className="w-full" onClick={onStarter}>Use the starter</Button>
          <DesignBuildButton systemId={null} systemName={null} />
          <Field label="Paste JSON or CSS variables">
            <Textarea className="min-h-28 font-mono text-xs" value={raw} onChange={(event) => setRaw(event.target.value)} placeholder='{"schema_version":1,...} or --color-brand-primary: #112233;' />
          </Field>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <Button variant="outline" className="w-full" disabled={!raw.trim()} onClick={importRaw}>Import</Button>
        </section>
        <section className="space-y-3 rounded-lg border p-4">
          <h2 className="text-sm font-medium">Ask an agent to share its design system</h2>
          <p className="text-sm text-muted-foreground">This creates a task. On the next check-in the assistant calls upsert_design_system with its tokens.</p>
          <Field label="Assistant">
            {connected.length ? (
              <Select value={chosen} onValueChange={setAgentId} options={connected.map((agent) => ({ value: agent.id, label: agent.name }))} placeholder="Choose an assistant" />
            ) : (
              <p className="text-sm text-muted-foreground">Connect an assistant first.</p>
            )}
          </Field>
          <Button
            className="w-full"
            disabled={!chosen}
            onClick={() => {
              if (locked("Asking an assistant")) return
              void serverPost(`/workspaces/${workspaceId}/design-systems/share`, { agent_id: chosen })
                .then(() => {
                  toast("Waiting for the next check-in")
                  return qc.invalidateQueries({ queryKey: ["tasks"] })
                })
                .catch((shareError: Error) => toast.error(shareError.message))
            }}
          >
            Ask an agent to share its design system
          </Button>
        </section>
      </div>
    </div>
  )
}

function TokenGuide({ tokens, assets }: { tokens: DesignTokens; assets: { id: string; name: string; kind: string; url: string }[] }) {
  const groups = [
    ["Brand", tokens.colors.brand],
    ["Neutral", tokens.colors.neutral],
    ["Semantic", tokens.colors.semantic],
  ] as const
  return (
    <div className="space-y-6">
      {groups.map(([title, colors]) => (
        <section key={title}>
          <h3 className="text-sm font-medium">{title}</h3>
          <div className="mt-2 flex flex-wrap gap-2">
            {colors.map((color) => <Swatch key={color.name} color={color} />)}
          </div>
        </section>
      ))}
      <section>
        <h3 className="text-sm font-medium">Type</h3>
        <div className="mt-2 space-y-3 rounded-lg border p-4" style={{ fontFamily: tokens.typography.families[0] ? `${tokens.typography.families[0].family}, ${tokens.typography.families[0].fallback ?? "sans-serif"}` : undefined }}>
          {tokens.typography.scale.map((step) => (
            <p key={step.name} style={{ fontSize: step.size, fontWeight: step.weight, lineHeight: step.lineHeight }} className="overflow-wrap-anywhere">
              {step.name} · The quick brown fox
              <span className="mt-1 block text-xs font-normal text-muted-foreground" style={{ fontSize: "0.75rem" }}>{step.size}{step.weight ? ` · ${step.weight}` : ""}</span>
            </p>
          ))}
        </div>
      </section>
      <section>
        <h3 className="text-sm font-medium">Spacing and radius</h3>
        <div className="mt-2 space-y-2">
          {tokens.spacing.map((token) => (
            <div key={token.name} className="flex items-center gap-3">
              <span className="w-16 shrink-0 text-xs text-muted-foreground">{token.name}</span>
              <span className="h-3 rounded-sm bg-foreground/80" style={{ width: token.value }} />
              <span className="text-xs text-muted-foreground">{token.value}</span>
            </div>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap gap-3">
          {tokens.radius.map((token) => (
            <div key={token.name} className="flex h-16 w-16 items-end border bg-muted p-1 text-[10px]" style={{ borderRadius: token.value }}>{token.name}</div>
          ))}
        </div>
      </section>
      {tokens.shadows.length ? (
        <section>
          <h3 className="text-sm font-medium">Shadows</h3>
          <div className="mt-2 flex flex-wrap gap-3">
            {tokens.shadows.map((token) => (
              <div key={token.name} className="rounded-lg bg-background p-4 text-sm" style={{ boxShadow: token.value }}>{token.name}</div>
            ))}
          </div>
        </section>
      ) : null}
      <section>
        <h3 className="text-sm font-medium">Components</h3>
        <div className="mt-2 grid gap-3 md:grid-cols-2">
          {tokens.components.map((component) => <ComponentCard key={component.name} component={component} tokens={tokens} />)}
        </div>
      </section>
      {assets.length ? (
        <section>
          <h3 className="text-sm font-medium">Assets</h3>
          <div className="mt-2 flex flex-wrap gap-3">
            {assets.map((asset) => (
              <figure key={asset.id} className="w-24">
                <img src={asset.url} alt="" className="h-16 w-full rounded-md border object-contain" />
                <figcaption className="mt-1 text-xs text-muted-foreground">{asset.name}</figcaption>
              </figure>
            ))}
          </div>
        </section>
      ) : null}
      {tokens.voice ? <section><h3 className="text-sm font-medium">Voice and tone</h3><div className="mt-2"><MarkdownView content={tokens.voice} /></div></section> : null}
      {tokens.principles ? <section><h3 className="text-sm font-medium">Principles</h3><div className="mt-2"><MarkdownView content={tokens.principles} /></div></section> : null}
    </div>
  )
}

function Swatch({ color }: { color: ColorToken }) {
  const contrast = contrastLabel(color.light)
  return (
    <div className="w-36 overflow-hidden rounded-lg border">
      <div className="flex h-16 items-end px-2 py-1 text-xs" style={{ background: color.light, color: contrast.on === "white" ? "#fff" : "#111" }}>{color.name}</div>
      <div className="space-y-0.5 px-2 py-2 text-xs text-muted-foreground">
        <p>{color.light}{color.dark ? ` · dark ${color.dark}` : ""}</p>
        <p>{contrast.ratio} on {contrast.on}</p>
      </div>
    </div>
  )
}

function ComponentCard({ component, tokens }: { component: DesignTokens["components"][number]; tokens: DesignTokens }) {
  const brand = tokens.colors.brand[0]?.light ?? "#111"
  const radius = tokens.radius.find((token) => token.name === "md")?.value ?? tokens.radius[0]?.value ?? "8px"
  const ink = contrastLabel(brand).on === "white" ? "#fff" : "#111"
  return (
    <article className="rounded-lg border p-3">
      <h4 className="font-medium">{component.name}</h4>
      <p className="mt-1 text-sm text-muted-foreground">{component.description}</p>
      {component.usage ? <p className="mt-2 text-sm">{component.usage}</p> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <span className="inline-flex min-h-11 items-center px-4 text-sm" style={{ background: brand, color: ink, borderRadius: radius }}>{component.variants?.[0] ?? "Primary"}</span>
        <span className="inline-flex min-h-11 items-center border px-4 text-sm" style={{ borderRadius: radius, borderColor: brand, color: brand }}>Outline</span>
      </div>
      {component.states?.length ? <p className="mt-2 text-xs text-muted-foreground">{component.states.join(" · ")}</p> : null}
      {component.snippet ? <pre className="mt-2 overflow-x-auto rounded bg-muted p-2 text-xs">{component.snippet}</pre> : null}
    </article>
  )
}

function TokenEditor({
  name,
  tokens,
  systemId,
  onChange,
  onSaved,
}: {
  name: string
  tokens: DesignTokens
  systemId: string | null
  onChange: (tokens: DesignTokens, name: string) => void
  onSaved: () => void
}) {
  const { workspaceId } = useWorkspace()
  const locked = usePreviewLock()
  const qc = useQueryClient()
  const [title, setTitle] = useState(name)
  const [busy, setBusy] = useState(false)

  function patch(next: DesignTokens) {
    onChange(next, title)
  }

  function updateColor(group: keyof DesignTokens["colors"], index: number, color: ColorToken) {
    const colors = tokens.colors[group].map((item, itemIndex) => (itemIndex === index ? color : item))
    patch({ ...tokens, colors: { ...tokens.colors, [group]: colors } })
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (locked("Saving the design system")) return
        setBusy(true)
        void serverPost(`/workspaces/${workspaceId}/design-systems`, { id: systemId, name: title, payload: tokens })
          .then(() => {
            toast("Design system saved")
            onSaved()
            return qc.invalidateQueries({ queryKey: ["design-systems"] })
          })
          .catch((saveError: Error) => toast.error(saveError.message))
          .finally(() => setBusy(false))
      }}
    >
      <Field label="Name">
        <Input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={80} required />
      </Field>
      {(["brand", "neutral", "semantic"] as const).map((group) => (
        <section key={group} className="space-y-2">
          <h3 className="text-sm font-medium capitalize">{group} colours</h3>
          {tokens.colors[group].map((color, index) => (
            <div key={`${group}-${index}`} className="grid grid-cols-1 gap-2 rounded-md border p-2 sm:grid-cols-[1fr_auto_auto_auto]">
              <Input aria-label={`${group} name`} value={color.name} onChange={(event) => updateColor(group, index, { ...color, name: event.target.value })} />
              <input aria-label={`${color.name} light`} type="color" className="h-11 w-full sm:w-14" value={color.light} onChange={(event) => updateColor(group, index, { ...color, light: event.target.value })} />
              <input aria-label={`${color.name} dark`} type="color" className="h-11 w-full sm:w-14" value={color.dark ?? color.light} onChange={(event) => updateColor(group, index, { ...color, dark: event.target.value })} />
              <div className="grid grid-cols-2 gap-2">
                <Button type="button" variant="outline" disabled={index === 0} onClick={() => {
                  const list = [...tokens.colors[group]]
                  const [item] = list.splice(index, 1)
                  list.splice(index - 1, 0, item)
                  patch({ ...tokens, colors: { ...tokens.colors, [group]: list } })
                }}>Up</Button>
                <Button type="button" variant="outline" onClick={() => patch({ ...tokens, colors: { ...tokens.colors, [group]: tokens.colors[group].filter((_, item) => item !== index) } })}>Remove</Button>
              </div>
            </div>
          ))}
          <Button type="button" variant="outline" onClick={() => patch({ ...tokens, colors: { ...tokens.colors, [group]: [...tokens.colors[group], { name: "new", light: "#888888", dark: "#cccccc" }] } })}>Add colour</Button>
        </section>
      ))}
      <section className="space-y-2">
        <h3 className="text-sm font-medium">Spacing</h3>
        {tokens.spacing.map((token, index) => (
          <div key={token.name + index} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Input aria-label="Spacing name" value={token.name} onChange={(event) => patch({ ...tokens, spacing: tokens.spacing.map((item, itemIndex) => itemIndex === index ? { ...item, name: event.target.value } : item) })} />
            <Input aria-label="Spacing value" value={token.value} onChange={(event) => patch({ ...tokens, spacing: tokens.spacing.map((item, itemIndex) => itemIndex === index ? { ...item, value: event.target.value } : item) })} />
          </div>
        ))}
      </section>
      <Field label="Voice and tone">
        <Textarea value={tokens.voice ?? ""} onChange={(event) => patch({ ...tokens, voice: event.target.value })} />
      </Field>
      <Field label="Principles">
        <Textarea value={tokens.principles ?? ""} onChange={(event) => patch({ ...tokens, principles: event.target.value })} />
      </Field>
      <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save version"}</Button>
    </form>
  )
}

function download(filename: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}
