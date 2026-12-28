import { listPick, type ListPick } from "./list-select.js"
import { RESPONSE_TYPES, responseType, type ResponseTypeId } from "./response-types.js"

export const OUTPUT_KINDS = RESPONSE_TYPES.map((type) => type.id) as readonly ResponseTypeId[]

export type OutputKind = ResponseTypeId

export const OUTPUT_LABEL = Object.fromEntries(RESPONSE_TYPES.map((type) => [type.id, type.id === "pdf" ? "PDF" : type.id === "brief" ? "Brief" : type.label])) as Record<OutputKind, string>

/** One line in the return-type menu. The longer explanation stays under the field. */
export const OUTPUT_PICKER = Object.fromEntries(RESPONSE_TYPES.map((type) => [type.id, type.label])) as Record<OutputKind, string>

export const OUTPUT_BLURB = Object.fromEntries(RESPONSE_TYPES.map((type) => [type.id, type.blurb])) as Record<OutputKind, string>

export const OUTPUT_EXPECTATION = Object.fromEntries(RESPONSE_TYPES.map((type) => [type.id, type.loopExpectation])) as Record<OutputKind, string>

export interface OutputSpec {
  columns?: string[]
  min_items?: number
  max_items?: number
  pick?: ListPick
  allow_edits?: boolean
  review_note?: string
}

export interface VoteHandoff {
  winner_id: string | null
  winner_label: string | null
  scores: { id: string; label: string; score: number }[]
  tied: boolean
}

export interface PreviousOutput {
  kind: OutputKind
  text: string | null
  files: { id: string; name: string; content_type: string }[]
  items: { title: string; body: string; note: string | null; edited_title?: string | null; edited_body?: string | null; images?: PickedImage[] }[]
  contacts: ContactHandoff[]
  emails: EmailHandoff[]
  image_selects?: { id: string; text: string; url: string; alt: string; comment: string | null; status: "pending" | "approved" | "rework"; selected?: boolean }[]
  vote?: VoteHandoff | null
}

export const BRIEF_MIN = 8
export const CHECKLIST_HARD_CAP = 50

/** Indexes of loop-builder steps that cannot be saved. A draft may omit the assistant. */
export function invalidLoopStepIndexes(steps: { kind: string; title: string; agent_id?: string | null }[]): number[] {
  return steps.flatMap((step, index) => (step.title.trim() ? [] : [index]))
}

export function asKind(value: unknown): OutputKind {
  return OUTPUT_KINDS.includes(value as OutputKind) ? (value as OutputKind) : "brief"
}

const IMAGE_SELECT_EXPECTATION = /^Expected output: image selects\./

