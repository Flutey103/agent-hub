import { Check } from "lucide-react"
import { useEffect, useId, useState } from "react"
import { agentPickerLabel, sortAgentsForPicker } from "../../../shared/agent-label"
import { LIST_PICK_OPTIONS, isListKind, listPick } from "../../../shared/list-select"
import { OUTPUT_BLURB, OUTPUT_KINDS, OUTPUT_PICKER, asKind, normalizeSpec, type OutputKind, type OutputSpec } from "../../../shared/loop-output"
import { COMPLETION_OPTIONS, completionDescription, completionMode, type CompletionMode } from "../../../shared/loop-result"
import { forcedActionReason, formatForcesApproval, stageCanContinue, stageSummary, stagesForStep, STEP_STAGE_HEADINGS, type StepStage } from "../../../shared/step-guide"
import { AgentAvatar } from "@/components/agent-avatar"
import { KnowledgeLinks } from "@/components/knowledge-links"
import { Button } from "@/components/ui/button"
import { Field, Input, Textarea } from "@/components/ui/input"
import { Select } from "@/components/ui/menu"
import { lastActivityLabel, lastCheckInLabel } from "@/lib/check-in"
import type { Agent } from "@/lib/types"
import { cn } from "@/lib/utils"

interface GuideStep {
  kind: "agent" | "approval"
  title: string
  instructions: string
  agent_id: string
  expected_output: OutputKind
  output_spec: OutputSpec
  completion_mode?: CompletionMode
  document_destination?: "none" | "personal" | "folder"
  document_folder_id?: string | null
  reviewer_ids?: string[]
  stage_done?: Partial<Record<StepStage, true>>
}

type MemberChoice = { user_id: string; role: string }
type FolderChoice = { id: string; name: string; kind: string; parent_id: string | null }

