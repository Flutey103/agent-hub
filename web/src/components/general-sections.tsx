import { useState } from "react"
import { toast } from "sonner"
import { GENERAL_TEMPLATES } from "../../../shared/knowledge"
import { ResponsiveDialog } from "@/components/responsive-dialog"
import { Button } from "@/components/ui/button"
import { Field, Input, Textarea } from "@/components/ui/input"
import { EmptyState, ErrorText, LoadingBlock } from "@/components/ui-bits"
import { serverPost, serverSend } from "@/lib/api"
import { useFacts, useKnowledgeLibrary } from "@/lib/queries"
import { usePreviewLock } from "@/lib/task-actions"
import { useCanAdmin, useWorkspace } from "@/lib/workspace"

interface Section {
  id: string
  title: string
  kind?: string
  sort_order?: number
  section_key?: string | null
  markdown?: string
}

export function GeneralSections() {
  const { workspaceId } = useWorkspace()
  const canAdmin = useCanAdmin()
  const locked = usePreviewLock()
  const library = useKnowledgeLibrary()
  const facts = useFacts()
  const [adding, setAdding] = useState<{ title: string; markdown: string } | null>(null)
  const [editing, setEditing] = useState<Section | null>(null)
  const [removing, setRemoving] = useState<Section | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const sections = ((library.data?.documents ?? []) as Section[])
    .filter((document) => document.kind === "general")
    .slice()
    .sort((left, right) => (left.sort_order ?? 0) - (right.sort_order ?? 0) || left.title.localeCompare(right.title))
  const imported = sections.some((section) => section.section_key === "recorded-facts")
  const factCount = facts.data?.length ?? 0

  async function refresh() {
    await library.refetch()
  }

  async function create(title: string, markdown: string) {
    if (locked("Adding a section")) return
    if (!title.trim() || !markdown.trim()) {
      setError("Add a title and some text.")
      return
    }
    setBusy(true)
    setError(null)
    try {
      await serverPost(`/workspaces/${workspaceId}/knowledge/general`, { title: title.trim(), markdown })
      toast("Section added")
      setAdding(null)
      await refresh()
    } catch (saveError) {
      setError((saveError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function saveEdit() {
    if (!editing || locked("Saving a section")) return
    setBusy(true)
    setError(null)
    try {
      await serverPost(`/workspaces/${workspaceId}/knowledge/general/${editing.id}`, { title: editing.title, markdown: editing.markdown ?? "" })
      toast("Section saved")
      setEditing(null)
      await refresh()
    } catch (saveError) {
      setError((saveError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (!removing || locked("Deleting a section")) return
    setBusy(true)
    setError(null)
    try {
      await serverSend("DELETE", `/workspaces/${workspaceId}/knowledge/general/${removing.id}`)
      toast("Section deleted")
      setRemoving(null)
      await refresh()
    } catch (saveError) {
      setError((saveError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function move(index: number, direction: -1 | 1) {
    const next = index + direction
    if (next < 0 || next >= sections.length || locked("Reordering sections")) return
    const ids = sections.map((section) => section.id)
    const [item] = ids.splice(index, 1)
    ids.splice(next, 0, item)
    try {
      await serverPost(`/workspaces/${workspaceId}/knowledge/general/reorder`, { ids })
      await refresh()
    } catch (saveError) {
      toast.error((saveError as Error).message)
    }
  }

  async function copyFacts() {
    if (locked("Moving facts")) return
    setBusy(true)
    setError(null)
    try {
      await serverPost(`/workspaces/${workspaceId}/knowledge/general/import-facts`)
      toast("Facts copied into General. The original facts are unchanged.")
      await refresh()
    } catch (saveError) {
      setError((saveError as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (library.isLoading) return <LoadingBlock />
  if (library.error) return <ErrorText message={(library.error as Error).message} />

  return (
    <div className="space-y-4">
      {!canAdmin ? <p className="text-sm text-muted-foreground">Only an admin can change General sections.</p> : null}
      {canAdmin && factCount > 0 && !imported ? (
        <div className="rounded-lg border p-3">
          <p className="text-sm">Recorded facts are still stored. Copy them into a General section. This does not delete them.</p>
          <Button className="mt-3 w-full sm:w-auto" disabled={busy} onClick={() => void copyFacts()}>Move recorded facts into General</Button>
        </div>
      ) : null}
      {error && !adding && !editing ? <p className="text-sm text-destructive">{error}</p> : null}
      {sections.length === 0 ? (
        <EmptyState title="No sections yet" body="Add a text section for company information, instructions, or anything else assistants should know." />
      ) : (
        <ul className="space-y-2">
          {sections.map((section, index) => (
            <li key={section.id} className="rounded-lg border p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-sm font-medium">{section.title}</h2>
                  <p className="mt-1 line-clamp-3 text-sm whitespace-pre-wrap text-muted-foreground">{section.markdown}</p>
                </div>
                {canAdmin ? <div className="flex flex-wrap gap-1">
                  <Button variant="outline" className="px-3" disabled={index === 0} onClick={() => void move(index, -1)} aria-label={`Move ${section.title} up`}>Up</Button>
                  <Button variant="outline" className="px-3" disabled={index === sections.length - 1} onClick={() => void move(index, 1)} aria-label={`Move ${section.title} down`}>Down</Button>
                  <Button variant="outline" onClick={() => { setError(null); setEditing({ ...section, markdown: section.markdown ?? "" }) }}>Edit</Button>
                  <Button variant="ghost" onClick={() => { setError(null); setRemoving(section) }}>Delete</Button>
                </div> : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {canAdmin ? (
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => { setError(null); setAdding({ title: "", markdown: "" }) }}>Add section</Button>
        {GENERAL_TEMPLATES.map((template) => (
          <Button key={template.title} variant="outline" onClick={() => { setError(null); setAdding({ title: template.title, markdown: template.body }) }}>{template.title}</Button>
        ))}
      </div>
      ) : null}
      <ResponsiveDialog open={Boolean(adding)} onOpenChange={(open) => !open && setAdding(null)} title={adding?.title ? adding.title : "Add section"} description="A title and a short piece of text. Assistants include it when they claim work.">
        <div className="space-y-3">
          <Field label="Title">
            <Input value={adding?.title ?? ""} onChange={(event) => setAdding((current) => current ? { ...current, title: event.target.value } : current)} maxLength={200} />
          </Field>
          <Field label="Text">
            <Textarea className="min-h-40" value={adding?.markdown ?? ""} onChange={(event) => setAdding((current) => current ? { ...current, markdown: event.target.value } : current)} />
          </Field>
          {sections.length === 0 ? (
            <div className="flex flex-wrap gap-2">
              {GENERAL_TEMPLATES.map((template) => (
                <Button key={template.title} variant="outline" onClick={() => setAdding({ title: template.title, markdown: template.body })}>{template.title}</Button>
              ))}
            </div>
          ) : null}
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <Button className="w-full" disabled={busy} onClick={() => adding && void create(adding.title, adding.markdown)}>{busy ? "Adding…" : "Add section"}</Button>
        </div>
      </ResponsiveDialog>
      <ResponsiveDialog open={Boolean(editing)} onOpenChange={(open) => !open && setEditing(null)} title="Edit section" description="Saving replaces the current text. Assistants see the new version.">
        <div className="space-y-3">
          <Field label="Title">
            <Input value={editing?.title ?? ""} onChange={(event) => setEditing((current) => current ? { ...current, title: event.target.value } : current)} maxLength={200} />
          </Field>
          <Field label="Text">
            <Textarea className="min-h-40" value={editing?.markdown ?? ""} onChange={(event) => setEditing((current) => current ? { ...current, markdown: event.target.value } : current)} />
          </Field>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <Button className="w-full" disabled={busy} onClick={() => void saveEdit()}>{busy ? "Saving…" : "Save"}</Button>
        </div>
      </ResponsiveDialog>
      <ResponsiveDialog open={Boolean(removing)} onOpenChange={(open) => !open && setRemoving(null)} title="Delete this section?" description="Assistants will no longer see it. Recorded facts, if this was a copy, stay where they are.">
        {error ? <p className="mb-3 text-sm text-destructive">{error}</p> : null}
        <Button className="w-full" variant="destructive" disabled={busy} onClick={() => void remove()}>Delete section</Button>
      </ResponsiveDialog>
    </div>
  )
}