/** Replace a stored image-selects expectation with the current one. Does not rewrite the database. */
export function withCurrentImageSelectBrief(brief: string, expected: string | null | undefined, loop: boolean): string {
  const parts = brief.split(/\n\n/)
  const stale = parts.some((part) => IMAGE_SELECT_EXPECTATION.test(part.trim()))
  if (asKind(expected) !== "image_selects" && !stale) return brief
  const current = loop ? responseType("image_selects").loopExpectation : responseType("image_selects").taskExpectation
  let replaced = false
  const next: string[] = []
  for (const part of parts) {
    if (!IMAGE_SELECT_EXPECTATION.test(part.trim())) {
      next.push(part)
      continue
    }
    if (replaced) continue
    next.push(current)
    replaced = true
  }
  if (!replaced) next.push(current)
  return next.join("\n\n")
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

function withReviewNote(spec: OutputSpec, source: Record<string, unknown>): OutputSpec {
  const note = typeof source.review_note === "string" ? source.review_note.trim().slice(0, 2000) : ""
  return note ? { ...spec, review_note: note } : spec
}

export function normalizeSpec(kind: OutputKind, raw: unknown): OutputSpec {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  if (kind === "csv") {
    const columns = Array.isArray(source.columns) ? source.columns.map((column) => String(column).trim()).filter(Boolean).slice(0, 40) : []
    return withReviewNote(columns.length ? { columns } : {}, source)
  }
  if (kind === "contacts" || kind === "emails" || kind === "image_selects") {
    const min = clamp(Number(source.min_items ?? 1), 1, CHECKLIST_HARD_CAP)
    let max = clamp(Number(source.max_items ?? (kind === "emails" ? 10 : kind === "image_selects" ? 12 : 25)), 1, CHECKLIST_HARD_CAP)
    if (max < min) max = min
    return withReviewNote({ min_items: min, max_items: max, pick: listPick(source.pick) }, source)
  }
  if (kind === "checklist") {
    const min = clamp(Number(source.min_items ?? 1), 1, CHECKLIST_HARD_CAP)
    let max = clamp(Number(source.max_items ?? 20), 1, CHECKLIST_HARD_CAP)
    if (max < min) max = min
    return withReviewNote({
      min_items: min,
      max_items: max,
      pick: listPick(source.pick),
      allow_edits: source.allow_edits === true,
    }, source)
  }
  return withReviewNote({}, source)
}

export function missingOutputMessage(kind: OutputKind): string {
  if (kind === "pdf") return "This step needs a PDF. Attach one with put_loop_file, or call release_task with a reason."
  if (kind === "docx") return "This step needs a Word document. Attach one with put_loop_file, or call release_task with a reason."
  if (kind === "csv") return "This step needs a CSV file. Attach one with put_loop_file, or call release_task with a reason."
  if (kind === "checklist") return "This step needs a checklist. Send items with put_loop_checklist, or call release_task with a reason."
  if (kind === "contacts") return "This step needs contacts. Send them with put_loop_contacts, or call release_task with a reason."
  if (kind === "emails") return "This step needs email drafts. Send them with put_loop_emails, or call release_task with a reason."
  if (kind === "image_selects") return "This step needs image selects. Send them with put_loop_image_selects. Send each image in pieces with append_image_chunk, and include the sha256 checksum on every piece. Only call release_task after a small test piece has failed."
  return `This step needs a written brief of at least ${BRIEF_MIN} characters.`
}

export interface PickedImage {
  url: string
  alt: string
}

export interface PickedItem {
  title: string
  body: string
  note: string | null
  images?: PickedImage[]
}

/** Lines under "Previous output: the picked checklist items." Title and body already include edits. */
export function picksFromBrief(brief: string): PickedItem[] {
  const marker = "Previous output: the picked checklist items."
  const at = brief.indexOf(marker)
  if (at === -1) return []
  const items: PickedItem[] = []
  for (const line of brief.slice(at + marker.length).split("\n")) {
    const image = line.match(/^ {2}Image: (\S+)(?: \| (.*))?$/)
    if (image) {
      const last = items.at(-1)
      if (!last) continue
      last.images = [...(last.images ?? []), { url: image[1], alt: image[2] ?? "" }]
      continue
    }
    if (!line.startsWith("- ")) {
      if (items.length) break
      continue
    }
    const text = line.slice(2)
    const split = text.indexOf(": ")
    let title = text
    let rest = ""
    if (split !== -1) {
      title = text.slice(0, split)
      rest = text.slice(split + 2)
    }
    let note: string | null = null
    const noted = rest.match(/ \(([^)]*)\)$/)
    if (noted) {
      note = noted[1]
      rest = rest.slice(0, -noted[0].length)
    }
    items.push({ title, body: rest, note })
  }
  return items
}