export function StepGuide({
  step,
  fresh,
  nudge,
  agents,
  userId,
  members,
  memberNames,
  folders,
  designSystems,
  designSystemId,
  onDesignSystem,
  loopId,
  stepId,
  onChange,
  onReturn,
}: {
  step: GuideStep
  fresh: boolean
  nudge?: "title" | "agent" | null
  agents: Agent[]
  userId?: string | null
  members: MemberChoice[]
  memberNames: { user_id: string; display_name: string | null }[]
  folders: FolderChoice[]
  designSystems: { id: string; name: string; is_default?: boolean }[]
  designSystemId: string | null
  onDesignSystem?: (id: string | null) => void
  loopId?: string | null
  stepId?: string | null
  onChange: (patch: Partial<GuideStep>) => void
  onReturn: (kind: OutputKind) => void
}) {
  const stages = stagesForStep(step)
  const [current, setCurrent] = useState<StepStage | null>(fresh ? "title" : null)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    if (!nudge) return
    setCurrent(nudge)
    setProblem(nudge === "title" ? "Give the step a title." : "Choose who gets the task.")
  }, [nudge])
  useEffect(() => {
    if (!formatForcesApproval(step.expected_output) || step.stage_done?.action) return
    onChange({ completion_mode: "approval", stage_done: { ...step.stage_done, action: true } })
  }, [onChange, step.expected_output, step.stage_done, step.stage_done?.action])
  const done = new Set(stages.filter((stage) => step.stage_done?.[stage]))
  const forced = formatForcesApproval(step.expected_output)
  const owner = agents.find((agent) => agent.id === step.agent_id)
  const reviewerNames = (step.reviewer_ids ?? []).map((id) => memberLabel(id, members, memberNames, userId))

  function change(patch: Partial<GuideStep>) {
    const next = { ...step, ...patch, stage_done: { ...step.stage_done, ...patch.stage_done } }
    const stage_done = { ...next.stage_done }
    for (const stage of stagesForStep(next)) {
      if (stage_done?.[stage] && !stageCanContinue(stage, next)) delete stage_done[stage]
    }
    onChange({ ...patch, stage_done })
  }

  function summary(stage: StepStage): string {
    return stageSummary(stage, {
      title: step.title,
      instructions: step.instructions,
      agentName: owner?.name,
      formatLabel: OUTPUT_PICKER[step.expected_output],
      completionMode: forced ? "approval" : step.completion_mode,
      forced,
      reviewerNames,
      destination: step.document_destination,
      folderName: folders.find((folder) => folder.id === step.document_folder_id)?.name,
    })
  }

  function open(stage: StepStage) {
    setProblem(null)
    setCurrent(stage)
  }

  function markComplete(stage: StepStage) {
    if (!stageCanContinue(stage, step)) {
      setProblem(stageNeed(stage))
      return
    }
    setProblem(null)
    const stage_done = { ...step.stage_done, [stage]: true as const }
    if (stage === "action" && formatForcesApproval(step.expected_output)) change({ stage_done, completion_mode: "approval" })
    else change({ stage_done })
    setCurrent(null)
  }

  return (
    <div className="space-y-2">
      {stages.map((stage) => {
        const openStage = current === stage
        const complete = done.has(stage)
        const number = stages.indexOf(stage) + 1
        if (!openStage) {
          return (
            <button
              key={stage}
              type="button"
              className="flex min-h-11 w-full items-center gap-3 rounded-md border px-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-expanded={false}
              onClick={() => open(stage)}
            >
              <StageMark complete={complete} number={number} label={STEP_STAGE_HEADINGS[stage]} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{STEP_STAGE_HEADINGS[stage]}</span>
                <span className={cn("block text-sm text-muted-foreground", stage === "review" ? "whitespace-normal break-words" : "truncate")}>{summary(stage)}</span>
              </span>
              <span className="text-xs text-muted-foreground">{complete ? "Edit" : "Open"}</span>
            </button>
          )
        }
        const ready = stageCanContinue(stage, step)
        return (
          <section key={stage} className="space-y-3 rounded-md border p-3" aria-labelledby={`step-stage-${stage}`}>
            <div className="flex items-center gap-3">
              <StageMark complete={complete} number={number} label={STEP_STAGE_HEADINGS[stage]} />
              <h3 id={`step-stage-${stage}`} className="text-sm font-medium">{STEP_STAGE_HEADINGS[stage]}</h3>
            </div>
            {stage === "title" ? (
              <Field label="Title">
                <Input value={step.title} onChange={(event) => change({ title: event.target.value })} maxLength={200} aria-label="Give the step a title" />
              </Field>
            ) : null}
            {stage === "instructions" ? (
              <Field label="Instructions">
                <Textarea value={step.instructions} onChange={(event) => change({ instructions: event.target.value })} maxLength={8000} aria-label="Tell the agent what you want them to do" />
              </Field>
            ) : null}
            {stage === "agent" ? <AgentPicker step={step} agents={agents} userId={userId} onChange={change} /> : null}
            {stage === "format" ? <FormatPicker step={step} onReturn={onReturn} onChange={change} /> : null}
            {stage === "document" ? <DocumentDestination step={step} folders={folders} onChange={change} /> : null}
            {stage === "action" ? <ActionPicker step={step} forced={forced} onChange={change} /> : null}
            {stage === "review" ? <ReviewPicker step={step} members={members} memberNames={memberNames} userId={userId} onChange={change} /> : null}
            {stage === "extras" ? (
              <Extras
                designSystems={designSystems}
                designSystemId={designSystemId}
                onDesignSystem={onDesignSystem}
                loopId={loopId}
                stepId={stepId}
              />
            ) : null}
            {problem ? <p className="text-sm text-destructive" role="alert">{problem}</p> : null}
            {!ready ? <p id={`step-stage-${stage}-need`} className="text-sm text-muted-foreground">{stageNeed(stage)}</p> : null}
            <Button type="button" className="w-full sm:w-auto" disabled={!ready} aria-describedby={!ready ? `step-stage-${stage}-need` : undefined} onClick={() => markComplete(stage)}>Mark as complete</Button>
          </section>
        )
      })}
      {current === null ? <p className="text-sm text-muted-foreground">Tap a line to change it.</p> : null}
    </div>
  )
}