/** Drop an Approval block whose text is already in Earlier steps. */
export function dedupeBrief(brief: string): string {
  const marker = "--- Earlier steps ---"
  const at = brief.indexOf(marker)
  if (at === -1) return brief
  const head = brief.slice(0, at + marker.length)
  const rest = brief.slice(at + marker.length).replace(/^\n/, "")
  const chunks = rest.split(/\n\n(?=Approval \d+\n)/)
  const seen = new Set<string>()
  const kept: string[] = []
  for (const chunk of chunks) {
    const text = chunk.trim()
    if (!text) continue
    const approval = text.match(/^Approval \d+\n([\s\S]*)$/)
    const summary = (approval ? approval[1] : text.replace(/^[^\n]*\n/, "")).trim()
    if (!summary || seen.has(summary)) continue
    seen.add(summary)
    kept.push(text)
  }
  return kept.length ? `${head}\n${kept.join("\n\n")}` : head
}

export interface ContactHandoff {
  id: string
  name: string
  email: string
  company: string | null
  role: string | null
  url: string | null
  about: string | null
  fit_reason: string | null
  sources: string[]
  outcome: "done" | "failed" | null
  outcome_note: string | null
}

export interface ContactDraft {
  name?: unknown
  email?: unknown
  company?: unknown
  role?: unknown
  url?: unknown
  about?: unknown
  fit_reason?: unknown
  sources?: unknown
}

export interface NormalizedContact {
  name: string
  email: string
  company: string | null
  role: string | null
  url: string | null
  about: string | null
  fit_reason: string | null
  sources: string[]
}