function AgentPicker({ step, agents, userId, onChange }: { step: GuideStep; agents: Agent[]; userId?: string | null; onChange: (patch: Partial<GuideStep>) => void }) {
  const owner = agents.find((agent) => agent.id === step.agent_id)
  return (
    <div>
      <div className="flex flex-wrap gap-2" role="listbox" aria-label="Who gets the task?">
        {sortAgentsForPicker(agents, userId).map((agent) => {
          const label = agentPickerLabel({ name: agent.name, ownerUserId: agent.owner_user_id ?? agent.created_by, ownerName: agent.owner_name, viewerId: userId })
          const theirs = Boolean((agent.owner_user_id ?? agent.created_by) && (agent.owner_user_id ?? agent.created_by) !== userId)
          return (
            <button
              key={agent.id}
              type="button"
              role="option"
              aria-selected={step.agent_id === agent.id}
              onClick={() => onChange({ agent_id: agent.id })}
              className={cn("inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm", step.agent_id === agent.id && "border-foreground")}
            >
              <AgentAvatar name={agent.name} avatarUrl={agent.avatar_url} seed={agent.id} size="sm" />
              <span className="min-w-0 text-left">
                <span className="block">{label}</span>
                {theirs ? <span className="block text-xs text-muted-foreground">Their owner approves</span> : null}
              </span>
            </button>
          )
        })}
        {agents.length === 0 ? <p className="text-sm text-muted-foreground">Connect an assistant before assigning a step.</p> : null}
      </div>
      {owner ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Responsible: {owner.name}. {lastCheckInLabel(owner.last_check_in_at)}. {lastActivityLabel(owner.last_seen_at)}.
        </p>
      ) : null}
    </div>
  )
}