export interface ContactItemError {
  index: number
  email: string
  message: string
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const HTTP = /^https?:\/\/\S+$/i

function clip(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : ""
}

/** One contact from an agent. Invalid rows come back as an error and are not stored. */
export function normalizeContact(raw: ContactDraft, index: number): { contact: NormalizedContact } | { error: ContactItemError } {
  const email = clip(raw.email, 200).toLowerCase()
  const name = clip(raw.name, 200)
  if (!name) return { error: { index, email, message: "Name is required." } }
  if (!EMAIL.test(email) || email.length > 200) return { error: { index, email, message: "Enter a valid email address." } }
  const url = clip(raw.url, 500)
  if (url && !HTTP.test(url)) return { error: { index, email, message: "The profile link must start with http:// or https://." } }
  const sources: string[] = []
  if (raw.sources != null) {
    if (!Array.isArray(raw.sources)) return { error: { index, email, message: "Source URLs must be a list." } }
    if (raw.sources.length > 8) return { error: { index, email, message: "A contact can have at most 8 source URLs." } }
    for (const source of raw.sources) {
      const link = clip(source, 500)
      if (!link) continue
      if (!HTTP.test(link)) return { error: { index, email, message: `Source URL is not a link: ${link}` } }
      sources.push(link)
    }
  }
  return {
    contact: {
      name,
      email,
      company: clip(raw.company, 200) || null,
      role: clip(raw.role, 200) || null,
      url: url || null,
      about: clip(raw.about, 2000) || null,
      fit_reason: clip(raw.fit_reason, 2000) || null,
      sources,
    },
  }
}

export type EmailDraftStatus = "pending" | "approved" | "rejected" | "sent" | "failed"

export const EMAIL_STATUS_LABEL: Record<EmailDraftStatus, string> = {
  pending: "Pending review",
  approved: "Approved",
  rejected: "Rejected",
  sent: "Sent",
  failed: "Failed",
}

export interface EmailAddress {
  name: string | null
  email: string
}

export interface EmailHandoff {
  id: string
  to_name: string
  to_email: string
  cc: EmailAddress[]
  subject: string
  body: string
  in_reply_to: string | null
  reason: string | null
  status: EmailDraftStatus
  provider: "gmail" | "outlook" | null
  provider_message_id: string | null
  send_note: string | null
}

export interface EmailDraft {
  to_name?: unknown
  to_email?: unknown
  cc?: unknown
  subject?: unknown
  body?: unknown
  in_reply_to?: unknown
  reason?: unknown
}

export interface NormalizedEmail {
  to_name: string
  to_email: string
  cc: EmailAddress[]
  subject: string
  body: string
  in_reply_to: string | null
  reason: string | null
}

export interface EmailItemError {
  index: number
  email: string
  message: string
}

export function emailDraftStatus(row: { decision?: string | null; send_status?: string | null }): EmailDraftStatus {
  if (row.send_status === "sent") return "sent"
  if (row.send_status === "failed") return "failed"
  if (row.decision === "accepted") return "approved"
  if (row.decision === "rejected") return "rejected"
  return "pending"
}

/** One email draft from an assistant. Invalid rows come back as an error and are not stored. */
export function normalizeEmailDraft(raw: EmailDraft, index: number): { draft: NormalizedEmail } | { error: EmailItemError } {
  const email = clip(raw.to_email, 200).toLowerCase()
  const name = clip(raw.to_name, 200)
  const subject = clip(raw.subject, 300)
  const body = clip(raw.body, 20000)
  if (!name) return { error: { index, email, message: "To name is required." } }
  if (!EMAIL.test(email)) return { error: { index, email, message: "Enter a valid email address." } }
  if (!subject) return { error: { index, email, message: "Subject is required." } }
  if (!body) return { error: { index, email, message: "Body is required." } }
  const cc: EmailAddress[] = []
  if (raw.cc != null) {
    if (!Array.isArray(raw.cc)) return { error: { index, email, message: "Cc must be a list of addresses." } }
    if (raw.cc.length > 10) return { error: { index, email, message: "A draft can have at most 10 Cc addresses." } }
    for (const item of raw.cc) {
      const row: { name?: unknown; email?: unknown } = item && typeof item === "object" ? item as { name?: unknown; email?: unknown } : { email: item }
      const ccEmail = clip(row.email, 200).toLowerCase()
      if (!ccEmail) continue
      if (!EMAIL.test(ccEmail)) return { error: { index, email, message: `Cc is not an email address: ${ccEmail}` } }
      cc.push({ name: clip(row.name, 200) || null, email: ccEmail })
    }
  }
  return {
    draft: {
      to_name: name,
      to_email: email,
      cc,
      subject,
      body,
      in_reply_to: clip(raw.in_reply_to, 500) || null,
      reason: clip(raw.reason, 2000) || null,
    },
  }
}

function withVote(text: string, vote: VoteHandoff | null | undefined): string {
  if (!vote?.scores.length) return text
  const lines = vote.scores.map((row) => `- ${row.label}: ${row.score}`)
  const head = vote.winner_label ? `Vote result: ${vote.winner_label} was selected.` : vote.tied ? "Vote tied. Reviewers still need to choose among the tied items." : "Vote scores:"
  return `${text}\n\n${head}\n${lines.join("\n")}`
}

/** Completion notes name the winner and leave losing scores off the page. */
function withCompletionVote(text: string, vote: VoteHandoff | null | undefined): string {
  if (!vote?.winner_label) return text
  return `${text}\n\nVote result: ${vote.winner_label} was selected.`
}

function selectedCompletionOutput(output: PreviousOutput): PreviousOutput {
  return {
    ...output,
    image_selects: (output.image_selects ?? []).filter((item) => item.selected === true),
  }
}

export function formatPrevious(output: PreviousOutput, options?: { completion?: boolean }): string {
  const vote = options?.completion ? withCompletionVote : withVote
  if (output.kind === "image_selects") {
    const rows = options?.completion ? (output.image_selects ?? []).filter((item) => item.selected === true) : (output.image_selects ?? [])
    if (!rows.length) return vote("Previous output: no image selects were approved.", output.vote)
    return vote(`Previous output: the approved image selects. Use only these full-size images.\n${rows.map((item) => `- ${item.text}\n  Image: ${item.url}${item.comment ? `\n  Comment: ${item.comment}` : ""}`).join("\n")}`, output.vote)
  }
  if (output.kind === "emails") {
    if (!output.emails.length) return "Previous output: no email drafts were approved."
    return vote(`Previous output: the approved email drafts. Send each one from your own Gmail or Outlook account. Use this text exactly. Agent Hub does not send email.\n${output.emails.map((draft) => {
      const lines = [`- To: ${draft.to_name} <${draft.to_email}>`, `  Subject: ${draft.subject}`]
      if (draft.cc.length) lines.push(`  Cc: ${draft.cc.map((item) => item.name ? `${item.name} <${item.email}>` : item.email).join(", ")}`)
      if (draft.in_reply_to) lines.push(`  Thread: ${draft.in_reply_to}`)
      if (draft.reason) lines.push(`  Why: ${draft.reason}`)
      lines.push(`  Body:\n${draft.body}`)
      return lines.join("\n")
    }).join("\n\n")}`, output.vote)
  }
  if (output.kind === "contacts") {
    if (!output.contacts.length) return vote("Previous output: no contacts were accepted.", output.vote)
    return vote(`Previous output: the accepted contacts.\n${output.contacts.map((contact) => {
      const who = [contact.company, contact.role].filter(Boolean).join(" · ")
      const lines = [`- ${contact.name} <${contact.email}>${who ? ` · ${who}` : ""}`]
      if (contact.fit_reason) lines.push(`  Fit: ${contact.fit_reason}`)
      if (contact.about) lines.push(`  About: ${contact.about}`)
      if (contact.url) lines.push(`  ${contact.url}`)
      for (const source of contact.sources) lines.push(`  Source: ${source}`)
      return lines.join("\n")
    }).join("\n")}`, output.vote)
  }
  if (output.kind === "checklist") {
    if (!output.items.length) return vote("Previous output: no items were picked.", output.vote)
    return vote(`Previous output: the picked checklist items.\n${output.items.map((item) => {
      const line = `- ${item.title}${item.body ? `: ${item.body}` : ""}${item.note ? ` (${item.note})` : ""}`
      const images = (item.images ?? []).map((image) => `  Image: ${image.url}${image.alt ? ` | ${image.alt}` : ""}`).join("\n")
      return images ? `${line}\n${images}` : line
    }).join("\n")}`, output.vote)
  }
  if (output.kind === "brief") return output.text ? `Previous output:\n${output.text}` : "Previous output: no written brief."
  const names = output.files.map((file) => file.name).join(", ")
  const summary = output.text ? `\n${output.text}` : ""
  return `Previous output: ${names || "no file"}.${summary}`
}

/** Loop completion follow-up copy. Selected or winning options only. */
export function formatCompletionSelection(output: PreviousOutput): string {
  return formatPrevious(selectedCompletionOutput(output), { completion: true })
}

/**
 * Drop losing vote-score lines from a stored completion note.
 * Keeps the winner line so older deliveries match the selected-only rule.
 */
export function selectedOptionsOnly(text: string): string {
  const winner = /Vote result: (.+) was selected\./.exec(text)?.[1]
  if (!winner) return text
  return text
    .split("\n")
    .filter((line) => {
      const score = /^- (.+): \d+\s*$/.exec(line.trim())
      return !score || score[1] === winner
    })
    .join("\n")
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ""
  let quoted = false
  const source = text.replace(/^\uFEFF/, "")
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (quoted) {
      if (char === "\"" && source[index + 1] === "\"") {
        cell += "\""
        index += 1
      } else if (char === "\"") quoted = false
      else cell += char
      continue
    }
    if (char === "\"") {
      quoted = true
      continue
    }
    if (char === ",") {
      row.push(cell.trim())
      cell = ""
      continue
    }
    if (char === "\n" || char === "\r") {
      if (char === "\r" && source[index + 1] === "\n") index += 1
      row.push(cell.trim())
      if (row.some((value) => value.length)) rows.push(row)
      row = []
      cell = ""
      continue
    }
    cell += char
  }
  row.push(cell.trim())
  if (row.some((value) => value.length)) rows.push(row)
  return rows
}