function FormatPicker({ step, onReturn, onChange }: { step: GuideStep; onReturn: (kind: OutputKind) => void; onChange: (patch: Partial<GuideStep>) => void }) {
  const [options, setOptions] = useState(false)
  return (
    <div className="grid gap-2">
      <Field label="Return type" hint={OUTPUT_BLURB[step.expected_output]}>
        <Select
          value={step.expected_output}
          onValueChange={(value) => onReturn(asKind(value))}
          options={OUTPUT_KINDS.map((kind) => ({ value: kind, label: OUTPUT_PICKER[kind] }))}
        />
      </Field>
      {isListKind(step.expected_output) ? (
        <Field label="Selection" hint={LIST_PICK_OPTIONS.find((option) => option.value === listPick(step.output_spec.pick))?.hint}>
          <Select
            value={listPick(step.output_spec.pick)}
            onValueChange={(value) => onChange({ output_spec: normalizeSpec(step.expected_output, { ...step.output_spec, pick: listPick(value) }) })}
            options={LIST_PICK_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
          />
        </Field>
      ) : null}
      {step.expected_output === "csv" || step.expected_output === "checklist" || step.expected_output === "contacts" || step.expected_output === "emails" || step.expected_output === "image_selects" ? (
        <div>
          <Button type="button" variant="outline" className="w-full sm:w-auto" onClick={() => setOptions((open) => !open)}>{options ? "Hide options" : "Options"}</Button>
          {options ? (
            <div className="mt-2 grid gap-2">
              {step.expected_output === "csv" ? (
                <Field label="CSV columns" hint="One column name per line. Leave empty to accept any header.">
                  <Textarea value={(step.output_spec.columns ?? []).join("\n")} onChange={(event) => onChange({ output_spec: { columns: event.target.value.split("\n").map((column) => column.trim()).filter(Boolean) } })} />
                </Field>
              ) : step.expected_output === "contacts" || step.expected_output === "emails" || step.expected_output === "image_selects" ? (
                <>
                  <Field label={step.expected_output === "emails" ? "Minimum drafts" : step.expected_output === "image_selects" ? "Minimum images" : "Minimum contacts"}>
                    <Input type="number" min={1} max={50} value={step.output_spec.min_items ?? 1} onChange={(event) => onChange({ output_spec: normalizeSpec(step.expected_output, { ...step.output_spec, min_items: Number(event.target.value) }) })} />
                  </Field>
                  <Field label={step.expected_output === "emails" ? "Maximum drafts" : step.expected_output === "image_selects" ? "Maximum images" : "Maximum contacts"}>
                    <Input type="number" min={1} max={50} value={step.output_spec.max_items ?? (step.expected_output === "emails" ? 10 : step.expected_output === "image_selects" ? 12 : 25)} onChange={(event) => onChange({ output_spec: normalizeSpec(step.expected_output, { ...step.output_spec, max_items: Number(event.target.value) }) })} />
                  </Field>
                </>
              ) : (
                <>
                  <Field label="Minimum items">
                    <Input type="number" min={1} max={50} value={step.output_spec.min_items ?? 1} onChange={(event) => onChange({ output_spec: normalizeSpec("checklist", { ...step.output_spec, min_items: Number(event.target.value) }) })} />
                  </Field>
                  <Field label="Maximum items">
                    <Input type="number" min={1} max={50} value={step.output_spec.max_items ?? 20} onChange={(event) => onChange({ output_spec: normalizeSpec("checklist", { ...step.output_spec, max_items: Number(event.target.value) }) })} />
                  </Field>
                  <label className="flex min-h-11 items-center gap-2 text-sm">
                    <input type="checkbox" checked={step.output_spec.allow_edits === true} onChange={(event) => onChange({ output_spec: { ...step.output_spec, allow_edits: event.target.checked } })} />
                    Allow edits while approving
                  </label>
                </>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function ActionPicker({ step, forced, onChange }: { step: GuideStep; forced: boolean; onChange: (patch: Partial<GuideStep>) => void }) {
  const reasonId = useId()
  if (forced) {
    const reason = forcedActionReason(step.expected_output)
    return (
      <div className="space-y-2">
        <div role="radiogroup" aria-label="Actions when completed" aria-describedby={reasonId} className="grid gap-2">
          {COMPLETION_OPTIONS.map((option) => {
            const selected = option.value === "approval"
            return (
              <label key={option.value} className={cn("flex min-h-11 items-start gap-3 rounded-md border px-3 py-2", selected ? "border-foreground bg-accent" : "opacity-60")}>
                <input
                  type="radio"
                  className="mt-1 size-4"
                  name={reasonId}
                  checked={selected}
                  aria-disabled={!selected}
                  aria-describedby={selected ? undefined : reasonId}
                  onChange={() => { if (selected) onChange({ completion_mode: "approval" }) }}
                  onClick={(event) => { if (!selected) event.preventDefault() }}
                />
                <span className="min-w-0">
                  <span className="block text-sm">{option.label}</span>
                  <span className="block text-xs text-muted-foreground">{selected ? option.description : "Not available for this response."}</span>
                </span>
              </label>
            )
          })}
        </div>
        <p id={reasonId} className="text-sm text-muted-foreground">{reason}</p>
      </div>
    )
  }
  const mode = completionMode(step.completion_mode)
  return (
    <Field label="When this finishes" hint={completionDescription(mode)}>
      <Select value={mode} onValueChange={(value) => onChange({ completion_mode: completionMode(value) })} options={COMPLETION_OPTIONS.map((option) => ({ value: option.value, label: option.label }))} />
    </Field>
  )
}

function ReviewPicker({ step, members, memberNames, userId, onChange }: { step: GuideStep; members: MemberChoice[]; memberNames: { user_id: string; display_name: string | null }[]; userId?: string | null; onChange: (patch: Partial<GuideStep>) => void }) {
  const selectedIds = step.reviewer_ids ?? []
  const selectedNames = selectedIds.map((id) => memberLabel(id, members, memberNames, userId))
  const missing = selectedIds.filter((id) => !members.some((member) => member.user_id === id))
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">Everyone selected has to approve before the loop continues. One rejection sends the step back. With nobody selected, the loop owner signs off.</p>
      <p className="text-sm font-medium" aria-live="polite">
        {selectedNames.length ? `Selected: ${selectedNames.join(", ")}` : "None selected. The loop owner signs off."}
      </p>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Who's reviewing?">
        {members.map((member) => {
          const selected = selectedIds.includes(member.user_id)
          return (
            <button
              key={member.user_id}
              type="button"
              aria-pressed={selected}
              className={cn("inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm", selected ? "border-foreground bg-foreground text-background" : "bg-background")}
              onClick={() => onChange({ reviewer_ids: selected ? selectedIds.filter((id) => id !== member.user_id) : [...selectedIds, member.user_id] })}
            >
              {selected ? <Check className="size-4 shrink-0" aria-hidden /> : null}
              {memberLabel(member.user_id, members, memberNames, userId)}
            </button>
          )
        })}
        {missing.map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={true}
            className="inline-flex min-h-11 items-center gap-2 rounded-md border border-foreground bg-foreground px-3 text-sm text-background"
            onClick={() => onChange({ reviewer_ids: selectedIds.filter((item) => item !== id) })}
          >
            <Check className="size-4 shrink-0" aria-hidden />
            {memberLabel(id, members, memberNames, userId)}
          </button>
        ))}
      </div>
      {members.length === 0 && missing.length === 0 ? <p className="text-sm text-muted-foreground">No workspace members are available to choose.</p> : null}
      <Field label="Note for the reviewer" hint="Optional. Shown with the output when this step is reviewed.">
        <Textarea value={step.output_spec.review_note ?? ""} onChange={(event) => onChange({ output_spec: normalizeSpec(step.expected_output, { ...step.output_spec, review_note: event.target.value }) })} maxLength={2000} />
      </Field>
    </div>
  )
}

function DocumentDestination({ step, folders, onChange }: { step: GuideStep; folders: FolderChoice[]; onChange: (patch: Partial<GuideStep>) => void }) {
  const shared = folders.filter((folder) => folder.kind !== "personal" && folder.kind !== "design")
  const destination = step.document_destination === "folder" ? step.document_folder_id || "none" : step.document_destination || "none"
  return (
    <Field label="Save document to" hint="Optional. When this step finishes, its written result is saved in Knowledge. None leaves that as it is today.">
      <Select
        value={destination}
        onValueChange={(next) => {
          if (next === "personal") onChange({ document_destination: "personal", document_folder_id: null })
          else if (next === "none") onChange({ document_destination: "none", document_folder_id: null })
          else onChange({ document_destination: "folder", document_folder_id: next })
        }}
        options={[{ value: "none", label: "Don't save a document" }, { value: "personal", label: "Personal" }, ...shared.map((folder) => ({ value: folder.id, label: folder.name }))]}
      />
    </Field>
  )
}

function Extras({
  designSystems,
  designSystemId,
  onDesignSystem,
  loopId,
  stepId,
}: {
  designSystems: { id: string; name: string; is_default?: boolean }[]
  designSystemId: string | null
  onDesignSystem?: (id: string | null) => void
  loopId?: string | null
  stepId?: string | null
}) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">Optional. Mark this complete even if you leave both empty.</p>
      {onDesignSystem ? (
        <Field label="Design system" hint="Optional. Steps in this loop receive this design system. It stays in Design systems, not in documents or Personal.">
          <Select
            value={designSystemId || "none"}
            onValueChange={(value) => onDesignSystem(value === "none" ? null : value)}
            options={[{ value: "none", label: "None" }, ...designSystems.map((system) => ({ value: system.id, label: system.is_default ? `${system.name} (default)` : system.name }))]}
          />
        </Field>
      ) : null}
      {loopId ? <KnowledgeLinks entityType="loop" entityId={loopId} inherit={["workspace", "board"]} title="Knowledge for this loop" /> : <p className="text-sm text-muted-foreground">Save the loop first, then you can attach knowledge.</p>}
      {stepId ? <KnowledgeLinks entityType="loop_step" entityId={stepId} title="Knowledge for this step" /> : null}
    </div>
  )
}

function StageMark({ complete, number, label }: { complete: boolean; number: number; label: string }) {
  return (
    <span
      className={cn("inline-flex size-6 shrink-0 items-center justify-center rounded-full border text-xs", complete ? "border-foreground bg-foreground text-background" : "text-muted-foreground")}
      aria-label={complete ? `${label}, complete` : `${label}, not complete`}
    >
      {complete ? <Check className="size-3.5" aria-hidden /> : <span aria-hidden>{number}</span>}
    </span>
  )
}

function stageNeed(stage: StepStage): string {
  if (stage === "title") return "Give the step a title."
  if (stage === "instructions") return "Tell the agent what you want them to do."
  if (stage === "agent") return "Choose who gets the task."
  if (stage === "format") return "Choose how the response should be formatted."
  return "Add the required details before marking this complete."
}

export function memberLabel(id: string, members: MemberChoice[], names: { user_id: string; display_name: string | null }[], userId?: string | null): string {
  if (id === userId) return "You"
  const named = names.find((profile) => profile.user_id === id)?.display_name?.trim()
  if (named) return named
  const role = members.find((member) => member.user_id === id)?.role
  if (role === "owner") return "Owner"
  if (role === "admin") return "Admin"
  return "Member"
}

